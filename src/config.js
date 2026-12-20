export const config = {
  port: Number(process.env.PORT) || 3002,
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: Number(process.env.REDIS_PORT) || 6379,
    password: process.env.REDIS_PASSWORD || 'local_redis_pw',
    ttlSeconds: Number(process.env.LIVE_CACHE_TTL) || 86400,
    channel: process.env.LIVE_REDIS_CHANNEL || 'live:availability:updates',
  },
  nobilRealtime: {
    tokenUrl:
      process.env.NOBIL_REALTIME_TOKEN_URL ||
      'https://api.data.enova.no/nobil/real-time/v1/Realtime',
    apiKey: process.env.NOBIL_REALTIME_API_KEY || '',
    countryPrefix: process.env.NOBIL_COUNTRY_PREFIX || 'SWE_',
    mockMode: process.env.MOCK_MODE === 'true',
    enableConsumer: process.env.ENABLE_UPSTREAM_CONSUMER !== 'false',
  },
};
