// End-to-end check against a running server: two players and an observer join a
// fresh room, vote, reveal and move on. Usage:
//   node test/smoke.mjs                       (against wrangler dev on :8787)
//   node test/smoke.mjs https://cardsdown.com
import assert from 'node:assert/strict';

const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
const wsBase = base.replace(/^http/, 'ws');
const room = `smoke-${Date.now().toString(36)}`;

function client(cid, name, observer = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws/${room}`, { headers: { Origin: base } });
    const c = { ws, state: null, waiters: [] };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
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

// Pages and routing
for (const [path, status] of [['/', 200], [`/r/${room}`, 200], ['/r/Bad_Name!', 404], ['/nope', 404]]) {
  const r = await fetch(base + path, { redirect: 'manual' });
  assert.equal(r.status, status, `${path} -> ${r.status}`);
}
const upper = await fetch(`${base}/r/${room.toUpperCase()}`, { redirect: 'manual' });
assert.equal(upper.status, 301, 'uppercase room redirects');
const html = await (await fetch(`${base}/r/${room}`)).text();
assert.match(html, /room\.js/, 'room page served');

const a = await client('aaaaaaaa-1', 'Ana');
const b = await client('bbbbbbbb-2', 'Ben');
const o = await client('oooooooo-3', 'Olu', true);

await until(a, (s) => s.people.length === 3, 'three people');
send(a, { t: 'vote', v: '3' });
send(b, { t: 'vote', v: '13' });
send(o, { t: 'vote', v: '3' }); // observers can't vote

let s = await until(b, (s) => s.people.filter((p) => p.voted).length === 2, 'two votes');
const anaSeenByBen = s.people.find((p) => p.name === 'Ana');
assert.equal(anaSeenByBen.v, null, "Ana's card is hidden from Ben before the reveal");
assert.equal(s.people.find((p) => p.name === 'Ben').v, '13', 'Ben sees his own card');
assert.equal(s.people.find((p) => p.name === 'Olu').voted, false, 'observer vote ignored');

send(o, { t: 'label', text: 'PLAT-212 export limits' });
send(o, { t: 'reveal' });
s = await until(a, (s) => s.revealed, 'reveal');
assert.equal(s.people.find((p) => p.name === 'Ben').v, '13', 'cards visible after reveal');
assert.equal(s.label, 'PLAT-212 export limits');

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

// Leaving removes the seat
b.ws.close();
await until(a, (s) => s.people.length === 2, 'Ben leaves');

send(a, { t: 'clearlog' });
await until(a, (s) => s.log.length === 0, 'log cleared');

// Foreign origins can't open a room socket
const refused = await new Promise((resolve) => {
  const w = new WebSocket(`${wsBase}/ws/${room}`, { headers: { Origin: 'https://evil.example' } });
  w.onopen = () => { w.close(); resolve(false); };
  w.onerror = () => resolve(true);
});
assert.equal(refused, true, 'cross-origin socket refused');

a.ws.close();
o.ws.close();
console.log(`smoke ok: ${base} room ${room}`);
