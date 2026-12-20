import WebSocket from 'ws';
import { config } from '../config.js';

let upstreamConnected = false;

export function isUpstreamConnected() {
  return upstreamConnected;
}

export async function fetchRealtimeWebSocketUrl({
  tokenUrl = config.nobilRealtime.tokenUrl,
  apiKey = config.nobilRealtime.apiKey,
  fetchImpl = fetch,
} = {}) {
  if (!apiKey) {
    throw new Error('NOBIL_REALTIME_API_KEY is not set');
  }

  const res = await fetchImpl(tokenUrl, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      Accept: 'application/json',
    },
  });

  if (res.status === 401) {
    throw new Error('NOBIL Real-time API rejected the API key (401 Unauthorized)');
  }
  if (!res.ok) {
    throw new Error(`NOBIL Real-time token request failed (${res.status})`);
  }

  const body = await res.json();
  if (typeof body?.accessToken !== 'string' || !body.accessToken.startsWith('wss://')) {
    throw new Error('NOBIL Real-time token response missing valid wss:// accessToken');
  }
  return body.accessToken;
}

export function startNobilStream({ onEvent }) {
  let stopped = false;
  let ws = null;
  let reconnectTimer = null;
  let pingTimer = null;
  let attempt = 0;

  function scheduleReconnect() {
    if (stopped) return;
    const baseDelay = Math.min(30000, 1000 * 2 ** attempt);
    const jitter = Math.floor(Math.random() * 500);
    attempt = Math.min(attempt + 1, 6);

    reconnectTimer = setTimeout(connect, baseDelay + jitter);
    reconnectTimer.unref();
  }

  async function connect() {
    if (stopped) return;
    try {
      const wssUrl = await fetchRealtimeWebSocketUrl();
      if (stopped) return;

      ws = new WebSocket(wssUrl);
      let isAlive = true;

      ws.on('open', () => {
        attempt = 0;
        upstreamConnected = true;
        console.log('Connected to NOBIL Real-time WebSocket stream');

        pingTimer = setInterval(() => {
          if (!isAlive) {
            ws.terminate();
            return;
          }
          isAlive = false;
          ws.ping();
        }, 30000);
        pingTimer.unref();
      });

      ws.on('pong', () => {
        isAlive = true;
      });

      ws.on('message', (data) => {
        try {
          const parsed = JSON.parse(String(data));
          onEvent(parsed);
        } catch {
          // Ignore non-JSON control frames
        }
      });

      ws.on('close', (code) => {
        upstreamConnected = false;
        if (pingTimer) clearInterval(pingTimer);
        console.warn(`NOBIL Real-time WebSocket closed (code ${code}), reconnecting...`);
        scheduleReconnect();
      });

      ws.on('error', (err) => {
        console.error('NOBIL Real-time WebSocket error:', err.message);
      });
    } catch (err) {
      upstreamConnected = false;
      console.error('NOBIL Real-time connection failed:', err.message);
      scheduleReconnect();
    }
  }

  connect();

  return () => {
    stopped = true;
    upstreamConnected = false;
    if (reconnectTimer) clearTimeout(reconnectTimer);
    if (pingTimer) clearInterval(pingTimer);
    if (ws) ws.close();
  };
}

export function startMockStream({ onEvent, intervalMs = 4000 }) {
  upstreamConnected = true;
  const mockStations = [
    { nobilId: 'SWE_70919', evseIds: ['evse-1', 'evse-2', 'evse-3', 'evse-4'] },
    { nobilId: 'SWE_00001', evseIds: ['evse-a', 'evse-b'] },
  ];
  const statuses = ['AVAILABLE', 'CHARGING', 'OUTOFORDER'];

  const timer = setInterval(() => {
    const station = mockStations[Math.floor(Math.random() * mockStations.length)];
    const evseUId = station.evseIds[Math.floor(Math.random() * station.evseIds.length)];
    const status = statuses[Math.floor(Math.random() * statuses.length)];
    onEvent({ nobilId: station.nobilId, evseUId, status });
  }, intervalMs);
  timer.unref();

  return () => {
    upstreamConnected = false;
    clearInterval(timer);
  };
}
