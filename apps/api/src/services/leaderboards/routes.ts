/**
 * Fastify routes for the Leaderboards Hub:
 *   - GET /leaderboards/friends
 *   - GET /leaderboards/community/experiences
 *   - GET /leaderboards/community/dishes
 */

import {
  communityDishesQuerySchema,
  communityExperiencesQuerySchema,
  friendsLeaderboardQuerySchema,
  type CommunityDishesResponseDTO,
  type CommunityExperiencesResponseDTO,
  type FriendsLeaderboardResponseDTO,
} from '@dwt/shared';
import type {
  FastifyInstance,
  FastifyPluginAsync,
  FastifyRequest,
  preHandlerHookHandler,
} from 'fastify';
import { ZodError, type z } from 'zod';

import { AppError } from '../../errors/AppError.js';
import type { LeaderboardsService } from './service.js';

export interface LeaderboardsRoutesOptions {
  readonly service: LeaderboardsService;
  readonly requireSession: preHandlerHookHandler;
}

function requireUserId(request: FastifyRequest): string {
  const userId = (request as { userId?: string }).userId;
  if (typeof userId !== 'string' || userId.length === 0) {
    throw new AppError('unauthorized', 'Authentication is required.');
  }
  return userId;
}

function parseQuery<S extends z.ZodTypeAny>(schema: S, query: unknown): z.infer<S> {
  try {
    return schema.parse(query) as z.infer<S>;
  } catch (err) {
    if (err instanceof ZodError) {
      const issue = err.issues[0];
      const field =
        issue && issue.path.length > 0 ? issue.path.map(String).join('.') : undefined;
      const message = `Invalid query parameter${field ? ` for "${field}"` : ''}.`;
      throw field !== undefined
        ? new AppError('validation_failed', message, { field })
        : new AppError('validation_failed', message);
    }
    throw err;
  }
}

export function leaderboardsRoutes(
  options: LeaderboardsRoutesOptions,
): FastifyPluginAsync {
  const { service, requireSession } = options;

  return async function leaderboardsRoutesPlugin(
    app: FastifyInstance,
  ): Promise<void> {
    app.get(
      '/leaderboards/friends',
      { preHandler: requireSession },
      async (request): Promise<FriendsLeaderboardResponseDTO> => {
        const userId = requireUserId(request);
        const query = parseQuery(friendsLeaderboardQuerySchema, request.query);
        return service.getFriendsLeaderboard(userId, query);
      },
    );

    app.get(
      '/leaderboards/community/experiences',
      async (request): Promise<CommunityExperiencesResponseDTO> => {
        const query = parseQuery(communityExperiencesQuerySchema, request.query);
        return service.getCommunityExperiences(query);
      },
    );

    app.get(
      '/leaderboards/community/dishes',
      async (request): Promise<CommunityDishesResponseDTO> => {
        const query = parseQuery(communityDishesQuerySchema, request.query);
        return service.getCommunityDishes(query);
      },
    );
  };
}
