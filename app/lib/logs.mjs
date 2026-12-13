// Writes chat logs to the same files and in the same format as the Chatty
// desktop app (chatty.util.chatlog), so existing logs simply continue.
import fs from 'node:fs';
import path from 'node:path';

const COMPACT_MAX = 10;
const COMPACT_TIME = 2000;
const pad = (n) => String(n).padStart(2, '0');

const day = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const time = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
/** Date and time as written in the log */
export const logTime = (d) => `${day(d)} ${time(d)}`;
const stamp = (d) => `[${logTime(d)}]`;

function fullStamp(d) {
  const off = -d.getTimezoneOffset();
  const abs = Math.abs(off);
  return `${day(d)} ${time(d)} ${off < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}${pad(abs % 60)}`;
}

/** Filename prefix, like Chatty's "logSplit" setting. */
export function datePrefix(split, now = new Date()) {
  const d = new Date(now);
  if (split === 'weekly') d.setDate(d.getDate() - d.getDay());
  else if (split === 'monthly') d.setDate(1);
  else if (split !== 'daily') return '';
  return `${day(d)}_`;
}

/** Only writes channels that were switched on with setEnabled() or in the constructor. */
export class ChatLog {
  #enabled; // names of the channels that are logged
  #files = new Map(); // channel -> {stream, prefix}
  #compact = new Map(); // channel -> {type, items, start}

  constructor({ dir, channels = [], split = 'never', joinsParts = false, onError = () => {} }) {
    this.#enabled = new Set(channels);
    this.dir = dir;
    this.split = split;
    this.joinsParts = joinsParts;
    this.onError = onError;
    // Collected entries must not wait for the next message to be written
    this.timer = setInterval(() => {
      for (const [channel, c] of this.#compact) if (Date.now() - c.start > COMPACT_TIME) this.#flush(channel);
    }, COMPACT_TIME);
    this.timer.unref();
  }

  get channels() { return [...this.#enabled]; }

  isEnabled(channel) { return this.#enabled.has(channel); }

  /** Switching off finishes the open file, switching on continues it with the next line. */
  async setEnabled(channel, enabled) {
    if (enabled) {
      this.#enabled.add(channel);
      return;
    }
    this.#enabled.delete(channel);
    await this.closeChannel(channel);
  }

  message(channel, nick, text, action) {
    this.line(channel, `<${nick}>${action ? '*' : ''} ${text}`);
  }

  line(channel, text) {
    if (!this.isEnabled(channel)) return;
    this.#flush(channel);
    this.#write(channel, `${stamp(new Date())} ${text}`);
  }

  /** JOIN, PART, BAN and DELETED entries that follow each other share a line. */
  compact(channel, type, info) {
    if (!this.isEnabled(channel)) return;
    if ((type === 'JOIN' || type === 'PART') && !this.joinsParts) return;
    let c = this.#compact.get(channel);
    if (c && (c.type !== type || Date.now() - c.start > COMPACT_TIME)) {
      this.#flush(channel);
      c = null;
    }
    if (!c) {
      c = { type, items: [], start: Date.now() };
      this.#compact.set(channel, c);
    }
    c.items.push(info);
    if (c.items.length >= COMPACT_MAX) this.#flush(channel);
  }

  #flush(channel) {
    const c = this.#compact.get(channel);
    if (!c) return;
    this.#compact.delete(channel);
    this.#write(channel, `${stamp(new Date(c.start))} ${c.type}: ${c.items.join(', ')}`);
  }

  #write(channel, line) {
    const prefix = datePrefix(this.split);
    let file = this.#files.get(channel);
    if (file && file.prefix !== prefix) {
      this.#end(channel);
      file = null;
    }
    if (!file) {
      const target = path.join(this.dir, `${prefix}#${channel}.log`);
      const opened = { stream: fs.createWriteStream(target, { flags: 'a' }), prefix };
      opened.stream.on('error', (err) => {
        // Forget the file so that the next line tries to open it again
        if (this.#files.get(channel) === opened) this.#files.delete(channel);
        this.onError(err);
      });
      this.#files.set(channel, opened);
      opened.stream.write(`# Log started: ${fullStamp(new Date())}\n`);
      file = opened;
    }
    file.stream.write(`${line}\n`);
  }

  #end(channel) {
    const file = this.#files.get(channel);
    if (!file) return Promise.resolve();
    this.#files.delete(channel);
    return new Promise((resolve) => {
      file.stream.on('close', resolve);
      file.stream.end(`# Log closed: ${fullStamp(new Date())}\n-\n`);
    });
  }

  closeChannel(channel) {
    this.#flush(channel);
    return this.#end(channel);
  }

  async close() {
    clearInterval(this.timer);
    for (const channel of [...this.#compact.keys()]) this.#flush(channel);
    await Promise.all([...this.#files.keys()].map((c) => this.#end(c)));
  }
}
