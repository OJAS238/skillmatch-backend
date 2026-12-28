// Small in-memory rate limiter (Day 24). Counts reset when the server restarts, which is fine for one instance.
export function rateLimit({ windowMs, max, keyOf = (req) => req.ip, now = Date.now }) {
  const hits = new Map(); // key -> { count, resetAt }
  return (req, res, next) => {
    const t = now();
    if (hits.size > 1000) for (const [k, v] of hits) if (v.resetAt <= t) hits.delete(k);

    const key = keyOf(req);
    let h = hits.get(key);
    if (!h || h.resetAt <= t) {
      h = { count: 0, resetAt: t + windowMs };
      hits.set(key, h);
    }
    h.count += 1;
    if (h.count <= max) return next();

    const seconds = Math.ceil((h.resetAt - t) / 1000);
    res.set('Retry-After', String(seconds));
    return res.status(429).json({
      success: false,
      code: 'RATE_LIMITED',
      message: `Too many requests. Please wait ${Math.ceil(seconds / 60)} minute(s) and try again.`,
    });
  };
}