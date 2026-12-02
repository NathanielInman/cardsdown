import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, fmt, DECK } from '../public/logic.js';

const votes = (...vs) => vs.map((v, i) => ({ v, name: `p${i}`, cid: `c${i}` }));

test('no numeric votes', () => {
  assert.deepEqual(summarize(votes('?', 'cup')), { count: 0 });
  assert.deepEqual(summarize([]), { count: 0 });
});

test('average, median and most common ignore ? and coffee', () => {
  const s = summarize(votes('5', '3', '5', '8', '?', 'cup'));
  assert.equal(s.count, 4);
  assert.equal(s.avg, 5.25);
  assert.equal(s.med, 5);
  assert.equal(s.mode, '5');
  assert.equal(s.agree, 0.5);
  assert.equal(s.consensus, false);
});

test('even count median is the mean of the middle two', () => {
  assert.equal(summarize(votes('2', '3', '5', '8')).med, 4);
});

test('a tie for most common goes to the larger card', () => {
  assert.equal(summarize(votes('3', '3', '8', '8')).mode, '8');
});

test('half point counts as 0.5', () => {
  const s = summarize(votes('½', '1'));
  assert.equal(s.avg, 0.75);
});

test('consensus needs at least two matching votes', () => {
  assert.equal(summarize(votes('8', '8', '8')).consensus, true);
  assert.equal(summarize(votes('8')).consensus, false);
});

test('split when lowest and highest are three or more deck steps apart', () => {
  const s = summarize(votes('3', '5', '13'));
  assert.equal(s.split, true);
  assert.equal(s.lo.cid, 'c0');
  assert.equal(s.hi.cid, 'c2');
  assert.equal(summarize(votes('3', '5', '8')).split, false);
  assert.equal(summarize(votes('0', '2')).split, true);
});

test('fmt rounds to one decimal and drops .0', () => {
  assert.equal(fmt(5), '5');
  assert.equal(fmt(5.25), '5.3');
  assert.equal(fmt(0.5), '0.5');
});

test('deck has the coffee and unsure cards', () => {
  assert.ok(DECK.includes('?'));
  assert.ok(DECK.includes('cup'));
});
