import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { Chat, parseEmotes, userSymbols } from '../lib/chat.mjs';
import { parseLine } from '../lib/irc.mjs';
import { ChatLog, datePrefix } from '../lib/logs.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'chatty-web-'));

function setup(options) {
  const dir = tmp();
  const log = new ChatLog({ dir, channels: ['chan'], ...options });
  const irc = Object.assign(new EventEmitter(), { nick: 'justinfan1', join() {}, leave() {} });
  const chat = new Chat(irc, log);
  const out = [];
  chat.on('out', (m) => out.push(m));
  const receive = (...lines) => lines.forEach((l) => irc.emit('message', parseLine(l)));
  const read = () => fs.readFileSync(path.join(dir, '#chan.log'), 'utf8')
    .replace(/\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/g, 'TIME').replace(/TIME [+-]\d{4}/g, 'TIME ZONE');
  chat.join('chan');
  return { chat, irc, log, out, receive, read };
}

const NAMES = [
  ':justinfan1.tmi.twitch.tv 353 justinfan1 = #chan :justinfan1 anna bert',
  ':justinfan1.tmi.twitch.tv 366 justinfan1 #chan :End of /NAMES list',
];

test('parses tags, escapes and trailing text', () => {
  const m = parseLine('@a=x\\sy\\:z;b= :nick!nick@host PRIVMSG #chan :hello : world');
  assert.deepEqual(m, { tags: { a: 'x y;z', b: '' }, nick: 'nick', command: 'PRIVMSG', params: ['#chan', 'hello : world'] });
});

test('user symbols match Chatty', () => {
  assert.equal(userSymbols({ badges: 'broadcaster/1,subscriber/12' }), '~%');
  assert.equal(userSymbols({ badges: 'moderator/1,bits/100', mod: '1' }), '@$');
  assert.equal(userSymbols({ badges: 'vip/1' }), '!');
  assert.equal(userSymbols({ badges: '' }), '');
});

test('emotes are sorted by position', () => {
  assert.deepEqual(parseEmotes('25:6-10/b:0-4,12-16'), [['b', 0, 4], ['25', 6, 10], ['b', 12, 16]]);
});

test('user list follows names, joins, parts and chatters', async () => {
  const { chat, log, receive } = setup();
  receive(...NAMES, ':cora!cora@x JOIN #chan', ':anna!anna@x PART #chan',
    '@display-name=Dora;badges=moderator/1;mod=1 :dora!dora@x PRIVMSG #chan :hi');
  assert.deepEqual(chat.snapshot('chan').users, [['bert', 'bert', ''], ['cora', 'cora', ''], ['dora', 'Dora', '@']]);
  await log.close();
});

test('joins and parts that arrive together become one line', async () => {
  const { chat, log, receive } = setup();
  receive(...NAMES, ':a!a@x JOIN #chan', ':b!b@x JOIN #chan', ':a!a@x JOIN #chan', ':b!b@x PART #chan');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(chat.snapshot('chan').events.map((e) => [e.k, e.users.map((u) => u[0])]), [['join', ['a', 'b']], ['part', ['b']]]);
  await log.close();
});

test('log has the same format as Chatty', async () => {
  const { log, receive, read } = setup({ joinsParts: true });
  receive(...NAMES,
    ':cora!cora@x JOIN #chan', ':dora!dora@x JOIN #chan', ':cora!cora@x PART #chan',
    '@display-name=Bert;badges=vip/1,subscriber/3 :bert!bert@x PRIVMSG #chan :hello',
    '@display-name=Bert;badges= :bert!bert@x PRIVMSG #chan :\x01ACTION waves\x01',
    '@display-name=\u3042 :bert!bert@x PRIVMSG #chan :yo',
    '@ban-duration=600 :tmi.twitch.tv CLEARCHAT #chan :bert');
  await log.close();
  assert.equal(read(), [
    '# Log started: TIME ZONE',
    '[TIME] JOIN: cora, dora',
    '[TIME] PART: cora',
    '[TIME] <!%Bert> hello',
    '[TIME] <Bert>* waves',
    '[TIME] <\u3042 (bert)> yo',
    '[TIME] BAN: bert (600s)',
    '# Log closed: TIME ZONE',
    '-', '',
  ].join('\n'));
});

test('joins and parts stay out of the log by default, existing logs are continued', async () => {
  const { chat, log, receive, read } = setup();
  receive(...NAMES, ':cora!cora@x JOIN #chan', ':bert!bert@x PRIVMSG #chan :one');
  await log.closeChannel('chan');
  receive(':bert!bert@x PRIVMSG #chan :two');
  chat.leave('chan');
  await new Promise((r) => setTimeout(r, 100));
  await log.close();
  assert.doesNotMatch(read(), /JOIN/);
  assert.match(read(), /<bert> one[^]*Log closed[^]*<bert> two[^]*You have left #chan/);
});

test('a channel is only logged when switched on, otherwise recent messages are remembered', async () => {
  const { chat, log, receive, read } = setup({ channels: [], joinsParts: true });
  const say = (text) => receive(`:bert!bert@x PRIVMSG #chan :${text}`);
  receive(...NAMES, ':cora!cora@x JOIN #chan');
  say('one');
  receive('@ban-duration=5 :tmi.twitch.tv CLEARCHAT #chan :bert');
  assert.deepEqual(fs.readdirSync(log.dir), [], 'no file at all');
  assert.deepEqual(chat.recent('chan', 'bert').map((m) => m.text ?? m.duration), ['one', 5]);
  assert.equal(chat.snapshot('chan').logged, false);

  await log.setEnabled('chan', true);
  say('two');
  await log.setEnabled('chan', false);
  say('three');
  await log.setEnabled('chan', true);
  say('four');
  await log.close();
  assert.match(read(), /two[^]*Log closed[^]*Log started[^]*four/);
  assert.doesNotMatch(read(), /one|three|JOIN|BAN/);
  assert.deepEqual(chat.recent('chan', 'bert').map((m) => m.text ?? m.duration), ['one', 5, 'three']);
});

test('bans and deletions mark messages', async () => {
  const { chat, log, receive } = setup();
  receive('@id=m1 :bert!bert@x PRIVMSG #chan :one', '@id=m2 :anna!anna@x PRIVMSG #chan :two',
    '@login=bert;target-msg-id=m1 :tmi.twitch.tv CLEARMSG #chan :one', ':tmi.twitch.tv CLEARCHAT #chan :anna');
  const [one, two] = chat.snapshot('chan').events;
  assert.ok(one.deleted && two.deleted);
  await log.close();
});

test('losing the connection empties the user list', async () => {
  const { chat, irc, log, receive } = setup();
  receive(...NAMES);
  assert.equal(chat.snapshot('chan').joined, true);
  irc.emit('status', false);
  assert.deepEqual([chat.snapshot('chan').joined, chat.snapshot('chan').users], [false, []]);
  await log.close();
});

test('log file prefix', () => {
  const d = new Date(2026, 11, 16); // Wednesday
  assert.deepEqual(['never', 'daily', 'weekly', 'monthly'].map((s) => datePrefix(s, d)),
    ['', '2026-12-16_', '2026-12-13_', '2026-12-01_']);
});
