import { describe, expect, it } from 'vitest';
import { csvEvents, feedStatus, MAX_EVENTS, prependEvent, STALE_AFTER_MS } from './model.ts';
import { Simulator } from './simulator.ts';

describe('simulation and dashboard safety states', () => {
  it('keeps the last critical frame when transport is lost, and marks it offline', () => {
    const simulator = new Simulator(10000);
    simulator.setScenario('intrusion', 11000);
    const last = simulator.snapshot().telemetry;
    const offline = simulator.setScenario('offline', 12000);
    expect(offline.telemetry).toEqual(last);
    expect(feedStatus(offline, 12000)).toBe('offline');
    expect(simulator.tick(20000).telemetry).toEqual(last);
  });
  it('treats a stopped stream as stale at the threshold and resumes with fresh data', () => {
    const simulator = new Simulator(10000);
    const paused = simulator.setPaused(true, 11000);
    expect(feedStatus(paused, 10000 + STALE_AFTER_MS - 1)).toBe('online');
    expect(feedStatus(paused, 10000 + STALE_AFTER_MS)).toBe('stale');
    expect(simulator.tick(20000).telemetry.sequence).toBe(paused.telemetry.sequence);
    expect(feedStatus(simulator.setPaused(false, 21000), 21000)).toBe('online');
  });
  it('represents radar failure as unknown, rather than an empty clear area', () => {
    const state = new Simulator(10000).setScenario('fault', 11000);
    expect(state.telemetry.alarm).toBe('unknown');
    expect(state.telemetry.radarValid).toBe(false);
  });
  it('can demonstrate a critical door alarm without radar targets', () => {
    const state = new Simulator(10000).setScenario('door', 11000);
    expect(state.telemetry.alarm).toBe('critical');
    expect(state.telemetry.door).toBe('open');
    expect(state.telemetry.targets).toHaveLength(0);
    expect(state.events[0].source).toBe('Door sensor');
  });
  it('bounds trails and event history during a long demo', () => {
    const simulator = new Simulator(10000);
    for (let i = 0; i < 250; i++) {
      simulator.setScenario(i % 2 ? 'multiple' : 'intrusion', 11000 + i * 1000);
      simulator.tick(11500 + i * 1000);
    }
    const state = simulator.snapshot();
    expect(state.events).toHaveLength(MAX_EVENTS);
    expect(new Set(state.events.map((event) => event.id)).size).toBe(MAX_EVENTS);
    for (let i = 0; i < 100; i++) simulator.tick(300000 + i * 500);
    expect(simulator.snapshot().telemetry.targets.every((target) => target.trail.length === 16)).toBe(true);
  });
  it('deduplicates event identifiers and safely quotes CSV data', () => {
    const event = { id: 'one', at: 10000, level: 'warning' as const, title: 'A "quoted", event', detail: 'Line one\nLine two', source: 'Radar' as const };
    expect(prependEvent([event], event)).toHaveLength(1);
    expect(csvEvents([event])).toContain('"A ""quoted"", event"');
  });
  it('returns isolated snapshots so a consumer cannot mutate the simulator', () => {
    const simulator = new Simulator(10000);
    const state = simulator.snapshot();
    state.events.length = 0;
    state.telemetry.targets[0].x = 999;
    expect(simulator.snapshot().events.length).toBeGreaterThan(0);
    expect(simulator.snapshot().telemetry.targets[0].x).not.toBe(999);
  });
});
