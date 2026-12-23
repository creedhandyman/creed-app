/** No signal, a dropped connection, a request that timed out: worth trying
 *  again as it is. A real answer from the server (it has a code) isn't. */
export function isNetworkError(err: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  if (err instanceof TypeError) return true; // fetch transport failure
  if (err && typeof err === "object") {
    const e = err as { name?: string; message?: string; code?: string };
    if (e.name === "AbortError") return true;
    // Chrome / Firefox / Safari, and what iPhones say when the signal drops.
    if (!e.code && e.message && /failed to fetch|networkerror|load failed|network request failed|connection was lost|appears to be offline|timed out|could not connect/i.test(e.message)) return true;
  }
  return false;
}

/** Give up on a request that hangs (a dead zone that still looks online). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new TypeError("request timed out")), ms); }),
  ]).finally(() => clearTimeout(timer));
}
