import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMockGateway } from './mock-server.ts';

describe('loopback mock gateway', () => {
  const gateway = createMockGateway();
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((resolve) => gateway.server.listen(0, '127.0.0.1', resolve));
    const address = gateway.server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a local TCP address');
    base = `http://127.0.0.1:${address.port}`;
  });
  afterAll(() => gateway.close());
  const post = (body: unknown) => fetch(`${base}/api/simulation`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

  it('reports simulation mode and exposes a fresh snapshot', async () => {
    expect(await (await fetch(`${base}/api/health`)).json()).toMatchObject({ mode: 'simulation' });
    expect(await (await fetch(`${base}/api/snapshot`)).json()).toMatchObject({ telemetry: { version: 'simulation-v0' } });
  });
  it('applies scenarios and exposes the resulting alert history', async () => {
    expect((await post({ scenario: 'door' })).status).toBe(200);
    const state = await (await fetch(`${base}/api/snapshot`)).json();
    expect(state.telemetry).toMatchObject({ door: 'open', alarm: 'critical', targets: [] });
    const events = await (await fetch(`${base}/api/events`)).json();
    expect(events[0].title).toBe('Door opened while armed');
  });
  it('rejects malformed or ambiguous simulation commands', async () => {
    for (const body of [{ scenario: 'invented' }, { paused: 'yes' }, { paused: true, scenario: 'clear' }, {}, null]) {
      expect((await post(body)).status).toBe(400);
    }
  });
  it('streams telemetry over SSE and releases the connection when aborted', async () => {
    const abort = new AbortController();
    const response = await fetch(`${base}/api/stream`, { signal: abort.signal });
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.getReader();
    const chunk = await reader.read();
    expect(new TextDecoder().decode(chunk.value)).toContain('simulation-v0');
    abort.abort();
  });
  it('rejects browser requests from non-loopback origins', async () => {
    const response = await fetch(`${base}/api/simulation`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://example.com' }, body: '{"paused":true}' });
    expect(response.status).toBe(403);
  });
  it('rejects oversized request bodies with a bounded HTTP error', async () => {
    expect((await post({ scenario: 'x'.repeat(2000) })).status).toBe(413);
  });
});
