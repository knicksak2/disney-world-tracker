/**
 * Shared constants for the Leaderboards feature
 * (`.kiro/specs/leaderboards`).
 */

import { PARKS } from '../enums.js';

export const FRIENDS_LEADERBOARD_METRICS = [
  'coverage',
  'pins',
  'visits',
  'food',
  'mickeys',
] as const;

export const LEADERBOARD_SCOPES = [
  'all',
  ...PARKS,
  'Resorts',
] as const;

export const COMMUNITY_LEADERBOARD_KINDS = [
  'experiences',
  'dishes',
] as const;

export const COMMUNITY_LEADERBOARD_DEFAULT_LIMIT = 25;
export const COMMUNITY_LEADERBOARD_MAX_LIMIT = 50;
export const COMMUNITY_LEADERBOARD_MIN_RATINGS = 3;
export const COMMUNITY_DISH_MIN_RATERS = 3;
