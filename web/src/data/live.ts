import { readState, toAlerts, toTelemetry } from './cloud.ts';
import type { CloudState } from './cloud.ts';
import type { AlertEvent, DashboardState } from './model.ts';
import type { LiveDataSource } from './source.ts';

export type LiveHandlers = {
  /** The signed-in account's email, or null when signed out */
  account(value: string | null): void;
  /** `.info/connected` */
  connected(value: boolean): void;
  /** `.info/serverTimeOffset` in ms */
  clockOffset(value: number): void;
  /** `state`, or null if there is none */
  state(value: unknown): void;
  /** The newest events by `at`, as an object keyed by event ID, or null if there are none */
  events(value: unknown): void;
  /** Reading stopped. `refused` means this account may not read the device. */
  failed(message: string, refused?: boolean): void;
};
/** The connection to Firebase. Some tests use a fake one. */
export type LiveClient = {
  /** Shown in place of the SIM tag, so a test device cannot look like the real one. */
  device: string;
  subscribe(handlers: LiveHandlers): () => void;
  /** Fails with a message to show the viewer. */
  signIn(email: string, password: string): Promise<void>;
  signOut(): Promise<void>;
};

/** Loads the client when it is first used, so other data sources never download it. */
export function loadLater(device: string, load: () => Promise<LiveClient>): LiveClient {
  let loading: Promise<LiveClient> | undefined;
  const get = () => loading ??= load().catch((error) => {
    // The next use tries again.
    loading = undefined;
    throw error;
  });
  return {
    device,
    subscribe(handlers) {
      let left = false;
      let stop: (() => void) | undefined;
      get().then((client) => { if (!left) stop = client.subscribe(handlers); }).catch((error) => {
        if (!left) handlers.failed(error instanceof Error ? error.message : 'Could not load Firebase.');
      });
      return () => { left = true; stop?.(); };
    },
    signIn: async (email, password) => (await get()).signIn(email, password),
    signOut: async () => (await get()).signOut(),
  };
}

/** Read-only device data. It never falls back to simulated data. */
export function createLiveSource(client: LiveClient): LiveDataSource {
  const listeners = new Set<(state: DashboardState) => void>();
  let stop: (() => void) | undefined;
  let account: string | null | undefined;
  let connected = false;
  let clockOffset: number | undefined;
  let state: CloudState | null = null;
  let events: AlertEvent[] = [];
  let invalidState = false, invalidEvents = 0, failure = '';

  function snapshot(): DashboardState {
    const notice = [
      failure,
      invalidState && 'The latest status record is invalid and was ignored.',
      invalidEvents && `Ignored ${invalidEvents} invalid history ${invalidEvents === 1 ? 'record' : 'records'}.`,
    ].filter(Boolean).join(' ');
    return {
      device: client.device, account, telemetry: toTelemetry(state), events, scenario: null, paused: false,
      // Without Firebase's clock there is no safe way to tell how old a status is.
      transportConnected: connected && clockOffset !== undefined,
      linkStale: state?.link !== 'live', clockOffsetMs: clockOffset ?? 0,
      ...(notice ? { notice } : {}),
    };
  }
  /** Nothing may stay on screen for someone who cannot read it. */
  function clear() {
    connected = false;
    clockOffset = undefined;
    state = null;
    events = [];
    invalidState = false;
    invalidEvents = 0;
    failure = '';
  }
  const emit = () => { const next = snapshot(); listeners.forEach((listener) => listener(next)); };

  return {
    kind: 'live',
    subscribe(listener) {
      listeners.add(listener);
      listener(snapshot());
      if (!stop) {
        failure = '';
        stop = client.subscribe({
          account(value) {
            if (value !== account) clear();
            account = value;
            emit();
          },
          connected(value) { connected = value; emit(); },
          clockOffset(value) { clockOffset = Number.isFinite(value) ? value : undefined; emit(); },
          state(value) {
            const next = readState(value);
            // Keep the last valid status. Its age then marks it stale.
            if (next) state = next;
            invalidState = !next && value !== null && value !== undefined;
            emit();
          },
          events(value) { ({ events, invalid: invalidEvents } = toAlerts(value)); emit(); },
          failed(message, refused) {
            if (refused) clear();
            connected = false;
            failure = message;
            emit();
          },
        });
      }
      return () => {
        if (!listeners.delete(listener) || listeners.size) return;
        stop?.();
        stop = undefined;
        // Readings are kept, but they cannot look current until Firebase reconnects.
        connected = false;
        clockOffset = undefined;
      };
    },
    signIn: (email, password) => client.signIn(email, password),
    signOut: () => client.signOut(),
  };
}
