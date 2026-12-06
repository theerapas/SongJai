export type Station = 'desk' | 'door' | 'radar' | 'alarm' | 'terminal';
export type Look = { yaw: number; pitch: number; fov: number };
export const stations: Record<Station, Look> = {
  desk: { yaw: 0, pitch: -0.025, fov: 68 },
  door: { yaw: 0.85, pitch: -0.12, fov: 58 },
  radar: { yaw: 0.09, pitch: -0.22, fov: 39 },
  alarm: { yaw: -0.3, pitch: 0.015, fov: 42 },
  terminal: { yaw: -0.48, pitch: -0.16, fov: 38 },
};
export const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
export function dragLook(look: Look, dx: number, dy: number, invertY = false): Look {
  return { yaw: clamp(look.yaw - dx * 0.0035, -1.48, 1.48), pitch: clamp(look.pitch - dy * 0.0035 * (invertY ? -1 : 1), -0.98, 0.6), fov: look.fov };
}
export type FocusState = { station: Station; freeLook: boolean; settled: boolean; focusedAt: number };
export function canInspect(focus: FocusState, candidate: Station, now: number): boolean {
  return candidate !== 'desk' && focus.station === candidate && !focus.freeLook && focus.settled && now - focus.focusedAt >= 300;
}
export function stationKey(key: string): Station | undefined {
  return ({ '1': 'desk', '2': 'door', '3': 'radar', '4': 'alarm', '5': 'terminal' } as Record<string, Station>)[key];
}
