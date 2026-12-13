const MAX_LINES = 500;
const MAX_NAMES = 30; // per join/part line
const $ = (selector) => document.querySelector(selector);
const lines = $('#lines');
const sendForm = $('#send');
const input = sendForm.elements.text;
const dark = matchMedia('(prefers-color-scheme: dark)');

const channels = new Map(); // name -> {name, joined, events, users: Map(login -> [login, name, symbols]), unread, draft}
let active = null;
let account = { configured: false, login: null, pending: null, error: '' };
let online = false; // browser <-> server
let connected = false; // server <-> Twitch
let follow = true; // keep scrolled to the newest line

function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

// --- Preferences -------------------------------------------------------------

function load(key, fallback) {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

function toggle(id, className, initial) {
  const button = $(id);
  const apply = (on) => {
    button.setAttribute('aria-pressed', on);
    document.body.classList.toggle(className, !on);
    if (follow) toBottom();
  };
  apply(load(className, initial) === '1');
  button.onclick = () => {
    const on = button.getAttribute('aria-pressed') !== 'true';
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

async function api(action, data = {}) {
  let res;
  try {
    res = await fetch(`api/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  } catch {
    showError('The server cannot be reached.');
    return null;
  }
  const result = await res.json().catch(() => ({}));
  if (res.ok) return result;
  showError(result.error ?? `Request failed (${res.status}).`);
  return null;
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
    account = m.account;
    const wanted = active ?? load('channel', '');
    if (active) channels.get(active) && (channels.get(active).draft = input.value);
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
    channels.delete(m.c);
    if (active === m.c) open([...channels.keys()][0] ?? null);
    renderTabs();
  },
  event(m, ch) {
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
    // The browser retries by itself, except after an HTTP error
    if (source.readyState === EventSource.CLOSED) setTimeout(connect, 5000);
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

function appendText(parent, text) {
  let last = 0;
  for (const match of text.matchAll(/https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]']/g)) {
    parent.append(text.slice(last, match.index));
    const a = el('a', '', match[0]);
    a.href = match[0];
    a.target = '_blank';
    a.rel = 'noreferrer noopener';
    parent.append(a);
    last = match.index + match[0].length;
  }
  parent.append(text.slice(last));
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

function nickButton(className, login, name) {
  const button = el('button', className, name);
  button.type = 'button';
  button.title = name.toLowerCase() === login ? `Mention ${name}` : `Mention ${name} (${login})`;
  button.onclick = () => mention(login, name);
  return button;
}

function mention(login, name) {
  if (input.disabled) return;
  const nick = name.toLowerCase() === login ? name : login;
  const gap = input.value && !input.value.endsWith(' ') ? ' ' : '';
  input.value += `${gap}@${nick} `;
  input.focus();
}

/** Twitch can report hundreds of people at once, so long lists start collapsed. */
function nameList(names) {
  const span = el('span', '', names.slice(0, MAX_NAMES).join(', '));
  if (names.length > MAX_NAMES) {
    const more = el('button', 'more', `and ${names.length - MAX_NAMES} more`);
    more.type = 'button';
    more.onclick = () => { span.textContent = names.join(', '); };
    span.append(' ', more);
  }
  return span;
}

function line(e) {
  const at = new Date(e.ts);
  const time = el('time', '', at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  time.title = at.toLocaleString();
  const row = el('div', `row ${e.k}`, time);
  row.dataset.id = e.id;
  switch (e.k) {
    case 'msg': {
      if (e.symbols) row.append(el('span', 'sym', e.symbols));
      const nick = nickButton('nick', e.login, e.name);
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
      row.append(el('b', '', e.k === 'join' ? 'Joined: ' : 'Left: '), nameList(e.names));
      break;
    case 'ban':
      row.append(e.duration ? `${e.name} was timed out for ${e.duration} s` : `${e.name} was banned`);
      break;
    default:
      appendText(row, e.text);
  }
  return row;
}

const toBottom = () => { lines.scrollTop = lines.scrollHeight; };

function addLine(e) {
  lines.append(line(e));
  // While someone reads older messages, removing lines would move the text
  if (follow) {
    while (lines.childElementCount > MAX_LINES) lines.firstElementChild.remove();
    toBottom();
  }
}

function renderLines() {
  lines.replaceChildren(...(channels.get(active)?.events ?? []).map(line));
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
      const button = nickButton('user', login, name);
      if (symbols) button.prepend(el('span', 'sym', symbols));
      nodes.push(button);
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
  active = name;
  const ch = channels.get(name);
  if (ch) {
    ch.unread = false;
    store('channel', name);
  }
  input.value = ch?.draft ?? '';
  document.title = name ? `#${name} - Chatty` : 'Chatty';
  $('#empty').hidden = Boolean(name);
  $('#user-list').scrollTop = 0;
  renderTabs();
  renderLines();
  renderUsers();
  renderInput();
}

function renderTabs() {
  $('#tabs').replaceChildren(...[...channels.values()].map((ch) => {
    const select = el('button', 'open', `#${ch.name}`);
    select.onclick = () => open(ch.name);
    if (ch.name === active) select.setAttribute('aria-current', 'true');
    if (!ch.joined) select.title = 'Not connected. Does this channel exist?';
    const close = el('button', 'close', '×');
    close.title = `Leave #${ch.name}`;
    close.setAttribute('aria-label', close.title);
    close.onclick = () => {
      if (confirm(`Leave #${ch.name}? The channel will no longer be logged.`)) api('leave', { channel: ch.name });
    };
    const tab = el('div', 'tab', select, close);
    tab.classList.toggle('active', ch.name === active);
    tab.classList.toggle('unread', ch.unread);
    tab.classList.toggle('offline', !ch.joined);
    return tab;
  }));
}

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
  sendForm.querySelector('button').disabled = !ready;
  input.placeholder = !active ? 'No channel open'
    : account.login ? `Message #${active} as ${account.login}`
      : 'Log in with Twitch to write';
}

function renderAccount() {
  $('#account').textContent = account.login ? `Log out ${account.login}` : 'Log in';
  renderInput();
  renderBanner();
  const dialog = $('#login');
  if (account.login) {
    dialog.close();
    return;
  }
  const body = $('#login-body');
  if (!account.configured) {
    body.replaceChildren(
      el('p', '', 'Reading works without a login. To write, the container needs the client ID of a Twitch app in the variable TWITCH_CLIENT_ID. The README explains how to get one.'),
    );
  } else if (account.pending) {
    const link = el('a', '', 'Open Twitch');
    link.href = account.pending.url;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    body.replaceChildren(
      el('p', '', link, ' and confirm this code:'),
      el('p', 'code', account.pending.code),
      el('p', '', 'This window closes by itself once you are logged in.'),
    );
  } else {
    const start = el('button', '', 'Get a login code');
    start.onclick = async () => {
      start.disabled = true;
      if (!await api('login')) start.disabled = false;
    };
    body.replaceChildren(...(account.error ? [el('p', '', account.error)] : []), start);
  }
}

$('#account').onclick = () => {
  if (!account.login) {
    $('#login').showModal();
    if (account.configured && !account.pending) api('login');
  } else if (confirm(`Log out ${account.login}?`)) api('logout');
};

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
renderAccount();
connect();
