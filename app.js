import { initializeApp } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js';
import { getAuth, GoogleAuthProvider, signInWithPopup, signInWithRedirect, getRedirectResult, onAuthStateChanged, signOut } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js';
import { getFirestore, doc, collection, query, where, getDoc, getDocs, setDoc, addDoc, updateDoc, deleteDoc, onSnapshot, runTransaction, writeBatch, arrayUnion } from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';
import { firebaseConfig } from './config.js';
import { PAST_ROUNDS } from './past-rounds.js';
import { whoAt, slotsFor, teamsFrom, tally, standings, keyOf, ord, freshTopic, parseRanking, rankingPrompt } from './logic.js';

/* ---------- setup ---------- */
const fb = initializeApp(firebaseConfig);
const auth = getAuth(fb);
const fs = getFirestore(fb);
const $ = id => document.getElementById(id);
const app = $('app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const slug = name => keyOf(name).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'x';
const fmtDate = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
const ACTIVE = ['lobby', 'drafting', 'voting'];

const S = {
  user: null, authReady: false, profile: null, users: [], adminUid: undefined,
  games: [], gamesReady: false, history: [], histReady: false,
  route: { view: 'home', id: '' }, watching: null, tvFollow: '', qr: null, qrLoading: '', game: null, gameReady: false, myVote: null, ballots: null,
  msg: '', err: false, busy: false, draftText: '', ranking: [], confirm: '', prevTurn: null,
  verdictText: '', claudeRank: null, claudeMissing: []
};
let unsubGame = null, unsubProfile = null, confirmTimer = null;

const isAdmin = () => !!S.user && S.adminUid === S.user.uid;
const isHost = g => !!S.user && !!g && (g.host === S.user.uid || isAdmin());
const pName = (g, uid) => (g.players || []).find(p => p.uid === uid)?.name || 'Someone';
const say = (t, err) => { S.msg = t; S.err = !!err; };
const msgLine = () => `<p class="msg ${S.err ? 'err' : ''}" role="status">${esc(S.msg)}</p>`;
const avatar = (p, cls = '') => p && p.photo && /^https:\/\//.test(p.photo)
  ? `<img class="av ${cls}" src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">`
  : `<span class="av ${cls}">${esc((p?.name || '?').trim().charAt(0).toUpperCase() || '?')}</span>`;
const userByName = name => S.users.find(u => keyOf(u.name) === keyOf(name));

function toast(text) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = text;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function armConfirm(key) {
  if (S.confirm === key) return true;
  S.confirm = key; render();
  clearTimeout(confirmTimer);
  confirmTimer = setTimeout(() => { S.confirm = ''; render(); }, 4000);
  return false;
}

async function act(fn, okMsg) {
  if (S.busy) return;
  S.busy = true; say(''); render();
  try { await fn(); if (okMsg) say(okMsg); }
  catch (e) {
    console.error(e);
    say(e && e.userMsg ? e.userMsg : e && e.code === 'permission-denied' ? 'The database said no. You might not have permission for that.' : 'That didn\'t save. Check your connection and try again.', true);
  }
  S.busy = false; S.confirm = ''; render();
}
const fail = m => { const e = new Error(m); e.userMsg = m; throw e; };

/* ---------- routing ---------- */
function parseRoute() {
  const h = decodeURIComponent(location.hash.replace(/^#/, ''));
  const m = h.match(/^(game|past|player|tv)-(.+)$/);
  if (m) return { view: m[1], id: m[2] };
  if (h === 'tv') return { view: 'tv', id: '' };
  if (['leaders', 'past', 'new', 'profile'].includes(h)) return { view: h, id: '' };
  return { view: 'home', id: '' };
}
function onRoute() {
  const r = parseRoute();
  const changed = r.view !== S.route.view || r.id !== S.route.id;
  S.route = r;
  if (changed) { say(''); S.confirm = ''; S.ranking = []; S.draftText = ''; S.verdictText = ''; S.claudeRank = null; S.claudeMissing = []; }
  if (r.view === 'tv' && !r.id) syncTv(); else watchGame(r.view === 'game' || r.view === 'tv' ? r.id : '');
  setWake(r.view === 'tv');
  if (changed) app.innerHTML = '';
  render();
  if (changed) window.scrollTo(0, 0);
}
window.addEventListener('hashchange', onRoute);
const go = h => { if (location.hash === '#' + h) onRoute(); else location.hash = h; };

/* ---------- data subscriptions ---------- */
onSnapshot(doc(fs, 'meta', 'admin'), s => { S.adminUid = s.exists() ? s.data().uid : null; render(); }, () => { S.adminUid = null; });
onSnapshot(collection(fs, 'users'), s => { S.users = s.docs.map(d => ({ uid: d.id, ...d.data() })); render(); }, () => {});
onSnapshot(query(collection(fs, 'games'), where('status', 'in', ACTIVE)), s => {
  S.games = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (b.created || 0) - (a.created || 0));
  S.gamesReady = true; syncTv(); render();
}, e => { console.error(e); S.gamesReady = true; say('Can\'t reach the games. Check the Firestore rules.', true); render(); });
onSnapshot(collection(fs, 'history'), s => {
  S.history = s.docs.map(d => ({ id: d.id, ...d.data() })).sort((a, b) => (Number(b.createdAt) || 0) - (Number(a.createdAt) || 0));
  S.histReady = true; syncTv(); render();
}, e => { console.error(e); S.histReady = true; render(); });

function watchGame(id) {
  if (S.watching === id) return;
  S.watching = id;
  if (unsubGame) { unsubGame(); unsubGame = null; }
  S.game = null; S.gameReady = false; S.myVote = null; S.ballots = null; S.prevTurn = null;
  if (!id) return;
  unsubGame = onSnapshot(doc(fs, 'games', id), async s => {
    const prevStatus = S.game?.status;
    S.game = s.exists() ? { id: s.id, ...s.data() } : null;
    S.gameReady = true;
    const g = S.game;
    if (g && S.user) {
      if (g.status === 'drafting' && g.turnUid === S.user.uid && S.prevTurn !== S.user.uid) {
        if (S.prevTurn !== null) { toast('You\'re on the clock!'); try { navigator.vibrate && navigator.vibrate([120, 60, 120]); } catch (e) {} }
      }
      S.prevTurn = g.turnUid || '';
      if (g.status === 'voting' && S.myVote === null) loadMyVote(g.id);
    }
    if (g && g.status === 'results' && (!S.ballots || prevStatus !== 'results')) loadBallots(g.id);
    document.title = g && g.status === 'drafting' && S.user && g.turnUid === S.user.uid ? 'Your pick! · Rushmore Games' : 'Mount Rushmore Games';
    render();
  }, e => { console.error(e); S.gameReady = true; render(); });
}
async function loadMyVote(id) {
  S.myVote = false;
  try { const s = await getDoc(doc(fs, 'games', id, 'votes', S.user.uid)); S.myVote = s.exists() ? s.data() : false; }
  catch (e) { S.myVote = false; }
  render();
}
async function loadBallots(id) {
  try { const s = await getDocs(collection(fs, 'games', id, 'votes')); S.ballots = s.docs.map(d => ({ uid: d.id, ...d.data() })); }
  catch (e) { S.ballots = []; }
  render();
}

/* ---------- TV screen helpers ---------- */
function liveFirst(games) {
  const rank = { drafting: 0, voting: 1, lobby: 2 };
  return [...games].sort((a, b) => (rank[a.status] - rank[b.status]) || (b.created || 0) - (a.created || 0))[0];
}
// On #tv with no game id, show the most active live game and stay on it after results.
function syncTv() {
  if (S.route.view !== 'tv' || S.route.id) return;
  const live = liveFirst(S.games);
  // No live game: keep the last one shown, or the most recent result from the last 12 hours.
  const recent = S.history.find(h => h.gameId && Date.now() - (Number(h.createdAt) || 0) < 12 * 3600e3);
  const target = live ? live.id : S.tvFollow || (recent ? recent.gameId : '');
  if (target) S.tvFollow = target;
  watchGame(target || '');
}
let wake = null;
async function setWake(on) {
  try {
    if (on && !wake && navigator.wakeLock) { wake = await navigator.wakeLock.request('screen'); wake.addEventListener('release', () => { wake = null; }); }
    if (!on && wake) { const w = wake; wake = null; await w.release(); }
  } catch (e) { wake = null; }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && S.route.view === 'tv') setWake(true); });
let qrLib = null;
function loadQrLib() {
  if (!qrLib) qrLib = new Promise((res, rej) => {
    const sc = document.createElement('script');
    sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/qrcode-generator/1.4.4/qrcode.min.js';
    sc.onload = () => window.qrcode ? res(window.qrcode) : rej(new Error('no qrcode'));
    sc.onerror = rej;
    document.head.appendChild(sc);
  });
  return qrLib;
}
async function ensureQr(url) {
  if ((S.qr && S.qr.url === url) || S.qrLoading === url) return;
  S.qrLoading = url;
  try {
    const q = (await loadQrLib())(0, 'M');
    q.addData(url); q.make();
    S.qr = { url, svg: q.createSvgTag({ cellSize: 4, margin: 2, scalable: true }) };
    render();
  } catch (e) { console.warn('QR code unavailable', e); }
}

/* ---------- auth ---------- */
const provider = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });
async function signIn() {
  try { await signInWithPopup(auth, provider); }
  catch (e) {
    if (['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/cancelled-popup-request'].includes(e.code)) return signInWithRedirect(auth, provider);
    if (e.code === 'auth/unauthorized-domain') { say('This web address isn\'t on Firebase\'s approved list yet. See the README.', true); render(); return; }
    if (e.code !== 'auth/popup-closed-by-user') { console.error(e); say('Sign-in didn\'t work. Try again.', true); render(); }
  }
}
getRedirectResult(auth).catch(e => console.error(e));
onAuthStateChanged(auth, u => {
  S.user = u; S.authReady = true; say(''); S.ranking = []; S.myVote = null;
  if (unsubProfile) { unsubProfile(); unsubProfile = null; }
  S.profile = null;
  if (u) {
    unsubProfile = onSnapshot(doc(fs, 'users', u.uid), s => {
      S.profile = s.exists() ? s.data() : { name: '', photo: u.photoURL || '' };
      if (!s.exists() && S.route.view !== 'profile') { S.returnTo = location.hash.replace(/^#/, ''); go('profile'); }
      render();
    }, () => { S.profile = { name: '', photo: u.photoURL || '' }; render(); });
  }
  if (S.route.view === 'game' && S.game) { S.myVote = null; S.prevTurn = null; if (S.game.status === 'voting' && u) loadMyVote(S.game.id); }
  render();
});
const me = () => S.user ? { uid: S.user.uid, name: S.profile?.name || S.user.displayName?.split(' ')[0] || 'Player', photo: S.profile?.photo || S.user.photoURL || '' } : null;
const needName = () => { if (!S.user) { signIn(); return true; } if (!S.profile?.name) { say('Pick your name first.', true); go('profile'); return true; } return false; };

/* ---------- shared pieces ---------- */
function teamCards(g, opts = {}) {
  const n = (g.picks || []).length, total = g.order.length * g.rounds;
  const done = n >= total;
  const placeOf = uid => (g.results || []).find(r => r.uid === uid);
  let ids = g.order.slice();
  if (opts.byPlace && g.results) ids = g.results.map(r => r.uid);
  return `<div class="board">${ids.map(uid => {
    const seed = g.order.indexOf(uid) + 1;
    const res = placeOf(uid);
    const lis = slotsFor(g.order, uid, g.rounds).map(i => {
      const pk = g.picks[i];
      return `<li class="${pk ? '' : 'empty'} ${i === n && !done ? 'cur' : ''} ${pk && i === n - 1 && !done ? 'new' : ''}"><span class="pk">Pick ${i + 1}</span><span class="t">${pk ? esc(pk.t) : (i === n ? 'On the clock' : 'Uncarved')}</span></li>`;
    }).join('');
    const cls = res && res.place === 1 ? 'gold' : (!done && uid === g.turnUid ? 'on' : '');
    return `<article class="mon ${cls}"><header><span class="seed">${seed}</span><b>${esc(pName(g, uid))}</b>${res ? `<span class="place">${ord(res.place)}</span>` : ''}</header><ol>${lis}</ol>
      ${res && res.points != null ? `<div class="foot"><span>${res.points} pts</span><span>${res.firsts} first-place vote${res.firsts === 1 ? '' : 's'}</span></div>` : ''}</article>`;
  }).join('')}</div>`;
}

function podium(rows, animate) {
  // rows: [{ name, sub, photo }] best first
  const top = rows.slice(0, 3);
  if (!top.length) return '';
  const order = [top[1], top[0], top[2]];
  const cls = ['p2', 'p1', 'p3'];
  return `<div class="podium ${animate ? 'rise' : ''}">${order.map((r, i) => r ? `<div class="step ${cls[i]}">
      ${avatar(r, 'lg')}<div class="who">${esc(r.name)}</div><div class="sub">${esc(r.sub || '')}</div>
      <div class="block">${cls[i].slice(1)}</div></div>` : '<div></div>').join('')}</div>`;
}

function statusBadge(g) {
  if (g.status === 'lobby') return '<span class="badge lobby">Lobby</span>';
  if (g.status === 'drafting') return S.user && g.turnUid === S.user.uid ? '<span class="badge live">Your pick</span>' : '<span class="badge live">Drafting</span>';
  if (g.status === 'voting') return '<span class="badge vote">Ranking</span>';
  return '<span class="badge">Final</span>';
}
const avs = players => `<span class="avs">${(players || []).slice(0, 6).map(p => avatar(p)).join('')}</span>`;

/* ---------- Claude's verdict ---------- */
// Escaped first, then a little formatting: paragraphs, line breaks, **bold**, # headings.
function fmtVerdict(text) {
  return esc(text).split(/\n{2,}/).map(par => '<p>' + par
    .replace(/^#{1,6}\s*(.+)$/gm, '<b>$1</b>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/\n/g, '<br>') + '</p>').join('');
}
const verdictCard = (text, open) => text ? `<details class="card verdict" ${open ? 'open' : ''}><summary><h3 class="bungee">Claude's verdict</h3></summary><div class="vtext">${fmtVerdict(text)}</div></details>` : '';

// The game or past game the Claude panel is working on.
function claudeCtx() {
  if (S.route.view === 'game' && S.game) {
    const g = S.game;
    return { kind: 'game', topic: g.topic, teams: teamsFrom(g.order, g.picks, g.rounds).map(t => ({ id: t.id, name: pName(g, t.id), picks: t.picks })) };
  }
  const h = S.route.view === 'past' && S.history.find(x => x.id === S.route.id);
  if (h) return { kind: 'past', id: h.id, topic: h.topic, teams: (h.teams || []).map(t => ({ id: keyOf(t.name), name: t.name, picks: t.picks || [] })) };
  return null;
}

function claudePanel(title, intro) {
  const ctx = claudeCtx();
  if (!ctx) return '';
  const nameOf = id => ctx.teams.find(t => t.id === id)?.name || id;
  const prompt = rankingPrompt(ctx.topic, ctx.teams);
  const order = S.claudeRank;
  return `<section class="card stack" id="claudeCard">
      <h3 class="bungee" style="font-size:22px">${esc(title)}</h3>
      <p class="hint">${esc(intro)}</p>
      <div class="row"><button type="button" class="ghost" data-act="copyprompt">1. Copy the drafts for Claude</button></div>
      <details><summary class="hint" style="cursor:pointer;min-height:36px;display:flex;align-items:center">Show the text instead</summary><textarea readonly rows="6" style="margin-top:6px">${esc(prompt)}</textarea></details>
      <label class="f">2. Paste Claude's answer<textarea id="verdict" rows="8" maxlength="20000" placeholder="Paste Claude's full ranking and write-up here">${esc(S.verdictText)}</textarea></label>
      <div class="row"><button type="button" data-act="parse">3. Read the ranking</button></div>
      ${order ? `<div class="stack" style="gap:8px">
        <p style="margin:0"><b>Check the order.</b> Use the arrows to fix anything before you make it final.</p>
        ${S.claudeMissing.length ? `<p class="msg err" style="margin:0">Couldn't find ${esc(S.claudeMissing.map(nameOf).join(', '))} in the answer, so they're at the bottom.</p>` : ''}
        <ol class="order">${order.map((id, i) => `<li><span class="num">${i + 1}</span><b>${esc(nameOf(id))}</b>
          <button type="button" class="ghost sm" data-act="mv" data-i="${i}" data-d="-1" ${i ? '' : 'disabled'} aria-label="Move ${esc(nameOf(id))} up">Up</button>
          <button type="button" class="ghost sm" data-act="mv" data-i="${i}" data-d="1" ${i < order.length - 1 ? '' : 'disabled'} aria-label="Move ${esc(nameOf(id))} down">Down</button></li>`).join('')}</ol>
        <button type="button" class="sun big" data-act="finalize" ${S.busy ? 'disabled' : ''}>${S.confirm === 'finalize' ? 'Tap again to lock it in' : '4. Make this the final ranking'}</button></div>` : ''}
      ${msgLine()}
    </section>`;
}

/* ---------- views ---------- */
function homeView() {
  const live = S.games;
  const st = standings(S.history);
  const signin = !S.user ? `<div class="card stack center">
      <h2 class="bungee" style="font-size:28px">Grab a chisel</h2>
      <p style="margin:0">Sign in with Google to join games, draft your picks and rank everyone else's mountain.</p>
      <button class="sun big" data-act="signin">Sign in with Google</button>${msgLine()}</div>` : '';
  const liveList = !S.gamesReady ? '<p class="msg">Checking for live games…</p>'
    : live.length ? `<div class="list">${live.map(g => `<a class="item" href="#game-${esc(g.id)}">
        <span class="txt"><b>${esc(g.topic)}</b><span class="s">${esc((g.players || []).map(p => p.name).join(', ') || 'No one yet')}</span></span>
        ${avs(g.players)}${statusBadge(g)}</a>`).join('')}</div>`
    : '<div class="card"><p style="margin:0">No games running right now. Start one and send the link to the group.</p></div>';
  const recent = S.history.slice(0, 4);
  return `${signin}
    <div class="grid2" style="margin-top:${S.user ? 0 : 24}px">
      <section class="stack">
        <div class="row between"><h2 class="sec" style="margin:0">Live now</h2>${S.user ? '<a class="btn sun" href="#new">Host a game</a>' : ''}</div>
        ${liveList}
        ${live.length ? `<p class="hint">Showing this on a TV? Open <a href="#tv"><b>${esc(location.host)}/#tv</b></a> on the TV's device. It follows the live game, no sign-in needed.</p>` : ''}
        ${S.user ? msgLine() : ''}
        <h2 class="sec" style="margin-bottom:0">Latest results</h2>
        ${recent.length ? `<div class="list">${recent.map(pastItem).join('')}</div>` : '<p class="hint">No finished games yet.</p>'}
        <a class="btn ghost" href="#past">All ${S.history.length} past games</a>
      </section>
      <section class="card stack">
        <h2 class="bungee" style="font-size:24px">The all-time mountain</h2>
        ${st.length ? podium(st.map(r => ({ name: r.name, photo: userByName(r.name)?.photo, sub: `${r.wins} win${r.wins === 1 ? '' : 's'}` })), false) : '<p class="hint">Rankings show up after the first game.</p>'}
        <a class="btn ghost" href="#leaders">Full leaderboard</a>
      </section>
    </div>`;
}

function pastItem(h) {
  const win = (h.teams || []).filter(t => Number(t.place) === 1).map(t => t.name).join(' & ');
  return `<a class="item" href="#past-${esc(h.id)}"><span class="txt"><b>${esc(h.topic)}</b>
    <span class="s">${win ? `Won by ${esc(win)}` : esc((h.teams || []).map(t => t.name).join(', '))}${h.date ? ' · ' + esc(h.date) : ''}</span></span>${h.verdict ? '<span class="badge">Claude\'s verdict</span>' : ''}</a>`;
}

function newView() {
  if (!S.user) return signinCard('Sign in to host a game.');
  const played = S.history.map(h => h.topic);
  return `<a class="btn ghost sm" href="#home">← Back</a>
    <form class="card stack" id="newGame" style="max-width:640px;margin:14px auto 0">
      <h2 class="bungee" style="font-size:30px">Host a game</h2>
      <label class="f">The Mount Rushmore of…
        <div class="row"><input id="tp" class="grow" maxlength="80" placeholder="Fast food chains" required value="${esc(S.draftText)}">
        <button type="button" class="ghost" data-act="surprise" data-played="${esc(JSON.stringify(played))}">Surprise me</button></div></label>
      <div class="grid2" style="gap:14px">
        <label class="f">Picks each<select id="rounds"><option>3</option><option selected>4</option><option>5</option></select></label>
        <label class="f">Pick clock<select id="clock"><option value="0">Off</option><option value="60">1 minute</option><option value="120" selected>2 minutes</option><option value="300">5 minutes</option></select></label>
      </div>
      <p class="hint">You'll get a lobby link to send. Friends join, you hit start, and the order gets shuffled. It snakes back and forth each round.</p>
      ${msgLine()}
      <button type="submit" class="sun big" ${S.busy ? 'disabled' : ''}>Open the lobby</button>
    </form>`;
}

function signinCard(text) {
  return `<div class="card stack center" style="max-width:560px;margin:0 auto"><h2 class="bungee" style="font-size:26px">Sign in first</h2><p style="margin:0">${esc(text)}</p>
    <button class="sun big" data-act="signin">Sign in with Google</button>${msgLine()}</div>`;
}

function gameView() {
  const g = S.game;
  if (!S.gameReady) return '<p class="msg">Loading the game…</p>';
  if (!g) {
    const h = S.history.find(x => x.gameId === S.route.id || x.id === S.route.id);
    return h ? pastDetail(h) : `<div class="card stack"><h2 class="bungee" style="font-size:26px">Game not found</h2><p style="margin:0">It may have been cancelled.</p><a class="btn" href="#home">Back to games</a></div>`;
  }
  const head = `<div class="stack" style="gap:6px;margin-bottom:18px"><div class="row between"><a class="btn ghost sm" href="#home">← All games</a><a class="btn ghost sm" href="#tv-${esc(g.id)}">Show on TV</a></div>
    <h2 class="bungee" style="font-size:clamp(26px,5vw,42px)">The Mount Rushmore of ${esc(g.topic)}</h2>
    <p class="hint">Hosted by ${esc(g.hostName || pName(g, g.host))} · ${g.rounds} picks each · ${g.clock ? `${g.clock / 60} min pick clock` : 'no pick clock'}</p></div>`;
  const body = g.status === 'lobby' ? lobbyView(g) : g.status === 'drafting' ? draftView(g) : g.status === 'voting' ? votingView(g) : resultsView(g);
  return head + body + hostTools(g);
}

function lobbyView(g) {
  const mine = S.user && g.players.some(p => p.uid === S.user.uid);
  const host = isHost(g);
  return `<div class="grid2">
    <section class="clock on-sun">
      <div class="lbl">Lobby open · ${g.players.length} drafter${g.players.length === 1 ? '' : 's'}</div>
      <h2>${host ? 'Send the link, then start' : mine ? 'You\'re in. Hang tight' : 'Want in?'}</h2>
      <p style="margin:0">${host ? 'Everyone who joins gets a spot. The draft order is shuffled when you start.' : mine ? 'The host starts the draft once everyone joins.' : 'Join to claim a spot in the draft.'}</p>
      <div class="row">
        ${!S.user ? '<button class="sun" data-act="signin" style="background:#fff">Sign in to join</button>' : mine ? (g.host !== S.user.uid ? '<button class="ghost" data-act="leave">Leave</button>' : '') : '<button data-act="join">Join the draft</button>'}
        <button class="ghost" data-act="copy">Copy invite link</button>
        ${host ? `<button data-act="start" ${g.players.length < 2 ? 'disabled' : ''}>Start the draft</button>` : ''}
      </div>
      ${msgLine()}
    </section>
    <section class="card stack">
      <h3 class="bungee" style="font-size:20px">Drafters</h3>
      <div class="list">${g.players.map(p => `<div class="row" style="gap:12px">${avatar(p)}<b class="grow" style="flex:1">${esc(p.name)}</b>
        ${p.uid === g.host ? '<span class="badge">Host</span>' : p.guest ? '<span class="badge">Guest</span>' : ''}
        ${host && p.uid !== g.host ? `<button class="ghost sm" data-act="kick" data-uid="${esc(p.uid)}">Remove</button>` : ''}</div>`).join('')}</div>
      ${host ? `<form class="row" id="guest"><input id="gname" class="grow" maxlength="30" placeholder="Add someone without an account"><button class="ghost" type="submit">Add</button></form>
        <p class="hint">You make the picks for anyone you add here.</p>` : ''}
    </section></div>`;
}

function draftView(g) {
  const n = g.picks.length, total = g.order.length * g.rounds;
  const cur = g.turnUid;
  const mine = S.user && cur === S.user.uid;
  const canPickFor = !mine && isHost(g);
  const round = Math.floor(n / g.order.length) + 1;
  const last = g.picks[n - 1];
  const strip = Array.from({ length: total }, (_, i) => `<span class="chip ${i < n ? 'done' : i === n ? 'now' : ''}">${i + 1}. ${esc(pName(g, whoAt(g.order, i)))}</span>`).join('');
  const next = n + 1 < total ? pName(g, whoAt(g.order, n + 1)) : null;
  const bar = mine || canPickFor ? `<form class="pickbar" id="pick2"><span class="pb-lbl">${mine ? 'Your pick' : `Pick for ${esc(pName(g, cur))}`}</span>
      <input id="ans2" class="grow" maxlength="60" placeholder="Type your pick" value="${esc(S.draftText)}" autocomplete="off" enterkeyhint="done"><button type="submit" class="sun" ${S.busy ? 'disabled' : ''}>Lock</button></form>` : '';
  return `${bar}<section class="clock ${mine ? 'mine' : ''} on-sun" id="clockCard">
      <div class="row between"><span class="lbl">Round ${round} of ${g.rounds} · Pick ${n + 1} of ${total}</span>${g.clock ? '<span class="timer" id="timer"></span>' : ''}</div>
      <h2>${mine ? 'You\'re on the clock' : `${esc(pName(g, cur))} is on the clock`}</h2>
      ${last ? `<p style="margin:0">Last pick: <b>${esc(pName(g, last.uid))}</b> took <b>${esc(last.t)}</b>${next ? ` · Up next: <b>${esc(next)}</b>` : ''}</p>` : next ? `<p style="margin:0">Up next: <b>${esc(next)}</b></p>` : ''}
      ${mine || canPickFor ? `<form class="row" id="pick"><input id="ans" class="grow" maxlength="60" placeholder="${mine ? 'Your pick' : `Pick for ${esc(pName(g, cur))}`}" value="${esc(S.draftText)}" autocomplete="off" enterkeyhint="done">
        <button type="submit" class="${mine ? 'sun' : ''}" ${S.busy ? 'disabled' : ''}>${mine ? 'Lock it in' : 'Pick for them'}</button></form>` : ''}
      ${msgLine()}
    </section>
    <div class="chips" aria-label="Draft order" style="margin-top:12px">${strip}</div>
    <h3 class="sec">The monuments</h3>
    ${teamCards(g)}`;
}

function votingView(g) {
  const player = S.user && g.order.includes(S.user.uid);
  const voters = g.players.filter(p => !p.guest);
  const voted = new Set(g.voted || []);
  const waiting = voters.filter(p => !voted.has(p.uid)).map(p => p.name);
  let ballot;
  if (!S.user) ballot = '<p style="margin:0">Sign in to see where your ballot stands.</p>';
  else if (!player) ballot = '<p style="margin:0">Drafters are ranking each other\'s mountains now. Results show up here when the host reveals them.</p>';
  else if (voted.has(S.user.uid) || S.myVote) ballot = `<p style="margin:0"><b>Your ballot is in.</b> ${waiting.length ? `Still waiting on ${esc(waiting.join(', '))}.` : 'Everyone has voted.'}</p>`;
  else {
    const others = g.order.filter(uid => uid !== S.user.uid);
    const teams = Object.fromEntries(teamsFrom(g.order, g.picks, g.rounds).map(t => [t.id, t.picks]));
    const full = S.ranking.length === others.length;
    ballot = `<p style="margin:0">Tap the mountains from best to worst. Tap again to undo. You can't vote for your own.</p>
      <div class="rank">${others.map(uid => {
        const k = S.ranking.indexOf(uid);
        return `<button type="button" class="${k >= 0 ? 'set' : ''}" data-act="rank" data-uid="${esc(uid)}"><span class="num">${k >= 0 ? k + 1 : ''}</span>
          <span><b>${esc(pName(g, uid))}</b><small>${esc(teams[uid].join(' · '))}</small></span></button>`;
      }).join('')}</div>
      <button class="sun big" data-act="vote" ${full && !S.busy ? '' : 'disabled'}>${full ? 'Submit my ranking' : `Rank ${others.length - S.ranking.length} more`}</button>`;
  }
  const host = isHost(g);
  return `<section class="clock on-sun">
      <div class="lbl">Draft complete · ${voted.size} of ${voters.length} ballots in</div>
      <h2>Rank the mountains</h2>
      ${ballot}
      ${host ? `<div class="row"><button data-act="reveal" ${voted.size ? '' : 'disabled'}>${S.confirm === 'reveal' ? 'Tap again to reveal anyway' : 'Reveal the results'}</button></div>` : ''}
      ${host ? '' : msgLine()}
    </section>
    ${host ? `<div style="margin-top:18px">${claudePanel('Or let Claude call it', 'Skip the ballots: ask Claude to rank the mountains, paste its answer and make it final. The write-up is saved with the game.')}</div>` : ''}
    <h3 class="sec">The finished mountains</h3>
    ${teamCards(g)}`;
}

function resultsView(g) {
  const res = g.results || [];
  const byClaude = g.rankedBy === 'claude';
  const rows = res.map(r => ({ name: r.name, photo: g.players.find(p => p.uid === r.uid)?.photo, sub: r.points != null ? `${r.points} pts` : '' }));
  const ballots = S.ballots || [];
  const table = byClaude ? `<div class="scroll"><table><thead><tr><th>Place</th><th>Drafter</th></tr></thead><tbody>
    ${res.map(r => `<tr><td>${ord(r.place)}</td><td><a href="#player-${esc(slug(r.name))}">${esc(r.name)}</a></td></tr>`).join('')}</tbody></table></div>`
    : `<div class="scroll"><table><thead><tr><th>Place</th><th>Drafter</th><th class="n">Points</th><th class="n">1st votes</th></tr></thead><tbody>
    ${res.map(r => `<tr><td>${ord(r.place)}</td><td><a href="#player-${esc(slug(r.name))}">${esc(r.name)}</a></td><td class="n">${r.points}</td><td class="n">${r.firsts}</td></tr>`).join('')}</tbody></table></div>`;
  const maxK = Math.max(0, ...ballots.map(b => (b.ranking || []).length));
  const ballotTable = ballots.length ? `<h3 class="sec">Every ballot</h3><div class="scroll"><table><thead><tr><th>Voter</th>${Array.from({ length: maxK }, (_, i) => `<th>${ord(i + 1)}</th>`).join('')}</tr></thead><tbody>
    ${ballots.map(b => `<tr><td><b>${esc(pName(g, b.uid))}</b></td>${(b.ranking || []).map(uid => `<td>${esc(pName(g, uid))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
  return `<section class="card stack center">
      <span class="lbl">${byClaude ? 'Final results · ranked by Claude' : 'Final results'}</span>
      <h2 class="bungee" style="font-size:clamp(28px,5vw,40px)">${esc(res[0]?.name || '')} carves the mountain</h2>
      ${podium(rows, true)}
    </section>
    ${g.verdict ? `<div style="margin-top:18px">${verdictCard(g.verdict, true)}</div>` : ''}
    <h3 class="sec">Standings</h3>${table}
    <h3 class="sec">The mountains</h3>${teamCards(g, { byPlace: true })}
    ${ballotTable}
    ${isHost(g) ? `<details class="tools"><summary>${g.verdict ? 'Redo the final ranking with Claude' : 'Replace the votes with Claude\'s ranking'}</summary><div style="padding-top:10px">${claudePanel('Let Claude call it', 'This replaces the current final ranking for this game and updates the leaderboard.')}</div></details>` : ''}
    <div class="row" style="margin-top:24px"><a class="btn sun" href="#leaders">All-time leaderboard</a>${S.user ? '<a class="btn ghost" href="#new">Host another</a>' : ''}</div>`;
}

function hostTools(g) {
  if (!isHost(g)) return '';
  const canUndo = (g.status === 'drafting' || g.status === 'voting') && g.picks.length;
  if (g.status === 'results' && !isAdmin()) return '';
  return `<details class="tools"><summary>Host tools</summary><div class="row" style="padding-top:10px">
    ${canUndo ? '<button class="ghost" data-act="undo">Undo last pick</button>' : ''}
    ${g.status !== 'results' ? `<button class="ghost" data-act="cancel">${S.confirm === 'cancel' ? 'Tap again to cancel the game' : 'Cancel game'}</button>` : ''}
    ${g.status === 'results' && isAdmin() ? `<button class="ghost" data-act="cancel">${S.confirm === 'cancel' ? 'Tap again to delete' : 'Delete this game'}</button>` : ''}
  </div></details>`;
}

function leadersView() {
  if (!S.histReady) return '<p class="msg">Tallying the votes…</p>';
  const st = standings(S.history);
  if (!st.length) return '<div class="card"><p style="margin:0">No finished games yet.</p></div>';
  const qualified = st.filter(r => r.ranked >= 3);
  const bestAvg = [...qualified].sort((a, b) => a.avg - b.avg)[0];
  const mostLast = [...st].sort((a, b) => b.lasts - a.lasts)[0];
  const hot = [...st].sort((a, b) => b.streak - a.streak)[0];
  const counts = new Map();
  for (const h of S.history) for (const t of h.teams || []) for (const p of t.picks || []) { const k = keyOf(p); if (!counts.has(k)) counts.set(k, { name: p, n: 0 }); counts.get(k).n++; }
  const popular = [...counts.values()].filter(x => x.n > 1).sort((a, b) => b.n - a.n).slice(0, 5);
  const facts = [
    bestAvg && ['Best average finish', bestAvg.name, `${bestAvg.avg.toFixed(2)} avg over ${bestAvg.ranked} games`],
    hot && hot.streak > 1 && ['Hottest streak', hot.name, `${hot.streak} wins in a row`],
    mostLast && mostLast.lasts && ['Holding up the mountain', mostLast.name, `${mostLast.lasts} last-place finishes`]
  ].filter(Boolean);
  return `<section class="card stack center"><span class="lbl">After ${S.history.length} games</span>
      <h2 class="bungee" style="font-size:clamp(28px,5vw,40px)">The all-time mountain</h2>
      ${podium(st.map(r => ({ name: r.name, photo: userByName(r.name)?.photo, sub: `${r.wins} win${r.wins === 1 ? '' : 's'}` })), true)}</section>
    <h3 class="sec">Standings</h3>
    <div class="scroll"><table><thead><tr><th class="n">#</th><th>Drafter</th><th class="n">Wins</th><th class="n">Podiums</th><th class="n">Avg finish</th><th class="n hide-sm">Games</th><th class="n hide-sm">Win %</th></tr></thead><tbody>
      ${st.map((r, i) => `<tr><td class="n">${i + 1}</td><td><a href="#player-${esc(slug(r.name))}">${esc(r.name)}</a></td><td class="n">${r.wins}</td><td class="n">${r.podiums}</td>
        <td class="n">${r.avg == null ? '–' : r.avg.toFixed(2)}</td><td class="n hide-sm">${r.games}</td><td class="n hide-sm">${Math.round(r.winPct * 100)}%</td></tr>`).join('')}
    </tbody></table></div>
    <p class="hint" style="margin-top:8px">Sorted by wins, then average finish. Tap a name for their whole record.</p>
    <div class="grid2" style="margin-top:24px">
      <section class="card stack"><h3 class="bungee" style="font-size:20px">Records</h3>
        ${facts.map(f => `<div class="stat"><span>${esc(f[0])}</span><b style="font-size:24px">${esc(f[1])}</b><span>${esc(f[2])}</span></div>`).join('')}</section>
      <section class="card stack"><h3 class="bungee" style="font-size:20px">Drafted more than once</h3>
        ${popular.length ? `<div class="list">${popular.map(p => `<div class="row between"><b>${esc(p.name)}</b><span class="badge">${p.n}×</span></div>`).join('')}</div>` : '<p class="hint">Every pick so far has been one of a kind.</p>'}</section>
    </div>`;
}

function playerView() {
  const st = standings(S.history);
  const r = st.find(x => slug(x.name) === S.route.id);
  if (!r) return `<div class="card stack"><h2 class="bungee" style="font-size:26px">No record yet</h2><p style="margin:0">This drafter hasn't finished a game.</p><a class="btn" href="#leaders">Leaderboard</a></div>`;
  const u = userByName(r.name);
  const rank = st.indexOf(r) + 1;
  const games = S.history.filter(h => (h.teams || []).some(t => keyOf(t.name) === r.key));
  return `<a class="btn ghost sm" href="#leaders">← Leaderboard</a>
    <section class="card stack" style="margin-top:14px">
      <div class="row" style="gap:16px">${avatar({ name: r.name, photo: u?.photo }, 'lg')}<div><h2 class="bungee" style="font-size:clamp(28px,5vw,40px)">${esc(r.name)}</h2><p class="hint">${ord(rank)} on the all-time board</p></div></div>
      <div class="stats">
        <div class="stat"><b>${r.wins}</b><span>Wins</span></div><div class="stat"><b>${r.podiums}</b><span>Podiums</span></div>
        <div class="stat"><b>${r.avg == null ? '–' : r.avg.toFixed(2)}</b><span>Avg finish</span></div><div class="stat"><b>${r.games}</b><span>Games</span></div>
      </div>
      <div><p class="hint" style="margin-bottom:6px">Every finish, oldest to newest</p><div class="dots">${r.finishes.map(f => `<span class="dot ${f.place === 1 ? 'w' : f.place && f.place <= 3 ? 'p' : f.place && f.place === f.size ? 'l' : ''}" title="${esc(f.topic)}: ${f.place ? ord(f.place) : 'unranked'}">${f.place || '–'}</span>`).join('')}</div></div>
    </section>
    <h3 class="sec">Their mountains</h3>
    <div class="board">${games.map(h => { const t = h.teams.find(x => keyOf(x.name) === r.key);
      return `<a class="mon ${Number(t.place) === 1 ? 'gold' : ''}" href="#past-${esc(h.id)}" style="text-decoration:none;color:inherit"><header><b>${esc(h.topic)}</b>${Number(t.place) > 0 ? `<span class="place">${ord(Number(t.place))}</span>` : ''}</header>
        <ol>${(t.picks || []).map((p, i) => `<li><span class="pk">#${i + 1}</span><span class="t">${esc(p)}</span></li>`).join('')}</ol></a>`; }).join('')}</div>`;
}

function pastView() {
  if (S.route.id) { const h = S.history.find(x => x.id === S.route.id); return h ? pastDetail(h) : (S.histReady ? '<div class="card"><p style="margin:0">That game isn\'t in the archive.</p></div>' : '<p class="msg">Digging up the archives…</p>'); }
  if (!S.histReady) return '<p class="msg">Digging up the archives…</p>';
  return `<h2 class="bungee" style="font-size:32px;margin-bottom:14px">Past games</h2>
    ${S.history.length ? `<div class="list">${S.history.map(pastItem).join('')}</div>` : '<div class="card"><p style="margin:0">Finished games land here.</p></div>'}`;
}

function pastDetail(h) {
  const teams = (h.teams || []).slice().sort((a, b) => (Number(a.place) || 99) - (Number(b.place) || 99));
  const ranked = teams.some(t => Number(t.place) > 0);
  return `<a class="btn ghost sm" href="#past">← Past games</a>
    <div class="stack" style="gap:6px;margin:14px 0 6px"><h2 class="bungee" style="font-size:clamp(26px,5vw,42px)">The Mount Rushmore of ${esc(h.topic)}</h2>
    <p class="hint">${esc(teams.map(t => t.name).join(', '))}${h.date ? ' · ' + esc(h.date) : ''}</p></div>
    ${ranked ? `<section class="card" style="margin:12px 0">${podium(teams.map(t => ({ name: t.name, photo: userByName(t.name)?.photo, sub: t.points != null ? `${t.points} pts` : '' })), true)}</section>` : ''}
    <div class="board">${teams.map((t, k) => `<article class="mon ${ranked && Number(t.place) === 1 ? 'gold' : ''}">
      <header><span class="seed">${k + 1}</span><b><a href="#player-${esc(slug(t.name))}" style="text-decoration:none">${esc(t.name)}</a></b>${Number(t.place) > 0 ? `<span class="place">${ord(Number(t.place))}</span>` : ''}</header>
      <ol>${(t.picks || []).map((p, i) => `<li><span class="pk">#${i + 1}</span><span class="t">${esc(p)}</span></li>`).join('')}</ol></article>`).join('')}</div>
    ${h.verdict ? `<div style="margin-top:18px">${verdictCard(h.verdict, true)}</div>` : ''}
    ${h.gameId && h.rankedBy !== 'claude' ? `<p style="margin-top:18px"><a class="btn ghost" href="#game-${esc(h.gameId)}">See every ballot</a></p>` : ''}
    ${isAdmin() ? `<details class="tools"><summary>Admin tools</summary><div class="stack" style="padding-top:10px">
      ${claudePanel(h.verdict ? 'Replace Claude\'s verdict' : 'Add Claude\'s verdict', 'Paste Claude\'s ranking and write-up for this game. Making it final saves the write-up and sets the finishing order.')}
      <div class="row"><button class="ghost" data-act="delpast" data-id="${esc(h.id)}">${S.confirm === 'delpast' ? 'Tap again to delete' : 'Delete from the archive'}</button></div></div></details>` : ''}`;
}

function profileView() {
  if (!S.authReady) return '<p class="msg">Checking who you are…</p>';
  if (!S.user) return signinCard('Sign in with Google to get a profile and join games.');
  const p = me();
  const taken = new Set(S.users.filter(u => u.uid !== S.user.uid).map(u => keyOf(u.name)));
  const names = [...new Set(standings(S.history).map(r => r.name))].filter(n => !taken.has(keyOf(n)));
  const first = !S.profile?.name;
  const missingSeed = isAdmin() && PAST_ROUNDS.some(r => !S.history.find(h => h.id === r.id));
  return `<form class="card stack" id="profile" style="max-width:640px;margin:0 auto">
      <div class="row" style="gap:14px">${avatar(p, 'lg')}<div><h2 class="bungee" style="font-size:28px">${first ? 'Welcome to the mountain' : 'Your profile'}</h2><p class="hint">${esc(S.user.email || '')}</p></div></div>
      <label class="f">What does the group call you?
        <input id="pname" maxlength="30" required value="${esc(S.profile?.name || (first ? (S.user.displayName || '').split(' ')[0] : ''))}"></label>
      ${names.length ? `<div><p class="hint" style="margin-bottom:6px">Played before? Tap your name so your old results count toward your record.</p>
        <div class="chips" style="flex-wrap:wrap">${names.map(n => `<button type="button" class="chip" data-act="usename" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div></div>` : ''}
      ${msgLine()}
      <div class="row"><button type="submit" class="sun" ${S.busy ? 'disabled' : ''}>${first ? 'Let\'s play' : 'Save'}</button>${first ? '' : '<button type="button" class="ghost" data-act="signout">Sign out</button>'}</div>
    </form>
    ${S.adminUid === null ? `<div class="card stack" style="max-width:640px;margin:18px auto 0"><h3 class="bungee" style="font-size:20px">Site admin</h3>
      <p style="margin:0">Nobody runs this site yet. The admin can delete any game and fix the archive. Only the person who set up the site should claim this, and it can only be claimed once.</p>
      <button class="ghost" data-act="claim">${S.confirm === 'claim' ? 'Tap again to claim admin' : 'Claim admin'}</button></div>` : ''}
    ${isAdmin() ? `<div class="card stack" style="max-width:640px;margin:18px auto 0"><h3 class="bungee" style="font-size:20px">You're the site admin</h3>
      ${missingSeed ? '<button class="ghost" data-act="seed">Load the 11 original rounds</button>' : '<p class="hint">All 11 original rounds are in the archive.</p>'}</div>` : ''}`;
}

/* ---------- TV screen ---------- */
function tvBoard(g, ids) {
  const n = g.picks.length, total = g.order.length * g.rounds, done = n >= total;
  const cnt = ids.length, cols = cnt <= 6 ? cnt : Math.ceil(cnt / 2), trows = cnt <= 6 ? 1 : 2;
  return `<div class="tv-board" style="--cols:${cols};--trows:${trows};--slots:${g.rounds}">${ids.map(uid => {
    const res = (g.results || []).find(r => r.uid === uid);
    const lis = slotsFor(g.order, uid, g.rounds).map(i => {
      const pk = g.picks[i];
      const cls = [pk ? '' : 'empty', i === n && !done ? 'cur' : '', pk && i === n - 1 && !done ? 'new' : ''].join(' ').trim();
      return `<li class="${cls}"><span class="pk">${i + 1}</span><span class="t">${pk ? esc(pk.t) : (i === n && !done ? 'On the clock' : '')}</span></li>`;
    }).join('');
    const cls = [!done && uid === g.turnUid ? 'on' : '', res && res.place === 1 ? 'gold' : ''].join(' ').trim();
    return `<section class="tv-col ${cls}"><header><span class="seed">${g.order.indexOf(uid) + 1}</span><b>${esc(pName(g, uid))}</b>${res ? `<span class="place">${ord(res.place)}</span>` : ''}</header><ol>${lis}</ol></section>`;
  }).join('')}</div>`;
}

function tvView() {
  const following = !S.route.id;
  const g = S.game;
  const site = location.origin + location.pathname;
  const join = g ? site + '#game-' + g.id : site;
  ensureQr(join);
  const qr = S.qr && S.qr.url === join ? `<div class="qr">${S.qr.svg}</div>` : '';
  const corner = `<div class="tv-corner"><a class="btn ghost sm" href="${g ? '#game-' + esc(g.id) : '#home'}">Exit TV</a>${document.fullscreenEnabled ? '<button class="ghost sm" data-act="fullscreen">Full screen</button>' : ''}</div>`;
  if (!g) {
    if (!following && !S.gameReady) return '<p class="tv-msg">Loading the game…</p>';
    if (following && !S.gamesReady) return '<p class="tv-msg">Looking for a live game…</p>';
    return `${corner}<div class="tv-idle">${qr}<div class="stack"><span class="lbl">Mount Rushmore Games</span><h1>${following ? 'No game running yet' : 'Game not found'}</h1>
      <p>Host one from your phone at <b>${esc(location.host)}</b>. ${following ? 'It shows up here on its own.' : ''}</p></div></div>`;
  }
  const title = `<div class="tv-title"><span>The Mount Rushmore of</span><h1>${esc(g.topic)}</h1></div>`;
  const total = g.order.length * g.rounds, n = (g.picks || []).length;
  let box, board, foot;
  if (g.status === 'lobby') {
    box = `<div class="tv-clock"><span class="lbl">Lobby open</span><b>${g.players.length} drafter${g.players.length === 1 ? '' : 's'}</b><span>Waiting for the host to start</span></div>`;
    board = `<div class="tv-lobby">${qr}<div class="stack"><span class="lbl">Scan to join, or open</span><p class="tv-url">${esc(location.host)}</p>
      <div class="tv-players">${g.players.map(p => `<span class="tv-player">${avatar(p)}${esc(p.name)}</span>`).join('')}</div></div></div>`;
    foot = `<span>Hosted by <b>${esc(g.hostName || pName(g, g.host))}</b> · ${g.rounds} picks each${g.clock ? ` · ${g.clock / 60} min pick clock` : ''}</span>`;
  } else if (g.status === 'drafting') {
    const cur = g.turnUid, last = g.picks[n - 1];
    const upNext = [1, 2, 3].filter(k => n + k < total).map(k => esc(pName(g, whoAt(g.order, n + k))));
    box = `<div class="tv-clock"><span class="lbl">Round ${Math.floor(n / g.order.length) + 1} of ${g.rounds} · Pick ${n + 1} of ${total}</span>
      <b>${esc(pName(g, cur))}</b><span class="row between"><span>is on the clock</span>${g.clock ? '<span class="timer" id="timer"></span>' : ''}</span></div>`;
    board = tvBoard(g, g.order);
    foot = `<span>${last ? `Last pick: <b>${esc(pName(g, last.uid))}</b> took <b>${esc(last.t)}</b>` : 'First pick coming up'}</span>
      <span>${upNext.length ? `Up next: <b>${upNext.join('</b>, <b>')}</b>` : 'Final pick of the draft'}</span>`;
  } else if (g.status === 'voting') {
    const voters = g.players.filter(p => !p.guest), voted = new Set(g.voted || []);
    box = `<div class="tv-clock"><span class="lbl">Draft complete</span><b>Ranking time</b><span>${voted.size} of ${voters.length} ballots in</span></div>`;
    board = tvBoard(g, g.order);
    foot = `<span class="tv-votes">${voters.map(p => `<span class="vchip ${voted.has(p.uid) ? 'done' : ''}">${esc(p.name)} · ${voted.has(p.uid) ? 'voted' : 'ranking'}</span>`).join('')}</span>`;
  } else {
    const res = g.results || [];
    box = `<div class="tv-clock gold"><span class="lbl">${g.rankedBy === 'claude' ? 'Final results · ranked by Claude' : 'Final results'}</span><b>${esc(res[0]?.name || '')}</b><span>carves the mountain</span></div>`;
    board = tvBoard(g, res.length ? res.map(r => r.uid) : g.order);
    foot = `<span class="tv-votes">${res.map(r => `<span class="vchip ${r.place === 1 ? 'done' : ''}">${ord(r.place)} ${esc(r.name)}${r.points != null ? ` · ${r.points} pts` : ''}</span>`).join('')}</span>`;
  }
  const qrFoot = g.status !== 'lobby' && qr ? `<span class="tv-follow">${qr}<span>Follow along</span></span>` : '';
  return `${corner}<header class="tv-head">${title}${box}</header>${board}<footer class="tv-foot">${foot}${qrFoot}</footer>`;
}

/* ---------- render ---------- */
/* Update the page in place so scroll position, focus and typing survive live updates. */
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) { from.replaceWith(to.cloneNode(true)); return; }
  if (from.nodeType === 3 || from.nodeType === 8) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
  if (from.nodeType !== 1) return;
  for (const at of [...from.attributes]) if (!to.hasAttribute(at.name) && !(at.name === 'open' && from.nodeName === 'DETAILS')) from.removeAttribute(at.name);
  for (const at of [...to.attributes]) if (from.getAttribute(at.name) !== at.value) from.setAttribute(at.name, at.value);
  morphChildren(from, to);
}
function morphChildren(from, to) {
  const a = [...from.childNodes], b = [...to.childNodes];
  b.forEach((node, i) => { if (a[i]) morph(a[i], node); else from.appendChild(node.cloneNode(true)); });
  for (let i = b.length; i < a.length; i++) a[i].remove();
}
function patch(root, html) {
  const t = document.createElement('template');
  t.innerHTML = html;
  morphChildren(root, t.content);
}

function render() {
  const v = S.route.view;
  document.body.classList.toggle('tv', v === 'tv');
  document.body.classList.toggle('wide', v === 'game');
  const hero = $('hero');
  hero.classList.toggle('mini', v !== 'home');
  hero.hidden = v === 'game' || v === 'profile' || v === 'new';
  $('heroTitle').textContent = v === 'leaders' ? 'Leaderboard' : v === 'past' ? 'Past games' : v === 'player' ? 'Drafter record' : 'Mount Rushmore Games';
  $('heroTag').textContent = v === 'home' ? 'Draft it. Defend it. Get ranked.' : v === 'leaders' ? 'Who carved the most mountains' : 'Every mountain ever carved';
  document.querySelectorAll('[data-nav]').forEach(a => a.toggleAttribute('aria-current', a.dataset.nav === (v === 'player' ? 'leaders' : v === 'game' || v === 'new' ? 'home' : v)));
  if (v === 'past' && S.route.id) $('heroTitle').textContent = 'Past games';
  if (v === 'past') document.querySelector('[data-nav=past]').setAttribute('aria-current', 'page');
  const meEl = $('me');
  const p = me();
  meEl.innerHTML = p ? avatar(p) : '<span class="btn sun sm" style="box-shadow:none">Sign in</span>';
  meEl.setAttribute('aria-label', p ? 'Your profile' : 'Sign in');

  const html = v === 'tv' ? tvView() : v === 'game' ? gameView() : v === 'leaders' ? leadersView() : v === 'player' ? playerView() : v === 'past' ? pastView() : v === 'new' ? newView() : v === 'profile' ? profileView() : homeView();
  patch(app, html);
  clockCheck();
  tick();
}

function tick() {
  const el = $('timer'), g = S.game;
  if (!el || !g || g.status !== 'drafting' || !g.clock) return;
  const left = Math.max(0, Math.ceil((g.clock * 1000 - (Date.now() - (g.turnAt || Date.now()))) / 1000));
  el.textContent = left ? `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}` : 'Time\'s up!';
  el.classList.toggle('low', left <= 10);
}
setInterval(tick, 1000);

/* ---------- actions ---------- */
const gref = () => doc(fs, 'games', S.game.id);

app.addEventListener('input', e => {
  if (e.target.id === 'verdict') { S.verdictText = e.target.value; return; }
  if (e.target.id === 'ans' || e.target.id === 'ans2') {
    S.draftText = e.target.value;
    const other = $(e.target.id === 'ans' ? 'ans2' : 'ans');
    if (other) other.value = e.target.value;
  }
});
// Show the floating pick bar only once the main pick box has scrolled off screen.
function clockCheck() {
  const c = $('clockCard');
  document.body.classList.toggle('clock-off', !!c && !!$('pick2') && c.getBoundingClientRect().bottom < 0);
}
window.addEventListener('scroll', clockCheck, { passive: true });

app.addEventListener('submit', async e => {
  e.preventDefault();
  const id = e.target.id;
  if (id === 'newGame') {
    if (needName()) return;
    const topic = $('tp').value.trim().replace(/^(the )?mount rushmore of /i, '');
    if (!topic) { say('Give the mountain a topic.', true); return render(); }
    const m = me();
    let newId = '';
    await act(async () => {
      const ref = await addDoc(collection(fs, 'games'), {
        topic: topic.slice(0, 80), rounds: Number($('rounds').value) || 4, clock: Number($('clock').value) || 0,
        host: m.uid, hostName: m.name, status: 'lobby', players: [m], order: [], picks: [], turnUid: null, turnAt: 0, voted: [], created: Date.now()
      });
      newId = ref.id;
    });
    if (newId) { S.draftText = ''; go('game-' + newId); }
  }
  if (id === 'guest') {
    const name = $('gname').value.trim();
    if (!name) return;
    await act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      if (g.status !== 'lobby') fail('The draft already started.');
      if (g.players.some(p => keyOf(p.name) === keyOf(name))) fail('Someone already has that name.');
      tx.update(gref(), { players: [...g.players, { uid: 'guest-' + Math.random().toString(36).slice(2, 10), name: name.slice(0, 30), photo: '', guest: true }] });
    }));
    if (!S.err && $('gname')) $('gname').value = '';
  }
  if (id === 'pick' || id === 'pick2') {
    const t = (e.target.querySelector('input').value || '').trim();
    if (!t) { say('Type a pick first.', true); return render(); }
    await act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      const i = g.picks.length, total = g.order.length * g.rounds;
      const who = whoAt(g.order, i);
      if (g.status !== 'drafting' || i >= total || who !== g.turnUid) fail('The board moved. Take another look.');
      if (who !== S.user.uid && g.host !== S.user.uid && !isAdmin()) fail('It\'s not your turn.');
      const dup = g.picks.find(p => keyOf(p.t) === keyOf(t));
      if (dup) fail(`${pName(g, dup.uid)} already took ${dup.t}.`);
      const picks = [...g.picks, { uid: who, t: t.slice(0, 60), by: S.user.uid, at: Date.now() }];
      const done = picks.length >= total;
      tx.update(gref(), { picks, status: done ? 'voting' : 'drafting', turnUid: done ? null : whoAt(g.order, picks.length), turnAt: Date.now() });
    }));
    if (!S.err) { S.draftText = ''; ['ans', 'ans2'].forEach(k => { if ($(k)) $(k).value = ''; }); render(); }
  }
  if (id === 'profile') {
    const name = $('pname').value.trim().slice(0, 30);
    if (!name) { say('Add a name.', true); return render(); }
    if (S.users.some(u => u.uid !== S.user.uid && keyOf(u.name) === keyOf(name))) { say('Someone already uses that name. Try another.', true); return render(); }
    const first = !S.profile?.name;
    await act(() => setDoc(doc(fs, 'users', S.user.uid), { name, photo: S.user.photoURL || '', updated: Date.now() }), first ? '' : 'Saved.');
    if (first && !S.err) { const back = S.returnTo && S.returnTo !== 'profile' ? S.returnTo : 'home'; S.returnTo = ''; go(back); }
  }
});

app.addEventListener('click', async e => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const a = b.dataset.act;
  if (a === 'signin') return signIn();
  if (a === 'fullscreen') { try { await document.documentElement.requestFullscreen(); } catch (err) {} return; }
  if (a === 'signout') { await signOut(auth); return go('home'); }
  if (a === 'surprise') { $('tp').value = freshTopic(JSON.parse(b.dataset.played || '[]')); return; }
  if (a === 'usename') { $('pname').value = b.dataset.name; return; }
  if (a === 'copy') {
    const url = location.href.split('#')[0] + '#game-' + S.game.id;
    try { await navigator.clipboard.writeText(url); toast('Invite link copied'); } catch (err) { say(url); render(); }
    return;
  }
  if (a === 'rank') {
    const uid = b.dataset.uid; const k = S.ranking.indexOf(uid);
    S.ranking = k >= 0 ? S.ranking.filter(x => x !== uid) : [...S.ranking, uid];
    return render();
  }
  if (a === 'join') {
    if (needName()) return;
    const m = me();
    return act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      if (g.status !== 'lobby') fail('Too late, the draft already started.');
      if (g.players.some(p => p.uid === m.uid)) return;
      if (g.players.length >= 12) fail('This lobby is full.');
      tx.update(gref(), { players: [...g.players, m] });
    }), 'You\'re in!');
  }
  if (a === 'leave' || a === 'kick') {
    const uid = a === 'leave' ? S.user.uid : b.dataset.uid;
    return act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      if (g.status !== 'lobby') fail('The draft already started.');
      tx.update(gref(), { players: g.players.filter(p => p.uid !== uid) });
    }));
  }
  if (a === 'start') {
    return act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      if (g.status !== 'lobby') return;
      if (g.players.length < 2) fail('You need at least two drafters.');
      const order = g.players.map(p => p.uid);
      for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
      tx.update(gref(), { status: 'drafting', order, picks: [], turnUid: order[0], turnAt: Date.now(), voted: [] });
    }));
  }
  if (a === 'undo') {
    return act(() => runTransaction(fs, async tx => {
      const s = await tx.get(gref()); const g = s.data();
      if (!g.picks.length || g.status === 'results') return;
      const picks = g.picks.slice(0, -1);
      tx.update(gref(), { picks, status: 'drafting', turnUid: whoAt(g.order, picks.length), turnAt: Date.now(), voted: [] });
    }), 'Last pick removed.');
  }
  if (a === 'cancel') {
    if (!armConfirm('cancel')) return;
    const id = S.game.id;
    await act(() => deleteDoc(doc(fs, 'games', id)));
    return go('home');
  }
  if (a === 'vote') {
    const g = S.game;
    const others = g.order.filter(uid => uid !== S.user.uid);
    if (S.ranking.length !== others.length) return;
    const ranking = S.ranking.slice();
    return act(async () => {
      await setDoc(doc(fs, 'games', g.id, 'votes', S.user.uid), { ranking, at: Date.now() });
      await updateDoc(gref(), { voted: arrayUnion(S.user.uid) });
      S.myVote = { ranking }; S.ranking = [];
    }, 'Ballot locked in.');
  }
  if (a === 'reveal') {
    const g = S.game;
    const voters = g.players.filter(p => !p.guest);
    if ((g.voted || []).length < voters.length && !armConfirm('reveal')) return;
    return act(async () => {
      const vs = await getDocs(collection(fs, 'games', g.id, 'votes'));
      const votes = Object.fromEntries(vs.docs.map(d => [d.id, d.data().ranking]));
      const scored = tally(g.order, votes);
      const results = scored.map(r => ({ uid: r.id, name: pName(g, r.id), points: r.points, firsts: r.firsts, place: r.place }));
      const teams = teamsFrom(g.order, g.picks, g.rounds);
      await setDoc(doc(fs, 'history', g.id), {
        topic: g.topic, date: fmtDate(g.created || Date.now()), createdAt: g.created || Date.now(), gameId: g.id,
        teams: results.map(r => ({ name: r.name, uid: r.uid, place: r.place, points: r.points, picks: teams.find(t => t.id === r.uid).picks }))
      });
      await updateDoc(gref(), { status: 'results', results, revealedAt: Date.now() });
    });
  }
  if (a === 'copyprompt') {
    const ctx = claudeCtx(); if (!ctx) return;
    try { await navigator.clipboard.writeText(rankingPrompt(ctx.topic, ctx.teams)); toast('Copied. Paste it into Claude.'); }
    catch (err) { say('Couldn\'t copy. Open "Show the text instead" and copy it from there.', true); render(); }
    return;
  }
  if (a === 'parse') {
    const ctx = claudeCtx(); if (!ctx) return;
    const text = ($('verdict')?.value || S.verdictText || '').trim();
    S.verdictText = text;
    if (!text) { say('Paste Claude\'s answer first.', true); return render(); }
    const { order, missing } = parseRanking(text, ctx.teams);
    S.claudeRank = order.concat(missing); S.claudeMissing = missing; say('');
    return render();
  }
  if (a === 'mv') {
    const i = Number(b.dataset.i), j = i + Number(b.dataset.d);
    if (!S.claudeRank || j < 0 || j >= S.claudeRank.length) return;
    const r = S.claudeRank.slice(); [r[i], r[j]] = [r[j], r[i]]; S.claudeRank = r;
    return render();
  }
  if (a === 'finalize') {
    const ctx = claudeCtx();
    if (!ctx || !S.claudeRank) return;
    if (!armConfirm('finalize')) return;
    const order = S.claudeRank.slice(), verdict = S.verdictText.slice(0, 20000);
    const placeOf = id => order.indexOf(id) + 1;
    await act(async () => {
      if (ctx.kind === 'game') {
        const g = S.game;
        const results = order.map((uid, i) => ({ uid, name: pName(g, uid), points: null, firsts: 0, place: i + 1 }));
        await setDoc(doc(fs, 'history', g.id), {
          topic: g.topic, date: fmtDate(g.created || Date.now()), createdAt: g.created || Date.now(), gameId: g.id, rankedBy: 'claude', verdict,
          teams: results.map(r => ({ name: r.name, uid: r.uid, place: r.place, points: null, picks: ctx.teams.find(t => t.id === r.uid).picks }))
        });
        await updateDoc(gref(), { status: 'results', results, rankedBy: 'claude', verdict, revealedAt: Date.now() });
      } else {
        const h = S.history.find(x => x.id === ctx.id);
        const teams = (h.teams || []).map(t => ({ ...t, place: placeOf(keyOf(t.name)) || t.place || 0, points: null }));
        await updateDoc(doc(fs, 'history', h.id), { teams, verdict, rankedBy: 'claude' });
      }
      S.claudeRank = null; S.claudeMissing = []; S.verdictText = '';
    }, 'Final ranking saved.');
    return;
  }
  if (a === 'delpast') {
    if (!armConfirm('delpast')) return;
    await act(() => deleteDoc(doc(fs, 'history', b.dataset.id)));
    return go('past');
  }
  if (a === 'claim') {
    if (!armConfirm('claim')) return;
    return act(() => setDoc(doc(fs, 'meta', 'admin'), { uid: S.user.uid, at: Date.now() }), 'You\'re the admin now.');
  }
  if (a === 'seed') {
    return act(() => {
      const batch = writeBatch(fs);
      PAST_ROUNDS.forEach(r => batch.set(doc(fs, 'history', r.id), { topic: r.topic, date: r.date, createdAt: r.createdAt, teams: r.teams }));
      return batch.commit();
    }, 'The 11 original rounds are in.');
  }
});

onRoute();
