/**
 * Simple in-memory fixed-window rate limiter for the public (storefront)
 * endpoints. Per-process, which is fine for a single web dyno; if the app
 * ever scales to multiple dynos this should move to Redis, but even then a
 * per-dyno limit still caps abuse.
 */

const buckets = new Map();
const MAX_BUCKETS = 10000;

/**
 * @param {string} key - Identity to limit on (e.g. `${ip}:${endpoint}`)
 * @param {number} limit - Max requests per window
 * @param {number} windowMs - Window length in milliseconds
 * @returns {boolean} true if the request is allowed
 */
export function rateLimit(key, limit, windowMs) {
  const now = Date.now();

  // Opportunistic sweep so the map can't grow unbounded
  if (buckets.size > MAX_BUCKETS) {
    for (const [k, bucket] of buckets) {
      if (now - bucket.start >= windowMs) {
        buckets.delete(k);
      }
    }
  }

  const bucket = buckets.get(key);
  if (!bucket || now - bucket.start >= windowMs) {
    buckets.set(key, { start: now, count: 1 });
    return true;
  }

  bucket.count++;
  return bucket.count <= limit;
}

/**
 * Client IP behind the Heroku router (first entry of X-Forwarded-For).
 */
export function getClientIp(request) {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return "unknown";
}
