import { describe, it, expect, vi } from 'vitest';
import { createWeatherClient } from '../weatherClient.js';

function okResponse(body: any) {
  return { ok: true, status: 200, headers: { get: () => null }, json: async () => body } as any;
}
function status429() {
  return { ok: false, status: 429, headers: { get: () => null } } as any;
}

const SAMPLE = {
  current: { time: 1754340300, temperature_2m: 85.4, precipitation: 0, weather_code: 3 },
  daily: {
    time: [1754280000],
    weather_code: [61], // rain
    temperature_2m_max: [90],
    temperature_2m_min: [75],
    precipitation_sum: [0.2],
  },
};

describe('weatherClient', () => {
  it('parses unixtime into a correct UTC observed_at and caches within the TTL', async () => {
    const fetchMock = vi.fn(async () => okResponse(SAMPLE));
    let t = 1000;
    const client = createWeatherClient(fetchMock as any, 'https://x', { now: () => t, ttlMs: 10_000, sleep: async () => {} });

    const first = await client.getWDWWeather();
    expect(first.current?.temp_f).toBe(85.4);
    expect(first.current?.condition).toBe('clear'); // code 3
    // unix seconds → correct UTC instant, independent of server timezone
    expect(first.current?.observed_at.toISOString()).toBe(new Date(1754340300 * 1000).toISOString());
    expect(first.forecast[0]!.condition).toBe('rain'); // code 61

    t = 5000; // still within TTL
    await client.getWDWWeather();
    expect(fetchMock).toHaveBeenCalledTimes(1); // served from cache

    t = 20_000; // past TTL
    await client.getWDWWeather();
    expect(fetchMock).toHaveBeenCalledTimes(2); // refetched
  });

  it('retries on 429 then succeeds', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return calls < 2 ? status429() : okResponse(SAMPLE);
    });
    const sleep = vi.fn(async () => {});
    const client = createWeatherClient(fetchMock as any, 'https://x', { now: () => 1, ttlMs: 1000, sleep, maxRetries: 2 });

    const r = await client.getWDWWeather();
    expect(r.current?.temp_f).toBe(85.4);
    expect(calls).toBe(2);
    expect(sleep).toHaveBeenCalledTimes(1);
  });

  it('defaults to an hourly refresh cadence when no ttl is given', async () => {
    const fetchMock = vi.fn(async () => okResponse(SAMPLE));
    let t = 0;
    // No ttlMs → the default hourly cadence applies.
    const client = createWeatherClient(fetchMock as any, 'https://x', { now: () => t });

    await client.getWDWWeather();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    t = 59 * 60 * 1000; // 59 min later — still within the hour
    await client.getWDWWeather();
    expect(fetchMock).toHaveBeenCalledTimes(1); // served from cache

    t = 61 * 60 * 1000; // just past the hour
    await client.getWDWWeather();
    expect(fetchMock).toHaveBeenCalledTimes(2); // refetched
  });

  it('serves a stale cache when a later refresh 429s (graceful degrade)', async () => {
    let mode: 'ok' | '429' = 'ok';
    const fetchMock = vi.fn(async () => (mode === 'ok' ? okResponse(SAMPLE) : status429()));
    let t = 0;
    const client = createWeatherClient(fetchMock as any, 'https://x', { now: () => t, ttlMs: 100, sleep: async () => {}, maxRetries: 1 });

    const first = await client.getWDWWeather();
    expect(first.current?.temp_f).toBe(85.4);

    t = 1000; // past TTL → tries to refresh
    mode = '429'; // ...but Open-Meteo rate-limits
    const second = await client.getWDWWeather();
    expect(second.current?.temp_f).toBe(85.4); // stale value still served, no throw
  });

  it('aborts a hung fetch after requestTimeoutMs, clears inFlight, and allows later recovery', async () => {
    let call = 0;
    const fetchMock = vi.fn((_url: string, init?: RequestInit) => {
      call += 1;
      if (call === 1) {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        });
      }
      return Promise.resolve(okResponse(SAMPLE));
    });
    let t = 1_000;
    const client = createWeatherClient(fetchMock as any, 'https://x', {
      now: () => t,
      ttlMs: 10_000,
      requestTimeoutMs: 25,
      failureCooldownMs: 5_000,
      sleep: async () => {},
    });

    await expect(client.getWDWWeather()).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });

    // Inside cooldown: fails fast without re-hitting fetch.
    await expect(client.getWDWWeather()).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // After cooldown: inFlight was cleared, so recovery succeeds.
    t = 10_000;
    const recovered = await client.getWDWWeather();
    expect(recovered.current?.temp_f).toBe(85.4);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts a hung res.json() body read after requestTimeoutMs', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? Object.assign(new Error('aborted'), { name: 'AbortError' }));
          });
        }),
    }));
    const client = createWeatherClient(fetchMock as any, 'https://x', {
      now: () => 1_000,
      requestTimeoutMs: 25,
      failureCooldownMs: 0,
      sleep: async () => {},
    });

    await expect(client.getWDWWeather()).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'aborted',
    });
  });

  it('fails fast without sleeping when 429 carries a Retry-After beyond maxRetryAfterMs', async () => {
    let mode: 'ok' | '429' = 'ok';
    const fetchMock = vi.fn(async () =>
      mode === 'ok'
        ? okResponse(SAMPLE)
        : ({ ok: false, status: 429, headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '86400' : null) } } as any),
    );
    const sleep = vi.fn(async () => {});
    let t = 0;
    const client = createWeatherClient(fetchMock as any, 'https://x', {
      now: () => t,
      ttlMs: 100,
      maxRetries: 2,
      maxRetryAfterMs: 5_000,
      failureCooldownMs: 60_000,
      sleep,
    });

    const first = await client.getWDWWeather();
    expect(first.current?.temp_f).toBe(85.4);

    t = 1_000;
    mode = '429';
    const degraded = await client.getWDWWeather();
    expect(degraded.current?.temp_f).toBe(85.4);
    expect(sleep).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('caps 429 Retry-After within maxRetryAfterMs and enforces failureCooldownMs', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      return {
        ok: false,
        status: 429,
        headers: { get: (k: string) => (k.toLowerCase() === 'retry-after' ? '2' : null) },
      } as any;
    });
    const sleep = vi.fn(async () => {});
    let t = 1_000;
    const client = createWeatherClient(fetchMock as any, 'https://x', {
      now: () => t,
      maxRetries: 2,
      maxRetryAfterMs: 5_000,
      failureCooldownMs: 10_000,
      sleep,
    });

    await expect(client.getWDWWeather()).rejects.toMatchObject({
      name: 'UpstreamError',
      kind: 'http_status',
      status: 429,
    });
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenNthCalledWith(1, 2_000);
    expect(calls).toBe(3);

    // Inside cooldown: does not re-hit fetch.
    t = 5_000;
    await expect(client.getWDWWeather()).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(3);

    // Past cooldown: retries upstream again.
    t = 12_000;
    await expect(client.getWDWWeather()).rejects.toMatchObject({ status: 429 });
    expect(calls).toBe(6);
  });
});
