/** The part of an express-session store this needs. */
interface TouchableStore {
  touch?: (sid: string, session: any, callback?: (error?: any) => void) => void;
}

/**
 * Express-session touches the store on every request to push the expiry out. With a
 * seven-day expiry, once a minute per session is enough and saves a write per request.
 */
export function throttleSessionTouch(store: TouchableStore, intervalMs = 60_000, now: () => number = Date.now): void {
  const touch = store.touch?.bind(store);
  if (!touch) return;
  const lastTouch = new Map<string, number>();

  store.touch = (sid, session, callback) => {
    const at = now();
    if (at - (lastTouch.get(sid) ?? -Infinity) < intervalMs) {
      callback?.();
      return;
    }
    // Re-inserted on each touch, so the oldest entries come first.
    lastTouch.delete(sid);
    lastTouch.set(sid, at);
    for (const [key, touchedAt] of lastTouch) {
      if (at - touchedAt < intervalMs) break;
      lastTouch.delete(key);
    }
    touch(sid, session, callback);
  };
}
