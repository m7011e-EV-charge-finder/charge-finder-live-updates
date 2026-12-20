import express from 'express';
import fs from 'node:fs';
import swaggerUi from 'swagger-ui-express';
import YAML from 'yaml';
import { getStationsAvailability } from './db/redis.js';
import {
  NOBIL_ID_REGEX,
  getStationSummaries,
  getStationSummary,
} from './services/aggregator.js';
import {
  addClient,
  getActiveClientCount,
  removeClient,
} from './services/broadcaster.js';
import { isUpstreamConnected } from './services/nobilStream.js';

const app = express();
app.use(express.json());

const openApiSpec = YAML.parse(
  fs.readFileSync(new URL('../openapi.yaml', import.meta.url), 'utf8')
);

const MAX_BATCH_IDS = 100;

function parseIdsParam(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { error: `ids query parameter is required (1–${MAX_BATCH_IDS} station IDs)` };
  }
  const ids = [...new Set(raw.split(',').map((s) => s.trim().toUpperCase()).filter(Boolean))];
  if (ids.length === 0 || ids.length > MAX_BATCH_IDS) {
    return { error: `ids must contain 1–${MAX_BATCH_IDS} station IDs` };
  }
  if (ids.some((id) => !NOBIL_ID_REGEX.test(id))) {
    return { error: 'Invalid charger ID in ids query parameter' };
  }
  return { ids: ids.sort() };
}

app.get('/health', (_req, res) => {
  res.status(200).json({
    status: 'ok',
    service: 'live-updates-service',
    upstreamConnected: isUpstreamConnected(),
    activeClients: getActiveClientCount(),
  });
});

app.get('/api/live/openapi.json', (_req, res) => {
  res.status(200).json(openApiSpec);
});

app.use('/api/live/docs', swaggerUi.serve, swaggerUi.setup(openApiSpec));

app.get('/api/live/availability', async (req, res) => {
  const { ids, error } = parseIdsParam(req.query.ids);
  if (error) return res.status(400).json({ error });

  const fromRedis = await getStationsAvailability(ids);
  if (fromRedis) {
    return res.status(200).json({ availability: fromRedis, source: 'redis' });
  }

  return res.status(200).json({
    availability: getStationSummaries(ids),
    source: 'memory',
  });
});

app.get('/api/live/availability/:id', async (req, res) => {
  const id = req.params.id.trim().toUpperCase();
  if (!NOBIL_ID_REGEX.test(id)) {
    return res.status(400).json({ error: 'Invalid NOBIL station ID format' });
  }

  const fromRedis = await getStationsAvailability([id]);
  if (fromRedis?.[id]) {
    return res.status(200).json({ availability: fromRedis[id], source: 'redis' });
  }

  const fromMemory = getStationSummary(id);
  if (fromMemory) {
    return res.status(200).json({ availability: fromMemory, source: 'memory' });
  }

  return res.status(404).json({ error: `No live availability recorded for ${id}` });
});

app.get('/api/live/stream', (req, res) => {
  let filterIds = null;
  if (req.query.ids !== undefined) {
    const parsed = parseIdsParam(req.query.ids);
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    filterIds = parsed.ids;
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();

  res.write(
    `event: connected\ndata: ${JSON.stringify({ upstreamConnected: isUpstreamConnected() })}\n\n`
  );

  const client = addClient(res, filterIds);
  req.on('close', () => removeClient(client));
});

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);
  console.error('Unhandled error:', err.message);
  return res.status(500).json({ error: 'Internal server error' });
});

export default app;
