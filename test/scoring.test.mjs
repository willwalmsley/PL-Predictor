import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../public/scoring.js';

const fx = (id, gw, kickoff, home, away, hs = null, as = null, finished = hs != null) =>
  ({ id, gw, kickoff, home, away, hs, as, started: finished, finished });

test('result only = 1, exact score = 3, wrong = 0', () => {
  const f = { hs: 1, as: 0 };
  assert.equal(S.matchPoints([2, 0], f).pts, 1);
  assert.equal(S.matchPoints([1, 0], f).pts, 3);
  assert.equal(S.matchPoints([0, 0], f).pts, 0);
  assert.equal(S.matchPoints([1, 1], { hs: 1, as: 1 }).pts, 3);
  assert.equal(S.matchPoints([2, 2], { hs: 1, as: 1 }).pts, 1);
});

test('golden fixture doubles the match points', () => {
  assert.equal(S.matchPoints([1, 0], { hs: 1, as: 0 }, true).pts, 6);
  assert.equal(S.matchPoints([3, 0], { hs: 1, as: 0 }, true).pts, 2);
  assert.equal(S.matchPoints([0, 1], { hs: 1, as: 0 }, true).pts, 0);
});

test('unplayed match scores nothing', () => {
  assert.equal(S.matchPoints([1, 0], { hs: null, as: null }).pts, 0);
});

const fixtures = [
  fx(1, 19, '2026-12-26T12:30:00Z', 1, 2, 2, 1),
  fx(2, 19, '2026-12-26T15:00:00Z', 3, 4, 0, 0),
  fx(3, 20, '2026-12-30T19:30:00Z', 2, 3),
  fx(4, null, null, 4, 1), // postponed: belongs to no gameweek yet
];

test('deadline is 2 hours before the first kick-off', () => {
  const t = S.gwTimes(fixtures, 19);
  assert.equal(t.deadline.toISOString(), '2026-12-26T10:30:00.000Z');
});

test('gameweek status follows the clock', () => {
  assert.equal(S.gwStatus(fixtures, 20, new Date('2026-12-30T10:00:00Z')), 'open');
  assert.equal(S.gwStatus(fixtures, 20, new Date('2026-12-30T18:00:00Z')), 'locked');
  assert.equal(S.gwStatus(fixtures, 20, new Date('2026-12-30T19:31:00Z')), 'live');
  assert.equal(S.gwStatus(fixtures, 19, new Date('2026-12-30T10:00:00Z')), 'finished');
});

test('postponed matches are left out of every gameweek', () => {
  assert.deepEqual(S.gwFixtures(fixtures, 19).map(f => f.id), [1, 2]);
  assert.ok(!S.allGws(fixtures).includes(null));
});

test('a missed gameweek counts as 0-0 for every game once locked', () => {
  const now = new Date('2026-12-27T00:00:00Z');
  const s = S.gwScore(undefined, fixtures, 19, now);
  assert.deepEqual(s.picks, { 1: [0, 0], 2: [0, 0] });
  assert.equal(s.pts, 3); // fixture 2 finished 0-0
  assert.ok(s.missing);
  // before the deadline nothing is filled in
  assert.deepEqual(S.effectivePicks(undefined, fixtures, 20, new Date('2026-12-28T00:00:00Z')).picks, {});
});

test('a game left blank in a saved prediction also counts as 0-0', () => {
  const s = S.gwScore({ picks: { 1: [2, 1] }, golden: 1 }, fixtures, 19, new Date('2026-12-27T00:00:00Z'));
  assert.equal(s.pts, 6 + 3);
});

test('gameweek winner, draw on level points, season tally', () => {
  const now = new Date('2026-12-27T00:00:00Z');
  const preds = {
    19: {
      a: { picks: { 1: [2, 1], 2: [1, 1] }, golden: 1 }, // 6 + 1 = 7
      b: { picks: { 1: [1, 0], 2: [0, 0] }, golden: 2 }, // 1 + 6 = 7
    },
  };
  const s = S.seasonSummary(['a', 'b'], fixtures, preds, 19, now);
  assert.equal(s.weeks[0].draw, true);
  assert.equal(s.per.a.draws, 1);
  assert.equal(s.per.b.draws, 1);
  preds[19].b.golden = null; // b now 1 + 3 = 4
  const s2 = S.seasonSummary(['a', 'b'], fixtures, preds, 19, now);
  assert.equal(s2.weeks[0].winner, 'a');
  assert.equal(s2.per.a.wins, 1);
  assert.equal(s2.per.b.losses, 1);
});

test('gameweeks before the league started are ignored', () => {
  const s = S.seasonSummary(['a'], fixtures, {}, 20, new Date('2026-12-27T00:00:00Z'));
  assert.equal(s.weeks.length, 0);
});

const teams = [1, 2, 3, 4].map(id => ({ id, name: `Team ${id}`, short: `T${id}` }));

test('real table sorts by points, goal difference, goals scored', () => {
  const t = S.realTable(teams, fixtures);
  assert.equal(t[0].id, 1);
  assert.equal(t[0].pts, 3);
  assert.deepEqual(t.find(r => r.id === 3), { ...t.find(r => r.id === 3), p: 1, d: 1, pts: 1 });
  assert.equal(t[3].id, 2);
});

test('predicted table uses real results before the start gameweek, picks after', () => {
  const all = [fx(9, 18, '2026-12-20T15:00:00Z', 2, 1, 3, 0), ...fixtures];
  const preds = { 19: { a: { picks: { 1: [0, 2], 2: [1, 0] } } } };
  const t = S.predictedTable(teams, all, preds, 'a', 19, new Date('2026-12-27T00:00:00Z'));
  const team2 = t.find(r => r.id === 2);
  assert.equal(team2.pts, 6); // real 3-0 win in GW18 + predicted 0-2 away win
  assert.equal(team2.p, 2);
  const real = S.realTable(teams, all);
  assert.ok(S.tableDistance(real, t) > 0);
  assert.equal(S.tableDistance(real, real), 0);
});

test('a late joiner only plays from the gameweek they joined', () => {
  const now = new Date('2026-12-31T00:00:00Z');
  const all = [...fixtures.filter(f => f.gw !== 20), fx(5, 21, '2026-12-30T12:00:00Z', 1, 2, 1, 0)];
  const preds = { 19: { a: { picks: { 1: [2, 1] } } }, 21: { a: { picks: { 5: [0, 0] } }, c: { picks: { 5: [1, 0] } } } };
  const s = S.seasonSummary(['a', 'c'], all, preds, 19, now, { a: 19, c: 21 });
  const w19 = s.weeks.find(w => w.gw === 19);
  assert.deepEqual(w19.players, ['a']);
  assert.equal(w19.winner, null); // no contest with one player
  assert.equal(s.per.c.losses, 0);
  assert.equal(s.per.c.wins, 1); // won GW21 3-0
  assert.equal(s.per.a.played, 2);
});
