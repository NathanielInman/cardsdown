import { DurableObject } from 'cloudflare:workers';
import { DECK, summarize } from '../public/logic.js';

/**
 * Who sits in a seat. `cid` is the browser's private id: it is never sent to
 * anyone, so nobody can claim another person's seat or read their hidden vote.
 * `pid` is the public id other people see.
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
  ip: string;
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
}

const DAY = 24 * 3600 * 1000;
/** Rooms nobody has touched for this long are deleted by the alarm. */
const IDLE_MS = 90 * DAY;
/** A gap this long starts a new session: round numbers restart at 1. */
const SESSION_GAP_MS = 6 * 3600 * 1000;
/** lastActive alone is written back at most this often. */
const ACTIVE_WRITE_MS = 10 * 60 * 1000;
const MAX_SOCKETS = 100;
/** A whole office can share one address, so this only stops one machine filling a room. */
const MAX_PER_IP = 40;
/** A socket that hasn't said hello by then is closed when the room needs the space. */
const JOIN_WINDOW_MS = 10_000;
/** Per socket: a steady 10 messages a second, bursts of 30; far past that it is closed. */
const RATE = 10;
const BURST = 30;
const MAX_LOG = 300;
const CID = /^[A-Za-z0-9-]{8,64}$/;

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
  };
}

/** Strip control and invisible formatting characters (zero-width, bidi overrides), collapse spaces, trim. */
export function clean(v: unknown, max: number): string {
  if (typeof v !== 'string') return '';
  return v
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

export class Room extends DurableObject<Env> {
  private s!: RoomState;
  private savedActive = 0;
  private alarmAt: number | null | undefined;
  private buckets = new WeakMap<WebSocket, { tokens: number; at: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Keep-alive pings are answered without waking a hibernating room.
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.s = (await ctx.storage.get<RoomState>('s')) ?? fresh(Date.now());
      this.savedActive = this.s.lastActive;
    });
  }

  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a WebSocket upgrade', { status: 426 });
    }
    const now = Date.now();
    const ip = req.headers.get('CF-Connecting-IP') ?? '';
    this.sweep(now);
    const open = this.ctx.getWebSockets();
    if (open.length >= MAX_SOCKETS) return new Response('This room is full', { status: 429 });
    if (ip && open.filter((w) => this.conn(w)?.ip === ip).length >= MAX_PER_IP) {
      return new Response('Too many connections from your network', { status: 429 });
    }
    const pair = new WebSocketPair();
    this.ctx.acceptWebSocket(pair[1]);
    pair[1].serializeAttachment({ ip, joinBy: now + JOIN_WINDOW_MS } satisfies Conn);
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    if (typeof raw !== 'string' || raw.length > 2000) return;
    const now = Date.now();
    if (!this.allow(ws, now)) return;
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
    let seatsChanged = false;

    if (now - s.lastActive > SESSION_GAP_MS) this.newSession(now);
    s.lastActive = now;

    if (m.t === 'hello') {
      const cid = typeof m.cid === 'string' && CID.test(m.cid) ? m.cid : null;
      const name = clean(m.name, 24);
      if (!cid || !name) return;
      if (c.seat && c.seat.cid !== cid) return; // a socket keeps the identity it joined with
      if (!c.seat && now > c.joinBy) {
        ws.close(1008, 'join timeout');
        return;
      }
      // Every tab of the same browser shares one seat and one public id.
      const sibling = this.seats().find((p) => p.cid === cid);
      const seat: Seat = { cid, pid: sibling?.pid ?? c.seat?.pid ?? crypto.randomUUID().slice(0, 12), name, observer: m.observer === true };
      for (const w of this.ctx.getWebSockets()) {
        const a = w === ws ? c : this.conn(w);
        if (a && (w === ws || a.seat?.cid === cid)) {
          a.seat = seat;
          w.serializeAttachment(a);
        }
      }
      // Watching from now on takes your card back, unless the cards are already up.
      if (seat.observer && !s.revealed) delete s.votes[cid];
      seatsChanged = true;
    } else {
      const seat = c.seat;
      if (!seat) return;
      switch (m.t) {
        case 'vote': {
          if (s.revealed || seat.observer) return;
          if (m.v === null) delete s.votes[seat.cid];
          else if (typeof m.v === 'string' && DECK.includes(m.v)) s.votes[seat.cid] = m.v;
          else return;
          break;
        }
        case 'reveal':
          if (s.revealed) return;
          this.reveal(now);
          break;
        case 'next':
          if (!s.revealed) return;
          this.logRound(now);
          Object.assign(s, { round: s.round + 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {} });
          break;
        case 'revote':
          Object.assign(s, { revealed: false, startedAt: now, revealedAt: null, votes: {} });
          break;
        case 'label':
          s.label = clean(m.text, 80);
          break;
        case 'auto':
          s.autoReveal = m.on === true;
          break;
        case 'clearlog':
          s.log = [];
          break;
        default:
          return;
      }
    }

    this.maybeAutoReveal(now);
    this.dropStrayVotes();
    const changed = this.snapshot() !== before;
    await this.persist(changed, now);
    if (changed || seatsChanged) this.broadcast();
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
    if (this.ctx.getWebSockets().length > 0 || now - this.s.lastActive < IDLE_MS) {
      // In use: look again later, never in the past (that would fire in a loop).
      const at = Math.max(this.s.lastActive + IDLE_MS, now + DAY);
      await this.ctx.storage.setAlarm(at);
      this.alarmAt = at;
      return;
    }
    await this.ctx.storage.deleteAll();
    this.s = fresh(now);
    this.savedActive = now;
    this.alarmAt = null;
  }

  /* ---------- Room rules ---------- */

  /** Someone left: their seat goes, and the cards flip if everyone still seated has voted. */
  private async left(ws: WebSocket) {
    if (!this.conn(ws)?.seat) return;
    const now = Date.now();
    const before = this.snapshot();
    this.maybeAutoReveal(now, ws);
    const changed = this.snapshot() !== before;
    await this.persist(changed, now);
    this.broadcast(ws);
  }

  private reveal(now: number) {
    this.s.revealed = true;
    this.s.revealedAt = now;
  }

  /** With auto-reveal on, flip the cards once every seated player has voted. */
  private maybeAutoReveal(now: number, exclude?: WebSocket) {
    if (!this.s.autoReveal || this.s.revealed) return;
    const players = this.seats(exclude).filter((p) => !p.observer);
    if (players.length && players.every((p) => this.s.votes[p.cid])) this.reveal(now);
  }

  /** The cards on the table right now: votes of people still in the room. */
  private tableVotes(exclude?: WebSocket): { v: string }[] {
    return this.seats(exclude)
      .filter((p) => this.s.votes[p.cid])
      .map((p) => ({ v: this.s.votes[p.cid] }));
  }

  /** Record a revealed round exactly as the table showed it. */
  private logRound(now: number) {
    const votes = this.tableVotes();
    if (!votes.length) return;
    const sum = summarize(votes);
    const s = this.s;
    s.log.push({ n: s.round, label: s.label, est: sum.mode ?? '?', split: !!sum.split, at: now });
    if (s.log.length > MAX_LOG) s.log.splice(0, s.log.length - MAX_LOG);
  }

  /** First activity after a long gap: log the round that was left revealed, then start at round 1. */
  private newSession(now: number) {
    if (this.s.revealed) this.logRound(now);
    Object.assign(this.s, { round: 1, revealed: false, startedAt: now, revealedAt: null, label: '', votes: {} });
  }

  /** Votes only matter while their owner is in the room; keep the map from growing. */
  private dropStrayVotes() {
    const votes = this.s.votes;
    if (Object.keys(votes).length <= MAX_SOCKETS) return;
    const here = new Set(this.seats().map((p) => p.cid));
    for (const k of Object.keys(votes)) if (!here.has(k)) delete votes[k];
  }

  /* ---------- Plumbing ---------- */

  private conn(w: WebSocket): Conn | null {
    return w.deserializeAttachment() as Conn | null;
  }

  /** Token bucket per socket. Returns false to drop a message; closes a socket that keeps flooding. */
  private allow(ws: WebSocket, now: number): boolean {
    const b = this.buckets.get(ws) ?? { tokens: BURST, at: now };
    b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * RATE);
    b.at = now;
    b.tokens -= 1;
    this.buckets.set(ws, b);
    if (b.tokens < -BURST) {
      try {
        ws.close(1008, 'too many messages');
      } catch {
        // already closed
      }
      return false;
    }
    return b.tokens >= 0;
  }

  /** Close sockets that connected but never joined, so strangers can't hold a room full. */
  private sweep(now: number) {
    for (const w of this.ctx.getWebSockets()) {
      const c = this.conn(w);
      if (c && !c.seat && c.joinBy < now) {
        try {
          w.close(1008, 'join timeout');
        } catch {
          // already closed
        }
      }
    }
  }

  private snapshot(): string {
    return JSON.stringify({ ...this.s, lastActive: 0 });
  }

  /** Write only when something changed (or lastActive is getting stale), and move the alarm rarely. */
  private async persist(changed: boolean, now: number) {
    if (!changed && now - this.savedActive < ACTIVE_WRITE_MS) return;
    await this.ctx.storage.put('s', this.s);
    this.savedActive = this.s.lastActive;
    if (this.alarmAt === undefined) this.alarmAt = await this.ctx.storage.getAlarm();
    if (this.alarmAt === null || this.alarmAt < now + IDLE_MS - DAY) {
      const at = now + IDLE_MS;
      await this.ctx.storage.setAlarm(at);
      this.alarmAt = at;
    }
  }

  private open(exclude?: WebSocket): WebSocket[] {
    return this.ctx.getWebSockets().filter((w) => w !== exclude && w.readyState === WebSocket.OPEN);
  }

  /** Unique seats from open sockets, sorted by name so the table order is stable. */
  private seats(exclude?: WebSocket): Seat[] {
    const by = new Map<string, Seat>();
    for (const w of this.open(exclude)) {
      const seat = this.conn(w)?.seat;
      if (seat) by.set(seat.cid, seat);
    }
    return [...by.values()].sort((a, b) => a.name.localeCompare(b.name) || a.pid.localeCompare(b.pid));
  }

  /** Send each seated socket its own view: other people's cards stay hidden until the reveal. */
  private broadcast(exclude?: WebSocket) {
    const s = this.s;
    const seats = this.seats(exclude);
    const now = Date.now();
    for (const w of this.open(exclude)) {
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
        people: seats.map((p) => ({
          id: p.pid,
          name: p.name,
          observer: p.observer,
          voted: !!s.votes[p.cid],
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
