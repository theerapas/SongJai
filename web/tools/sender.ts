// The fake ESP32's connection to Firebase: sign-in and REST writes.
// It is a reference for the Arduino version. It has not run on a board.
import type { Write } from './bridge.ts';

/** Renew the token this long before it expires. */
export const RENEW_EARLY_MS = 5 * 60000;
export const REQUEST_TIMEOUT_MS = 10000;

export type SenderOptions = {
  apiKey: string; email: string; password: string; device: string;
  /** For an emulator, this includes `?ns=`. */
  databaseURL: string;
  /** The sign-in emulator, as host:port. */
  authEmulator?: string;
  /** Tests can replace these. `now` is in ms and never goes backwards. */
  fetch?: typeof fetch;
  now?: () => number;
};
type Tokens = { token: unknown; refreshToken: unknown; seconds: unknown };

export class Sender {
  /** Why the last write failed. Never includes a password, token or URL. */
  problem = '';
  private readonly options: SenderOptions;
  private readonly database: URL;
  private token = '';
  private refreshToken = '';
  private renewAt = 0;

  constructor(options: SenderOptions) {
    this.options = options;
    this.database = new URL(options.databaseURL);
    const isLocal = this.database.hostname === '127.0.0.1';
    if (this.database.protocol !== 'https:' && !isLocal) throw new Error('The database address must start with https://');
    if (isLocal !== !!options.authEmulator) throw new Error('Use the sign-in and database emulators together, or neither.');
  }

  /** Returns whether Firebase saved the write. It never throws, so the bridge can decide when to retry. */
  async send({ path, body }: Write): Promise<boolean> {
    try {
      if (!this.token || this.now() >= this.renewAt) await this.renew();
      const url = new URL(this.database);
      url.pathname = `/devices/${this.options.device}/${path}.json`;
      url.searchParams.set('print', 'silent');
      url.searchParams.set('auth', this.token);
      const response = await this.request(url, { method: 'PUT', body: JSON.stringify(body) });
      // Firebase also uses 401 for an expired token, so get a new one before the next try.
      if (response.status === 401) this.token = '';
      this.problem = response.ok ? '' : `Firebase refused the write (${response.status}).`;
      return response.ok;
    } catch (error) {
      this.problem = error instanceof SignInError ? error.message : 'Could not reach Firebase.';
      return false;
    }
  }

  private now() { return (this.options.now ?? (() => performance.now()))(); }

  private async request(url: URL, init: RequestInit) {
    const response = await (this.options.fetch ?? fetch)(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    // Reading the whole reply lets the next request reuse the connection.
    const text = await response.text();
    return { ok: response.ok, status: response.status, text };
  }

  private authUrl(service: string, path: string) {
    const { apiKey, authEmulator } = this.options;
    const url = new URL(authEmulator ? `http://${authEmulator}/${service}/${path}` : `https://${service}/${path}`);
    url.searchParams.set('key', apiKey);
    return url;
  }

  private async renew() {
    if (this.refreshToken) {
      const reply = await this.request(this.authUrl('securetoken.googleapis.com', 'v1/token'), {
        method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: this.refreshToken }),
      });
      if (reply.ok) {
        const { id_token, refresh_token, expires_in } = JSON.parse(reply.text);
        return this.save({ token: id_token, refreshToken: refresh_token, seconds: expires_in });
      }
      // Keep the refresh token if Firebase is only busy or unavailable.
      if (reply.status === 429 || reply.status >= 500) throw new SignInError(reply.status);
      this.refreshToken = '';
    }
    const { email, password } = this.options;
    const reply = await this.request(this.authUrl('identitytoolkit.googleapis.com', 'v1/accounts:signInWithPassword'), {
      method: 'POST', body: JSON.stringify({ email, password, returnSecureToken: true }), headers: { 'Content-Type': 'application/json' },
    });
    if (!reply.ok) throw new SignInError(reply.status);
    const { idToken, refreshToken, expiresIn } = JSON.parse(reply.text);
    this.save({ token: idToken, refreshToken, seconds: expiresIn });
  }

  private save({ token, refreshToken, seconds }: Tokens) {
    const lifetime = Number(seconds) * 1000;
    if (typeof token !== 'string' || typeof refreshToken !== 'string' || !(lifetime > 0)) throw new SignInError('invalid reply');
    this.token = token;
    this.refreshToken = refreshToken;
    // Never renew before half of a short lifetime has passed.
    this.renewAt = this.now() + Math.max(lifetime - RENEW_EARLY_MS, lifetime / 2);
  }
}

class SignInError extends Error {
  constructor(reason: number | string) { super(`Sign-in failed (${reason}).`); }
}
