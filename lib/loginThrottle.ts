// In-memory throttle for failed logins. The app runs as a single Node process, so a module-level
// Map is enough; it resets on restart, which is fine for slowing down password guessing.
// Failures are counted per username (protects one account from a distributed guesser) and per
// client IP (stops one client cycling through usernames).

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_USERNAME = 5;
const MAX_FAILURES_PER_IP = 20;

interface Bucket {
  count: number;
  resetAt: number;
}

const failures = new Map<string, Bucket>();

function keys(username: string, ip: string | null): [string, number][] {
  const out: [string, number][] = [[`u:${username.toLowerCase()}`, MAX_FAILURES_PER_USERNAME]];
  if (ip) out.push([`ip:${ip}`, MAX_FAILURES_PER_IP]);
  return out;
}

function liveBucket(key: string, now: number): Bucket | undefined {
  const bucket = failures.get(key);
  if (bucket && bucket.resetAt <= now) {
    failures.delete(key);
    return undefined;
  }
  return bucket;
}

/** Seconds until another attempt is allowed, or 0 if the attempt may proceed. */
export function loginRetryAfter(username: string, ip: string | null): number {
  const now = Date.now();
  let wait = 0;
  for (const [key, max] of keys(username, ip)) {
    const bucket = liveBucket(key, now);
    if (bucket && bucket.count >= max) wait = Math.max(wait, Math.ceil((bucket.resetAt - now) / 1000));
  }
  return wait;
}

export function recordLoginFailure(username: string, ip: string | null): void {
  const now = Date.now();
  for (const [key] of keys(username, ip)) {
    const bucket = liveBucket(key, now);
    if (bucket) bucket.count++;
    else failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
  }
  // Keep the map from growing without bound under a flood of junk usernames.
  if (failures.size > 10_000) {
    for (const [key, bucket] of failures) if (bucket.resetAt <= now) failures.delete(key);
  }
}

export function clearLoginFailures(username: string): void {
  failures.delete(`u:${username.toLowerCase()}`);
}

export function clientIp(headers: Headers): string | null {
  return headers.get("x-forwarded-for")?.split(",")[0].trim() || headers.get("x-real-ip") || null;
}
