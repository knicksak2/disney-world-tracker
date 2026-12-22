import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { intelligenceRoutes } from '../routes.js';
import type { SamplingService } from '../samplingService.js';
import type { PredictionService } from '../predictionService.js';
import type { WeatherClient } from '../weatherClient.js';
import { registerErrorHandler } from '../../../errors/handler.js';
import { AppError } from '../../../errors/AppError.js';

describe('Intelligence Routes', () => {
  const fakeSamplingService: SamplingService = {
    runSamplingPass: vi.fn().mockResolvedValue(undefined),
  };

  const fakePredictionService: PredictionService = {
    getDaySnapshot: vi.fn(),
    getCrowdMultiplier: vi.fn(),
    getCrowdCalendarDay: vi.fn().mockResolvedValue({}),
    getRawForecast: vi.fn(),
    getCalibratedForecast: vi.fn(),
    getWaitInsights: vi.fn().mockResolvedValue({}),
  };

  const fakeWeatherClient: WeatherClient = {
    getWDWWeather: vi.fn().mockResolvedValue({ current: null, forecast: [] }),
  };

  function buildTestApp() {
    const app = Fastify();
    app.decorate('config', { intelligence: { samplingCronSecret: 'secret123' } } as any);
    
    registerErrorHandler(app);

    const requireSession = async (req: any) => {
      if (!req.headers.authorization) {
        throw new AppError('unauthorized', 'Missing session');
      }
    };

    void app.register(intelligenceRoutes({
      samplingService: fakeSamplingService,
      predictionService: fakePredictionService,
      weatherClient: fakeWeatherClient,
      requireSession,
    }));

    return app;
  }

  it('POST /internal/sampling/run - 401 on missing secret', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/internal/sampling/run',
    });
    expect(res.statusCode).toBe(401);
  });

  it('POST /internal/sampling/run - 401 on wrong secret', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/internal/sampling/run',
      headers: { 'x-cron-secret': 'wrong' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('POST /internal/sampling/run - 202 and runs async', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'POST',
      url: '/internal/sampling/run',
      headers: { 'x-cron-secret': 'secret123' },
    });
    
    expect(res.statusCode).toBe(202);
    expect(res.json()).toEqual({ status: 'accepted' });
    expect(fakeSamplingService.runSamplingPass).toHaveBeenCalled();
  });

  it('HEAD /internal/sampling/run - 401 on missing secret', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'HEAD',
      url: '/internal/sampling/run',
    });
    expect(res.statusCode).toBe(401);
  });

  it('HEAD /internal/sampling/run - 202 with empty body and runs async', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'HEAD',
      url: '/internal/sampling/run',
      headers: { 'x-cron-secret': 'secret123' },
    });

    expect(res.statusCode).toBe(202);
    expect(res.body).toBe(''); // HEAD carries no body — cannot be "too large"
    expect(fakeSamplingService.runSamplingPass).toHaveBeenCalled();
  });

  it('GET /crowd-calendar - 401 without session', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=Magic%20Kingdom&from=2024-01-01&to=2024-01-02',
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /crowd-calendar - calls service and returns days', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=Magic%20Kingdom&from=2024-01-01&to=2024-01-02',
      headers: { authorization: 'Bearer token' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().days).toHaveLength(2);
    expect(fakePredictionService.getCrowdCalendarDay).toHaveBeenCalledTimes(2);
  });

  it('GET /crowd-calendar - defaults to Magic Kingdom when park parameter is omitted', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/crowd-calendar?from=2024-01-01&to=2024-01-01',
      headers: { authorization: 'Bearer token' },
    });
    expect(res.statusCode).toBe(200);
    expect(fakePredictionService.getCrowdCalendarDay).toHaveBeenCalledWith('Magic Kingdom', expect.any(Date));
  });

  it('GET /experiences/:id/wait-insights - 401 without session', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/experiences/11111111-1111-4111-8111-111111111111/wait-insights',
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /experiences/:id/wait-insights - calls service', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/experiences/11111111-1111-4111-8111-111111111111/wait-insights',
      headers: { authorization: 'Bearer token' },
    });
    expect(res.statusCode).toBe(200);
    expect(fakePredictionService.getWaitInsights).toHaveBeenCalled();
  });

  it('GET /weather/current - 401 without session', async () => {
    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/weather/current',
    });
    expect(res.statusCode).toBe(401);
  });

  it('GET /weather/current - returns 200 with current: null when observation absent', async () => {
    fakeWeatherClient.getWDWWeather = vi.fn().mockResolvedValue({
      current: null,
      forecast: [],
    });

    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/weather/current',
      headers: { authorization: 'Bearer token' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ current: null });
  });

  it('GET /weather/current - returns 200 with mapped tempF and condition when present', async () => {
    fakeWeatherClient.getWDWWeather = vi.fn().mockResolvedValue({
      current: {
        observed_at: new Date('2026-09-18T10:00:00Z'),
        temp_f: 78.5,
        precip: 0,
        condition: 'Sunny',
      },
      forecast: [],
    });

    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/weather/current',
      headers: { authorization: 'Bearer token' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      current: {
        tempF: 78.5,
        condition: 'Sunny',
      },
    });
  });

  it('GET /weather/current - degrades to 200 { current: null } when weatherClient throws', async () => {
    fakeWeatherClient.getWDWWeather = vi.fn().mockRejectedValue(new Error('Open-Meteo timeout'));

    const app = buildTestApp();
    const res = await app.inject({
      method: 'GET',
      url: '/weather/current',
      headers: { authorization: 'Bearer token' },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ current: null });
  });

  it('GET /crowd-calendar - uses getCrowdCalendarRange and defaults includeRideSignals by range width', async () => {
    const getCrowdCalendarRange = vi.fn().mockResolvedValue([{ date: '2026-12-22' }]);
    const app = Fastify();
    app.decorate('config', { intelligence: { samplingCronSecret: 'secret123' } } as any);
    registerErrorHandler(app);
    void app.register(intelligenceRoutes({
      samplingService: fakeSamplingService,
      predictionService: { ...fakePredictionService, getCrowdCalendarRange },
      weatherClient: fakeWeatherClient,
      requireSession: async () => {},
    }));

    // Multi-day default: includeRideSignals = false
    const multi = await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=EPCOT&from=2026-12-01&to=2026-12-10',
    });
    expect(multi.statusCode).toBe(200);
    expect(getCrowdCalendarRange).toHaveBeenLastCalledWith(
      'EPCOT',
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-10T00:00:00Z'),
      { includeRideSignals: false },
    );

    // Single-day default: includeRideSignals = true
    const single = await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=EPCOT&from=2026-12-22&to=2026-12-22',
    });
    expect(single.statusCode).toBe(200);
    expect(getCrowdCalendarRange).toHaveBeenLastCalledWith(
      'EPCOT',
      new Date('2026-12-22T00:00:00Z'),
      new Date('2026-12-22T00:00:00Z'),
      { includeRideSignals: true },
    );

    // Explicit overrides honored
    await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=EPCOT&from=2026-12-01&to=2026-12-10&includeRideSignals=true',
    });
    expect(getCrowdCalendarRange).toHaveBeenLastCalledWith(
      'EPCOT',
      new Date('2026-12-01T00:00:00Z'),
      new Date('2026-12-10T00:00:00Z'),
      { includeRideSignals: true },
    );

    await app.inject({
      method: 'GET',
      url: '/crowd-calendar?park=EPCOT&from=2026-12-22&to=2026-12-22&includeRideSignals=false',
    });
    expect(getCrowdCalendarRange).toHaveBeenLastCalledWith(
      'EPCOT',
      new Date('2026-12-22T00:00:00Z'),
      new Date('2026-12-22T00:00:00Z'),
      { includeRideSignals: false },
    );
  });
});
