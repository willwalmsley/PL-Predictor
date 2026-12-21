// Security-rule tests. Run with: npm run test:rules (starts the Firestore emulator).
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, Timestamp, collection, query, where, getDocs } from 'firebase/firestore';

let env;
const H = 3600e3;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-super10',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(() => env.cleanup());

const L = 'leagues/ABC123';
const base = {
  name: 'Test', owner: 'alice', startGw: 17, archivedThrough: 16,
  members: ['alice', 'bob'], names: { alice: 'Alice', bob: 'Bob' }, joined: { alice: 17, bob: 17 }, requests: {},
};

// GW19 kicks off in 5 h (open), GW18 locked (kick-off in 1 h), GW17 kicked off an hour ago.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const now = Date.now();
    for (const [n, k] of [[17, now - H], [18, now + H], [19, now + 5 * H]]) {
      await setDoc(doc(db, 'gameweeks', String(n)), { n, firstKickoff: Timestamp.fromMillis(k), deadline: Timestamp.fromMillis(k - 2 * H) });
    }
    await setDoc(doc(db, L), base);
    await setDoc(doc(db, `${L}/predictions/19_bob`), { uid: 'bob', gw: 19, picks: { 1: [1, 0] }, golden: 1 });
    await setDoc(doc(db, `${L}/predictions/17_bob`), { uid: 'bob', gw: 17, picks: { 1: [1, 0] }, golden: 1 });
    await setDoc(doc(db, `${L}/weeks/17`), { gw: 17, picks: { alice: { picks: {}, golden: null }, bob: { picks: { 1: [1, 0] }, golden: 1 } } });
  });
});

const as = uid => env.authenticatedContext(uid).firestore();
const pred = (uid, gw) => ({ uid, gw, picks: { 1: [2, 1] }, golden: 1 });

// ---- picks ----
test('save your own picks before the deadline', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), `${L}/predictions/19_alice`), pred('alice', 19)));
});

test('no saving after the deadline (2 hours before kick-off)', async () => {
  await assertFails(setDoc(doc(as('alice'), `${L}/predictions/18_alice`), pred('alice', 18)));
  await assertFails(setDoc(doc(as('alice'), `${L}/predictions/17_alice`), pred('alice', 17)));
});

test("no writing someone else's picks", async () => {
  await assertFails(setDoc(doc(as('alice'), `${L}/predictions/19_bob`), pred('bob', 19)));
  await assertFails(setDoc(doc(as('alice'), `${L}/predictions/19_bob`), pred('alice', 19)));
});

test("other players' picks are hidden until the first kick-off", async () => {
  await assertFails(getDoc(doc(as('alice'), `${L}/predictions/19_bob`)));
  await assertSucceeds(getDoc(doc(as('alice'), `${L}/predictions/17_bob`)));
  await assertSucceeds(getDoc(doc(as('bob'), `${L}/predictions/19_bob`)));
});

test('outsiders cannot read picks or saved weeks, or write picks', async () => {
  await assertFails(getDoc(doc(as('eve'), `${L}/predictions/17_bob`)));
  await assertFails(getDoc(doc(as('eve'), `${L}/weeks/17`)));
  await assertFails(setDoc(doc(as('eve'), `${L}/predictions/19_eve`), pred('eve', 19)));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), L)));
});

test('members read saved weeks; nobody but the sync job writes them', async () => {
  await assertSucceeds(getDoc(doc(as('bob'), `${L}/weeks/17`)));
  await assertFails(setDoc(doc(as('bob'), `${L}/weeks/18`), { gw: 18, picks: {} }));
  await assertFails(updateDoc(doc(as('bob'), `${L}/weeks/17`), { 'picks.bob': { picks: { 1: [9, 9] }, golden: 1 } }));
});

// ---- joining ----
test('ask to join: only your own request, no self-approval', async () => {
  const db = as('carol');
  await assertSucceeds(updateDoc(doc(db, L), { 'requests.carol': { name: 'Carol', at: 1 } }));
  await assertFails(updateDoc(doc(db, L), { 'requests.dave': { name: 'Dave', at: 1 } }));
  await assertFails(updateDoc(doc(db, L), { members: ['alice', 'bob', 'carol'] }));
  await assertSucceeds(updateDoc(doc(db, L), { 'requests.carol': deleteField() }));
});

test('the creator approves, declines and removes; members cannot', async () => {
  await env.withSecurityRulesDisabled(ctx => updateDoc(doc(ctx.firestore(), L), { 'requests.carol': { name: 'Carol', at: 1 }, 'requests.dave': { name: 'Dave', at: 1 } }));
  await assertFails(updateDoc(doc(as('bob'), L), { members: ['alice', 'bob', 'carol'], 'names.carol': 'Carol', 'requests.carol': deleteField() }));
  await assertSucceeds(updateDoc(doc(as('alice'), L), { members: ['alice', 'bob', 'carol'], 'names.carol': 'Carol', 'joined.carol': 19, 'requests.carol': deleteField() }));
  await assertSucceeds(updateDoc(doc(as('alice'), L), { 'requests.dave': deleteField() }));
  await assertSucceeds(updateDoc(doc(as('alice'), L), { members: ['alice', 'carol'], 'names.bob': deleteField(), 'joined.bob': deleteField() }));
  await assertFails(updateDoc(doc(as('alice'), L), { members: ['carol'] })); // cannot remove themselves
  await assertFails(updateDoc(doc(as('alice'), L), { owner: 'carol' }));
  await assertFails(updateDoc(doc(as('alice'), L), { archivedThrough: 30 }));
});

test("the creator wipes a removed member's picks", async () => {
  await assertSucceeds(deleteDoc(doc(as('alice'), `${L}/predictions/17_bob`)));
  await assertSucceeds(updateDoc(doc(as('alice'), `${L}/weeks/17`), { 'picks.bob': deleteField() }));
  await assertFails(deleteDoc(doc(as('carol'), `${L}/predictions/19_bob`)));
});

test('members leave by removing only themselves; the creator cannot leave', async () => {
  await assertFails(updateDoc(doc(as('bob'), L), { members: ['bob'], 'names.alice': deleteField(), 'joined.alice': deleteField() }));
  await assertSucceeds(updateDoc(doc(as('bob'), L), { members: ['alice'], 'names.bob': deleteField(), 'joined.bob': deleteField() }));
  await assertSucceeds(deleteDoc(doc(as('bob'), `${L}/predictions/19_bob`)));
  await assertFails(updateDoc(doc(as('alice'), L), { members: ['bob'], 'names.alice': deleteField(), 'joined.alice': deleteField() }));
});

test('members rename only themselves; only the creator renames the league', async () => {
  await assertSucceeds(updateDoc(doc(as('bob'), L), { 'names.bob': 'Bobby' }));
  await assertFails(updateDoc(doc(as('bob'), L), { 'names.alice': 'Loser' }));
  await assertFails(updateDoc(doc(as('bob'), L), { name: 'Bob rules' }));
  await assertSucceeds(updateDoc(doc(as('alice'), L), { name: 'New name' }));
  await assertFails(updateDoc(doc(as('bob'), L), { startGw: 30 }));
});

test('only the creator deletes the league', async () => {
  await assertFails(deleteDoc(doc(as('bob'), L)));
  await assertSucceeds(deleteDoc(doc(as('alice'), L)));
});

test('list only your own leagues', async () => {
  await assertSucceeds(getDocs(query(collection(as('alice'), 'leagues'), where('members', 'array-contains', 'alice'))));
  await assertFails(getDocs(collection(as('alice'), 'leagues')));
});

test('create a league with only yourself in it', async () => {
  const db = as('dan');
  const ok = { name: 'Mine', owner: 'dan', startGw: 19, archivedThrough: 18, members: ['dan'], names: { dan: 'Dan' }, joined: { dan: 19 }, requests: {} };
  await assertSucceeds(setDoc(doc(db, 'leagues/NEW111'), ok));
  await assertFails(setDoc(doc(db, 'leagues/NEW222'), { ...ok, members: ['dan', 'alice'] }));
  await assertFails(setDoc(doc(db, 'leagues/NEW333'), { ...ok, archivedThrough: 40 }));
});

test('football data is read-only', async () => {
  await assertFails(setDoc(doc(as('alice'), 'football/season'), { teams: [] }));
  await assertFails(setDoc(doc(as('alice'), 'gameweeks/19'), { n: 19 }));
  await assertSucceeds(getDoc(doc(as('alice'), 'gameweeks/19')));
});

test('a member can remove their own saved picks but not change them', async () => {
  await assertSucceeds(updateDoc(doc(as('bob'), `${L}/weeks/17`), { 'picks.bob': deleteField() }));
  await assertFails(updateDoc(doc(as('bob'), `${L}/weeks/17`), { 'picks.alice': deleteField() }));
});
