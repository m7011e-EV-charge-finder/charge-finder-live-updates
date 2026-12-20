export const NOBIL_ID_REGEX = /^[A-Z]{3}_\d+$/;

export const VALID_STATUSES = new Set([
  'AVAILABLE',
  'BLOCKED',
  'CHARGING',
  'INOPERATIVE',
  'OUTOFORDER',
  'PLANNED',
  'REMOVED',
  'RESERVED',
  'UNKNOWN',
]);

const IGNORED_FOR_TOTAL = new Set(['REMOVED', 'PLANNED']);
const OUT_OF_ORDER_STATUSES = new Set(['OUTOFORDER', 'INOPERATIVE', 'BLOCKED']);

const stations = new Map(); // Map<nobilId, Map<evseUId, { status, updatedAt }>>
const summaries = new Map(); // Map<nobilId, StationAvailability>

export function applyEvseUpdate(event, { countryPrefix = '', now = new Date() } = {}) {
  if (!event || typeof event !== 'object') return null;

  const nobilId = typeof event.nobilId === 'string' ? event.nobilId.trim().toUpperCase() : '';
  const evseUId = typeof event.evseUId === 'string' ? event.evseUId.trim() : '';
  const status = typeof event.status === 'string' ? event.status.trim().toUpperCase() : '';

  if (!NOBIL_ID_REGEX.test(nobilId) || !evseUId || !VALID_STATUSES.has(status)) {
    return null;
  }
  if (countryPrefix && !nobilId.startsWith(countryPrefix)) {
    return null;
  }

  let evseMap = stations.get(nobilId);
  if (!evseMap) {
    evseMap = new Map();
    stations.set(nobilId, evseMap);
  }

  const updatedAt = now.toISOString();
  evseMap.set(evseUId, { status, updatedAt });

  let available = 0;
  let charging = 0;
  let outOfOrder = 0;
  let totalKnown = 0;

  for (const entry of evseMap.values()) {
    if (IGNORED_FOR_TOTAL.has(entry.status)) continue;
    totalKnown += 1;
    if (entry.status === 'AVAILABLE') available += 1;
    else if (entry.status === 'CHARGING') charging += 1;
    else if (OUT_OF_ORDER_STATUSES.has(entry.status)) outOfOrder += 1;
  }

  const summary = {
    nobilId,
    available,
    charging,
    outOfOrder,
    totalKnown,
    hasAvailable: available > 0,
    updatedAt,
  };

  summaries.set(nobilId, summary);
  return summary;
}

export function getStationSummary(nobilId) {
  return summaries.get(nobilId) ?? null;
}

export function getStationSummaries(ids) {
  const result = {};
  for (const id of ids) {
    const summary = summaries.get(id);
    if (summary) result[id] = summary;
  }
  return result;
}

export function resetAggregator() {
  stations.clear();
  summaries.clear();
}
