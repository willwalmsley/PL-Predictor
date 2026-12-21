import * as G from './scoring.js';
import { firebaseConfig } from './firebase-config.js';

const params = new URLSearchParams(location.search);
const useDemo = params.has('demo') || !firebaseConfig;
const backend = useDemo
  ? (await import('./backend-demo.js')).createDemoBackend()
  : (await import('./backend-firebase.js')).createFirebaseBackend(firebaseConfig);

const S = {
  user: undefined, // undefined = still checking, null = signed out
  season: null,
  league: null,
  leagues: [],
  preds: {},
  gw: null,
  drafts: {},
  saving: false,
  error: '',
  picking: false, // showing the league picker / create / join screen
  pending: [], // leagues you've asked to join: [{ id, name, status }]
};
const BRAND = 'Super 10 Predictor';

// ---------- helpers ----------
const $ = sel => document.querySelector(sel);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const fmtDay = d => new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
const fmtTime = d => new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(d);
const fmtWhen = d => new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
function countdown(to, now) {
  let s = Math.max(0, Math.floor((to - now) / 1000));
  const d = Math.floor(s / 86400); s %= 86400;
  const h = Math.floor(s / 3600); s %= 3600;
  const m = Math.floor(s / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.t);
  toast.t = setTimeout(() => (t.hidden = true), 2600);
}
const team = id => S.season.teams.find(t => t.id === id) || { name: '?', short: '?' };
const name = uid => S.league?.names?.[uid] || 'Player';
const me = () => S.user?.uid;
const view = () => (['picks', 'standings', 'tables', 'league'].includes(location.hash.slice(1)) ? location.hash.slice(1) : 'picks');
const fixtures = () => S.season?.fixtures || [];
// Everyone in the league, you first.
const members = () => [me(), ...(S.league?.members || []).filter(u => u !== me())].filter(u => S.league?.members.includes(u));
const isOwner = () => S.league?.owner === me();
// The first gameweek a member plays: when they were let in, or the league's start.
const firstGw = u => Math.max(S.league.startGw, S.league.joined?.[u] ?? S.league.startGw);
const playersIn = gw => members().filter(u => firstGw(u) <= gw);
// The gameweek a newly approved member starts from: the next one still open.
function nextOpenGw() {
  const now = backend.now();
  const open = G.allGws(fixtures()).find(g => g >= S.league.startGw && G.gwStatus(fixtures(), g, now) === 'open');
  return open ?? Math.max(S.league.startGw, G.currentGw(fixtures(), now) + 1);
}
const seasonGws = () => G.allGws(fixtures()).filter(g => g >= (S.league?.startGw ?? 1));

// ---------- data flow ----------
let leagueUnsub = null;

function openLeague(id) {
  leagueUnsub?.();
  store.set('gf.league', id);
  S.league = null; S.preds = {}; S.drafts = {}; S.picking = false; S.error = '';
  let first = true;
  leagueUnsub = backend.onLeague(id, async l => {
    // Deleted, or you were removed: back to your list of leagues.
    if (!l || !l.members.includes(me())) {
      leagueUnsub?.();
      S.league = null;
      if (l || !first) toast(l ? 'You are no longer in that league' : 'That league was deleted');
      await loadLeagues();
      return render();
    }
    const archived = S.league?.archivedThrough;
    S.league = l;
    if (first || archived !== l.archivedThrough) { first = false; refreshPreds(); }
    else render();
  });
}

async function loadLeagues() {
  S.leagues = await backend.myLeagues(me());
  // Requests you've sent: see whether each was accepted.
  const pend = store.get(`gf.pending.${me()}`) || [];
  S.pending = (await Promise.all(pend.map(async p => {
    const l = await backend.getLeague(p.id).catch(() => null);
    if (!l) return null;
    if (l.members.includes(me())) return null; // accepted: it's in S.leagues now
    return { id: l.id, name: l.name, waiting: !!l.requests?.[me()] };
  }))).filter(Boolean);
  store.set(`gf.pending.${me()}`, S.pending.filter(p => p.waiting).map(p => ({ id: p.id })));
}

let loading = 0;
async function refreshPreds() {
  if (!S.league || !S.season?.fixtures.length) return render();
  const now = backend.now();
  const fx = fixtures();
  const upTo = Math.max(G.currentGw(fx, now), S.gw ?? 0);
  const gws = G.allGws(fx).filter(g => g >= Math.min(S.league.startGw, S.gw ?? Infinity) && g <= upTo);
  const ticket = ++loading;
  try {
    const preds = await backend.loadPreds(S.league, gws);
    if (ticket !== loading) return;
    S.preds = { ...S.preds, ...preds };
  } catch (e) { S.error = e.message; }
  render();
}

// Re-check every 30 s: countdowns tick, and picks appear once the first match kicks off.
let lastStatuses = '';
setInterval(() => {
  if (!S.season) return;
  const now = backend.now();
  const st = G.allGws(fixtures()).map(g => G.gwStatus(fixtures(), g, now)).join();
  if (st !== lastStatuses) { lastStatuses = st; refreshPreds(); }
  else if (!document.activeElement?.matches('input')) render();
}, 30000);
addEventListener('hashchange', render);

// ---------- drafts (your unsaved picks) ----------
function draft(gw) {
  if (!S.drafts[gw]) {
    const saved = S.preds[gw]?.[me()];
    const local = store.get(`gf.draft.${S.league.id}.${gw}`);
    S.drafts[gw] = local || { picks: { ...(saved?.picks || {}) }, golden: saved?.golden ?? null };
  }
  return S.drafts[gw];
}
function keepDraft(gw) { store.set(`gf.draft.${S.league.id}.${gw}`, S.drafts[gw]); }
function dropDraft(gw) { try { localStorage.removeItem(`gf.draft.${S.league.id}.${gw}`); } catch {} }
function isDirty(gw) {
  const saved = S.preds[gw]?.[me()];
  const d = S.drafts[gw];
  if (!d) return false;
  return JSON.stringify(normal(d)) !== JSON.stringify(normal(saved || { picks: {}, golden: null }));
}
const normal = p => ({ picks: Object.fromEntries(Object.entries(p.picks || {}).sort()), golden: p.golden ?? null });

// ---------- render ----------
function render() {
  const app = $('#app');
  const focus = document.activeElement?.id;
  const sel = focus && document.activeElement.selectionStart;
  if (S.user === undefined) app.innerHTML = band('') + `<p class="wrap muted">Loading…</p>`;
  else if (!S.user) app.innerHTML = landing() + footer();
  else if (!S.league || S.picking) app.innerHTML = setup() + footer();
  else app.innerHTML = main() + footer();
  if (focus && document.getElementById(focus)) {
    const el = document.getElementById(focus);
    el.focus();
    try { if (sel != null) el.setSelectionRange(sel, sel); } catch {}
  }
}

const footer = () => `<footer class="wrap foot">
  <span>${BRAND} is a free game for fun. No money, no prizes.</span>
  <a href="privacy.html">Privacy and rules</a>
  <span>Fixtures and results from <a href="https://www.football-data.org/">football-data.org</a>.</span>
  ${S.user ? '<button class="linkish" data-act="delete-account">Delete my account</button>' : ''}
</footer>`;

const demoBar = () => (backend.demo ? `<div class="demo">Demo with sample fixtures, scores and a pretend friend. Nothing you do here is saved.</div>` : '');

function band(inner, tabs = '') {
  return `${demoBar()}<header class="band"><div class="wrap top"><h1>${BRAND}</h1>${inner}</div>${tabs}</header>`;
}

function landing() {
  return band('') + `
  <section class="band"><div class="wrap hero">
    <h2>Call every score. Pick one to go golden.</h2>
    <p>A free weekly football prediction game for you and your mates. Call the score of every top-flight fixture in the gameweek, win the week, and see whose imaginary league table ends up closest to the real one. Start a league for any group and run it yourself.</p>
    <div class="row">
      <button class="btn gold" data-act="signin">${backend.demo ? 'Start the demo' : 'Sign in with Google'}</button>
      ${backend.demo ? '' : `<a class="btn ghost" style="color:#fff;border-color:rgba(255,255,255,.4);text-decoration:none;display:inline-flex;align-items:center" href="?demo">Try the demo</a>`}
    </div>
    ${S.error ? `<p class="note" style="color:var(--ink)">${esc(S.error)}</p>` : ''}
  </div></section>
  <section class="wrap rules">
    <div><b>1 point</b>Right result: home win, draw or away win.</div>
    <div><b>+2 points</b>Exact score on top, so a perfect call is worth 3.</div>
    <div class="g"><b>× 2</b>Your golden fixture doubles that match, up to 6 points.</div>
    <div><b>2 hours</b>Picks lock 2 hours before the first kick-off and stay hidden until it starts. Miss the deadline and every game counts as 0-0.</div>
  </section>`;
}

function upcomingGws() {
  const now = backend.now();
  return G.allGws(fixtures()).filter(g => G.gwStatus(fixtures(), g, now) === 'open');
}

function setup() {
  const join = params.get('join') || '';
  const gws = upcomingGws();
  const yours = S.leagues.length ? `<section class="panel" style="margin-top:24px">
      <h3>Your leagues</h3>
      ${S.leagues.map(l => `<button class="btn ghost" style="text-align:left" data-act="open" data-id="${esc(l.id)}">${esc(l.name)} <span class="muted small">· ${l.members.length} player${l.members.length === 1 ? '' : 's'}${l.owner === me() ? ' · yours' : ''}</span></button>`).join('')}
    </section>` : '';
  const pending = S.pending.length ? `<section class="panel" style="margin-top:24px">
      <h3>Waiting to join</h3>
      ${S.pending.map(p => `<p style="margin:0">${esc(p.name)} <span class="muted small">(${esc(p.id)})</span> · ${p.waiting ? 'waiting for the creator to accept you' : 'your request was declined'}
        ${p.waiting ? `<button class="linkish" data-act="cancel-request" data-id="${esc(p.id)}">Cancel</button>` : ''}</p>`).join('')}
    </section>` : '';
  return band(`${S.league ? '<button class="chip" data-act="back">Back to league</button>' : ''}<button class="chip" data-act="signout">Sign out</button>`) + `
  <div class="wrap">
    ${S.error ? `<p class="note">${esc(S.error)}</p>` : ''}
    ${yours}${pending}
    <div class="setup">
      <form class="panel" data-form="create">
        <h3>Start a league</h3>
        <p class="muted small">You run it: you get a code to share, and you choose who gets in.</p>
        <label for="c-name">League name</label>
        <input type="text" id="c-name" maxlength="40" required placeholder="e.g. Five-a-side lot">
        <label for="c-me">Your name</label>
        <input type="text" id="c-me" maxlength="30" required value="${esc(S.user.name)}">
        <label for="c-gw">First gameweek</label>
        <select id="c-gw">${gws.map(g => `<option value="${g}">Gameweek ${g} · locks ${esc(fmtWhen(G.gwTimes(fixtures(), g).deadline))}</option>`).join('') || '<option value="">No fixtures loaded yet</option>'}</select>
        <button class="btn" ${gws.length ? '' : 'disabled'}>Create league</button>
      </form>
      <form class="panel" data-form="join">
        <h3>Join a league</h3>
        <p class="muted small">Enter the code you were sent. The league's creator then lets you in.</p>
        <label for="j-code">League code</label>
        <input type="text" id="j-code" maxlength="6" required value="${esc(join)}" autocapitalize="characters" style="text-transform:uppercase;letter-spacing:.2em;font-weight:700">
        <label for="j-me">Your name</label>
        <input type="text" id="j-me" maxlength="30" required value="${esc(S.user.name)}">
        <button class="btn">Ask to join</button>
      </form>
    </div>
  </div>`;
}

function main() {
  const v = view();
  const reqs = isOwner() ? Object.keys(S.league.requests || {}).length : 0;
  const tabs = `<nav class="wrap tabs" aria-label="Sections">${[['picks', 'Picks'], ['standings', 'Standings'], ['tables', 'Tables'], ['league', reqs ? `League (${reqs})` : 'League']]
    .map(([id, label]) => `<a href="#${id}" ${v === id ? 'aria-current="page"' : ''}>${label}</a>`).join('')}</nav>`;
  const head = `<h1>${esc(S.league.name)}<small>${BRAND} · code ${esc(S.league.id)}</small></h1>
    <button class="chip" data-act="leagues">My leagues</button>
    <button class="chip" data-act="share">Invite</button>
    <button class="chip" data-act="rename" title="Change your name">${esc(name(me()))}</button>
    <button class="chip" data-act="signout">Sign out</button>`;
  let body;
  if (!S.season?.fixtures.length) body = `<p class="note">Waiting for this season's fixtures. They arrive with the first sync.</p>`;
  else body = v === 'league' ? leagueView() : v === 'standings' ? standings() : v === 'tables' ? tables() : picks();
  return `${demoBar()}<header class="band"><div class="wrap top">${head}</div>${tabs}</header><main class="wrap">${S.error ? `<p class="note">${esc(S.error)}</p>` : ''}${body}</main>`;
}

// ---------- Picks ----------
function picks() {
  const now = backend.now();
  const fx = fixtures();
  const gws = G.allGws(fx);
  const gw = S.gw;
  const list = G.gwFixtures(fx, gw);
  const status = G.gwStatus(fx, gw, now);
  const t = G.gwTimes(fx, gw);
  const open = status === 'open';
  const counts = gw >= firstGw(me());
  const mine = S.preds[gw]?.[me()];
  const d = open && counts ? draft(gw) : null;
  const statusLabel = { open: 'Open', locked: 'Locked', live: 'Live', finished: 'Full time', upcoming: 'Not scheduled' }[status];
  const sub = !t ? 'No fixtures scheduled'
    : open ? `Picks lock ${fmtWhen(t.deadline)} · ${countdown(t.deadline, now)} left`
    : status === 'locked' ? `Picks locked · first kick-off ${fmtWhen(t.firstKickoff)}`
    : status === 'live' ? 'Matches in play. Scores update every 15 minutes.'
    : 'All matches finished';

  let out = `<div class="gwbar">
    <button class="icon" data-act="gw" data-d="-1" aria-label="Previous gameweek" ${gw <= gws[0] ? 'disabled' : ''}>‹</button>
    <h2>Gameweek ${gw} <span class="status ${status}">${statusLabel}</span><small>${esc(sub)}</small></h2>
    <button class="icon" data-act="gw" data-d="1" aria-label="Next gameweek" ${gw >= gws[gws.length - 1] ? 'disabled' : ''}>›</button>
  </div>`;

  if (!counts) out += `<p class="note">${firstGw(me()) > S.league.startGw ? `You play from Gameweek ${firstGw(me())}` : `Your league starts in Gameweek ${S.league.startGw}`}, so this week doesn't count for you.</p>`;

  const others = playersIn(gw).filter(u => u !== me());
  if (counts && !open) {
    const sc = playersIn(gw).map(u => [u, G.gwScore(S.preds[gw]?.[u]?.hidden ? undefined : S.preds[gw]?.[u], fx, gw, now)]);
    const top = Math.max(...sc.map(([, s]) => s.pts));
    const leaders = sc.filter(([, s]) => s.pts === top).length;
    out += `<div class="scores">${sc.map(([u, s]) => `<div class="${s.pts === top && leaders === 1 && status !== 'locked' ? 'lead' : ''}">
      <span class="muted small">${esc(name(u))}${status === 'finished' && s.pts === top ? (leaders === 1 ? ' · won the week' : ' · drew the week') : ''}</span>
      <div class="num">${s.pts}</div>
      <span class="muted small">${s.exact} exact · ${s.results} results${s.missing ? ' · no picks, all 0-0' : ''}</span></div>`).join('')}</div>`;
  }
  if (counts && open && others.length) {
    out += `<p class="muted small">${others.length > 3 ? `Everyone else's` : others.map(u => esc(name(u))).join(', ') + "'s"} picks stay hidden until the first match kicks off.</p>`;
  }

  let day = '';
  for (const f of list) {
    const k = new Date(f.kickoff);
    const dk = fmtDay(k);
    if (dk !== day) { out += `<div class="day">${esc(dk)}</div>`; day = dk; }
    const h = team(f.home), a = team(f.away);
    if (d) {
      const p = d.picks[f.id] || [];
      const gold = d.golden === f.id;
      out += `<div class="fx ${gold ? 'isgold' : ''}"><div class="line">
        <span class="team h">${esc(h.name)}</span>
        <span class="mid">
          <input id="p-${f.id}-0" inputmode="numeric" pattern="[0-9]*" maxlength="2" aria-label="${esc(h.name)} goals" value="${p[0] ?? ''}" data-f="${f.id}" data-s="0">
          <span class="muted">${esc(fmtTime(k))}</span>
          <input id="p-${f.id}-1" inputmode="numeric" pattern="[0-9]*" maxlength="2" aria-label="${esc(a.name)} goals" value="${p[1] ?? ''}" data-f="${f.id}" data-s="1">
        </span>
        <span class="team">${esc(a.name)}</span>
        <button class="star" data-act="gold" data-f="${f.id}" aria-pressed="${gold}" aria-label="Make ${esc(h.name)} v ${esc(a.name)} your golden fixture" title="Golden fixture: double points">★</button>
      </div></div>`;
    } else {
      const myGold = mine && !mine.hidden && mine.golden === f.id;
      const scoreBox = f.started && G.hasScore(f)
        ? `<span class="score ${f.finished ? '' : 'on'}">${f.hs}–${f.as}</span>`
        : `<span class="score ko">${esc(fmtTime(k))}</span>`;
      const row = playersIn(gw).length ? playersIn(gw).map(u => {
        const pr = S.preds[gw]?.[u];
        if (pr?.hidden) return `<span class="pick">${esc(name(u))} <b>?</b><span class="pts">–</span></span>`;
        const e = G.gwScore(pr, fx, gw, now);
        const pk = e.picks[f.id];
        if (!pk) return `<span class="pick">${esc(name(u))} <b>–</b></span>`;
        const m = e.rows[f.id];
        const g = e.golden === f.id;
        const base = m.exact ? 3 : m.result ? 1 : 0;
        return `<span class="pick">${esc(name(u))} <b>${pk[0]}–${pk[1]}</b>${g ? ' ★' : ''}<span class="pts p${f.started ? base : 0} ${g ? 'g' : ''}">${f.started ? m.pts : '·'}</span></span>`;
      }).join('') : '';
      out += `<div class="fx ${myGold ? 'isgold' : ''}"><div class="line">
        <span class="team h">${esc(h.name)}</span>${scoreBox}<span class="team">${esc(a.name)}</span>
        <span>${myGold ? '<span class="star" aria-label="Your golden fixture" style="display:grid;place-items:center;background:var(--gold);border-color:var(--gold);color:var(--gold-ink)">★</span>' : ''}</span>
      </div>${row ? `<div class="picks">${row}</div>` : ''}</div>`;
    }
  }

  const postponed = fx.filter(f => f.gw == null);
  if (postponed.length && gw === G.currentGw(fx, now)) {
    out += `<p class="muted small" style="margin-top:16px">Postponed, no points until rearranged: ${postponed.map(f => esc(`${team(f.home).short} v ${team(f.away).short}`)).join(', ')}.</p>`;
  }

  if (d) out += savebar(gw);
  return out;
}

function savebar(gw) {
  const d = draft(gw);
  const list = G.gwFixtures(fixtures(), gw);
  const mine = S.preds[gw]?.[me()];
  const filled = list.filter(f => (d.picks[f.id] || []).length === 2 && d.picks[f.id].every(Number.isInteger)).length;
  const g = list.find(f => f.id === d.golden);
  const dirty = isDirty(gw);
  return `<div class="savebar"><div class="wrap">
    <p><b>${filled} of ${list.length}</b> picked · ${g ? `golden: ${esc(team(g.home).short)} v ${esc(team(g.away).short)}` : '<span style="color:var(--red)">no golden fixture yet</span>'}
    <br><span class="muted small">${dirty ? 'Unsaved changes' : mine ? 'Saved. You can change picks until the deadline.' : 'Not saved yet. Blanks count as 0-0 at the deadline.'}</span></p>
    <button class="btn" data-act="save" ${S.saving || (!dirty && mine) ? 'disabled' : ''}>${S.saving ? 'Saving…' : 'Save picks'}</button>
  </div></div>`;
}

// ---------- Standings ----------
function standings() {
  const now = backend.now();
  const fx = fixtures();
  const ms = members();
  const { per, weeks } = G.seasonSummary(ms, fx, cleanPreds(), S.league.startGw, now, S.league.joined || {});
  const order = [...ms].sort((a, b) => per[b].wins - per[a].wins || per[b].pts - per[a].pts);
  const cell = (w, u) => w.scores[u]
    ? `<td class="n"><b>${w.scores[u].pts}</b><span class="bar" style="width:${(w.scores[u].pts / maxPts) * 100}%;margin-left:auto;${w.winner === u ? '' : 'opacity:.35'}"></span></td>`
    : '<td class="n muted" title="Not in the league yet">–</td>';
  const done = weeks.filter(w => w.status === 'finished').length;
  const [a, b] = order;
  let title = 'No gameweeks played yet';
  if (done && !per[a].wins) title = 'No weeks won yet';
  else if (done) {
    title = b && per[a].wins === per[b].wins
      ? `Level on ${per[a].wins} week${per[a].wins === 1 ? '' : 's'} won`
      : `${name(a)} lead${a === me() ? '' : 's'} ${per[a].wins}–${b ? per[b].wins : 0} on weeks won`;
  }
  const maxPts = Math.max(1, ...weeks.flatMap(w => w.players.map(u => w.scores[u].pts)));
  return `<div class="gwbar"><h2>${esc(title)}<small>${done} gameweek${done === 1 ? '' : 's'} finished since Gameweek ${S.league.startGw}. Level on points means a drawn week.</small></h2></div>
  <div class="board">${order.map((u, i) => `<div class="${i === 0 && done && (!b || per[a].wins > per[b].wins) ? 'lead' : ''}">
    <span class="muted">${esc(name(u))}</span>
    <div class="num big">${per[u].wins}</div>
    <span class="muted small">weeks won</span>
    <dl><div><dt>Drawn</dt><dd>${per[u].draws}</dd></div><div><dt>Points</dt><dd>${per[u].pts}</dd></div><div><dt>Exact scores</dt><dd>${per[u].exact}</dd></div></dl>
    ${firstGw(u) > S.league.startGw ? `<p class="muted small" style="margin:8px 0 0">Joined in Gameweek ${firstGw(u)}</p>` : ''}
  </div>`).join('')}</div>
  <h3 style="font-size:26px;margin:8px 0">Week by week</h3>
  <div class="scroll"><table>
    <thead><tr><th>Gameweek</th>${ms.map(u => `<th class="n">${esc(name(u))}</th>`).join('')}<th>Result</th></tr></thead>
    <tbody>${weeks.slice().reverse().map(w => `<tr class="${w.winner === me() ? 'won' : ''}">
      <td><a href="#picks" data-act="goto" data-gw="${w.gw}">GW ${w.gw}</a></td>
      ${ms.map(u => cell(w, u)).join('')}
      <td>${w.status !== 'finished' ? '<span class="status live">Live</span>' : w.draw ? 'Draw' : w.winner ? `${esc(name(w.winner))} won` : '–'}</td>
    </tr>`).join('') || `<tr><td colspan="${ms.length + 2}" class="muted">Your first gameweek's results appear here once it locks.</td></tr>`}</tbody>
  </table></div>`;
}

// Picks the rules still hide count as not visible.
function cleanPreds() {
  const out = {};
  for (const [gw, byU] of Object.entries(S.preds)) {
    out[gw] = {};
    for (const [u, p] of Object.entries(byU)) if (!p.hidden) out[gw][u] = p;
  }
  return out;
}

// ---------- Tables ----------
function tables() {
  const now = backend.now();
  const fx = fixtures();
  const teams = S.season.teams;
  const real = G.realTable(teams, fx);
  const realPos = new Map(real.map(r => [r.id, r.pos]));
  const cols = [{ title: 'Real table', rows: real, sub: 'Actual results so far' }];
  for (const u of members()) {
    const rows = G.predictedTable(teams, fx, cleanPreds(), u, firstGw(u), now);
    const off = G.tableDistance(real, rows);
    const who = u === me() ? 'Your' : `${name(u)}'s`;
    cols.push({ title: `${who} table`, who, rows, sub: `${off} place${off === 1 ? '' : 's'} off in total`, guess: true, off });
  }
  const best = cols.filter(c => c.guess).sort((x, y) => x.off - y.off);
  const title = best.length > 1 && best[0].off !== best[1].off ? `${best[0].who} table is closest to the real one` : 'The real table against yours';
  return `<div class="gwbar"><h2>${esc(title)}<small>Each player's table uses the real results from before they started playing, then their own predicted score for every match played since. ▲▼ shows how many places a team is from its real position.</small></h2></div>
  <div class="tables">${cols.map(c => `<section>
    <h3>${esc(c.title)}</h3><p class="muted small" style="margin:2px 0 8px">${esc(c.sub)}</p>
    <table><thead><tr><th class="n">#</th><th>Team</th><th class="n">P</th><th class="n">GD</th><th class="n">Pts</th>${c.guess ? '<th class="n">±</th>' : ''}</tr></thead>
    <tbody>${c.rows.map(r => {
      const diff = c.guess ? realPos.get(r.id) - r.pos : 0;
      return `<tr><td class="n">${r.pos}</td><td>${esc(r.name)}</td><td class="n">${r.p}</td><td class="n">${r.gd > 0 ? '+' : ''}${r.gd}</td><td class="n"><b>${r.pts}</b></td>${c.guess ? `<td class="n"><span class="diff ${diff > 0 ? 'up' : diff < 0 ? 'down' : ''}">${diff > 0 ? '▲' + diff : diff < 0 ? '▼' + -diff : '–'}</span></td>` : ''}</tr>`;
    }).join('')}</tbody></table>
  </section>`).join('')}</div>`;
}

// ---------- League (members, requests, settings) ----------
function leagueView() {
  const l = S.league;
  const owner = isOwner();
  const reqs = Object.entries(l.requests || {}).sort((a, b) => (a[1].at || 0) - (b[1].at || 0));
  const url = `${location.origin}${location.pathname}?join=${l.id}`;
  return `<div class="gwbar"><h2>${esc(l.name)}<small>${l.members.length} player${l.members.length === 1 ? '' : 's'} · started Gameweek ${l.startGw} · ${owner ? 'you run this league' : `run by ${esc(name(l.owner))}`}</small></h2></div>
  <section class="panel">
    <h3>Invite people</h3>
    <p class="muted small" style="margin:0">Send this link or the code <b>${esc(l.id)}</b>. ${owner ? 'You' : esc(name(l.owner))} then accept${owner ? '' : 's'} each request.</p>
    <div style="display:flex;gap:8px;flex-wrap:wrap"><input type="text" id="inv-url" readonly value="${esc(url)}" style="flex:1 1 240px"><button class="btn" data-act="share">Copy invite</button></div>
  </section>
  ${owner ? `<h3 style="font-size:26px;margin:24px 0 8px">Waiting to join${reqs.length ? ` (${reqs.length})` : ''}</h3>
  ${reqs.length ? `<table><tbody>${reqs.map(([u, r]) => `<tr><td><b>${esc(r.name)}</b><br><span class="muted small">asked ${esc(fmtWhen(new Date(r.at || Date.now())))}</span></td>
    <td class="n"><button class="btn" data-act="approve" data-u="${esc(u)}">Let in</button> <button class="btn ghost" data-act="decline" data-u="${esc(u)}">Decline</button></td></tr>`).join('')}</tbody></table>
    <p class="muted small">People you let in now play from Gameweek ${nextOpenGw()}.</p>` : '<p class="muted">No requests right now.</p>'}` : ''}
  <h3 style="font-size:26px;margin:24px 0 8px">Players</h3>
  <table><tbody>${members().map(u => `<tr><td><b>${esc(name(u))}</b>${u === me() ? ' <span class="muted small">(you)</span>' : ''}${u === l.owner ? ' <span class="status">Creator</span>' : ''}
      <br><span class="muted small">plays from Gameweek ${firstGw(u)}</span></td>
    <td class="n">${owner && u !== me() ? `<button class="btn ghost" data-act="remove" data-u="${esc(u)}">Remove</button>` : ''}${u === me() ? '<button class="btn ghost" data-act="rename">Change my name</button>' : ''}</td></tr>`).join('')}</tbody></table>
  <h3 style="font-size:26px;margin:24px 0 8px">Settings</h3>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:32px">
    ${owner ? `<button class="btn ghost" data-act="rename-league">Rename league</button>
      <button class="btn ghost" style="color:var(--red)" data-act="delete-league">Delete league</button>`
      : `<button class="btn ghost" style="color:var(--red)" data-act="leave">Leave league</button>`}
  </div>`;
}

// A yes/no box built into the page (the browser's own confirm() is blocked in some frames).
function ask(title, text, yes, danger = true) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.style.cssText = 'border:0;border-radius:16px;padding:0;max-width:400px;width:90vw;background:var(--bg);color:var(--ink)';
    dlg.innerHTML = `<div class="panel" style="background:none"><h3>${esc(title)}</h3><p style="margin:0">${esc(text)}</p>
      <div style="display:flex;gap:8px"><button class="btn" data-yes ${danger ? 'style="background:var(--red)"' : ''}>${esc(yes)}</button><button class="btn ghost" data-no>Cancel</button></div></div>`;
    const done = v => { dlg.remove(); resolve(v); };
    dlg.querySelector('[data-yes]').onclick = () => done(true);
    dlg.querySelector('[data-no]').onclick = () => done(false);
    dlg.addEventListener('cancel', () => done(false));
    document.body.append(dlg);
    dlg.showModal();
  });
}

// ---------- events ----------
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  try {
    if (act === 'signin') await backend.signIn();
    if (act === 'signout') await backend.signOut();
    if (act === 'open') openLeague(el.dataset.id);
    if (act === 'gw') {
      const gws = G.allGws(fixtures());
      const i = gws.indexOf(S.gw) + Number(el.dataset.d);
      if (gws[i] != null) { S.gw = gws[i]; refreshPreds(); }
    }
    if (act === 'goto') { S.gw = Number(el.dataset.gw); refreshPreds(); }
    if (act === 'gold') {
      const d = draft(S.gw);
      const id = Number(el.dataset.f);
      d.golden = d.golden === id ? null : id;
      keepDraft(S.gw);
      render();
    }
    if (act === 'save') await save();
    if (act === 'share') {
      const url = `${location.origin}${location.pathname}?join=${S.league.id}`;
      const text = `Join my ${BRAND} league "${S.league.name}": ${url} (code ${S.league.id})`;
      try { await navigator.clipboard.writeText(text); toast('Invite link copied'); }
      catch { toast(`League code: ${S.league.id}`); }
    }
    if (act === 'rename') renameDialog();
    if (act === 'leagues') { S.picking = true; S.error = ''; await loadLeagues(); render(); }
    if (act === 'back') { S.picking = false; render(); }
    if (act === 'cancel-request') {
      await backend.cancelRequest(me(), el.dataset.id);
      await loadLeagues(); render();
    }
    if (act === 'approve') {
      const u = el.dataset.u;
      await backend.approve(S.league, u, nextOpenGw());
      toast(`${S.league.requests?.[u]?.name || 'They'} can now play`);
    }
    if (act === 'decline') await backend.decline(S.league, el.dataset.u);
    if (act === 'remove') {
      const u = el.dataset.u;
      const who = name(u);
      if (await ask(`Remove ${who}?`, `Their picks and results in this league are deleted, and past weeks are worked out again without them. This can't be undone.`, 'Remove')) {
        await backend.removeMember(S.league, u, seasonGws());
        S.preds = {}; refreshPreds();
        toast(`${who} removed`);
      }
    }
    if (act === 'leave') {
      if (await ask('Leave this league?', 'Your picks and results in it are deleted. To come back you would need to ask to join again.', 'Leave')) {
        await backend.leave(me(), S.league, seasonGws());
      }
    }
    if (act === 'delete-league') {
      if (await ask(`Delete ${S.league.name}?`, 'The league, everyone in it and all its results are gone for good.', 'Delete league')) {
        await backend.deleteLeague(S.league);
      }
    }
    if (act === 'rename-league') {
      const n = await textDialog('League name', 'Shown to everyone in the league', S.league.name, 40);
      if (n) await backend.renameLeague(S.league, n);
    }
    if (act === 'delete-account') {
      if (await ask('Delete your account?', `You leave every league, any league you created is deleted for everyone in it, and your picks are removed. This can't be undone.`, 'Delete my account')) {
        await backend.deleteAccount(me(), G.allGws(fixtures()));
        toast('Your account has been deleted');
      }
    }
  } catch (err) {
    S.error = err.message;
    render();
  }
});

document.addEventListener('input', e => {
  const el = e.target;
  if (!el.dataset.f || el.dataset.s == null) return;
  el.value = el.value.replace(/\D/g, '').slice(0, 2);
  const d = draft(S.gw);
  const id = Number(el.dataset.f);
  const cur = [...(d.picks[id] || [null, null])];
  cur[Number(el.dataset.s)] = el.value === '' ? null : Number(el.value);
  if (cur.every(v => v == null)) delete d.picks[id]; else d.picks[id] = cur;
  keepDraft(S.gw);
  // Jump to the next box once a goal count is typed.
  if (el.value.length >= 1) {
    const boxes = [...document.querySelectorAll('.mid input')];
    const next = boxes[boxes.indexOf(el) + 1];
    if (next && el.value.length === 1 && next.value === '') next.focus();
  }
  updateSavebar();
});

// Typing only redraws the save bar, so the boxes being typed in stay put.
function updateSavebar() {
  const bar = $('.savebar');
  if (bar) bar.outerHTML = savebar(S.gw);
}

async function save() {
  const gw = S.gw;
  const d = draft(gw);
  const list = G.gwFixtures(fixtures(), gw);
  const picks = {};
  for (const f of list) {
    const p = d.picks[f.id];
    if (p && p.every(Number.isInteger)) picks[f.id] = p;
  }
  if (G.isLocked(fixtures(), gw, backend.now())) { toast('Too late: picks are locked'); return render(); }
  S.saving = true; render();
  try {
    await backend.savePred(me(), S.league, gw, picks, d.golden ?? null);
    S.preds[gw] = { ...(S.preds[gw] || {}), [me()]: { uid: me(), gw, picks, golden: d.golden ?? null } };
    S.drafts[gw] = { picks: { ...picks }, golden: d.golden ?? null };
    dropDraft(gw);
    toast('Picks saved');
  } finally {
    S.saving = false;
    render();
  }
}

document.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target.dataset.form;
  try {
    if (f === 'create') {
      const id = await backend.createLeague(me(), { name: $('#c-name').value.trim(), startGw: Number($('#c-gw').value), displayName: $('#c-me').value.trim() });
      openLeague(id);
    }
    if (f === 'join') {
      const id = $('#j-code').value.trim().toUpperCase();
      const l = await backend.getLeague(id);
      if (!l) throw new Error('No league has that code. Check it and try again.');
      history.replaceState(null, '', location.pathname + (backend.demo ? '?demo' : ''));
      params.delete('join');
      if (l.members.includes(me())) return openLeague(id);
      await backend.requestJoin(me(), id, $('#j-me').value.trim());
      const pend = store.get(`gf.pending.${me()}`) || [];
      if (!pend.some(p => p.id === id)) store.set(`gf.pending.${me()}`, [...pend, { id }]);
      await loadLeagues();
      S.error = '';
      toast(`Request sent to ${l.name}`);
      render();
    }
    if (f === 'rename') {
      await backend.setName(me(), S.league, $('#r-name').value.trim());
      document.querySelector('dialog')?.remove();
    }
  } catch (err) {
    S.error = err.code === 'permission-denied' ? 'That didn’t work. Check the code and try again.' : err.message;
    render();
  }
});

function textDialog(title, label, value, max) {
  return new Promise(resolve => {
    const dlg = document.createElement('dialog');
    dlg.style.cssText = 'border:0;border-radius:16px;padding:0;max-width:360px;width:90vw;background:var(--bg);color:var(--ink)';
    dlg.innerHTML = `<form class="panel" style="background:none"><h3>${esc(title)}</h3><label for="t-val">${esc(label)}</label>
      <input type="text" id="t-val" maxlength="${max}" required value="${esc(value)}">
      <div style="display:flex;gap:8px"><button class="btn">Save</button><button type="button" class="btn ghost" data-no>Cancel</button></div></form>`;
    const done = v => { dlg.remove(); resolve(v); };
    dlg.querySelector('form').addEventListener('submit', e => { e.preventDefault(); e.stopPropagation(); done(dlg.querySelector('input').value.trim()); });
    dlg.querySelector('[data-no]').onclick = () => done(null);
    dlg.addEventListener('cancel', () => done(null));
    document.body.append(dlg);
    dlg.showModal();
  });
}

function renameDialog() {
  const dlg = document.createElement('dialog');
  dlg.style.cssText = 'border:0;border-radius:16px;padding:0;max-width:360px;width:90vw;background:var(--bg);color:var(--ink)';
  dlg.innerHTML = `<form class="panel" data-form="rename" style="background:none">
    <h3>Your name</h3><label for="r-name">Shown to everyone in the league</label>
    <input type="text" id="r-name" maxlength="30" required value="${esc(name(me()))}">
    <div style="display:flex;gap:8px"><button class="btn">Save</button><button type="button" class="btn ghost" onclick="this.closest('dialog').remove()">Cancel</button></div>
  </form>`;
  document.body.append(dlg);
  dlg.showModal();
}

render();
// Start listening last, once everything above is defined.
backend.onSeason(season => {
  S.season = season;
  if (S.gw == null && season.fixtures.length) S.gw = G.currentGw(season.fixtures, backend.now());
  refreshPreds();
});

backend.onUser(async user => {
  S.user = user;
  S.league = null;
  leagueUnsub?.();
  if (user) {
    try {
      await loadLeagues();
      const join = params.get('join');
      const saved = store.get('gf.league');
      const pick = S.leagues.find(l => l.id === saved) || S.leagues[0];
      if (join && S.leagues.some(l => l.id === join)) openLeague(join);
      else if (pick && !join) openLeague(pick.id);
    } catch (e) { S.error = e.message; }
  }
  render();
});
