import assert from 'node:assert/strict';
import { whoAt, slotsFor, teamsFrom, tally, standings, ord, freshTopic } from '../logic.js';
import { PAST_ROUNDS } from '../past-rounds.js';

// Snake order with 4 drafters over 4 rounds
const order = ['a', 'b', 'c', 'd'];
const seq = Array.from({ length: 16 }, (_, i) => whoAt(order, i)).join('');
assert.equal(seq, 'abcddcbaabcddcba');
assert.deepEqual(slotsFor(order, 'a', 4), [0, 7, 8, 15]);
assert.deepEqual(slotsFor(['x', 'y', 'z'], 'z', 3), [2, 3, 8]);
const picks = seq.split('').map((id, i) => ({ uid: id, t: id + i }));
assert.deepEqual(teamsFrom(order, picks, 4)[1], { id: 'b', picks: ['b1', 'b6', 'b9', 'b14'] });

// Borda tally: everyone ranks the other three teams
const r = tally(order, {
  a: ['b', 'c', 'd'],
  b: ['a', 'c', 'd'],
  c: ['b', 'a', 'd'],
  d: ['b', 'a', 'c']
});
assert.deepEqual(r.map(x => [x.id, x.points, x.place]), [['b', 9, 1], ['a', 7, 2], ['c', 5, 3], ['d', 3, 4]]);
assert.equal(r[0].firsts, 3);
// Self-votes and duplicates are ignored
const r2 = tally(['a', 'b'], { a: ['a', 'b', 'b'], b: ['a'] });
assert.deepEqual(r2.map(x => [x.id, x.points]), [['a', 1], ['b', 1]]);
assert.equal(r2[0].place, 1); assert.equal(r2[1].place, 1); // full tie shares 1st
// No votes at all keeps draft order with shared place
assert.deepEqual(tally(['a', 'b'], {}).map(x => x.place), [1, 1]);

// Standings from the 11 real past rounds
const s = standings(PAST_ROUNDS);
const by = Object.fromEntries(s.map(x => [x.name, x]));
assert.equal(by.Andrew.wins, 3);   // Home Appliances, Iconic Animals, Historical Events
assert.equal(by.Justin.wins, 3);   // Musicians, Villains, Brands
assert.equal(by.Austin.wins, 2);
assert.equal(by.Harrison.wins, 2);
assert.equal(by.Nathan.wins, 1);
assert.equal(by.Braxton.wins, 0);
assert.equal(by.Andrew.games, 11);
assert.equal(by.Justin.games, 4);
assert.equal(by.Justin.streak, 3);
assert.equal(s.reduce((n, x) => n + x.wins, 0), 11);
assert.equal(by.Nathan.lasts, 7);
console.log('leaderboard:', s.map(x => `${x.name} ${x.wins}W avg ${x.avg.toFixed(2)}`).join(' | '));

assert.equal(ord(1), '1st'); assert.equal(ord(2), '2nd'); assert.equal(ord(3), '3rd'); assert.equal(ord(11), '11th'); assert.equal(ord(22), '22nd');
assert.ok(freshTopic(['Cereals'], () => 0) !== 'Cereals');
console.log('all logic tests pass');

// Reading Claude's ranking
import { parseRanking, rankingPrompt } from '../logic.js';
const T = ['Justin', 'Andrew', 'Nathan', 'Austin', 'Braxton'].map(n => ({ id: n.toLowerCase(), name: n }));
const claude = `Great drafts all around. Austin made a bold call with Muhammad.

**Final ranking**
1. **Justin** – the strongest overall
2. Andrew: deep and balanced
3rd place: Nathan
#4 - Austin
5. Braxton, who reached a bit (sorry Andrew fans)`;
assert.deepEqual(parseRanking(claude, T).order, ['justin', 'andrew', 'nathan', 'austin', 'braxton']);
// Headings and medals with no numbers fall back to order of first mention
const r3 = parseRanking('Winner: Nathan\nRunner-up: Justin\nThen Austin', T);
assert.deepEqual(r3.order, ['nathan', 'justin', 'austin']);
assert.deepEqual(r3.missing, ['andrew', 'braxton']);
// A name inside another word does not count
assert.deepEqual(parseRanking('1. Austinite fans\n1. Andrew', T).order, ['andrew']);
assert.ok(rankingPrompt('Cereals', [{ name: 'A', picks: ['x', 'y'] }]).includes('A: x, y'));
console.log('ranking parser tests pass');
