import * as path from 'path';
import type { IntelligenceRepo, ParkCrowdIndexRow } from '../services/intelligence/IntelligenceRepo.js';
import { DISPLAY_LEVEL_SLOPE } from '../services/intelligence/waitMath.js';

/** Minimum parsed seed days required before centering a park on its empirical mean (R22.4). */
export const SEED_BASELINE_MIN_DAYS = 30;

/**
 * Maps a WDW Passport 1-10 level onto the continuous ratio scale (1.0 = typical),
 * centered on the park's own baseline level so depressed parks (e.g. MK/HS) do
 * not pull far-future forecasts down. Clamped to [0.4, 3.0].
 */
export function normalizeSeedLevel(level: number, parkBaselineLevel: number): number {
  const ratio = 1.0 + (level - parkBaselineLevel) / DISPLAY_LEVEL_SLOPE;
  return Math.max(0.4, Math.min(3.0, Math.round(ratio * 1000) / 1000));
}

export interface SeedCrowdIndexDeps {
  repo: IntelligenceRepo;
  dir: string;
  fsLib: {
    readdir: (path: string) => Promise<string[]>;
    readFile: (path: string, encoding: 'utf8') => Promise<string>;
  };
  log?: (...args: any[]) => void;
  warn?: (...args: any[]) => void;
  error?: (...args: any[]) => void;
}

const MONTH_MAP: Record<string, string> = {
  january: '01',
  february: '02',
  march: '03',
  april: '04',
  may: '05',
  june: '06',
  july: '07',
  august: '08',
  september: '09',
  october: '10',
  november: '11',
  december: '12',
};

const PARK_MAP: Record<string, string> = {
  'Magic Kingdom': 'Magic Kingdom',
  'Epcot': 'EPCOT',
  'Hollywood Studios': 'Hollywood Studios',
  'Animal Kingdom': 'Animal Kingdom',
};

export async function runSeedCrowdIndex(deps: SeedCrowdIndexDeps): Promise<void> {
  const log = deps.log || console.log;
  const warn = deps.warn || console.warn;
  void warn; // Silence unused warning if no warn logs are generated
  const error = deps.error || console.error;

  log(`Starting seedCrowdIndex from directory: ${deps.dir}`);

  let files: string[] = [];
  try {
    files = await deps.fsLib.readdir(deps.dir);
  } catch (err: any) {
    if (err.code === 'ENOENT') {
      log(`[INFO] Seed directory does not exist: ${deps.dir}. Skipping crowd index seed.`);
      return;
    }
    throw err;
  }

  const htmlFiles = files.filter(f => f.endsWith('.html'));
  log(`Found ${htmlFiles.length} HTML files.`);

  interface ParsedEntry {
    file: string;
    park: string;
    dateStr: string;
    level: number;
  }

  // Pass 1: parse all files (preserving per-file isolation) so per-park
  // baselines reflect the full loaded dataset before normalization (R22.4).
  const parsedByFile = new Map<string, ParsedEntry[]>();
  const levelsByPark = new Map<string, number[]>();

  for (const file of htmlFiles) {
    try {
      log(`Parsing file: ${file}`);
      const content = await deps.fsLib.readFile(path.join(deps.dir, file), 'utf8');

      // 1. Split into day blocks: <a href=".../past-crowds/{month}-{year}/{day}" ... > ... </a>
      const dayBlockRegex = /<a[^>]*href="[^"]*\/past-crowds\/(january|february|march|april|may|june|july|august|september|october|november|december)-(\d{4})\/(\d{1,2})"[^>]*>([\s\S]*?)<\/a>/gi;

      let dayMatch;
      const fileEntries: ParsedEntry[] = [];

      while ((dayMatch = dayBlockRegex.exec(content)) !== null) {
        const monthStr = dayMatch[1]!.toLowerCase();
        const yearStr = dayMatch[2]!;
        const dayStr = dayMatch[3]!;
        const innerHtml = dayMatch[4]!;

        const monthNum = MONTH_MAP[monthStr]!;
        const paddedDay = dayStr.padStart(2, '0');
        const dateStr = `${yearStr}-${monthNum}-${paddedDay}`;

        // 2. Parse parks within the day block.
        // The <h4> carries classes in the real markup (e.g. <h4 class="flex-1 text-right leading-tight">),
        // so allow attributes on the tag. The bubble must immediately follow its park <h4>, which
        // naturally excludes the day's overall crowd bubble (that one has no preceding <h4>).
        const parkRegex = /<h4[^>]*>\s*([^<]+?)\s*<\/h4>\s*<div[^>]*class="[^"]*crowd-bubble-level-(\d+)[^"]*"[^>]*>\s*\2\s*<\/div>/gi;

        let parkMatch;
        while ((parkMatch = parkRegex.exec(innerHtml)) !== null) {
          const rawPark = parkMatch[1]!;
          const level = parseInt(parkMatch[2]!, 10);

          const mappedPark = PARK_MAP[rawPark];
          if (!mappedPark) {
            continue; // Ignore unmapped names
          }

          fileEntries.push({ file, park: mappedPark, dateStr, level });
          const parkLevels = levelsByPark.get(mappedPark) ?? [];
          parkLevels.push(level);
          levelsByPark.set(mappedPark, parkLevels);
        }
      }

      parsedByFile.set(file, fileEntries);
    } catch (err) {
      error(`[ERROR] Failed processing file ${file}:`, err);
    }
  }

  // Compute per-park baseline: empirical mean when >= SEED_BASELINE_MIN_DAYS, else 5.0.
  const baselineByPark = new Map<string, number>();
  for (const [park, levels] of levelsByPark.entries()) {
    if (levels.length >= SEED_BASELINE_MIN_DAYS) {
      const mean = levels.reduce((sum, l) => sum + l, 0) / levels.length;
      baselineByPark.set(park, mean);
      log(`[INFO] Park baseline for ${park}: ${mean.toFixed(3)} (${levels.length} days)`);
    } else {
      baselineByPark.set(park, 5.0);
      log(`[INFO] Park baseline for ${park}: 5.000 fallback (${levels.length} days < ${SEED_BASELINE_MIN_DAYS})`);
    }
  }

  // Pass 2: normalize and upsert per file.
  let totalUpserted = 0;
  for (const [file, entries] of parsedByFile.entries()) {
    try {
      if (entries.length === 0) {
        log(`[INFO] No valid data found in ${file}`);
        continue;
      }

      const rowsToUpsert: ParkCrowdIndexRow[] = entries.map((e) => {
        const baseline = baselineByPark.get(e.park) ?? 5.0;
        return {
          park: e.park,
          date: new Date(`${e.dateStr}T00:00:00Z`),
          crowd_index: normalizeSeedLevel(e.level, baseline),
          daily_avg_wait: 0,
          sample_count: 0,
          source: 'seed',
        };
      });

      await deps.repo.upsertParkCrowdIndices(rowsToUpsert);
      totalUpserted += rowsToUpsert.length;
      log(`[OK] Inserted ${rowsToUpsert.length} seed rows from ${file}`);
    } catch (err) {
      error(`[ERROR] Failed upserting file ${file}:`, err);
    }
  }

  log(`Seed pass complete. Upserted ${totalUpserted} rows total.`);
}
