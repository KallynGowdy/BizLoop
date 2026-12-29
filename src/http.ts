const RETRIED = new Set([429, 500, 502, 503, 504]);
const TIMEOUT_MS = 60_000;

/**
 * `fetch`, tried again after a failure that may pass. Use it only for requests that
 * are safe to repeat: one that failed here may still have reached the server.
 */
export async function fetchWithRetry(
  url: string,
  init: RequestInit = {},
  attempts = 4,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (attempt === attempts || !RETRIED.has(response.status)) return response;
      await response.body?.cancel();
    } catch (error) {
      if (attempt === attempts) throw error;
    }
    await scheduler.wait(500 * 2 ** (attempt - 1));
  }
}
