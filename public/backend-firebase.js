// Live backend: Firebase Auth (Google sign-in) + Firestore.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, onSnapshot, collection, query, where, getDocs, serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export function createFirebaseBackend(config) {
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const finishedCache = new Map(); // "lid/gw" → preds of a finished gameweek

  const code = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');

  return {
    demo: false,
    now: () => new Date(),
    onUser(cb) {
      return onAuthStateChanged(auth, u => cb(u && { uid: u.uid, name: u.displayName || 'Player' }));
    },
    async signIn() {
      const p = new GoogleAuthProvider();
      try { await signInWithPopup(auth, p); }
      catch (e) {
        if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment'].includes(e.code)) await signInWithRedirect(auth, p);
        else if (e.code !== 'auth/popup-closed-by-user') throw e;
      }
    },
    signOut: () => signOut(auth),
    onSeason(cb) {
      return onSnapshot(doc(db, 'football/season'), s => cb(s.data() || { teams: [], fixtures: [] }));
    },
    async myLeagues(uid) {
      const s = await getDocs(query(collection(db, 'leagues'), where('members', 'array-contains', uid)));
      return s.docs.map(d => ({ id: d.id, ...d.data() }));
    },
    onLeague(lid, cb) {
      return onSnapshot(doc(db, 'leagues', lid), s => cb(s.exists() ? { id: s.id, ...s.data() } : null));
    },
    async createLeague(uid, { name, startGw, displayName }) {
      const id = code();
      await setDoc(doc(db, 'leagues', id), {
        name, startGw, owner: uid, members: [uid], names: { [uid]: displayName }, createdAt: serverTimestamp(),
      });
      return id;
    },
    async joinLeague(uid, lid, displayName) {
      const ref = doc(db, 'leagues', lid);
      const s = await getDoc(ref);
      if (!s.exists()) throw new Error('No league has that code.');
      const l = s.data();
      if (l.members.includes(uid)) return lid;
      await updateDoc(ref, { members: [...l.members, uid], names: { ...l.names, [uid]: displayName } });
      return lid;
    },
    async setName(uid, league, name) {
      await updateDoc(doc(db, 'leagues', league.id), { names: { ...league.names, [uid]: name } });
    },
    // Returns { [gw]: { [uid]: pred | { hidden: true } } }. Other players' picks are
    // refused by the rules until kick-off; that shows here as hidden.
    async loadPreds(league, gws, finished) {
      const out = {};
      await Promise.all(gws.flatMap(gw => {
        const key = `${league.id}/${gw}`;
        if (finishedCache.has(key)) { out[gw] = finishedCache.get(key); return []; }
        out[gw] = {};
        return league.members.map(async uid => {
          try {
            const s = await getDoc(doc(db, 'leagues', league.id, 'predictions', `${gw}_${uid}`));
            if (s.exists()) out[gw][uid] = s.data();
          } catch (e) {
            if (e.code === 'permission-denied') out[gw][uid] = { hidden: true };
            else throw e;
          }
        });
      }));
      for (const gw of gws) if (finished.includes(gw)) finishedCache.set(`${league.id}/${gw}`, out[gw]);
      return out;
    },
    async savePred(uid, league, gw, picks, golden) {
      await setDoc(doc(db, 'leagues', league.id, 'predictions', `${gw}_${uid}`), {
        uid, gw, picks, golden: golden ?? null, updatedAt: serverTimestamp(),
      });
    },
  };
}
