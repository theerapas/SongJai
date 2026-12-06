import { createServer } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { scenarios } from '../src/data/model.ts';
import type { Scenario } from '../src/data/model.ts';
import { Simulator } from '../src/data/simulator.ts';

/** Loopback-only development service. Not a production IoT API. */
export function createMockGateway() {
  const simulator = new Simulator();
  const streams = new Set<ServerResponse>();
  let timer: ReturnType<typeof setInterval> | undefined;
  const publish = () => {
    const message = `data: ${JSON.stringify(simulator.snapshot())}\n\n`;
    for (const stream of streams) {
      // Disconnect slow readers instead of building an unbounded output queue.
      if (!stream.write(message)) { stream.destroy(); streams.delete(stream); }
    }
  };
  const server = createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    try {
      const host = new URL(`http://${request.headers.host ?? 'invalid'}`).hostname;
      if (!['localhost', '127.0.0.1', '[::1]'].includes(host)) return json(response, 403, { error: 'Loopback host required' });
      if (request.headers.origin) {
        const origin = new URL(request.headers.origin);
        if (origin.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname)) return json(response, 403, { error: 'Loopback origin required' });
      }
      const path = new URL(request.url ?? '/', 'http://localhost').pathname;
      if (request.method === 'GET' && path === '/api/health') return json(response, 200, { status: 'ok', mode: 'simulation', version: 'simulation-v0' });
      if (request.method === 'GET' && path === '/api/snapshot') return json(response, 200, simulator.snapshot());
      if (request.method === 'GET' && path === '/api/events') return json(response, 200, simulator.snapshot().events);
      if (request.method === 'GET' && path === '/api/stream') {
        if (streams.size >= 16) return json(response, 503, { error: 'Demo stream limit reached' });
        response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Connection': 'keep-alive', 'X-Accel-Buffering': 'no' });
        response.write(`retry: 2000\ndata: ${JSON.stringify(simulator.snapshot())}\n\n`);
        streams.add(response);
        request.on('close', () => streams.delete(response));
        return;
      }
      if (request.method === 'POST' && path === '/api/simulation') {
        if (!request.headers['content-type']?.startsWith('application/json')) return json(response, 415, { error: 'JSON required' });
        const raw = await readBody(request);
        const command: unknown = JSON.parse(raw);
        if (!command || typeof command !== 'object' || Array.isArray(command)) return json(response, 400, { error: 'Command object required' });
        const keys = Object.keys(command);
        if (keys.length !== 1 || !keys.every((key) => key === 'scenario' || key === 'paused')) return json(response, 400, { error: 'Specify exactly one scenario or paused command' });
        if ('scenario' in command) {
          if (!scenarios.some((item) => item.id === command.scenario)) return json(response, 400, { error: 'Unknown scenario' });
          simulator.setScenario(command.scenario as Scenario);
        } else if ('paused' in command && typeof command.paused === 'boolean') {
          simulator.setPaused(command.paused);
        } else return json(response, 400, { error: 'Paused must be a boolean' });
        publish();
        return json(response, 200, { ok: true });
      }
      return json(response, 404, { error: 'Not found' });
    } catch (error) {
      if (error instanceof Error && error.message === 'Body too large') return json(response, 413, { error: 'Body limit: 1024 bytes' });
      return json(response, 400, { error: 'Invalid request' });
    }
  });
  server.requestTimeout = 5000;
  server.headersTimeout = 5000;
  server.on('listening', () => { timer = setInterval(() => { simulator.tick(); publish(); }, 500); });
  const close = async () => {
    clearInterval(timer);
    for (const stream of streams) stream.end();
    streams.clear();
    return new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
      server.closeAllConnections();
    });
  };
  return { server, close };
}

function json(response: ServerResponse, status: number, data: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(data));
}

async function readBody(request: IncomingMessage) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    request.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 1024) {
        if (!tooLarge) reject(new Error('Body too large'));
        tooLarge = true;
        chunks.length = 0;
      } else if (!tooLarge) chunks.push(chunk);
    });
    request.on('end', () => { if (!tooLarge) resolve(Buffer.concat(chunks).toString('utf8')); });
    request.on('error', reject);
    request.on('aborted', () => reject(new Error('Request aborted')));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gateway = createMockGateway();
  gateway.server.on('error', (error) => { console.error(`Mock gateway: ${error.message}`); process.exitCode = 1; });
  gateway.server.listen(8787, '127.0.0.1', () => console.log('SongJai mock gateway: http://127.0.0.1:8787/api/health (simulation only)'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void gateway.close(); });
}
