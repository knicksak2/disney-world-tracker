import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import { loadConfig, ConfigError } from '../config.js';

function validBaseEnv(): NodeJS.ProcessEnv {
  return {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://user:pass@localhost:5432/appdb',
    REDIS_URL: 'redis://localhost:6379',
    SESSION_SECRET: 'a'.repeat(32),
    DISNEY_SYNC_GATEWAY_USERNAME: 'disney-user',
    DISNEY_SYNC_GATEWAY_PASSWORD: 'disney-pass',
    SAMPLING_CRON_SECRET: 'test-sampling-cron-secret',
    PIN_RECONCILE_CRON_SECRET: 'test-pin-reconcile-secret',
    TRIP_BOOKING_CRON_SECRET: 'test-trip-booking-cron-secret',
    ACCOUNT_DELETION_CRON_SECRET: 'test-account-deletion-cron-secret',
    SUPPORT_EMAIL: 'support@example.com',
    ADMIN_PANEL_USERNAME: 'admin-user',
    ADMIN_PANEL_PASSWORD: 'admin-password',
    PHOTO_HARM_API_KEY: 'test-harm-api-key',
  };
}

function servedParks(value: string | undefined): readonly string[] | undefined {
  const env = validBaseEnv();
  if (value !== undefined) env.WAIT_BIAS_SERVED_PARKS = value;
  return loadConfig(env).intelligence.waitBiasServedParks;
}

describe('Config - WAIT_BIAS_SERVED_PARKS (crowd-calendar R20.3)', () => {
  it('defaults to Magic Kingdom and Hollywood Studios when unset', () => {
    expect(servedParks(undefined)).toEqual(['Magic Kingdom', 'Hollywood Studios']);
  });

  it('accepts a single park', () => {
    expect(servedParks('Magic Kingdom')).toEqual(['Magic Kingdom']);
  });

  it('trims, matches case-insensitively, normalizes spelling, and de-duplicates', () => {
    expect(servedParks(' epcot , Animal Kingdom,EPCOT ')).toEqual(['EPCOT', 'Animal Kingdom']);
  });

  it('treats an empty or whitespace-only value as "no parks" (the rollback lever)', () => {
    expect(servedParks('')).toEqual([]);
    expect(servedParks('  ')).toEqual([]);
  });

  it.each(['Typhoon Lagoon', 'Magic Kingdom,Epcot Center'])(
    'rejects %j with a ConfigError naming the variable',
    (value) => {
      let thrown: unknown;
      try {
        servedParks(value);
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(ConfigError);
      expect((thrown as ConfigError).message).toContain('WAIT_BIAS_SERVED_PARKS');
      expect((thrown as ConfigError).message).toContain('Magic Kingdom, EPCOT, Hollywood Studios, Animal Kingdom');
    },
  );
});

describe('composeServices wiring (crowd-calendar R20.3)', () => {
  it('passes the configured park list to the prediction service', () => {
    const path = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'composeServices.ts');
    const source = readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n');
    expect(source).toContain('waitBiasServedParks: config.intelligence.waitBiasServedParks');
  });
});
