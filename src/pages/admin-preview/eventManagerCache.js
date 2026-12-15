// Keep only recent Event Manager records in the authenticated shell's memory.
const TTL = 120_000;
const MAX_SUMMARIES = 250;

export function createEventManagerCache() {
  return { index: null, completions: null, summaries: new Map() };
}

export function readRecent(record) {
  return record && Date.now() - record.at < TTL ? record.value : null;
}

export function remember(value) {
  return { at: Date.now(), value };
}

export function rememberEventSummary(cache, id, stats) {
  if (!cache) return;
  cache.summaries.delete(id);
  cache.summaries.set(id, remember(stats));
  if (cache.summaries.size > MAX_SUMMARIES) cache.summaries.delete(cache.summaries.keys().next().value);
}

export function clearEventManagerCache(cache) {
  if (!cache) return;
  cache.index = null;
  cache.completions = null;
  cache.summaries.clear();
}
