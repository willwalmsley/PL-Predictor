// Copies Premier League fixtures, scores and gameweek deadlines into Firestore.
// Run by .github/workflows/sync.yml. Needs FIREBASE_SERVICE_ACCOUNT (JSON key).
import { initializeApp, cert } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { transform } from './transform.mjs';

const BASE = 'https://fantasy.premierleague.com/api';
const get = async path => {
  const r = await fetch(`${BASE}/${path}`, { headers: { 'User-Agent': 'Mozilla/5.0 (prediction-league-sync)' } });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json();
};

const [bootstrap, fpl] = await Promise.all([get('bootstrap-static/'), get('fixtures/')]);
const { teams, fixtures, gameweeks } = transform(bootstrap, fpl);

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

// One document holds the whole season (~60 KB), so the page loads it in one read.
const ref = db.doc('football/season');
const old = (await ref.get()).data();
const same = old && JSON.stringify(old.fixtures) === JSON.stringify(fixtures) && JSON.stringify(old.teams) === JSON.stringify(teams);
if (!same) await ref.set({ teams, fixtures, updatedAt: Timestamp.now() });

// Small per-gameweek documents: the security rules read these to lock and reveal picks.
const batch = db.batch();
for (const g of gameweeks) {
  batch.set(db.doc(`gameweeks/${g.n}`), {
    n: g.n,
    firstKickoff: Timestamp.fromDate(g.firstKickoff),
    deadline: Timestamp.fromDate(g.deadline),
    finished: g.finished,
  });
}
await batch.commit();
console.log(`${same ? 'No fixture changes' : 'Fixtures updated'}; ${teams.length} teams, ${fixtures.length} fixtures, ${gameweeks.length} gameweeks.`);
