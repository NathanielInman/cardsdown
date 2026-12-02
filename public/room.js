import { DECK, summarize, fmt } from '/logic.js';

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* storage blocked */ } },
};
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const CUP = '<svg viewBox="0 0 24 24" role="img" aria-label="coffee"><path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5V9Z" fill="none" stroke="currentColor" stroke-width="2"/><path d="M16 10.5h1.5a2.5 2.5 0 0 1 0 5H16" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 3.5c-.8 1 .8 2-.1 3M12 3.5c-.8 1 .8 2-.1 3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
const face = (v) => (v === 'cup' ? CUP : v == null ? '' : esc(v));
const said = (v) => (v === 'cup' ? 'coffee' : v === '?' ? 'not sure' : v);
const initials = (name) => name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';
const KEYS = ['0', '1', '2', '3', '5', '8', '?'];

const slug = decodeURIComponent(location.pathname.split('/')[2] || '');
const link = `${location.origin}/r/${slug}`;

// This browser's private id. It is sent only to the server, never shown to
// other people, and every tab and reconnect uses it to keep the same seat.
const cid = (() => {
  let v = store.get('cd-cid');
  if (!v || !/^[A-Za-z0-9-]{8,64}$/.test(v)) {
    v = crypto.randomUUID();
    store.set('cd-cid', v);
  }
  return v;
})();
const me = { name: (store.get('cd-name') || '').slice(0, 24), observer: store.get('cd-observer') === '1' };

// Remember this room for the landing page.
(() => {
  let list = [];
  try { list = JSON.parse(store.get('cd-recent') || '[]'); } catch { /* ignore */ }
  if (!Array.isArray(list)) list = [];
  list = [slug, ...list.filter((s) => typeof s === 'string' && s !== slug)].slice(0, 6);
  store.set('cd-recent', JSON.stringify(list));
})();

$('rname').textContent = slug;
$('joinroom').textContent = `Room ${slug}`;
document.title = `${slug} · Cards Down`;

let state = null;
let ws = null;
let offset = 0;
let retry = 0;
let pingT = null;
let reconnectT = null;
let lastPong = 0;

/* ---------- Socket ---------- */

function connect() {
  clearTimeout(reconnectT);
  clearInterval(pingT);
  if (ws) { ws.onclose = null; try { ws.close(); } catch { /* ignore */ } }
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(`${proto}://${location.host}/ws/${encodeURIComponent(slug)}`);
  ws = sock;
  sock.onopen = () => {
    retry = 0;
    lastPong = Date.now();
    setConn(true);
    hello();
    pingT = setInterval(() => {
      if (sock.readyState !== 1) return;
      // A socket that survived a laptop sleep can look open while nothing gets through.
      if (Date.now() - lastPong > 65000) { connect(); return; }
      sock.send('ping');
    }, 25000);
  };
  sock.onmessage = (e) => {
    lastPong = Date.now();
    if (e.data === 'pong') return;
    let m;
    try { m = JSON.parse(e.data); } catch { return; }
    if (m.t === 'state') {
      offset = m.now - Date.now();
      const prev = state;
      state = m;
      adoptSelf();
      announce(prev, m);
      render();
    }
  };
  sock.onclose = () => {
    if (ws !== sock) return;
    clearInterval(pingT);
    setConn(false);
    reconnectT = setTimeout(connect, Math.min(10000, 400 * 2 ** retry++));
  };
}

function send(obj) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
}

function hello() {
  if (me.name) send({ t: 'hello', cid, name: me.name, observer: me.observer });
}

function setConn(live) {
  $('conn').classList.toggle('live', live);
  $('connmsg').textContent = live ? '' : 'Reconnecting';
}

/** Check the connection right away when the tab comes back or the network returns. */
function recheck() {
  if (!me.name) return;
  if (!ws || ws.readyState > 1) { connect(); return; }
  if (ws.readyState !== 1) return;
  const asked = Date.now();
  ws.send('ping');
  setTimeout(() => { if (lastPong < asked) connect(); }, 4000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) recheck(); });
window.addEventListener('online', recheck);

/** The server is the source of truth for your name and watching status, so all tabs agree. */
function adoptSelf() {
  const self = state.people.find((p) => p.id === state.you);
  if (!self || (self.name === me.name && self.observer === me.observer)) return;
  me.name = self.name;
  me.observer = self.observer;
  store.set('cd-name', me.name);
  store.set('cd-observer', me.observer ? '1' : '0');
  updateYou();
}

window.addEventListener('storage', (e) => {
  if (e.key !== 'cd-name' && e.key !== 'cd-observer') return;
  me.name = (store.get('cd-name') || '').slice(0, 24);
  me.observer = store.get('cd-observer') === '1';
  updateYou();
  render();
});

/* ---------- Hand ---------- */

const handEl = $('hand');
for (const v of DECK) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'hc';
  b.dataset.v = v;
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-label', v === 'cup' ? 'Coffee break' : v === '?' ? 'Not sure' : `Vote ${v}`);
  const ix = v === 'cup' ? '' : v;
  b.innerHTML = `<span class="ix tl" aria-hidden="true">${esc(ix)}</span>${face(v)}<span class="ix br" aria-hidden="true">${esc(ix)}</span>`;
  b.addEventListener('click', () => vote(v));
  handEl.appendChild(b);
}

function myself() {
  return state?.people.find((p) => p.id === state.you);
}

function vote(v) {
  if (!state || state.revealed || me.observer) return;
  const current = myself()?.v ?? null;
  send({ t: 'vote', v: current === v ? null : v });
}

/* ---------- Seat layout ---------- */

/** Points spaced evenly along an ellipse by arc length, starting at the bottom. */
function ellipse(rx, ry, n) {
  const N = 720;
  const pts = [];
  const len = [0];
  for (let i = 0; i <= N; i++) {
    const t = Math.PI / 2 + (i / N) * 2 * Math.PI;
    pts.push([rx * Math.cos(t), ry * Math.sin(t)]);
    if (i) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  }
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const target = (k / n) * len[N];
    while (len[j + 1] < target) j++;
    out.push(pts[j]);
  }
  return out;
}

/**
 * Fit n seats around the table: cards as large as the space allows, name tags
 * narrowed, then dropped to initials, until no two neighbours overlap.
 */
function fitSeats(n, w, h) {
  let cw = Math.max(26, Math.min(86, h * 0.125, w * 0.056));
  let tagW = Math.max(80, Math.min(150, w * 0.3));
  let compact = false;
  // The middle of the felt (round, label, buttons) needs this much room on each side.
  const centerHalf = Math.min(90, w * 0.22);
  for (let k = 0; k < 60; k++) {
    const tagH = Math.max(22, Math.min(30, cw * 0.42));
    const seatH = cw * 1.4 + 6 + tagH;
    const seatW = Math.max(cw, compact ? tagH + 6 : tagW);
    const rx = Math.max(30, w / 2 - seatW / 2 - 6);
    const ry = Math.max(30, h / 2 - seatH / 2 - 4);
    const pts = ellipse(rx, ry, n);
    let ok = true;
    for (let i = 0; i < n && n > 1 && ok; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % n];
      if (Math.abs(a[0] - b[0]) < seatW + 6 && Math.abs(a[1] - b[1]) < seatH + 4) ok = false;
    }
    if (rx - seatW / 2 < centerHalf) ok = false;
    if (ok) return { cw, tagW, compact, rx, ry, seatW, seatH, pts };
    const floor = compact ? 20 : 26;
    if (!compact && tagW > 80) tagW -= 10;
    else if (!compact) compact = true;
    else if (cw > floor) cw = Math.max(floor, cw * 0.9);
    else return { cw, tagW, compact, rx, ry, seatW, seatH, pts };
  }
  return null;
}

/* ---------- Render ---------- */

const seatEls = new Map();

function render() {
  if (!state) return;
  const s = state;
  // Watchers sit out, unless they played a card before switching and the cards are up.
  const players = s.people.filter((p) => !p.observer || (s.revealed && p.v));
  const watchers = s.people.filter((p) => !players.includes(p));
  const mine = myself();
  const myVote = mine?.v ?? null;
  const st = s.revealed ? summarize(players.filter((p) => p.v).map((p) => ({ v: p.v, name: p.name, id: p.id }))) : null;

  // Seats: you at the bottom, everyone else clockwise in name order.
  const ordered = [...players].sort((a, b) => (a.id === s.you ? -1 : b.id === s.you ? 1 : 0));
  const table = $('table');
  const fit = fitSeats(Math.max(ordered.length, 1), table.clientWidth, table.clientHeight);
  if (fit) {
    table.style.setProperty('--cw', `${fit.cw}px`);
    table.style.setProperty('--tagw', `${fit.tagW}px`);
    table.style.setProperty('--fx', `${Math.max(60, fit.rx * 0.87)}px`);
    table.style.setProperty('--fy', `${Math.max(60, fit.ry * 0.82)}px`);
    table.style.setProperty('--clear', `${Math.max(56, Math.min(fit.rx * 0.8, fit.rx - fit.seatW / 2 - 6))}px`);
    table.classList.toggle('compact', fit.compact);
  }
  const seen = new Set();
  ordered.forEach((p, i) => {
    let el = seatEls.get(p.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'seat';
      el.setAttribute('role', 'listitem');
      el.innerHTML = '<div class="pc empty" aria-hidden="true"><div class="pc-in"><div class="face back"></div><div class="face front"></div></div></div><div class="who" aria-hidden="true"><span class="av"></span><span class="nm"></span></div>';
      $('seats').appendChild(el);
      seatEls.set(p.id, el);
    }
    seen.add(p.id);
    const [x, y] = fit ? fit.pts[i] : [0, 0];
    el.style.left = `calc(50% + ${x}px)`;
    el.style.top = `calc(50% + ${y}px)`;
    const isMe = p.id === s.you;
    el.classList.toggle('me', isMe);
    el.querySelector('.av').textContent = initials(p.name);
    el.querySelector('.nm').textContent = isMe ? `${p.name} (you)` : p.name;
    el.title = p.name;
    const out = !!(st?.split && (p.id === st.lo.id || p.id === st.hi.id));
    el.setAttribute('aria-label', `${p.name}${isMe ? ' (you)' : ''}: ${s.revealed ? (p.v ? said(p.v) + (out ? ', outlier' : '') : 'no vote') : p.voted ? 'voted' : 'thinking'}`);
    const pc = el.querySelector('.pc');
    pc.style.setProperty('--i', String(i));
    const front = pc.querySelector('.front');
    const fv = s.revealed ? (p.v ?? '') : '';
    if (front.dataset.v !== fv) {
      front.dataset.v = fv;
      front.innerHTML = face(fv || null);
    }
    pc.classList.toggle('empty', !p.voted);
    pc.classList.toggle('thinking', !p.voted && !s.revealed);
    pc.classList.toggle('up', !!(s.revealed && p.v));
    pc.classList.toggle('out', out);
  });
  for (const [k, el] of seatEls) {
    if (!seen.has(k)) { el.remove(); seatEls.delete(k); }
  }

  // Center of the table
  $('round').textContent = `Round ${s.round}`;
  syncLabel();
  $('felt').classList.toggle('agree', !!st?.consensus);
  const seated = players.filter((p) => !p.observer);
  $('status').textContent = statusText(st, seated, watchers);
  $('go').innerHTML = s.revealed ? 'Next round<span class="kbd" aria-hidden="true">N</span>' : 'Reveal cards<span class="kbd" aria-hidden="true">R</span>';
  $('revote').hidden = !s.revealed;

  // Hand: cards stay focusable after the reveal so keyboard focus isn't thrown away.
  for (const b of handEl.children) {
    b.setAttribute('aria-pressed', String(b.dataset.v === myVote));
    b.setAttribute('aria-disabled', String(s.revealed));
  }
  handEl.hidden = me.observer;
  $('watching').hidden = !me.observer;

  $('auto').checked = s.autoReveal;
  renderSide(players, watchers, st);
}

function statusText(st, seated, watchers) {
  const s = state;
  if (s.revealed) {
    if (!st.count) return 'No numbers played';
    if (st.consensus) return `Consensus on ${st.mode}`;
    if (st.count === 1) return `One vote: ${st.mode}`;
    return `Spread ${st.lo.v} to ${st.hi.v}`;
  }
  if (!seated.length) return 'Nobody is seated yet';
  if (seated.length === 1 && !watchers.length) return 'Copy the invite to fill the table';
  return `${seated.filter((p) => p.voted).length} of ${seated.length} voted`;
}

/** Screen readers hear the reveal and each new round, not every vote. */
function announce(prev, s) {
  let msg = '';
  if (prev && !prev.revealed && s.revealed) {
    const cards = s.people.filter((p) => p.v);
    const st = summarize(cards.map((p) => ({ v: p.v, name: p.name })));
    msg = `Cards revealed. ${cards.map((p) => `${p.name} ${said(p.v)}`).join(', ')}.`;
    if (st.count) msg += ` Average ${fmt(st.avg)}, most common ${st.mode}.`;
    if (st.split) msg += ` ${st.lo.name} and ${st.hi.name} see this differently; hear from them first.`;
  } else if (prev && prev.round !== s.round) {
    msg = `Round ${s.round}. Cards are face down.`;
  }
  if (msg) $('announce').textContent = msg;
}

function renderSide(players, watchers, st) {
  const s = state;
  const side = $('side');
  const focused = document.activeElement?.closest?.('#side [data-act]')?.dataset.act;
  let h = '';
  if (!s.revealed) {
    const seated = players.filter((p) => !p.observer);
    h += '<section><h3>Votes</h3>';
    if (seated.length) {
      h += '<ul class="plist">';
      for (const p of seated) {
        h += `<li><span class="nm">${esc(p.name)}${p.id === s.you ? ' (you)' : ''}</span><span class="chk ${p.voted ? 'y">voted' : 'n">thinking'}</span></li>`;
      }
      h += '</ul><p class="note" style="margin-top:8px">Cards stay face down until someone reveals.</p>';
    } else {
      h += '<p class="note">Nobody is seated yet.</p>';
    }
    h += '</section>';
  } else if (!st.count) {
    h += '<section><h3>Results</h3><p class="prompt">Nobody played a number. Start the next round or vote again.</p></section>';
  } else {
    h += '<section><h3>Results</h3><div class="stats">'
      + `<div class="stat"><div class="l">Average</div><div class="v">${fmt(st.avg)}</div></div>`
      + `<div class="stat"><div class="l">Median</div><div class="v">${fmt(st.med)}</div></div>`
      + `<div class="stat"><div class="l">Agreement</div><div class="v">${Math.round(st.agree * 100)}%</div></div>`
      + `<div class="stat"><div class="l">Most common</div><div class="v">${esc(st.mode)}</div></div></div></section>`;
    const groups = new Map();
    for (const p of players) if (p.v) (groups.get(p.v) || groups.set(p.v, []).get(p.v)).push(p.name);
    const order = DECK.filter((v) => groups.has(v));
    const max = Math.max(...order.map((v) => groups.get(v).length));
    h += '<div class="hist">';
    for (const v of order) {
      const names = groups.get(v);
      h += `<div class="hrow${v === st.mode ? ' top' : ''}"><span class="val">${face(v)}</span><span class="barw"><span class="fill" style="width:${Math.max(20, (names.length / max) * 100)}%"></span><span class="names">${esc(names.join(', '))}</span></span></div>`;
    }
    h += '</div>';
    if (st.consensus) h += `<p class="prompt ok">Everyone played ${esc(st.mode)}. Record it and move on.</p>`;
    else if (st.split) h += `<p class="prompt"><b>${esc(st.lo.name)}</b> (${esc(st.lo.v)}) and <b>${esc(st.hi.name)}</b> (${esc(st.hi.v)}) see this differently. Hear from them first, then vote again.</p>`;
    else if (st.count > 1) h += `<p class="prompt ok">Close enough. Suggest ${esc(st.mode)} and confirm.</p>`;
  }
  if (watchers.length) {
    h += `<p class="note">Watching: ${watchers.map((w) => esc(w.name)).join(', ')}</p>`;
  }
  h += logHtml();
  h += `<div class="keys"><span>${KEYS.map((k) => `<span class="kbd">${k}</span>`).join(' ')} vote</span><span><span class="kbd">R</span> reveal</span><span><span class="kbd">N</span> next</span></div>`;
  side.innerHTML = h;
  // Rebuilding the panel must not throw away keyboard focus.
  if (focused) side.querySelector(`[data-act="${focused}"]`)?.focus();
}

const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
function dayName(ts) {
  const d = new Date(ts);
  if (d.toDateString() === new Date().toDateString()) return 'Today';
  return dayFmt.format(d);
}

let clearArmed = false;
function logHtml() {
  const log = state.log;
  if (!log.length) return '<section class="log"><h3>Round log</h3><p class="note">Each finished round lands here with its most common vote.</p></section>';
  let h = `<section class="log"><h3>Round log<span class="acts"><button type="button" data-act="copy">Copy</button><button type="button" data-act="clear"${clearArmed ? ' class="danger"' : ''}>${clearArmed ? 'Clear for everyone?' : 'Clear'}</button></span></h3>`;
  let lastDay = null;
  for (const l of [...log].reverse()) {
    const day = dayName(l.at);
    if (day !== lastDay) { h += `<div class="day">${esc(day)}</div>`; lastDay = day; }
    h += `<div class="lg${l.split ? ' split' : ''}"${l.split ? ' title="The vote was split"' : ''}><span class="n">Round ${l.n}</span><span class="lb">${esc(l.label)}</span><span class="est">${face(l.est)}</span>${l.split ? '<span class="sr"> (split vote)</span>' : ''}</div>`;
  }
  return `${h}</section>`;
}

/* ---------- Label ---------- */

let labelT = null;
let labelDirty = false;
let labelRound = null;
const labelEl = $('label');

/** Show the shared label, except while you are typing; a new round always replaces it. */
function syncLabel() {
  const newRound = labelRound !== state.round;
  if (newRound) {
    clearTimeout(labelT);
    labelDirty = false;
    labelRound = state.round;
  }
  if ((newRound || !labelDirty) && labelEl.value !== state.label) labelEl.value = state.label;
}

labelEl.addEventListener('input', () => {
  labelDirty = true;
  clearTimeout(labelT);
  labelT = setTimeout(() => { labelDirty = false; send({ t: 'label', text: labelEl.value }); }, 350);
});
labelEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === 'Escape') labelEl.blur(); });
labelEl.addEventListener('blur', () => {
  clearTimeout(labelT);
  if (labelDirty) send({ t: 'label', text: labelEl.value });
  labelDirty = false;
  if (state && labelEl.value !== state.label) labelEl.value = state.label;
});

/* ---------- Actions ---------- */

function reveal() { if (state && !state.revealed) send({ t: 'reveal' }); }
function next() { if (state?.revealed) send({ t: 'next' }); }

$('go').addEventListener('click', () => (state?.revealed ? next() : reveal()));
$('revote').addEventListener('click', () => send({ t: 'revote' }));
$('auto').addEventListener('change', (e) => send({ t: 'auto', on: e.target.checked }));

$('side').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-act]');
  if (!b || !state) return;
  if (b.dataset.act === 'copy') {
    // Copy the most recent day's rounds, oldest first.
    const last = state.log[state.log.length - 1];
    const day = new Date(last.at).toDateString();
    const lines = state.log.filter((l) => new Date(l.at).toDateString() === day)
      .map((l) => `Round ${l.n}: ${l.est === 'cup' ? 'coffee' : l.est}${l.label ? ` (${l.label})` : ''}`);
    copy(lines.join('\n'), 'Round log copied');
  } else if (b.dataset.act === 'clear') {
    if (clearArmed) {
      clearArmed = false;
      send({ t: 'clearlog' });
    } else {
      clearArmed = true;
      render();
      setTimeout(() => { if (clearArmed) { clearArmed = false; render(); } }, 4000);
    }
  }
});

$('invite').addEventListener('click', () => copy(link, 'Invite link copied'));

async function copy(text, done) {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Copy was blocked. Select the address bar instead.');
  }
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.t);
  toast.t = setTimeout(() => t.classList.remove('show'), 2000);
}

/** Shortcuts are off only while typing text, not after clicking a checkbox or button. */
function typing(el) {
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'reset'].includes(el.type);
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
  if (typing(e.target) || $('join').open) return;
  const k = e.key.toLowerCase();
  if (k === 'r') reveal();
  else if (k === 'n') next();
  else if (KEYS.includes(e.key)) vote(e.key);
});

/* ---------- Timer ---------- */

setInterval(() => {
  if (!state) return;
  const end = state.revealedAt ?? Date.now() + offset;
  const secs = Math.max(0, Math.floor((end - state.startedAt) / 1000));
  $('clock').textContent = `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}, 500);

/* ---------- Joining ---------- */

function updateYou() {
  $('youname').textContent = me.name || 'Join';
  $('youav').textContent = me.name ? initials(me.name) : '+';
  $('you').title = me.name ? 'Change your name or watch instead of voting' : 'Join the table';
}

function openJoin(first) {
  $('joinname').value = me.name;
  $('joinobs').checked = me.observer;
  $('joincancel').hidden = first;
  $('join').showModal();
  $('joinname').focus();
}

$('joinform').addEventListener('submit', (e) => {
  const name = $('joinname').value.replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) { e.preventDefault(); return; }
  me.name = name;
  me.observer = $('joinobs').checked;
  store.set('cd-name', me.name);
  store.set('cd-observer', me.observer ? '1' : '0');
  updateYou();
  if (!ws || ws.readyState > 1) connect();
  else hello();
  render();
});
$('join').addEventListener('cancel', (e) => { if (!me.name) e.preventDefault(); });
$('join').addEventListener('close', () => $('you').focus());
$('joincancel').addEventListener('click', () => $('join').close());
$('you').addEventListener('click', () => openJoin(false));
$('sit').addEventListener('click', () => {
  me.observer = false;
  store.set('cd-observer', '0');
  hello();
  render();
});

new ResizeObserver(() => render()).observe($('table'));

updateYou();
if (me.name) connect();
else openJoin(true);
