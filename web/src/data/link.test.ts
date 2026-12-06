import { describe, expect, it } from 'vitest';
import { crc16, formatLine, LineReader, parseLine } from './link.ts';
import type { LinkMessage } from './link.ts';
import { telemetryLines as examples } from './telemetry.fixtures.ts';

const bytes = (text: string) => new TextEncoder().encode(text);
const sign = (json: string) => `${json}*${crc16(json)}`;
const base: LinkMessage = { v: 1, seq: 1, up: 2, alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live', t: [] };
const changed = (change: object) => sign(JSON.stringify({ ...base, ...change }));

describe('STM32 to ESP32 message', () => {
  it('uses the CRC named in the contract', () => {
    expect(crc16('123456789')).toBe('29B1');
  });
  it('reads each sample telemetry line and writes it back unchanged', () => {
    expect(examples).toHaveLength(4);
    for (const line of examples) {
      const message = parseLine(line);
      expect(message).not.toBeNull();
      expect(formatLine(message!)).toBe(line);
    }
  });
  it('keeps nobody detected apart from a radar that is not working', () => {
    expect(parseLine(examples[1])!.t).toEqual([]);
    expect(parseLine(examples[2])).not.toHaveProperty('t');
    expect(parseLine(examples[3])).toMatchObject({ alarm: 'critical', door: 'open', radar: 'stale' });
  });
  it('leaves armed out unless the STM32 sends it', () => {
    expect(parseLine(examples[0])).not.toHaveProperty('armed');
    expect(parseLine(changed({ armed: false }))!.armed).toBe(false);
  });
  it('rejects a damaged line wherever the damage is', () => {
    const line = examples[0];
    for (let i = 0; i < line.length; i++) {
      const damaged = line.slice(0, i) + String.fromCharCode(line.charCodeAt(i) ^ 1) + line.slice(i + 1);
      expect(parseLine(damaged), `byte ${i}`).toBeNull();
      expect(parseLine(line.slice(0, i)), `cut at ${i}`).toBeNull();
    }
  });
  it('rejects bad versions, types and ranges even when the CRC is right', () => {
    const bad: object[] = [
      { v: 2 }, { v: '1' }, { seq: -1 }, { seq: 4294967296 }, { seq: 1.5 }, { seq: undefined }, { up: '2' }, { up: 4294967296 },
      { alarm: 'safe' }, { reason: 'other' }, { door: 'unknown' }, { door: null }, { radar: 'on' }, { armed: 1 }, { armed: null },
      { t: undefined }, { t: null }, { t: {} }, { radar: 'stale' }, { t: [[0, 1, 1, 1]] }, { t: [[4, 1, 1, 1]] }, { t: [[1, 1, 1]] },
      { t: [[1, 1, 1, 1], [1, 2, 2, 2]] }, { t: [[1, 40000, 1, 1]] }, { t: [[1, 1.5, 1, 1]] }, { t: [[1, '1', 1, 1]] },
      { t: [[1, 0, 1, 1], [2, 0, 1, 1], [3, 0, 1, 1], [1, 0, 1, 1]] },
    ];
    for (const change of bad) expect(parseLine(changed(change)), JSON.stringify(change)).toBeNull();
    for (const json of ['{}', '{"v":1', '{bad}']) expect(parseLine(sign(json))).toBeNull();
    expect(parseLine(changed({}))).toEqual(base);
  });
  it('accepts the largest values, and that line still fits the buffer', () => {
    const t: LinkMessage['t'] = [[1, -32768, -32768, -32768], [2, -32768, -32768, -32768], [3, -32768, -32768, -32768]];
    const line = formatLine({ ...base, seq: 4294967295, up: 4294967295, alarm: 'critical', reason: 'restricted_depth', t, armed: false });
    expect(parseLine(line)).not.toBeNull();
    expect(line.length + 1).toBe(219);
  });
});

describe('line reader', () => {
  it('joins lines that arrive one byte at a time', () => {
    const reader = new LineReader();
    const seen = [...bytes(examples.join('\n') + '\n')].flatMap((byte) => reader.push(Uint8Array.of(byte)));
    expect(seen.map((message) => message.seq)).toEqual([1042, 1043, 1044, 1045]);
    expect(reader.rejected).toBe(0);
  });
  it('recovers on the next line after starting mid-line, noise, or a bad CRC', () => {
    const reader = new LineReader();
    const seen = reader.push(bytes(`${examples[0].slice(40)}\n\n${examples[1].slice(0, -1)}0\n${examples[2]}\n`));
    expect(seen.map((message) => message.seq)).toEqual([1044]);
    expect(reader.rejected).toBe(2);
    expect(reader.push(Uint8Array.of(0, 255, 200, 10))).toEqual([]);
    expect(reader.rejected).toBe(3);
    expect(reader.push(bytes(`${examples[3]}\n`))).toHaveLength(1);
  });
  it('skips an overlong line to its newline and counts it once', () => {
    const reader = new LineReader();
    // The end of the long line is a valid message, and must not be accepted.
    expect(reader.push(bytes('x'.repeat(5000) + examples[0] + '\n' + examples[1] + '\n')).map((message) => message.seq)).toEqual([1043]);
    expect(reader.rejected).toBe(1);
  });
  it('accepts up to 255 characters and rejects 256', () => {
    const padded = (length: number) => {
      const json = JSON.stringify(base);
      return sign(json.slice(0, -1) + ' '.repeat(length - json.length - 5) + '}');
    };
    const reader = new LineReader();
    expect(padded(255)).toHaveLength(255);
    expect(reader.push(bytes(padded(255) + '\n'))).toHaveLength(1);
    expect(reader.push(bytes(padded(256) + '\n'))).toHaveLength(0);
    expect(reader.rejected).toBe(1);
  });
});
