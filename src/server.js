import app from './app.js';
import { config } from './config.js';
import {
  closeRedis,
  connectRedis,
  setStationAvailability,
  subscribeAvailabilityUpdates,
} from './db/redis.js';
import { applyEvseUpdate } from './services/aggregator.js';
import { broadcast, closeAllClients } from './services/broadcaster.js';
import { startMockStream, startNobilStream } from './services/nobilStream.js';

async function start() {
  let redisPubSubActive = false;

  try {
    await connectRedis();
    redisPubSubActive = await subscribeAvailabilityUpdates((summary) => {
      broadcast(summary);
    });
    console.log('Connected to Redis (cache + Pub/Sub)');
  } catch (err) {
    console.warn('Redis unavailable at startup, using in-memory fan-out:', err.message);
  }

  const handleIncomingEvent = async (event) => {
    const summary = applyEvseUpdate(event, {
      countryPrefix: config.nobilRealtime.countryPrefix,
    });
    if (!summary) return;

    const published = await setStationAvailability(summary);
    if (!published || !redisPubSubActive) {
      broadcast(summary);
    }
  };

  let stopStream = () => {};
  if (config.nobilRealtime.mockMode) {
    console.log('Starting MOCK live updates stream');
    stopStream = startMockStream({ onEvent: handleIncomingEvent });
  } else if (config.nobilRealtime.enableConsumer) {
    stopStream = startNobilStream({ onEvent: handleIncomingEvent });
  }

  const server = app.listen(config.port, () => {
    console.log(`live-updates-service listening on port ${config.port}`);
  });

  const shutdown = () => {
    stopStream();
    closeAllClients();
    server.close(async () => {
      await closeRedis();
      process.exit(0);
    });
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

start().catch((err) => {
  console.error('Fatal startup error:', err);
  process.exit(1);
});
