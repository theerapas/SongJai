/** What the dashboard shows. The agreed board and cloud formats are in link.ts and cloud.ts. */
export type AlarmLevel = 'normal' | 'warning' | 'critical' | 'unknown';
export type Scenario = 'clear' | 'presence' | 'intrusion' | 'door' | 'multiple' | 'fault' | 'offline';
export type Point = { x: number; y: number };
export type Target = Point & { id: string; speed: number; trail: Point[] };
export type AlertEvent = {
  id: string;
  at: number;
  level: AlarmLevel;
  title: string;
  detail: string;
  source: 'Radar' | 'Door sensor' | 'System';
};
export type Telemetry = {
  version: 'simulation-v0' | 'cloud-v1';
  sequence: number;
  emittedAt: number;
  uptimeMs: number;
  alarm: AlarmLevel;
  reason: string;
  /** Null means unknown. */
  armed: boolean | null;
  door: 'open' | 'closed' | 'unknown';
  /** False means it is unknown whether anyone is there, even though `targets` is empty. */
  radarValid: boolean;
  targets: Target[];
};
export type DashboardState = {
  telemetry: Telemetry;
  events: AlertEvent[];
  /** Null for device data. */
  scenario: Scenario | null;
  paused: boolean;
  transportConnected: boolean;
  /** The device ID. Set only for device data, never for simulated data. */
  device?: string;
  /** The signed-in email, or null when signed out. Undefined if not known yet, or for simulated data. */
  account?: string | null;
  /** The ESP32 is not receiving valid data from the STM32. */
  linkStale?: boolean;
  /** Firebase's clock minus this computer's clock, for working out how old device data is. */
  clockOffsetMs?: number;
  /** A problem to show the viewer. */
  notice?: string;
};
export type FeedStatus = 'online' | 'stale' | 'offline';
export const STALE_AFTER_MS = 5000;
export const MAX_EVENTS = 100;

export const scenarios: { id: Scenario; label: string; description: string }[] = [
  { id: 'clear', label: 'All clear', description: 'No targets · door closed' },
  { id: 'presence', label: 'Motion detected', description: 'One target in the monitored area' },
  { id: 'intrusion', label: 'Restricted entry', description: 'Target enters the demo restricted zone' },
  { id: 'door', label: 'Door opened', description: 'Door alarm with no radar targets' },
  { id: 'multiple', label: 'Multiple targets', description: 'Three moving targets in the demo area' },
  { id: 'fault', label: 'Radar unavailable', description: 'Sensor fault · area state unknown' },
  { id: 'offline', label: 'Connection lost', description: 'Stop telemetry · retain last known state' },
];

export function feedStatus(state: DashboardState, now: number): FeedStatus {
  if (!state.transportConnected) return 'offline';
  // A time well in the future is a clock error, so it must not look fresh.
  return state.linkStale || Math.abs(now - state.telemetry.emittedAt) >= STALE_AFTER_MS ? 'stale' : 'online';
}

export function prependEvent(events: AlertEvent[], event: AlertEvent): AlertEvent[] {
  return [event, ...events.filter((item) => item.id !== event.id)].slice(0, MAX_EVENTS);
}

export function csvEvents(events: AlertEvent[]): string {
  const cell = (value: string) => `"${value.replaceAll('"', '""')}"`;
  return ['timestamp,level,source,event,detail', ...events.map((event) =>
    [new Date(event.at).toISOString(), event.level, event.source, event.title, event.detail].map(cell).join(','),
  )].join('\r\n');
}
