/**
 * A small in-process cache for public pages whose numbers can be minutes old.
 * Per instance and unshared on purpose: it only has to keep a crawler or a
 * link going viral from turning into a database query per view.
 */
export function ttlCached<Args extends unknown[], T>(
  ttlMs: number,
  load: (...args: Args) => Promise<T>,
): (...args: Args) => Promise<T> {
  const entries = new Map<string, { at: number; value: T }>();

  return async (...args: Args) => {
    const key = JSON.stringify(args);
    const hit = entries.get(key);
    if (hit && Date.now() - hit.at < ttlMs) return hit.value;

    const value = await load(...args);
    entries.set(key, { at: Date.now(), value });
    return value;
  };
}
