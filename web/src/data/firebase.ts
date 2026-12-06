// The Firebase connection for device data. Only `VITE_DATA_SOURCE=firebase` loads this file.
import { FirebaseError, deleteApp, initializeApp } from 'firebase/app';
import {
  browserLocalPersistence, connectAuthEmulator, indexedDBLocalPersistence, initializeAuth,
  onAuthStateChanged, signInWithEmailAndPassword, signOut,
} from 'firebase/auth';
import { connectDatabaseEmulator, getDatabase, goOffline, goOnline, limitToLast, onValue, orderByChild, query, ref } from 'firebase/database';
import type { LiveClient, LiveHandlers } from './live.ts';
import { MAX_EVENTS } from './model.ts';

export type FirebaseSettings = {
  apiKey: string; appId: string; projectId: string; databaseURL: string;
  device: string;
  /** Local emulators, as host:port. */
  emulator?: { auth: string; database: string };
};

const signInErrors: Record<string, string> = {
  'auth/invalid-credential': 'The email or password is incorrect.',
  'auth/wrong-password': 'The email or password is incorrect.',
  'auth/user-not-found': 'The email or password is incorrect.',
  'auth/invalid-email': 'Enter a valid email address.',
  'auth/user-disabled': 'This account has been disabled.',
  'auth/too-many-requests': 'Too many attempts. Wait a few minutes, then try again.',
  'auth/network-request-failed': 'Could not reach Firebase. Check the internet connection.',
  'auth/operation-not-allowed': 'Email and password sign-in is not turned on in Firebase.',
};

/** `name` is only needed to run more than one client at a time. */
export function createFirebaseClient({ device, emulator, ...config }: FirebaseSettings, name?: string) {
  const app = initializeApp(config, name);
  // Stays signed in until the viewer signs out, including after the browser closes.
  const auth = initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] });
  const database = getDatabase(app);
  if (emulator) {
    connectAuthEmulator(auth, `http://${emulator.auth}`, { disableWarnings: true });
    const [host, port] = emulator.database.split(':');
    connectDatabaseEmulator(database, host, Number(port));
  }
  // Open connections are limited, so connect only while someone is signed in.
  goOffline(database);

  function read(handlers: LiveHandlers) {
    const stops: (() => void)[] = [];
    const stop = () => { stops.splice(0).forEach((end) => end()); goOffline(database); };
    const failed = (error: Error) => {
      // Stop both reads, even if Firebase only refused one.
      if (!stops.length) return;
      stop();
      if (/permission.denied/i.test(error.message)) {
        handlers.failed(`This account cannot read ${device}. Ask the project owner to add it as a viewer, then sign out and sign in again.`, true);
      } else handlers.failed('Firebase stopped sending data. Reload the page to try again.');
    };
    const events = query(ref(database, `devices/${device}/events`), orderByChild('at'), limitToLast(MAX_EVENTS));
    stops.push(
      onValue(ref(database, '.info/connected'), (item) => handlers.connected(item.val() === true)),
      onValue(ref(database, '.info/serverTimeOffset'), (item) => handlers.clockOffset(item.val())),
      onValue(ref(database, `devices/${device}/state`), (item) => handlers.state(item.val()), failed),
      onValue(events, (item) => handlers.events(item.val()), failed),
    );
    goOnline(database);
    return stop;
  }

  return {
    device,
    subscribe(handlers) {
      let stopReading: (() => void) | undefined;
      const stopAccount = onAuthStateChanged(auth, (user) => {
        stopReading?.();
        stopReading = undefined;
        handlers.account(user && (user.email ?? user.uid));
        if (user) stopReading = read(handlers);
      });
      return () => { stopAccount(); stopReading?.(); };
    },
    async signIn(email, password) {
      try { await signInWithEmailAndPassword(auth, email, password); }
      catch (error) {
        const code = error instanceof FirebaseError ? error.code : 'unknown error';
        throw new Error(signInErrors[code] ?? `Could not sign in (${code}).`);
      }
    },
    signOut: () => signOut(auth),
    close: () => deleteApp(app),
  } satisfies LiveClient & { close(): Promise<void> };
}
