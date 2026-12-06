// Firebase records v1. Each record is checked before it is shown.
import { alarms, isInt16, isUint32, oneOf, reasons } from './link.ts';
import type { Reason } from './link.ts';
import { MAX_EVENTS } from './model.ts';
import type { AlarmLevel, AlertEvent, Target, Telemetry } from './model.ts';

type Status = {
  seq: number; up: number; alarm: AlarmLevel; reason: Reason;
  door: 'open' | 'closed'; radar: 'live' | 'stale'; armed: boolean | null;
};
export type CloudState = {
  boot: string; link: 'live' | 'stale'; at: number;
  /** Null until the ESP32 has had a valid line since it started. */
  status: Status | null;
  /** Null means unknown. An empty list means nobody was detected. */
  targets: Target[] | null;
};
const eventTypes = ['status', 'link_lost', 'link_restored', 'stm32_restart'] as const;
export type CloudEvent = {
  id: string; boot: string; count: number; type: (typeof eventTypes)[number];
  /** When it happened, in Firebase server time. */
  happenedAt: number; dropped: number; status: Status | null;
};
type Fields = Record<string, unknown>;

const isFields = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isWhole = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isBoot = (value: unknown): value is string => typeof value === 'string' && /^[0-9A-Za-z]{1,32}$/.test(value);
const statusFields = ['seq', 'up', 'alarm', 'reason', 'door', 'radar', 'armed'];
const has = (value: Fields, keys: string[]) => keys.some((key) => value[key] !== undefined);

function readStatus({ seq, up, alarm, reason, door, radar, armed }: Fields): Status | null {
  if (!isUint32(seq) || !isUint32(up) || !oneOf(alarms, alarm) || !oneOf(reasons, reason)) return null;
  if (!oneOf(['open', 'closed'] as const, door) || !oneOf(['live', 'stale'] as const, radar)) return null;
  if (armed !== undefined && typeof armed !== 'boolean') return null;
  return { seq, up, alarm, reason, door, radar, armed: armed ?? null };
}

/** `n` decides how many people there are, because Firebase may not keep an empty list. */
function readTargets(n: unknown, t: unknown): Target[] | null {
  if (!isWhole(n) || n > 3) return null;
  if (t !== undefined && !isFields(t)) return null;
  const entries = Object.entries(t ?? {}).sort(([a], [b]) => a.localeCompare(b));
  if (entries.length !== n) return null;
  const targets: Target[] = [];
  for (const [key, value] of entries) {
    if (!/^T[1-3]$/.test(key) || !isFields(value) || !isInt16(value.x) || !isInt16(value.y) || !isInt16(value.s)) return null;
    // A slot can change to another person, so positions are not joined into a trail.
    const point = { x: value.x / 1000, y: value.y / 1000 };
    targets.push({ id: `T0${key[1]}`, ...point, speed: value.s / 100, trail: [point] });
  }
  return targets;
}

/** Returns null if the record must be ignored. */
export function readState(value: unknown): CloudState | null {
  if (!isFields(value)) return null;
  const { v, boot, link, at, n, t } = value;
  if (v !== 1 || !isBoot(boot) || !oneOf(['live', 'stale'] as const, link) || !isWhole(at)) return null;
  if (!has(value, [...statusFields, 'n', 't'])) return link === 'stale' ? { boot, link, at, status: null, targets: null } : null;
  const status = readStatus(value);
  if (!status) return null;
  if (status.radar === 'stale') return n === undefined && t === undefined ? { boot, link, at, status, targets: null } : null;
  const targets = readTargets(n, t);
  return targets && { boot, link, at, status, targets };
}

/** Returns null if the record must be ignored. */
export function readEvent(id: string, value: unknown): CloudEvent | null {
  if (!isFields(value)) return null;
  const { v, type, boot, ageMs, at, dropped = 0 } = value;
  if (v !== 1 || !oneOf(eventTypes, type) || !isBoot(boot) || !isWhole(ageMs) || !isWhole(at) || !isWhole(dropped) || ageMs > at) return null;
  const key = /^([0-9A-Za-z]+)-([1-9]\d{0,9})$/.exec(id);
  if (key?.[1] !== boot) return null;
  const event = { id, boot, count: Number(key[2]), type, happenedAt: at - ageMs, dropped };
  if (type === 'link_lost' || type === 'link_restored') return has(value, statusFields) ? null : { ...event, status: null };
  const status = readStatus(value);
  return status && { ...event, status };
}

const reasonText: Record<Reason, string> = {
  clear: 'No movement detected, door closed', movement: 'Movement detected', door_open: 'Door open',
  restricted_depth: 'Someone is in the restricted area', radar_stale: 'Radar is not responding',
};

export function toTelemetry(state: CloudState | null): Telemetry {
  const status = state?.status;
  return {
    version: 'cloud-v1', emittedAt: state?.at ?? 0, sequence: status?.seq ?? 0, uptimeMs: status?.up ?? 0,
    alarm: status?.alarm ?? 'unknown', reason: status ? reasonText[status.reason] : 'No data from the STM32 yet',
    armed: status?.armed ?? null, door: status?.door ?? 'unknown',
    radarValid: !!state?.targets, targets: state?.targets ?? [],
  };
}

function toAlert({ id, happenedAt: at, type, dropped, status }: CloudEvent): AlertEvent {
  const lost = dropped ? ` ${dropped} earlier ${dropped === 1 ? 'event was' : 'events were'} lost before being saved.` : '';
  if (!status) {
    // A restored link says nothing about the room, so it is not shown as normal.
    return type === 'link_lost'
      ? { id, at, level: 'unknown', source: 'System', title: 'STM32 link lost', detail: `The ESP32 stopped receiving valid data from the STM32. The room state was unknown.${lost}` }
      : { id, at, level: 'unknown', source: 'System', title: 'STM32 link restored', detail: `The ESP32 received valid data from the STM32 again.${lost}` };
  }
  const { alarm: level, reason, door, radar, armed } = status;
  const detail = `Door ${door}. Radar ${radar === 'live' ? 'working' : 'not responding'}. ${armed === null ? 'Armed state unknown' : armed ? 'Armed' : 'Not armed'}.${lost}`;
  if (type === 'stm32_restart') {
    return { id, at, level, source: 'System', title: 'STM32 restarted', detail: `The STM32's uptime went backwards, which also happens about every 50 days. ${detail}` };
  }
  return { id, at, level, title: reasonText[reason], detail, source: reason === 'door_open' ? 'Door sensor' : reason === 'clear' ? 'System' : 'Radar' };
}

/** Newest first. `invalid` counts the records that were ignored. */
export function toAlerts(value: unknown): { events: AlertEvent[]; invalid: number } {
  if (value === null || value === undefined) return { events: [], invalid: 0 };
  if (!isFields(value)) return { events: [], invalid: 1 };
  const all = Object.entries(value).map(([id, item]) => readEvent(id, item));
  const valid = all.filter((event) => event !== null).sort((a, b) => b.happenedAt - a.happenedAt);
  // Network delays can swap events that are close together, so one boot's events always follow its own count.
  const byBoot = new Map<string, CloudEvent[]>();
  for (const event of valid) byBoot.set(event.boot, [...(byBoot.get(event.boot) ?? []), event]);
  for (const list of byBoot.values()) list.sort((a, b) => a.count - b.count);
  const ordered = valid.map((event) => byBoot.get(event.boot)!.pop()!);
  return { events: ordered.slice(0, MAX_EVENTS).map(toAlert), invalid: all.length - valid.length };
}
