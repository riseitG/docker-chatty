import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Chat, validChannel } from './lib/chat.mjs';
import { Irc } from './lib/irc.mjs';
import { ChatLog } from './lib/logs.mjs';
import { readJson, writeJson } from './lib/store.mjs';
import { Twitch, UserError } from './lib/twitch.mjs';

const env = process.env;
const enabled = (value) => ['1', 'true', 'yes', 'on'].includes((value ?? '').trim().toLowerCase());
const fail = (message) => {
  console.error(`ERROR: ${message}`);
  process.exit(1);
};

const CONFIG = env.CONFIG_DIR || '/config';
const PORT = Number(env.PORT) || 5800;
const LOG_SPLIT = env.LOG_SPLIT || 'never';
if (!['never', 'daily', 'weekly', 'monthly'].includes(LOG_SPLIT)) {
  fail('LOG_SPLIT must be never, daily, weekly or monthly.');
}

const AUTH = enabled(env.WEB_AUTHENTICATION);
if (AUTH && !(env.WEB_AUTHENTICATION_USERNAME && env.WEB_AUTHENTICATION_PASSWORD)) {
  fail('WEB_AUTHENTICATION is on, but WEB_AUTHENTICATION_USERNAME or WEB_AUTHENTICATION_PASSWORD is empty.');
}

// --- Data folders, then continue as the unprivileged user (Unraid: 99/100) ---

const dataDir = path.join(CONFIG, 'chatty-web');
const logDir = path.join(CONFIG, 'chatty', 'logs');
if (env.UMASK) process.umask(parseInt(env.UMASK, 8));
try {
  const root = process.getuid?.() === 0;
  const uid = Number(env.USER_ID || 1000);
  const gid = Number(env.GROUP_ID || 1000);
  for (const dir of [CONFIG, dataDir, path.dirname(logDir), logDir]) {
    fs.mkdirSync(dir, { recursive: true });
    if (root && fs.statSync(dir).uid !== uid) fs.chownSync(dir, uid, gid);
  }
  if (root) {
    process.setgroups([gid]);
    process.setgid(gid);
    process.setuid(uid);
  }
  fs.accessSync(dataDir, fs.constants.W_OK);
  fs.accessSync(logDir, fs.constants.W_OK);
} catch (err) {
  fail(`Cannot write to ${CONFIG}: ${err.message}`);
}

// --- Chat --------------------------------------------------------------------

const stateFile = path.join(dataDir, 'state.json');
const clients = new Set();

function broadcast(data) {
  const frame = `data: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    // A browser that stopped reading gets dropped and reconnects by itself
    if (res.writableLength > 8_000_000) res.destroy();
    else res.write(frame);
  }
}

const log = new ChatLog({
  dir: logDir,
  split: LOG_SPLIT,
  joinsParts: enabled(env.LOG_JOINS_PARTS),
  onError: (err) => {
    console.error(`Log: ${err.message}`);
    broadcast({ t: 'error', text: `Chat log could not be written: ${err.message}` });
  },
});
const irc = new Irc();
const chat = new Chat(irc, log);
const twitch = new Twitch({ clientId: env.TWITCH_CLIENT_ID?.trim(), file: path.join(dataDir, 'auth.json') });

irc.on('status', (connected) => {
  console.log(connected ? 'Connected to Twitch chat' : 'Connection to Twitch chat lost, reconnecting');
});
chat.on('out', broadcast);
twitch.on('change', () => broadcast({ t: 'account', account: twitch.state }));
for (const name of readJson(stateFile, {}).channels ?? []) if (validChannel(name)) chat.join(name);
chat.on('channels', () => writeJson(stateFile, { channels: chat.names }));
setInterval(() => clients.forEach((res) => res.write(': ping\n\n')), 25_000).unref();

// --- Web server --------------------------------------------------------------

const PUBLIC = path.join(import.meta.dirname, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
};
const files = new Map(fs.readdirSync(PUBLIC).map((name) => [
  `/${name}`, { body: fs.readFileSync(path.join(PUBLIC, name)), type: TYPES[path.extname(name)] },
]));
files.set('/', files.get('/index.html'));

const digest = (text) => crypto.createHash('sha256').update(text).digest();
const expected = AUTH && digest(`${env.WEB_AUTHENTICATION_USERNAME}:${env.WEB_AUTHENTICATION_PASSWORD}`);

function authorized(req) {
  if (!AUTH) return true;
  const [scheme, value] = (req.headers.authorization ?? '').split(' ');
  return scheme.toLowerCase() === 'basic'
    && crypto.timingSafeEqual(digest(Buffer.from(value ?? '', 'base64').toString()), expected);
}

async function readBody(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new UserError('Request too large.');
  }
  try {
    return JSON.parse(body || '{}') ?? {};
  } catch {
    throw new UserError('Invalid request.');
  }
}

const actions = {
  async join({ channel }) {
    // Also accepts "#name" and a copied twitch.tv address
    const name = String(channel ?? '').trim().toLowerCase()
      .replace(/^(https?:\/\/)?((www|m)\.)?twitch\.tv\//, '')
      .replace(/^#/, '')
      .replace(/[/?].*$/, '');
    if (!validChannel(name)) throw new UserError('That is not a valid channel name.');
    chat.join(name);
    return { channel: name };
  },
  async leave({ channel }) {
    chat.leave(String(channel));
  },
  async send({ channel, text }) {
    const message = String(text ?? '').trim();
    if (!message) return;
    if ([...message].length > 500) throw new UserError('Messages can have at most 500 characters.');
    // Never post an unsupported command publicly, e.g. "/ban someone"
    if (message.startsWith('/')) throw new UserError('Chat commands are not supported.');
    const roomId = chat.roomId(String(channel));
    if (!roomId) throw new UserError('The channel is not connected yet.');
    await twitch.send(roomId, message);
  },
  login: () => twitch.startLogin(),
  logout: () => twitch.logout(),
};

const server = http.createServer(async (req, res) => {
  const pathname = req.url.split('?')[0];
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https://static-cdn.jtvnw.net; "
    + "frame-ancestors 'self'; base-uri 'none'; form-action 'self'");

  if (pathname === '/healthz') return json(200, { ok: true });
  if (!authorized(req)) {
    // Slow down password guessing
    if (req.headers.authorization) await new Promise((r) => setTimeout(r, 1000));
    res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Chatty", charset="UTF-8"' });
    return res.end('Login required');
  }

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no', // nginx must not hold messages back
    });
    const snapshot = { t: 'snapshot', connected: irc.connected, account: twitch.state, channels: chat.snapshot() };
    res.write(`retry: 2000\ndata: ${JSON.stringify(snapshot)}\n\n`);
    clients.add(res);
    res.on('close', () => clients.delete(res));
    return undefined;
  }

  const action = pathname.startsWith('/api/') ? pathname.slice(5) : '';
  if (req.method === 'POST' && Object.hasOwn(actions, action)) {
    // Other websites cannot make a browser send this type (CSRF protection)
    if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'JSON expected.' });
    try {
      return json(200, (await actions[action](await readBody(req))) ?? {});
    } catch (err) {
      if (err instanceof UserError) return json(400, { error: err.message });
      console.error(err);
      return json(502, { error: `Request failed: ${err.message}` });
    }
  }

  const file = req.method === 'GET' && files.get(pathname);
  if (!file) return json(404, { error: 'Not found.' });
  res.writeHead(200, { 'Content-Type': file.type, 'Cache-Control': 'no-cache' });
  return res.end(file.body);
});
server.on('error', (err) => fail(err.message));
server.listen(PORT, () => {
  console.log(`Chatty Web ${env.BUILD_REVISION || 'dev'} listening on port ${PORT}, logs in ${logDir}`);
  if (!twitch.clientId) console.log('TWITCH_CLIENT_ID is not set: chat can be read but not written.');
  irc.connect();
  twitch.validate();
});

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  irc.stop();
  await log.close();
  process.exit(0);
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
