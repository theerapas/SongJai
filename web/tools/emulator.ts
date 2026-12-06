// Helpers for tests that use the local Firebase emulators. Run them with `npm test` in `firebase/`.
import { randomUUID } from 'node:crypto';

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const databaseHost = process.env.FIREBASE_DATABASE_EMULATOR_HOST;
const project = 'demo-songjai';
/** The database that `firebase/database.rules.json` is loaded into. Other names have no rules. */
export const namespace = `${project}-default-rtdb`;
/** Undefined when the emulators are not running, so their tests are skipped. */
export const emulator = authHost && databaseHost ? { authHost, databaseHost } : undefined;

export type Login = { email: string; password: string };
export type Reply = { status: number; body: unknown };

async function call(url: string, method: string, body?: unknown, owner = false): Promise<Reply> {
  const response = await fetch(url, {
    method, body: body === undefined ? undefined : JSON.stringify(body),
    headers: { 'Content-Type': 'application/json', ...(owner ? { Authorization: 'Bearer owner' } : {}) },
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : undefined };
}
function expectOk(reply: Reply, what: string) {
  if (reply.status !== 200) throw new Error(`${what} failed with status ${reply.status}`);
  return reply.body as Record<string, string>;
}
const authUrl = (path: string) => `http://${emulator!.authHost}/${path}`;

/** Sends one database request as the account that owns `token`, or signed out without one. */
export function request(method: string, path: string, { token, body, query = {} }: { token?: string; body?: unknown; query?: Record<string, string> } = {}) {
  const search = new URLSearchParams({ ns: namespace, ...query, ...(token ? { auth: token } : {}) });
  return call(`http://${emulator!.databaseHost}/${path}.json?${search}`, method, body);
}
/** Reads or writes without the rules. Only for setting up and checking a test. */
export function asOwner(method: string, path: string, body?: unknown) {
  return call(`http://${emulator!.databaseHost}/${path}.json?ns=${namespace}`, method, body, true);
}
/** Deletes all emulator data and accounts. */
export async function reset() {
  expectOk(await asOwner('DELETE', ''), 'Clearing the database');
  expectOk(await call(authUrl(`emulator/v1/projects/${project}/accounts`), 'DELETE', undefined, true), 'Clearing the accounts');
}
/** Creates an account with a chosen user ID, so the rules can be tested without editing them. */
export async function createAccount(uid: string): Promise<Login> {
  const login = { email: `${uid.toLowerCase().replaceAll('_', '-')}@example.com`, password: randomUUID() };
  expectOk(await call(authUrl(`identitytoolkit.googleapis.com/v1/projects/${project}/accounts`), 'POST', { localId: uid, ...login }, true), 'Creating an account');
  return login;
}
export async function getToken(login: Login) {
  const reply = await call(authUrl('identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=emulator'), 'POST', { ...login, returnSecureToken: true });
  return expectOk(reply, 'Signing in').idToken;
}
