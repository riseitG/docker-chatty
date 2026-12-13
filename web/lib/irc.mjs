// Twitch chat over IRC/WebSocket. Reading works anonymously, so this connection
// never needs a token. Sending goes through the Twitch API (see twitch.mjs).
import { EventEmitter } from 'node:events';

const SERVER = 'wss://irc-ws.chat.twitch.tv:443';
const JOINS_PER_WINDOW = 18; // Twitch allows 20 per 10 seconds
const JOIN_WINDOW = 11_000;
const PING_INTERVAL = 60_000;
const DEAD_AFTER = 100_000;

const UNESCAPE = { ':': ';', s: ' ', '\\': '\\', r: '\r', n: '\n' };

export function parseLine(line) {
  const msg = { tags: {}, nick: '', command: '', params: [] };
  let rest = line;
  if (rest.startsWith('@')) {
    const end = rest.indexOf(' ');
    for (const part of rest.slice(1, end).split(';')) {
      const eq = part.indexOf('=');
      if (eq < 0) msg.tags[part] = '';
      else msg.tags[part.slice(0, eq)] = part.slice(eq + 1).replace(/\\(.?)/g, (_, c) => UNESCAPE[c] ?? c);
    }
    rest = rest.slice(end + 1);
  }
  if (rest.startsWith(':')) {
    const end = rest.indexOf(' ');
    msg.nick = rest.slice(1, end).split('!')[0];
    rest = rest.slice(end + 1);
  }
  const trailing = rest.indexOf(' :');
  const head = trailing < 0 ? rest : rest.slice(0, trailing);
  const words = head.split(' ').filter(Boolean);
  msg.command = words.shift() ?? '';
  msg.params = words;
  if (trailing >= 0) msg.params.push(rest.slice(trailing + 2));
  return msg;
}

/** Emits: status(connected), message(parsed message) */
export class Irc extends EventEmitter {
  #ws = null;
  #wanted = new Set();
  #queue = [];
  #joinTimer = null;
  #pingTimer = null;
  #retryTimer = null;
  #retryDelay = 1000;
  #lastData = 0;
  #ready = false;
  #stopped = false;

  constructor(url = SERVER) {
    super();
    this.url = url;
    this.nick = `justinfan${10000 + Math.floor(Math.random() * 80000)}`;
  }

  get connected() { return this.#ready; }

  connect() {
    const ws = new WebSocket(this.url);
    this.#ws = ws;
    this.#lastData = Date.now();
    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands twitch.tv/membership');
      ws.send(`NICK ${this.nick}`);
    };
    ws.onmessage = ({ data }) => {
      this.#lastData = Date.now();
      for (const line of String(data).split('\r\n')) if (line) this.#handle(parseLine(line));
    };
    ws.onclose = () => this.#lost(ws);
    ws.onerror = () => this.#lost(ws);
    this.#pingTimer = setInterval(() => {
      if (Date.now() - this.#lastData > DEAD_AFTER) this.#lost(ws);
      else if (ws.readyState === WebSocket.OPEN) ws.send('PING :chatty-web');
    }, PING_INTERVAL);
  }

  #handle(msg) {
    if (msg.command === 'PING') {
      this.#ws?.send(`PONG :${msg.params[0] ?? ''}`);
      return;
    }
    if (msg.command === 'RECONNECT') {
      this.#lost(this.#ws);
      return;
    }
    if (msg.command === '001') {
      this.#ready = true;
      this.#retryDelay = 1000;
      this.#queue = [...this.#wanted];
      this.emit('status', true);
      this.#flushJoins();
    }
    this.emit('message', msg);
  }

  #lost(ws) {
    if (!ws || ws !== this.#ws) return; // already replaced
    this.#ws = null;
    ws.onopen = null;
    ws.onmessage = null;
    ws.onclose = null;
    ws.onerror = () => {};
    try { ws.close(); } catch { /* already closed */ }
    clearInterval(this.#pingTimer);
    clearTimeout(this.#joinTimer);
    this.#joinTimer = null;
    const wasReady = this.#ready;
    this.#ready = false;
    if (this.#stopped) return;
    if (wasReady) this.emit('status', false);
    this.#retryTimer = setTimeout(() => this.connect(), this.#retryDelay);
    this.#retryDelay = Math.min(this.#retryDelay * 2, 60_000);
  }

  #flushJoins() {
    if (this.#joinTimer || !this.#ready || !this.#queue.length) return;
    const batch = this.#queue.splice(0, JOINS_PER_WINDOW);
    this.#ws.send(`JOIN ${batch.map((c) => `#${c}`).join(',')}`);
    this.#joinTimer = setTimeout(() => {
      this.#joinTimer = null;
      this.#flushJoins();
    }, JOIN_WINDOW * (batch.length / JOINS_PER_WINDOW));
  }

  join(channel) {
    if (this.#wanted.has(channel)) return;
    this.#wanted.add(channel);
    if (this.#ready) this.#queue.push(channel);
    this.#flushJoins();
  }

  leave(channel) {
    this.#wanted.delete(channel);
    this.#queue = this.#queue.filter((c) => c !== channel);
    if (this.#ready) this.#ws.send(`PART #${channel}`);
  }

  stop() {
    this.#stopped = true;
    clearTimeout(this.#retryTimer);
    this.#lost(this.#ws);
  }
}
