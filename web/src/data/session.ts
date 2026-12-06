import { createLiveSource, loadLater } from './live.ts';
import { createGatewaySource, createLocalSource } from './source.ts';
import type { DataSource, LiveDataSource } from './source.ts';

type Settings = Record<string, unknown>;

/** If it cannot connect, it shows Offline and the reason, never simulated data. */
function createFirebaseSource(settings: Settings): LiveDataSource {
  const device = String(settings.VITE_SONGJAI_DEVICE || 'songjai-1');
  return createLiveSource(loadLater(device, async () => {
    if (!/^songjai-[a-z0-9]+$/.test(device)) throw new Error('VITE_SONGJAI_DEVICE must look like songjai-1.');
    const missing: string[] = [];
    const need = (name: string) => {
      const value = settings[name];
      if (typeof value === 'string' && value) return value;
      missing.push(name);
      return '';
    };
    const config = {
      apiKey: need('VITE_FIREBASE_API_KEY'), appId: need('VITE_FIREBASE_APP_ID'),
      projectId: need('VITE_FIREBASE_PROJECT_ID'), databaseURL: need('VITE_FIREBASE_DATABASE_URL'),
    };
    if (missing.length) throw new Error(`Firebase settings are missing: ${missing.join(', ')}. See web/README.md.`);
    // Over http://, the login token would not be encrypted.
    if (!config.databaseURL.startsWith('https://')) throw new Error('VITE_FIREBASE_DATABASE_URL must start with https://.');
    // The ports are set in firebase/firebase.json. A built site never uses the emulators.
    const emulator = import.meta.env.DEV && settings.VITE_FIREBASE_EMULATOR === '1'
      ? { auth: '127.0.0.1:9109', database: '127.0.0.1:9010' } : undefined;
    const { createFirebaseClient } = await import('./firebase.ts');
    return createFirebaseClient({ ...config, device, emulator });
  }));
}

export function createSource(setting: string | undefined, settings: Settings = import.meta.env): DataSource {
  if (!setting || setting === 'local') return createLocalSource();
  if (setting === 'gateway') return createGatewaySource();
  if (setting === 'firebase') return createFirebaseSource(settings);
  // A typing mistake must not quietly show simulated data.
  throw new Error(`Unknown VITE_DATA_SOURCE "${setting}". Use local, gateway or firebase.`);
}

// Both presentations use the same session. Switching views does not reset history.
export const dashboardSource = createSource(import.meta.env.VITE_DATA_SOURCE);
