// Fake ESP32 bridge: turns STM32 lines into Firebase writes for the dashboard.
// It is a test sender and a reference for the Arduino version. It has not run on a board.
import { LineReader } from '../src/data/link.ts';
import type { LinkMessage } from '../src/data/link.ts';

export const LINK_TIMEOUT_MS = 2000;
export const BUSY_MS = 500;
export const QUIET_MS = 2000;
export const MAX_QUEUED = 32;
export const MAX_BACKOFF_MS = 30000;

export type EventType = 'status' | 'link_lost' | 'link_restored' | 'stm32_restart';
/** One PUT. The path is relative to devices/<device ID>. */
export type Write = { path: string; body: Record<string, unknown> };
type Queued = { count: number; type: EventType; created: number; dropped: number; message?: LinkMessage };

const serverTime = { '.sv': 'timestamp' };
const status = ({ seq, up, alarm, reason, door, radar, armed }: LinkMessage) =>
  ({ seq, up, alarm, reason, door, radar, ...(armed === undefined ? {} : { armed }) });

/** Every `now` is in ms from a clock that never goes backwards or wraps. */
export class Bridge {
  readonly reader = new LineReader();
  /** Messages the STM32 numbered that never arrived. */
  missed = 0;
  private readonly boot: string;
  private link: 'live' | 'stale' = 'stale';
  private last?: LinkMessage;
  private heardAt = 0;
  private readonly queue: Queued[] = [];
  private count = 0;
  private urgent = true;
  private stateAt = 0;
  private sending: 'state' | 'event' | null = null;
  private eventTurn = false;
  private failures = 0;
  private retryAt = 0;

  /** `boot` is a new random ID each time the ESP32 starts. */
  constructor(boot: string) { this.boot = boot; }

  receive(chunk: Uint8Array, now: number) {
    this.checkLink(now);
    for (const message of this.reader.push(chunk)) this.accept(message, now);
  }

  /** The next write to send, or null if one is being sent, a retry is waiting, or nothing is due. */
  next(now: number): Write | null {
    this.checkLink(now);
    if (this.sending || now < this.retryAt) return null;
    const stateDue = this.urgent || now - this.stateAt >= (this.isBusy() ? BUSY_MS : QUIET_MS);
    const event = this.queue[0];
    // A new change sends its status first. An event already waiting then gets the next turn.
    if (event && (this.eventTurn || !stateDue)) {
      this.sending = 'event';
      this.eventTurn = false;
      return {
        path: `events/${this.boot}-${event.count}`,
        body: {
          v: 1, type: event.type, boot: this.boot, ...(event.message ? status(event.message) : {}),
          ...(event.dropped ? { dropped: event.dropped } : {}), ageMs: Math.round(now - event.created), at: serverTime,
        },
      };
    }
    if (!stateDue) return null;
    this.sending = 'state';
    this.eventTurn = !!event;
    this.urgent = false;
    this.stateAt = now;
    // Built when it is sent, so a slow request is always followed by the newest status.
    return { path: 'state', body: { v: 1, boot: this.boot, link: this.link, ...this.latest(), at: serverTime } };
  }

  /** Reports how the write from next() ended. */
  done(ok: boolean, now: number) {
    const sent = this.sending;
    this.sending = null;
    if (ok) {
      this.failures = 0;
      if (sent === 'event') this.queue.shift();
      return;
    }
    if (sent === 'state') this.urgent = true;
    this.retryAt = now + Math.min(MAX_BACKOFF_MS, 1000 * 2 ** this.failures++);
  }

  private isBusy() {
    return this.link === 'live' && !!this.last && (this.last.alarm !== 'normal' || !!this.last.t?.length);
  }

  private latest() {
    if (!this.last) return {};
    const { t } = this.last;
    if (!t) return status(this.last);
    const targets = Object.fromEntries(t.map(([slot, x, y, s]) => [`T${slot}`, { x, y, s }]));
    return { ...status(this.last), n: t.length, ...(t.length ? { t: targets } : {}) };
  }

  private checkLink(now: number) {
    if (this.link === 'stale' || now - this.heardAt < LINK_TIMEOUT_MS) return;
    this.link = 'stale';
    this.urgent = true;
    this.add('link_lost', now);
  }

  private accept(message: LinkMessage, now: number) {
    const { last } = this;
    const restarted = !!last && message.up < last.up;
    if (last && !restarted) {
      const step = (message.seq - last.seq) >>> 0;
      if (step > 1 && step < 0x80000000) this.missed += step - 1;
    }
    if (this.link === 'stale') {
      this.link = 'live';
      this.urgent = true;
      // The first line after the ESP32 starts does not restore a lost link.
      if (last) this.add('link_restored', now);
    }
    if (restarted) this.add('stm32_restart', now, message);
    // The first line is also recorded, so an ESP32 restart cannot hide an alarm that is already on.
    if (!last || (['alarm', 'reason', 'door', 'radar'] as const).some((key) => message[key] !== last[key])) {
      this.urgent = true;
      this.add('status', now, message);
    }
    this.last = message;
    this.heardAt = now;
  }

  private add(type: EventType, now: number, message?: LinkMessage) {
    this.queue.push({ count: ++this.count, type, created: now, dropped: 0, message });
    if (this.queue.length <= MAX_QUEUED) return;
    // Keep the event being sent, because it may already be stored. The event after the gap carries the count.
    const index = this.sending === 'event' ? 1 : 0;
    const [lost] = this.queue.splice(index, 1);
    this.queue[index].dropped += lost.dropped + 1;
  }
}
