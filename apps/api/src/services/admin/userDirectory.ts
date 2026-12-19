/**
 * Pure query, onboarding classification, and pagination helpers for the Admin Panel
 * User Directory (`GET /admin/users`) and User Detail (`GET /admin/users/:userId`).
 *
 * Validates: Requirements 22.1, 22.2, 22.3, 22.4
 */

export const USER_DIRECTORY_PAGE_SIZE = 50;
export const USER_DIRECTORY_MAX_PAGE_SIZE = 200;
export const USER_DIRECTORY_MAX_SEARCH_LENGTH = 200;
export const USER_DIRECTORY_MAX_PAGE = 100_000;

export const USER_DIRECTORY_FILTERS = [
  'all',
  'active',
  'deleting',
  'flagged',
  'dormant',
] as const;

export type AdminUserDirectoryFilter = (typeof USER_DIRECTORY_FILTERS)[number];

export const USER_DIRECTORY_SORTS = [
  'newest',
  'last_active',
  'completions',
] as const;

export type AdminUserDirectorySort = (typeof USER_DIRECTORY_SORTS)[number];

export type AdminOnboardingStatus =
  | 'completed'
  | 'skipped'
  | 'grandfathered'
  | 'incomplete';

export interface ParsedUserDirectoryQuery {
  readonly search: string;
  readonly filter: AdminUserDirectoryFilter;
  readonly sort: AdminUserDirectorySort;
  readonly page: number;
  readonly pageSize: number;
}

export interface PaginationState {
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
  readonly totalPages: number;
  readonly offset: number;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
}

function isDirectoryFilter(value: unknown): value is AdminUserDirectoryFilter {
  return (
    typeof value === 'string' &&
    (USER_DIRECTORY_FILTERS as readonly string[]).includes(value)
  );
}

function isDirectorySort(value: unknown): value is AdminUserDirectorySort {
  return (
    typeof value === 'string' &&
    (USER_DIRECTORY_SORTS as readonly string[]).includes(value)
  );
}

function parseBoundedInt(
  value: unknown,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) return fallback;
    return Math.min(max, Math.max(min, value));
  }
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(parsed)) return fallback;
  return Math.min(max, Math.max(min, parsed));
}

/**
 * Normalizes raw query string or API filter inputs into a safe, bounded directory query.
 */
export function parseUserDirectoryQuery(
  raw: Record<string, unknown>,
  defaultPageSize = USER_DIRECTORY_PAGE_SIZE,
): ParsedUserDirectoryQuery {
  const rawSearch = typeof raw.q === 'string' ? raw.q.trim() : '';
  const search = rawSearch.slice(0, USER_DIRECTORY_MAX_SEARCH_LENGTH);
  const filter = isDirectoryFilter(raw.status) ? raw.status : 'all';
  const sort = isDirectorySort(raw.sort) ? raw.sort : 'newest';
  const boundedDefaultSize = parseBoundedInt(
    defaultPageSize,
    USER_DIRECTORY_PAGE_SIZE,
    1,
    USER_DIRECTORY_MAX_PAGE_SIZE,
  );
  const page = parseBoundedInt(raw.page, 1, 1, USER_DIRECTORY_MAX_PAGE);
  const pageSize = parseBoundedInt(
    raw.pageSize,
    boundedDefaultSize,
    1,
    USER_DIRECTORY_MAX_PAGE_SIZE,
  );

  return { search, filter, sort, page, pageSize };
}

/**
 * Classifies a `user_onboarding` row into a single human-readable status with
 * deterministic precedence (`completed > skipped > grandfathered > incomplete`).
 */
export function deriveOnboardingStatus(row: {
  readonly completedAt: string | null;
  readonly skippedAt: string | null;
  readonly grandfatheredAt: string | null;
}): AdminOnboardingStatus {
  if (row.completedAt !== null) return 'completed';
  if (row.skippedAt !== null) return 'skipped';
  if (row.grandfatheredAt !== null) return 'grandfathered';
  return 'incomplete';
}

/**
 * Computes consistent pagination bounds and SQL offset for directory rendering.
 */
export function computePagination(
  total: number,
  page: number,
  pageSize: number,
): PaginationState {
  const safeSize =
    Number.isFinite(pageSize) && pageSize >= 1
      ? Math.min(USER_DIRECTORY_MAX_PAGE_SIZE, Math.floor(pageSize))
      : USER_DIRECTORY_PAGE_SIZE;
  const safeTotal =
    Number.isFinite(total) && total >= 0 ? Math.floor(total) : 0;
  const safePage =
    Number.isFinite(page) && page >= 1
      ? Math.min(USER_DIRECTORY_MAX_PAGE, Math.floor(page))
      : 1;
  const totalPages = Math.max(1, Math.ceil(safeTotal / safeSize));
  const offset = (safePage - 1) * safeSize;

  return {
    page: safePage,
    pageSize: safeSize,
    total: safeTotal,
    totalPages,
    offset,
    hasPrev: safePage > 1,
    hasNext: safePage < totalPages,
  };
}

/**
 * Builds a clean `/admin/users` link preserving non-default search/filter/sort/page params.
 */
export function buildDirectoryHref(
  q: Pick<ParsedUserDirectoryQuery, 'search' | 'filter' | 'sort'>,
  page: number,
): string {
  const params = new URLSearchParams();
  if (q.search !== '') params.set('q', q.search);
  if (q.filter !== 'all') params.set('status', q.filter);
  if (q.sort !== 'newest') params.set('sort', q.sort);
  if (page > 1) params.set('page', String(Math.floor(page)));
  const qs = params.toString();
  return qs === '' ? '/admin/users' : `/admin/users?${qs}`;
}

/**
 * Escapes SQL LIKE wildcards (`\`, `%`, `_`) so user search text matches literally.
 */
export function escapeLikePattern(input: string): string {
  return input.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
