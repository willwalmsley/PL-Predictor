// Turns the Fantasy Premier League feed into the app's own shapes.
// bootstrap: https://fantasy.premierleague.com/api/bootstrap-static/
// fpl:       https://fantasy.premierleague.com/api/fixtures/
import { gwTimes, allGws } from '../public/scoring.js';

export function transform(bootstrap, fpl) {
  const teams = bootstrap.teams.map(t => ({ id: t.id, name: t.name, short: t.short_name }));
  const fixtures = fpl.map(f => ({
    id: f.id,
    gw: f.event ?? null, // null while a match is postponed
    kickoff: f.kickoff_time ?? null,
    home: f.team_h,
    away: f.team_a,
    hs: f.team_h_score ?? null,
    as: f.team_a_score ?? null,
    started: !!f.started,
    finished: !!(f.finished || f.finished_provisional),
    min: f.minutes ?? 0,
  }));
  const gameweeks = allGws(fixtures).map(n => {
    const t = gwTimes(fixtures, n);
    return t && {
      n,
      firstKickoff: t.firstKickoff,
      deadline: t.deadline,
      finished: fixtures.filter(f => f.gw === n).every(f => f.finished),
    };
  }).filter(Boolean);
  return { teams, fixtures, gameweeks };
}
