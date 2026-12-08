// The 6 hour session reset and dead-connection cleanup, with the timeouts
// shortened so they run in seconds. `npm run timeouts` starts a server with
// TIMEOUT_VARS and runs this against it; to point it at a server you started
// yourself, that server needs the same vars (npm run dev:timeouts).
import assert from 'node:assert/strict';
import { client, until, send, person, sleep, TIMEOUT_VARS } from './helpers.mjs';

const { SESSION_GAP_MS: GAP, AWAY_MS: AWAY, STALE_MS: STALE } = TIMEOUT_VARS;
const fresh = (tag) => `gap-${tag}-${Date.now().toString(36)}`;

// 1. Everyone leaves a revealed round; the first person back after the gap
//    finds it in the log, stamped with when it was revealed, and round 1 again.
{
  const roomName = fresh('left');
  const ann = await client('gapann-0001', 'Ann', false, { roomName });
  const bob = await client('gapbob-0001', 'Bob', false, { roomName });
  await until(ann, (s) => s.people.length === 2, 'two seated');
  send(ann, { t: 'vote', v: '5' });
  send(bob, { t: 'vote', v: '8' });
  await until(ann, (s) => s.people.every((p) => p.voted), 'both voted');
  send(ann, { t: 'reveal' });
  const revealed = await until(ann, (s) => s.revealed, 'revealed');
  ann.ws.close();
  bob.ws.close();
  await sleep(GAP + 1000);
  const back = await client('gapann-0001', 'Ann', false, { roomName });
  const s = await until(back, (s) => s.round === 1 && !s.revealed, 'new session');
  assert.equal(s.log.length, 1, 'the round left revealed was logged');
  assert.equal(s.log[0].est, '8', '5 and 8 repeat nothing; the card nearest the median 6.5 is 8');
  assert.equal(s.log[0].at, revealed.revealedAt, 'stamped with the reveal time, not the return time');
  back.ws.close();
}

// 2. Still connected after the gap: Next round resets for everyone, saved and broadcast.
{
  const roomName = fresh('next');
  const ann = await client('gapann-0002', 'Ann', false, { roomName, ping: 1000 });
  const bob = await client('gapbob-0002', 'Bob', false, { roomName, ping: 1000 });
  await until(ann, (s) => s.people.length === 2, 'two seated');
  send(ann, { t: 'vote', v: '3' });
  send(bob, { t: 'vote', v: '3' });
  await until(ann, (s) => s.people.every((p) => p.voted), 'both voted');
  send(ann, { t: 'reveal' });
  await until(bob, (s) => s.revealed, 'revealed');
  send(ann, { t: 'next' });
  await until(bob, (s) => s.round === 2, 'round 2');
  send(ann, { t: 'vote', v: '5' });
  send(bob, { t: 'vote', v: '5' });
  await until(ann, (s) => s.people.every((p) => p.voted), 'round 2 votes');
  send(ann, { t: 'reveal' });
  await until(bob, (s) => s.round === 2 && s.revealed, 'round 2 revealed');
  await sleep(GAP + 1000);
  send(ann, { t: 'next' });
  const s = await until(bob, (s) => s.round === 1 && !s.revealed, 'reset reaches everyone');
  assert.deepEqual(s.log.map((l) => [l.n, l.est]), [[1, '3'], [2, '5']], 'both rounds logged once');
  ann.ws.close();
  bob.ws.close();
}

// 3. A seat whose connection goes quiet (a sleeping laptop) is dropped, and
//    auto-reveal stops waiting for it.
{
  const roomName = fresh('stale');
  const ann = await client('staleann-01', 'Ann', false, { roomName, ping: 1000 });
  const zed = await client('stalezed-01', 'Zed', false, { roomName }); // never pings
  await until(ann, (s) => s.people.length === 2, 'two seated');
  send(ann, { t: 'auto', on: true });
  await until(ann, (s) => s.autoReveal, 'auto-reveal on');
  await sleep(STALE + 1000);
  // (This wait also passes the shortened session gap, so vote after it.)
  send(ann, { t: 'vote', v: '8' });
  const s = await until(ann, (s) => !person(s, 'Zed') && s.revealed, 'quiet seat dropped and auto-reveal no longer waits for it');
  assert.equal(s.people.length, 1);
  ann.ws.close();
  zed.ws.close();
}

// 4. A quiet seat shows as "may be away", then is dropped, with nobody sending anything:
//    the room's own alarm notices, since keep-alive pings don't wake it.
{
  const roomName = fresh('away');
  const ann = await client('awayann-01', 'Ann', false, { roomName, ping: 500 });
  const zed = await client('awayzed-01', 'Zed', false, { roomName }); // never pings
  let s = await until(ann, (s) => s.people.length === 2, 'two seated');
  assert.equal(person(s, 'Zed').away, null, 'not away yet');
  s = await until(ann, (s) => person(s, 'Zed')?.away, 'Zed shows as away', AWAY + 4000);
  assert.equal(person(s, 'Ann').away, null, 'a pinging seat is not away');
  assert.ok(s.now - person(s, 'Zed').away >= AWAY, 'away carries when Zed was last heard from');
  await until(ann, (s) => !person(s, 'Zed'), 'Zed dropped without anyone sending a message', STALE + 4000);
  assert.equal(person(zed.state, 'Zed').away, null, 'your own seat never shows as away to you');
  ann.ws.close();
  zed.ws.close();
}

console.log('timeouts ok');
