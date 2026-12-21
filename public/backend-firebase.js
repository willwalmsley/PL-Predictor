// Live backend: Firebase Auth (Google sign-in) + Firestore.
import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import {
  getAuth, onAuthStateChanged, GoogleAuthProvider, signInWithPopup, signInWithRedirect, signOut,
  deleteUser, reauthenticateWithPopup,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import {
  getFirestore, doc, getDoc, setDoc, updateDoc, deleteDoc, deleteField, onSnapshot, collection, query, where,
  getDocs, serverTimestamp, arrayUnion, arrayRemove, writeBatch,
} from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

export function createFirebaseBackend(config) {
  const app = initializeApp(config);
  const auth = getAuth(app);
  const db = getFirestore(app);
  const weekCache = new Map(); // "lid/gw" → saved week (they don't change once saved)

  const code = () => Array.from(crypto.getRandomValues(new Uint8Array(6)), b => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  const L = id => doc(db, 'leagues', id);
  const P = (lid, gw, uid) => doc(db, 'leagues', lid, 'predictions', `${gw}_${uid}`);

  // Delete one player's picks in a league, for the given gameweeks.
  async function wipePicks(league, uid, gws) {
    for (let i = 0; i < gws.length; i += 400) {
      const b = writeBatch(db);
      for (const gw of gws.slice(i, i + 400)) b.delete(P(league.id, gw, uid));
      await b.commit();
    }
    const saved = gws.filter(g => g <= (league.archivedThrough ?? 0));
    await Promise.all(saved.map(async gw => {
      try { await updateDoc(doc(db, 'leagues', league.id, 'weeks', String(gw)), { [`picks.${uid}`]: deleteField() }); }
      catch (e) { if (e.code !== 'not-found') throw e; }
      weekCache.delete(`${league.id}/${gw}`);
    }));
  }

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
        else if (e.code !== 'auth/popup-closed-by-user' && e.code !== 'auth/cancelled-popup-request') throw e;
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
    async getLeague(lid) {
      const s = await getDoc(L(lid));
      return s.exists() ? { id: s.id, ...s.data() } : null;
    },
    onLeague(lid, cb) {
      return onSnapshot(L(lid), s => cb(s.exists() ? { id: s.id, ...s.data() } : null), () => cb(null));
    },
    async createLeague(uid, { name, startGw, displayName }) {
      const id = code();
      await setDoc(L(id), {
        name, startGw, archivedThrough: startGw - 1, owner: uid, members: [uid],
        names: { [uid]: displayName }, joined: { [uid]: startGw }, requests: {}, createdAt: serverTimestamp(),
      });
      return id;
    },
    requestJoin: (uid, lid, name) => updateDoc(L(lid), { [`requests.${uid}`]: { name, at: Date.now() } }),
    cancelRequest: (uid, lid) => updateDoc(L(lid), { [`requests.${uid}`]: deleteField() }),
    approve: (league, uid, gw) => updateDoc(L(league.id), {
      members: arrayUnion(uid),
      [`names.${uid}`]: league.requests[uid]?.name || 'Player',
      [`joined.${uid}`]: gw,
      [`requests.${uid}`]: deleteField(),
    }),
    decline: (league, uid) => updateDoc(L(league.id), { [`requests.${uid}`]: deleteField() }),
    async removeMember(league, uid, gws) {
      await updateDoc(L(league.id), { members: arrayRemove(uid), [`names.${uid}`]: deleteField(), [`joined.${uid}`]: deleteField() });
      await wipePicks(league, uid, gws);
    },
    async leave(uid, league, gws) {
      await wipePicks(league, uid, gws);
      await updateDoc(L(league.id), { members: arrayRemove(uid), [`names.${uid}`]: deleteField(), [`joined.${uid}`]: deleteField() });
    },
    deleteLeague: league => deleteDoc(L(league.id)),
    renameLeague: (league, name) => updateDoc(L(league.id), { name }),
    setName: (uid, league, name) => updateDoc(L(league.id), { [`names.${uid}`]: name }),

    // Returns { [gw]: { [uid]: pred | { hidden: true } } }.
    // Weeks the sync job has saved cost one read for everybody's picks; newer
    // weeks are read player by player, and the rules hide others' until kick-off.
    async loadPreds(league, gws) {
      const out = {};
      await Promise.all(gws.map(async gw => {
        const key = `${league.id}/${gw}`;
        if (gw <= (league.archivedThrough ?? 0)) {
          if (!weekCache.has(key)) {
            const s = await getDoc(doc(db, 'leagues', league.id, 'weeks', String(gw)));
            weekCache.set(key, s.exists() ? s.data().picks || {} : {});
          }
          out[gw] = weekCache.get(key);
          return;
        }
        out[gw] = {};
        await Promise.all(league.members.map(async uid => {
          try {
            const s = await getDoc(P(league.id, gw, uid));
            if (s.exists()) out[gw][uid] = s.data();
          } catch (e) {
            if (e.code === 'permission-denied') out[gw][uid] = { hidden: true };
            else throw e;
          }
        }));
      }));
      return out;
    },
    savePred: (uid, league, gw, picks, golden) => setDoc(P(league.id, gw, uid), {
      uid, gw, picks, golden: golden ?? null, updatedAt: serverTimestamp(),
    }),

    // Leaves every league (deleting the ones you created), removes your picks,
    // then deletes your sign-in account.
    async deleteAccount(uid, gws) {
      const leagues = await this.myLeagues(uid);
      for (const l of leagues) {
        if (l.owner === uid) await deleteDoc(L(l.id));
        else await this.leave(uid, l, gws.filter(g => g >= l.startGw));
      }
      try { await deleteUser(auth.currentUser); }
      catch (e) {
        if (e.code !== 'auth/requires-recent-login') throw e;
        await reauthenticateWithPopup(auth.currentUser, new GoogleAuthProvider());
        await deleteUser(auth.currentUser);
      }
    },
  };
}
