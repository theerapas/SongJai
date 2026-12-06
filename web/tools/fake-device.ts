// Sends made-up readings to Firebase until stopped with Ctrl+C. No boards are needed.
// Run with `npm run fake:device`. See web/README.md for the settings.
import { randomBytes } from 'node:crypto';
import { formatLine } from '../src/data/link.ts';
import type { LinkMessage } from '../src/data/link.ts';
import { Bridge } from './bridge.ts';
import { Sender } from './sender.ts';

// Made-up readings must never go to songjai-1, so this cannot be changed by a setting.
const device = 'songjai-test';
type Status = Omit<LinkMessage, 'v' | 'seq' | 'up' | 't'>;
type Scene = { name: string; seconds: number; status?: Status; person?: (part: number) => [x: number, y: number, speed: number] };

const normal: Status = { alarm: 'normal', reason: 'clear', door: 'closed', radar: 'live' };
// Positions are in mm and speeds in cm/s, from the radar. How they match the room is not known yet.
const scenes: Scene[] = [
  { name: 'nobody detected', seconds: 8, status: normal },
  { name: 'movement', seconds: 10, status: { ...normal, alarm: 'warning', reason: 'movement' }, person: (part) => [Math.round(1500 - 3000 * part), 3000, 30] },
  { name: 'restricted area', seconds: 6, status: { ...normal, alarm: 'critical', reason: 'restricted_depth' }, person: (part) => [-400, Math.round(1500 - 600 * part), -10] },
  { name: 'door open', seconds: 6, status: { ...normal, alarm: 'critical', reason: 'door_open', door: 'open' } },
  { name: 'radar not responding', seconds: 6, status: { alarm: 'unknown', reason: 'radar_stale', door: 'closed', radar: 'stale' } },
  { name: 'STM32 unplugged', seconds: 6 },
];

const missing: string[] = [];
function need(name: string) {
  const value = process.env[name];
  if (!value) missing.push(name);
  return value ?? '';
}
const apiKey = need('VITE_FIREBASE_API_KEY'), databaseURL = need('VITE_FIREBASE_DATABASE_URL');
const email = need('SONGJAI_TEST_EMAIL'), password = need('SONGJAI_TEST_PASSWORD');
if (missing.length) {
  console.error(`Missing settings: ${missing.join(', ')}. See web/README.md.`);
  process.exit(1);
}
const emulator = process.env.VITE_FIREBASE_EMULATOR === '1';
const sender = new Sender({
  apiKey, email, password, device,
  // The ports are set in firebase/firebase.json.
  databaseURL: emulator ? `http://127.0.0.1:9010/?ns=${new URL(databaseURL).hostname.split('.')[0]}` : databaseURL,
  authEmulator: emulator ? '127.0.0.1:9109' : undefined,
});
const bridge = new Bridge(randomBytes(4).toString('hex'));
const now = () => performance.now();

const start = now();
let seq = 0, index = -1, sceneStart = 0;
function sendLine() {
  if (index < 0 || now() - sceneStart >= scenes[index].seconds * 1000) {
    index = (index + 1) % scenes.length;
    sceneStart = now();
    console.log(`Scene: ${scenes[index].name}`);
  }
  const { status, person, seconds } = scenes[index];
  if (!status) return;
  const t: LinkMessage['t'] = person ? [[1, ...person((now() - sceneStart) / (seconds * 1000))]] : [];
  const message: LinkMessage = { v: 1, seq: seq++, up: Math.floor(now() - start), ...status, ...(status.radar === 'live' ? { t } : {}) };
  bridge.receive(new TextEncoder().encode(formatLine(message) + '\n'), now());
}

console.log(`Sending made-up readings to ${device}${emulator ? ' in the local emulator' : ''}. Press Ctrl+C to stop.`);
sendLine();
setInterval(sendLine, 500);
let problem = '';
for (;;) {
  const write = bridge.next(now());
  if (!write) { await new Promise((resolve) => setTimeout(resolve, 50)); continue; }
  bridge.done(await sender.send(write), now());
  if (sender.problem !== problem) {
    problem = sender.problem;
    console.log(problem ? `${problem} Retrying.` : 'Sending again.');
  }
}
