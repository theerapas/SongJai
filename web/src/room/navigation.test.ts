import { describe, expect, it } from 'vitest';
import { canInspect, dragLook, stationKey, stations } from './navigation.ts';

describe('seated first-person navigation', () => {
  it('turns the head rather than translating the camera', () => {
    const look = dragLook(stations.desk, 100, 80);
    expect(look.yaw).toBeLessThan(stations.desk.yaw);
    expect(look.pitch).toBeLessThan(stations.desk.pitch);
    expect(look.fov).toBe(stations.desk.fov);
  });
  it('bounds yaw and pitch even after a very large drag', () => {
    expect(dragLook(stations.desk, -99999, -99999)).toMatchObject({ yaw: 1.48, pitch: 0.6 });
    expect(dragLook(stations.desk, 99999, 99999)).toMatchObject({ yaw: -1.48, pitch: -0.98 });
  });
  it('maps only station shortcuts and leaves other keys available', () => {
    expect(stationKey('2')).toBe('door');
    expect(stationKey('3')).toBe('radar');
    expect(stationKey('Escape')).toBeUndefined();
    expect(stations.radar.pitch).toBeLessThan(stations.desk.pitch);
    expect(stations.door.yaw).toBeGreaterThan(stations.desk.yaw);
  });
  it('inverts only vertical mouse look when requested', () => {
    const normal = dragLook(stations.desk, 100, 80);
    const inverted = dragLook(stations.desk, 100, 80, true);
    expect(inverted.yaw).toBe(normal.yaw);
    expect(inverted.pitch).toBeGreaterThan(stations.desk.pitch);
    expect(normal.pitch).toBeLessThan(stations.desk.pitch);
  });
  it('opens only the same focused instrument after the camera settles', () => {
    const focus = { station: 'radar' as const, freeLook: false, settled: true, focusedAt: 1000 };
    expect(canInspect(focus, 'radar', 1400)).toBe(true);
    expect(canInspect(focus, 'terminal', 1400)).toBe(false);
    expect(canInspect({ ...focus, settled: false }, 'radar', 1400)).toBe(false);
    expect(canInspect({ ...focus, freeLook: true }, 'radar', 1400)).toBe(false);
    expect(canInspect(focus, 'radar', 1100)).toBe(false);
    expect(canInspect({ ...focus, station: 'desk' }, 'desk', 1400)).toBe(false);
  });
});
