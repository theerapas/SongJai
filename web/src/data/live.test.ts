import { describe, expect, it, vi } from 'vitest';
import { Bridge } from '../../tools/bridge.ts';
import type { Write } from '../../tools/bridge.ts';
import { readEvent, readState, toAlerts, toTelemetry } from './cloud.ts';
import { formatLine } from './link.ts';
import type { LinkMessage } from './link.ts';
import { createLiveSource, loadLater } from './live.ts';
import type { LiveClient, LiveHandlers } from './live.ts';
import { feedStatus } from './model.ts';
import type { DashboardState } from './model.ts';
import { createSource } from './session.ts';

const base: LinkMessage = { v: 1, seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', t: [] };
const doorOpen = { alarm: 'critical', reason: 'door_open', door: 'open' } as const;
const stateRecord = { v: 1, boot: 'a1', link: 'live', seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', n: 0, at: 5000 };
const eventRecord = { v: 1, type: 'status', boot: 'a1', seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', ageMs: 0, at: 5000 };
const without = (record: object, ...keys: string[]) => Object.fromEntries(Object.entries(record).filter(([key]) => !keys.includes(key)));

/** Stands in for Firebase. It cannot test the security rules or the real connection. */
class Bench {
  /** Firebase's clock. The boards and the viewer have their own. */
  serverNow = 1764590400000;
  viewerOffset = 3600000;
  state: unknown = null;
  events: Record<string, unknown> = {};
  handlers?: LiveHandlers;
  shown!: DashboardState;
  bridge = new Bridge('a1b2c3d4');
  message = base;
  signIn = vi.fn(async () => {});
  signOut = vi.fn(async () => {});
  source = createLiveSource({
    device: 'songjai-test', signIn: this.signIn, signOut: this.signOut,
    subscribe: (handlers) => { this.handlers = handlers; return () => { this.handlers = undefined; }; },
  });
  leave = this.source.subscribe((state) => { this.shown = state; });
  get boardNow() { return this.serverNow - 1764590400000; }
  get feed() { return feedStatus(this.shown, this.serverNow - this.viewerOffset + this.shown.clockOffsetMs!); }

  online(account = 'viewer@example.com') {
    this.handlers!.account(account);
    this.handlers!.clockOffset(this.viewerOffset);
    this.handlers!.connected(true);
    this.handlers!.state(this.state);
    this.handlers!.events(this.events);
  }
  put({ path, body }: Write) {
    const record = { ...body, at: this.serverNow };
    if (path === 'state') { this.state = record; this.handlers?.state(record); }
    else { this.events = { ...this.events, [path.slice('events/'.length)]: record }; this.handlers?.events(this.events); }
  }
  flush(ok = true) {
    for (let write = this.bridge.next(this.boardNow); write; write = this.bridge.next(this.boardNow)) {
      if (ok) this.put(write);
      this.bridge.done(ok, this.boardNow);
    }
  }
  say(change: Partial<LinkMessage> = {}, after = 100) {
    this.serverNow += after;
    this.message = { ...this.message, seq: this.message.seq + 1, up: this.message.up + after, ...change };
    if (this.message.radar === 'stale') delete this.message.t;
    this.bridge.receive(new TextEncoder().encode(formatLine(this.message) + '\n'), this.boardNow);
    this.flush();
  }
  wait(ms: number) { this.serverNow += ms; this.flush(); }
}

describe('from STM32 bytes to the dashboard', () => {
  it('shows positions in metres, under the device ID', () => {
    const bench = new Bench();
    bench.online();
    bench.say({ alarm: 'warning', reason: 'movement', t: [[1, -420, 1875, -12], [3, 960, 2640, 8]] });
    expect(bench.feed).toBe('online');
    expect(bench.shown).toMatchObject({ device: 'songjai-test', scenario: null, telemetry: { alarm: 'warning', door: 'closed', armed: null, radarValid: true } });
    expect(bench.shown.telemetry.targets).toEqual([
      { id: 'T01', x: -0.42, y: 1.875, speed: -0.12, trail: [{ x: -0.42, y: 1.875 }] },
      { id: 'T03', x: 0.96, y: 2.64, speed: 0.08, trail: [{ x: 0.96, y: 2.64 }] },
    ]);
    expect(bench.shown.events[0]).toMatchObject({ id: 'a1b2c3d4-1', level: 'warning', title: 'Movement detected', at: bench.serverNow });
  });
  it('keeps nobody detected apart from a broken radar, and still shows an open door', () => {
    const bench = new Bench();
    bench.online();
    bench.say();
    expect(bench.shown.telemetry).toMatchObject({ radarValid: true, targets: [], alarm: 'normal' });
    bench.say({ alarm: 'unknown', reason: 'radar_stale', radar: 'stale' });
    expect(bench.shown.telemetry).toMatchObject({ radarValid: false, targets: [], alarm: 'unknown' });
    bench.say(doorOpen);
    expect(bench.feed).toBe('online');
    expect(bench.shown.telemetry).toMatchObject({ radarValid: false, alarm: 'critical', door: 'open' });
    expect(bench.shown.events[0]).toMatchObject({ title: 'Door open', level: 'critical', detail: 'Door open. Radar not responding. Armed state unknown.' });
  });
  it('goes stale when the STM32 is unplugged, even though the ESP32 keeps writing', () => {
    const bench = new Bench();
    bench.online();
    bench.say(doorOpen);
    for (let i = 0; i < 10; i++) bench.wait(1000);
    expect(bench.serverNow - bench.shown.telemetry.emittedAt).toBeLessThan(5000);
    expect(bench.feed).toBe('stale');
    expect(bench.shown.telemetry.alarm).toBe('critical');
    expect(bench.shown.events[0]).toMatchObject({ title: 'STM32 link lost', level: 'unknown' });
    bench.say();
    expect(bench.feed).toBe('online');
    expect(bench.shown.events[0]).toMatchObject({ title: 'STM32 link restored', level: 'unknown' });
  });
  it('goes stale at 5 s when the ESP32 stops, and offline when Firebase disconnects', () => {
    const bench = new Bench();
    bench.online();
    bench.say();
    bench.serverNow += 4999;
    expect(bench.feed).toBe('online');
    bench.serverNow += 1;
    expect(bench.feed).toBe('stale');
    bench.handlers!.connected(false);
    expect(bench.feed).toBe('offline');
    expect(bench.shown.telemetry.alarm).toBe('normal');
    expect(bench.shown.device).toBe('songjai-test');
  });
  it('shows a delayed alert at the time it happened, after the newer status', () => {
    const bench = new Bench();
    bench.online();
    bench.say();
    const opened = bench.serverNow + 100;
    const { flush } = bench;
    bench.flush = () => flush.call(bench, false);
    bench.say(doorOpen);
    bench.say({ alarm: 'normal', reason: 'clear', door: 'closed' }, 1000);
    for (let i = 0; i < 60; i++) bench.say({}, 500);
    expect(bench.shown.events).toHaveLength(1);
    expect(bench.feed).toBe('stale');
    bench.flush = flush;
    for (let i = 0; i < 80; i++) bench.say({}, 500);
    expect(bench.feed).toBe('online');
    expect(bench.shown.events.map((event) => event.title)).toEqual(['No movement detected, door closed', 'Door open', 'No movement detected, door closed']);
    expect(bench.shown.events[1].at).toBe(opened);
  });
  it('shows unknown until the STM32 sends something', () => {
    const bench = new Bench();
    expect(bench.feed).toBe('offline');
    bench.online();
    const unknown = { alarm: 'unknown', door: 'unknown', armed: null, radarValid: false, targets: [] };
    expect(bench.shown.telemetry).toMatchObject({ ...unknown, emittedAt: 0 });
    expect(bench.feed).toBe('stale');
    bench.flush();
    expect(bench.shown.telemetry).toMatchObject({ ...unknown, emittedAt: bench.serverNow });
    expect(bench.feed).toBe('stale');
  });
});

describe('live source', () => {
  it('is offline until it knows Firebase time, because the age would be a guess', () => {
    const bench = new Bench();
    bench.handlers!.connected(true);
    bench.say();
    expect(bench.feed).toBe('offline');
    bench.handlers!.clockOffset(Number.NaN);
    expect(bench.feed).toBe('offline');
    bench.handlers!.clockOffset(bench.viewerOffset);
    expect(bench.feed).toBe('online');
  });
  it('keeps the last valid status when a bad one arrives, says so, and lets it go stale', () => {
    const bench = new Bench();
    bench.online();
    bench.say();
    expect(bench.shown).not.toHaveProperty('notice');
    bench.handlers!.state({ ...stateRecord, door: 'ajar', at: bench.serverNow + 4000 });
    expect(bench.shown.notice).toContain('invalid');
    expect(bench.shown.telemetry).toMatchObject({ door: 'closed', emittedAt: bench.serverNow });
    bench.serverNow += 5000;
    expect(bench.feed).toBe('stale');
    bench.say();
    expect(bench.shown).not.toHaveProperty('notice');
  });
  it('goes offline and says why when reading stops, and clears everything if access was refused', () => {
    const bench = new Bench();
    bench.online();
    bench.say(doorOpen);
    bench.handlers!.failed('Reading stopped.');
    expect(bench.feed).toBe('offline');
    expect(bench.shown).toMatchObject({ notice: 'Reading stopped.', telemetry: { alarm: 'critical' } });
    bench.handlers!.failed('Access refused.', true);
    expect(bench.feed).toBe('offline');
    expect(bench.shown).toMatchObject({
      account: 'viewer@example.com', notice: 'Access refused.', events: [], telemetry: { alarm: 'unknown', door: 'unknown', emittedAt: 0 },
    });
  });
  it('shares one connection, and cannot look current after reopening until it reconnects', () => {
    const bench = new Bench();
    bench.online();
    bench.say(doorOpen);
    const first = bench.handlers;
    const leaveSecond = bench.source.subscribe(() => {});
    expect(bench.handlers).toBe(first);
    bench.leave();
    bench.leave();
    expect(bench.handlers).toBe(first);
    leaveSecond();
    expect(bench.handlers).toBeUndefined();
    bench.source.subscribe((state) => { bench.shown = state; });
    expect(bench.feed).toBe('offline');
    expect(bench.shown.telemetry.alarm).toBe('critical');
    bench.online();
    expect(bench.feed).toBe('online');
  });
  it('clears everything when the account changes, but not when the same one comes back', () => {
    const bench = new Bench();
    expect(bench.shown.account).toBeUndefined();
    bench.online();
    bench.say(doorOpen);
    bench.handlers!.state({ ...stateRecord, v: 2 });
    bench.handlers!.events({ ...bench.events, bad: 1 });
    bench.handlers!.failed('Reading stopped.');
    bench.handlers!.account('viewer@example.com');
    expect(bench.shown).toMatchObject({ account: 'viewer@example.com', telemetry: { alarm: 'critical', door: 'open' } });
    expect(bench.shown.events).toHaveLength(1);
    expect(bench.shown.notice).toContain('Reading stopped.');
    for (const next of [null, 'other@example.com']) {
      bench.online();
      bench.say(doorOpen);
      bench.handlers!.account(next);
      expect(bench.shown).toMatchObject({ account: next, events: [], transportConnected: false, linkStale: true, clockOffsetMs: 0 });
      expect(bench.shown.telemetry).toMatchObject({ alarm: 'unknown', door: 'unknown', radarValid: false, targets: [], emittedAt: 0 });
      expect(bench.shown).not.toHaveProperty('notice');
      expect(bench.feed).toBe('offline');
    }
  });
  it('clears the old readings if the account changed while nothing was watching', () => {
    const bench = new Bench();
    bench.online();
    bench.say(doorOpen);
    bench.leave();
    bench.source.subscribe((state) => { bench.shown = state; });
    bench.handlers!.account(null);
    expect(bench.shown).toMatchObject({ account: null, events: [], telemetry: { alarm: 'unknown', door: 'unknown' } });
  });
  it('passes sign-in and sign-out to the connection', async () => {
    const bench = new Bench();
    bench.signIn.mockRejectedValueOnce(new Error('The email or password is incorrect.'));
    await expect(bench.source.signIn('a@example.com', 'x')).rejects.toThrow('incorrect');
    await bench.source.signOut();
    expect(bench.signIn).toHaveBeenCalledWith('a@example.com', 'x');
    expect(bench.signOut).toHaveBeenCalledOnce();
  });
  it('is chosen by its setting, has no controls, and is never replaced by the simulation', async () => {
    const live = createSource('firebase', {});
    expect(live.kind).toBe('live');
    expect(live).not.toHaveProperty('setScenario');
    expect(live).not.toHaveProperty('setPaused');
    let shown!: DashboardState;
    const leave = live.subscribe((state) => { shown = state; });
    const unknown = { device: 'songjai-1', transportConnected: false, telemetry: { version: 'cloud-v1', alarm: 'unknown', door: 'unknown' } };
    expect(shown).toMatchObject(unknown);
    await vi.waitFor(() => expect(shown.notice).toBeDefined());
    expect(shown).toMatchObject(unknown);
    expect(shown.notice).toContain('VITE_FIREBASE_API_KEY, VITE_FIREBASE_APP_ID, VITE_FIREBASE_PROJECT_ID, VITE_FIREBASE_DATABASE_URL');
    leave();
    expect(createSource(undefined).kind).toBe('local');
    expect(createSource('local').kind).toBe('local');
    expect(createSource('gateway').kind).toBe('gateway');
    expect(() => createSource('firebse')).toThrow('firebse');
  });
  it.each(['../viewers', 'songjai-1/events', 'other', 'songjai-'])('refuses the device ID %s', async (device) => {
    let shown!: DashboardState;
    createSource('firebase', { VITE_SONGJAI_DEVICE: device }).subscribe((state) => { shown = state; });
    await vi.waitFor(() => expect(shown.notice).toContain('VITE_SONGJAI_DEVICE'));
  });
  it.each(['http://example.firebaseio.com', 'example.firebaseio.com'])('refuses the unencrypted database address %s', async (address) => {
    let shown!: DashboardState;
    createSource('firebase', {
      VITE_FIREBASE_API_KEY: 'x', VITE_FIREBASE_APP_ID: 'x', VITE_FIREBASE_PROJECT_ID: 'x', VITE_FIREBASE_DATABASE_URL: address,
    }).subscribe((state) => { shown = state; });
    await vi.waitFor(() => expect(shown.notice).toContain('must start with https://'));
    expect(shown.transportConnected).toBe(false);
  });
  it('does not treat a time in the future as fresh', () => {
    const state = { transportConnected: true, telemetry: toTelemetry(readState(stateRecord)) } as DashboardState;
    expect(feedStatus(state, 5000 - 4999)).toBe('online');
    expect(feedStatus(state, 5000 - 5000)).toBe('stale');
  });
});

describe('loading the connection later', () => {
  const setup = () => {
    const stop = vi.fn();
    const client = { device: 'songjai-test', subscribe: vi.fn(() => stop), signIn: vi.fn(async () => {}), signOut: vi.fn(async () => {}) } satisfies LiveClient;
    const handlers = { account: vi.fn(), connected: vi.fn(), clockOffset: vi.fn(), state: vi.fn(), events: vi.fn(), failed: vi.fn() } satisfies LiveHandlers;
    return { stop, client, handlers, load: vi.fn(async (): Promise<LiveClient> => client) };
  };
  it('loads once, on first use', async () => {
    const { stop, client, handlers, load } = setup();
    const later = loadLater('songjai-test', load);
    expect(load).not.toHaveBeenCalled();
    const leave = later.subscribe(handlers);
    await later.signIn('a@example.com', 'x');
    await later.signOut();
    expect(load).toHaveBeenCalledOnce();
    expect(client.subscribe).toHaveBeenCalledWith(handlers);
    leave();
    expect(stop).toHaveBeenCalledOnce();
  });
  it('does not connect if everyone has left by the time it loads', async () => {
    const { client, handlers, load } = setup();
    const later = loadLater('songjai-test', load);
    later.subscribe(handlers)();
    await later.signOut();
    expect(client.subscribe).not.toHaveBeenCalled();
  });
  it('says when loading or connecting fails, and the next use tries again', async () => {
    const { client, handlers, load } = setup();
    const later = loadLater('songjai-test', load);
    load.mockRejectedValueOnce(new Error('Loading failed.'));
    later.subscribe(handlers);
    await vi.waitFor(() => expect(handlers.failed).toHaveBeenLastCalledWith('Loading failed.'));
    client.subscribe.mockImplementationOnce(() => { throw new Error('Connecting failed.'); });
    later.subscribe(handlers);
    await vi.waitFor(() => expect(handlers.failed).toHaveBeenLastCalledWith('Connecting failed.'));
    later.subscribe(handlers);
    await vi.waitFor(() => expect(client.subscribe).toHaveBeenCalledTimes(2));
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('Firebase records', () => {
  it('accepts valid status records', () => {
    expect(readState(stateRecord)).toMatchObject({ targets: [], status: { armed: null } });
    expect(readState({ ...stateRecord, armed: false, extra: 1 })).toMatchObject({ status: { armed: false } });
    expect(readState({ v: 1, boot: 'a1', link: 'stale', at: 1 })).toEqual({ boot: 'a1', link: 'stale', at: 1, status: null, targets: null });
    expect(readState({ ...stateRecord, link: 'stale' })).toMatchObject({ link: 'stale', targets: [] });
  });
  it('ignores bad status records, and never turns missing data into a closed door or nobody', () => {
    const t = { T1: { x: 1, y: 2, s: 3 } };
    const bad: unknown[] = [null, undefined, 1, 'text', [], {}, { v: 1, boot: 'a1', link: 'live', at: 1 }, { v: 1, boot: 'a1', link: 'stale', at: 1, n: 0 }];
    for (const key of ['v', 'boot', 'link', 'at', 'seq', 'up', 'alarm', 'reason', 'door', 'radar', 'n']) bad.push(without(stateRecord, key));
    for (const change of [
      { v: 2 }, { boot: '' }, { boot: 'a/b' }, { boot: 7 }, { link: 'on' }, { at: -1 }, { at: '5000' }, { at: { '.sv': 'timestamp' } },
      { seq: -1 }, { up: 1.5 }, { alarm: 'ok' }, { reason: 'x' }, { door: 'unknown' }, { radar: true }, { armed: 'yes' },
      { n: 1 }, { n: 0, t }, { n: 2, t }, { n: 4 }, { n: '0' }, { n: 1, t: [t.T1] }, { n: 1, t: { T4: t.T1 } }, { n: 1, t: { T1: null } },
      { n: 1, t: { T1: { x: 1, y: 2 } } }, { n: 1, t: { T1: { x: 1, y: 2, s: 99999 } } }, { radar: 'stale' }, { radar: 'stale', n: undefined, t },
    ]) bad.push({ ...stateRecord, ...change });
    for (const record of bad) expect(readState(record), JSON.stringify(record)).toBeNull();
  });
  it('ignores bad events, including one whose key does not match its boot ID', () => {
    expect(readEvent('a1-1', eventRecord)).toMatchObject({ count: 1, happenedAt: 5000, dropped: 0 });
    expect(readEvent('a1-2', { v: 1, type: 'link_lost', boot: 'a1', ageMs: 2000, at: 5000 })).toMatchObject({ happenedAt: 3000, status: null });
    for (const id of ['', 'a1', 'a1-', 'a1-0', 'a1-x', 'b1-1', 'x-a1-1']) expect(readEvent(id, eventRecord), id).toBeNull();
    for (const change of [{ v: 2 }, { type: 'other' }, { ageMs: -1 }, { ageMs: 6000 }, { at: '1' }, { dropped: -1 }, { door: 'ajar' }, { type: 'link_lost' }]) {
      expect(readEvent('a1-1', { ...eventRecord, ...change }), JSON.stringify(change)).toBeNull();
    }
    expect(readEvent('a1-1', without(eventRecord, 'door'))).toBeNull();
    expect(readEvent('a1-1', { ...without(eventRecord, 'seq', 'up', 'alarm', 'reason', 'door', 'radar'), type: 'stm32_restart' })).toBeNull();
  });
  it('sorts events newest first, counts bad ones, and limits the list to 100', () => {
    const many = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`a1-${i + 1}`, { ...eventRecord, at: 10000 + i }]));
    const { events, invalid } = toAlerts({ ...many, 'a1-500': null, bad: eventRecord });
    expect(invalid).toBe(2);
    expect(events).toHaveLength(100);
    expect([events[0].id, events[99].id]).toEqual(['a1-120', 'a1-21']);
    expect(toAlerts(null)).toEqual({ events: [], invalid: 0 });
    expect(toAlerts('text')).toEqual({ events: [], invalid: 1 });
  });
  it('keeps close events from one boot in order when network delays swap their times', () => {
    const { events } = toAlerts({
      'a1-1': { ...eventRecord, ...doorOpen, at: 10300 },
      'a1-2': { ...eventRecord, at: 10050 },
      'b2-1': { ...eventRecord, boot: 'b2', at: 10100 },
      'a1-10': { ...eventRecord, at: 20000 },
    });
    expect(events.map((event) => event.id)).toEqual(['a1-10', 'a1-2', 'b2-1', 'a1-1']);
  });
  it('says when history is missing, and explains an STM32 restart', () => {
    const { events } = toAlerts({ 'a1-9': { ...eventRecord, dropped: 8 }, 'a1-10': { ...eventRecord, type: 'stm32_restart', dropped: 1, at: 6000 } });
    expect(events[1].detail).toContain('8 earlier events were lost');
    expect(events[0].detail).toContain('1 earlier event was lost');
    expect(events[0]).toMatchObject({ title: 'STM32 restarted', source: 'System' });
  });
});
