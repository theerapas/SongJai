import type { DashboardState, Scenario } from './model.ts';
import { Simulator } from './simulator.ts';

interface Feed { subscribe(listener: (state: DashboardState) => void): () => void }
/** Device data. It is read-only, so it has no controls. */
export interface LiveDataSource extends Feed {
  kind: 'live';
  /** Fails with a message to show the viewer. */
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
}
export interface SimulatedDataSource extends Feed {
  kind: 'local' | 'gateway';
  setScenario(scenario: Scenario): Promise<void>;
  setPaused(paused: boolean): Promise<void>;
}
export type DataSource = LiveDataSource | SimulatedDataSource;

export function createLocalSource(): SimulatedDataSource {
  const simulator = new Simulator();
  const listeners = new Set<(state: DashboardState) => void>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const emit = (state: DashboardState) => listeners.forEach((listener) => listener(state));
  return {
    kind: 'local',
    subscribe(listener) {
      listeners.add(listener);
      listener(simulator.snapshot());
      if (!timer) timer = setInterval(() => emit(simulator.tick()), 500);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) { clearInterval(timer); timer = undefined; }
      };
    },
    async setScenario(scenario) { emit(simulator.setScenario(scenario)); },
    async setPaused(paused) { emit(simulator.setPaused(paused)); },
  };
}

export function createGatewaySource(): SimulatedDataSource {
  return {
    kind: 'gateway',
    subscribe(listener) {
      let last: DashboardState | undefined;
      const stream = new EventSource('/api/stream');
      stream.onmessage = (message) => {
        try {
          const state = JSON.parse(message.data) as DashboardState;
          // Only the bundled mock gateway is supported; real cloud input needs a validated adapter.
          if (state.telemetry?.version !== 'simulation-v0') return;
          last = state;
          listener(state);
        } catch { /* Ignore an incomplete demo message; the freshness timer will reveal the gap. */ }
      };
      stream.onerror = () => {
        if (last) listener({ ...last, transportConnected: false });
      };
      return () => stream.close();
    },
    async setScenario(scenario) { await command({ scenario }); },
    async setPaused(paused) { await command({ paused }); },
  };
}

async function command(body: { scenario?: Scenario; paused?: boolean }) {
  const response = await fetch('/api/simulation', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok) throw new Error('The mock gateway could not apply the scenario. Check that it is running.');
}
