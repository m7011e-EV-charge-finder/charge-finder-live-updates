import { describe, it, expect, vi, beforeEach } from 'vitest';

const subscribers = new Map();

const fakeSubscriber = {
  isReady: true,
  on: vi.fn(),
  connect: vi.fn().mockResolvedValue(undefined),
  subscribe: vi.fn(async (channel, cb) => {
    subscribers.set(channel, cb);
  }),
  quit: vi.fn().mockResolvedValue(undefined),
};

const fakeClient = {
  isReady: true,
  on: vi.fn(),
  connect: vi.fn().mockResolvedValue(undefined),
  duplicate: vi.fn(() => fakeSubscriber),
  set: vi.fn().mockResolvedValue('OK'),
  publish: vi.fn().mockResolvedValue(1),
  mGet: vi.fn(),
  quit: vi.fn().mockResolvedValue(undefined),
};

vi.mock('redis', () => ({
  createClient: vi.fn(() => fakeClient),
}));

import {
  closeRedis,
  connectRedis,
  getStationsAvailability,
  setStationAvailability,
  subscribeAvailabilityUpdates,
} from '../src/db/redis.js';

describe('live-updates redis db', () => {
  beforeEach(async () => {
    await closeRedis();
    vi.clearAllMocks();
    subscribers.clear();
    fakeClient.isReady = true;
    fakeSubscriber.isReady = true;
    fakeClient.duplicate.mockReturnValue(fakeSubscriber);
  });

  it('connects client + subscriber, writes/publishes, reads batch, and fans out Pub/Sub', async () => {
    await connectRedis();
    const summary = { nobilId: 'SWE_00001', available: 2, hasAvailable: true };

    expect(await setStationAvailability(summary)).toBe(true);
    expect(fakeClient.set).toHaveBeenCalledWith(
      'live:station:SWE_00001',
      JSON.stringify(summary),
      expect.objectContaining({ EX: expect.any(Number) })
    );
    expect(fakeClient.publish).toHaveBeenCalledWith(
      'live:availability:updates',
      JSON.stringify(summary)
    );

    fakeClient.mGet.mockResolvedValueOnce([JSON.stringify(summary), null]);
    expect(await getStationsAvailability(['SWE_00001', 'SWE_00002'])).toEqual({
      SWE_00001: summary,
    });

    const received = [];
    expect(await subscribeAvailabilityUpdates((msg) => received.push(msg))).toBe(true);
    const cb = subscribers.get('live:availability:updates');
    cb(JSON.stringify(summary));
    cb('not-json');
    expect(received).toEqual([summary]);
  });

  it('returns fallback values when Redis is not ready or operations fail', async () => {
    expect(await subscribeAvailabilityUpdates(() => {})).toBe(false);

    await connectRedis();
    fakeClient.set.mockRejectedValueOnce(new Error('redis down'));
    expect(await setStationAvailability({ nobilId: 'SWE_00001' })).toBe(false);

    fakeClient.mGet.mockRejectedValueOnce(new Error('redis down'));
    expect(await getStationsAvailability(['SWE_00001'])).toBeNull();
  });
});
