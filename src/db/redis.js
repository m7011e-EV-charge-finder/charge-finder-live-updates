import { createClient } from 'redis';
import { config } from '../config.js';

let client;
let subscriber;

function buildRedisUrl() {
  const { host, port, password } = config.redis;
  return password
    ? `redis://:${encodeURIComponent(password)}@${host}:${port}`
    : `redis://${host}:${port}`;
}

export async function connectRedis() {
  if (client?.isReady) return client;

  client = createClient({ url: buildRedisUrl() });
  client.on('error', (err) => console.error('Redis error:', err.message));
  await client.connect();

  subscriber = client.duplicate();
  subscriber.on('error', (err) => console.error('Redis subscriber error:', err.message));
  await subscriber.connect();

  return client;
}


export async function setStationAvailability(summary) {
  try {
    if (!client?.isReady) return false;
    const key = `live:station:${summary.nobilId}`;
    const payload = JSON.stringify(summary);
    await client.set(key, payload, { EX: config.redis.ttlSeconds });
    await client.publish(config.redis.channel, payload);
    return true;
  } catch (err) {
    console.warn('Redis publish/set failed:', err.message);
    return false;
  }
}

export async function getStationsAvailability(ids) {
  try {
    if (!client?.isReady || ids.length === 0) return null;
    const keys = ids.map((id) => `live:station:${id}`);
    const values = await client.mGet(keys);
    const result = {};
    ids.forEach((id, idx) => {
      if (values[idx]) {
        result[id] = JSON.parse(values[idx]);
      }
    });
    return result;
  } catch (err) {
    console.warn('Redis mGet failed, falling back to memory:', err.message);
    return null;
  }
}

export async function subscribeAvailabilityUpdates(onMessage) {
  if (!subscriber?.isReady) return false;
  await subscriber.subscribe(config.redis.channel, (raw) => {
    try {
      onMessage(JSON.parse(raw));
    } catch (err) {
      console.warn('Ignoring invalid Redis pub/sub payload:', err.message);
    }
  });
  return true;
}

export async function closeRedis() {
  await Promise.allSettled([subscriber?.quit(), client?.quit()]);
  subscriber = null;
  client = null;
}
