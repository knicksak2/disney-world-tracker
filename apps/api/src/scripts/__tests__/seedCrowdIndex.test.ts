import { describe, it, expect, vi } from 'vitest';
import { join } from 'node:path';
import fc from 'fast-check';
import { normalizeSeedLevel, runSeedCrowdIndex, SEED_BASELINE_MIN_DAYS } from '../seedCrowdIndexLogic.js';
import { IntelligenceRepo } from '../../services/intelligence/IntelligenceRepo.js';

// Fixture mirrors the REAL WDW Passport month-page markup: <h4> carries classes,
// the crowd bubble div has a long class list, and each day cell has an overall
// crowd bubble (with no preceding <h4>) that must NOT be captured as a park.
const REAL_MARKUP = `
  <div class="md:grid-cols-7 grid">
    <a href="https://wdwpassport.com/past-crowds/june-2026/15" class="crowd-day-level-6 border-b border-r px-3 py-4 text-sm">
      <div class="flex items-center">
        <div class="crowd-bubble-level-6 mr-auto inline-flex h-8 w-8 items-center justify-center rounded-full font-semibold leading-none"> 6 </div>
        <div class="w-5 text-center text-lg font-medium text-black">15</div>
      </div>
      <ul class="mt-3 space-y-2">
        <li class="flex items-center text-xs"> <h4 class="flex-1 text-right leading-tight">Magic Kingdom</h4> <div class="crowd-bubble-level-10 ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 font-semibold leading-none text-gray-600">10</div> </li>
        <li class="flex items-center text-xs"> <h4 class="flex-1 text-right leading-tight">Epcot</h4> <div class="crowd-bubble-level-7 ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 font-semibold leading-none text-gray-600">7</div> </li>
        <li class="flex items-center text-xs"> <h4 class="flex-1 text-right leading-tight">Animal Kingdom</h4> <div class="crowd-bubble-level-1 ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 font-semibold leading-none text-gray-600">1</div> </li>
        <li class="flex items-center text-xs"> <h4 class="flex-1 text-right leading-tight">Typhoon Lagoon</h4> <div class="crowd-bubble-level-5 ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 font-semibold leading-none text-gray-600">5</div> </li>
      </ul>
    </a>
    <a href="https://wdwpassport.com/past-crowds/june-2026/16" class="crowd-day-level-3 border-b border-r px-3 py-4 text-sm">
      <div class="flex items-center">
        <div class="crowd-bubble-level-3 mr-auto inline-flex h-8 w-8 items-center justify-center rounded-full font-semibold leading-none"> 3 </div>
        <div class="w-5 text-center text-lg font-medium text-black">16</div>
      </div>
      <ul class="mt-3 space-y-2">
        <li class="flex items-center text-xs"> <h4 class="flex-1 text-right leading-tight">Magic Kingdom</h4> <div class="crowd-bubble-level-2 ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full bg-gray-200 font-semibold leading-none text-gray-600">2</div> </li>
      </ul>
    </a>
  </div>
`;

describe('seedCrowdIndexLogic', () => {
  it('parses real-markup day blocks, binds parks to the right date, maps/clamps, and writes source=seed', async () => {
    const mockRepo = {
      upsertParkCrowdIndices: vi.fn().mockResolvedValue(undefined),
    } as unknown as IntelligenceRepo;

    const mockFsLib = {
      readdir: vi.fn().mockResolvedValue(['june-2026.html', 'ignored.txt']),
      readFile: vi.fn().mockResolvedValue(REAL_MARKUP),
    };

    await runSeedCrowdIndex({
      repo: mockRepo,
      dir: '/test/seed-data',
      fsLib: mockFsLib,
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    });

    // Only the .html file is read
    expect(mockFsLib.readFile).toHaveBeenCalledTimes(1);
    expect(mockFsLib.readFile).toHaveBeenCalledWith(join('/test/seed-data', 'june-2026.html'), 'utf8');

    expect(mockRepo.upsertParkCrowdIndices).toHaveBeenCalledTimes(1);
    const rows = (mockRepo.upsertParkCrowdIndices as any).mock.calls[0][0];

    // Day 15: MK, Epcot, Animal Kingdom (Typhoon Lagoon is not a theme park → ignored).
    // Day 16: MK only. Total = 4 rows. The overall day bubbles (6 and 3) are NOT parks.
    expect(rows).toHaveLength(4);

    // Fewer than SEED_BASELINE_MIN_DAYS (30) rows -> baseline falls back to 5.0 (R22.4).
    // Epcot → EPCOT, level 7 -> 1.0 + (7 - 5) / 10 = 1.2, bound to June 15
    expect(rows).toContainEqual(expect.objectContaining({
      park: 'EPCOT', date: new Date('2026-06-15T00:00:00Z'), crowd_index: 1.2,
      daily_avg_wait: 0, sample_count: 0, source: 'seed',
    }));
    // MK level 10 → 1.5, June 15
    expect(rows).toContainEqual(expect.objectContaining({
      park: 'Magic Kingdom', date: new Date('2026-06-15T00:00:00Z'), crowd_index: 1.5, source: 'seed',
    }));
    // Animal Kingdom level 1 → 0.6, June 15
    expect(rows).toContainEqual(expect.objectContaining({
      park: 'Animal Kingdom', date: new Date('2026-06-15T00:00:00Z'), crowd_index: 0.6, source: 'seed',
    }));
    // Day 16 MK level 2 → 0.7, bound to June 16 (proves per-day binding, not the overall level-3 bubble)
    expect(rows).toContainEqual(expect.objectContaining({
      park: 'Magic Kingdom', date: new Date('2026-06-16T00:00:00Z'), crowd_index: 0.7, source: 'seed',
    }));

    // The day-overall bubbles (levels 6 and 3) must not have been captured as parks.
    const badLevel6 = rows.some((r: any) => r.crowd_index === normalizeSeedLevel(6, 5.0));
    expect(badLevel6).toBe(false);
  });

  it('centers a park on its empirical mean once >= SEED_BASELINE_MIN_DAYS rows exist (R22.4)', async () => {
    // Build 30 MK days: fifteen level-2 days and fifteen level-4 days -> mean = 3.0.
    // Plus one level-3 day? Even cleaner: 29 days of 3, 1 day of 3 -> mean 3.0, or
    // 14 days at 2, 14 days at 4, 1 day at 3, 1 day at 6 -> sum = 93, mean = 3.1.
    // Keep exact mean 3.0: 14 days at 2, 14 days at 4, 1 day at 3, 1 day at 3 (total 30, sum 90, mean 3.0).
    // Include one day at 6 by using 16 at 2, 13 at 4, 1 at 6 -> sum = 32+52+6 = 90, mean = 3.0!
    const levels: number[] = [
      ...Array.from({ length: 16 }, () => 2),
      ...Array.from({ length: 13 }, () => 4),
      6,
    ];
    expect(levels).toHaveLength(SEED_BASELINE_MIN_DAYS);
    const cells = levels.map((lvl, idx) => `
      <a href="https://wdwpassport.com/past-crowds/march-2026/${idx + 1}">
        <ul>
          <li><h4 class="x">Magic Kingdom</h4><div class="crowd-bubble-level-${lvl}">${lvl}</div></li>
        </ul>
      </a>
    `).join('\n');

    const mockRepo = { upsertParkCrowdIndices: vi.fn().mockResolvedValue(undefined) } as unknown as IntelligenceRepo;
    await runSeedCrowdIndex({
      repo: mockRepo,
      dir: '/test/seed-data',
      fsLib: {
        readdir: vi.fn().mockResolvedValue(['mar-2026.html']),
        readFile: vi.fn().mockResolvedValue(cells),
      },
      log: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    });

    const rows = (mockRepo.upsertParkCrowdIndices as any).mock.calls[0][0];
    expect(rows).toHaveLength(30);
    // Level 2 -> 0.9, Level 4 -> 1.1, Level 6 -> 1.3 (centered on empirical mean 3.0)
    expect(rows.find((r: any) => r.date.toISOString().startsWith('2026-03-01')).crowd_index).toBe(0.9);
    expect(rows.find((r: any) => r.date.toISOString().startsWith('2026-03-17')).crowd_index).toBe(1.1);
    expect(rows.find((r: any) => r.date.toISOString().startsWith('2026-03-30')).crowd_index).toBe(1.3);
  });

  // Feature: crowd-calendar, Property 33: Seed normalization is bounded and centered
  it('Property 33: normalizeSeedLevel stays within [0.4, 3.0] and maps baseline to 1.0', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10 }),
        fc.double({ min: 1, max: 10, noNaN: true }),
        (level, baseline) => {
          const ratio = normalizeSeedLevel(level, baseline);
          expect(ratio).toBeGreaterThanOrEqual(0.4);
          expect(ratio).toBeLessThanOrEqual(3.0);
          expect(normalizeSeedLevel(baseline, baseline)).toBeCloseTo(1.0, 3);
        },
      ),
      { numRuns: 200 },
    );
  });

  it('IntelligenceRepo.upsertParkCrowdIndices binds UTC YYYY-MM-DD date keys and dedupes duplicates (R22.4)', async () => {
    const query = vi.fn().mockResolvedValue({ rows: [] });
    const repo = new IntelligenceRepo({ query } as any);
    await repo.upsertParkCrowdIndices([
      {
        park: 'Magic Kingdom',
        date: new Date('2024-02-20T00:00:00Z'),
        crowd_index: 1.2,
        daily_avg_wait: 0,
        sample_count: 0,
        source: 'seed',
      },
      {
        park: 'Magic Kingdom',
        date: new Date('2024-02-20T00:00:00Z'),
        crowd_index: 1.676,
        daily_avg_wait: 0,
        sample_count: 0,
        source: 'seed',
      },
    ]);

    expect(query).toHaveBeenCalledTimes(1);
    const params = query.mock.calls[0]![1];
    // Deduped to 1 row (last write wins), bound as '2024-02-20' string — never a raw Date object.
    expect(params[0]).toEqual(['Magic Kingdom']);
    expect(params[1]).toEqual(['2024-02-20']);
    expect(params[2]).toEqual([1.676]);
  });

  it('skips a missing seed directory without throwing', async () => {
    const mockRepo = { upsertParkCrowdIndices: vi.fn() } as unknown as IntelligenceRepo;
    const enoent = Object.assign(new Error('nope'), { code: 'ENOENT' });
    const mockFsLib = {
      readdir: vi.fn().mockRejectedValue(enoent),
      readFile: vi.fn(),
    };

    await expect(runSeedCrowdIndex({
      repo: mockRepo, dir: '/missing', fsLib: mockFsLib,
      log: vi.fn(), warn: vi.fn(), error: vi.fn(),
    })).resolves.toBeUndefined();
    expect(mockRepo.upsertParkCrowdIndices).not.toHaveBeenCalled();
  });
});
