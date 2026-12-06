import { CanvasTexture, RepeatWrapping, SRGBColorSpace } from 'three';
import type { DashboardState, FeedStatus } from '../data/model.ts';

function random(seed: number) {
  let value = seed;
  return () => { value = (value * 1664525 + 1013904223) >>> 0; return value / 4294967296; };
}
function canvas(width: number, height: number) {
  const element = document.createElement('canvas'); element.width = width; element.height = height;
  const context = element.getContext('2d');
  if (!context) throw new Error('Canvas textures are unavailable');
  return { element, context };
}
function texture(element: HTMLCanvasElement) {
  const map = new CanvasTexture(element); map.colorSpace = SRGBColorSpace; return map;
}

export function surfaceTexture(kind: 'wall' | 'floor' | 'rust' | 'wood') {
  const { element, context: c } = canvas(512, 512);
  const rand = random(kind.length * 127);
  c.fillStyle = ({ wall: '#73706a', floor: '#414142', rust: '#74716e', wood: '#423c36' })[kind]; c.fillRect(0, 0, 512, 512);
  if (kind === 'wall') {
    c.fillStyle = '#3d3d3f'; c.fillRect(0, 277, 512, 235);
    c.fillStyle = '#262627'; c.fillRect(0, 271, 512, 8);
    for (let i = 0; i < 140; i++) {
      c.fillStyle = `rgba(34,28,15,${rand() * 0.14})`;
      c.fillRect(rand() * 512, rand() * 80, rand() * 24, rand() * 300);
    }
    for (let i = 0; i < 20; i++) {
      c.strokeStyle = '#292d2760'; c.lineWidth = rand() * 1.3;
      const x = rand() * 512; const y = rand() * 512;
      c.beginPath(); c.moveTo(x, y); c.lineTo(x + 12, y + 16); c.lineTo(x + 3, y + 35); c.lineTo(x + 20, y + 50); c.stroke();
    }
  }
  if (kind === 'floor') {
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) {
      c.fillStyle = (x + y) % 2 ? '#282829' : '#71706b';
      c.fillRect(x * 128 + 2, y * 128 + 2, 124, 124);
      c.strokeStyle = '#a4a18b13'; c.strokeRect(x * 128 + 5, y * 128 + 5, 117, 117);
    }
  }
  if (kind === 'wood') for (let i = 0; i < 100; i++) {
    c.strokeStyle = `rgba(12,12,7,${rand() * 0.4})`; c.lineWidth = rand() * 2;
    c.beginPath(); c.moveTo(0, rand() * 512); c.bezierCurveTo(150, rand() * 512, 350, rand() * 512, 512, rand() * 512); c.stroke();
  }
  for (let i = 0; i < 12000; i++) {
    c.fillStyle = rand() > 0.5 ? `rgba(0,0,0,${rand() * 0.2})` : `rgba(194,183,150,${rand() * 0.12})`;
    c.fillRect(rand() * 512, rand() * 512, rand() * 7, rand() * 4);
  }
  for (let i = 0; i < 75; i++) {
    c.fillStyle = kind === 'rust' ? `rgba(117,65,29,${rand() * 0.5})` : `rgba(20,21,15,${rand() * 0.12})`;
    c.beginPath(); c.ellipse(rand() * 512, rand() * 512, rand() * 45 + 2, rand() * 28 + 2, rand() * 5, 0, Math.PI * 2); c.fill();
  }
  const map = texture(element); map.wrapS = map.wrapT = RepeatWrapping;
  if (kind === 'wall') map.repeat.set(2.5, 1);
  if (kind === 'floor') map.repeat.set(3, 3);
  return map;
}

export function labelTexture(title: string, subtitle: string, paper = false) {
  const { element, context: c } = canvas(640, 240);
  const rand = random(title.length * 24);
  c.fillStyle = paper ? '#a19b8d' : '#222223'; c.fillRect(0, 0, 640, 240);
  c.strokeStyle = paper ? '#3b3834' : '#6d6d69'; c.lineWidth = 3; c.strokeRect(14, 14, 612, 212);
  c.fillStyle = paper ? '#2c2927' : '#b9b7ad'; c.textAlign = 'center';
  c.font = paper ? '400 42px "Special Elite", serif' : '600 56px "Barlow Condensed", sans-serif'; c.fillText(title, 320, 106, 572);
  c.font = '600 23px "Barlow Condensed", sans-serif'; c.fillText(subtitle, 320, 157, 570);
  for (let i = 0; i < 400; i++) { c.fillStyle = '#171d1840'; c.fillRect(rand() * 640, rand() * 240, rand() * 12, rand() * 3); }
  return texture(element);
}

export function createScreenTexture() {
  const { element } = canvas(768, 512); return texture(element);
}
const mono = (size: number) => `400 ${size}px "Barlow Condensed", sans-serif`;

export function drawScreen(map: CanvasTexture, type: 'radar' | 'terminal', state: DashboardState, feed: FeedStatus, elapsed: number) {
  const c = (map.image as HTMLCanvasElement).getContext('2d')!;
  const valid = feed === 'online'; const radarValid = valid && state.telemetry.radarValid;
  c.fillStyle = type === 'radar' ? '#06110a' : '#111112'; c.fillRect(0, 0, 768, 512);
  c.fillStyle = type === 'radar' ? '#83b58e' : '#aaa79c'; c.font = mono(18); c.textAlign = 'left';
  c.fillText(type === 'radar' ? 'SJ / RADAR TERMINAL' : 'SJ / INCIDENT ARCHIVE', 29, 35);
  c.textAlign = 'right'; c.fillStyle = type === 'radar' ? '#7a977a' : '#848077'; c.font = mono(14); c.fillText(state.device?.toUpperCase() ?? 'SIM', 738, 35);
  c.strokeStyle = type === 'radar' ? '#30523a' : '#3c3934'; c.beginPath(); c.moveTo(28, 51); c.lineTo(740, 51); c.stroke();
  if (type === 'radar') {
    c.save(); c.beginPath(); c.rect(35, 68, 700, 370); c.clip();
    c.strokeStyle = '#1c3d28'; c.lineWidth = 1;
    for (let x = 56; x < 768; x += 44) { c.beginPath(); c.moveTo(x, 64); c.lineTo(x, 443); c.stroke(); }
    for (let y = 80; y < 445; y += 36) { c.beginPath(); c.moveTo(30, y); c.lineTo(738, y); c.stroke(); }
    for (let r = 65; r <= 390; r += 65) { c.beginPath(); c.arc(384, 431, r, Math.PI, 0); c.strokeStyle = '#35623d'; c.stroke(); }
    if (!state.device) {
      c.setLineDash([6, 6]); c.strokeStyle = '#8d7951'; c.strokeRect(292, 107, 184, 121); c.setLineDash([]);
      c.fillStyle = '#8b835a'; c.font = mono(12); c.textAlign = 'center'; c.fillText('RESTRICTED / DEMO', 384, 130);
    }
    if (radarValid) {
      const angle = -Math.PI + (elapsed * 0.5 % Math.PI);
      const gradient = c.createRadialGradient(384, 431, 0, 384, 431, 400); gradient.addColorStop(0, '#97cd8a05'); gradient.addColorStop(1, '#97cd8a25');
      c.fillStyle = gradient; c.beginPath(); c.moveTo(384, 431); c.arc(384, 431, 390, angle - 0.23, angle); c.closePath(); c.fill();
      for (const target of state.telemetry.targets) {
        const x = 384 + target.x * 80; const y = 431 - target.y * 60;
        c.strokeStyle = '#79be8055'; c.beginPath(); target.trail.forEach((p, i) => { if (i) c.lineTo(384 + p.x * 80, 431 - p.y * 60); else c.moveTo(384 + p.x * 80, 431 - p.y * 60); }); c.stroke();
        c.fillStyle = '#b3ed9d18'; c.beginPath(); c.arc(x, y, 17, 0, Math.PI * 2); c.fill();
        c.strokeStyle = '#b3ed9d'; c.beginPath(); c.arc(x, y, 9, 0, Math.PI * 2); c.stroke();
        c.fillStyle = '#c1f3a8'; c.fillRect(x - 3, y - 3, 6, 6); c.font = mono(18); c.textAlign = 'left'; c.fillText(target.id, x + 15, y - 12);
      }
    } else {
      c.fillStyle = '#07110bec'; c.fillRect(160, 205, 450, 100); c.textAlign = 'center'; c.font = mono(28); c.fillStyle = '#b4ac85';
      c.fillText(feed === 'online' ? 'SENSOR UNAVAILABLE' : 'SIGNAL LOST', 384, 248); c.font = mono(15); c.fillText('OCCUPANCY UNKNOWN', 384, 278);
    }
    c.restore(); c.fillStyle = '#82b288'; c.font = mono(17); c.textAlign = 'left'; c.fillText(radarValid ? `TARGETS ${String(state.telemetry.targets.length).padStart(2, '0')}` : 'TARGETS --', 30, 477);
    c.font = mono(12); c.textAlign = 'right'; c.fillText(state.device ? 'RADAR AXES NOT MAPPED / METRES' : 'ILLUSTRATIVE COORDINATES / METRES', 738, 477);
  } else {
    c.textAlign = 'left'; c.fillStyle = '#9d9b8f'; c.font = mono(16); c.fillText('TIME', 30, 86); c.fillText('LEVEL', 150, 86); c.fillText('INCIDENT', 270, 86);
    state.events.slice(0, 6).forEach((event, i) => {
      const y = 126 + i * 51; c.font = mono(20); c.fillStyle = event.level === 'critical' ? '#d38c70' : event.level === 'warning' ? '#b6aa73' : '#aaa99d';
      const at = new Date(event.at).toLocaleTimeString('en-GB', { timeZone: 'Asia/Bangkok', hour12: false });
      c.fillText(at, 30, y); c.fillText(event.level.toUpperCase(), 150, y); c.fillText(event.title, 270, y, 460);
      c.strokeStyle = '#333330'; c.beginPath(); c.moveTo(30, y + 17); c.lineTo(738, y + 17); c.stroke();
    });
    c.font = mono(16); c.fillStyle = '#9a978b'; c.fillText(state.device ? 'ALERT HISTORY' : 'SESSION LOG / SIM', 30, 475);
  }
  // Static CRT scan lines add atmosphere without flashing the display.
  c.fillStyle = '#00000024'; for (let y = 0; y < 512; y += 4) c.fillRect(0, y, 768, 1);
  const vignette = c.createRadialGradient(384, 256, 120, 384, 256, 460); vignette.addColorStop(0, '#00000000'); vignette.addColorStop(1, '#00000066'); c.fillStyle = vignette; c.fillRect(0, 0, 768, 512);
  map.needsUpdate = true;
}
