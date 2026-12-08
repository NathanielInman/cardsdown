// Shared by the end-to-end scripts: a fresh room on the server given as the
// first argument (default: wrangler dev on :8787) and small socket helpers.
import http from 'node:http';
import https from 'node:https';

export const base = (process.argv[2] || 'http://localhost:8787').replace(/\/$/, '');
export const wsBase = base.replace(/^http/, 'ws');
export const room = `smoke-${Date.now().toString(36)}`;
/** The shortened timeouts test/timeouts.mjs expects; test/e2e.mjs starts its server with them. */
export const TIMEOUT_VARS = { SESSION_GAP_MS: 3000, AWAY_MS: 2000, STALE_MS: 4000 };
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A WebSocket to the room with the page's Origin, not yet joined. */
export function raw(origin = base, name = room) {
  return new WebSocket(`${wsBase}/ws/${name}`, { headers: { Origin: origin } });
}

/** Join the room as cid/name; collects every state message. */
export function client(cid, name, observer = false, { ping = 0, roomName = room } = {}) {
  return new Promise((resolve, reject) => {
    const ws = raw(base, roomName);
    const c = { ws, cid, name, state: null, raw: '', waiters: [], messages: 0, pinger: null };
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
      if (ping) c.pinger = setInterval(() => ws.readyState === 1 && ws.send('ping'), ping);
      ws.addEventListener('close', () => clearInterval(c.pinger));
      resolve(c);
    };
  });
}

export function until(c, pred, what, ms = 5000) {
  if (c.state && pred(c.state)) return Promise.resolve(c.state);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
    c.waiters.push((s) => {
      if (!pred(s)) return false;
      clearTimeout(t);
      resolve(s);
      return true;
    });
  });
}

export const send = (c, m) => c.ws.send(JSON.stringify(m));
export const person = (s, name) => s.people.find((p) => p.name === name);

/** The close code a socket ends with, or 'still open' after 5 seconds. */
export function closeCode(ws) {
  return Promise.race([
    new Promise((r) => ws.addEventListener('close', (ev) => r(ev.code))),
    sleep(5000).then(() => 'still open'),
  ]);
}

/** Status of a raw WebSocket upgrade request with the given Origin (101 when accepted). */
export function upgradeStatus(origin) {
  const u = new URL(`${base}/ws/${room}`);
  const lib = u.protocol === 'https:' ? https : http;
  const headers = { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' };
  if (origin !== undefined) headers.Origin = origin;
  return new Promise((resolve, reject) => {
    const req = lib.request(u, { headers });
    req.on('upgrade', (res, socket) => { socket.destroy(); resolve(101); });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', reject);
    req.end();
  });
}
