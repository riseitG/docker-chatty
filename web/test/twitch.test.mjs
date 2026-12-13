import assert from 'node:assert/strict';
import { once } from 'node:events';
import { afterEach, test } from 'node:test';
import { Twitch } from '../lib/twitch.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Answers requests by the last part of the path; records what was sent. */
function mock(answers) {
  const calls = [];
  globalThis.fetch = async (url, { body, headers } = {}) => {
    const name = url.split('/').pop().split('?')[0];
    calls.push({ name, url, body: body instanceof URLSearchParams ? Object.fromEntries(body) : body, headers });
    const [status, data] = answers[name].length > 1 ? answers[name].shift() : answers[name][0];
    return new Response(JSON.stringify(data), { status });
  };
  return calls;
}

function client(auth) {
  const twitch = new Twitch({ clientId: 'cid', auth });
  let last;
  twitch.on('save', (value) => { last = value; });
  return { twitch, saved: () => last };
}

const AUTH = { access: 'old', refresh: 'r1', login: 'me', userId: '7' };
const SENT = [200, { data: [{ is_sent: true }] }];

test('device login waits for the user and stores the tokens', async () => {
  mock({
    device: [[200, { device_code: 'd', user_code: 'ABCD', verification_uri: 'https://t', interval: 0.01, expires_in: 60 }]],
    token: [[400, { message: 'authorization_pending' }], [200, { access_token: 'a', refresh_token: 'r' }]],
    validate: [[200, { login: 'me', user_id: '7', scopes: ['x'] }]],
  });
  const { twitch, saved } = client();
  await twitch.startLogin();
  assert.equal(twitch.state.pending.code, 'ABCD');
  await once(twitch, 'change');
  assert.deepEqual([twitch.state.login, twitch.state.pending], ['me', null]);
  assert.deepEqual(saved(), { access: 'a', refresh: 'r', login: 'me', userId: '7', scopes: ['x'] });
});

test('an expired token is renewed once and both messages are sent', async () => {
  const calls = mock({
    messages: [[401, {}], [401, {}], SENT],
    token: [[200, { access_token: 'new', refresh_token: 'r2' }]],
  });
  const { twitch, saved } = client(AUTH);
  await Promise.all([twitch.send('1', 'a'), twitch.send('1', 'b')]);
  assert.equal(calls.filter((c) => c.name === 'token').length, 1);
  assert.equal(calls.at(-1).headers.Authorization, 'Bearer new');
  assert.equal(saved().refresh, 'r2');
});

test('a rejected message reports the reason', async () => {
  mock({ messages: [[200, { data: [{ is_sent: false, drop_reason: { message: 'slow mode' } }] }]] });
  await assert.rejects(client(AUTH).twitch.send('1', 'a'), /slow mode/);
});

test('a revoked login is removed', async () => {
  mock({ messages: [[401, {}]], token: [[400, { message: 'Invalid refresh token' }]] });
  const { twitch, saved } = client(AUTH);
  await assert.rejects(twitch.send('1', 'a'), /log in again/);
  assert.equal(twitch.state.login, null);
  assert.equal(saved(), null);
});

test('account information asks for the follow date only as a moderator', async () => {
  const answers = () => ({
    users: [[200, { data: [{ id: '9', created_at: '2015-01-01T00:00:00Z', type: '', broadcaster_type: 'partner' }] }]],
    followers: [[200, { total: 5, data: [] }]],
  });
  const { twitch } = client({ ...AUTH, scopes: ['moderator:read:followers'] });
  let calls = mock(answers());
  const viewer = await twitch.userInfo('bert', '1', false);
  assert.deepEqual([viewer.followers, viewer.followedAt, viewer.type, calls.length], [5, undefined, 'partner', 2]);
  calls = mock(answers());
  assert.equal((await twitch.userInfo('bert', '1', true)).followedAt, null);
  assert.equal(calls.length, 3);
  await twitch.userInfo('bert', '1', true);
  assert.equal(calls.length, 3, 'cached');
});
