import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import http from 'node:http';

const mockGetStationsAvailability = vi.fn();
const wsInstances = [];

vi.mock('../src/db/redis.js', () => ({
  getStationsAvailability: (...args) => mockGetStationsAvailability(...args),
}));

vi.mock('ws', async () => {
  const { EventEmitter } = await import('node:events');
  return {
    default: class MockWebSocket extends EventEmitter {
      constructor(url) {
        super();
        this.url = url;
        this.ping = vi.fn();
        this.terminate = vi.fn();
        this.close = vi.fn();
        wsInstances.push(this);
      }
    },
  };
});

import app from '../src/app.js';
import { config } from '../src/config.js';
import { applyEvseUpdate, resetAggregator } from '../src/services/aggregator.js';
import {
  addClient,
  broadcast,
  closeAllClients,
  getActiveClientCount,
  removeClient,
} from '../src/services/broadcaster.js';
import {
  fetchRealtimeWebSocketUrl,
  isUpstreamConnected,
  startMockStream,
  startNobilStream,
} from '../src/services/nobilStream.js';

describe('live-updates-service API', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAggregator();
    closeAllClients();
    mockGetStationsAvailability.mockResolvedValue(null);
  });

  it('GET /health returns 200 OK', async () => {
    const res = await request(app).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.service).toBe('live-updates-service');
  });

  it('GET /api/live/openapi.json returns the OpenAPI 3.0 spec', async () => {
    const res = await request(app).get('/api/live/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    expect(res.body.paths['/api/live/availability']).toBeDefined();
  });

  it('GET /api/live/availability returns Redis data when available', async () => {
    const summary = {
      nobilId: 'SWE_00001',
      available: 2,
      charging: 1,
      outOfOrder: 0,
      totalKnown: 3,
      hasAvailable: true,
      updatedAt: '2026-12-20T18:00:00.000Z',
    };
    mockGetStationsAvailability.mockResolvedValue({ SWE_00001: summary });

    const res = await request(app).get('/api/live/availability?ids=swe_00001');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('redis');
    expect(res.body.availability.SWE_00001).toEqual(summary);
  });

  it('GET /api/live/availability falls back to in-memory aggregator', async () => {
    applyEvseUpdate({ nobilId: 'SWE_70919', evseUId: 'evse-1', status: 'AVAILABLE' });

    const res = await request(app).get('/api/live/availability?ids=SWE_70919');
    expect(res.status).toBe(200);
    expect(res.body.source).toBe('memory');
    expect(res.body.availability.SWE_70919.available).toBe(1);
    expect(res.body.availability.SWE_70919.hasAvailable).toBe(true);
  });

  it('GET /api/live/availability/:id returns Redis data on hit and memory on fallback', async () => {
    const summary = { nobilId: 'SWE_00001', available: 1, totalKnown: 1, hasAvailable: true };
    mockGetStationsAvailability.mockResolvedValueOnce({ SWE_00001: summary });

    const redisRes = await request(app).get('/api/live/availability/SWE_00001');
    expect(redisRes.status).toBe(200);
    expect(redisRes.body.source).toBe('redis');

    applyEvseUpdate({ nobilId: 'SWE_00002', evseUId: 'evse-1', status: 'CHARGING' });
    const memRes = await request(app).get('/api/live/availability/swe_00002');
    expect(memRes.status).toBe(200);
    expect(memRes.body.source).toBe('memory');
    expect(memRes.body.availability.charging).toBe(1);
    expect(memRes.body.availability.hasAvailable).toBe(false);
  });

  it('GET /api/live/stream establishes SSE connection and cleans up on close', async () => {
    const server = await new Promise((resolve) => {
      const s = app.listen(0, () => resolve(s));
    });

    try {
      const { port } = server.address();
      const firstChunk = await new Promise((resolve, reject) => {
        const req = http.get(`http://127.0.0.1:${port}/api/live/stream?ids=SWE_00001`, (res) => {
          expect(res.statusCode).toBe(200);
          expect(res.headers['content-type']).toContain('text/event-stream');
          res.once('data', (chunk) => {
            req.destroy();
            resolve(chunk.toString());
          });
        });
        req.on('error', reject);
      });

      expect(firstChunk).toContain('event: connected');
    } finally {
      closeAllClients();
      await new Promise((resolve) => server.close(resolve));
    }
  });

  // Failure cases (REQ7)
  it('GET /api/live/availability returns 400 on missing, invalid, or >100 ids', async () => {
    expect((await request(app).get('/api/live/availability')).status).toBe(400);
    expect((await request(app).get('/api/live/availability?ids=SWE_00001,bad-id')).status).toBe(400);

    const tooMany = Array.from({ length: 101 }, (_, i) => `SWE_${i + 1}`).join(',');
    expect((await request(app).get(`/api/live/availability?ids=${tooMany}`)).status).toBe(400);
  });

  it('GET /api/live/availability/:id returns 400 on invalid ID and 404 on unseen station', async () => {
    expect((await request(app).get('/api/live/availability/bad-id')).status).toBe(400);
    expect((await request(app).get('/api/live/availability/SWE_99999')).status).toBe(404);
  });

  it('GET /api/live/stream?ids=bad-id returns 400 Bad Request', async () => {
    const res = await request(app).get('/api/live/stream?ids=bad-id');
    expect(res.status).toBe(400);
  });

  it('returns 500 when an unexpected error is thrown', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mockGetStationsAvailability.mockRejectedValueOnce(new Error('unexpected failure'));

    const res = await request(app).get('/api/live/availability?ids=SWE_00001');
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('Internal server error');
    consoleSpy.mockRestore();
  });
});

describe('aggregator', () => {
  beforeEach(() => resetAggregator());

  it('aggregates multiple EVSE updates and excludes REMOVED/PLANNED from totalKnown', () => {
    applyEvseUpdate({ nobilId: 'SWE_10001', evseUId: '1', status: 'AVAILABLE' });
    applyEvseUpdate({ nobilId: 'SWE_10001', evseUId: '2', status: 'CHARGING' });
    applyEvseUpdate({ nobilId: 'SWE_10001', evseUId: '3', status: 'OUTOFORDER' });
    const summary = applyEvseUpdate({ nobilId: 'SWE_10001', evseUId: '4', status: 'REMOVED' });

    expect(summary.available).toBe(1);
    expect(summary.charging).toBe(1);
    expect(summary.outOfOrder).toBe(1);
    expect(summary.totalKnown).toBe(3);
    expect(summary.hasAvailable).toBe(true);
  });

  it('ignores non-object, invalid payloads, and non-matching country prefixes', () => {
    expect(applyEvseUpdate(null)).toBeNull();
    expect(applyEvseUpdate({ nobilId: 'BAD', evseUId: '1', status: 'AVAILABLE' })).toBeNull();
    expect(applyEvseUpdate({ nobilId: 'SWE_1', evseUId: '1', status: 'NOPE' })).toBeNull();
    expect(
      applyEvseUpdate(
        { nobilId: 'NOR_12345', evseUId: '1', status: 'AVAILABLE' },
        { countryPrefix: 'SWE_' }
      )
    ).toBeNull();
  });
});

describe('broadcaster', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    closeAllClients();
  });

  afterEach(() => {
    closeAllClients();
    vi.useRealTimers();
  });

  it('broadcasts to matching clients, filters by ID, and prunes failing sockets', () => {
    const allRes = { write: vi.fn(), end: vi.fn() };
    const filteredRes = { write: vi.fn(), end: vi.fn() };
    const brokenRes = {
      write: vi.fn(() => {
        throw new Error('broken pipe');
      }),
      end: vi.fn(),
    };

    const c1 = addClient(allRes);
    addClient(filteredRes, ['SWE_00001']);
    addClient(brokenRes);
    expect(getActiveClientCount()).toBe(3);

    broadcast({ nobilId: 'SWE_00001', available: 2 });
    expect(allRes.write).toHaveBeenCalledTimes(1);
    expect(filteredRes.write).toHaveBeenCalledTimes(1);
    expect(getActiveClientCount()).toBe(2); // brokenRes pruned

    broadcast({ nobilId: 'SWE_99999', available: 0 });
    expect(allRes.write).toHaveBeenCalledTimes(2);
    expect(filteredRes.write).toHaveBeenCalledTimes(1); // filtered out

    removeClient(c1);
    expect(getActiveClientCount()).toBe(1);
  });

  it('sends periodic heartbeats and closes all clients cleanly', () => {
    const res = { write: vi.fn(), end: vi.fn() };
    const failingHeartbeatRes = {
      write: vi.fn(() => {
        throw new Error('closed');
      }),
      end: vi.fn(),
    };

    addClient(res);
    addClient(failingHeartbeatRes);

    vi.advanceTimersByTime(25000);
    expect(res.write).toHaveBeenCalledWith(': heartbeat\n\n');
    expect(getActiveClientCount()).toBe(1);

    closeAllClients();
    expect(res.end).toHaveBeenCalledTimes(1);
    expect(getActiveClientCount()).toBe(0);
  });
});

describe('nobilStream', () => {
  const originalApiKey = config.nobilRealtime.apiKey;

  beforeEach(() => {
    vi.useFakeTimers();
    wsInstances.length = 0;
    config.nobilRealtime.apiKey = 'test-key';
  });

  afterEach(() => {
    config.nobilRealtime.apiKey = originalApiKey;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('fetchRealtimeWebSocketUrl validates API key, HTTP errors, and wss:// token', async () => {
    await expect(fetchRealtimeWebSocketUrl({ apiKey: '' })).rejects.toThrow(/not set/);

    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        accessToken: 'wss://sanntid.nobil.no:443/client/hubs/test?access_token=abc',
      }),
    });
    const url = await fetchRealtimeWebSocketUrl({ apiKey: 'secret', fetchImpl: okFetch });
    expect(url).toMatch(/^wss:\/\//);

    await expect(
      fetchRealtimeWebSocketUrl({
        apiKey: 'bad',
        fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 401 }),
      })
    ).rejects.toThrow(/401/);

    await expect(
      fetchRealtimeWebSocketUrl({
        apiKey: 'secret',
        fetchImpl: vi.fn().mockResolvedValue({ ok: false, status: 500 }),
      })
    ).rejects.toThrow(/500/);

    await expect(
      fetchRealtimeWebSocketUrl({
        apiKey: 'secret',
        fetchImpl: vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: async () => ({ accessToken: 'http://not-wss' }),
        }),
      })
    ).rejects.toThrow(/wss:\/\//);
  });

  it('startNobilStream handles open, messages, ping/pong, close reconnect, and stop', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ accessToken: 'wss://sanntid.nobil.no/hub?access_token=123' }),
      })
    );

    const onEvent = vi.fn();
    const stop = startNobilStream({ onEvent });

    await vi.advanceTimersByTimeAsync(0);
    expect(wsInstances).toHaveLength(1);

    const ws1 = wsInstances[0];
    ws1.emit('open');
    expect(isUpstreamConnected()).toBe(true);

    // Valid JSON and malformed frame
    ws1.emit('message', JSON.stringify({ nobilId: 'SWE_00001', evseUId: '1', status: 'AVAILABLE' }));
    ws1.emit('message', 'not-json');
    expect(onEvent).toHaveBeenCalledTimes(1);

    // First ping succeeds after pong; second ping without pong terminates socket
    await vi.advanceTimersByTimeAsync(30000);
    expect(ws1.ping).toHaveBeenCalledTimes(1);
    ws1.emit('pong');

    await vi.advanceTimersByTimeAsync(30000);
    expect(ws1.ping).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(30000);
    expect(ws1.terminate).toHaveBeenCalledTimes(1);

    // Error + close triggers reconnect
    ws1.emit('error', new Error('socket reset'));
    ws1.emit('close', 1006);
    expect(isUpstreamConnected()).toBe(false);

    await vi.advanceTimersByTimeAsync(2000);
    expect(wsInstances).toHaveLength(2);

    stop();
    expect(wsInstances[1].close).toHaveBeenCalledTimes(1);
    expect(isUpstreamConnected()).toBe(false);
  });

  it('startMockStream emits simulated events on interval and cleans up on stop', () => {
    const onEvent = vi.fn();
    const stop = startMockStream({ onEvent, intervalMs: 1000 });

    expect(isUpstreamConnected()).toBe(true);
    vi.advanceTimersByTime(2000);
    expect(onEvent).toHaveBeenCalledTimes(2);
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        nobilId: expect.stringMatching(/^SWE_\d+$/),
        evseUId: expect.any(String),
        status: expect.any(String),
      })
    );

    stop();
    expect(isUpstreamConnected()).toBe(false);
  });

  it('startNobilStream schedules reconnect when token fetch fails', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.spyOn(console, 'error').mockImplementation(() => {});

      const fetchMock = vi
        .fn()
        .mockRejectedValueOnce(new Error('token endpoint down'))
        .mockResolvedValueOnce({
          ok: true,
          status: 200,
          json: async () => ({
            accessToken: 'wss://sanntid.nobil.no/hub?access_token=recovered',
          }),
        });
      vi.stubGlobal('fetch', fetchMock);

      const stop = startNobilStream({ onEvent: vi.fn() });

      await vi.advanceTimersByTimeAsync(0);
      expect(wsInstances).toHaveLength(0);
      expect(isUpstreamConnected()).toBe(false);

      await vi.advanceTimersByTimeAsync(2000);
      expect(wsInstances).toHaveLength(1);

      stop();
    });
});
