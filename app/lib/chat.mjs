// Channel state: user lists, recent messages, and what goes into the log.
import { EventEmitter } from 'node:events';
import { logTime } from './logs.mjs';
import { PROFILE_SIZE, USER_SIZE, eventSize, own, recentSize } from './size.mjs';

const HISTORY = 500;
const BATCH_TIME = 300; // Twitch reports joins/parts in bursts, show each burst as one line
const CHATTER_TIMEOUT = 30 * 60_000;
const MAX_PROFILES_SIZE = 16_000_000; // bytes per channel, then those who were quiet the longest are forgotten
const MAX_RECENT = 50; // messages per person that are kept when the channel is not logged

export const validChannel = (name) => /^[a-z0-9_]{1,25}$/.test(name);

/** Same symbols as Chatty: ~ broadcaster, & staff, @ mod, ! vip, % sub, $ bits, + turbo */
export function userSymbols(tags) {
  const badges = new Set((tags.badges ?? '').split(',').map((b) => b.split('/')[0]));
  let s = '';
  if (badges.has('vip')) s += '!';
  if (badges.has('subscriber') || badges.has('founder')) s += '%';
  if (badges.has('bits')) s += '$';
  if (tags.turbo === '1') s += '+';
  if (badges.has('broadcaster')) return `~${s}`;
  if (badges.has('staff') || badges.has('admin')) return `&${s}`;
  if (tags.mod === '1' || badges.has('moderator') || badges.has('lead_moderator')) return `@${s}`;
  return s;
}

/** "id:0-4,6-10/id2:12-16" -> [[id, start, end], ...], counted in code points */
export function parseEmotes(tag) {
  if (!tag) return undefined;
  const out = [];
  for (const part of tag.split('/')) {
    const [id, ranges] = part.split(':');
    for (const range of (ranges ?? '').split(',')) {
      const [start, end] = range.split('-').map(Number);
      if (Number.isInteger(start) && Number.isInteger(end)) out.push([own(id), start, end]);
    }
  }
  return out.sort((a, b) => a[1] - b[1]);
}

/** Emits: out(object) with everything browsers need to know; "c" names the channel */
export class Chat extends EventEmitter {
  #channels = new Map();
  #nextId = 1;

  constructor(irc, log) {
    super();
    this.irc = irc;
    this.log = log;
    irc.on('message', (m) => this.#handle(m));
    irc.on('status', (connected) => {
      if (!connected) for (const ch of this.#channels.values()) this.#reset(ch);
      this.emit('out', { t: 'status', connected });
    });
    setInterval(() => this.#expire(), 60_000).unref();
  }

  roomId(name) { return this.#channels.get(name)?.roomId; }

  snapshot(name) {
    const ch = this.#channels.get(name);
    return {
      name, joined: ch.joined, logged: this.log.isEnabled(name), events: ch.events, users: this.#userList(ch),
    };
  }

  /** What chat itself tells about someone: {name, symbols, id, color, months, messages, firstSeen} */
  profile(name, login) {
    const ch = this.#channels.get(name);
    return { ...ch?.users.get(login), ...ch?.profiles.get(login), recent: undefined };
  }

  /** The latest messages and bans that are not in the log, same form as userHistory() */
  recent(name, login) {
    const recent = this.#channels.get(name)?.profiles.get(login)?.recent ?? [];
    return recent.map(({ ts, ...item }) => ({ time: logTime(new Date(ts)), ...item }));
  }

  /** Estimated memory of a channel in bytes */
  memory(name) {
    const ch = this.#channels.get(name);
    return ch.eventsSize + ch.recentSize + ch.users.size * USER_SIZE + ch.profiles.size * PROFILE_SIZE;
  }

  #remember(ch, login, item) {
    const recent = ch.profiles.get(login)?.recent;
    if (!recent || this.log.isEnabled(ch.name)) return;
    const entry = { ts: Date.now(), ...item };
    recent.push(entry);
    ch.recentSize += recentSize(entry);
    if (recent.length > MAX_RECENT) ch.recentSize -= recentSize(recent.shift());
  }

  #forgetOldest(ch) {
    for (const [login, { recent }] of ch.profiles) {
      if (ch.recentSize + ch.profiles.size * PROFILE_SIZE <= MAX_PROFILES_SIZE) return;
      for (const item of recent) ch.recentSize -= recentSize(item);
      ch.profiles.delete(login);
    }
  }

  #userList(ch) {
    return [...ch.users].map(([login, u]) => [login, u.name, u.symbols]);
  }

  join(name) {
    if (this.#channels.has(name)) return;
    this.#channels.set(name, {
      name,
      joined: false,
      roomId: null,
      events: [],
      users: new Map(), // login -> {name, symbols, listed, seen}
      profiles: new Map(), // login -> what the messages of this person said, also after they left
      eventsSize: 0,
      recentSize: 0,
      batch: null,
      batchTimer: null,
    });
    this.irc.join(name);
  }

  leave(name) {
    const ch = this.#channels.get(name);
    if (!ch) return;
    this.#flushBatch(ch);
    this.irc.leave(name);
    this.#channels.delete(name);
    this.log.line(name, `You have left #${name}`);
    this.log.closeChannel(name);
  }

  #reset(ch) {
    this.#flushBatch(ch);
    ch.joined = false;
    ch.users.clear();
    this.emit('out', { t: 'names', c: ch.name, joined: false, users: [] });
  }

  #event(ch, event) {
    const e = { id: this.#nextId++, ts: Date.now(), ...event };
    ch.events.push(e);
    ch.eventsSize += eventSize(e);
    if (ch.events.length > HISTORY) ch.eventsSize -= eventSize(ch.events.shift());
    this.emit('out', { t: 'event', c: ch.name, e });
  }

  #info(ch, text) {
    this.#event(ch, { k: 'info', text });
    this.log.line(ch.name, text);
  }

  #join(ch, login) {
    const known = ch.users.get(login);
    if (known?.listed) return;
    const user = { name: login, symbols: '', ...known, listed: true, seen: Date.now() };
    ch.users.set(login, user);
    this.#membership(ch, 'join', login, user);
  }

  #part(ch, login) {
    const user = ch.users.get(login);
    if (!user) return;
    ch.users.delete(login);
    this.#membership(ch, 'part', login, user);
  }

  #membership(ch, kind, login, { name, symbols }) {
    if (ch.batch && ch.batch.kind !== kind) this.#flushBatch(ch);
    ch.batch ??= { kind, users: [] };
    ch.batch.users.push([login, name, symbols]);
    ch.batchTimer ??= setTimeout(() => this.#flushBatch(ch), BATCH_TIME);
    this.log.compact(ch.name, kind.toUpperCase(), name.toLowerCase() === login ? name : login);
  }

  #flushBatch(ch) {
    clearTimeout(ch.batchTimer);
    ch.batchTimer = null;
    const batch = ch.batch;
    if (!batch) return;
    ch.batch = null;
    const users = batch.kind === 'join' ? { add: batch.users } : { remove: batch.users.map((u) => u[0]) };
    this.emit('out', { t: 'users', c: ch.name, ...users });
    this.#event(ch, { k: batch.kind, users: batch.users.map((u) => [u[0], u[1]]) });
  }

  /** Twitch does not report joins for everyone, so people who write are added too. */
  #touch(ch, from, tags) {
    const profile = ch.profiles.get(from);
    const displayName = tags['display-name']?.trim() || from;
    const login = profile?.login ?? own(from);
    const name = profile?.name === displayName ? profile.name : own(displayName);
    const symbols = userSymbols(tags);
    const old = ch.users.get(login);
    ch.users.set(login, { name, symbols, listed: old?.listed ?? false, seen: Date.now() });
    if (old?.name !== name || old?.symbols !== symbols) {
      this.emit('out', { t: 'users', c: ch.name, add: [[login, name, symbols]] });
    }
    ch.profiles.delete(login); // keeps the most recent ones at the end
    ch.profiles.set(login, {
      login,
      name,
      symbols,
      id: tags['user-id'],
      color: tags.color,
      months: Number(/(?:subscriber|founder)\/(\d+)/.exec(tags['badge-info'])?.[1]) || 0,
      firstSeen: profile?.firstSeen ?? Date.now(),
      messages: (profile?.messages ?? 0) + 1,
      recent: profile?.recent ?? [],
    });
    this.#forgetOldest(ch);
    return { login, name, symbols };
  }

  #expire() {
    const limit = Date.now() - CHATTER_TIMEOUT;
    for (const ch of this.#channels.values()) {
      const gone = [];
      for (const [login, u] of ch.users) if (!u.listed && u.seen < limit) gone.push(login);
      for (const login of gone) ch.users.delete(login);
      if (gone.length) this.emit('out', { t: 'users', c: ch.name, remove: gone });
    }
  }

  #handle({ tags, nick, command, params }) {
    // The channel is at a different position in the replies to NAMES
    const target = { 353: params[2], 366: params[1] }[command] ?? params[0];
    const ch = this.#channels.get(target?.replace(/^#/, ''));
    if (!ch) return;
    const text = own(params[1] ?? '');

    switch (command) {
      case '353':
        for (const entry of params[3].split(' ')) {
          if (!entry || entry === this.irc.nick) continue;
          const login = own(entry);
          ch.users.set(login, { name: login, symbols: '', ...ch.users.get(login), listed: true, seen: Date.now() });
        }
        break;
      case '366':
        ch.joined = true;
        this.emit('out', { t: 'names', c: ch.name, joined: true, users: this.#userList(ch) });
        break;
      case 'JOIN':
        if (nick !== this.irc.nick) this.#join(ch, own(nick));
        break;
      case 'PART':
        if (nick !== this.irc.nick) this.#part(ch, own(nick));
        break;
      case 'ROOMSTATE':
        if (tags['room-id']) ch.roomId = tags['room-id'];
        break;
      case 'PRIVMSG':
        this.#message(ch, nick, text, tags);
        break;
      case 'USERNOTICE': {
        if (tags.login) this.#touch(ch, tags.login, tags);
        if (tags['msg-id'] === 'announcement') {
          this.#info(ch, own(`[Announcement] ${tags['display-name'] || tags.login}: ${text}`));
        } else {
          const parts = [tags['system-msg'], text && `[${text}]`].filter(Boolean);
          if (parts.length) this.#info(ch, own(`[Notification] ${parts.join(' ')}`));
        }
        break;
      }
      case 'NOTICE':
        this.#info(ch, text);
        break;
      case 'CLEARCHAT': {
        if (!text) {
          this.#info(ch, 'Channel was cleared by a moderator.');
          break;
        }
        const duration = Number(tags['ban-duration']) || 0;
        this.#markDeleted(ch, (e) => e.login === text);
        this.#event(ch, { k: 'ban', login: text, name: ch.users.get(text)?.name ?? text, duration });
        this.#remember(ch, text, { ban: true, duration });
        this.log.compact(ch.name, 'BAN', duration ? `${text} (${duration}s)` : text);
        break;
      }
      case 'CLEARMSG':
        this.#markDeleted(ch, (e) => e.mid === tags['target-msg-id']);
        this.log.compact(ch.name, 'DELETED', `${tags.login} (${text})`);
        break;
    }
  }

  #message(ch, from, raw, tags) {
    const { login, name, symbols } = this.#touch(ch, from, tags);
    const action = /^\x01ACTION ([^\x01]*)\x01?$/.exec(raw);
    const text = action ? own(action[1]) : raw;
    const bits = Number(tags.bits) || 0;
    this.#event(ch, {
      k: 'msg',
      mid: own(tags.id),
      login,
      name,
      symbols,
      text,
      color: tags.color || undefined,
      emotes: parseEmotes(tags.emotes),
      action: action ? true : undefined,
      bits: bits || undefined,
    });
    this.#remember(ch, login, { text, action: Boolean(action) });
    // Localized names (e.g. Japanese) are followed by the login name, as in Chatty
    const regular = name.toLowerCase() === login;
    if (bits) this.log.line(ch.name, `BITS: ${regular ? name : login} (${bits})`);
    this.log.message(ch.name, symbols + name + (regular ? '' : ` (${login})`), text, Boolean(action));
  }

  #markDeleted(ch, match) {
    const ids = [];
    for (const e of ch.events) {
      if (e.k === 'msg' && !e.deleted && match(e)) {
        e.deleted = true;
        ids.push(e.id);
      }
    }
    if (ids.length) this.emit('out', { t: 'deleted', c: ch.name, ids });
  }
}
