import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarize, fmt, nearestCard, DECK } from '../public/logic.js';

const votes = (...vs) => vs.map((v, i) => ({ v, name: `p${i}`, id: `c${i}` }));

test('no numeric votes', () => {
  assert.deepEqual(summarize(votes('?', 'cup')), { count: 0, played: 2, abstained: 2 });
  assert.deepEqual(summarize([]), { count: 0, played: 0, abstained: 0 });
});

test('average, median and most common ignore ? and coffee', () => {
  const s = summarize(votes('5', '3', '5', '8', '?', 'cup'));
  assert.equal(s.count, 4);
  assert.equal(s.abstained, 2);
  assert.equal(s.avg, 5.25);
  assert.equal(s.med, 5);
  assert.equal(s.mode, '5');
  assert.equal(s.suggest, '5');
  assert.equal(s.agree, 2 / 6, 'agreement counts every card played');
  assert.equal(s.consensus, false);
});

test('even count median is the mean of the middle two', () => {
  assert.equal(summarize(votes('2', '3', '5', '8')).med, 4);
});

test('a tie for most common goes to the larger card', () => {
  assert.equal(summarize(votes('3', '3', '8', '8')).mode, '8');
});

test('when no card repeats there is no most common; the log uses the card nearest the median', () => {
  const s = summarize(votes('2', '8', '13'));
  assert.equal(s.mode, null);
  assert.equal(s.agree, 0);
  assert.equal(s.suggest, '8');
  assert.equal(summarize(votes('3', '13')).suggest, '8', 'median 8');
  assert.equal(summarize(votes('2', '8')).suggest, '5', 'median 5');
  assert.equal(summarize(votes('3')).mode, '3', 'a single vote is its own mode');
});

test('nearestCard prefers the larger card on a tie', () => {
  assert.equal(nearestCard(4), '5');
  assert.equal(nearestCard(10.5), '13');
  assert.equal(nearestCard(0.25), '½');
});

test('half point counts as 0.5', () => {
  assert.equal(summarize(votes('½', '1')).avg, 0.75);
});

test('consensus needs two or more cards, all the same number, nobody passing', () => {
  assert.equal(summarize(votes('8', '8', '8')).consensus, true);
  assert.equal(summarize(votes('8')).consensus, false);
  const s = summarize(votes('5', '5', '?', 'cup'));
  assert.equal(s.consensus, false, 'not consensus while others passed');
  assert.equal(s.unanimous, true, 'but every number agrees');
  assert.equal(s.agree, 0.5);
});

test('split when lowest and highest are three or more deck steps apart', () => {
  const s = summarize(votes('3', '5', '13'));
  assert.equal(s.split, true);
  assert.equal(s.lo.id, 'c0');
  assert.equal(s.hi.id, 'c2');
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
