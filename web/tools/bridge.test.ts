import { describe, expect, it } from 'vitest';
import { formatLine } from '../src/data/link.ts';
import type { LinkMessage } from '../src/data/link.ts';
import { Bridge, MAX_QUEUED } from './bridge.ts';
import type { Write } from './bridge.ts';

const base: LinkMessage = { v: 1, seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', t: [] };
const doorOpen = { alarm: 'critical', reason: 'door_open', door: 'open' } as const;
const at = { '.sv': 'timestamp' };

/** Sends STM32 messages to a bridge and answers its writes. */
class Bench {
  readonly bridge = new Bridge('a1b2c3d4');
  now = 0;
  message = base;
  /** A null `t` sends a message without `t`. */
  say(change: Omit<Partial<LinkMessage>, 't'> & { t?: LinkMessage['t'] | null } = {}, after = 0) {
    this.now += after;
    const { t, ...rest } = { ...this.message, seq: this.message.seq + 1, up: this.message.up + after, ...change };
    this.message = t ? { ...rest, t } : rest;
    this.bridge.receive(new TextEncoder().encode(formatLine(this.message) + '\n'), this.now);
  }
  /** Sends everything that is due now, and returns it. */
  flush(ok = true) {
    const sent: Write[] = [];
    for (let write = this.bridge.next(this.now); write; write = this.bridge.next(this.now)) {
      sent.push(write);
      this.bridge.done(ok, this.now);
    }
    return sent;
  }
}
const events = (writes: Write[]) => writes.filter((write) => write.path !== 'state');
const states = (writes: Write[]) => writes.filter((write) => write.path === 'state');

describe('fake ESP32 bridge: status', () => {
  it('writes only its own fields until the STM32 sends a valid line', () => {
    const bench = new Bench();
    expect(bench.flush()).toEqual([{ path: 'state', body: { v: 1, boot: 'a1b2c3d4', link: 'stale', at } }]);
    bench.now = 1999;
    expect(bench.flush()).toEqual([]);
    bench.now = 2000;
    expect(bench.flush()).toHaveLength(1);
    bench.bridge.receive(new TextEncoder().encode('{"v":1}*0000\n'), 3000);
    expect(bench.bridge.reader.rejected).toBe(1);
    bench.now = 60000;
    // There was never a link to lose.
    expect(bench.flush()).toEqual([{ path: 'state', body: { v: 1, boot: 'a1b2c3d4', link: 'stale', at } }]);
  });
  it('writes the expected database record', () => {
    const bench = new Bench();
    bench.say({ seq: 1042, up: 521337, alarm: 'warning', reason: 'movement', t: [[1, -420, 1875, -12], [3, 960, 2640, 8]] });
    const shared = { v: 1, boot: 'a1b2c3d4', seq: 1042, up: 521337, alarm: 'warning', reason: 'movement', door: 'closed', radar: 'live', at };
    expect(bench.flush()).toEqual([
      { path: 'state', body: { ...shared, link: 'live', n: 2, t: { T1: { x: -420, y: 1875, s: -12 }, T3: { x: 960, y: 2640, s: 8 } } } },
      { path: 'events/a1b2c3d4-1', body: { ...shared, type: 'status', ageMs: 0 } },
    ]);
  });
  it('writes n = 0 for nobody, and leaves n out when the radar is down', () => {
    const bench = new Bench();
    bench.say();
    expect(states(bench.flush())[0].body).toMatchObject({ n: 0, radar: 'live' });
    bench.say({ alarm: 'unknown', reason: 'radar_stale', radar: 'stale', t: null });
    const [down] = states(bench.flush());
    expect(down.body).toMatchObject({ radar: 'stale', alarm: 'unknown' });
    expect(down.body).not.toHaveProperty('n');
    expect(down.body).not.toHaveProperty('t');
    bench.say(doorOpen);
    expect(states(bench.flush())[0].body).toMatchObject({ ...doorOpen, radar: 'stale' });
  });
  it('passes armed on only when the STM32 sends it', () => {
    const bench = new Bench();
    bench.say();
    for (const write of bench.flush()) expect(write.body).not.toHaveProperty('armed');
    bench.say({ ...doorOpen, armed: false });
    for (const write of bench.flush()) expect(write.body.armed).toBe(false);
  });
  it('updates every 2 s when quiet, twice a second when busy, and at once on a change', () => {
    const bench = new Bench();
    const count = (change: Partial<LinkMessage>) => {
      bench.say(change, 500);
      bench.flush();
      let writes = 0;
      for (let i = 0; i < 20; i++) { bench.say({}, 500); writes += states(bench.flush()).length; }
      return writes;
    };
    expect(count({})).toBe(5);
    expect(count({ t: [[1, 100, 200, 0]] })).toBe(20);
    expect(count({ t: [], ...doorOpen })).toBe(20);
    expect(count({ alarm: 'normal', reason: 'clear', door: 'closed' })).toBe(5);
    bench.say(doorOpen, 10);
    expect(bench.flush().map((write) => write.path.split('/')[0])).toEqual(['state', 'events']);
  });
  it('follows a slow request with only the newest status', () => {
    const bench = new Bench();
    bench.say({ t: [[1, 100, 1000, 0]] });
    expect(bench.bridge.next(0)!.path).toBe('state');
    for (let y = 1100; y <= 2000; y += 100) {
      bench.say({ t: [[1, 100, y, 0]] }, 500);
      expect(bench.bridge.next(bench.now)).toBeNull();
    }
    bench.bridge.done(true, bench.now);
    const after = states(bench.flush());
    expect(after).toHaveLength(1);
    expect(after[0].body.t).toEqual({ T1: { x: 100, y: 2000, s: 0 } });
  });
});

describe('fake ESP32 bridge: link and restarts', () => {
  it('marks the link stale after 2 s, keeps the last values and keeps writing', () => {
    const bench = new Bench();
    bench.say(doorOpen);
    bench.flush();
    bench.now = 1999;
    expect(events(bench.flush())).toEqual([]);
    bench.now = 2000;
    const lost = bench.flush();
    expect(states(lost)[0].body).toMatchObject({ link: 'stale', ...doorOpen });
    expect(events(lost)).toEqual([{ path: 'events/a1b2c3d4-2', body: { v: 1, type: 'link_lost', boot: 'a1b2c3d4', ageMs: 0, at } }]);
    bench.now = 4000;
    expect(bench.flush().map((write) => write.path)).toEqual(['state']);
    bench.say({}, 100);
    const back = bench.flush();
    expect(states(back)[0].body.link).toBe('live');
    expect(events(back).map((write) => write.body)).toEqual([{ v: 1, type: 'link_restored', boot: 'a1b2c3d4', ageMs: 0, at }]);
  });
  it('records a gap even if it is only noticed when the next line arrives', () => {
    const bench = new Bench();
    bench.say();
    bench.flush();
    bench.say({}, 10000);
    expect(events(bench.flush()).map((write) => write.body.type)).toEqual(['link_lost', 'link_restored']);
  });
  it('does not let invalid lines keep the link live', () => {
    const bench = new Bench();
    bench.say();
    for (let now = 500; now <= 2000; now += 500) bench.bridge.receive(new TextEncoder().encode('noise\n'), now);
    bench.now = 2000;
    expect(states(bench.flush())[0].body.link).toBe('stale');
  });
  it('records an STM32 restart when its uptime goes backwards, then any change', () => {
    const bench = new Bench();
    bench.say({ up: 900000, seq: 5000 });
    bench.flush();
    bench.say({ up: 300, seq: 0, ...doorOpen }, 500);
    const writes = events(bench.flush());
    expect(writes.map((write) => write.body.type)).toEqual(['stm32_restart', 'status']);
    expect(writes[0].body).toMatchObject({ up: 300, seq: 0, ...doorOpen });
    expect(bench.bridge.missed).toBe(0);
  });
  it('counts lost lines, including when seq wraps', () => {
    const bench = new Bench();
    for (const seq of [10, 11, 15, 15]) bench.say({ seq }, 100);
    expect(bench.bridge.missed).toBe(3);
    bench.say({ seq: 4294967294 }, 100);
    expect(bench.bridge.missed).toBe(3);
    bench.say({ seq: 1 }, 100);
    expect(bench.bridge.missed).toBe(5);
  });
  it('records an alarm that was already on when the ESP32 started', () => {
    const bench = new Bench();
    bench.say(doorOpen);
    expect(events(bench.flush())[0].body).toMatchObject({ type: 'status', ...doorOpen });
  });
});

describe('fake ESP32 bridge: outages', () => {
  it('waits 1, 2, 4 ... up to 30 s between attempts, and starts again after a success', () => {
    const bench = new Bench();
    const waits: number[] = [];
    let previous = 0;
    for (let now = 0; waits.length < 7; now += 100) {
      if (!bench.bridge.next(now)) continue;
      bench.bridge.done(false, now);
      if (now) waits.push(now - previous);
      previous = now;
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    bench.now = previous + 30000;
    expect(bench.flush()).toHaveLength(1);
    bench.now += 2000;
    expect(bench.flush(false)).toHaveLength(1);
    bench.now += 999;
    expect(bench.flush()).toEqual([]);
    bench.now += 1;
    expect(bench.flush()).toHaveLength(1);
  });
  it('retries an event with the same key and contents, changing only its age', () => {
    const bench = new Bench();
    bench.flush();
    bench.say(doorOpen, 100);
    const tries: { now: number; write: Write }[] = [];
    for (; tries.length < 3; bench.now += 50) {
      if (bench.now % 500 === 0) bench.say({});
      const write = bench.bridge.next(bench.now);
      if (!write) continue;
      if (write.path !== 'state') tries.push({ now: bench.now, write });
      bench.bridge.done(write.path === 'state', bench.now);
    }
    for (const { now, write } of tries) {
      expect(write).toEqual({ ...tries[0].write, body: { ...tries[0].write.body, ageMs: now - 100 } });
    }
    expect(new Set(tries.map((item) => item.write.body.ageMs)).size).toBe(3);
  });
  it('keeps 32 events, drops the oldest, and counts the loss on the event after the gap', () => {
    const bench = new Bench();
    for (let i = 0; i < 40; i++) bench.say(i % 2 ? doorOpen : { alarm: 'normal', reason: 'clear', door: 'closed' }, 100);
    const sent = events(bench.flush());
    expect(sent).toHaveLength(MAX_QUEUED);
    expect(sent.map((write) => write.path)).toEqual(Array.from({ length: 32 }, (_, i) => `events/a1b2c3d4-${i + 9}`));
    expect(sent.map((write) => write.body.dropped ?? 0)).toEqual([8, ...Array(31).fill(0)]);
    expect(sent.at(-1)!.body.ageMs).toBe(0);
    expect(sent[0].body.ageMs).toBe(3100);
  });
  it('never drops the event being sent', () => {
    const bench = new Bench();
    bench.flush();
    bench.say(doorOpen, 100);
    expect(bench.bridge.next(bench.now)!.path).toBe('state');
    bench.bridge.done(true, bench.now);
    expect(bench.bridge.next(bench.now)!.path).toBe('events/a1b2c3d4-1');
    for (let i = 0; i < 33; i++) bench.say(i % 2 ? doorOpen : { alarm: 'normal', reason: 'clear', door: 'closed' }, 100);
    bench.bridge.done(true, bench.now);
    const sent = events(bench.flush());
    expect(sent).toHaveLength(31);
    expect(sent[0]).toMatchObject({ path: 'events/a1b2c3d4-4', body: { dropped: 2 } });
  });
  it('lets status and queued events take turns, so neither waits for the other to finish', () => {
    const bench = new Bench();
    for (let i = 0; i < 6; i++) bench.say(i % 2 ? doorOpen : { alarm: 'normal', reason: 'clear', door: 'closed' }, 100);
    const order: string[] = [];
    // Each request takes 600 ms, longer than the busy update rate.
    while (order.length < 8) {
      order.push(bench.bridge.next(bench.now)!.path.split('/')[0]);
      bench.say({}, 600);
      bench.bridge.done(true, bench.now);
    }
    expect(order).toEqual(['state', 'events', 'state', 'events', 'state', 'events', 'state', 'events']);
  });
  it('keeps records within the database size limits', () => {
    const bench = new Bench();
    const worst = { seq: 4294967295, up: 4294967295, alarm: 'critical', reason: 'restricted_depth', armed: false } as const;
    bench.say({ ...worst, t: [1, 2, 3].map((slot) => [slot, -32768, -32768, -32768]) as LinkMessage['t'] });
    const [state] = states(bench.flush());
    expect(JSON.stringify({ ...state.body, at: 1764590400000 }).length).toBeLessThanOrEqual(315);
  });
});
