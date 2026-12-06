// Tests firebase/database.rules.json, unchanged, in the local emulator.
// Run with `npm test` in `firebase/`. Skipped when the emulators are not running.
// Passing here does not prove that a real Firebase project has these rules.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { asOwner, createAccount, emulator, getToken, request, reset } from './emulator.ts';

const at = { '.sv': 'timestamp' };
const state = { v: 1, boot: 'a1b2c3d4', link: 'live', seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', n: 0, at };
const event = { v: 1, type: 'status', boot: 'a1b2c3d4', seq: 1, up: 1000, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', ageMs: 0, at };
const without = (record: object, key: string) => Object.fromEntries(Object.entries(record).filter(([name]) => name !== key));
const real = 'devices/songjai-1', test = 'devices/songjai-test';

describe.skipIf(!emulator)('database rules, in the emulator', () => {
  let device = '', testDevice = '', viewer = '', unlisted = '';
  beforeAll(async () => {
    await reset();
    const uids = ['DEVICE_UID', 'TEST_DEVICE_UID', 'VIEWER_UID', 'UNLISTED_UID'];
    [device, testDevice, viewer, unlisted] = await Promise.all(uids.map(async (uid) => getToken(await createAccount(uid))));
  });
  beforeEach(async () => {
    // Every test starts with a record in each place, so a refused read is not just an empty one.
    const devices = Object.fromEntries(['songjai-1', 'songjai-test'].map((id) => [id, { state, events: { 'a1b2c3d4-1': event } }]));
    expect((await asOwner('PUT', '', { viewers: { VIEWER_UID: true }, devices })).status).toBe(200);
  });

  // A bad token also returns 401, so check that the rules refused the request.
  async function refused(...[method, path, options]: Parameters<typeof request>) {
    const before = (await asOwner('GET', '')).body;
    const reply = await request(method, path, options);
    expect({ method, path, reply }).toEqual({ method, path, reply: { status: 401, body: { error: 'Permission denied' } } });
    expect((await asOwner('GET', '')).body).toEqual(before);
  }
  async function allowed(...[method, path, options]: Parameters<typeof request>) {
    const reply = await request(method, path, options);
    expect({ method, path, status: reply.status }).toEqual({ method, path, status: 200 });
    return reply.body;
  }

  it.each([['signed-out users', () => undefined], ['accounts that are not listed', () => unlisted]])('refuses %s', async (_, token) => {
    for (const path of ['', 'viewers', 'viewers/VIEWER_UID', 'devices', real, `${real}/state`, `${real}/events`, test, `${test}/state`]) {
      await refused('GET', path, { token: token() });
    }
    for (const path of [real, test]) {
      await refused('PUT', `${path}/state`, { token: token(), body: state });
      await refused('PUT', `${path}/events/a1b2c3d4-2`, { token: token(), body: event });
      await refused('DELETE', `${path}/state`, { token: token() });
    }
    await refused('PUT', 'viewers/UNLISTED_UID', { token: token(), body: true });
  });
  it('lets listed viewers read both devices, and nothing else', async () => {
    for (const path of [real, test]) {
      expect(await allowed('GET', `${path}/state`, { token: viewer })).toMatchObject({ alarm: 'normal', at: expect.any(Number) });
      expect(await allowed('GET', `${path}/events`, { token: viewer })).toHaveProperty('a1b2c3d4-1');
      await refused('PUT', `${path}/state`, { token: viewer, body: state });
      await refused('PUT', `${path}/events/a1b2c3d4-2`, { token: viewer, body: event });
      await refused('DELETE', `${path}/state`, { token: viewer });
      await refused('DELETE', `${path}/events/a1b2c3d4-1`, { token: viewer });
    }
    for (const path of ['', 'devices', 'viewers', 'viewers/VIEWER_UID']) await refused('GET', path, { token: viewer });
    await refused('PUT', 'viewers/UNLISTED_UID', { token: viewer, body: true });
  });
  it.each([[false], ['true'], [1], [{ read: true }]])('does not count %j as listed', async (value) => {
    await asOwner('PUT', 'viewers/VIEWER_UID', value);
    await refused('GET', `${real}/state`, { token: viewer });
  });
  it('stops a viewer who is taken off the list', async () => {
    await allowed('GET', `${real}/state`, { token: viewer });
    await asOwner('DELETE', 'viewers/VIEWER_UID');
    await refused('GET', `${real}/state`, { token: viewer });
  });
  it('lets each device account write only its own device', async () => {
    for (const [token, own, other] of [[device, real, test], [testDevice, test, real]]) {
      const before = Date.now() - 1000;
      await allowed('PUT', `${own}/state`, { token, body: state });
      await allowed('PUT', `${own}/events/a1b2c3d4-2`, { token, body: event });
      // Firebase replaces `at` with its own time.
      const saved = (await asOwner('GET', `${own}/state`)).body as { at: number };
      expect(saved).toEqual({ ...state, at: expect.any(Number) });
      expect(saved.at).toBeGreaterThan(before);
      await refused('PUT', `${other}/state`, { token, body: state });
      await refused('PUT', `${other}/events/a1b2c3d4-2`, { token, body: event });
      for (const path of [own, other, 'devices', 'viewers', '']) await refused('PUT', path, { token, body: { state } });
      await refused('PUT', `${own}/other`, { token, body: 1 });
      await refused('PUT', 'viewers/DEVICE_UID', { token, body: true });
      for (const path of [own, `${own}/state`, `${own}/events`]) await refused('GET', path, { token });
    }
  });
  it('never lets a device account delete anything', async () => {
    for (const [token, own] of [[device, real], [testDevice, test]]) {
      for (const path of [own, `${own}/state`, `${own}/events`, `${own}/events/a1b2c3d4-1`]) {
        await refused('DELETE', path, { token });
        await refused('PUT', path, { token, body: null });
      }
      await refused('PATCH', own, { token, body: { state: null } });
      await refused('PATCH', `${own}/events`, { token, body: { 'a1b2c3d4-1': null } });
    }
  });
  it('refuses records with a required part missing or the wrong version', async () => {
    for (const key of ['v', 'boot', 'link', 'at']) await refused('PUT', `${real}/state`, { token: device, body: without(state, key) });
    for (const key of ['v', 'type', 'boot', 'ageMs', 'at']) await refused('PUT', `${real}/events/a1b2c3d4-2`, { token: device, body: without(event, key) });
    for (const v of [0, 2, '1', true]) {
      await refused('PUT', `${real}/state`, { token: device, body: { ...state, v } });
      await refused('PUT', `${real}/events/a1b2c3d4-2`, { token: device, body: { ...event, v } });
    }
    for (const body of [1, 'text', true]) await refused('PUT', `${real}/state`, { token: device, body });
  });
  it('refuses a made-up time', async () => {
    const minute = 60000;
    for (const time of [Date.now() + minute, Date.now() - minute, 0, -1, String(Date.now()), true, { x: 1 }]) {
      await refused('PUT', `${real}/state`, { token: device, body: { ...state, at: time } });
      await refused('PUT', `${real}/events/a1b2c3d4-2`, { token: device, body: { ...event, at: time } });
    }
  });
  it('checks the whole record when only part of it is written', async () => {
    const path = `${real}/state`;
    for (const key of ['v', 'boot', 'link', 'at']) {
      await refused('DELETE', `${path}/${key}`, { token: device });
      await refused('PATCH', path, { token: device, body: { [key]: null } });
    }
    await refused('PUT', `${path}/v`, { token: device, body: 2 });
    // An old record cannot be changed without giving it a new time.
    await asOwner('PUT', path, { ...state, at: Date.now() - 60000 });
    await refused('PUT', `${path}/alarm`, { token: device, body: 'critical' });
  });
  it('accepts the smallest record, from before the first valid line', async () => {
    await allowed('PUT', `${real}/state`, { token: device, body: { v: 1, boot: 'a1b2c3d4', link: 'stale', at } });
    expect((await asOwner('GET', `${real}/state`)).body).toEqual({ v: 1, boot: 'a1b2c3d4', link: 'stale', at: expect.any(Number) });
  });
  it('saves a retried event once', async () => {
    const path = `${real}/events/a1b2c3d4-9`;
    await allowed('PUT', path, { token: device, body: event });
    await allowed('PUT', path, { token: device, body: { ...event, ageMs: 4000 } });
    const events = (await asOwner('GET', `${real}/events`)).body as Record<string, { ageMs: number }>;
    expect(Object.keys(events)).toEqual(['a1b2c3d4-1', 'a1b2c3d4-9']);
    expect(events['a1b2c3d4-9'].ageMs).toBe(4000);
  });
  it('can find the newest events by time', async () => {
    const events = Object.fromEntries(Array.from({ length: 120 }, (_, i) => [`a1b2c3d4-${i + 1}`, { ...event, at: 1000 + i }]));
    for (const path of [real, test]) {
      await asOwner('PUT', `${path}/events`, events);
      // Without the index, Firebase answers this with an error.
      const newest = await allowed('GET', `${path}/events`, { token: viewer, query: { orderBy: '"at"', limitToLast: '100' } }) as Record<string, { at: number }>;
      expect(Object.values(newest).map((item) => item.at).sort((a, b) => a - b)).toEqual(Array.from({ length: 100 }, (_, i) => 1020 + i));
    }
  });
});
