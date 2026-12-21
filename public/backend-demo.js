// Demo backend: the whole app on made-up sample data, kept in memory.
// Open the site with ?demo to use it. Nothing here touches Firebase.

const TEAMS = [
  ['Arsenal', 'ARS'], ['Aston Villa', 'AVL'], ['Bournemouth', 'BOU'], ['Brentford', 'BRE'], ['Brighton', 'BHA'],
  ['Burnley', 'BUR'], ['Chelsea', 'CHE'], ['Crystal Palace', 'CRY'], ['Everton', 'EVE'], ['Fulham', 'FUL'],
  ['Leeds', 'LEE'], ['Liverpool', 'LIV'], ['Man City', 'MCI'], ['Man Utd', 'MUN'], ['Newcastle', 'NEW'],
  ["Nott'm Forest", 'NFO'], ['Sunderland', 'SUN'], ['Spurs', 'TOT'], ['West Ham', 'WHU'], ['Wolves', 'WOL'],
].map(([name, short], i) => ({ id: i + 1, name, short }));

function rng(seed) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const goals = r => [0, 0, 1, 1, 1, 2, 2, 3, 4][Math.floor(r() * 9)];

// Round-robin rounds (circle method), second half of the season reversed.
function rounds() {
  const ids = TEAMS.map(t => t.id), n = ids.length, out = [];
  let arr = ids.slice();
  for (let r = 0; r < n - 1; r++) {
    const games = [];
    for (let i = 0; i < n / 2; i++) {
      const a = arr[i], b = arr[n - 1 - i];
      games.push(r % 2 ? [b, a] : [a, b]);
    }
    out.push(games);
    arr = [arr[0], arr[n - 1], ...arr.slice(1, n - 1)];
  }
  return [...out, ...out.map(g => g.map(([a, b]) => [b, a]))];
}

const LIVE_GW = 18, START_GW = 16;
const ME = 'demo-you', FRIEND = 'demo-sam';

function buildSeason(now) {
  const r = rng(7);
  const fixtures = [];
  const day = 864e5;
  let id = 1;
  rounds().forEach((games, i) => {
    const gw = i + 1;
    // GW18 started 3 hours ago; GW19 kicks off in 2 days; earlier ones are done.
    const base = now.getTime() + (gw - LIVE_GW) * 4 * day - 3 * 3600e3;
    games.forEach((g, k) => {
      const kickoff = new Date(base + Math.floor(k / 3) * 2.5 * 3600e3);
      kickoff.setUTCMinutes(k % 2 ? 0 : 30, 0, 0);
      const finished = kickoff.getTime() + 2 * 3600e3 < now.getTime();
      const started = kickoff < now;
      const f = { id: id++, gw, kickoff: kickoff.toISOString(), home: g[0], away: g[1], hs: null, as: null, started, finished, min: 0 };
      if (started) { f.hs = goals(r); f.as = goals(r); f.min = finished ? 90 : 60; }
      fixtures.push(f);
    });
  });
  // One postponed game: off the schedule until it is rearranged.
  fixtures.find(f => f.gw === 19 && f.id % 10 === 3).gw = null;
  return { teams: TEAMS, fixtures };
}

function buildPreds(season) {
  const r = rng(42), preds = {};
  for (let gw = START_GW; gw <= 19; gw++) {
    preds[gw] = {};
    for (const uid of [ME, FRIEND]) {
      if (gw === 19 && uid === ME) continue; // your picks for GW19 are still to make
      if (gw === 17 && uid === FRIEND) continue; // Sam forgot GW17: all 0-0
      const games = season.fixtures.filter(f => f.gw === gw);
      const picks = {};
      for (const f of games) picks[f.id] = r() < 0.3 && f.hs != null ? [f.hs, f.as] : [goals(r), goals(r)];
      preds[gw][uid] = { uid, gw, picks, golden: games[Math.floor(r() * games.length)].id };
    }
  }
  return preds;
}

export function createDemoBackend() {
  const now = new Date();
  const season = buildSeason(now);
  const preds = buildPreds(season);
  const t19 = Math.min(...season.fixtures.filter(f => f.gw === 19).map(f => Date.parse(f.kickoff)));
  let league = {
    id: 'DEMO42', name: 'Boxing Day Bragging Rights', startGw: START_GW, archivedThrough: START_GW - 1, owner: ME,
    members: [ME, FRIEND], names: { [ME]: 'You', [FRIEND]: 'Sam' }, joined: { [ME]: START_GW, [FRIEND]: START_GW },
    // Someone waiting for you to let them in.
    requests: { 'demo-jo': { name: 'Jo', at: Date.now() - 3600e3 } },
  };
  const leagueSubs = new Set();
  const userSubs = new Set();
  let user = null;
  const set = l => { league = l; leagueSubs.forEach(cb => cb(league)); };
  const without = (o, k) => { const c = { ...o }; delete c[k]; return c; };

  return {
    demo: true,
    now: () => new Date(),
    onUser(cb) { userSubs.add(cb); cb(user); return () => userSubs.delete(cb); },
    async signIn() { user = { uid: ME, name: 'You' }; userSubs.forEach(cb => cb(user)); },
    async signOut() { user = null; userSubs.forEach(cb => cb(user)); },
    onSeason(cb) { cb(season); return () => {}; },
    async myLeagues() { return league ? [league] : []; },
    async getLeague(id) { return league && id === league.id ? league : null; },
    onLeague(_, cb) { leagueSubs.add(cb); cb(league); return () => leagueSubs.delete(cb); },
    async createLeague() { return league.id; },
    async requestJoin() {},
    async cancelRequest() {},
    async approve(_, uid, gw) {
      set({ ...league, members: [...league.members, uid], names: { ...league.names, [uid]: league.requests[uid].name }, joined: { ...league.joined, [uid]: gw }, requests: without(league.requests, uid) });
    },
    async decline(_, uid) { set({ ...league, requests: without(league.requests, uid) }); },
    async removeMember(_, uid) {
      for (const gw of Object.keys(preds)) delete preds[gw][uid];
      set({ ...league, members: league.members.filter(u => u !== uid), names: without(league.names, uid), joined: without(league.joined, uid) });
    },
    async leave() {},
    async deleteLeague() { league = null; leagueSubs.forEach(cb => cb(null)); },
    async renameLeague(_, name) { set({ ...league, name }); },
    async setName(uid, _, name) { set({ ...league, names: { ...league.names, [uid]: name } }); },
    async loadPreds(_, gws) {
      const out = {};
      for (const gw of gws) {
        out[gw] = structuredClone(preds[gw] || {});
        // Same rule as the real database: other players' picks stay hidden until kick-off.
        if (gw === 19 && Date.now() < t19 && out[gw][FRIEND]) out[gw][FRIEND] = { hidden: true };
      }
      return out;
    },
    async savePred(uid, _, gw, picks, golden) {
      (preds[gw] ??= {})[uid] = { uid, gw, picks, golden };
    },
    async deleteAccount() { await this.signOut(); },
  };
}
