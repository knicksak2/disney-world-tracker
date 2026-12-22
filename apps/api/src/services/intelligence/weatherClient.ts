import { UpstreamError } from '../catalog/themeparks.js';

export interface WeatherObservation {
  readonly observed_at: Date;
  readonly temp_f: number;
  readonly precip: number;
  readonly condition: string;
}

export interface WeatherForecastEntry {
  readonly date: Date;
  readonly condition: string;
  readonly precip: number;
  readonly temp_max_f: number;
  readonly temp_min_f: number;
}

export interface WeatherResult {
  readonly current: WeatherObservation | null;
  readonly forecast: WeatherForecastEntry[];
}

export interface WeatherClient {
  getWDWWeather(): Promise<WeatherResult>;
}

export interface WeatherClientOptions {
  /** Serve a cached result until it is this old. Default: hourly. Overridable via WEATHER_REFRESH_MS. */
  ttlMs?: number;
  /** Injectable clock (ms since epoch). */
  now?: () => number;
  /** Retries on a 429 from Open-Meteo. Default 2. */
  maxRetries?: number;
  /** Injectable sleep (tests pass a no-op). */
  sleep?: (ms: number) => Promise<void>;
  /** Per-request timeout across fetch + body read. Default 8s. */
  requestTimeoutMs?: number;
  /** Max backoff/Retry-After wait on 429 before failing fast. Default 5s. */
  maxRetryAfterMs?: number;
  /** Cooldown after a failed refresh before retrying upstream. Default 60s. */
  failureCooldownMs?: number;
}

export const WDW_LAT = 28.3852;
export const WDW_LON = -81.5639;

// Refresh hourly. This drives how often a fresh observed reading lands in
// `weather_observations` (the PK is `observed_at`, so passes inside one TTL
// window are idempotent no-ops). Open-Meteo's free non-commercial tier allows
// <10k calls/day, 5k/hour, 600/minute — one combined current+forecast call per
// hour (~17/day) is a rounding error against that, and the client already
// degrades gracefully on a 429 by serving the stale cache. Overridable via
// WEATHER_REFRESH_MS.
const DEFAULT_TTL_MS = 60 * 60 * 1000;
const DEFAULT_REQUEST_TIMEOUT_MS = 8_000;
const DEFAULT_MAX_RETRY_AFTER_MS = 5_000;
const DEFAULT_FAILURE_COOLDOWN_MS = 60_000;
const defaultSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function isAbortLikeError(err: unknown): boolean {
  if (err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')) {
    return true;
  }
  if (typeof err === 'object' && err !== null && 'name' in err) {
    const name = (err as { name?: unknown }).name;
    return name === 'AbortError' || name === 'TimeoutError';
  }
  return false;
}

export function createWeatherClient(
  fetchImpl: typeof fetch = globalThis.fetch,
  baseUrl = 'https://api.open-meteo.com/v1',
  options: WeatherClientOptions = {},
): WeatherClient {
  const now = options.now ?? Date.now;
  const ttlMs = options.ttlMs
    ?? (process.env.WEATHER_REFRESH_MS ? Number(process.env.WEATHER_REFRESH_MS) : DEFAULT_TTL_MS);
  const maxRetries = options.maxRetries ?? 2;
  const sleep = options.sleep ?? defaultSleep;
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const maxRetryAfterMs = options.maxRetryAfterMs ?? DEFAULT_MAX_RETRY_AFTER_MS;
  const failureCooldownMs = options.failureCooldownMs ?? DEFAULT_FAILURE_COOLDOWN_MS;

  // Process-lifetime cache shared by every caller (sampling pass + prediction),
  // so Open-Meteo is hit at most once per ttl regardless of request/pass volume.
  let cache: WeatherResult | null = null;
  let cachedAt = 0;
  let failedAt = 0;
  let lastError: unknown = null;
  let inFlight: Promise<WeatherResult> | null = null;

  async function fetchFresh(): Promise<WeatherResult> {
    // `timeformat=unixtime` returns all times as UTC epoch seconds, removing the
    // ambiguity of parsing a zoneless local-time string on a UTC server. No `hourly`
    // block — it was never used and only bloated the response.
    const url = `${baseUrl}/forecast?latitude=${WDW_LAT}&longitude=${WDW_LON}`
      + `&current=temperature_2m,precipitation,weather_code`
      + `&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum`
      + `&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=America%2FNew_York`
      + `&timeformat=unixtime&forecast_days=14`;

    let res: Response | undefined;
    let data: any;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      const controller = new AbortController();
      const timeoutErr = Object.assign(
        new Error(`Open-Meteo weather request timed out after ${requestTimeoutMs}ms`),
        { name: 'AbortError' },
      );
      let didTimeout = false;
      const timer = setTimeout(() => {
        didTimeout = true;
        controller.abort(timeoutErr);
      }, requestTimeoutMs);
      (timer as { unref?: () => void }).unref?.();

      let shouldRetry429 = false;
      let retryWaitMs = 0;
      try {
        try {
          res = await fetchImpl(url, { signal: controller.signal });
        } catch (err) {
          if (didTimeout || isAbortLikeError(err)) {
            throw new UpstreamError('aborted', 'Open-Meteo weather request timed out', { url, cause: err });
          }
          throw new UpstreamError('network', 'Failed to fetch Open-Meteo weather', { url, cause: err });
        }

        if (res.status === 429 && attempt < maxRetries) {
          const retryAfter = Number(res.headers?.get?.('retry-after'));
          if (Number.isFinite(retryAfter) && retryAfter * 1000 > maxRetryAfterMs) {
            // Do not stall the shared `inFlight` promise on a long Retry-After.
            break;
          }
          const rawWait = Number.isFinite(retryAfter) && retryAfter > 0
            ? retryAfter * 1000
            : 1000 * Math.pow(2, attempt);
          retryWaitMs = Math.min(rawWait, maxRetryAfterMs);
          shouldRetry429 = true;
        } else {
          if (!res.ok) {
            throw new UpstreamError('http_status', 'Open-Meteo returned error', { url, status: res.status });
          }

          try {
            data = await res.json();
          } catch (err) {
            if (didTimeout || isAbortLikeError(err)) {
              throw new UpstreamError('aborted', 'Open-Meteo weather request timed out', { url, cause: err });
            }
            throw new UpstreamError('invalid_response', 'Open-Meteo returned invalid JSON', { url, cause: err });
          }
          break;
        }
      } finally {
        clearTimeout(timer);
      }

      if (shouldRetry429) {
        await sleep(retryWaitMs);
      }
    }

    if (data === undefined) {
      if (!res || !res.ok) {
        throw new UpstreamError('http_status', 'Open-Meteo returned error', { url, status: res?.status ?? 0 });
      }
      throw new UpstreamError('invalid_response', 'Open-Meteo returned invalid JSON', { url });
    }

    let current: WeatherObservation | null = null;
    if (data.current && typeof data.current.time === 'number') {
      current = {
        observed_at: new Date(data.current.time * 1000), // unix seconds → ms
        temp_f: data.current.temperature_2m ?? 0,
        precip: data.current.precipitation ?? 0,
        condition: mapWeatherCode(data.current.weather_code),
      };
    }

    const forecast: WeatherForecastEntry[] = [];
    if (data.daily && Array.isArray(data.daily.time)) {
      for (let i = 0; i < data.daily.time.length; i++) {
        forecast.push({
          date: new Date(data.daily.time[i] * 1000),
          condition: mapWeatherCode(data.daily.weather_code[i]),
          temp_max_f: data.daily.temperature_2m_max[i] ?? 0,
          temp_min_f: data.daily.temperature_2m_min[i] ?? 0,
          precip: data.daily.precipitation_sum[i] ?? 0,
        });
      }
    }

    return { current, forecast };
  }

  return {
    async getWDWWeather(): Promise<WeatherResult> {
      if (cache && now() - cachedAt < ttlMs) return cache;
      if (failureCooldownMs > 0 && failedAt > 0 && now() - failedAt < failureCooldownMs) {
        if (cache) return cache;
        throw lastError;
      }
      // De-dupe concurrent refreshes so a burst of callers triggers one fetch.
      if (inFlight) return inFlight;
      inFlight = (async () => {
        try {
          const fresh = await fetchFresh();
          cache = fresh;
          cachedAt = now();
          failedAt = 0;
          lastError = null;
          return fresh;
        } catch (err) {
          failedAt = now();
          lastError = err;
          // Degrade gracefully: serve a stale cache if we have one (e.g. a 429 on
          // the daily refresh), so predictions keep their weather signal.
          if (cache) return cache;
          throw err;
        } finally {
          inFlight = null;
        }
      })();
      return inFlight;
    },
  };
}

function mapWeatherCode(code: number): string {
  if (code == null) return 'clear';
  if (code <= 3) return 'clear'; // 0=Clear, 1,2,3=Partly cloudy
  if (code >= 45 && code <= 48) return 'cloudy'; // Fog
  if (code >= 51 && code <= 67) return 'rain'; // Drizzle / Rain
  if (code >= 71 && code <= 86) return 'rain'; // Snow / Showers
  if (code >= 95) return 'storm'; // Thunderstorm
  return 'clear';
}
