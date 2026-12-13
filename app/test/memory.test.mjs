import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import v8 from 'node:v8';
import vm from 'node:vm';
import { Chat } from '../lib/chat.mjs';
import { parseLine } from '../lib/irc.mjs';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');

function setup() {
  const irc = Object.assign(new EventEmitter(), { nick: 'justinfan1', join() {}, leave() {} });
  const log = { isEnabled: () => false, line() {}, message() {}, compact() {}, closeChannel() {} };
  const chat = new Chat(irc, log);
  chat.join('chan');
  const say = (person, text) => irc.emit('message', parseLine(Buffer.from(
    `@badge-info=subscriber/35;badges=subscriber/24;client-nonce=${'0'.repeat(32)};display-name=Some_Person_${person};`
    + `id=00000000-0000-0000-0000-000000000000;room-id=47627824;user-id=${person};user-type= `
    + `:some_person_${person}!some_person_${person}@some_person_${person}.tmi.twitch.tv PRIVMSG #chan :${text}`,
  ).toString()));
  return { chat, say };
}

test('the estimated memory is close to the real one', () => {
  const { chat, say } = setup();
  for (let i = 0; i < 1000; i++) say(0, 'warm up');
  gc();
  const heap = process.memoryUsage().heapUsed;
  const estimate = chat.memory('chan');
  for (let i = 0; i < 30_000; i++) say(i % 1000, `${i} ${'lorem ipsum '.repeat(5)}`);
  gc();
  const ratio = (chat.memory('chan') - estimate) / (process.memoryUsage().heapUsed - heap);
  assert.ok(ratio > 0.6 && ratio < 1.6, `estimate is ${ratio.toFixed(2)} times the real size`);
});

test('memory stops growing, and those who were quiet the longest are forgotten first', () => {
  const { chat, say } = setup();
  for (let i = 0; i < 1000; i++) say(0, 'same');
  const size = chat.memory('chan');
  for (let i = 0; i < 1000; i++) say(0, 'same');
  assert.equal(chat.memory('chan'), size, 'old messages are subtracted again');
  say(1, 'early');
  for (let i = 0; i < 60_000; i++) say(2 + (i % 2000), 'x'.repeat(500));
  assert.ok(chat.memory('chan') < 18_000_000);
  assert.equal(chat.recent('chan', 'some_person_1').length, 0);
  assert.ok(chat.recent('chan', 'some_person_1500').length > 0);
});
