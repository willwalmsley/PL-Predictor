// Pure game logic: no Firebase, no DOM. Shared by the web page and the tests.
//
// Shapes used throughout:
//   team     { id, name, short }
//   fixture  { id, gw (number|null), kickoff (ISO string|null), home, away,
//              hs (number|null), as (number|null), started, finished }
//   pred     { uid, gw, picks: { [fixtureId]: [home, away] }, golden: fixtureId|null }

export const LOCK_HOURS = 2;
const HOUR = 3600e3;

const sign = n => (n > 0 ? 1 : n < 0 ? -1 : 0);
export const outcome = (h, a) => sign(h - a); // 1 home win, 0 draw, -1 away win

export const hasScore = f => Number.isInteger(f.hs) && Number.isInteger(f.as);

// Points for one prediction: 1 for the right result, +2 more for the exact score.
// The golden fixture doubles whatever the match scored.
export function matchPoints(pick, fixture, golden = false) {
  if (!pick || !hasScore(fixture)) return { pts: 0, result: false, exact: false };
  const [ph, pa] = pick;
  const result = outcome(ph, pa) === outcome(fixture.hs, fixture.as);
  const exact = ph === fixture.hs && pa === fixture.as;
  const base = (result ? 1 : 0) + (exact ? 2 : 0);
  return { pts: golden ? base * 2 : base, result, exact };
}

export const gwFixtures = (fixtures, gw) =>
  fixtures
    .filter(f => f.gw === gw)
    .sort((a, b) => (a.kickoff || '').localeCompare(b.kickoff || '') || a.id - b.id);

export function gwTimes(fixtures, gw) {
  const ks = gwFixtures(fixtures, gw).map(f => f.kickoff).filter(Boolean).sort();
  if (!ks.length) return null;
  const firstKickoff = new Date(ks[0]);
  return { firstKickoff, deadline: new Date(firstKickoff - LOCK_HOURS * HOUR) };
}

export const allGws = fixtures =>
  [...new Set(fixtures.map(f => f.gw).filter(g => g != null))].sort((a, b) => a - b);

// upcoming → open for picks; locked → deadline passed, nothing kicked off;
// live → under way; finished → every fixture in it has finished.
export function gwStatus(fixtures, gw, now = new Date()) {
  const list = gwFixtures(fixtures, gw);
  const t = gwTimes(fixtures, gw);
  if (!list.length || !t) return 'upcoming';
  if (list.every(f => f.finished)) return 'finished';
  if (now >= t.firstKickoff || list.some(f => f.started)) return 'live';
  if (now >= t.deadline) return 'locked';
  return 'open';
}

export const isLocked = (fixtures, gw, now = new Date()) => {
  const t = gwTimes(fixtures, gw);
  return !!t && now >= t.deadline;
};

// The gameweek to show by default: one in progress, else the next one still open,
// else the last one.
export function currentGw(fixtures, now = new Date()) {
  const gws = allGws(fixtures);
  const live = gws.find(g => ['live', 'locked'].includes(gwStatus(fixtures, g, now)));
  if (live != null) return live;
  const open = gws.find(g => gwStatus(fixtures, g, now) === 'open');
  return open ?? gws[gws.length - 1] ?? 1;
}

// Picks that count once a gameweek is locked: anything missing becomes 0-0.
export function effectivePicks(pred, fixtures, gw, now = new Date()) {
  const locked = isLocked(fixtures, gw, now);
  const out = {};
  for (const f of gwFixtures(fixtures, gw)) {
    const p = pred?.picks?.[f.id];
    if (Array.isArray(p) && p.length === 2 && p.every(Number.isInteger)) out[f.id] = p;
    else if (locked) out[f.id] = [0, 0];
  }
  return { picks: out, golden: pred?.golden ?? null, missing: locked && !pred };
}

export function gwScore(pred, fixtures, gw, now = new Date()) {
  const { picks, golden, missing } = effectivePicks(pred, fixtures, gw, now);
  let pts = 0, exact = 0, results = 0;
  const rows = {};
  for (const f of gwFixtures(fixtures, gw)) {
    const m = matchPoints(picks[f.id], f, golden === f.id);
    rows[f.id] = m;
    pts += m.pts;
    exact += m.exact ? 1 : 0;
    results += m.result ? 1 : 0;
  }
  return { pts, exact, results, rows, picks, golden, missing };
}

// preds: { [gw]: { [uid]: pred } }
// joined: { [uid]: first gameweek they play }. A player takes part in a week only
// from the gameweek they joined, so late joiners aren't handed 0-0 losses.
export function seasonSummary(members, fixtures, preds, startGw, now = new Date(), joined = {}) {
  const first = u => Math.max(startGw, joined[u] ?? startGw);
  const per = Object.fromEntries(members.map(u => [u, { wins: 0, draws: 0, losses: 0, pts: 0, exact: 0, played: 0 }]));
  const weeks = [];
  for (const gw of allGws(fixtures).filter(g => g >= startGw)) {
    const status = gwStatus(fixtures, gw, now);
    if (status === 'open' || status === 'upcoming') continue;
    const players = members.filter(u => first(u) <= gw);
    if (!players.length) continue;
    const scores = Object.fromEntries(players.map(u => [u, gwScore(preds[gw]?.[u], fixtures, gw, now)]));
    const top = Math.max(...players.map(u => scores[u].pts));
    const leaders = players.filter(u => scores[u].pts === top);
    const done = status === 'finished';
    // A week needs at least two players to have a winner.
    const contest = players.length > 1;
    const winner = done && contest && leaders.length === 1 ? leaders[0] : null;
    for (const u of players) {
      per[u].pts += scores[u].pts;
      per[u].exact += scores[u].exact;
      if (!done) continue;
      per[u].played++;
      if (!contest) continue;
      if (winner === u) per[u].wins++;
      else if (!winner && leaders.includes(u)) per[u].draws++;
      else per[u].losses++;
    }
    weeks.push({ gw, status, players, scores, winner, draw: done && contest && leaders.length > 1 });
  }
  return { per, weeks };
}

// ---------- League tables ----------

// results: [{ home, away, hs, as }]
export function buildTable(teams, results) {
  const rows = new Map(teams.map(t => [t.id, { id: t.id, name: t.name, short: t.short, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, gd: 0, pts: 0 }]));
  for (const r of results) {
    const h = rows.get(r.home), a = rows.get(r.away);
    if (!h || !a) continue;
    h.p++; a.p++;
    h.gf += r.hs; h.ga += r.as; a.gf += r.as; a.ga += r.hs;
    const o = outcome(r.hs, r.as);
    if (o > 0) { h.w++; a.l++; h.pts += 3; }
    else if (o < 0) { a.w++; h.l++; a.pts += 3; }
    else { h.d++; a.d++; h.pts++; a.pts++; }
  }
  const list = [...rows.values()];
  for (const r of list) r.gd = r.gf - r.ga;
  list.sort((x, y) => y.pts - x.pts || y.gd - x.gd || y.gf - x.gf || x.name.localeCompare(y.name));
  list.forEach((r, i) => (r.pos = i + 1));
  return list;
}

export const realTable = (teams, fixtures) =>
  buildTable(teams, fixtures.filter(f => f.finished && hasScore(f)));

// A player's table: real results from before the league started, then their own
// predicted score for every finished match from the start gameweek on. Both
// tables therefore cover exactly the same games.
export function predictedTable(teams, fixtures, preds, uid, startGw, now = new Date()) {
  const results = [];
  const picksByGw = {};
  for (const f of fixtures) {
    if (!f.finished || !hasScore(f)) continue;
    if (f.gw == null || f.gw < startGw) { results.push(f); continue; }
    picksByGw[f.gw] ??= effectivePicks(preds[f.gw]?.[uid], fixtures, f.gw, now).picks;
    const p = picksByGw[f.gw][f.id] || [0, 0];
    results.push({ home: f.home, away: f.away, hs: p[0], as: p[1] });
  }
  return buildTable(teams, results);
}

// Sum of how many places each team is away from its real position.
export function tableDistance(real, guess) {
  const pos = new Map(guess.map(r => [r.id, r.pos]));
  return real.reduce((s, r) => s + Math.abs(r.pos - (pos.get(r.id) ?? r.pos)), 0);
}
