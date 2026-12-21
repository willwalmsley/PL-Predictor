// Runs from .github/workflows/sync.yml:
//  1. copies fixtures, scores and gameweek deadlines into Firestore;
//  2. once a gameweek has kicked off, saves each league's picks for it into one
//     document (leagues/{id}/weeks/{gw}), so the site reads one document per week.
// Secrets: FIREBASE_SERVICE_ACCOUNT (required), FOOTBALL_DATA_TOKEN (football-data.org;
// without it the Fantasy Premier League feed is used).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp, FieldValue } from 'firebase-admin/firestore';
import { transformFD } from './transform-fd.mjs';
import { transform as transformFPL } from './transform.mjs';

async function getJSON(url, headers = {}) {
  const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (prediction-league-sync)', ...headers } });
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

async function loadFootball() {
  const token = process.env.FOOTBALL_DATA_TOKEN?.trim();
  if (token) {
    const data = await getJSON('https://api.football-data.org/v4/competitions/PL/matches', { 'X-Auth-Token': token });
    return { source: 'football-data.org', ...transformFD(data) };
  }
  console.log('No FOOTBALL_DATA_TOKEN secret found, so using the Fantasy Premier League feed.');
  const base = 'https://fantasy.premierleague.com/api';
  const [bootstrap, fpl] = await Promise.all([getJSON(`${base}/bootstrap-static/`), getJSON(`${base}/fixtures/`)]);
  return { source: 'fantasy.premierleague.com', ...transformFPL(bootstrap, fpl) };
}

let key;
try { key = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || ''); }
catch {
  const v = (process.env.FIREBASE_SERVICE_ACCOUNT || '').trim();
  console.error(`The FIREBASE_SERVICE_ACCOUNT secret isn't the whole key file. It should start with { and end with }, ` +
    `but it starts with "${v.slice(0, 1)}" and ends with "${v.slice(-1)}". Paste the entire .json file again.`);
  process.exit(1);
}
initializeApp({ credential: cert(key) });
const db = getFirestore();

const { source, teams, fixtures, gameweeks } = await loadFootball();
if (!fixtures.length) throw new Error(`No fixtures came back from ${source}.`);

// One document holds the whole season (~60 KB), so the page loads it in one read.
const ref = db.doc('football/season');
const old = (await ref.get()).data();
const same = old && old.source === source && JSON.stringify(old.fixtures) === JSON.stringify(fixtures) && JSON.stringify(old.teams) === JSON.stringify(teams);
if (!same) await ref.set({ source, teams, fixtures, updatedAt: Timestamp.now() });

// Small per-gameweek documents: the security rules read these to lock and reveal picks.
let batch = db.batch();
for (const g of gameweeks) {
  batch.set(db.doc(`gameweeks/${g.n}`), {
    n: g.n,
    firstKickoff: Timestamp.fromDate(g.firstKickoff),
    deadline: Timestamp.fromDate(g.deadline),
    finished: g.finished,
  });
}
await batch.commit();
console.log(`${same ? 'No fixture changes' : 'Fixtures updated'} from ${source}: ${teams.length} teams, ${fixtures.length} fixtures, ${gameweeks.length} gameweeks.`);

// Save picks for every gameweek that has kicked off. "through" is the last
// gameweek such that it and every one before it has started.
const now = Date.now();
let through = 0;
for (const g of [...gameweeks].sort((a, b) => a.n - b.n)) {
  if (g.firstKickoff.getTime() <= now) through = g.n; else break;
}
if (through > 0) {
  const leagues = await db.collection('leagues').where('archivedThrough', '<', through).get();
  let saved = 0;
  for (const l of leagues.docs) {
    const d = l.data();
    batch = db.batch();
    for (let gw = Math.max(d.archivedThrough + 1, d.startGw); gw <= through; gw++) {
      const refs = d.members.map(uid => l.ref.collection('predictions').doc(`${gw}_${uid}`));
      const docs = refs.length ? await db.getAll(...refs) : [];
      const picks = {};
      for (const p of docs) if (p.exists) picks[p.get('uid')] = { picks: p.get('picks') || {}, golden: p.get('golden') ?? null };
      batch.set(l.ref.collection('weeks').doc(String(gw)), { gw, picks, savedAt: FieldValue.serverTimestamp() });
      saved++;
    }
    batch.update(l.ref, { archivedThrough: through });
    await batch.commit();
  }
  console.log(`Saved ${saved} league week(s) through gameweek ${through} for ${leagues.size} league(s).`);
}
