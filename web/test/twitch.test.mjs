import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, test } from 'node:test';
import { Twitch } from '../lib/twitch.mjs';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Answers requests by the last part of the path; records what was sent. */
function mock(answers) {
  const calls = [];
  globalThis.fetch = async (url, { body, headers } = {}) => {
    const name = url.split('/').pop();
    calls.push({ name, body: body instanceof URLSearchParams ? Object.fromEntries(body) : body, headers });
    const [status, data] = answers[name].length > 1 ? answers[name].shift() : answers[name][0];
    return new Response(JSON.stringify(data), { status });
  };
  return calls;
}

function client(auth) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'chatty-web-')), 'auth.json');
  if (auth) fs.writeFileSync(file, JSON.stringify(auth));
  return { twitch: new Twitch({ clientId: 'cid', file }), saved: () => JSON.parse(fs.readFileSync(file, 'utf8')) };
}

const AUTH = { access: 'old', refresh: 'r1', login: 'me', userId: '7' };
const SENT = [200, { data: [{ is_sent: true }] }];

test('device login waits for the user and stores the tokens', async () => {
  mock({
    device: [[200, { device_code: 'd', user_code: 'ABCD', verification_uri: 'https://t', interval: 0.01, expires_in: 60 }]],
    token: [[400, { message: 'authorization_pending' }], [200, { access_token: 'a', refresh_token: 'r' }]],
    validate: [[200, { login: 'me', user_id: '7' }]],
  });
  const { twitch, saved } = client();
  await twitch.startLogin();
  assert.equal(twitch.state.pending.code, 'ABCD');
  await once(twitch, 'change');
  assert.deepEqual([twitch.state.login, twitch.state.pending], ['me', null]);
  assert.deepEqual(saved(), { access: 'a', refresh: 'r', login: 'me', userId: '7' });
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
