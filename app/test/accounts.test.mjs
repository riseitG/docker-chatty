import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Accounts } from '../lib/accounts.mjs';
import { userHistory } from '../lib/history.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chatty-web-'));
const create = (dir, password = 'secret') => new Accounts({ dir, username: 'Boss', password, failDelay: 0 });

test('admin from the settings and created users can log in', async () => {
  const dir = tmp();
  const accounts = create(dir);
  await accounts.create({ username: 'Anna', password: 'long enough' });
  assert.equal((await accounts.login('ip', 'boss', 'secret')).role, 'admin');
  assert.equal((await accounts.login('ip', 'ANNA', 'long enough')).role, 'user');
  await assert.rejects(accounts.login('ip', 'anna', 'wrong'), /Wrong/);
  await assert.rejects(accounts.login('ip', 'nobody', 'wrong'), /Wrong/);
  await assert.rejects(accounts.login('ip', '__proto__', 'wrong'), /Wrong/);
  assert.doesNotMatch(fs.readFileSync(path.join(dir, 'users.json'), 'utf8'), /long enough/);
  // still there after a restart
  assert.equal((await create(dir).login('ip', 'anna', 'long enough')).username, 'Anna');
});

test('sessions end when the password changes or the user is disabled or deleted', async () => {
  const dir = tmp();
  const accounts = create(dir);
  await accounts.create({ username: 'anna', password: 'long enough' });
  const token = () => accounts.token('anna', 60);
  let t = token();
  assert.equal(accounts.fromToken(t).username, 'anna');
  assert.equal(accounts.fromToken(`${t}x`), null);
  assert.equal(accounts.fromToken(t.replace(/^[^.]+/, Buffer.from('boss').toString('base64url'))), null);
  assert.equal(accounts.fromToken(accounts.token('anna', -1)), null);
  await accounts.update('anna', { password: 'another one' });
  assert.equal(accounts.fromToken(t), null);
  t = token();
  await accounts.update('anna', { disabled: true });
  assert.equal(accounts.fromToken(t), null);
  await assert.rejects(accounts.login('ip', 'anna', 'another one'), /Wrong/);
  accounts.delete('anna');
  await accounts.create({ username: 'anna', password: 'another one' });
  assert.equal(accounts.fromToken(t), null);
  const admin = accounts.token('Boss', 60);
  assert.ok(create(dir).fromToken(admin), 'survives a restart');
  assert.equal(create(dir, 'changed').fromToken(admin), null);
});

test('the admin from the settings is protected, input is checked', async () => {
  const accounts = create(tmp());
  assert.throws(() => accounts.delete('BOSS'), /Docker settings/);
  await assert.rejects(accounts.update('boss', { disabled: true }), /Docker settings/);
  await assert.rejects(accounts.create({ username: 'boss', password: 'long enough' }), /already exists/);
  await assert.rejects(accounts.create({ username: 'a/b', password: 'long enough' }), /2 to 32/);
  await assert.rejects(accounts.create({ username: 'anna', password: 'short' }), /8 characters/);
  await assert.rejects(accounts.create({ username: 'anna', password: 'long enough', role: 'x' }), /role/);
});

test('five failures lock the address, not others', async () => {
  const accounts = create(tmp());
  for (let i = 0; i < 5; i++) await assert.rejects(accounts.login('1', 'boss', 'x'), /Wrong/);
  await assert.rejects(accounts.login('1', 'boss', 'secret'), /Too many/);
  assert.ok(await accounts.login('2', 'boss', 'secret'));
});

test('history finds messages and bans of one person', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, '#chan.log'), [
    '# Log started: 2026-01-01 10:00:00 +0100',
    '[T1] <@%Anna> hello <b>',
    '[T2] <bert> anna is here',
    '[T3] <\u3042 (anna)>* waves',
    '[T4] BAN: bert, anna (600s), cora',
    '[T5] BAN: annabell',
    '[T6] <annabell> hi',
    '', '-', '',
  ].join('\n'));
  fs.writeFileSync(path.join(dir, '#chan2.log'), '[T] <anna> elsewhere\n');
  assert.deepEqual(await userHistory(dir, 'chan', 'anna'), {
    items: [
      { time: 'T1', text: 'hello <b>', action: false },
      { time: 'T3', text: 'waves', action: true },
      { time: 'T4', ban: true, duration: 600 },
    ],
    cursor: null,
  });
  assert.deepEqual(await userHistory(dir, 'none', 'anna'), { items: [], cursor: null });
  assert.deepEqual(await userHistory(dir, 'chan', 'anna', { file: '../x', offset: 5 }), { items: [], cursor: null });
});

test('history pages through large and split logs without gaps', async () => {
  const dir = tmp();
  const write = (name, from, to, time) => {
    let text = '';
    for (let i = from; i < to; i++) text += `[T] <x> ${'\u00e4'.repeat(i % 5000)}\n[T] <anna> ${i}\n`;
    fs.writeFileSync(path.join(dir, name), `\n${text}`);
    fs.utimesSync(path.join(dir, name), time, time);
  };
  write('2026-01-01_#chan.log', 0, 130, 1000);
  write('2026-01-02_#chan.log', 130, 400, 2000);
  let cursor = null;
  let all = [];
  let pages = 0;
  do {
    const page = await userHistory(dir, 'chan', 'anna', cursor);
    all = [...page.items.map((m) => Number(m.text)), ...all];
    ({ cursor } = page);
    pages++;
  } while (cursor);
  assert.deepEqual(all, Array.from({ length: 400 }, (_, i) => i));
  assert.equal(pages, 5);
});
