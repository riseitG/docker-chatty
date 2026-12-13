import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Accounts, REMEMBER_SECONDS, SESSION_SECONDS } from './lib/accounts.mjs';
import { Chat, validChannel } from './lib/chat.mjs';
import { userHistory } from './lib/history.mjs';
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

// WEB_AUTHENTICATION* are the names used by the earlier desktop image. Containers that
// still have them must not end up without a login.
const old = enabled(env.WEB_AUTHENTICATION);
const username = (env.WEB_USERNAME || (old && env.WEB_AUTHENTICATION_USERNAME) || '').trim();
const password = env.WEB_PASSWORD || (old && env.WEB_AUTHENTICATION_PASSWORD) || '';
if (old || username || password) {
  if (!username || !password) fail('For the login, set both WEB_USERNAME and WEB_PASSWORD.');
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
// Everyone has their own channels and Twitch login. The server is connected to
// all channels that at least one person has open. The key '' stands for the admin
// from the settings, and for everybody while the login is disabled.

const HOUR = 3_600_000;
const stateFile = path.join(dataDir, 'state.json');
const authFile = path.join(dataDir, 'auth.json');
const accounts = new Accounts({ dir: dataDir, username, password });
const clients = new Set(); // {res, key, token}

const saved = readJson(stateFile, {});
const savedChannels = saved.channels ?? [];
const savedLogins = readJson(authFile, {});
// Files from before there were users contain the data of the admin directly
const tabs = new Map(Array.isArray(savedChannels) ? [['', savedChannels]] : Object.entries(savedChannels));
const logins = new Map(savedLogins.access ? [['', savedLogins]] : Object.entries(savedLogins.users ?? {}));
const twitches = new Map();

const tabsOf = (key) => tabs.get(key) ?? [];
const isOpen = (name) => [...tabs.values()].some((list) => list.includes(name));

function send(client, frame) {
  // A browser that stopped reading gets dropped and reconnects by itself
  if (client.res.writableLength > 8_000_000) client.res.destroy();
  else client.res.write(frame);
}

/** Channel messages only go to those who have the channel open. */
function broadcast(data, key) {
  if (!clients.size) return;
  const frame = `data: ${JSON.stringify(data)}\n\n`;
  for (const client of clients) {
    if (key !== undefined && client.key !== key) continue;
    if (key === undefined && data.c && !tabsOf(client.key).includes(data.c)) continue;
    send(client, frame);
  }
}

function saveState() {
  writeJson(stateFile, { logged: log.channels, channels: Object.fromEntries(tabs) });
}

function saveTabs(key, list) {
  if (list) tabs.set(key, list);
  else tabs.delete(key);
  saveState();
}

function twitchOf(key) {
  let twitch = twitches.get(key);
  if (!twitch) {
    twitch = new Twitch({ clientId: env.TWITCH_CLIENT_ID?.trim(), auth: logins.get(key) });
    twitch.on('change', () => broadcast({ t: 'account', account: twitch.state }, key));
    twitch.on('save', (auth) => {
      if (auth) logins.set(key, auth);
      else logins.delete(key);
      writeJson(authFile, { users: Object.fromEntries(logins) }, 0o600);
    });
    twitches.set(key, twitch);
  }
  return twitch;
}

function leave(key, name) {
  saveTabs(key, tabsOf(key).filter((n) => n !== name));
  broadcast({ t: 'left', name }, key);
  if (!isOpen(name)) chat.leave(name);
}

/** Closes the connections of people whose session has ended. */
function checkSessions() {
  if (!accounts.enabled) return;
  for (const client of clients) if (!accounts.fromToken(client.token)) client.res.end();
}

const log = new ChatLog({
  dir: logDir,
  channels: (saved.logged ?? []).filter(validChannel),
  split: LOG_SPLIT,
  joinsParts: enabled(env.LOG_JOINS_PARTS),
  onError: (err) => {
    console.error(`Log: ${err.message}`);
    broadcast({ t: 'error', text: `Chat log could not be written: ${err.message}` });
  },
});
const irc = new Irc();
const chat = new Chat(irc, log);

irc.on('status', (connected) => {
  console.log(connected ? 'Connected to Twitch chat' : 'Connection to Twitch chat lost, reconnecting');
});
chat.on('out', (data) => broadcast(data));
for (const [key, list] of tabs) {
  if (key && !accounts.get(key)) tabs.delete(key);
  else tabs.set(key, list.filter(validChannel));
}
for (const name of new Set([...tabs.values()].flat())) chat.join(name);

const validateLogins = () => [...logins.keys()].forEach((key) => twitchOf(key).validate());
setInterval(validateLogins, HOUR).unref();
/** Memory of the channels this person has open, and of the whole server */
const memoryOf = (key) => ({
  channels: Object.fromEntries(tabsOf(key).map((name) => [name, chat.memory(name)])),
  total: process.memoryUsage.rss(),
});
setInterval(() => {
  for (const key of new Set([...clients].map((c) => c.key))) broadcast({ t: 'memory', ...memoryOf(key) }, key);
}, 15_000).unref();

setInterval(() => {
  checkSessions();
  for (const client of clients) send(client, ': ping\n\n');
}, 25_000).unref();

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

const COOKIE = 'chatty_session';
const PUBLIC_FILES = new Set(['/login.html', '/login.js', '/style.css', '/icon.png']);
const ANONYMOUS = { username: null, role: 'admin', builtin: true, key: '' };

const cookie = (req) => req.headers.cookie?.split(/; */).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);

function setCookie(req, res, value, maxAge) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  const age = maxAge === undefined ? '' : `; Max-Age=${maxAge}`;
  res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax${secure}${age}`);
}

/** Behind a reverse proxy in the local network, the last forwarded address is the visitor. */
function clientIp(req) {
  const ip = (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
  const local = /^(10\.|127\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1$|f[cd])/.test(ip);
  return (local && req.headers['x-forwarded-for']?.split(',').pop().trim()) || ip;
}

async function readBody(req) {
  let body = '';
  req.setEncoding('utf8');
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 10_000) throw new UserError('Request too large.');
  }
  try {
    const data = JSON.parse(body || '{}');
    return data && typeof data === 'object' ? data : {};
  } catch {
    throw new UserError('Invalid request.');
  }
}

const channelName = (value) => String(value ?? '').trim().toLowerCase()
  // Also accepts "#name" and a copied twitch.tv address
  .replace(/^(https?:\/\/)?((www|m)\.)?twitch\.tv\//, '')
  .replace(/^#/, '')
  .replace(/[/?].*$/, '');

/** One of the channels this person has open, plus the name of someone in it. */
function person({ channel, login }, { key }) {
  if (!tabsOf(key).includes(channel)) throw new UserError('This channel is not open.');
  if (!validChannel(String(login))) throw new UserError('That is not a valid user name.');
  return { channel, login: String(login) };
}

// Called with the request data and {user, key, req, res}
const actions = {
  join({ channel }, { key }) {
    const name = channelName(channel);
    if (!validChannel(name)) throw new UserError('That is not a valid channel name.');
    if (!tabsOf(key).includes(name)) {
      if (!isOpen(name)) chat.join(name);
      saveTabs(key, [...tabsOf(key), name]);
      broadcast({ t: 'channel', channel: chat.snapshot(name) }, key);
    }
    return { channel: name };
  },
  leave({ channel }, { key }) {
    if (tabsOf(key).includes(channel)) leave(key, channel);
  },
  order({ channels }, { key }) {
    const mine = tabsOf(key);
    const wanted = new Set(Array.isArray(channels) ? channels.filter((n) => mine.includes(n)) : []);
    // Channels opened meanwhile in another window stay at the end
    const list = [...new Set([...wanted, ...mine])];
    saveTabs(key, list);
    broadcast({ t: 'order', channels: list }, key);
  },
  async send({ channel, text }, { key }) {
    const message = String(text ?? '').trim();
    if (!message) return;
    if ([...message].length > 500) throw new UserError('Messages can have at most 500 characters.');
    // Never post an unsupported command publicly, e.g. "/ban someone"
    if (message.startsWith('/')) throw new UserError('Chat commands are not supported.');
    const roomId = tabsOf(key).includes(channel) && chat.roomId(channel);
    if (!roomId) throw new UserError('The channel is not connected yet.');
    await twitchOf(key).send(roomId, message);
  },
  async user(body, { key }) {
    const { channel, login } = person(body, { key });
    const twitch = twitchOf(key);
    const me = twitch.state.login;
    let account = null;
    let note = '';
    if (me) {
      const moderates = me === channel || /^[~@]/.test(chat.profile(channel, me).symbols ?? '');
      try {
        account = await twitch.userInfo(login, chat.roomId(channel), moderates);
        if (!account) note = 'Twitch does not know this account (banned, deleted or renamed).';
      } catch (err) {
        note = err instanceof UserError ? err.message : 'Twitch could not be reached.';
      }
    } else {
      note = 'Log in with Twitch to see the account age and followers.';
    }
    return { chat: chat.profile(channel, login), account, note };
  },
  async history(body, session) {
    const { channel, login } = person(body, session);
    const result = await userHistory(logDir, channel, login, body.cursor);
    // The newest page also has what was not logged
    if (!body.cursor) {
      result.items.push(...chat.recent(channel, login));
      result.items.sort((a, b) => (a.time < b.time ? -1 : Number(a.time > b.time)));
    }
    return result;
  },
  'twitch-login': (_, { key }) => twitchOf(key).startLogin(),
  'twitch-logout': (_, { key }) => twitchOf(key).logout(),

  async password({ current, password: next }, { user, req, res }) {
    if (user.username === null) throw new UserError('The login is disabled.');
    await accounts.changeOwnPassword(user, current, next);
    setCookie(req, res, accounts.token(user.username, SESSION_SECONDS));
    checkSessions();
  },
};

const requireLogin = () => {
  if (!accounts.enabled) throw new UserError('To create users, set WEB_USERNAME and WEB_PASSWORD in the Docker settings.');
};
const notSelf = (username, user) => {
  if (String(username).toLowerCase() === user.key) throw new UserError('You cannot do this to your own account.');
};
const adminActions = {
  // Admins only, because everyone shares the log files
  async logging({ channel, enabled: on }, { user, key }) {
    if (typeof on !== 'boolean' || !tabsOf(key).includes(channel)) throw new UserError('This channel is not open.');
    const done = log.setEnabled(channel, on);
    saveState();
    console.log(`Log of #${channel} switched ${on ? 'on' : 'off'}${user.username ? ` by ${user.username}` : ''}`);
    broadcast({ t: 'logging', c: channel, enabled: on });
    await done;
  },
  users: () => ({ users: accounts.list() }),
  async 'user-create'(body) {
    requireLogin();
    await accounts.create(body);
    console.log(`User created: ${body.username}`);
  },
  async 'user-update'({ username: name, password: next, role, disabled }, { user }) {
    requireLogin();
    notSelf(name, user);
    await accounts.update(name, { password: next, role, disabled });
    checkSessions();
  },
  async 'user-delete'({ username: name }, { user }) {
    requireLogin();
    notSelf(name, user);
    accounts.delete(name);
    console.log(`User deleted: ${name}`);
    checkSessions();
    const key = String(name).toLowerCase();
    const list = tabsOf(key);
    saveTabs(key, null);
    for (const channel of list) if (!isOpen(channel)) chat.leave(channel);
    if (logins.has(key)) await twitchOf(key).logout();
    twitches.delete(key);
  },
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
  const redirect = (target) => {
    res.writeHead(303, { Location: target, 'Cache-Control': 'no-store' });
    res.end();
  };

  const token = cookie(req);
  const user = accounts.enabled ? accounts.fromToken(token) : ANONYMOUS;
  const action = pathname.startsWith('/api/') ? pathname.slice(5) : '';
  const isLogin = action === 'login' && accounts.enabled;
  if (!user && !isLogin && !PUBLIC_FILES.has(pathname)) {
    return action ? json(401, { error: 'Please log in.' }) : redirect('login.html');
  }
  if (user && pathname === '/login.html') return redirect('./');

  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no', // nginx must not hold messages back
    });
    const snapshot = {
      t: 'snapshot',
      connected: irc.connected,
      me: { ...Accounts.public(user), loginEnabled: accounts.enabled },
      account: twitchOf(user.key).state,
      channels: tabsOf(user.key).map((name) => chat.snapshot(name)),
      memory: memoryOf(user.key),
    };
    res.write(`retry: 2000\ndata: ${JSON.stringify(snapshot)}\n\n`);
    const client = { res, key: user.key, token };
    clients.add(client);
    res.on('close', () => clients.delete(client));
    return undefined;
  }

  if (req.method === 'POST' && action) {
    // Other websites cannot make a browser send this type (CSRF protection)
    if (!req.headers['content-type']?.startsWith('application/json')) return json(415, { error: 'JSON expected.' });
    try {
      if (isLogin) {
        const { username: name, password: given, remember } = await readBody(req);
        const { username: found } = await accounts.login(clientIp(req), name, given);
        const seconds = remember ? REMEMBER_SECONDS : SESSION_SECONDS;
        setCookie(req, res, accounts.token(found, seconds), remember ? seconds : undefined);
        return json(200, {});
      }
      if (action === 'logout') {
        setCookie(req, res, '', 0);
        return json(200, {});
      }
      const isAdmin = Object.hasOwn(adminActions, action);
      if (isAdmin && user.role !== 'admin') return json(403, { error: 'Only admins can do this.' });
      const run = isAdmin ? adminActions[action] : Object.hasOwn(actions, action) && actions[action];
      if (!run) return json(404, { error: 'Not found.' });
      return json(200, (await run(await readBody(req), { user, key: user.key, req, res })) ?? {});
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
  console.log(`Chatty ${env.BUILD_REVISION || 'dev'} listening on port ${PORT}, logs in ${logDir}`);
  if (accounts.enabled) console.log(`Login enabled, ${accounts.list().length} user(s)`);
  else console.log('WARNING: No login (WEB_USERNAME and WEB_PASSWORD are not set). Do not make this page public!');
  if (!env.TWITCH_CLIENT_ID?.trim()) console.log('TWITCH_CLIENT_ID is not set: chat can be read but not written.');
  irc.connect();
  validateLogins();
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
