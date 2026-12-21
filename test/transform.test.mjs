import test from 'node:test';
import assert from 'node:assert/strict';
import { transform } from '../sync/transform.mjs';

// Trimmed copies of the FPL feed's real field names.
const bootstrap = { teams: [{ id: 1, name: 'Arsenal', short_name: 'ARS' }, { id: 2, name: 'Chelsea', short_name: 'CHE' }] };
const fpl = [
  { id: 10, event: 19, kickoff_time: '2026-12-26T12:30:00Z', team_h: 1, team_a: 2, team_h_score: 2, team_a_score: 2, started: true, finished: false, finished_provisional: true, minutes: 90 },
  { id: 11, event: 19, kickoff_time: '2026-12-26T17:30:00Z', team_h: 2, team_a: 1, team_h_score: null, team_a_score: null, started: false, finished: false, finished_provisional: false, minutes: 0 },
  { id: 12, event: null, kickoff_time: null, team_h: 1, team_a: 2, team_h_score: null, team_a_score: null, started: false, finished: false, finished_provisional: false, minutes: 0 },
];

test('maps teams, fixtures and gameweek deadlines', () => {
  const { teams, fixtures, gameweeks } = transform(bootstrap, fpl);
  assert.deepEqual(teams[0], { id: 1, name: 'Arsenal', short: 'ARS' });
  assert.equal(fixtures[0].finished, true); // provisional full time counts
  assert.equal(fixtures[2].gw, null); // postponed
  assert.equal(gameweeks.length, 1);
  assert.equal(gameweeks[0].deadline.toISOString(), '2026-12-26T10:30:00.000Z');
  assert.equal(gameweeks[0].finished, false);
});
