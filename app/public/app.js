import { openAccount, renderMe, renderTwitch } from './account.js';
import { closePerson, openPerson, personEvent } from './person.js';
import { sortable } from './sortable.js';
import { $, appendText, button, el, request, toLogin } from './ui.js';

const MAX_LINES = 500;
const MAX_NAMES = 30; // per join/part line
const lines = $('#lines');
const sendForm = $('#send');
const input = sendForm.elements.text;
const dark = matchMedia('(prefers-color-scheme: dark)');

const channels = new Map(); // name -> {name, joined, events, users: Map(login -> [login, name, symbols]), unread, draft}
let active = null;
let account = { configured: false, login: null, pending: null, error: '' }; // Twitch
let memory = { channels: {}, total: 0 }; // bytes
let admin = false; // may switch the log
let online = false; // browser <-> server
let connected = false; // server <-> Twitch
let follow = true; // keep scrolled to the newest line

// --- Preferences -------------------------------------------------------------

function load(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

function toggle(id, className, initial) {
  const control = $(id);
  const apply = (on) => {
    control.setAttribute('aria-pressed', on);
    document.body.classList.toggle(className, !on);
    if (follow) toBottom();
  };
  apply(load(className, initial) === '1');
  control.onclick = () => {
    const on = control.getAttribute('aria-pressed') !== 'true';
    store(className, on ? '1' : '0');
    apply(on);
    renderUsersSoon();
  };
}

// --- Server ------------------------------------------------------------------

let notice = '';
let noticeTimer;
function showError(text) {
  notice = text;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { notice = ''; renderBanner(); }, 8000);
  renderBanner();
}

/** Calls the server and shows an error as a banner. Returns null if it failed. */
async function api(action, data) {
  try {
    return await request(action, data);
  } catch (err) {
    showError(err.message);
    return null;
  }
}

const toChannel = (c) => ({ ...c, users: new Map(c.users.map((u) => [u[0], u])), unread: false, draft: '' });

const handlers = {
  snapshot(m) {
    const old = new Map(channels);
    channels.clear();
    for (const c of m.channels) {
      const before = old.get(c.name);
      channels.set(c.name, { ...toChannel(c), unread: before?.unread ?? false, draft: before?.draft ?? '' });
    }
    connected = m.connected;
    memory = m.memory;
    account = m.account;
    renderMe(m.me);
    admin = m.me.role === 'admin';
    const wanted = active ?? load('channel', '');
    if (channels.has(active)) channels.get(active).draft = input.value;
    active = null;
    open(channels.has(wanted) ? wanted : [...channels.keys()][0] ?? null);
    renderAccount();
  },
  channel(m) {
    channels.set(m.channel.name, toChannel(m.channel));
    if (!active) open(m.channel.name);
    renderTabs();
  },
  left(m) {
    channels.delete(m.name);
    if (active === m.name) open([...channels.keys()][0] ?? null);
    renderTabs();
  },
  order(m) {
    const old = new Map(channels);
    channels.clear();
    for (const name of m.channels) if (old.has(name)) channels.set(name, old.get(name));
    renderTabs();
  },
  event(m, ch) {
    personEvent(m.c, m.e);
    ch.events.push(m.e);
    if (ch.events.length > MAX_LINES) ch.events.shift();
    if (m.c === active) addLine(m.e);
    else if (m.e.k === 'msg' && !ch.unread) {
      ch.unread = true;
      renderTabs();
    }
  },
  deleted(m, ch) {
    const ids = new Set(m.ids);
    for (const e of ch.events) if (ids.has(e.id)) e.deleted = true;
    if (m.c === active) for (const id of ids) lines.querySelector(`[data-id="${id}"]`)?.classList.add('deleted');
  },
  names(m, ch) {
    ch.joined = m.joined;
    ch.users = new Map(m.users.map((u) => [u[0], u]));
    renderTabs();
    if (m.c === active) {
      renderUsersSoon();
      renderInput();
    }
  },
  users(m, ch) {
    for (const u of m.add ?? []) ch.users.set(u[0], u);
    for (const login of m.remove ?? []) ch.users.delete(login);
    if (m.c === active) renderUsersSoon();
  },
  status(m) {
    connected = m.connected;
    renderBanner();
  },
  account(m) {
    account = m.account;
    renderAccount();
  },
  memory(m) {
    memory = m;
    renderMemory();
  },
  logging(m, ch) {
    ch.logged = m.enabled;
    if (m.c === active) renderLog();
  },
  error(m) { showError(m.text); },
};

function connect() {
  const source = new EventSource('api/events');
  source.onopen = () => {
    online = true;
    renderBanner();
  };
  source.onmessage = ({ data }) => {
    const m = JSON.parse(data);
    const ch = m.c ? channels.get(m.c) : null;
    if (m.c && !ch) return;
    handlers[m.t]?.(m, ch);
  };
  source.onerror = () => {
    online = false;
    renderBanner();
    // The browser retries by itself, except after an HTTP error such as an ended session
    if (source.readyState === EventSource.CLOSED) {
      setTimeout(async () => {
        const res = await fetch('./', { redirect: 'manual', cache: 'no-store' }).catch(() => null);
        if (res?.type === 'opaqueredirect') toLogin();
        else connect();
      }, 2000);
    }
  };
}

// --- Chat lines --------------------------------------------------------------

const FALLBACK = ['#ff4f4f', '#5b8cff', '#35b56a', '#d9822b', '#b36bff', '#21a8a8', '#e0559c', '#9a9a2e'];

/** Keeps the colour people chose, but shifts its lightness so that it stays readable. */
function nickColor(color, login) {
  if (!/^#[0-9a-f]{6}$/i.test(color ?? '')) {
    let hash = 0;
    for (const c of login) hash = (hash * 31 + c.charCodeAt(0)) >>> 0;
    color = FALLBACK[hash % FALLBACK.length];
  }
  return dark.matches
    ? `oklch(from ${color} max(l, .72) c h)`
    : `oklch(from ${color} min(l, .52) c h)`;
}

function messageText(e) {
  const span = el('span', 'text');
  const chars = Array.from(e.text); // emote positions count code points
  let pos = 0;
  for (const [id, start, end] of e.emotes ?? []) {
    if (start < pos || end >= chars.length) continue;
    appendText(span, chars.slice(pos, start).join(''));
    const img = el('img');
    const base = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(id)}/default/${dark.matches ? 'dark' : 'light'}`;
    img.alt = chars.slice(start, end + 1).join('');
    img.title = img.alt;
    img.src = `${base}/1.0`;
    img.srcset = `${base}/1.0 1x, ${base}/2.0 2x`;
    img.onload = () => { if (follow) toBottom(); };
    span.append(img);
    pos = end + 1;
  }
  appendText(span, chars.slice(pos).join(''));
  return span;
}

/** A name that opens the information about this person. */
function nickButton(className, login, name, symbols) {
  const node = button(name, () => openPerson({
    channel: active,
    login,
    name,
    symbols: channels.get(active)?.users.get(login)?.[2] ?? symbols,
    logged: channels.get(active)?.logged,
    onMention: account.login ? () => mention(login, name) : null,
  }), className);
  if (name.toLowerCase() !== login) node.title = login;
  return node;
}

function mention(login, name) {
  const nick = name.toLowerCase() === login ? name : login;
  const gap = input.value && !input.value.endsWith(' ') ? ' ' : '';
  input.value += `${gap}@${nick} `;
  input.focus();
}

/** Twitch can report hundreds of people at once, so long lists start collapsed. */
function nameList(users, limit = MAX_NAMES) {
  const span = el('span', 'names');
  users.slice(0, limit).forEach(([login, name], i) => {
    span.append(i ? ', ' : '', nickButton('nick', login, name));
  });
  if (users.length > limit) {
    span.append(' ', button(`and ${users.length - limit} more`, () => span.replaceWith(nameList(users, Infinity)), 'more'));
  }
  return span;
}

function line(e) {
  const at = new Date(e.ts);
  const time = el('time', '', at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  time.title = at.toLocaleString();
  const row = el('div', `row ${e.k}`, time);
  row.dataset.id = e.id;
  row.event = e;
  switch (e.k) {
    case 'msg': {
      if (e.symbols) row.append(el('span', 'sym', e.symbols));
      const nick = nickButton('nick', e.login, e.name, e.symbols);
      nick.style.color = nickColor(e.color, e.login);
      row.append(nick, e.action ? ' ' : ': ');
      if (e.bits) row.append(el('span', 'bits', `${e.bits} bits`));
      row.append(messageText(e));
      row.classList.toggle('action', Boolean(e.action));
      row.classList.toggle('deleted', Boolean(e.deleted));
      break;
    }
    case 'join':
    case 'part':
      row.append(el('b', '', e.k === 'join' ? 'Joined: ' : 'Left: '), nameList(e.users));
      break;
    case 'ban':
      row.append(
        nickButton('nick', e.login, e.name),
        e.duration ? ` was timed out for ${e.duration} s` : ' was banned',
      );
      break;
    default:
      appendText(row, e.text);
  }
  return row;
}

// --- Filter: only looks at the loaded lines, in the browser -------------------

const filterField = $('#chat-filter');
let filterChannel = null;

const matches = (e, text) => !text
  || [e.name, e.login, e.text, ...(e.users ?? []).flat()].some((part) => part?.toLowerCase().includes(text));

function applyFilter(rows = lines.children) {
  const text = filterField.value.trim().toLowerCase();
  for (const row of rows) row.hidden = !matches(row.event, text);
  $('#no-match').hidden = !text || Boolean(lines.querySelector('.row:not([hidden])'));
}
filterField.oninput = () => {
  applyFilter();
  toBottom();
};

const toBottom = () => { lines.scrollTop = lines.scrollHeight; };

function addLine(e) {
  const row = line(e);
  lines.append(row);
  applyFilter([row]);
  // While someone reads older messages, removing lines would move the text
  if (follow) {
    while (lines.childElementCount > MAX_LINES) lines.firstElementChild.remove();
    toBottom();
  }
}

function renderLines() {
  lines.replaceChildren(...(channels.get(active)?.events ?? []).map(line));
  applyFilter();
  follow = true;
  $('#latest').hidden = true;
  toBottom();
}

lines.onscroll = () => {
  follow = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
  $('#latest').hidden = follow;
};
$('#latest').onclick = renderLines;
new ResizeObserver(() => { if (follow) toBottom(); }).observe(lines);
dark.onchange = renderLines;

// --- User list ---------------------------------------------------------------

const GROUPS = [
  ['Broadcaster', (s) => s.startsWith('~')],
  ['Staff', (s) => s.startsWith('&')],
  ['Moderators', (s) => s.startsWith('@')],
  ['VIPs', (s) => s.includes('!')],
  ['Viewers', () => true],
];
let usersTimer = null;

function renderUsersSoon() {
  usersTimer ??= setTimeout(renderUsers, 250);
}

function renderUsers() {
  clearTimeout(usersTimer);
  usersTimer = null;
  const users = [...(channels.get(active)?.users.values() ?? [])];
  $('#user-count').textContent = `${users.length} ${users.length === 1 ? 'user' : 'users'}`;
  if (document.body.classList.contains('hide-users')) return;

  const filter = $('#filter').value.trim().toLowerCase();
  const groups = GROUPS.map(() => []);
  for (const u of users) {
    if (filter && !u[0].includes(filter) && !u[1].toLowerCase().includes(filter)) continue;
    groups[GROUPS.findIndex(([, test]) => test(u[2]))].push(u);
  }
  const nodes = [];
  groups.forEach((group, i) => {
    if (!group.length) return;
    nodes.push(el('h3', '', `${GROUPS[i][0]} (${group.length})`));
    group.sort((a, b) => (a[0] < b[0] ? -1 : 1));
    for (const [login, name, symbols] of group) {
      const node = nickButton('user', login, name, symbols);
      if (symbols) node.prepend(el('span', 'sym', symbols));
      nodes.push(node);
    }
  });
  if (active && !users.length) {
    nodes.push(el('p', '', 'No names yet. Twitch sends them with a delay of up to a few minutes, and sends no full list for channels with more than 1000 viewers. People who write appear here right away.'));
  }
  const list = $('#user-list');
  const top = list.scrollTop;
  list.replaceChildren(...nodes);
  list.scrollTop = top;
}
$('#filter').oninput = renderUsers;

// --- Tabs, status and account ------------------------------------------------

function open(name) {
  if (active === name && name) return;
  if (channels.has(active)) channels.get(active).draft = input.value;
  closePerson();
  active = name;
  const ch = channels.get(name);
  if (ch) {
    ch.unread = false;
    store('channel', name);
  }
  input.value = ch?.draft ?? '';
  document.title = name ? `#${name} - Chatty` : 'Chatty';
  $('#empty').hidden = Boolean(name);
  $('#chat-head').hidden = !name;
  if (name !== filterChannel) filterField.value = ''; // but keep it after a reconnect
  filterChannel = name;
  $('#user-list').scrollTop = 0;
  renderTabs();
  renderLines();
  renderUsers();
  renderInput();
  renderLog();
}

const tabs = $('#tabs');
const drag = sortable(tabs, (moved) => {
  if (moved) saveOrder([...tabs.children].map((tab) => tab.dataset.name));
  else renderTabs();
});

function saveOrder(names) {
  handlers.order({ channels: names });
  api('order', { channels: names });
}

// With the keyboard: Ctrl+Shift+Left/Right moves the focused tab
tabs.onkeydown = (event) => {
  const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
  const name = event.target.closest('.tab')?.dataset.name;
  if (!step || !name || !event.ctrlKey || !event.shiftKey) return;
  event.preventDefault();
  const names = [...channels.keys()];
  const from = names.indexOf(name);
  const to = from + step;
  if (!names[to]) return;
  [names[from], names[to]] = [names[to], names[from]];
  saveOrder(names);
  tabs.children[to].querySelector('.open').focus();
};

function formatSize(bytes) {
  if (bytes < 1e6) return `${Math.ceil(bytes / 1000)} KB`;
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

/** Only changes the texts, so that the tabs need not be built again. */
function renderMemory() {
  for (const tab of tabs.children) {
    const bytes = memory.channels[tab.dataset.name];
    tab.querySelector('.memory').textContent = bytes === undefined ? '' : formatSize(bytes);
    tab.title = bytes === undefined ? '' : `Memory: about ${formatSize(bytes)} for this channel, ${formatSize(memory.total)} for the whole server`;
  }
}

function renderTabs() {
  if (drag.dragging) return; // drawn again after the drop
  tabs.replaceChildren(...[...channels.values()].map((ch) => {
    const select = button(`#${ch.name}`, () => open(ch.name), 'open');
    select.append(el('span', 'memory'));
    if (!ch.joined) select.title = 'Not connected. Does this channel exist?';
    if (ch.name === active) select.setAttribute('aria-current', 'true');
    const close = button('\u00d7', () => {
      const note = ch.logged ? ' It will no longer be logged, unless another user has it open.' : '';
      if (confirm(`Close #${ch.name}?${note}`)) {
        api('leave', { channel: ch.name });
      }
    }, 'close');
    close.title = `Close #${ch.name}`;
    close.setAttribute('aria-label', close.title);
    const tab = el('div', 'tab', select, close);
    tab.dataset.name = ch.name;
    tab.classList.toggle('active', ch.name === active);
    tab.classList.toggle('unread', ch.unread);
    tab.classList.toggle('offline', !ch.joined);
    return tab;
  }));
  renderMemory();
}

/** Whether the open channel is written to the log files. Only admins can switch it. */
function renderLog() {
  const ch = channels.get(active);
  const control = $('#log');
  control.hidden = !ch;
  if (!ch) return;
  control.textContent = ch.logged ? 'Log: on' : 'Log: off';
  control.setAttribute('aria-pressed', Boolean(ch.logged));
  control.disabled = !admin;
  const state = ch.logged ? `#${ch.name} is written to the log files.` : `#${ch.name} is not logged.`;
  control.title = `${state} ${admin ? `Click to switch ${ch.logged ? 'off' : 'on'}.` : 'Only admins can change this.'}`;
}
$('#log').onclick = () => {
  const ch = channels.get(active);
  api('logging', { channel: ch.name, enabled: !ch.logged });
};

function renderBanner() {
  const text = notice
    || (!online && 'Connection to the server lost. Reconnecting…')
    || (!connected && 'Not connected to Twitch. Reconnecting…');
  $('#banner').hidden = !text;
  $('#banner').textContent = text || '';
}

function renderInput() {
  const ready = Boolean(active && account.login);
  input.disabled = !ready;
  $('#send-button').disabled = !ready;
  $('#connect').hidden = !active || Boolean(account.login);
  input.placeholder = !active ? 'No channel open'
    : account.login ? `Message #${active} as ${account.login}`
      : 'Connect Twitch to write';
}

function renderAccount() {
  renderTwitch(account);
  renderInput();
  renderBanner();
}
$('#connect').onclick = openAccount;

$('#join').onsubmit = async (event) => {
  event.preventDefault();
  const field = event.target.elements.channel;
  if (!field.value.trim()) return;
  const result = await api('join', { channel: field.value });
  if (!result) return;
  field.value = '';
  // The server announces the channel before it answers, but the order is not guaranteed here
  if (!channels.has(result.channel)) {
    channels.set(result.channel, toChannel({ name: result.channel, joined: false, events: [], users: [] }));
  }
  open(result.channel);
};

let sending = false;
sendForm.onsubmit = async (event) => {
  event.preventDefault();
  const text = input.value;
  if (sending || !text.trim()) return;
  sending = true;
  const channel = active;
  const ok = await api('send', { channel, text });
  sending = false;
  if (!ok) return; // keep the text so that it can be sent again
  if (active === channel && input.value === text) input.value = '';
  else if (channels.get(channel)?.draft === text) channels.get(channel).draft = '';
};

toggle('#toggle-joins', 'hide-joins', '1');
toggle('#toggle-users', 'hide-users', matchMedia('(max-width: 720px)').matches ? '0' : '1');
connect();
