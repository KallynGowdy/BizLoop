import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchWithRetry } from '../src/http.ts';

const URL = 'https://example.com/';
let waits: number[];

beforeEach(() => {
  waits = [];
  vi.spyOn(scheduler, 'wait').mockImplementation(async (ms) => {
    waits.push(ms);
    // Nothing really waits here, so a loop that never ended would hang the tests.
    if (waits.length > 9) throw new Error('It never stops asking');
  });
});

/** Answers with each of these in turn: a status, or no answer at all. */
function answers(...given: (number | Error)[]) {
  const mock = vi.mocked(fetch);
  for (const answer of given) {
    if (answer instanceof Error) mock.mockRejectedValueOnce(answer);
    else mock.mockResolvedValueOnce(new Response(null, { status: answer }));
  }
  return mock;
}

describe('asking again', () => {
  it('waits longer each time, until it works', async () => {
    const mock = answers(503, new Error('Lost'), 429, 200);
    expect((await fetchWithRetry(URL)).status).toBe(200);
    expect(mock).toHaveBeenCalledTimes(4);
    expect(waits).toEqual([500, 1000, 2000]);
  });

  it('stops after four times, with the last answer', async () => {
    const mock = answers(500, 502, 503, 504, 200);
    expect((await fetchWithRetry(URL)).status).toBe(504);
    expect(mock).toHaveBeenCalledTimes(4);
  });

  it('is pointless after a refusal', async () => {
    for (const status of [400, 401, 403, 404]) {
      const mock = answers(status);
      mock.mockClear();
      expect((await fetchWithRetry(URL)).status).toBe(status);
      expect(mock).toHaveBeenCalledTimes(1);
    }
  });

  it('never happens to something that can be done only once', async () => {
    for (const answer of [503, new Error('Lost')]) {
      const mock = answers(answer);
      mock.mockClear();
      const result = fetchWithRetry(URL, { method: 'POST' }, 1);
      if (answer instanceof Error) await expect(result).rejects.toThrow('Lost');
      else expect((await result).status).toBe(answer);
      expect(mock).toHaveBeenCalledTimes(1);
    }
    expect(waits).toEqual([]);
  });
});
