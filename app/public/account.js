// The account window: Twitch login, own password and, for admins, the users.
import { $, button, el, link, request, toLogin } from './ui.js';

const dialog = $('#account-dialog');
const message = $('#account-message');
const passwordForm = $('#password-form');
const createForm = $('#create-form');
let me = null;

/** Calls the server and shows the outcome in the window. Returns null if it failed. */
async function run(action, data, done = '') {
  message.textContent = '';
  try {
    const result = await request(action, data);
    message.textContent = done;
    return result;
  } catch (err) {
    message.textContent = err.message;
    return null;
  }
}

export function renderTwitch(account) {
  const nodes = [];
  if (!account.configured) {
    nodes.push(el('p', '', 'Reading works without a Twitch login. To write, the container needs the client ID of a Twitch app in the variable TWITCH_CLIENT_ID. The README explains how to get one.'));
  } else if (account.login) {
    nodes.push(
      el('p', '', 'You write as ', el('strong', '', account.login), '.'),
      button('Disconnect Twitch', () => run('twitch-logout')),
    );
  } else if (account.pending) {
    nodes.push(
      el('p', '', link('Open Twitch', account.pending.url), ' and confirm this code:'),
      el('p', 'code', account.pending.code),
    );
  } else {
    if (account.error) nodes.push(el('p', '', account.error));
    nodes.push(
      el('p', '', 'Connect your Twitch account to write in chat.'),
      button('Connect Twitch', () => run('twitch-login')),
    );
  }
  $('#twitch').replaceChildren(...nodes);
}

export function renderMe(user) {
  me = user;
  $('#account').textContent = me.username ?? 'Account';
  $('#signout').hidden = !me.loginEnabled;
  $('#whoami').textContent = me.loginEnabled
    ? `Logged in as ${me.username} (${me.role})`
    : 'This page has no login. To protect it and to create users, set WEB_USERNAME and WEB_PASSWORD in the Docker settings.';
  $('#password-section').hidden = !me.loginEnabled || me.builtin;
  $('#users-section').hidden = !me.loginEnabled || me.role !== 'admin';
}

function userRow(user) {
  const name = user.username;
  const self = name === me.username;
  const update = async (change, done) => {
    await run('user-update', { username: name, ...change }, done);
    renderUsers();
  };

  const role = el('select', '', new Option('User', 'user'), new Option('Admin', 'admin'));
  role.value = user.role;
  role.disabled = self || user.builtin;
  role.setAttribute('aria-label', `Role of ${name}`);
  role.onchange = () => update({ role: role.value }, `${name} now has the role ${role.value}.`);

  const actions = el('td', 'actions');
  if (user.builtin) actions.append(el('span', 'note', 'From the Docker settings'));
  else if (self) actions.append(el('span', 'note', 'You'));
  else {
    actions.append(
      button('Set password', () => {
        const password = prompt(`New password for ${name} (at least 8 characters):`);
        if (password) update({ password }, `The password of ${name} was changed.`);
      }),
      button(user.disabled ? 'Enable' : 'Disable', () => update({ disabled: !user.disabled })),
      button('Delete', async () => {
        if (!confirm(`Delete ${name}? This also removes their open channels and Twitch login. The logs are kept.`)) return;
        await run('user-delete', { username: name }, `${name} was deleted.`);
        renderUsers();
      }),
    );
  }

  let last = '';
  if (user.lastLogin) last = new Date(user.lastLogin).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });
  else if (!user.builtin) last = 'Never';
  return el(
    'tr',
    user.disabled ? 'disabled' : '',
    el('td', '', user.disabled ? `${name} (disabled)` : name),
    el('td', '', role),
    el('td', '', last),
    actions,
  );
}

async function renderUsers() {
  if ($('#users-section').hidden) return;
  try {
    const { users } = await request('users');
    $('#user-rows').replaceChildren(...users.map(userRow));
  } catch (err) {
    message.textContent = err.message;
  }
}

export function openAccount() {
  message.textContent = '';
  dialog.showModal();
  renderUsers();
}
$('#account').onclick = openAccount;
$('#account-close').onclick = () => dialog.close();
$('#signout').onclick = async () => {
  if (await run('logout')) toLogin();
};

passwordForm.onsubmit = async (event) => {
  event.preventDefault();
  const { current, next, repeat } = passwordForm.elements;
  if (next.value !== repeat.value) {
    message.textContent = 'The new passwords do not match.';
    return;
  }
  const data = { current: current.value, password: next.value };
  if (await run('password', data, 'Your password was changed. Other devices have been logged out.')) passwordForm.reset();
};

createForm.onsubmit = async (event) => {
  event.preventDefault();
  const { username, password, role } = createForm.elements;
  const data = { username: username.value, password: password.value, role: role.value };
  if (await run('user-create', data, `${username.value.trim()} was created.`)) createForm.reset();
  renderUsers();
};
