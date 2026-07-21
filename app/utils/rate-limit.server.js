// Simple in-memory rate limiter (per dyno). Good enough to stop
// casual abuse of public storefront endpoints.
const buckets = new Map();

function purgeExpired(now) {
  for (const [key, bucket] of buckets) {
    if (now > bucket.resetAt) buckets.delete(key);
  }
}

/**
 * Returns true if the request is allowed, false if rate-limited.
 * @param {string} key - unique key, e.g. `${endpoint}:${ip}`
 * @param {object} opts - { max, windowMs }
 */
export function rateLimit(key, { max = 30, windowMs = 60 * 60 * 1000 } = {}) {
  const now = Date.now();
  if (buckets.size > 10000) purgeExpired(now);

  const bucket = buckets.get(key);
  if (!bucket || now > bucket.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  if (bucket.count >= max) return false;
  bucket.count += 1;
  return true;
}

export function getClientIp(request) {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  return "unknown";
}
