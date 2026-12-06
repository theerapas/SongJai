import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import type { ErrorInfo, ReactNode, PointerEvent as ReactPointerEvent } from 'react';
import { ArrowLeft, ArrowRight, ChevronRight, CircleHelp, CircleUser, Expand, FlaskConical, Maximize, Pause, Play, Settings, ShieldAlert, X } from 'lucide-react';
import FlatDashboard from './App.tsx';
import { Account } from './Account.tsx';
import { EventLog, RadarMap } from './Readouts.tsx';
import { dashboardSource as source } from './data/session.ts';
import { feedStatus, scenarios } from './data/model.ts';
import type { DashboardState, AlarmLevel } from './data/model.ts';
import { canInspect, dragLook, stationKey, stations } from './room/navigation.ts';
import type { Look, Station } from './room/navigation.ts';
import { useRoomAudio } from './room/useRoomAudio.ts';
import './room/room.css';

const RoomCanvas = lazy(() => import('./room/RoomCanvas.tsx'));
const simulation = source.kind === 'live' ? null : source;
const live = source.kind === 'live' ? source : null;
type Panel = 'settings' | 'demo' | 'radar' | 'events' | 'alarm' | 'help' | 'account' | null;
const views: { id: Station; label: string }[] = [
  { id: 'desk', label: 'Desk' }, { id: 'door', label: 'Door' }, { id: 'radar', label: 'Radar' },
  { id: 'alarm', label: 'Alarm' }, { id: 'terminal', label: 'Log' },
];
const titles: Record<Exclude<Panel, null>, string> = { settings: 'Settings', demo: 'Simulation', radar: 'Radar', events: 'Events', alarm: 'Status', help: 'Controls', account: 'Account' };
class RoomBoundary extends Component<{ children: ReactNode; onExit: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(error: Error, info: ErrorInfo) { console.error('Room renderer:', error.message, info.componentStack); }
  render() { return this.state.failed ? <div className="room-loading"><ShieldAlert size={28} /><h2>3D unavailable</h2><button onClick={this.props.onExit}>Open dashboard <ArrowRight size={15} /></button></div> : this.props.children; }
}

export default function Experience() {
  const [mode, setMode] = useState<'room' | 'flat'>(() => new URLSearchParams(location.search).get('view') === 'flat' ? 'flat' : 'room');
  const [state, setState] = useState<DashboardState | null>(null);
  const [now, setNow] = useState(Date.now());
  const [station, setStation] = useState<Station>('desk');
  const [freeLook, setFreeLook] = useState(false);
  const [settled, setSettled] = useState(false);
  const [hovered, setHovered] = useState<Station | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [fontsReady, setFontsReady] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [atmosphere, setAtmosphere] = useState(!window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [lowQuality, setLowQuality] = useState(window.matchMedia('(max-width: 800px)').matches);
  const [invertY, setInvertY] = useState(false);
  const [selected, setSelected] = useState('T01');
  const focusedAt = useRef(0);
  const look = useRef<Look>({ ...stations.desk });
  const drag = useRef<{ id: number; x: number; y: number; capture: Element } | null>(null);
  const shell = useRef<HTMLDivElement>(null);
  const dataNow = Date.now() + (state?.clockOffsetMs ?? 0);
  const feed = state ? feedStatus(state, dataNow) : 'offline';
  const current = !!state && feed === 'online';
  const level: AlarmLevel = current ? state.telemetry.alarm : 'unknown';
  const audio = useRoomAudio(mode === 'room' ? level : 'unknown');
  const reportSettled = useCallback((ready: boolean) => setSettled(ready), []);
  const reportHover = useCallback((target: Station | null) => setHovered(target), []);
  useEffect(() => source.subscribe(setState), []);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 250); return () => clearInterval(timer); }, []);
  useEffect(() => { if (mode === 'flat') void audio.stop(); }, [mode]);
  useEffect(() => {
    let active = true;
    void Promise.all([document.fonts.load('400 24px "Special Elite"'), document.fonts.load('400 24px "Barlow Condensed"'), document.fonts.load('600 24px "Barlow Condensed"')]).catch(() => {}).finally(() => { if (active) setFontsReady(true); });
    return () => { active = false; };
  }, []);
  function focus(next: Station) {
    focusedAt.current = Date.now(); setStation(next); setFreeLook(false); setSettled(false);
    look.current = { ...stations[next] };
  }
  function interact(next: Station) {
    if (canInspect({ station, freeLook, settled, focusedAt: focusedAt.current }, next, Date.now())) {
      setPanel(next === 'radar' ? 'radar' : next === 'terminal' ? 'events' : 'alarm');
      return;
    }
    if (next === station && !freeLook && next !== 'desk') return;
    focus(next);
  }
  useEffect(() => {
    if (mode !== 'room') return;
    const keydown = (event: KeyboardEvent) => {
      if (event.target instanceof HTMLElement && event.target.closest('input,select,textarea,dialog')) return;
      if (panel) return;
      const next = stationKey(event.key);
      if (next) { event.preventDefault(); focus(next); }
      if (event.key === 'Home' || event.key === 'Escape') { event.preventDefault(); focus('desk'); }
      if (event.key === 'Enter' && !(event.target instanceof Element && event.target.closest('button,a'))) { event.preventDefault(); interact(station); }
      if (event.key.startsWith('Arrow')) {
        const dx = event.key === 'ArrowLeft' ? -25 : event.key === 'ArrowRight' ? 25 : 0;
        const dy = event.key === 'ArrowUp' ? -25 : event.key === 'ArrowDown' ? 25 : 0;
        look.current = dragLook(look.current, dx, dy); setFreeLook(true); event.preventDefault();
      }
    };
    window.addEventListener('keydown', keydown); return () => window.removeEventListener('keydown', keydown);
  }, [mode, panel, station, freeLook, settled]);
  function startDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (panel || event.button !== 0 || !(event.target instanceof Element) || event.target.closest('[data-room-ui]')) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, capture: event.target };
    event.target.setPointerCapture(event.pointerId);
  }
  function moveDrag(event: ReactPointerEvent<HTMLDivElement>) {
    if (!drag.current || drag.current.id !== event.pointerId) return;
    const dx = event.clientX - drag.current.x; const dy = event.clientY - drag.current.y;
    look.current = dragLook(look.current, dx, dy, invertY);
    if (Math.abs(dx) + Math.abs(dy) > 1) setFreeLook(true);
    drag.current = { ...drag.current, x: event.clientX, y: event.clientY };
  }
  function endDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const captured = drag.current?.capture; drag.current = null;
    if (captured?.hasPointerCapture(event.pointerId)) captured.releasePointerCapture(event.pointerId);
  }
  async function act(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Command failed'); }
    finally { setBusy(false); }
  }
  async function fullscreen() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await shell.current?.requestFullscreen(); }
    catch { setError('Fullscreen unavailable'); }
  }
  if (mode === 'flat') return <><button className="back-to-room" onClick={() => { setError(''); setHovered(null); setMode('room'); }}><ArrowLeft size={15} />Room</button><FlatDashboard /></>;
  const hint = hovered ?? (!freeLook && station !== 'desk' ? station : null);
  const hintReady = hint && canInspect({ station, freeLook, settled, focusedAt: focusedAt.current }, hint, now);
  const statusLabel = current ? level.toUpperCase() : feed.toUpperCase();
  return <div ref={shell} className={`night-room tone-${level} ${!atmosphere ? 'reduced-atmosphere' : ''}`}>
    <div className="room-viewport" onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={endDrag} role="region" tabIndex={0} aria-label="Security room. Drag or use arrows to look. First click focuses an instrument; second click inspects it.">
      <RoomBoundary onExit={() => setMode('flat')}><Suspense fallback={<div className="room-loading">Loading room</div>}>
        {state && fontsReady ? <RoomCanvas state={state} feed={feed} look={look} atmosphere={atmosphere} lowQuality={lowQuality} onInteract={interact} onHover={reportHover} onSettled={reportSettled} onReady={() => {}} onUnavailable={() => { setMode('flat'); setError('3D unavailable'); }} /> : <div className="room-loading">{state ? 'Loading room' : 'Waiting for telemetry'}</div>}
      </Suspense></RoomBoundary>
    </div>
    <div className="room-grain" aria-hidden="true" /><div className="room-vignette" aria-hidden="true" />
    <header className="room-header" data-room-ui>
      <div className="room-brand-group"><a href="#" className="night-brand" aria-label="SongJai desk" onClick={(event) => { event.preventDefault(); focus('desk'); }}>SONGJAI</a>{simulation ? <button className="sim-tag" onClick={() => setPanel('demo')} aria-label="Simulation controls">SIM</button> : <span className="sim-tag">{state?.device?.toUpperCase() ?? 'DEVICE'}</span>}{live && state?.account === null && <button className="sim-tag" onClick={() => setPanel('account')}>SIGN IN</button>}</div>
      <div className="room-header-actions"><button className={`alarm-hud ${level}`} onClick={() => setPanel('alarm')} aria-label={`Alarm status: ${level}. Feed ${feed}. Open details`}><span className="alarm-hud-light" />{statusLabel}{!current && state && <small>LAST {state.telemetry.alarm.toUpperCase()}</small>}</button><button className="room-icon" onClick={() => setPanel('settings')} aria-label="Settings"><Settings size={19} strokeWidth={1.5} /></button></div>
    </header>
    <span className="sr-only" role="status" aria-live="polite">Alarm {level}. Feed {feed}.</span>
    {hint && <button data-room-ui className="instrument-hint" onClick={() => interact(hint)} aria-label={`${hintReady ? 'Inspect' : 'Focus'} ${views.find((view) => view.id === hint)?.label}`}><span>{views.find((view) => view.id === hint)?.label}</span><small>{hintReady ? 'INSPECT' : station === hint && !freeLook ? 'FOCUSING' : 'FOCUS'}</small><ChevronRight size={12} /></button>}
    <nav className="station-nav" data-room-ui aria-label="Room stations">{views.map(({ id, label }, index) => <button key={id} className={station === id && !freeLook ? 'active' : ''} aria-pressed={station === id && !freeLook} onClick={() => interact(id)} title={`${index + 1}: ${label}`}><span>{index + 1}</span>{label}</button>)}</nav>
    {(error || audio.error || state?.notice) && <div className="room-error" role={error || audio.error ? 'alert' : 'status'}>
      {error || audio.error || state?.notice}
      {(error || audio.error) && <button onClick={() => { setError(''); audio.clearError(); }} aria-label="Dismiss message"><X size={14} /></button>}
    </div>}
    {panel && <RoomDialog title={titles[panel]} onClose={() => setPanel(null)} wide={panel === 'radar' || panel === 'events'}>
      {panel === 'settings' && <>
        <div className="setting-actions">{simulation && <button onClick={() => setPanel('demo')}><FlaskConical size={17} />Simulation<ChevronRight size={15} /></button>}{live && state?.account !== undefined && <button onClick={() => setPanel('account')}><CircleUser size={17} />Account<ChevronRight size={15} /></button>}<button onClick={() => { setPanel(null); setMode('flat'); }}><Expand size={17} />Dashboard<ChevronRight size={15} /></button><button onClick={() => void fullscreen()}><Maximize size={17} />Fullscreen<ChevronRight size={15} /></button><button onClick={() => setPanel('help')}><CircleHelp size={17} />Controls<ChevronRight size={15} /></button></div>
        <Toggle label="Audio" value={audio.enabled} onToggle={() => void audio.toggle()} />
        <Toggle label="Atmosphere" value={atmosphere} onToggle={() => setAtmosphere(!atmosphere)} />
        <Toggle label="Low quality" value={lowQuality} onToggle={() => setLowQuality(!lowQuality)} />
        <Toggle label="Invert vertical look" value={invertY} onToggle={() => setInvertY(!invertY)} />
      </>}
      {panel === 'account' && live && state?.account !== undefined && <Account source={live} account={state.account} onSignedIn={() => setPanel(null)} />}
      {panel === 'help' && <div className="room-manual"><p><kbd>Drag</kbd><span>Look around</span></p><p><kbd>1-5</kbd><span>Focus station</span></p><p><kbd>Click</kbd><span>Focus first. Click again to inspect.</span></p><p><kbd>Enter</kbd><span>Inspect focused station</span></p><p><kbd>Home</kbd><span>Return to desk</span></p><p><kbd>Esc</kbd><span>Close readout</span></p><small>{simulation ? 'Simulated data.' : 'Live device data.'} No hardware commands.</small></div>}
      {panel === 'demo' && simulation && state && <><div className="room-scenarios">{scenarios.map((scenario) => <button key={scenario.id} aria-pressed={state.scenario === scenario.id} className={state.scenario === scenario.id ? 'selected' : ''} disabled={busy} onClick={() => void act(() => simulation.setScenario(scenario.id))}><span>{scenario.label}</span><span className="scenario-check" /></button>)}</div><button className="room-pause" disabled={busy || state.scenario === 'offline'} onClick={() => void act(() => simulation.setPaused(!state.paused))}>{state.paused ? <Play size={14} /> : <Pause size={14} />}{state.paused ? 'Resume feed' : 'Pause feed'}</button>{state.paused && <p className="compact-note">Stale after 5 seconds.</p>}</>}
      {panel === 'radar' && state && <><div className="room-radar-readout"><RadarMap targets={state.telemetry.targets} selected={selected} onSelect={setSelected} unavailable={!current || !state.telemetry.radarValid} feed={feed} device={state.device} /></div><div className="room-target-list">{current && state.telemetry.radarValid && state.telemetry.targets.map((target) => <button key={target.id} className={selected === target.id ? 'selected' : ''} onClick={() => setSelected(target.id)}><strong>{target.id}</strong><span>X {target.x.toFixed(2)} m</span><span>Y {target.y.toFixed(2)} m</span><small>{target.speed.toFixed(2)} m/s</small></button>)}<span className="compact-note">{!current || !state.telemetry.radarValid ? 'Occupancy unknown' : !state.telemetry.targets.length ? 'No targets' : simulation ? 'Simulated coordinates' : 'Radar axes not mapped yet'}</span></div></>}
      {panel === 'events' && state && <EventLog events={state.events} now={dataNow} device={state.device} full onViewAll={() => {}} />}
      {panel === 'alarm' && state && <><div className={`room-alarm-readout ${level}`}><span className="status-dot" /><strong>{statusLabel}</strong></div><dl className="room-readings"><div><dt>Door</dt><dd>{current ? state.telemetry.door.toUpperCase() : 'UNKNOWN'}</dd></div><div><dt>Armed</dt><dd>{current && state.telemetry.armed !== null ? state.telemetry.armed ? 'YES' : 'NO' : 'UNKNOWN'}</dd></div><div><dt>Radar</dt><dd>{current && state.telemetry.radarValid ? 'VALID' : 'UNAVAILABLE'}</dd></div><div><dt>Feed</dt><dd>{feed.toUpperCase()}</dd></div>{!current && <div><dt>Last alarm</dt><dd>{state.telemetry.alarm.toUpperCase()}</dd></div>}</dl><p className="compact-note">{current ? state.telemetry.reason : 'Current conditions unknown.'}</p></>}
    </RoomDialog>}
  </div>;
}
function Toggle({ label, value, onToggle }: { label: string; value: boolean; onToggle: () => void }) {
  return <div className="room-option"><span>{label}</span><button role="switch" aria-label={label} aria-checked={value} onClick={onToggle}><span /></button></div>;
}
function RoomDialog({ title, children, onClose, wide }: { title: string; children: ReactNode; onClose: () => void; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { const dialog = ref.current!; dialog.showModal(); return () => dialog.close(); }, []);
  return <dialog ref={ref} className={`room-dialog ${wide ? 'wide' : ''}`} data-room-ui onCancel={onClose} aria-labelledby="room-dialog-title"><header className="room-dialog-header"><h2 id="room-dialog-title">{title}</h2><button onClick={onClose} aria-label="Close readout"><X size={19} /></button></header>{children}</dialog>;
}
