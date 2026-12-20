const clients = new Set();
let heartbeatTimer = null;

function ensureHeartbeat() {
  if (heartbeatTimer) return;
  heartbeatTimer = setInterval(() => {
    for (const client of clients) {
      try {
        client.res.write(': heartbeat\n\n');
      } catch {
        clients.delete(client);
      }
    }
  }, 25000);
  heartbeatTimer.unref();
}

export function addClient(res, ids = null) {
  const client = {
    res,
    filterIds: Array.isArray(ids) && ids.length > 0 ? new Set(ids) : null,
  };
  clients.add(client);
  ensureHeartbeat();
  return client;
}

export function removeClient(client) {
  clients.delete(client);
}

export function broadcast(summary) {
  if (!summary?.nobilId || clients.size === 0) return;
  const frame = `event: availability\ndata: ${JSON.stringify(summary)}\n\n`;

  for (const client of clients) {
    if (client.filterIds && !client.filterIds.has(summary.nobilId)) continue;
    try {
      client.res.write(frame);
    } catch {
      clients.delete(client);
    }
  }
}

export function getActiveClientCount() {
  return clients.size;
}

export function closeAllClients() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  for (const client of clients) {
    try {
      client.res.end();
    } catch {
      // ignore already-closed sockets
    }
  }
  clients.clear();
}
