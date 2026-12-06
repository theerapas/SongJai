// Uses a fake Firebase. The emulator accepts expired tokens, so it cannot test renewing them.
import { describe, expect, it } from 'vitest';
import { RENEW_EARLY_MS, Sender } from './sender.ts';

const hour = 3600000;
const write = { path: 'state', body: { v: 1 } };
const secrets = ['test-password', 'id-token', 'refresh-token', 'test-key'];

/** Answers like Firebase, and refuses expired tokens as the real one is expected to. */
class FakeFirebase {
  clock = 0;
  calls: string[] = [];
  urls: URL[] = [];
  bodies: string[] = [];
  /** Replies to give instead of the normal one, by call name. */
  next: Partial<Record<'signIn' | 'renew' | 'write', (() => Response)[]>> = {};
  private issued = 0;
  private expires = new Map<string, number>();
  sender = new Sender({
    apiKey: 'test-key', email: 'device@example.com', password: 'test-password', device: 'songjai-test',
    databaseURL: 'https://example.asia-southeast1.firebasedatabase.app', now: () => this.clock,
    fetch: async (input, init) => {
      const url = input as URL;
      const name = url.pathname.endsWith(':signInWithPassword') ? 'signIn' : url.pathname === '/v1/token' ? 'renew' : 'write';
      this.calls.push(name);
      this.urls.push(url);
      this.bodies.push(String(init!.body));
      const special = this.next[name]?.shift();
      if (special) return special();
      if (name === 'write') return new Response(null, { status: this.clock < this.expires.get(url.searchParams.get('auth')!)! ? 204 : 401 });
      const token = `id-token-${++this.issued}`, refresh = `refresh-token-${this.issued}`;
      this.expires.set(token, this.clock + hour);
      return Response.json(name === 'signIn' ? { idToken: token, refreshToken: refresh, expiresIn: '3600' } : { id_token: token, refresh_token: refresh, expires_in: '3600' });
    },
  });
  /** Sends one write. Returns whether it worked, and the calls it took. */
  async send() {
    this.calls = [];
    const ok = await this.sender.send(write);
    for (const secret of secrets) expect(this.sender.problem).not.toContain(secret);
    expect(this.sender.problem === '').toBe(ok);
    return [ok, ...this.calls];
  }
}
const status = (code: number) => () => new Response('{}', { status: code });
const offline = () => { throw new TypeError('fetch failed'); };

describe('the fake ESP32 connection', () => {
  it('signs in once, then writes to its own device without asking for a reply', async () => {
    const firebase = new FakeFirebase();
    expect(await firebase.send()).toEqual([true, 'signIn', 'write']);
    expect(await firebase.send()).toEqual([true, 'write']);
    const [signIn, put] = firebase.urls;
    expect(signIn.origin + signIn.pathname).toBe('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword');
    // The password goes in the body, never in the URL.
    expect(signIn.href).not.toContain('test-password');
    expect(JSON.parse(firebase.bodies[0])).toEqual({ email: 'device@example.com', password: 'test-password', returnSecureToken: true });
    expect(put.origin + put.pathname).toBe('https://example.asia-southeast1.firebasedatabase.app/devices/songjai-test/state.json');
    expect(Object.fromEntries(put.searchParams)).toEqual({ print: 'silent', auth: 'id-token-1' });
    expect(firebase.bodies[1]).toBe('{"v":1}');
  });
  it('renews its token shortly before it expires, without the password', async () => {
    const firebase = new FakeFirebase();
    await firebase.send();
    firebase.clock = hour - RENEW_EARLY_MS - 1;
    expect(await firebase.send()).toEqual([true, 'write']);
    firebase.clock++;
    expect(await firebase.send()).toEqual([true, 'renew', 'write']);
    const renew = firebase.urls.at(-2)!;
    expect(renew.origin + renew.pathname).toBe('https://securetoken.googleapis.com/v1/token');
    expect(renew.href).not.toContain('refresh-token');
    expect(firebase.bodies.at(-2)).toBe('grant_type=refresh_token&refresh_token=refresh-token-1');
    expect(await firebase.send()).toEqual([true, 'write']);
    // The renewed token and refresh token are the ones used next.
    firebase.clock += hour;
    expect(await firebase.send()).toEqual([true, 'renew', 'write']);
    expect(firebase.bodies.at(-2)).toContain('refresh-token-2');
  });
  it('recovers when Firebase refuses its token early', async () => {
    const firebase = new FakeFirebase();
    await firebase.send();
    firebase.next.write = [status(401)];
    expect(await firebase.send()).toEqual([false, 'write']);
    expect(await firebase.send()).toEqual([true, 'renew', 'write']);
  });
  it('signs in again if its refresh token is refused', async () => {
    const firebase = new FakeFirebase();
    await firebase.send();
    firebase.clock = hour;
    firebase.next.renew = [status(400)];
    expect(await firebase.send()).toEqual([true, 'renew', 'signIn', 'write']);
  });
  it.each([['busy', status(429)], ['down', status(503)], ['out of reach', offline]])('keeps its refresh token when Firebase is %s', async (_, reply) => {
    const firebase = new FakeFirebase();
    await firebase.send();
    firebase.clock = hour;
    firebase.next.renew = [reply];
    expect(await firebase.send()).toEqual([false, 'renew']);
    expect(await firebase.send()).toEqual([true, 'renew', 'write']);
  });
  it('reports every kind of failure without throwing, then recovers', async () => {
    const firebase = new FakeFirebase();
    for (const reply of [status(400), status(500), offline, () => new Response('not JSON'), () => Response.json({}), () => Response.json({ idToken: 'id-token', refreshToken: 'refresh-token', expiresIn: 'soon' })]) {
      firebase.next.signIn = [reply];
      expect(await firebase.send()).toEqual([false, 'signIn']);
    }
    expect(await firebase.send()).toEqual([true, 'signIn', 'write']);
    for (const reply of [status(500), status(503), offline]) {
      firebase.next.write = [reply];
      expect(await firebase.send()).toEqual([false, 'write']);
    }
    expect(await firebase.send()).toEqual([true, 'write']);
  });
  it('never sends a login or token over a plain connection, or mixes a real project with an emulator', () => {
    const base = { apiKey: 'test-key', email: 'device@example.com', password: 'test-password', device: 'songjai-test' };
    const make = (databaseURL: string, authEmulator?: string) => () => new Sender({ ...base, databaseURL, authEmulator });
    expect(make('http://example.firebaseio.com')).toThrow('https://');
    expect(make('http://example.firebaseio.com', '127.0.0.1:9109')).toThrow('https://');
    expect(make('https://example.firebaseio.com', '127.0.0.1:9109')).toThrow('emulators');
    expect(make('http://127.0.0.1:9010/?ns=demo')).toThrow('emulators');
    expect(make('http://127.0.0.1:9010/?ns=demo', '127.0.0.1:9109')).not.toThrow();
  });
});
