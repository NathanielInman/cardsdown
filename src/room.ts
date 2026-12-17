import { DurableObject } from 'cloudflare:workers';
import { DECK, summarize } from '../public/logic.js';

/**
 * Who sits in a seat. `cid` is the browser's private id: it is never sent to
 * anyone, so nobody can claim another person's seat or read their hidden vote.
 * `pid` is the public id other people see; it stays the same across reconnects.
 */
interface Seat {
  cid: string;
  pid: string;
  name: string;
  observer: boolean;
}

/** Kept on each socket so it survives hibernation. `seat` is set by `hello`. */
interface Conn {
  seat?: Seat;
  /** The caller's network: an IPv4 address, or an IPv6 /64. */
  net: string;
  at: number;
  joinBy: number;
}

interface LogEntry {
  n: number;
  label: string;
  est: string;
  split: boolean;
  at: number;
}

interface RoomState {
  round: number;
  revealed: boolean;
  startedAt: number;
  revealedAt: number | null;
  label: string;
  autoReveal: boolean;
  votes: Record<string, string>;
  log: LogEntry[];
  lastActive: number;
  /** Public seat ids by private id, so a reconnect keeps the same seat. */
  pids: Record<string, { pid: string; seen: number }>;
  /** The revealed round as the table last showed it, logged even if everyone has left. */
  pending: LogEntry | null;
  /** The log as it was before the last Clear, restorable for UNDO_MS. */
  undo: { log: LogEntry[]; at: number } | null;
  /** Who did the last thing that changes the room for everyone. */
  note: { text: string; at: number } | null;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
/** Rooms nobody has touched for this long are deleted by the alarm. */
const IDLE_MS = 90 * DAY;
/** A gap this long starts a new session: round numbers restart at 1. Overridable for tests. */
const SESSION_GAP_MS = 6 * 60 * MINUTE;
/**
 * A seat whose sockets have sent nothing, not even a keep-alive ping, for this long shows as
 * "may be away". Background tabs can ping only about once a minute, so this sits well past that.
 * Overridable for tests.
 */
const AWAY_MS = 90 * SECOND;
/** A socket quiet for this long is treated as gone and its seat dropped. Overridable for tests. */
const STALE_MS = 3 * MINUTE;
/**
 * While anyone is seated, an alarm wakes the room when a seat is due to turn quiet or be dropped,
 * never sooner than this after the last one. Pings keep moving healthy seats' times out, so a busy
 * room is checked about once a minute; each alarm is a billed row write.
 */
const CHECK_FLOOR_MS = 5 * SECOND;
/**
 * A room writes at most this often. Reveals, new rounds and log changes skip the wait when
 * the last write is older than this, but never write faster: anyone in a room can repeat them,
 * and Workers Free shares 100,000 row writes a day across every room.
 */
const SAVE_DELAY_MS = 2 * SECOND;
/** lastActive alone is written back at most this often. */
const ACTIVE_WRITE_MS = 10 * MINUTE;
const UNDO_MS = 10 * MINUTE;
const MAX_SOCKETS = 100;
/** A whole office can share one address, so this only stops one network filling a room. */
const MAX_PER_NET = 40;
/** When the room is full, a network holding more than this many sockets gives one up. */
const CROWDED_NET = 10;
/**
 * A seat whose connection closes stays at the table this long: a reconnecting tab closes its old
 * socket before the new one says hello, and the seat must not blink out or let the cards flip in that gap.
 */
const REJOIN_GRACE_MS = 5 * SECOND;
/** A socket that hasn't said hello by then is closed. */
const JOIN_WINDOW_MS = 10 * SECOND;
/** Per socket: a steady 10 messages a second, bursts of 30; far past that it is closed. */
const RATE = 10;
const BURST = 30;
const MAX_LOG = 300;
const MAX_PIDS = 500;
const CID = /^[A-Za-z0-9-]{8,64}$/;
/** Characters that draw as nothing but aren't format characters (Hangul fillers, braille blank, grapheme joiner). */
const BLANKS = /[ᅟᅠㅤﾠ⠀͏]/g;

function fresh(now: number): RoomState {
  return {
    round: 1,
    revealed: false,
    startedAt: now,
    revealedAt: null,
    label: '',
    autoReveal: false,
    votes: {},
    log: [],
    lastActive: now,
    pids: {},
    pending: null,
    undo: null,
    note: null,
  };
}

/** Strip control and invisible formatting characters (zero-width, bidi overrides), collapse spaces, trim. */
export function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(BLANKS, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** A display name: cleaned, without a fake "(you)", and with at least one visible letter, digit or symbol. */
export function cleanName(v: unknown): string {
  const name = clean(v, 40)
    .replace(/\(\s*you\s*\)/giu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
  return /[\p{L}\p{N}\p{S}]/u.test(name) ? name : '';
}

/** IPv4 as is; IPv6 cut to its /64, since one home connection holds a whole /64. */
export function networkOf(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head, tail = ''] = ip.split('::');
  const a = head ? head.split(':') : [];
  const b = tail ? tail.split(':') : [];
  const full = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return full.slice(0, 4).map((x) => x.toLowerCase().replace(/^0+(?=.)/, '')).join(':') + '::/64';
}

export class Room extends DurableObject<Env> {
  private s!: RoomState;
  private savedActive = 0;
  private alarmAt: number | null | undefined;
  private saveT: ReturnType<typeof setTimeout> | null = null;
  private dirty = false;
  private lastFlush = 0;
  private buckets = new WeakMap<WebSocket, { tokens: number; at: number }>();
  private seen = new WeakMap<WebSocket, number>();
  private closing = new WeakSet<WebSocket>();
  private lastAwayKey = '';
  /** Seats whose connection just closed, by private id, kept at the table until `until`. */
  private held = new Map<string, { seat: Seat; until: number }>();
  private gapMs: number;
  private staleMs: number;
  private awayMs: number;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Only `wrangler dev --var` sets these, to test the timeouts quickly.
    const vars = env as unknown as Record<string, string | undefined>;
    this.gapMs = Number(vars.SESSION_GAP_MS) || SESSION_GAP_MS;
    this.staleMs = Number(vars.STALE_MS) || STALE_MS;
    this.awayMs = Number(vars.AWAY_MS) || AWAY_MS;
    // Keep-alive pings are answered without waking a hibernating room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      this.s = { ...fresh(now), ...((await ctx.storage.get<RoomState>('s')) ?? {}) };
      this.savedActive = this.s.lastActive;
    });
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const now = Date.now();
    const net = networkOf(req.headers.get('CF-Connecting-IP') ?? '');
    this.reap(now);
    const live = this.live();
    if (live.length >= MAX_SOCKETS && !this.evict(live)) {
      return new Response('This room is full', { status: 429 });
    }
    if (net && live.filter((w) => this.conn(w)?.net === net).length >= MAX_PER_NET) {
      return new Response('Too many connections from your network', { status: 429 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ net, at: now, joinBy: now + JOIN_WINDOW_MS } satisfies Conn);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const now = Date.now();
    // Count every frame, binary and oversized ones included, before looking at it.
    if (!this.allow(ws, now)) return;
    if (typeof raw !== 'string') return this.drop(ws, 1003, 'text only');
    if (raw.length > 2000) return this.drop(ws, 1009, 'message too big');
    this.seen.set(ws, now);
    let m: Record<string, unknown>;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    const c = this.conn(ws);
    if (!c) return;

    const s = this.s;
    const before = this.snapshot();
    const logBefore = s.log.length;
    let seatsChanged = this.reap(now);
    let urgent = false;
    if (now - s.lastActive > this.gapMs) {
      this.newSession(now);
      urgent = true;
    }
    s.lastActive = now;

    const result = this.apply(ws, c, m, now);
    seatsChanged ||= result.seats;
    urgent ||= result.urgent;

    this.maybeAutoReveal(now);
    this.refreshPending(now);
    this.dropStrayVotes();
    const changed = this.snapshot() !== before;
    await this.save(changed, now, urgent || s.log.length !== logBefore);
    if (changed || seatsChanged) this.broadcast();
    await this.armCheck(now);
  }

  async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code, 'bye');
    } catch {
      // already closed
    }
    await this.left(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.left(ws);
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    this.alarmAt = null; // it just fired
    const before = this.snapshot();
    const seatGone = this.reap(now);
    const occupied = this.live().some((w) => this.conn(w)?.seat);
    if (occupied) {
      // Someone is seated: drop dead seats, show quiet ones, and look again soon.
      this.maybeAutoReveal(now);
      this.refreshPending(now);
      const changed = this.snapshot() !== before;
      await this.save(changed, now, changed);
      const awayKey = this.awayKey(now);
      if (changed || seatGone || awayKey !== this.lastAwayKey || awayKey) this.broadcast();
      await this.armCheck(now);
      return;
    }
    if (now - this.s.lastActive < IDLE_MS) {
      if (seatGone) this.broadcast();
      const at = this.s.lastActive + IDLE_MS;
      await this.ctx.storage.setAlarm(at);
      this.alarmAt = at;
      return;
    }
    for (const w of this.ctx.getWebSockets()) this.drop(w, 1001, 'room closed');
    if (this.saveT) clearTimeout(this.saveT);
    this.saveT = null;
    this.dirty = false;
    await this.ctx.storage.deleteAll();
    this.s = fresh(now);
    this.savedActive = now;
    this.alarmAt = null;
  }

  /* ---------- Messages ---------- */

  /** Apply one message. Never returns early past the caller's save and broadcast. */
  private apply(ws: WebSocket, c: Conn, m: Record<string, unknown>, now: number): { seats: boolean; urgent: boolean } {
    const s = this.s;
    const none = { seats: false, urgent: false };

    if (m.t === 'hello') {
      const cid = typeof m.cid === 'string' && CID.test(m.cid) ? m.cid : null;
      if (!cid) return none;
      if (c.seat && c.seat.cid !== cid) return none; // a socket keeps the identity it joined with
      if (!c.seat && now > c.joinBy) {
        this.drop(ws, 1008, 'join timeout');
        return none;
      }
      const name = this.uniqueName(cleanName(m.name), cid);
      if (!name) return none;
      const known = s.pids[cid];
      const pid = known?.pid ?? crypto.randomUUID().slice(0, 12);
      s.pids[cid] = { pid, seen: now };
      this.prunePids();
      const seat: Seat = { cid, pid, name, observer: m.observer === true };
      // Every tab of the same browser shares one seat.
      for (const w of this.ctx.getWebSockets()) {
        const a = w === ws ? c : this.conn(w);
        if (a && (w === ws || a.seat?.cid === cid)) {
          a.seat = seat;
          w.serializeAttachment(a);
        }
      }
      // Watching from now on takes your card back, unless the cards are already up.
      if (seat.observer && !s.revealed) delete s.votes[cid];
      return { seats: true, urgent: false };
    }

    const seat = c.seat;
    if (!seat) return none;
    switch (m.t) {
      case 'vote':
        if (s.revealed || seat.observer) break;
        if (m.v === null) delete s.votes[seat.cid];
        else if (typeof m.v === 'string' && DECK.includes(m.v)) s.votes[seat.cid] = m.v;
        break;
      case 'reveal':
        if (s.revealed) break;
        this.reveal(now);
        s.note = { text: `${seat.name} revealed the cards`, at: now };
        return { seats: false, urgent: true };
      case 'next':
        if (!s.revealed) break;
        this.logRound(now);
        Object.assign(s, { round: s.round + 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {}, pending: null });
        return { seats: false, urgent: true };
      case 'revote':
        // Only after a reveal: before it, this would wipe everyone's hidden votes.
        if (!s.revealed) break;
        Object.assign(s, { revealed: false, startedAt: now, revealedAt: null, votes: {}, pending: null });
        s.note = { text: `${seat.name} started the vote again`, at: now };
        return { seats: false, urgent: true };
      case 'label':
        s.label = clean(m.text, 80);
        break;
      case 'relabel': {
        // Round numbers repeat across sessions and an undone Clear, so the time it was logged picks the round.
        const entry = s.log.find((l) => l.n === m.n && l.at === m.at);
        const text = clean(m.text, 80);
        if (!entry || entry.label === text) break;
        entry.label = text;
        s.note = { text: text ? `${seat.name} labeled Round ${entry.n}` : `${seat.name} removed the label from Round ${entry.n}`, at: now };
        return { seats: false, urgent: true };
      }
      case 'auto': {
        const on = m.on === true;
        if (on !== s.autoReveal) s.note = { text: `${seat.name} turned auto-reveal ${on ? 'on' : 'off'}`, at: now };
        s.autoReveal = on;
        break;
      }
      case 'clearlog':
        if (!s.log.length) break;
        s.undo = { log: s.log, at: now };
        s.log = [];
        s.note = { text: `${seat.name} cleared the round log`, at: now };
        return { seats: false, urgent: true };
      case 'undoclear':
        if (!s.undo || now - s.undo.at > UNDO_MS) break;
        s.log = [...s.undo.log, ...s.log].slice(-MAX_LOG);
        s.undo = null;
        s.note = { text: `${seat.name} restored the round log`, at: now };
        return { seats: false, urgent: true };
    }
    return none;
  }

  /* ---------- Room rules ---------- */

  /**
   * Someone left: their seat goes, and the cards flip if everyone still seated has voted.
   * A seat whose own connection closed is held for a few seconds, in case they are reconnecting.
   */
  private async left(ws: WebSocket) {
    const ours = this.closing.has(ws);
    this.closing.add(ws);
    const seat = this.conn(ws)?.seat;
    if (!seat) return;
    const now = Date.now();
    const before = this.snapshot();
    if (!ours && !this.seats(ws).some((p) => p.cid === seat.cid)) {
      this.held.set(seat.cid, { seat, until: now + REJOIN_GRACE_MS });
      setTimeout(() => void this.heldOver(), REJOIN_GRACE_MS + 50);
    }
    this.maybeAutoReveal(now, ws);
    this.refreshPending(now, ws);
    const changed = this.snapshot() !== before;
    const empty = !this.live(ws).some((w) => this.conn(w)?.seat);
    await this.save(changed, now, empty);
    this.broadcast(ws);
  }

  private reveal(now: number) {
    this.s.revealed = true;
    this.s.revealedAt = now;
  }

  /** A held seat's owner didn't come back: their seat goes now. */
  private async heldOver() {
    const now = Date.now();
    for (const [cid, h] of this.held) if (h.until <= now) this.held.delete(cid);
    const before = this.snapshot();
    this.maybeAutoReveal(now);
    this.refreshPending(now);
    const changed = this.snapshot() !== before;
    await this.save(changed, now, changed);
    this.broadcast();
  }

  /** With auto-reveal on, flip the cards once every seated player has voted. */
  private maybeAutoReveal(now: number, exclude?: WebSocket) {
    if (!this.s.autoReveal || this.s.revealed) return;
    const players = this.seats(exclude).filter((p) => !p.observer);
    if (players.length && players.every((p) => this.s.votes[p.cid])) this.reveal(now);
  }

  /** When each seat's sockets were last heard from, by private id. Held seats aren't listed. */
  private heard(exclude?: WebSocket): Map<string, number> {
    const by = new Map<string, number>();
    for (const w of this.live(exclude)) {
      const cid = this.conn(w)?.seat?.cid;
      if (cid) by.set(cid, Math.max(by.get(cid) ?? 0, this.lastSeen(w)));
    }
    return by;
  }

  /** Seats quiet long enough to show as "may be away", as a comparable key ('' when none). */
  private awayKey(now: number): string {
    return [...this.heard()].filter(([, at]) => now - at > this.awayMs).map(([cid]) => cid).sort().join(',');
  }

  /**
   * While anyone is seated, make sure an alarm comes by the time a seat would turn quiet or be
   * dropped (pings don't wake the room, so nothing else notices). Never moves an alarm later.
   */
  private async armCheck(now: number) {
    let next = Infinity;
    for (const w of this.live()) {
      if (!this.conn(w)?.seat) continue;
      const last = this.lastSeen(w);
      next = Math.min(next, now - last < this.awayMs ? last + this.awayMs : last + this.staleMs);
    }
    if (next === Infinity) return;
    const at = Math.max(next + 50, now + Math.min(CHECK_FLOOR_MS, this.awayMs / 2));
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt !== null && this.alarmAt > now && this.alarmAt <= at) return;
    await this.ctx.storage.setAlarm(at);
    this.alarmAt = at;
  }

  /** The log entry for the cards on the table right now, or null if the table is empty. */
  private tableEntry(now: number, exclude?: WebSocket): LogEntry | null {
    const votes = this.seats(exclude)
      .filter((p) => this.s.votes[p.cid])
      .map((p) => ({ v: this.s.votes[p.cid] }));
    if (!votes.length) return null;
    const sum = summarize(votes);
    const s = this.s;
    return { n: s.round, label: s.label, est: sum.suggest ?? '?', split: !!sum.split, at: s.revealedAt ?? now };
  }

  /** While the cards are up, remember the table so the round is logged even if everyone leaves. */
  private refreshPending(now: number, exclude?: WebSocket) {
    if (!this.s.revealed) return;
    const entry = this.tableEntry(now, exclude);
    if (entry) this.s.pending = entry;
    else if (this.s.pending) this.s.pending.label = this.s.label;
  }

  /** Record a revealed round exactly as the table showed it. */
  private logRound(now: number) {
    const s = this.s;
    const entry = this.tableEntry(now) ?? s.pending;
    s.pending = null;
    if (!entry) return;
    s.log.push(entry);
    if (s.log.length > MAX_LOG) s.log.splice(0, s.log.length - MAX_LOG);
  }

  /** First activity after a long gap: log the round left revealed, then start at round 1. */
  private newSession(now: number) {
    if (this.s.revealed) this.logRound(now);
    Object.assign(this.s, { round: 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {}, pending: null, note: null });
  }

  /** Votes only matter while their owner is in the room; keep the map from growing. */
  private dropStrayVotes() {
    const votes = this.s.votes;
    if (Object.keys(votes).length <= MAX_SOCKETS) return;
    const here = new Set(this.seats().map((p) => p.cid));
    for (const k of Object.keys(votes)) if (!here.has(k)) delete votes[k];
  }

  /** Two people can't share a name, so "Ana" joining a table that has an Ana becomes "Ana 2". */
  private uniqueName(name: string, cid: string): string {
    if (!name) return '';
    const taken = new Set(this.seats().filter((p) => p.cid !== cid).map((p) => p.name.toLowerCase()));
    if (!taken.has(name.toLowerCase())) return name;
    for (let i = 2; i < 100; i++) {
      const suffix = ` ${i}`;
      const candidate = name.slice(0, 24 - suffix.length).trimEnd() + suffix;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return '';
  }

  private prunePids() {
    const entries = Object.entries(this.s.pids);
    if (entries.length <= MAX_PIDS) return;
    const here = new Set(this.seats().map((p) => p.cid));
    entries
      .filter(([cid]) => !here.has(cid))
      .sort((a, b) => a[1].seen - b[1].seen)
      .slice(0, entries.length - MAX_PIDS)
      .forEach(([cid]) => delete this.s.pids[cid]);
  }

  /* ---------- Connections ---------- */

  private conn(w: WebSocket): Conn | null {
    return w.deserializeAttachment() as Conn | null;
  }

  private drop(w: WebSocket, code: number, reason: string) {
    this.closing.add(w);
    try {
      w.close(code, reason);
    } catch {
      // already closed
    }
  }

  /** Token bucket per socket. Returns false to drop a frame; closes a socket that keeps flooding. */
  private allow(ws: WebSocket, now: number): boolean {
    const b = this.buckets.get(ws) ?? { tokens: BURST, at: now };
    b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * RATE);
    b.at = now;
    b.tokens -= 1;
    this.buckets.set(ws, b);
    if (b.tokens < -BURST) {
      this.drop(ws, 1008, 'too many messages');
      return false;
    }
    return b.tokens >= 0;
  }

  /** When the socket last showed signs of life: a message, a keep-alive ping, or connecting. */
  private lastSeen(w: WebSocket): number {
    const ping = this.ctx.getWebSocketAutoResponseTimestamp(w)?.getTime() ?? 0;
    return Math.max(this.seen.get(w) ?? 0, ping, this.conn(w)?.at ?? 0);
  }

  /**
   * Close sockets that never joined within their window, and seats whose
   * connection went silent (a laptop that slept). Returns true if a seat went.
   */
  private reap(now: number): boolean {
    let seatGone = false;
    for (const w of this.ctx.getWebSockets()) {
      if (this.closing.has(w)) continue;
      const c = this.conn(w);
      if (!c) continue;
      if (!c.seat && c.joinBy < now) this.drop(w, 1008, 'join timeout');
      else if (c.seat && now - this.lastSeen(w) > this.staleMs) {
        this.drop(w, 1001, 'connection went quiet');
        seatGone = true;
      }
    }
    return seatGone;
  }

  /**
   * The room is full: if one network holds more than its share, close one of its
   * sockets (a watcher or someone who hasn't voted, oldest first) to make room.
   */
  private evict(live: WebSocket[]): boolean {
    const byNet = new Map<string, WebSocket[]>();
    for (const w of live) {
      const net = this.conn(w)?.net ?? '';
      byNet.set(net, [...(byNet.get(net) ?? []), w]);
    }
    const [, crowd = []] = [...byNet.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
    if (crowd.length <= CROWDED_NET) return false;
    const rank = (w: WebSocket) => {
      const seat = this.conn(w)?.seat;
      if (!seat) return 0;
      if (seat.observer) return 1;
      return this.s.votes[seat.cid] ? 3 : 2;
    };
    const victim = [...crowd].sort((a, b) => rank(a) - rank(b) || (this.conn(a)?.at ?? 0) - (this.conn(b)?.at ?? 0))[0];
    if (rank(victim) >= 3) return false;
    this.drop(victim, 1008, 'room full');
    return true;
  }

  private snapshot(): string {
    return JSON.stringify({ ...this.s, lastActive: 0 });
  }

  /**
   * Batch writes: a change is saved within SAVE_DELAY_MS, important ones at once
   * unless the room has just written, and lastActive alone at most every ACTIVE_WRITE_MS. The alarm moves at most daily.
   */
  private async save(changed: boolean, now: number, urgent = false) {
    if (changed) this.dirty = true;
    if (urgent && this.dirty && now - this.lastFlush >= SAVE_DELAY_MS) return this.flush();
    if (!this.dirty && now - this.savedActive >= ACTIVE_WRITE_MS) {
      this.dirty = true;
      return this.flush();
    }
    if (this.dirty && !this.saveT) {
      this.saveT = setTimeout(() => {
        this.saveT = null;
        void this.flush();
      }, SAVE_DELAY_MS);
    }
  }

  private async flush() {
    if (this.saveT) clearTimeout(this.saveT);
    this.saveT = null;
    if (!this.dirty) return;
    this.dirty = false;
    const now = Date.now();
    this.lastFlush = now;
    await this.ctx.storage.put('s', this.s);
    this.savedActive = this.s.lastActive;
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    // The idle alarm only goes in when no alarm is set; a busy room's check alarm re-arms itself.
    if (this.alarmAt === null) {
      const at = now + IDLE_MS;
      await this.ctx.storage.setAlarm(at);
      this.alarmAt = at;
    }
  }

  /** Open sockets we haven't closed ourselves. */
  private live(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => w !== exclude && !this.closing.has(w) && w.readyState === WebSocket.OPEN);
  }

  /** Unique seats from live sockets plus held ones, sorted by name so the table order is stable. */
  private seats(exclude?: WebSocket): Seat[] {
    const by = new Map<string, Seat>();
    for (const w of this.live(exclude)) {
      const seat = this.conn(w)?.seat;
      if (seat) by.set(seat.cid, seat);
    }
    const now = Date.now();
    for (const [cid, h] of this.held) {
      if (by.has(cid)) this.held.delete(cid); // back already
      else if (h.until > now) by.set(cid, h.seat);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.pid.localeCompare(b.pid));
  }

  /** Send each seated socket its own view: other people's cards stay hidden until the reveal. */
  private broadcast(exclude?: WebSocket) {
    const s = this.s;
    const seats = this.seats(exclude);
    const now = Date.now();
    const heard = this.heard(exclude);
    this.lastAwayKey = this.awayKey(now);
    for (const w of this.live(exclude)) {
      const me = this.conn(w)?.seat;
      if (!me) continue; // only people who joined see the room
      const view = {
        t: 'state',
        now,
        you: me.pid,
        round: s.round,
        revealed: s.revealed,
        startedAt: s.startedAt,
        revealedAt: s.revealedAt,
        label: s.label,
        autoReveal: s.autoReveal,
        note: s.note && now - s.note.at < 30 * MINUTE ? s.note : null,
        canUndo: !!s.undo && now - s.undo.at < UNDO_MS,
        people: seats.map((p) => ({
          id: p.pid,
          name: p.name,
          observer: p.observer,
          voted: !!s.votes[p.cid],
          // Server time this seat was last heard from, once that's long enough ago to look away.
          away: p.cid !== me.cid && now - (heard.get(p.cid) ?? now) > this.awayMs ? heard.get(p.cid) : null,
          v: s.revealed || p.cid === me.cid ? (s.votes[p.cid] ?? null) : null,
        })),
        log: s.log.slice(-60),
      };
      try {
        w.send(JSON.stringify(view));
      } catch {
        // socket went away mid-broadcast
      }
    }
  }
}
