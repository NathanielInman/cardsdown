// End-to-end check against a running server: players and an observer join a
// fresh room, vote, reveal and move on, plus the rules that keep votes private,
// the round log honest and abusers out. Usage:
//   npm run dev, then in another terminal:  npm run smoke
//   node test/smoke.mjs https://cardsdown.com
// Needs Node 24 or later (WebSocket with an Origin header).
import assert from 'node:assert/strict';
import { base, room, client, until, send, person, sleep, upgradeStatus, closeCode, raw } from './helpers.mjs';

// Pages and routing
for (const [path, status] of [['/', 200], [`/r/${room}`, 200], ['/r/Bad_Name!', 404], ['/nope', 404], ['/robots.txt', 200]]) {
  const r = await fetch(base + path, { redirect: 'manual' });
  assert.equal(r.status, status, `${path} -> ${r.status}`);
}
const upper = await fetch(`${base}/r/${room.toUpperCase()}`, { redirect: 'manual' });
assert.equal(upper.status, 301, 'uppercase room redirects');
const page = await fetch(`${base}/r/${room}`);
const html = await page.text();
assert.match(html, /room\.js/, 'room page served');
assert.match(html, new RegExp(`og:title" content="Planning poker: ${room}"`), 'room link preview names the room');
assert.equal(page.headers.get('x-robots-tag'), 'noindex', 'room pages are noindex');

// Crawlers are turned away from rooms; chat link previews are not.
const bot = await fetch(`${base}/r/${room}`, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GPTBot/1.2; +https://openai.com/gptbot)' } });
assert.equal(bot.status, 403, 'AI crawler refused');
for (const ua of ['Claude-SearchBot/1.0', 'ChatGPT-User/1.0', 'OAI-SearchBot/1.0', 'MistralAI-User/1.0']) {
  assert.equal((await fetch(`${base}/r/${room}`, { headers: { 'User-Agent': ua } })).status, 403, `${ua} refused`);
}
const slack = await fetch(`${base}/r/${room}`, { headers: { 'User-Agent': 'Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)' } });
assert.equal(slack.status, 200, 'Slack link preview allowed');

const a = await client('aaaaaaaa-1', 'Ana');
const b = await client('bbbbbbbb-2', 'Ben');
const o = await client('oooooooo-3', 'Olu', true);

let s = await until(a, (s) => s.people.length === 3, 'three people');
const anaPid = s.you;
assert.ok(anaPid && person(s, 'Ana').id === anaPid, 'each socket is told which seat is its own');
for (const c of [a, b, o]) assert.ok(!a.raw.includes(c.cid), 'private ids never leave the server');

send(a, { t: 'vote', v: '3' });
send(b, { t: 'vote', v: '13' });
send(o, { t: 'vote', v: '3' }); // observers can't vote
send(b, { t: 'revote' }); // before the reveal, "vote again" would wipe everyone's cards: ignored

s = await until(b, (s) => s.people.filter((p) => p.voted).length === 2, 'two votes');
assert.equal(person(s, 'Ana').v, null, "Ana's card is hidden from Ben before the reveal");
assert.equal(person(s, 'Ben').v, '13', 'Ben sees his own card');
assert.equal(person(s, 'Olu').voted, false, 'observer vote ignored');

// A socket can't switch to another identity once it has joined.
send(b, { t: 'hello', cid: 'aaaaaaaa-1', name: 'Ana' });
send(b, { t: 'label', text: 'PLAT-212​ export ‮limits' });
s = await until(a, (s) => s.label !== '', 'label');
assert.equal(s.people.length, 3, 'identity switch ignored');
assert.equal(person(s, 'Ana').v, '3', 'Ana keeps her own vote');
assert.equal(s.label, 'PLAT-212 export limits', 'invisible and bidi characters stripped');

// Names: a blank-looking name gets no seat, a second "Ana" becomes "Ana 2", and "(you)" is stripped.
const blank = await client('bbbbbbbb-blank', 'ㅤ⠀͏');
await sleep(400);
assert.equal(blank.messages, 0, 'a name that draws as nothing is refused');
blank.ws.close();
const ana2 = await client('aaaaaaaa-dup', 'ana (you)');
s = await until(a, (s) => s.people.length === 4, 'second Ana joins');
assert.ok(s.people.some((p) => p.name === 'ana 2'), `duplicate name numbered: ${s.people.map((p) => p.name)}`);
ana2.ws.close();
await until(a, (s) => s.people.length === 3, 'second Ana leaves (after the few seconds a closed seat is held)', 10000);

send(o, { t: 'reveal' });
s = await until(a, (s) => s.revealed, 'reveal');
assert.equal(person(s, 'Ben').v, '13', 'cards visible after reveal');
assert.match(s.note?.text ?? '', /Olu revealed/, 'who revealed is shown');

send(a, { t: 'next' });
s = await until(b, (s) => s.round === 2, 'round 2');
assert.equal(s.revealed, false);
assert.equal(s.label, '');
assert.equal(s.log.length, 1);
// 3 and 13: no card repeats, so the log records the card nearest the median (8).
assert.deepEqual({ n: s.log[0].n, est: s.log[0].est, label: s.log[0].label, split: s.log[0].split }, { n: 1, est: '8', label: 'PLAT-212 export limits', split: true });

// Auto-reveal once both players have voted. The second Ana closed her socket just now, so it
// first waits out the few seconds a reconnecting tab gets to come back.
send(a, { t: 'auto', on: true });
send(a, { t: 'vote', v: '8' });
send(b, { t: 'vote', v: '8' });
s = await until(a, (s) => s.round === 2 && s.revealed, 'auto-reveal', 10000);
assert.equal(s.autoReveal, true);

// Round 3: someone votes and leaves; the log counts only the cards on the table.
send(a, { t: 'next' });
await until(a, (s) => s.round === 3 && !s.revealed, 'round 3');
const e = await client('eeeeeeee-5', 'Eve');
await until(a, (s) => s.people.length === 4, 'Eve joins');
send(e, { t: 'vote', v: '21' });
send(a, { t: 'vote', v: '3' });
await until(a, (s) => person(s, 'Eve')?.voted && person(s, 'Ana').voted, 'Eve and Ana vote');
e.ws.close();
await until(a, (s) => s.people.length === 3, 'Eve leaves', 10000);
// Ben hasn't voted; when he leaves (and doesn't come back within a few seconds), auto-reveal flips the table for the one player left.
b.ws.close();
s = await until(a, (s) => s.revealed && s.people.length === 2, 'auto-reveal after the last voter leaves', 10000);
send(a, { t: 'next' });
s = await until(a, (s) => s.round === 4, 'round 4');
assert.deepEqual({ est: s.log[2].est, split: s.log[2].split }, { est: '3', split: false }, 'departed votes not logged');

// Switching to watching after the reveal keeps your card in the logged result.
send(a, { t: 'auto', on: false });
const c2 = await client('cccccccc-6', 'Cy');
await until(a, (s) => s.people.length === 3, 'Cy joins');
send(a, { t: 'vote', v: '8' });
send(c2, { t: 'vote', v: '2' });
await until(a, (s) => s.people.filter((p) => p.voted).length === 2, 'two votes in round 4');
send(a, { t: 'reveal' });
await until(c2, (s) => s.revealed, 'round 4 revealed');
send(c2, { t: 'hello', cid: 'cccccccc-6', name: 'Cy', observer: true });
await until(a, (s) => person(s, 'Cy')?.observer, 'Cy watches');
send(a, { t: 'next' });
s = await until(a, (s) => s.round === 5, 'round 5');
assert.equal(s.log[3].split, true, "Cy's revealed card still counted after switching to watching");

// Clearing the log says who did it and can be undone.
send(c2, { t: 'clearlog' });
s = await until(a, (s) => s.log.length === 0, 'log cleared');
assert.match(s.note?.text ?? '', /Cy cleared the round log/);
assert.equal(s.canUndo, true);
send(a, { t: 'undoclear' });
s = await until(a, (s) => s.log.length === 4, 'log restored');
assert.match(s.note?.text ?? '', /Ana restored/);

// A logged round can be labeled afterwards. Round numbers repeat, so the time it was logged must match too.
const r2 = s.log[1];
assert.equal(r2.label, '', 'round 2 was logged without a label');
send(a, { t: 'relabel', n: r2.n, at: r2.at + 1, text: 'wrong round' });
send(a, { t: 'relabel', n: r2.n, at: r2.at, text: '  PLAT-219\u200b bulk   invite ' });
s = await until(c2, (s) => s.log[1].label !== '', 'round 2 labeled');
assert.equal(s.log[1].label, 'PLAT-219 bulk invite', 'a late label is cleaned like the table label');
assert.equal(s.log[0].label, 'PLAT-212 export limits', 'other rounds keep their labels');
assert.match(s.note?.text ?? '', /Ana labeled Round 2/);
send(c2, { t: 'relabel', n: r2.n, at: r2.at, text: ' ' });
s = await until(a, (s) => /Cy removed the label from Round 2/.test(s.note?.text ?? ''), 'round 2 label removed');
assert.equal(s.log[1].label, '', 'an empty label removes it');

// A reconnect keeps the same public seat id.
a.ws.close();
const a2 = await client('aaaaaaaa-1', 'Ana');
s = await until(a2, (s) => s.you, 'Ana back');
assert.equal(s.you, anaPid, 'seat id survives a reconnect');

// A socket that never says hello sees nothing.
const lurker = raw();
let lurkerMessages = 0;
lurker.onmessage = (ev) => { if (ev.data !== 'pong') lurkerMessages++; };
await new Promise((r) => { lurker.onopen = r; });
send(a2, { t: 'label', text: 'secret' });
await until(a2, (s) => s.label === 'secret', 'label secret');
await sleep(300);
assert.equal(lurkerMessages, 0, 'unjoined sockets get no room state');
lurker.close();

// Foreign, opaque and missing origins can't open a room socket.
for (const origin of ['https://evil.example', 'null', undefined]) {
  assert.equal(await upgradeStatus(origin), 403, `origin ${origin} refused with 403`);
}
assert.equal(await upgradeStatus(base), 101, 'same origin upgrades');

// Binary and oversized frames close the socket.
const bin = await client('bbbbbbbb-bin', 'Bin');
await until(bin, (s) => s.you, 'Bin joins');
bin.ws.send(new Uint8Array(64));
assert.equal(await closeCode(bin.ws), 1003, 'binary frame closes the socket');
const big = await client('bbbbbbbb-big', 'Big');
await until(big, (s) => s.you, 'Big joins');
big.ws.send('x'.repeat(5000));
assert.equal(await closeCode(big.ws), 1009, 'oversized frame closes the socket');

// A flood is dropped and the socket closed.
const f = await client('ffffffff-7', 'Flo');
await until(f, (s) => s.people.some((p) => p.name === 'Flo'), 'Flo joins');
const closed = closeCode(f.ws);
for (let i = 0; i < 200; i++) send(f, { t: 'label', text: `spam ${i}` });
assert.equal(await closed, 1008, 'flooding socket closed');
s = await until(a2, (s) => !s.people.some((p) => p.name === 'Flo'), 'Flo removed');
assert.notEqual(s.label, 'spam 199', 'flood did not land in full');

a2.ws.close();
o.ws.close();
c2.ws.close();

// Someone who joins mid-round is waited for, even when their tab reconnects: it closes the
// old socket before the new one says hello, and the cards must not flip in that gap.
{
  const opt = { roomName: `${room}-late` };
  const ann = await client('late-ann-01', 'Ann', false, opt);
  const bo = await client('late-bo-001', 'Bo', false, opt);
  send(ann, { t: 'auto', on: true });
  send(ann, { t: 'vote', v: '5' });
  await until(ann, (s) => s.autoReveal && person(s, 'Ann')?.voted && person(s, 'Bo'), 'Ann plays first');
  const lee = await client('late-lee-01', 'Lee', false, opt);
  await until(ann, (s) => person(s, 'Lee'), 'Lee joins mid-round');
  send(bo, { t: 'vote', v: '5' });
  await until(ann, (s) => person(s, 'Bo').voted, 'Bo plays');
  await sleep(300);
  assert.equal(ann.state.revealed, false, 'the late joiner is waited for');
  lee.ws.close();
  await sleep(500);
  assert.ok(person(ann.state, 'Lee'), 'a closed seat stays at the table for a few seconds');
  const lee2 = await client('late-lee-01', 'Lee', false, opt);
  await until(ann, (s) => person(s, 'Lee'), 'Lee reconnects');
  await sleep(6000);
  assert.equal(ann.state.revealed, false, 'a reconnect does not flip the cards');
  send(lee2, { t: 'vote', v: '3' });
  await until(ann, (s) => s.revealed, 'auto-reveal once Lee plays');
  for (const c of [ann, bo, lee2]) c.ws.close();
}
console.log(`smoke ok: ${base} room ${room}`);
