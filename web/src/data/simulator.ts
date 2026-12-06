import { MAX_EVENTS, prependEvent } from './model.ts';
import type { AlarmLevel, AlertEvent, DashboardState, Scenario, Target, Telemetry } from './model.ts';

const descriptions: Record<Exclude<Scenario, 'offline'>, { alarm: AlarmLevel; title: string; detail: string; source: AlertEvent['source'] }> = {
  clear: { alarm: 'normal', title: 'Monitoring area clear', detail: 'No targets detected. Door is closed.', source: 'System' },
  presence: { alarm: 'warning', title: 'Motion in monitored area', detail: 'Target T01 detected outside the demo restricted zone.', source: 'Radar' },
  intrusion: { alarm: 'critical', title: 'Restricted zone entered', detail: 'Target T01 detected inside the demo restricted zone.', source: 'Radar' },
  door: { alarm: 'critical', title: 'Door opened while armed', detail: 'Door sensor triggered independently of radar detection.', source: 'Door sensor' },
  multiple: { alarm: 'warning', title: 'Multiple targets detected', detail: 'Three targets moving in the monitored area.', source: 'Radar' },
  fault: { alarm: 'unknown', title: 'Radar data unavailable', detail: 'Area occupancy is unknown. Inspect the sensor connection.', source: 'Radar' },
};

export class Simulator {
  private startedAt: number;
  private eventSequence = 0;
  private state: DashboardState;

  constructor(now = Date.now()) {
    this.startedAt = now;
    this.state = {
      scenario: 'presence', paused: false, transportConnected: true,
      telemetry: {
        version: 'simulation-v0', sequence: 0, emittedAt: now, uptimeMs: 0,
        alarm: 'warning', reason: descriptions.presence.detail,
        armed: true, door: 'closed', radarValid: true, targets: [],
      },
      events: [
        this.event(now - 12000, descriptions.presence),
        this.event(now - 94000, descriptions.clear),
        this.event(now - 166000, descriptions.door),
        this.event(now - 242000, descriptions.clear),
      ],
    };
    this.tick(now);
  }

  snapshot(): DashboardState { return structuredClone(this.state); }

  setScenario(scenario: Scenario, now = Date.now()): DashboardState {
    if (scenario === this.state.scenario) return this.snapshot();
    const wasOffline = !this.state.transportConnected;
    this.state.scenario = scenario;
    this.state.paused = false;
    this.state.transportConnected = scenario !== 'offline';
    const info = scenario === 'offline'
      ? { alarm: 'unknown' as const, title: 'Telemetry connection lost', detail: 'Displaying last known readings. Current area state is unknown.', source: 'System' as const }
      : descriptions[scenario];
    this.state.events = prependEvent(this.state.events, this.event(now, info));
    if (wasOffline && scenario !== 'offline') {
      this.state.events = prependEvent(this.state.events, this.event(now, {
        alarm: 'normal', title: 'Telemetry reconnected', detail: 'A fresh simulation frame has been received.', source: 'System',
      }));
    }
    // Remove old scenario trails; a new scenario is a new simulated scene.
    if (scenario !== 'offline') this.state.telemetry.targets = [];
    return this.tick(now);
  }

  setPaused(paused: boolean, now = Date.now()): DashboardState {
    this.state.paused = paused;
    return paused ? this.snapshot() : this.tick(now);
  }

  tick(now = Date.now()): DashboardState {
    if (this.state.paused || !this.state.transportConnected) return this.snapshot();
    const scenario = this.state.scenario as Exclude<Scenario, 'offline'>;
    const info = descriptions[scenario];
    const previous = this.state.telemetry;
    const seconds = (now - this.startedAt) / 1000;
    const targets: Target[] = [];
    const count = scenario === 'multiple' ? 3 : ['presence', 'intrusion'].includes(scenario) ? 1 : 0;
    for (let i = 0; i < count; i++) {
      const id = `T0${i + 1}`;
      // These are illustrative metres in a frontend demo, not LD2450 conversion rules.
      const x = scenario === 'intrusion' ? Math.sin(seconds * 0.36) * 0.45
        : [-2.15, 1.95, 0.4][i] + Math.sin(seconds * 0.31 + i * 2) * 0.42;
      const y = scenario === 'intrusion' ? 4.35 + Math.cos(seconds * 0.28) * 0.35
        : [2.6, 3.25, 1.4][i] + Math.cos(seconds * 0.28 + i) * 0.45;
      const old = previous.targets.find((target) => target.id === id);
      targets.push({ id, x, y, speed: 0.15 + Math.abs(Math.sin(seconds * 0.31 + i)) * 0.25,
        trail: [...(old?.trail ?? []), { x, y }].slice(-16) });
    }
    const telemetry: Telemetry = {
      version: 'simulation-v0', sequence: previous.sequence + 1, emittedAt: now,
      uptimeMs: now - this.startedAt, alarm: info.alarm, reason: info.detail,
      armed: true, door: scenario === 'door' ? 'open' : 'closed',
      radarValid: scenario !== 'fault', targets,
    };
    this.state.telemetry = telemetry;
    this.state.events = this.state.events.slice(0, MAX_EVENTS);
    return this.snapshot();
  }

  private event(at: number, info: { alarm: AlarmLevel; title: string; detail: string; source: AlertEvent['source'] }): AlertEvent {
    return { id: `demo-${at}-${++this.eventSequence}`, at, level: info.alarm, title: info.title, detail: info.detail, source: info.source };
  }
}
