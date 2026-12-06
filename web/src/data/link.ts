// STM32 to ESP32 message format v1.
import type { AlarmLevel } from './model.ts';

export const LINK_VERSION = 1;
/** Receive buffer size on the ESP32. A longer line is skipped up to its newline. */
export const LINE_BUFFER = 256;
export const alarms = ['normal', 'warning', 'critical', 'unknown'] as const satisfies readonly AlarmLevel[];
export const reasons = ['clear', 'movement', 'door_open', 'restricted_depth', 'radar_stale'] as const;
export type Reason = (typeof reasons)[number];
/** Position in mm and speed in cm/s as the radar reports them. A slot is not a person. */
export type LinkTarget = [slot: number, x: number, y: number, speed: number];
export type LinkMessage = {
  v: 1;
  seq: number;
  up: number;
  alarm: AlarmLevel;
  reason: Reason;
  door: 'open' | 'closed';
  radar: 'live' | 'stale';
  /** Present only when the radar is live. An empty list means nobody was detected. */
  t?: LinkTarget[];
  /** Missing means unknown. */
  armed?: boolean;
};

/** CRC-16/CCITT-FALSE: polynomial 0x1021, initial value 0xFFFF. */
export function crc16(text: string): string {
  let crc = 0xffff;
  for (let i = 0; i < text.length; i++) {
    crc ^= text.charCodeAt(i) << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

/** One line, without the newline that ends it. */
export function formatLine(message: LinkMessage): string {
  const json = JSON.stringify(message);
  return `${json}*${crc16(json)}`;
}

const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
export const isUint32 = (value: unknown): value is number => whole(value, 0, 0xffffffff);
// 16-bit radar words decode to at most +/-32768. This is a type limit, not the radar's real range.
export const isInt16 = (value: unknown): value is number => whole(value, -32768, 32768);
export const oneOf = <T extends string>(list: readonly T[], value: unknown): value is T =>
  (list as readonly unknown[]).includes(value);

function isTargetList(value: unknown): value is LinkTarget[] {
  if (!Array.isArray(value) || value.length > 3) return false;
  const slots = new Set<unknown>();
  return value.every((item) => {
    if (!Array.isArray(item) || item.length !== 4) return false;
    const [slot, x, y, speed] = item as unknown[];
    if (!whole(slot, 1, 3) || slots.has(slot)) return false;
    slots.add(slot);
    return isInt16(x) && isInt16(y) && isInt16(speed);
  });
}

/** Returns the message, or null if the line must be ignored. */
export function parseLine(line: string): LinkMessage | null {
  const match = /^(\{[\x20-\x7e]*\})\*([0-9A-F]{4})$/.exec(line);
  if (!match || crc16(match[1]) !== match[2]) return null;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(match[1]) as Record<string, unknown>; } catch { return null; }
  const { v, seq, up, alarm, reason, door, radar, t, armed } = raw;
  if (v !== LINK_VERSION || !isUint32(seq) || !isUint32(up)) return null;
  if (!oneOf(alarms, alarm) || !oneOf(reasons, reason)) return null;
  if (!oneOf(['open', 'closed'] as const, door) || !oneOf(['live', 'stale'] as const, radar)) return null;
  // A live radar always lists its targets, even when empty. A stale radar never does.
  if (radar === 'live' ? !isTargetList(t) : t !== undefined) return null;
  if (armed !== undefined && typeof armed !== 'boolean') return null;
  const message: LinkMessage = { v, seq, up, alarm, reason, door, radar };
  if (radar === 'live') message.t = t as LinkTarget[];
  if (armed !== undefined) message.armed = armed;
  return message;
}

/** Splits incoming bytes into messages with a fixed buffer, as the ESP32 does. */
export class LineReader {
  /** Lines thrown away: too long, not ASCII, bad CRC, or a bad version, type or range. */
  rejected = 0;
  private buffer = '';
  private skipping = false;

  push(chunk: Uint8Array): LinkMessage[] {
    const messages: LinkMessage[] = [];
    for (const byte of chunk) {
      if (byte === 0x0a) {
        // An overlong line was already counted when it overflowed. Blank lines are not errors.
        if (!this.skipping && this.buffer) {
          const message = parseLine(this.buffer);
          if (message) messages.push(message); else this.rejected++;
        }
        this.buffer = '';
        this.skipping = false;
      } else if (!this.skipping) {
        // One byte of the buffer stays free, as C needs it for the string end.
        if (this.buffer.length < LINE_BUFFER - 1) this.buffer += String.fromCharCode(byte);
        else { this.buffer = ''; this.skipping = true; this.rejected++; }
      }
    }
    return messages;
  }
}
