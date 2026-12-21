// Turns football-data.org's v4 feed into the app's own shapes.
// matches: GET https://api.football-data.org/v4/competitions/PL/matches
//
// football-data.org keeps a rearranged match in its original round ("matchday"),
// even when it's played weeks later. Our rule is that a postponed match scores
// nothing until it's played inside an actual gameweek, so each match is placed
// in the gameweek whose dates it falls in, or in none.
import { gwTimes, allGws } from '../public/scoring.js';

const DAY = 864e5;
const OFF = new Set(['POSTPONED', 'SUSPENDED', 'CANCELLED']);
const STARTED = new Set(['IN_PLAY', 'PAUSED', 'LIVE', 'FINISHED', 'AWARDED']);
const DONE = new Set(['FINISHED', 'AWARDED']);

// The round's main dates: the 5-day stretch holding most of its matches
// (the earliest such stretch on a tie, as rearranged games come later).
function mainSpell(times) {
  const s = [...times].sort((a, b) => a - b);
  let best = { start: s[0], n: 0 };
  for (const t of s) {
    const n = s.filter(x => x >= t && x <= t + 5 * DAY).length;
    if (n > best.n) best = { start: t, n };
  }
  const core = s.filter(x => x >= best.start && x <= best.start + 5 * DAY);
  return { start: core[0], end: core[core.length - 1] };
}

export function assignGameweeks(raw) {
  // Each round's dates, from the matches played close to the round's middle.
  const byRound = new Map();
  for (const m of raw) {
    if (m.matchday == null || OFF.has(m.status) || !m.utcDate) continue;
    (byRound.get(m.matchday) || byRound.set(m.matchday, []).get(m.matchday)).push(Date.parse(m.utcDate));
  }
  const windows = [];
  for (const [round, times] of byRound) windows.push({ round, ...mainSpell(times) });
  const inWindow = (w, t) => t >= w.start - DAY && t <= w.end + DAY;
  return m => {
    if (m.matchday == null || OFF.has(m.status) || !m.utcDate) return null;
    const t = Date.parse(m.utcDate);
    const own = windows.find(w => w.round === m.matchday);
    if (own && t >= own.start && t <= own.end) return m.matchday;
    return windows.find(w => inWindow(w, t))?.round ?? null;
  };
}

// football-data.org's short names that read oddly on their own.
const NAMES = { 'Brighton Hove': 'Brighton', Nottingham: "Nott'm Forest", Wolverhampton: 'Wolves' };

const score = (m, side) => {
  const v = m.score?.fullTime?.[side] ?? m.score?.regularTime?.[side] ?? m.score?.halfTime?.[side];
  return Number.isInteger(v) ? v : null;
};

export function transformFD(data) {
  const raw = data.matches || [];
  const teams = new Map();
  for (const m of raw) {
    for (const t of [m.homeTeam, m.awayTeam]) {
      if (t?.id != null && !teams.has(t.id)) teams.set(t.id, { id: t.id, name: NAMES[t.shortName] || t.shortName || t.name, short: t.tla || (t.shortName || t.name).slice(0, 3).toUpperCase() });
    }
  }
  const gwOf = assignGameweeks(raw);
  const fixtures = raw.map(m => {
    const started = STARTED.has(m.status);
    return {
      id: m.id,
      gw: gwOf(m),
      kickoff: m.utcDate ?? null,
      home: m.homeTeam?.id,
      away: m.awayTeam?.id,
      hs: started ? score(m, 'home') : null,
      as: started ? score(m, 'away') : null,
      started,
      finished: DONE.has(m.status),
      status: m.status,
    };
  });
  const gameweeks = allGws(fixtures).map(n => {
    const t = gwTimes(fixtures, n);
    return t && { n, firstKickoff: t.firstKickoff, deadline: t.deadline, finished: fixtures.filter(f => f.gw === n).every(f => f.finished) };
  }).filter(Boolean);
  return { teams: [...teams.values()].sort((a, b) => a.name.localeCompare(b.name)), fixtures, gameweeks };
}
