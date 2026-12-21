import test from 'node:test';
import assert from 'node:assert/strict';
import { transformFD } from '../sync/transform-fd.mjs';

const team = (id, name, tla) => ({ id, name: `${name} FC`, shortName: name, tla });
const ARS = team(57, 'Arsenal', 'ARS'), CHE = team(61, 'Chelsea', 'CHE'), LIV = team(64, 'Liverpool', 'LIV'), MCI = team(65, 'Man City', 'MCI');
const m = (id, matchday, utcDate, status, home, away, ft = null) => ({
  id, matchday, utcDate, status, homeTeam: home, awayTeam: away,
  score: { fullTime: ft ? { home: ft[0], away: ft[1] } : { home: null, away: null } },
});

const feed = {
  matches: [
    m(1, 17, '2026-12-26T12:30:00Z', 'FINISHED', ARS, CHE, [2, 1]),
    m(2, 17, '2026-12-26T15:00:00Z', 'IN_PLAY', LIV, MCI, [1, 1]),
    m(3, 17, '2026-12-27T16:30:00Z', 'POSTPONED', CHE, LIV),
    m(4, 18, '2026-12-30T19:30:00Z', 'TIMED', MCI, ARS),
    // Round 12 game rearranged into the GW18 dates: counts in GW18.
    m(5, 12, '2026-12-30T20:00:00Z', 'TIMED', CHE, MCI),
    // Round 10 game rearranged to a lone midweek date: counts nowhere.
    m(6, 10, '2027-01-20T19:45:00Z', 'TIMED', LIV, ARS),
    m(7, 10, '2026-11-08T15:00:00Z', 'FINISHED', ARS, LIV, [0, 0]),
    m(8, 12, '2026-11-29T15:00:00Z', 'FINISHED', LIV, CHE, [3, 0]),
  ],
};

test('maps teams by short name and three-letter code', () => {
  const { teams } = transformFD(feed);
  assert.deepEqual(teams.find(t => t.id === 57), { id: 57, name: 'Arsenal', short: 'ARS' });
  assert.equal(teams.length, 4);
});

test('scores, live and finished flags', () => {
  const f = Object.fromEntries(transformFD(feed).fixtures.map(x => [x.id, x]));
  assert.deepEqual([f[1].hs, f[1].as, f[1].finished], [2, 1, true]);
  assert.deepEqual([f[2].hs, f[2].as, f[2].started, f[2].finished], [1, 1, true, false]);
  assert.deepEqual([f[4].hs, f[4].started], [null, false]);
});

test('postponed matches belong to no gameweek', () => {
  const f = transformFD(feed).fixtures.find(x => x.id === 3);
  assert.equal(f.gw, null);
});

test('a rearranged match counts in the gameweek it is played in, or none', () => {
  const f = Object.fromEntries(transformFD(feed).fixtures.map(x => [x.id, x]));
  assert.equal(f[5].gw, 18);
  assert.equal(f[6].gw, null);
  assert.equal(f[7].gw, 10);
});

test('gameweek deadlines are 2 hours before the first kick-off', () => {
  const gw17 = transformFD(feed).gameweeks.find(g => g.n === 17);
  assert.equal(gw17.deadline.toISOString(), '2026-12-26T10:30:00.000Z');
  assert.equal(gw17.finished, false);
});
