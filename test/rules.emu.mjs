// Security-rule tests. Run with: npm run test:rules (starts the Firestore emulator).
import test, { before, after, beforeEach } from 'node:test';
import { readFileSync } from 'node:fs';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, Timestamp, collection, query, where, getDocs } from 'firebase/firestore';

let env;
const H = 3600e3;
before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-golden-fixture',
    firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
  });
});
after(() => env.cleanup());

// GW19 kicks off in 5 h (open), GW18 locked (kick-off in 1 h), GW17 kicked off an hour ago.
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async ctx => {
    const db = ctx.firestore();
    const now = Date.now();
    for (const [n, k] of [[17, now - H], [18, now + H], [19, now + 5 * H]]) {
      await setDoc(doc(db, 'gameweeks', String(n)), { n, firstKickoff: Timestamp.fromMillis(k), deadline: Timestamp.fromMillis(k - 2 * H) });
    }
    await setDoc(doc(db, 'leagues/ABC123'), { name: 'Test', owner: 'alice', startGw: 17, members: ['alice', 'bob'], names: { alice: 'Alice', bob: 'Bob' } });
    await setDoc(doc(db, 'leagues/ABC123/predictions/19_bob'), { uid: 'bob', gw: 19, picks: { 1: [1, 0] }, golden: 1 });
    await setDoc(doc(db, 'leagues/ABC123/predictions/17_bob'), { uid: 'bob', gw: 17, picks: { 1: [1, 0] }, golden: 1 });
  });
});

const as = uid => env.authenticatedContext(uid).firestore();
const pred = (uid, gw) => ({ uid, gw, picks: { 1: [2, 1] }, golden: 1 });

test('save your own picks before the deadline', async () => {
  await assertSucceeds(setDoc(doc(as('alice'), 'leagues/ABC123/predictions/19_alice'), pred('alice', 19)));
});

test('no saving after the deadline (2 hours before kick-off)', async () => {
  await assertFails(setDoc(doc(as('alice'), 'leagues/ABC123/predictions/18_alice'), pred('alice', 18)));
  await assertFails(setDoc(doc(as('alice'), 'leagues/ABC123/predictions/17_alice'), pred('alice', 17)));
});

test("no writing someone else's picks", async () => {
  await assertFails(setDoc(doc(as('alice'), 'leagues/ABC123/predictions/19_bob'), pred('bob', 19)));
  await assertFails(setDoc(doc(as('alice'), 'leagues/ABC123/predictions/19_bob'), pred('alice', 19)));
});

test("other players' picks are hidden until the first kick-off", async () => {
  await assertFails(getDoc(doc(as('alice'), 'leagues/ABC123/predictions/19_bob')));
  await assertSucceeds(getDoc(doc(as('alice'), 'leagues/ABC123/predictions/17_bob')));
  await assertSucceeds(getDoc(doc(as('bob'), 'leagues/ABC123/predictions/19_bob')));
});

test('outsiders cannot read or write picks', async () => {
  await assertFails(getDoc(doc(as('eve'), 'leagues/ABC123/predictions/17_bob')));
  await assertFails(setDoc(doc(as('eve'), 'leagues/ABC123/predictions/19_eve'), pred('eve', 19)));
  await assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'leagues/ABC123')));
});

test('join a league by adding only yourself', async () => {
  const db = as('carol');
  await assertFails(updateDoc(doc(db, 'leagues/ABC123'), { members: ['alice', 'bob', 'carol', 'dave'], names: { alice: 'Alice', bob: 'Bob', carol: 'C', dave: 'D' } }));
  await assertFails(updateDoc(doc(db, 'leagues/ABC123'), { members: ['carol'], names: { carol: 'C' } }));
  await assertFails(updateDoc(doc(db, 'leagues/ABC123'), { members: ['alice', 'bob', 'carol'], names: { alice: 'Alice', bob: 'Bob', carol: 'C' }, startGw: 1 }));
  await assertSucceeds(updateDoc(doc(db, 'leagues/ABC123'), { members: ['alice', 'bob', 'carol'], names: { alice: 'Alice', bob: 'Bob', carol: 'Carol' } }));
});

test('members rename only themselves', async () => {
  await assertSucceeds(updateDoc(doc(as('bob'), 'leagues/ABC123'), { names: { alice: 'Alice', bob: 'Bobby' } }));
  await assertFails(updateDoc(doc(as('bob'), 'leagues/ABC123'), { names: { alice: 'Loser', bob: 'Bob' } }));
  await assertFails(updateDoc(doc(as('bob'), 'leagues/ABC123'), { startGw: 30 }));
});

test('list only your own leagues', async () => {
  await assertSucceeds(getDocs(query(collection(as('alice'), 'leagues'), where('members', 'array-contains', 'alice'))));
  await assertFails(getDocs(collection(as('alice'), 'leagues')));
});

test('create a league with only yourself in it', async () => {
  const db = as('dan');
  await assertSucceeds(setDoc(doc(db, 'leagues/NEW111'), { name: 'Mine', owner: 'dan', startGw: 19, members: ['dan'], names: { dan: 'Dan' } }));
  await assertFails(setDoc(doc(db, 'leagues/NEW222'), { name: 'Mine', owner: 'dan', startGw: 19, members: ['dan', 'alice'], names: { dan: 'Dan' } }));
});

test('football data is read-only', async () => {
  await assertFails(setDoc(doc(as('alice'), 'football/season'), { teams: [] }));
  await assertFails(setDoc(doc(as('alice'), 'gameweeks/19'), { n: 19 }));
  await assertSucceeds(getDoc(doc(as('alice'), 'gameweeks/19')));
});
