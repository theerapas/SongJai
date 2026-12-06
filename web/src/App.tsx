import { useEffect, useState } from 'react';
import { Activity, ArrowLeft, FlaskConical, Pause, Play, Radar, Settings, X } from 'lucide-react';
import { dashboardSource as source } from './data/session.ts';
import { feedStatus, scenarios } from './data/model.ts';
import type { DashboardState } from './data/model.ts';
import { Account } from './Account.tsx';
import { EventLog, RadarMap } from './Readouts.tsx';

// Device data is read-only, so only simulated data has controls.
const simulation = source.kind === 'live' ? null : source;
const live = source.kind === 'live' ? source : null;

export default function FlatDashboard() {
  const [state, setState] = useState<DashboardState | null>(null);
  const [, setClock] = useState(0);
  const [selected, setSelected] = useState('T01');
  const [allEvents, setAllEvents] = useState(false);
  const [controls, setControls] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => source.subscribe(setState), []);
  useEffect(() => { const timer = setInterval(() => setClock(Date.now()), 500); return () => clearInterval(timer); }, []);
  async function act(action: () => Promise<void>) {
    setBusy(true); setError('');
    try { await action(); } catch (e) { setError(e instanceof Error ? e.message : 'Command failed'); }
    finally { setBusy(false); }
  }
  if (!state) return <main className="flat-shell"><p>Waiting for telemetry. Gateway mode needs the local mock server.</p></main>;
  // Read the clock on every update, because browsers slow the timer above in background tabs.
  const now = Date.now() + (state.clockOffsetMs ?? 0);
  const feed = feedStatus(state, now);
  const fresh = feed === 'online';
  const radarValid = fresh && state.telemetry.radarValid;
  const alarm = fresh ? state.telemetry.alarm : 'unknown';
  const target = state.telemetry.targets.find((item) => item.id === selected) ?? state.telemetry.targets[0];
  return <main className="flat-shell">
    <header className="flat-header"><div><span className="flat-brand">SONGJAI</span><span className="sim-tag">{state.device?.toUpperCase() ?? 'SIM'}</span></div>{simulation && <button className="icon-button" aria-label="Simulation controls" aria-expanded={controls} onClick={() => setControls(!controls)}><Settings size={18} /></button>}{live && state.account && <Account source={live} account={state.account} />}</header>
    <div className="flat-status" aria-label="System status">
      <span><i className={`status-dot ${alarm}`} /><strong className={alarm}>{alarm.toUpperCase()}</strong></span>
      <span>DOOR <b>{fresh ? state.telemetry.door.toUpperCase() : 'UNKNOWN'}</b></span>
      <span>TARGETS <b>{radarValid ? state.telemetry.targets.length : '--'}</b></span>
      <span>FEED <b>{feed.toUpperCase()}</b></span>
      {!fresh && <span className="last-known">LAST ALARM {state.telemetry.alarm.toUpperCase()}</span>}
    </div>
    {error && <div className="error-banner" role="alert">{error}<button aria-label="Dismiss error" onClick={() => setError('')}><X size={16} /></button></div>}
    {state.notice && <div className="error-banner" role="status">{state.notice}</div>}
    {live && state.account === null && <section className="panel flat-sign-in"><div className="panel-heading"><h2>Sign in to see {state.device}</h2></div><Account source={live} account={null} /></section>}
    {simulation && controls && <section className="panel flat-controls"><div className="panel-heading"><h2><FlaskConical size={16} />Simulation</h2><button className="text-button" disabled={busy || state.scenario === 'offline'} onClick={() => void act(() => simulation.setPaused(!state.paused))}>{state.paused ? <Play size={13} /> : <Pause size={13} />}{state.paused ? 'Resume' : 'Pause'}</button></div><div className="scenario-grid">{scenarios.map((scenario) => <button key={scenario.id} className={`scenario-button ${state.scenario === scenario.id ? 'selected' : ''}`} aria-pressed={state.scenario === scenario.id} disabled={busy} onClick={() => void act(() => simulation.setScenario(scenario.id))}>{scenario.label}</button>)}</div><p className="compact-note">{state.paused ? 'Paused. Stale after 5 seconds.' : simulation.kind === 'local' ? 'Browser simulator' : 'Mock gateway'}</p></section>}
    {!allEvents && <section className="panel flat-radar"><div className="panel-heading"><h2><Radar size={16} />Radar</h2><span className="muted">{radarValid ? `${state.telemetry.targets.length} TARGETS` : 'UNAVAILABLE'}</span></div><RadarMap targets={state.telemetry.targets} selected={selected} onSelect={setSelected} unavailable={!radarValid} feed={feed} device={state.device} /><div className="flat-targets">{radarValid && target ? <><select aria-label="Selected target" value={target.id} onChange={(event) => setSelected(event.target.value)}>{state.telemetry.targets.map((item) => <option key={item.id}>{item.id}</option>)}</select><span>X {target.x.toFixed(2)} m</span><span>Y {target.y.toFixed(2)} m</span><span>{target.speed.toFixed(2)} m/s</span></> : <span>{radarValid ? 'No targets' : 'Occupancy unknown'}</span>}</div></section>}
    {allEvents && <button className="text-button flat-back" onClick={() => setAllEvents(false)}><ArrowLeft size={14} />Overview</button>}
    <EventLog events={state.events} now={now} device={state.device} full={allEvents} onViewAll={() => setAllEvents(true)} />
    <footer className="flat-footer"><span><Activity size={12} />{state.telemetry.emittedAt ? `${Math.max(0, Math.floor((now - state.telemetry.emittedAt) / 1000))}s since last ${state.device ? 'update' : 'frame'}` : 'No data received yet'}</span><span>{state.device ? 'READ ONLY' : 'SIMULATION ONLY'}</span></footer>
  </main>;
}
