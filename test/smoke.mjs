// End-to-end check against a running server: players and an observer join a
// fresh room, vote, reveal and move on, plus the rules that keep votes private
// and the round log honest. Usage:
//   npm run dev, then in another terminal:  npm run smoke
//   node test/smoke.mjs https://cardsdown.com
// Needs Node 24 or later (WebSocket with an Origin header).
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';

const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');
const room = `smoke-${Date.now().toString(36)}`;

function open(origin = base) {
  return new WebSocket(`${wsBase}/ws/${room}`, { headers: { Origin: origin } });
}

function client(cid, name, observer = false) {
  return new Promise((resolve, reject) => {
    const ws = open();
    const c = { ws, cid, name, state: null, waiters: [], messages: 0 };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      c.messages++;
      c.raw = e.data;
      c.state = JSON.parse(e.data);
      c.waiters = c.waiters.filter((w) => !w(c.state));
    };
    ws.onerror = reject;
    ws.onopen = () => {
      ws.send(JSON.stringify({ t: 'hello', cid, name, observer }));
      resolve(c);
    };
  });
}

function until(c, pred, what) {
  if (c.state && pred(c.state)) return Promise.resolve(c.state);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), 5000);
    c.waiters.push((s) => {
      if (!pred(s)) return false;
      clearTimeout(t);
      resolve(s);
      return true;
    });
  });
}

const send = (c, m) => c.ws.send(JSON.stringify(m));

/** Status of a raw WebSocket upgrade request with the given Origin (101 when accepted). */
function upgradeStatus(origin) {
  const u = new URL(`${base}/ws/${room}`);
  const lib = u.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, {
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', Origin: origin },
    });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}
const person = (s, name) => s.people.find((p) => p.name === name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Pages and routing
for (const [path, status] of [['/', 200], [`/r/${room}`, 200], ['/r/Bad_Name!', 404], ['/nope', 404]]) {
  const r = await fetch(base + path, { redirect: 'manual' });
  assert.equal(r.status, status, `${path} -> ${r.status}`);
}
const upper = await fetch(`${base}/r/${room.toUpperCase()}`, { redirect: 'manual' });
assert.equal(upper.status, 301, 'uppercase room redirects');
const html = await (await fetch(`${base}/r/${room}`)).text();
assert.match(html, /room\.js/, 'room page served');
assert.match(html, new RegExp(`og:title" content="Planning poker: ${room}"`), 'room link preview names the room');

const a = await client('aaaaaaaa-1', 'Ana');
const b = await client('bbbbbbbb-2', 'Ben');
const o = await client('oooooooo-3', 'Olu', true);

let s = await until(a, (s) => s.people.length === 3, 'three people');
assert.ok(s.you && person(s, 'Ana').id === s.you, 'each socket is told which seat is its own');
for (const c of [a, b, o]) assert.ok(!a.raw.includes(c.cid), 'private ids never leave the server');

send(a, { t: 'vote', v: '3' });
send(b, { t: 'vote', v: '13' });
send(o, { t: 'vote', v: '3' }); // observers can't vote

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

send(o, { t: 'reveal' });
s = await until(a, (s) => s.revealed, 'reveal');
assert.equal(person(s, 'Ben').v, '13', 'cards visible after reveal');

send(a, { t: 'next' });
s = await until(b, (s) => s.round === 2, 'round 2');
assert.equal(s.revealed, false);
assert.equal(s.label, '');
assert.equal(s.log.length, 1);
assert.deepEqual({ n: s.log[0].n, est: s.log[0].est, label: s.log[0].label, split: s.log[0].split }, { n: 1, est: '13', label: 'PLAT-212 export limits', split: true });

// Auto-reveal once both players have voted
send(a, { t: 'auto', on: true });
send(a, { t: 'vote', v: '8' });
send(b, { t: 'vote', v: '8' });
s = await until(a, (s) => s.round === 2 && s.revealed, 'auto-reveal');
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
await until(a, (s) => s.people.length === 3, 'Eve leaves');
// Ben hasn't voted; when he leaves, auto-reveal flips the table for the one player left.
b.ws.close();
s = await until(a, (s) => s.revealed && s.people.length === 2, 'auto-reveal after the last voter leaves');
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

send(a, { t: 'clearlog' });
await until(a, (s) => s.log.length === 0, 'log cleared');

// A socket that never says hello sees nothing.
const lurker = open();
let lurkerMessages = 0;
lurker.onmessage = (ev) => { if (ev.data !== 'pong') lurkerMessages++; };
await new Promise((r) => { lurker.onopen = r; });
send(a, { t: 'label', text: 'secret' });
await until(a, (s) => s.label === 'secret', 'label secret');
await sleep(300);
assert.equal(lurkerMessages, 0, 'unjoined sockets get no room state');
lurker.close();

// Foreign and opaque origins can't open a room socket, and get a clean 403.
for (const origin of ['https://evil.example', 'null']) {
  assert.equal(await upgradeStatus(origin), 403, `origin ${origin} refused with 403`);
}
assert.equal(await upgradeStatus(base), 101, 'same origin upgrades');

// A flood is dropped and the socket closed.
const f = await client('ffffffff-7', 'Flo');
await until(f, (s) => s.people.some((p) => p.name === 'Flo'), 'Flo joins');
const closed = new Promise((r) => { f.ws.onclose = (ev) => r(ev.code); });
for (let i = 0; i < 200; i++) send(f, { t: 'label', text: `spam ${i}` });
const code = await Promise.race([closed, sleep(5000).then(() => 'still open')]);
assert.equal(code, 1008, 'flooding socket closed');
s = await until(a, (s) => !s.people.some((p) => p.name === 'Flo'), 'Flo removed');
assert.notEqual(s.label, 'spam 199', 'flood did not land in full');

a.ws.close();
o.ws.close();
c2.ws.close();
console.log(`smoke ok: ${base} room ${room}`);
