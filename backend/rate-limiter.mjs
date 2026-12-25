export function createRateLimiter({ windowMs, maxRequests, maxEntries = 20_000, cleanupEvery = 100, now = Date.now } = {}) {
  if (!Number.isFinite(windowMs) || windowMs <= 0) throw new TypeError("windowMs debe ser positivo.");
  if (!Number.isInteger(maxRequests) || maxRequests < 1) throw new TypeError("maxRequests debe ser un entero positivo.");
  if (!Number.isInteger(maxEntries) || maxEntries < 1) throw new TypeError("maxEntries debe ser un entero positivo.");
  if (!Number.isInteger(cleanupEvery) || cleanupEvery < 1) throw new TypeError("cleanupEvery debe ser un entero positivo.");

  const buckets = new Map();
  let requestsSinceCleanup = 0;

  function cleanup(currentTime) {
    for (const [key, bucket] of buckets) {
      if (currentTime - bucket.start >= windowMs) buckets.delete(key);
    }
    requestsSinceCleanup = 0;
  }

  function allowed(key) {
    const currentTime = now();
    requestsSinceCleanup += 1;
    if (requestsSinceCleanup >= cleanupEvery || buckets.size >= maxEntries) cleanup(currentTime);

    const bucket = buckets.get(key);
    if (!bucket) {
      if (buckets.size >= maxEntries) return false;
      buckets.set(key, { start: currentTime, count: 1 });
      return true;
    }
    if (currentTime - bucket.start >= windowMs) {
      buckets.set(key, { start: currentTime, count: 1 });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= maxRequests;
  }

  return Object.assign(allowed, { size: () => buckets.size, cleanup: () => cleanup(now()) });
}
