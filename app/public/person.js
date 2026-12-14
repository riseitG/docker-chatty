// The window with information about one person and their messages from the log.
import { $, appendText, button, el, link, request } from './ui.js';

const DAY = 86_400_000;
const panel = $('#person');
let current = null; // {channel, login, list, loaded, filter}

function ago(date) {
  const days = Math.floor((Date.now() - date) / DAY);
  if (days < 1) return 'today';
  if (days < 60) return `${days} ${days === 1 ? 'day' : 'days'} ago`;
  const months = Math.floor(days / 30.44);
  if (months < 24) return `${months} months ago`;
  return `${(days / 365.25).toFixed(1)} years ago`;
}

function dateFact(value) {
  const date = new Date(value);
  return `${date.toLocaleDateString()} (${ago(date)})`;
}

/** Same form as in the log: "2026-12-13 13:41:02" */
function logTime(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function closePerson() {
  panel.hidden = true;
  current = null;
}

function entry(item) {
  const [, day, time] = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)$/.exec(item.time) ?? [null, '', item.time];
  const row = el('div', 'entry', el('time', '', time));
  row.dataset.day = day;
  if (item.ban) {
    row.classList.add('ban');
    row.append(item.duration ? `Timed out for ${item.duration} s` : 'Banned');
  } else {
    const text = el('span', item.action ? 'me' : '');
    appendText(text, item.text);
    row.append(text);
  }
  return row;
}

/** Shows the loaded entries that match the filter, with a heading per day. */
function update({ list, filter }) {
  for (const node of list.querySelectorAll('h3, .none')) node.remove();
  const text = filter.value.trim().toLowerCase();
  let last = '';
  let found = false;
  for (const row of list.querySelectorAll('.entry')) {
    row.hidden = !row.lastChild.textContent.toLowerCase().includes(text);
    if (row.hidden) continue;
    found = true;
    const { day } = row.dataset;
    if (!day || day === last) continue;
    last = day;
    const [y, m, d] = day.split('-').map(Number);
    row.before(el('h3', '', new Date(y, m - 1, d).toLocaleDateString([], { dateStyle: 'full' })));
  }
  if (!found) list.append(el('p', 'none', text ? 'No loaded message matches.' : 'No messages found.'));
}

/** Adds what the person writes while the window is open. */
export function personEvent(channel, e) {
  if (!current?.loaded || current.channel !== channel || current.login !== e.login) return;
  if (e.k !== 'msg' && e.k !== 'ban') return;
  const { list } = current;
  const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(entry({
    time: logTime(new Date(e.ts)), text: e.text, action: e.action, ban: e.k === 'ban', duration: e.duration,
  }));
  update(current);
  if (atEnd) list.scrollTop = list.scrollHeight;
}

async function loadHistory(view, cursor) {
  const { list } = view;
  const older = list.querySelector('.older');
  if (older) older.disabled = true;
  let result;
  try {
    result = await request('history', { channel: view.channel, login: view.login, cursor });
  } catch (err) {
    older?.remove();
    list.prepend(button(`${err.message} Try again`, () => loadHistory(view, cursor), 'older'));
    return;
  }
  if (current !== view) return;
  const fromEnd = list.scrollHeight - list.scrollTop;
  older?.remove();
  list.prepend(...result.items.map(entry));
  if (result.cursor) list.prepend(button('Load older messages', () => loadHistory(view, result.cursor), 'older'));
  update(view);
  list.scrollTop = list.scrollHeight - (cursor ? fromEnd : 0);
  view.loaded = true;
}

function facts({ chat, account, note }) {
  const rows = [];
  if (account) {
    rows.push(['Account created', dateFact(account.created)]);
    if (account.followers !== undefined) rows.push(['Followers', account.followers.toLocaleString()]);
    if (account.followedAt) rows.push(['Following since', dateFact(account.followedAt)]);
    else if (account.followedAt === null) rows.push(['Following since', 'Not following']);
    if (account.type) rows.push(['Type', account.type]);
  }
  if (chat.months) rows.push(['Subscribed', `${chat.months} ${chat.months === 1 ? 'month' : 'months'}`]);
  if (chat.messages) {
    const since = new Date(chat.firstSeen).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
    rows.push(['Messages', `${chat.messages.toLocaleString()} since ${since}`]);
  }
  if (account?.id || chat.id) rows.push(['User ID', account?.id ?? chat.id]);

  const nodes = [el('dl', '', ...rows.flatMap(([name, value]) => [el('dt', '', name), el('dd', '', value)]))];
  if (account?.description) nodes.push(el('p', 'description', account.description));
  if (note) nodes.push(el('p', 'note', note));
  return nodes;
}

/** Opens the window. onMention is null when the user cannot write. */
export async function openPerson({ channel, login, name, symbols = '', logged, onMention }) {
  const title = el('h2', '', el('span', 'sym', symbols), name);
  if (name.toLowerCase() !== login) title.append(` (${login})`);
  const close = button('\u00d7', closePerson, 'close');
  close.setAttribute('aria-label', 'Close');
  const head = el('div', 'person-head', title, close);
  const info = el('div', 'facts', el('p', 'note', 'Loading\u2026'));
  const actions = el('div', 'person-actions', link('Twitch profile', `https://www.twitch.tv/${login}`));
  if (onMention) actions.prepend(button('Mention', onMention));
  const list = el('div', 'history');
  const filter = el('input', 'history-filter');
  filter.type = 'search';
  filter.placeholder = 'Filter messages';
  filter.setAttribute('aria-label', 'Filter messages');
  filter.autocomplete = 'off';
  panel.replaceChildren(head, info, actions, filter, list);
  if (!logged) list.before(el('p', 'note unlogged', 'This channel is not logged. New messages are only kept until the server restarts.'));
  panel.setAttribute('aria-label', `Information about ${name}`);
  panel.hidden = false;

  const view = { channel, login, list, loaded: false, filter };
  current = view;
  filter.oninput = () => {
    if (!view.loaded) return; // applied when the messages arrive
    update(view);
    list.scrollTop = list.scrollHeight;
  };
  loadHistory(view, null);
  try {
    const result = await request('user', { channel, login });
    if (current !== view) return;
    info.replaceChildren(...facts(result));
    if (result.account?.avatar) {
      const img = el('img');
      img.alt = '';
      img.src = result.account.avatar;
      head.prepend(img);
    }
  } catch (err) {
    info.replaceChildren(el('p', 'note', err.message));
  }
  list.scrollTop = list.scrollHeight; // the facts above have changed the height
}

addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || panel.hidden || $('dialog[open]')) return;
  if (event.target === current.filter && current.filter.value) return; // only empties the field
  closePerson();
});
