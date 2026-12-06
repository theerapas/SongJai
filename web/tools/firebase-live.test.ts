// Follows STM32 lines through the fake ESP32, the local Firebase emulators and the real web SDK to the dashboard.
// Run with `npm test` in `firebase/`. Skipped when the emulators are not running.
// It uses the SDK's Node build. The browser build and a real Firebase project need their own checks.
import { randomUUID } from 'node:crypto';
import { connect, createServer } from 'node:net';
import type { AddressInfo, Server, Socket } from 'node:net';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFirebaseClient } from '../src/data/firebase.ts';
import { formatLine, parseLine } from '../src/data/link.ts';
import type { LinkMessage } from '../src/data/link.ts';
import { createLiveSource } from '../src/data/live.ts';
import { feedStatus } from '../src/data/model.ts';
import type { DashboardState } from '../src/data/model.ts';
import { telemetryLines } from '../src/data/telemetry.fixtures.ts';
import { Bridge } from './bridge.ts';
import { asOwner, createAccount, emulator, namespace, reset } from './emulator.ts';
import type { Login } from './emulator.ts';
import { Sender } from './sender.ts';

const examples = telemetryLines.map((line) => parseLine(line)!);
const device = 'songjai-test';

/** A network link to the database emulator that a test can cut. */
class Cable {
  private readonly sockets = new Set<Socket>();
  private cut = false;
  private constructor(private readonly server: Server) {}
  static async connect() {
    const [host, port] = emulator!.databaseHost.split(':');
    const server = createServer((near) => {
      if (cable.cut) return near.destroy();
      const far = connect(Number(port), host);
      for (const [socket, other] of [[near, far], [far, near]]) {
        cable.sockets.add(socket);
        socket.on('error', () => {}).on('close', () => { cable.sockets.delete(socket); other.destroy(); });
        socket.pipe(other);
      }
    });
    const cable = new Cable(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    return cable;
  }
  get host() { return `127.0.0.1:${(this.server.address() as AddressInfo).port}`; }
  set unplugged(value: boolean) {
    this.cut = value;
    if (value) this.sockets.forEach((socket) => socket.destroy());
  }
  async close() {
    this.unplugged = true;
    await new Promise((resolve) => this.server.close(resolve));
  }
}

class Bench {
  shown!: DashboardState;
  /** The ESP32's clock. Moving it forward stands in for waiting. */
  clock = 1000;
  readonly bridge = new Bridge('a1b2c3d4');
  readonly sender: Sender;
  readonly client;
  readonly source;
  private message: LinkMessage = { v: 1, seq: 0, up: 0, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', t: [] };

  constructor(login: Login, readonly web: Cable, readonly wifi: Cable) {
    const key = { apiKey: 'emulator', appId: 'emulator', projectId: 'demo-songjai' };
    this.sender = new Sender({
      ...login, device, apiKey: key.apiKey, databaseURL: `http://${wifi.host}/?ns=${namespace}`, authEmulator: emulator!.authHost, now: () => this.clock,
    });
    this.client = createFirebaseClient({
      ...key, device, databaseURL: `https://${namespace}.asia-southeast1.firebasedatabase.app`,
      emulator: { auth: emulator!.authHost, database: web.host },
    }, randomUUID());
    this.source = createLiveSource(this.client);
    this.source.subscribe((state) => { this.shown = state; });
  }
  feed(later = 0) { return feedStatus(this.shown, Date.now() + later + this.shown.clockOffsetMs!); }
  titles() { return this.shown.events.map((event) => event.title); }
  async see(check: () => void) { await vi.waitFor(check, { timeout: 15000, interval: 20 }); }

  /** Sends everything that is due. Returns how many writes failed. */
  async flush() {
    let failed = 0;
    for (let write = this.bridge.next(this.clock); write; write = this.bridge.next(this.clock)) {
      const ok = await this.sender.send(write);
      if (!ok) failed++;
      this.bridge.done(ok, this.clock);
    }
    return failed;
  }
  hear(message: LinkMessage) {
    this.message = message;
    this.bridge.receive(new TextEncoder().encode(formatLine(message) + '\n'), this.clock);
  }
  /** One STM32 line 500 ms after the last one. */
  say(change: Partial<LinkMessage> = {}) {
    this.clock += 500;
    const next = { ...this.message, seq: this.message.seq + 1, up: this.message.up + 500, ...change };
    if (next.radar === 'stale') delete next.t;
    this.hear(next);
    return this.flush();
  }
  async close() {
    await this.client.close();
    await Promise.all([this.web.close(), this.wifi.close()]);
  }
}

describe.skipIf(!emulator)('fake ESP32 to dashboard, through the emulators', { timeout: 60000 }, () => {
  let deviceLogin: Login, viewer: Login, other: Login, unlisted: Login;
  let bench: Bench;
  beforeAll(async () => {
    await reset();
    [deviceLogin, viewer, other, unlisted] = await Promise.all(['TEST_DEVICE_UID', 'VIEWER_UID', 'OTHER_UID', 'UNLISTED_UID'].map(createAccount));
  });
  beforeEach(async () => {
    await asOwner('PUT', '', { viewers: { VIEWER_UID: true, OTHER_UID: true } });
    bench = new Bench(deviceLogin, await Cable.connect(), await Cable.connect());
    await bench.see(() => expect(bench.shown.account).toBeNull());
  });
  afterEach(() => bench.close());
  const signIn = (login: Login) => bench.source.signIn(login.email, login.password);
  const nothing = { events: [], transportConnected: false, telemetry: { alarm: 'unknown', door: 'unknown', radarValid: false, targets: [] } };

  it('shows each sample telemetry line', async () => {
    await signIn(viewer);
    await bench.see(() => expect(bench.shown).toMatchObject({ account: viewer.email, transportConnected: true }));
    expect(bench.feed()).toBe('stale');
    expect(examples).toHaveLength(4);
    for (const [i, message] of examples.entries()) {
      bench.clock += 500;
      bench.hear(message);
      expect(await bench.flush()).toBe(0);
      await bench.see(() => expect(bench.shown).toMatchObject({
        device, scenario: null, linkStale: false,
        telemetry: { version: 'cloud-v1', sequence: message.seq, alarm: message.alarm, door: message.door, armed: null, radarValid: message.radar === 'live' },
      }));
      await bench.see(() => expect(bench.shown.events).toHaveLength(i + 1));
      expect(bench.shown.events[0]).toMatchObject({ id: `a1b2c3d4-${i + 1}`, level: message.alarm });
      expect(bench.feed()).toBe('online');
      expect(bench.shown).not.toHaveProperty('notice');
      if (i === 0) {
        expect(bench.shown.telemetry.targets).toEqual([
          { id: 'T01', x: -0.42, y: 1.875, speed: -0.12, trail: [{ x: -0.42, y: 1.875 }] },
          { id: 'T03', x: 0.96, y: 2.64, speed: 0.08, trail: [{ x: 0.96, y: 2.64 }] },
        ]);
      }
      if (i === 1) expect(bench.shown.telemetry).toMatchObject({ radarValid: true, targets: [] });
    }
    // Stale at 5 s. The estimate of Firebase's clock is late by the network delay, so leave some room.
    expect(bench.feed(4000)).toBe('online');
    expect(bench.feed(6000)).toBe('stale');
    // The STM32 stops, but the ESP32 keeps writing.
    bench.clock += 2000;
    expect(await bench.flush()).toBe(0);
    await bench.see(() => expect(bench.titles()[0]).toBe('STM32 link lost'));
    expect(bench.feed()).toBe('stale');
    expect(bench.shown.telemetry).toMatchObject({ alarm: 'critical', door: 'open' });
  });
  it('shows nothing until someone signs in, and explains a wrong login', async () => {
    await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' });
    for (const [email, password] of [[viewer.email, 'wrong-password'], ['nobody@example.com', 'wrong-password']]) {
      await expect(bench.source.signIn(email, password)).rejects.toThrow('The email or password is incorrect.');
    }
    await expect(bench.source.signIn('not an email', 'x')).rejects.toThrow('Enter a valid email address.');
    expect(bench.shown).toMatchObject({ ...nothing, account: null });
    expect(bench.feed()).toBe('offline');
  });
  it('shows nothing to an account that is not listed, until it is listed and signs in again', async () => {
    await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' });
    await signIn(unlisted);
    await bench.see(() => expect(bench.shown.notice).toContain(`This account cannot read ${device}.`));
    expect(bench.shown).toMatchObject({ ...nothing, account: unlisted.email });
    expect(bench.feed()).toBe('offline');
    await asOwner('PUT', 'viewers/UNLISTED_UID', true);
    await bench.source.signOut();
    await bench.see(() => expect(bench.shown).toMatchObject({ ...nothing, account: null }));
    expect(bench.shown).not.toHaveProperty('notice');
    await signIn(unlisted);
    await bench.see(() => expect(bench.shown.telemetry.alarm).toBe('critical'));
    expect(bench.shown).not.toHaveProperty('notice');
  });
  it('clears everything on sign-out, receives nothing more, and works for the next account', async () => {
    await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' });
    await signIn(viewer);
    await bench.see(() => expect(bench.shown).toMatchObject({ telemetry: { alarm: 'critical' }, events: [{ title: 'Door open' }] }));
    await bench.source.signOut();
    await bench.see(() => expect(bench.shown).toMatchObject({ ...nothing, account: null }));
    await bench.say({ alarm: 'normal', reason: 'clear', door: 'closed' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(bench.shown).toMatchObject({ ...nothing, account: null });
    expect(bench.feed()).toBe('offline');
    await signIn(other);
    await bench.see(() => expect(bench.shown).toMatchObject({ account: other.email, telemetry: { alarm: 'normal', door: 'closed' } }));
    await bench.see(() => expect(bench.titles()).toHaveLength(2));
    expect(bench.feed()).toBe('online');
  });
  it('clears the page and stops updating when its viewer is taken off the list', async () => {
    await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' });
    await signIn(viewer);
    await bench.see(() => expect(bench.shown).toMatchObject({ telemetry: { alarm: 'critical' }, events: [{ title: 'Door open' }] }));
    await asOwner('DELETE', 'viewers/VIEWER_UID');
    await bench.see(() => expect(bench.shown.notice).toContain('cannot read'));
    expect(bench.shown).toMatchObject({ ...nothing, account: viewer.email });
    await bench.say({ alarm: 'normal', reason: 'clear', door: 'closed' });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(bench.shown).toMatchObject({ ...nothing, account: viewer.email });
    expect(bench.feed()).toBe('offline');
  });
  it('goes offline when the web loses its connection, then catches up', async () => {
    await signIn(viewer);
    await bench.say();
    await bench.see(() => expect(bench.feed()).toBe('online'));
    bench.web.unplugged = true;
    await bench.see(() => expect(bench.feed()).toBe('offline'));
    await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' });
    expect(bench.shown.telemetry.alarm).toBe('normal');
    bench.web.unplugged = false;
    await bench.see(() => expect(bench.shown.telemetry.alarm).toBe('critical'));
    await bench.see(() => expect(bench.titles()[0]).toBe('Door open'));
    expect(bench.feed()).toBe('online');
  });
  it('keeps alerts through an ESP32 outage, and saves each once with the right time', async () => {
    await signIn(viewer);
    expect(await bench.say()).toBe(0);
    await bench.see(() => expect(bench.titles()).toHaveLength(1));
    bench.wifi.unplugged = true;
    expect(await bench.say({ alarm: 'critical', reason: 'door_open', door: 'open' })).toBe(1);
    expect(bench.sender.problem).toBe('Could not reach Firebase.');
    expect(await bench.say({ alarm: 'normal', reason: 'clear', door: 'closed' })).toBe(0);
    // 59.5 s after the door opened. The STM32 keeps sending during this time.
    for (let i = 0; i < 117; i++) await bench.say();
    bench.wifi.unplugged = false;
    for (let i = 0; i < 60; i++) await bench.say();
    await bench.see(() => expect(bench.titles()).toHaveLength(3));
    const saved = (await asOwner('GET', `devices/${device}/events`)).body as Record<string, { at: number; ageMs: number }>;
    expect(Object.keys(saved)).toEqual(['a1b2c3d4-1', 'a1b2c3d4-2', 'a1b2c3d4-3']);
    const [closed, opened] = bench.shown.events;
    expect([closed.title, opened.title]).toEqual(['No movement detected, door closed', 'Door open']);
    expect(saved['a1b2c3d4-2'].ageMs).toBeGreaterThan(59000);
    expect(opened.at).toBe(saved['a1b2c3d4-2'].at - saved['a1b2c3d4-2'].ageMs);
    expect(closed.at).toBe(saved['a1b2c3d4-3'].at - saved['a1b2c3d4-3'].ageMs);
  });
  it('loads only the newest 100 events', async () => {
    const event = { v: 1, type: 'link_lost', boot: 'b0', ageMs: 0 };
    const start = Date.now() - 1000000;
    await asOwner('PUT', `devices/${device}/events`, Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`b0-${i + 1}`, { ...event, at: start + i }])));
    await signIn(viewer);
    await bench.see(() => expect(bench.shown.events).toHaveLength(100));
    expect([bench.shown.events[0].id, bench.shown.events[99].id]).toEqual(['b0-120', 'b0-21']);
  });
  it('renews the ESP32 login through the sign-in emulator', async () => {
    expect(await bench.say()).toBe(0);
    bench.clock += 3600000;
    expect(await bench.say()).toBe(0);
    expect(bench.sender.problem).toBe('');
  });
  it('cannot write to songjai-1 with the test device account', async () => {
    const sender = new Sender({ ...deviceLogin, device: 'songjai-1', apiKey: 'emulator', databaseURL: `http://${emulator!.databaseHost}/?ns=${namespace}`, authEmulator: emulator!.authHost });
    expect(await sender.send(new Bridge('a1b2c3d4').next(0)!)).toBe(false);
    expect(sender.problem).toBe('Firebase refused the write (401).');
    expect((await asOwner('GET', 'devices/songjai-1')).body).toBeNull();
  });
});
