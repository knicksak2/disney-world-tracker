/**
 * Composition root for the Disney World Tracker API.
 *
 * `buildApp(config)` is the production analogue of the smoke-test harness
 * (`test/smoke/harness.ts`): it constructs the real backend clients
 * (Postgres pool, Redis) from `loadConfig()` output, builds every
 * service repo against them, assembles the `BuildServerServices` object,
 * calls `buildServer(config, services)`, and then registers the auth and
 * profile route plugins that live OUTSIDE `buildServer`. The returned
 * handle also exposes a `dispose()` that the entrypoint calls on
 * SIGINT/SIGTERM to release the Redis socket (the shared pool is closed
 * via `closePool()`).
 *
 * Why this module exists
 * ----------------------
 *
 * `buildServer` only wires the routes whose option blocks it is handed; it
 * does NOT build any repo, and the auth/profile plugins are not part of its
 * `BuildServerServices` surface at all. Without a composition root the
 * running server only exposes `/health` and 404s every real route. This
 * module is that composition root, kept separate from `index.ts` so the
 * entrypoint stays a thin "load config → build → listen → drain" shell.
 *
 * Design choices that differ from a naive port of the harness
 * -----------------------------------------------------------
 *
 *   - **Rating-changed emitter — direct synchronous aggregate update.**
 *     The harness wires `emitRatingChanged` straight to
 *     `aggregateRepo.updateAggregate(...)` rather than enqueuing a BullMQ
 *     job, because that keeps the aggregate consistent in-process without
 *     standing up a `Worker`. We make the same choice here. The BullMQ
 *     emitter (`createRatingChangedEmitter`) plus an in-process
 *     `startAggregateWorker` would also work, but it turns the API process
 *     into a queue consumer, needs a dedicated `maxRetriesPerRequest: null`
 *     Redis connection, and adds another lifecycle to drain on shutdown —
 *     more moving parts than a first booting server needs. The rating repo
 *     only depends on the structural `(evt) => Promise<void>` port, so this
 *     can be swapped for the BullMQ path later without touching the repo or
 *     `buildServer`. See the `emitRatingChanged` definition below.
 *     TODO(ops): when a dedicated aggregate-worker deployment exists, swap
 *     this for `createRatingChangedEmitter({ connection }).emit` and run
 *     `startAggregateWorker`/`startAggregateReconcileScheduler` in that
 *     worker process.
 *
 *   - **Catalog `decideRead` — real read-decision + opportunistic sync.**
 *     Rather than the harness's `async () => ({ staleCache: false })` stub,
 *     production wires the real `decideCatalogRead` flow (R1.11-R1.13,
 *     R1.24) against the catalog repo's `getCacheAge()` and a
 *     `runOrJoinSync` backed by `runSync(...)` (the orchestrator owns the
 *     Redis NX lock that prevents duplicate concurrent syncs).
 */

import type { FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';

import type { AppConfig } from './config.js';
import { closePool, getPool, type DbPool } from './db/pool.js';
import { buildServer } from './server.js';

import { authRoutes } from './services/auth/routes.js';
import { profileRoutes } from './services/auth/profileRoutes.js';
import { createLockoutService } from './services/auth/lockout.js';
import { hashToken as hashSessionToken } from './services/auth/sessionToken.js';
import {
  createSessionMiddleware,
  type SessionDbAdapter,
  type SessionRow,
} from './services/auth/sessionMiddleware.js';

import { createCatalogRepo } from './services/catalog/repo.js';
import { decideCatalogRead } from './services/catalog/readDecision.js';
import { runSync } from './services/catalog/sync.js';

import { createCompletionRepo } from './services/tracking/completion/repo.js';
import { createFavoriteRepo } from './services/tracking/favorite/repo.js';
import { createFriendCompletionsRepo } from './services/tracking/friendCompletions/repo.js';
import { createExperienceLogRepo } from './services/tracking/logs/repo.js';
import { createNoteRepo } from './services/tracking/note/repo.js';
import {
  createRatingRepo,
  type RatingChangedEvent,
} from './services/tracking/rating/repo.js';

import { createAggregateRepo } from './services/aggregate/repo.js';
import { createLeaderboard } from './services/aggregate/leaderboard.js';
import { createLeaderboardsRepo } from './services/leaderboards/repo.js';
import { createLeaderboardsService } from './services/leaderboards/service.js';
import { createFriendFoodRatingsRepo } from './services/friendFoodRatings/repo.js';

import { createLiveCache } from './services/live/cache.js';
import { createLiveRepo } from './services/live/repo.js';
import { createThemeParksLiveClient } from './services/live/themeParksLiveClient.js';
import { createThemeParksLiveService } from './services/live/themeParksLiveService.js';
import { createThemeParksDirectory } from './services/live/themeParksDirectory.js';
import { createParkGuidResolver } from './services/live/parkResolve.js';
import { createParkLiveCache } from './services/live/parkLiveCache.js';
import { createParkLiveService } from './services/live/parkLive.js';
import { createThemeParksClient } from './services/catalog/themeparks.js';
import { createFacilitiesClient } from './services/catalog/disney/facilitiesClient.js';
import { createDisneyTransport } from './services/catalog/disney/transport.js';
import {
  createRedisRateLimiter,
  getRateLimiterSnapshot,
} from './services/catalog/disney/rateLimiter.js';
import { createDiningMenuClient } from './services/catalog/disney/diningMenuClient.js';
import { createMenuRetrieval } from './services/catalog/menuRetrieval.js';

import { createFriendsRepo } from './services/friends/repo.js';
import type { FriendRequestReceivedNotice } from './services/friends/routes.js';
import { createSharingRepo } from './services/sharing/repo.js';
import type { ShareDeliveredNotice } from './services/sharing/routes.js';
import { createStatsRepo } from './services/stats/repo.js';
import { buildCuratedProgressStats } from './services/stats/curatedShare.js';

import { createTripRepo } from './services/trips/repo.js';
import { assertTripMember } from './services/trips/authz.js';
import type { TripLogPort } from './services/tracking/logs/tripLogPort.js';
import { resolveExperienceListForTrip, resolveFoodListForTrip } from './services/trips/listResolvers.js';
import type {
  RodeWithTagCreatedNotice,
  TripInviteCreatedNotice,
} from './services/trips/events.js';
import { createTripExpenseRepo } from './services/tripExpenses/repo.js';
import type { ExpenseAffectedNotice } from './services/tripExpenses/events.js';
import { createTripBookingRepo } from './services/tripBooking/repo.js';
import { createReminderRunner } from './services/tripBooking/runner.js';
import type { TripBookingReminderNotice } from './services/tripBooking/events.js';

import { createPushRepo } from './services/push/repo.js';
import { createNotificationPreferenceRepo } from './services/push/preferenceRepo.js';
import { createReactionsRepo } from './services/reactions/repo.js';
import {
  createNotificationService,
  createExpoPushClient,
  createSenderDisplayNameResolver,
  createExperienceNameResolver,
} from './services/notifications/index.js';

import { createPinRepo } from './services/pins/repo.js';
import { createPinShowcaseRepo } from './services/pins/showcaseRepo.js';
import { createOnboardingRepo } from './services/onboarding/repo.js';
import { createOnboardingService } from './services/onboarding/service.js';

import { createFoodItemRepo, createFoodItemLogRepo } from './services/foodLog/repo.js';
import { createUserSubmittedLocationRepo } from './services/foodLog/locations.js';
import { createRestaurantVisitPort } from './services/foodLog/restaurantVisitPort.js';
import {
  createFoodListRepo,
  createFoodListItemRepo,
  createFoodListShareRepo,
  createFoodListAffinityRepo,
} from './services/foodLists/repo.js';
// Feature: experience-lists (task 3.2) — cross-spec import into a file the
// already-shipped food-lists spec created, to compose unfriend revocation
// across both list kinds. Only the share repo was needed there; task 6.3
// wires the remaining Experience_List repos below.
import {
  createExperienceListRepo,
  createExperienceListItemRepo,
  createExperienceListShareRepo,
  createExperienceListAffinityRepo,
} from './services/experienceLists/repo.js';
import type {
  FoodListRoleChangedEvent,
  FoodListSharedEvent,
  ExperienceListRoleChangedEvent,
  ExperienceListSharedEvent,
} from './services/notifications/service.js';

import { IntelligenceRepo } from './services/intelligence/IntelligenceRepo.js';
import { createWeatherClient } from './services/intelligence/weatherClient.js';
import { createPredictionService } from './services/intelligence/predictionService.js';
import { createDerivedStatsService } from './services/intelligence/derivedStatsService.js';
import { createSamplingService } from './services/intelligence/samplingService.js';
import { createAdminRepo } from './services/admin/repo.js';
import { createBasicAuthHook } from './services/admin/basicAuth.js';
import type { AdminPhotoPort } from './services/admin/routes.js';
import { CATALOG_SYNC_LOCK_KEY } from './services/catalog/sync.js';

import { createLogger } from './logger.js';
import { verify as verifyPassword } from './services/auth/password.js';
import { createMailService } from './services/auth/mailService.js';
import { resolveEffectiveRole } from './services/trips/effectiveRole.js';
import { createAccountDeletionRepo } from './services/accountDeletion/repo.js';
import { createAccountDeletionService } from './services/accountDeletion/service.js';
import { createPurgeRunner } from './services/accountDeletion/purgeRunner.js';
import type { PhotoTargetKind, TripSummaryDTO } from '@dwt/shared';
import type { TargetAdapter } from './services/photos/ports.js';
import { createPhotosRepo } from './services/photos/repo.js';
import { createReportsRepo } from './services/photos/reportsRepo.js';
import { FoodLogTarget } from './services/photos/targets/foodLogTarget.js';
import { TripTarget } from './services/photos/targets/tripTarget.js';
import { R2ObjectStore } from './services/photos/adapters/r2ObjectStore.js';
import { OpenAIHarmModerator } from './services/photos/adapters/openaiHarmModerator.js';
import { GeminiVisionChecker } from './services/photos/adapters/geminiVisionChecker.js';
import { ModerationRunner } from './services/photos/moderationRunner.js';
import { PhotoService } from './services/photos/service.js';
import { createSweepRunner, type SweepRunner } from './services/photos/sweep.js';
import type { TripRole } from './services/trips/permissions.js';
import type { TripShareFacts, RecapPhotoPort } from './services/sharing/ports.js';
import type { FeedPhotoPort } from './services/photos/ports.js';
import { DefaultRecapShareGate } from './services/sharing/tripRecapGate.js';
import { DefaultRecapPhotoPort } from './services/photos/recapPhotoPort.js';
import { DefaultFeedPhotoPort } from './services/photos/feedPhotoPort.js';
import { createLightningLaneReadRepo } from './services/lightningLane/repo.js';
import { createTicketPricesRepo } from './services/ticketPrices/repo.js';
import { createTicketPriceClient } from './services/ticketPrices/ticketPriceClient.js';
import { createTicketPricesService } from './services/ticketPrices/refreshService.js';
import { createTripBudgetRepo } from './services/tripBudget/repo.js';
import { createDiningPlanServiceFromRepos } from './services/diningPlan/wiring.js';
import { createDiningPlanAdminRepo } from './services/diningPlan/adminRepo.js';
import { DEFAULT_FEEDBACK_CONFIG, DEFAULT_MICKEYS_CONFIG } from './config.js';
import { createFeedbackRepo } from './services/feedback/repo.js';
import { DefaultMickeyRepo } from './services/mickeys/repo.js';
import { HuntService } from './services/mickeys/service.js';
import { SubmissionService } from './services/mickeys/submissionService.js';
import { ReportService } from './services/mickeys/reportService.js';
import { AdminMickeyService } from './services/mickeys/adminService.js';
import { OpenAITextScreen } from './services/mickeys/adapters/openaiTextScreen.js';

/**
 * Handle returned by {@link buildApp}. The `app` is a configured-but-unbound
 * Fastify instance (the caller invokes `listen()`), and `dispose()` releases
 * the composition root's own resources (the Redis client). The shared
 * Postgres pool is owned by `db/pool.ts` and closed via `closePool()` in the
 * entrypoint's shutdown path.
 */
export interface BuiltApp {
  readonly app: FastifyInstance;
  /** Release composition-owned resources (Redis). Safe to call once. */
  dispose(): Promise<void>;
}

/**
 * Build the fully-wired production Fastify instance from the resolved
 * config. Mirrors the harness's service wiring against real backends.
 *
 * The returned `app` has been `register`-ed with every route plugin but is
 * NOT yet `ready()`/`listen()`-ing — Fastify resolves the plugin chain
 * lazily during `ready()`, which `listen()` triggers. The caller (the
 * entrypoint) owns the `listen()` call.
 */
export async function buildApp(
  config: AppConfig,
  options?: { pool?: DbPool; redis?: Redis },
): Promise<BuiltApp> {
  // --- Backends -------------------------------------------------------
  // Shared Postgres pool (reads config.database.url internally).
  const pool: DbPool = options?.pool ?? getPool();
  // Real Redis client. `new Redis(url)` matches what the lockout service
  // and the leaderboard cache expect (both accept the structural ioredis
  // surface), and what `runSync` needs for its NX coordination lock.
  const redis = options?.redis ?? new Redis(config.redis.url);

  // --- Repos ----------------------------------------------------------
  const aggregateRepo = createAggregateRepo(pool);

  /**
   * In-process rating-changed handler. See the module docstring for why
   * this is the synchronous direct-update path rather than the BullMQ
   * emitter. The rating repo awaits this after each successful UPSERT or
   * DELETE, so a recompute failure surfaces to the client as a 5xx and the
   * mutation can be retried (the aggregate update is idempotent on
   * `(experienceId, oldValue, newValue)`).
   */
  const emitRatingChanged = async (
    event: RatingChangedEvent,
  ): Promise<void> => {
    await aggregateRepo.updateAggregate(
      event.experienceId,
      event.oldValue,
      event.newValue,
    );
  };

  const catalogRepo = createCatalogRepo(pool);
  const completionRepo = createCompletionRepo(pool);
  const favoriteRepo = createFavoriteRepo(pool);
  const friendCompletionsRepo = createFriendCompletionsRepo(pool);
  const noteRepo = createNoteRepo(pool);
  const ratingRepo = createRatingRepo({ pool, emitRatingChanged });
  // The Experience_Log repo shares the same `emitRatingChanged` emitter so a
  // rated visit log updates the community aggregate exactly as a direct rating
  // write does (experience-activity-logging R2.2).
  const experienceLogRepo = createExperienceLogRepo({ pool, emitRatingChanged });
  const friendsRepo = createFriendsRepo(pool);
  const sharingRepo = createSharingRepo(pool);
  const statsRepo = createStatsRepo(pool);
  const pinRepo = createPinRepo(pool);
  const pinShowcaseRepo = createPinShowcaseRepo(pool);
  const foodListRepo = createFoodListRepo(pool);
  const foodListItemRepo = createFoodListItemRepo(pool);
  const foodListShareRepo = createFoodListShareRepo(pool);
  const foodListAffinityRepo = createFoodListAffinityRepo(pool, foodListRepo);
  // Feature: experience-lists (task 6.3) — the full Experience_List repo set,
  // mirroring the food-lists repo instantiation above. `experienceListShareRepo`
  // was already needed by `onFriendshipRemoved` (task 3.2); the rest are new
  // here now that the routes are wired.
  const experienceListRepo = createExperienceListRepo(pool);
  const experienceListItemRepo = createExperienceListItemRepo(pool);
  const experienceListShareRepo = createExperienceListShareRepo(pool);
  const experienceListAffinityRepo = createExperienceListAffinityRepo(
    pool,
    experienceListRepo,
  );
  const tripExpenseRepo = createTripExpenseRepo(pool);
  const tripBookingRepo = createTripBookingRepo(pool);

  /**
   * Synchronous Pin award port (pin-collection R2.1-R2.3). Handed to every
   * mutating action that can unlock a Pin — logs, ratings, notes, and
   * rode-with confirms — so a newly-earned Pin is evaluated and returned in the
   * same response the client is already awaiting. The route helpers call this
   * best-effort (a Pin-evaluation failure never fails the committed mutation),
   * and awards are idempotent (`ON CONFLICT DO NOTHING`), so re-evaluating on a
   * later action can never double-award.
   */
  const awardPins = (userId: string): Promise<string[]> =>
    pinRepo.awardNewly(userId);

  const onboardingRepo = createOnboardingRepo(pool);
  const onboardingService = createOnboardingService({
    repo: onboardingRepo,
    awardPins,
  });

  // The Trip_Service never holds Trip-local copies of Completions or Ratings:
  // it delegates those canonical writes to the existing Tracking_Service repos
  // so the single-source-of-truth and the existing `RatingChanged` propagation
  // are reused unchanged (design decision 2; R12.1). Both repos are already
  // built above and shared with the Tracking route wiring.
  const tripRepo = createTripRepo(pool, {
    completions: completionRepo,
    ratings: ratingRepo,
    // Both list-owner ports live in `trips/listResolvers.ts` (read through `profile_identity`).
    resolveFoodList: resolveFoodListForTrip(pool),
    // Feature: experience-lists (task 18.7) — cross-spec port injected into
    // `trips`' attach/detach and Trip read projection (Requirement 14),
    // mirroring `resolveFoodList` immediately above exactly. This runs its
    // own standalone query (rather than delegating to `experienceListRepo`)
    // for the same reason `resolveFoodList` does: `TripRepoDeps.resolveExperienceList`
    // needs the full `{ id, ownerId, visibility, name, itemCount, ownerDisplayName }`
    // shape, which `experienceListRepo.resolveForAttachEligibility` does not
    // return (it only returns `{ ownerId, visibility }` for the eligibility
    // check, not the `name`/`itemCount`/`ownerDisplayName` the Trip read
    // projection (`selectTripExperienceListsByTrip`) needs to build a
    // `TripExperienceListDTO`).
    resolveExperienceList: resolveExperienceListForTrip(pool),
  });

  // --- Phase 2 sharing services (push / preferences / reactions / notify) ---
  // All four repos are pool-backed and constructor-injected like every other
  // service. The Push_Registration repo and the preference repo also back the
  // Notification_Service's delivery targeting and preference gate, so they are
  // built once and shared between the HTTP route wiring and the notification
  // dispatch below.
  const pushRepo = createPushRepo(pool);
  const notificationPreferenceRepo = createNotificationPreferenceRepo(pool);
  const reactionsRepo = createReactionsRepo(pool);

  // The Notification_Service runs on a background dispatch decoupled from the
  // request lifecycle, so it owns no Fastify request logger; give it an ad-hoc
  // pino logger (the same redacting options the server uses) so its best-effort
  // warnings/errors are still captured. It talks to the real Expo Push API and
  // resolves the sender display name / Experience name from Postgres.
  const notificationLogger = createLogger();
  const notificationService = createNotificationService({
    preferences: notificationPreferenceRepo,
    pushTokens: pushRepo,
    expoClient: createExpoPushClient(),
    resolveSenderDisplayName: createSenderDisplayNameResolver(pool),
    resolveExperienceName: createExperienceNameResolver(pool),
    logger: notificationLogger,
    onDelivery: async (userId, status, kind) => {
      try {
        await pool.query(
          `INSERT INTO push_delivery_log (user_id, status, notification_kind)
           VALUES ($1, $2, $3)`,
          [userId, status, kind],
        );
      } catch (err) {
        notificationLogger.warn(
          { err, userId, status, kind },
          'Failed to record push delivery log',
        );
      }
    },
  });

  /**
   * Background `ShareDelivered` dispatch (design decision 4, R7.7).
   *
   * Invoked by the Sharing_Service route AFTER `createShareAtomic` commits. The
   * port returns `void`, so the route handler cannot await it — the request
   * returns `201` immediately regardless of push outcome. `handleShareDelivered`
   * already swallows every internal failure (it never rejects), but the trailing
   * `.catch` is defensive so an unexpected rejection can never surface as an
   * unhandled promise rejection. `ShareDeliveredNotice` is structurally identical
   * to the service's `ShareDeliveredEvent`, so it is handed across directly.
   */
  const emitShareDelivered = (event: ShareDeliveredNotice): void => {
    void notificationService.handleShareDelivered(event).catch((err: unknown) => {
      notificationLogger.error(
        { err, shareId: event.shareId },
        'ShareDelivered dispatch failed',
      );
    });
  };

  /**
   * Background `FriendRequestReceived` dispatch, mirroring `emitShareDelivered`.
   *
   * Invoked by the Friends_Service route AFTER `sendRequest` commits so the
   * recipient gets a push notification. The port returns `void`, so the route
   * handler cannot await it — `POST /me/friend-requests` returns `201`
   * immediately regardless of push outcome. `handleFriendRequestReceived`
   * already swallows every internal failure (it never rejects); the trailing
   * `.catch` is defensive against an unexpected rejection surfacing as an
   * unhandled promise rejection. `FriendRequestReceivedNotice` is structurally
   * identical to the service's `FriendRequestReceivedEvent`, so it is handed
   * across directly.
   */
  const emitFriendRequestReceived = (
    event: FriendRequestReceivedNotice,
  ): void => {
    void notificationService
      .handleFriendRequestReceived(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, requestId: event.requestId },
          'FriendRequestReceived dispatch failed',
        );
      });
  };

  /**
   * Background `TripInviteCreated` dispatch, mirroring `emitFriendRequestReceived`.
   *
   * Invoked by the Trip_Service route AFTER a `pending` Trip_Invite commits so
   * the invited User gets an in-App + push notification whose deep-link target
   * opens the invite (R6.6, R6.7). The port returns `void`, so the route handler
   * cannot await it — `POST /trips/:id/invites` returns `201` immediately
   * regardless of push outcome. `handleTripInviteCreated` already swallows every
   * internal failure (it never rejects); the trailing `.catch` is defensive
   * against an unexpected rejection surfacing as an unhandled promise rejection.
   * `TripInviteCreatedNotice` is structurally identical to the service's
   * `TripInviteCreatedEvent`, so it is handed across directly.
   */
  const emitTripInviteCreated = (event: TripInviteCreatedNotice): void => {
    void notificationService
      .handleTripInviteCreated(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, inviteId: event.inviteId },
          'TripInviteCreated dispatch failed',
        );
      });
  };

  /**
   * Background `RodeWithTagCreated` dispatch, mirroring `emitTripInviteCreated`.
   *
   * Invoked by the Trip_Service route once per `pending` Rode_With_Tag created
   * by a logged Completion, so each Tagged_Member gets an in-App + push
   * notification whose deep-link target opens the tag's confirm/decline view
   * (R10.8). The port returns `void`, so the route handler cannot await it —
   * `POST /trips/:id/log-entries` returns `201` immediately regardless of push
   * outcome. `handleRodeWithTagCreated` already swallows every internal failure
   * (it never rejects); the trailing `.catch` is defensive against an unexpected
   * rejection surfacing as an unhandled promise rejection.
   * `RodeWithTagCreatedNotice` is structurally identical to the service's
   * `RodeWithTagCreatedEvent`, so it is handed across directly.
   */
  const emitRodeWithTagCreated = (event: RodeWithTagCreatedNotice): void => {
    void notificationService
      .handleRodeWithTagCreated(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, tagId: event.tagId },
          'RodeWithTagCreated dispatch failed',
        );
      });
  };

  /**
   * Background `FoodListShared` dispatch (Feature: food-lists R8.1).
   */
  const emitFoodListShared = (event: FoodListSharedEvent): void => {
    void notificationService
      .handleFoodListShared(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, foodListId: event.foodListId },
          'FoodListShared dispatch failed',
        );
      });
  };

  /**
   * Background `FoodListRoleChanged` dispatch (Feature: food-lists R8.3).
   */
  const emitFoodListRoleChanged = (event: FoodListRoleChangedEvent): void => {
    void notificationService
      .handleFoodListRoleChanged(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, foodListId: event.foodListId },
          'FoodListRoleChanged dispatch failed',
        );
      });
  };

  /**
   * Background `ExperienceListShared` dispatch (Feature: experience-lists R8.1).
   */
  const emitExperienceListShared = (event: ExperienceListSharedEvent): void => {
    void notificationService
      .handleExperienceListShared(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, experienceListId: event.experienceListId },
          'ExperienceListShared dispatch failed',
        );
      });
  };

  /**
   * Background `ExperienceListRoleChanged` dispatch (Feature: experience-lists R8.3).
   */
  const emitExperienceListRoleChanged = (
    event: ExperienceListRoleChangedEvent,
  ): void => {
    void notificationService
      .handleExperienceListRoleChanged(event)
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, experienceListId: event.experienceListId },
          'ExperienceListRoleChanged dispatch failed',
        );
      });
  };

  /**
   * Background `ExpenseAffected` dispatch (Req 1.9, 1.10).
   * Mirrors `emitTripInviteCreated` exactly (fire-and-forget, .catch logging).
   */
  const emitExpenseAffected = (event: ExpenseAffectedNotice): void => {
    void Promise.resolve()
      .then(() => {
        notificationLogger.info(
          {
            expenseId: event.expenseId,
            tripId: event.tripId,
            actorUserId: event.actorUserId,
            affectedMemberIds: event.affectedMemberIds,
          },
          'ExpenseAffected notice emitted',
        );
      })
      .catch((err: unknown) => {
        notificationLogger.error(
          { err, expenseId: event.expenseId },
          'ExpenseAffected dispatch failed',
        );
      });
  };

  /**
   * Background `TripBookingReminder` dispatch (Feature: trip-booking-timeline R9.5).
   */
  const emitTripBookingReminder = async (
    event: TripBookingReminderNotice,
  ): Promise<void> => {
    try {
      await notificationService.handleTripBookingReminder(event);
    } catch (err: unknown) {
      notificationLogger.error(
        { err, tripId: event.tripId, lead: event.lead },
        'TripBookingReminder dispatch failed',
      );
    }
  };

  const tripBookingReminderRunner = createReminderRunner({
    repo: tripBookingRepo,
    dispatch: emitTripBookingReminder,
    config: config.tripBooking.reminder,
    logger: notificationLogger,
  });
  // The leaderboard cache and the lockout service accept a narrow
  // structural Redis interface whose `set` is a single rest-arg overload;
  // ioredis's `Redis` exposes many `set` overloads that are not assignable
  // to that single signature. The smoke harness casts with `as never` for
  // exactly this reason — the runtime call shape (`set(key, val, 'EX', n)`)
  // is satisfied by the real client. We mirror the harness's cast here.
  const leaderboardService = createLeaderboard({
    pool,
    redis: redis as never,
  });
  const leaderboardsLogger = createLogger();
  const leaderboardsRepo = createLeaderboardsRepo(pool);
  const leaderboardsService = createLeaderboardsService({
    repo: leaderboardsRepo,
    redis: redis as never,
    logger: (event) => {
      if (event.kind === 'leaderboards_cache_write_failure') {
        leaderboardsLogger.warn(
          { err: event.error, key: event.key },
          'Leaderboards cache write failed',
        );
        return;
      }
      const logMethod =
        event.code === 'leaderboards_timeout' ? 'warn' : 'error';
      leaderboardsLogger[logMethod](
        {
          err: event.error,
          code: event.code,
          viewerId: event.viewerId,
          metric: event.metric,
          scope: event.scope,
        },
        'Friends leaderboard query failed',
      );
    },
    ...(config.leaderboards?.statementTimeoutMs !== undefined
      ? { statementTimeoutMs: config.leaderboards.statementTimeoutMs }
      : {}),
  });

  // --- Live_Service wiring (ThemeParks.wiki source) ------------------
  // The live read path shares exactly one piece of relational state with the
  // catalog path (`experiences.upstream_entity_id`, read-only via the live
  // repo — which holds the Experience's `Enterprise_Id`) and reuses the same
  // Redis instance as the leaderboard cache for its short-lived Live_Cache.
  // The ThemeParks.wiki live client talks ONLY to ThemeParks.wiki (never a
  // Disney source, R11.10/R12.3), built from `AppConfig.themeparks`. The
  // orchestrator owns the resolve → cache → fetch → stale-fallback decision and
  // projects via the ThemeParks.wiki live projection keyed by Enterprise_Id
  // (R11.1), which equals the ThemeParks.wiki `External_Id` (R11.2).
  const themeParksLiveClient = createThemeParksLiveClient({
    baseUrl: config.themeparks.baseUrl,
  });
  // Resolve an Experience's Enterprise_Id to the ThemeParks.wiki entity id
  // (a GUID) required by the live endpoint: the live feed is keyed by the
  // entity id, not by its `externalId`, so the join (externalId == Enterprise_Id,
  // R11.2) is performed by enumerating the WDW destination's entities. The
  // directory is cached (12h) so this costs one enumeration, not one per read.
  const themeParksDirectory = createThemeParksDirectory({
    client: createThemeParksClient({ baseUrl: config.themeparks.baseUrl }),
  });
  // The Live_Cache accepts the same narrow structural Redis interface as the
  // leaderboard cache; ioredis's many `set` overloads are not assignable to
  // its single rest-arg signature, so we mirror the harness/leaderboard
  // `as never` cast — the runtime call shape (`set(key, val, 'EX', n)`) is
  // satisfied by the real client.
  const liveCache = createLiveCache(redis as never);
  const liveRepo = createLiveRepo(pool);
  const liveService = createThemeParksLiveService({
    repo: liveRepo,
    cache: liveCache,
    client: themeParksLiveClient,
    resolveEntityId: (enterpriseId) =>
      themeParksDirectory.resolveEntityId(enterpriseId),
  });

  // --- ParkLiveService wiring (park-wide live waits) -----------------
  const parkGuidResolver = createParkGuidResolver({
    client: createThemeParksClient({ baseUrl: config.themeparks.baseUrl }),
  });
  const parkLiveCache = createParkLiveCache(redis as never);
  const parkLiveService = createParkLiveService({
    client: themeParksLiveClient,
    cache: parkLiveCache,
    parkResolver: parkGuidResolver,
    getExperiencesWithUpstreamIds: (park) =>
      liveRepo.getExperiencesWithUpstreamIds
        ? liveRepo.getExperiencesWithUpstreamIds(park)
        : Promise.resolve([]),
    getEntityIdMap: () => themeParksDirectory.getEntityIdMap(),
    resolveEntityId: (enterpriseId) =>
      themeParksDirectory.resolveEntityId(enterpriseId),
  });

  // --- Disney egress: shared Rate_Limiter + Transport + Facilities_Client ---
  // Every Disney HTTP call (the Catalog_Sync facilities channel + demand-driven
  // Menu_Service reads) must draw from ONE authoritative Request_Budget across
  // every process sharing the egress IP (R2.4). At the composition root we have
  // a real Redis client, so we wire the Redis-backed Rate_Limiter (rather than
  // the per-call in-process default `runSync`/`runOrJoinSync` would otherwise
  // build) so the budget is shared cluster-wide. The shared Disney_Transport
  // owns User-Agent injection, lease-before-dispatch pacing, and retry/backoff;
  // the Facilities_Client is built on top and injected into the on-read
  // `runSync` call below so the composed limiter/transport are used.
  const disneyRateLimiter = createRedisRateLimiter(config.disney.requestBudget, {
    redis,
  });
  const disneyTransport = createDisneyTransport({
    limiter: disneyRateLimiter,
    backoff: config.disney.backoff,
  });
  const facilitiesClient = createFacilitiesClient({
    transport: disneyTransport,
    baseUrl: config.disney.syncGateway.baseUrl,
    credentials: config.disney.credentials,
  });

  // Demand-driven menu source. The scoped explorer-service finder rejects the
  // app's anonymous token (403 "required scopes"), so menus are sourced from
  // Disney's PUBLIC website dining-menu API (`?searchTerm={Enterprise_Id}`),
  // which serves anonymous callers. It shares the SAME Disney_Transport, so
  // every request still draws from the single authoritative Redis-backed
  // Request_Budget (R2.1, R2.3) — no second transport or limiter is created.
  const diningMenuClient = createDiningMenuClient({
    transport: disneyTransport,
    baseUrl: config.disney.diningMenuBaseUrl,
  });

  const foodItemRepo = createFoodItemRepo(pool);
  const foodItemLogRepo = createFoodItemLogRepo({ pool });
  const userSubmittedLocationRepo = createUserSubmittedLocationRepo(pool);
  const friendFoodRatingsRepo = createFriendFoodRatingsRepo(pool);

  // Demand-driven Menu retrieval seam (R1.1-R1.3): fetch on cache miss/stale,
  // serve cache when fresh, degrade to cache on failure. The seam's
  // `logger`/`now` default to production implementations.
  const menuRetrieval = createMenuRetrieval({
    repo: {
      getMenuFetchState: (id) => catalogRepo.getMenuFetchState(id),
      upsertMenus: (id, menus, fetchedAt) =>
        catalogRepo.upsertMenus(id, menus, fetchedAt),
      upsertFoodItemsFromMenus: (id, menus, seenAt) =>
        foodItemRepo.upsertFoodItemsFromMenus(id, menus, seenAt),
    },
    client: diningMenuClient,
    freshnessMs: config.disney.menuFreshnessMs,
  });

  // --- Intelligence Services ------------------------------------------
  const intelligenceRepo = new IntelligenceRepo(pool);
  const weatherClient = createWeatherClient();
  const predictionService = createPredictionService({
    repo: intelligenceRepo,
    weatherClient,
    liveService,
    // crowd-calendar R20.3: parks served the Step 3A wait bias correction.
    waitBiasServedParks: config.intelligence.waitBiasServedParks ?? [],
  });
  const derivedStatsService = createDerivedStatsService({
    repo: intelligenceRepo,
    predictionService,
  });
  const samplingService = createSamplingService({
    repo: intelligenceRepo,
    liveClient: themeParksLiveClient,
    catalogClient: createThemeParksClient({ baseUrl: config.themeparks.baseUrl }),
    directory: themeParksDirectory,
    weatherClient,
    derivedStatsService,
    llConfig: {
      minRefreshHours: config.lightningLane?.minRefreshHours ?? 12,
      retentionDays: config.lightningLane?.retentionDays ?? 400,
    },
  });
  
  // --- Admin wiring ---------------------------------------------------
  const adminRepo = createAdminRepo(pool, redis as never);
  const adminBasicAuth = createBasicAuthHook({
    username: config.admin.username,
    password: config.admin.password,
  });

  // --- Auth wiring ----------------------------------------------------
  const lockout = createLockoutService(redis as never);
  const sessionMiddleware = createSessionMiddleware({
    db: makeSessionDbAdapter(pool),
    hashToken: hashSessionToken,
  });

  // --- Catalog read-decision (real opportunistic-sync path) -----------
  // The Disney Facilities_Client + sync orchestrator are wired so the catalog
  // read endpoints trigger a real opportunistic sync when the cache is
  // stale (R1.11), serve the prior cache with `staleCache: true` on
  // timeout/upstream error (R1.13), and 503 when no prior cache exists
  // and upstream is unreachable (R1.24). `runSync` owns the Redis NX lock
  // that prevents duplicate concurrent syncs (R1.10). The composed
  // Facilities_Client (shared Disney_Transport + Redis-backed Rate_Limiter) is
  // injected so the authoritative cluster-wide Request_Budget is used rather
  // than the per-call in-process default `runSync` would otherwise build.
  const decideRead = (): ReturnType<typeof decideCatalogRead> =>
    decideCatalogRead({
      repo: {
        async getCacheAgeHours() {
          const info = await catalogRepo.getCacheAge();
          return info.hours;
        },
      },
      sync: {
        async runOrJoinSync() {
          const result = await runSync({
            repo: catalogRepo,
            redis,
            client: facilitiesClient,
            // The opportunistic on-read refresh fires precisely because the
            // cache age already exceeded the freshness interval (R9.3); it must
            // bypass the scheduled-run freshness guard (R9.2).
            trigger: 'on_read',
          });
          // `decideCatalogRead` treats a rejected sync as the
          // timeout/error branch. A `skipped` (lock held) result means a
          // concurrent sync is already refreshing the cache; that is not a
          // failure, so we resolve normally and let the cache-age decision
          // serve the existing rows.
          if (result.status === 'failed') {
            throw result.error;
          }
        },
      },
    });

  // --- Photos wiring (photo-uploads) ----------------------------------
  let photoService: PhotoService | undefined;
  let sweepRunner: SweepRunner | undefined;
  let adminPhotos: AdminPhotoPort | undefined;
  let recapPhotoPort: RecapPhotoPort | undefined;
  let feedPhotoPort: FeedPhotoPort | undefined;

  if (config.photos.enabled) {
    const photosRepo = createPhotosRepo(pool);
    const reportsRepo = createReportsRepo(pool);
    const foodLogPhotoTarget = new FoodLogTarget({
      pool,
      photosRepo,
      maxPerFoodLog: config.photos.limits.maxPerFoodLog,
      foodEnabled: config.photos.foodEnabled,
    });
    const tripPhotoTarget = new TripTarget({
      pool,
      maxPerTrip: config.photos.limits.maxPerTrip,
      tripEnabled: config.photos.tripEnabled,
    });
    const targetAdapters = new Map<PhotoTargetKind, TargetAdapter>([
      ['food_log', foodLogPhotoTarget],
      ['trip', tripPhotoTarget],
    ]);
    const r2Store = new R2ObjectStore({
      endpoint: config.photos.store.endpoint,
      bucket: config.photos.store.bucket,
      accessKeyId: config.photos.store.accessKeyId,
      secretAccessKey: config.photos.store.secretAccessKey,
      region: config.photos.store.region,
    });
    recapPhotoPort = new DefaultRecapPhotoPort({
      pool,
      store: r2Store,
      recapHighlightMax: config.photos.recapHighlightMax,
      urlTtlSeconds: config.photos.urls.getTtlSeconds,
    });
    feedPhotoPort = new DefaultFeedPhotoPort({
      pool,
      store: r2Store,
      urlTtlSeconds: config.photos.urls.getTtlSeconds,
    });
    const harmModerator = new OpenAIHarmModerator({
      apiKey: config.photos.harm.apiKey,
      baseUrl: config.photos.harm.baseUrl,
      model: config.photos.harm.model,
      timeoutMs: config.photos.harm.timeoutMs,
      invalidImageCodes: config.photos.harm.invalidImageCodes,
      badRequestAlertCount: config.photos.harm.badRequestAlertCount,
    });
    const visionChecker = new GeminiVisionChecker({
      apiKey: config.photos.vision.apiKey,
      baseUrl: config.photos.vision.baseUrl,
      model: config.photos.vision.model,
      fallbackModel: config.photos.vision.fallbackModel,
      timeoutMs: config.photos.vision.timeoutMs,
    });
    const moderationRunner = new ModerationRunner({
      repo: photosRepo,
      objectStore: r2Store,
      harmModerator,
      visionChecker,
      targetAdapters,
      config: {
        concurrency: config.photos.moderation.concurrency,
        leaseSeconds: config.photos.moderation.leaseSeconds,
        maxAttempts: config.photos.moderation.maxAttempts,
        maxBytes: config.photos.limits.maxBytes,
        maxThumbBytes: config.photos.limits.maxThumbBytes,
        exifPolicy: config.photos.exif.policy,
        exifScanBytes: config.photos.exif.scanBytes,
        harmCheckThumb: config.photos.harm.checkThumb,
        harmThreshold: config.photos.harm.scoreThreshold,
        visionThresholds: {
          minFoodConfidence: config.photos.vision.minFoodConfidence,
          maxProminentFaces: config.photos.vision.maxProminentFaces,
          maxTextFraction: config.photos.vision.maxTextFraction,
        },
      },
    });
    photoService = new PhotoService({
      pool,
      repo: photosRepo,
      reportsRepo,
      objectStore: r2Store,
      targetAdapters,
      config: {
        enabled: config.photos.enabled,
        foodEnabled: config.photos.foodEnabled,
        tripEnabled: config.photos.tripEnabled,
        maxPerFoodLog: config.photos.limits.maxPerFoodLog,
        maxPerTrip: config.photos.limits.maxPerTrip,
        maxFeedPostPhotos: config.photos.limits.maxFeedPostPhotos,
        maxBatch: config.photos.limits.maxBatch,
        maxBytes: config.photos.limits.maxBytes,
        maxThumbBytes: config.photos.limits.maxThumbBytes,
        dailyUploadCap: config.photos.limits.dailyUploadCap,
        globalDailyCap: config.photos.limits.globalDailyCap,
        putUrlTtlSeconds: config.photos.urls.putTtlSeconds,
        getUrlTtlSeconds: config.photos.urls.getTtlSeconds,
        reportAutohideFood: config.photos.reports.autohideFood,
        reportAutohideTrip: config.photos.reports.autohideTrip,
        experienceStripMax: config.photos.experienceStripMax,
        recapHighlightMax: config.photos.recapHighlightMax,
      },
      moderationEnqueuer: moderationRunner,
    });
    sweepRunner = createSweepRunner({
      repo: photosRepo,
      objectStore: r2Store,
      runner: moderationRunner,
      targetAdapters,
      config: {
        batch: config.photos.sweep.batch,
        timeBudgetMs: config.photos.sweep.timeBudgetMs,
        uploadExpiryMinutes: config.photos.moderation.uploadExpiryMinutes,
        rejectedRetentionHours: config.photos.moderation.rejectedRetentionHours,
        needsReviewMaxAgeHours: config.photos.moderation.needsReviewMaxAgeHours,
        visionFieldsRetentionDays: config.photos.sweep.visionFieldsRetentionDays,
        concurrency: config.photos.moderation.concurrency,
      },
    });

    adminPhotos = {
      presignGet: (key: string, ttlSeconds: number) =>
        r2Store.presignGet({ key, expiresInSeconds: ttlSeconds }),
      operatorApprove: async (photoId: string) => {
        const ok = await moderationRunner.operatorApprove(photoId);
        return { success: ok };
      },
    };
  }

  // --- Account deletion wiring (account-deletion) ----------------------
  // One compose-time logger instance feeds the mail service, the service and the runner, so all three write
  // through one redacting logger. `authRoutes` builds its own mail service on `app.log`; this one is separate
  // but equivalent (provider selection lives in the factory).
  const accountDeletionLogger = createLogger();
  const accountDeletionMail = createMailService({ logger: accountDeletionLogger });
  const accountDeletionRepoInstance = createAccountDeletionRepo(pool, {
    chunkRows: config.accountDeletion.chunkRows,
  });
  const accountDeletionClock = { now: () => new Date() };
  const accountDeletionService = createAccountDeletionService({
    repo: accountDeletionRepoInstance,
    lockout,
    mail: accountDeletionMail,
    verify: verifyPassword,
    clock: accountDeletionClock,
    logger: accountDeletionLogger,
    config: {
      graceDays: config.accountDeletion.graceDays,
      reauthWindowSeconds: config.accountDeletion.reauthWindowSeconds,
    },
    logSecret: config.session.secret,
  });
  // With photos disabled there is no PhotoService; the purge still marks any existing rows `deleted` (the
  // objects wait for the sweep to be enabled).
  const accountDeletionPhotos = photoService
    ? photoService
    : {
        deleteAllForUser: (userId: string, o?: { limit?: number }) =>
          createPhotosRepo(pool).softDeleteByOwner(userId, new Date(), undefined, o?.limit),
      };
  const purgeRunner = createPurgeRunner({
    repo: accountDeletionRepoInstance,
    photos: accountDeletionPhotos,
    tripPhotos: {
      softDeleteTripPhotos: (tripId, at, client) =>
        createPhotosRepo(pool).softDeleteByTarget('trip', tripId, at, client),
    },
    aggregate: aggregateRepo,
    lockout,
    clock: accountDeletionClock,
    logger: accountDeletionLogger,
    logSecret: config.session.secret,
    config: {
      batch: config.accountDeletion.purgeBatch,
      timeBudgetMs: config.accountDeletion.purgeTimeBudgetMs,
      chunkRows: config.accountDeletion.chunkRows,
    },
  });

  const tripShareFacts: TripShareFacts = {
    async roleOf(userId: string, tripId: string): Promise<TripRole | null> {
      // The role the caller acts with: the Interim_Organizer reads as `organizer` while the only organizer is
      // pending deletion (account-deletion R7.1).
      return resolveEffectiveRole(pool, tripId, userId);
    },
    async tripName(tripId: string): Promise<string | null> {
      const result = await pool.query<{ name: string }>(
        'SELECT name FROM trips WHERE id = $1',
        [tripId],
      );
      return result.rows[0]?.name ?? null;
    },
    async isMember(userId: string, tripId: string): Promise<boolean> {
      const result = await pool.query<{ role: string }>(
        'SELECT 1 FROM trip_memberships WHERE trip_id = $1 AND user_id = $2',
        [tripId, userId],
      );
      return result.rows.length > 0;
    },
    async summary(tripId: string): Promise<TripSummaryDTO | null> {
      const result = await pool.query<{ id: string }>(
        'SELECT id FROM trips WHERE id = $1',
        [tripId],
      );
      if (result.rows.length === 0) {
        return null;
      }
      return tripRepo.getSummary(tripId);
    },
  };

  const recapShareGate = new DefaultRecapShareGate({
    pool,
    tripShareFacts,
  });

  // --- Lightning Lane & Ticket Prices (trip-budget spec, task 8.4) -----
  const lightningLaneRepo = createLightningLaneReadRepo(pool);
  const ticketPricesRepo = createTicketPricesRepo(pool);
  const tpConfig = config.ticketPrices ?? {
    enabled: false,
    baseUrl: 'https://disneyworld.disney.go.com',
    groups: ['std-gst'],
    flResidentNumDays: [4],
    staleAfterDays: 30,
    minAttemptIntervalHours: 24,
    probeMinIntervalHours: 24,
    requestSpacingMs: 1500,
    blockCooldownMinutes: 360,
    userAgent: 'DwtTripBudget/1.0 (personal trip planner)',
    requestTimeoutMs: 20000,
    maxBodyBytes: 5000000,
    sanityMinRatio: 0.5,
    maxUnrecognizedFraction: 0.1,
    diagnoseMinIntervalSeconds: 60,
    freshDays: 45,
    estimateAfterDays: 120,
    maxConsecutiveFailures: 2,
    failureCooldownMinutes: 60,
  };
  const ticketPriceClient = createTicketPriceClient({
    baseUrl: tpConfig.baseUrl,
    userAgent: tpConfig.userAgent,
    requestTimeoutMs: tpConfig.requestTimeoutMs,
    maxBodyBytes: tpConfig.maxBodyBytes,
  });
  const ticketPricesLogger = createLogger();
  const ticketPricesService = createTicketPricesService({
    pool,
    client: ticketPriceClient,
    repo: ticketPricesRepo,
    config: tpConfig,
    logger: ticketPricesLogger,
  });
  const adminTicketPrices = ticketPricesService.admin;
  void ticketPriceClient;
  const tripBudgetRepo = createTripBudgetRepo(pool);

  // Feature: unified-experience-logging (Task 3.3)
  // Structural TripLogPort delegating Trip-linked logs to tripRepo.logCompletion
  // and feed purge to tripRepo.purgeFeedForLog without importing trips into tracking.
  const tripLogPort: TripLogPort = {
    async logToTrip(i) {
      await assertTripMember(pool, i.userId, i.tripId);
      const r = await tripRepo.logCompletion(i.tripId, i.userId, {
        experienceId: i.experienceId,
        rodeWith: [...i.rodeWith],
        ...(i.rating !== null ? { rating: i.rating } : {}),
        note: i.note,
        completedOn: i.visitedOn,
        userTz: i.userTz,
      });
      return {
        logId: r.logId,
        loggedAt: r.loggedAt,
        logEntryId: r.logEntryId,
        pendingTags: r.pendingTags,
      };
    },
    purgeFeedForLog: (logId, userId) => tripRepo.purgeFeedForLog(logId, userId),
  };

  // Feature: unified-dining-logging (Task 2.1)
  // Structural RestaurantVisitPort ensuring a catalog restaurant visit exists on visitedOn
  // when a Food_Item_Log is created, delegating Trip-linked creates to tripLogPort.
  const restaurantVisitPort = createRestaurantVisitPort({
    pool,
    addExperienceLog: (i) => experienceLogRepo.addLog(i),
    logToTrip: (i) => tripLogPort.logToTrip(i),
  });

  // --- Hidden Mickeys wiring (hidden-mickeys spec) -------------------
  // Feature: in-app-feedback. One repo serves both the user route and the Admin_Panel section.
  const feedbackConfig = config.feedback ?? DEFAULT_FEEDBACK_CONFIG;
  const feedbackRepo = createFeedbackRepo(pool);
  const mickeysConfig = config.mickeys ?? DEFAULT_MICKEYS_CONFIG;
  const mickeyRepo = new DefaultMickeyRepo(pool);
  const huntService = new HuntService(pool, mickeyRepo, mickeysConfig);
  const reportService = new ReportService({ pool, config: mickeysConfig });

  let mickeyTextScreen: OpenAITextScreen | undefined;
  if (mickeysConfig.textScreenEnabled && config.photos.harm.apiKey) {
    mickeyTextScreen = new OpenAITextScreen({
      apiKey: config.photos.harm.apiKey,
      baseUrl: config.photos.harm.baseUrl,
      model: config.photos.harm.model,
      timeoutMs: config.photos.harm.timeoutMs,
    });
  }

  const submissionService = new SubmissionService({
    pool,
    config: mickeysConfig,
    textScreen: mickeyTextScreen,
  });

  const adminMickeyService = new AdminMickeyService({ pool });

  // --- Build app ------------------------------------------------------
  const app = buildServer(config, {
    catalog: {
      decideRead,
      listActiveExperiences: (filters) =>
        catalogRepo.listActiveExperiences(filters),
      getExperience: (id) => catalogRepo.getExperience(id),
      getMenusFor: (id) => menuRetrieval.getMenuForRestaurant(id),
      listActiveResorts: () => catalogRepo.listActiveResorts(),
      listDestinationCounts: () => catalogRepo.listDestinationCounts(),
      // ThemeParks.wiki-sourced Live_Detail served through the catalog
      // plugin's `/catalog/:experienceId/live` route, keyed by the Experience's
      // Enterprise_Id (R11.1), which equals the ThemeParks.wiki External_Id
      // (R11.2). Contacts only ThemeParks.wiki, never a Disney source
      // (disney-source-resilience R13.1–R13.3).
      getLiveDetail: (id) => liveService.getLiveDetail(id),
    },
    intelligence: {
      samplingService,
      predictionService,
      weatherClient,
      requireSession: sessionMiddleware,
    },
    friends: {
      repo: friendsRepo,
      requireSession: sessionMiddleware,
      // Dispatch a push to the recipient on a background port after the
      // request row commits; the request is never blocked or failed by push.
      emitFriendRequestReceived,
      // Feature: experience-lists (task 3.2) — cross-spec edit to the
      // food-lists-authored `onFriendshipRemoved` callback: unfriending now
      // revokes both list kinds' shares concurrently, per design.md.
      onFriendshipRemoved: async (userA: string, userB: string) => {
        await Promise.all([
          foodListShareRepo.revokeSharesBetween(userA, userB),
          experienceListShareRepo.revokeSharesBetween(userA, userB),
        ]);
      },
    },
    sharing: {
      repo: sharingRepo,
      requireSession: sessionMiddleware,
      // R7.7: dispatch the notification on a background port after the share
      // transaction commits; the request is never blocked or failed by push.
      emitShareDelivered,
      // R10: capture the sender's curated stats (overallPercent, topFacet,
      // percentileRank) as a send-time snapshot when a `progress` Share is
      // created. The stats snapshot is read with `includePercentile: true` so
      // the Percentile_Rank material is present, then folded by the pure
      // `buildCuratedProgressStats`. Reusing the Stats_Service's single
      // `REPEATABLE READ READ ONLY` computation keeps the curated fields
      // consistent with the Stats_Page and immutable for the recipient (R10.6).
      computeProgressShareStats: async (senderId: string) => {
        const snapshot = await statsRepo.getStatsSnapshot({
          targetUserId: senderId,
          includePercentile: true,
        });
        return buildCuratedProgressStats(snapshot);
      },
      tripShareFacts,
      recapShareGate,
      recapPhotoPort,
    },
    trips: {
      repo: tripRepo,
      requireSession: sessionMiddleware,
      pool,
      // Fire-and-forget push to the invited User after a `pending` invite
      // commits (R6.6, R6.7), and one push per `pending` rode-with tag after a
      // Completion is logged (R10.8). Both dispatch ports return void and own
      // their error handling, so the request is never blocked or failed by push.
      emitTripInviteCreated,
      emitRodeWithTagCreated,
      predictionService,
      // Award Squad/Social Pins to the confirming Tagged_Member (R2.3).
      awardPins,
      getTripMickeys: (tripId: string) => huntService.getTripMickeys(tripId),
      ...(photoService ? { photoLifecycle: photoService } : {}),
      ...(feedPhotoPort ? { feedPhotoPort } : {}),
    },
    tripExpenses: {
      repo: tripExpenseRepo,
      requireSession: sessionMiddleware,
      pool,
      emitExpenseAffected,
    },
    tripBudget: {
      pool,
      repo: tripBudgetRepo,
      requireSession: sessionMiddleware,
      ticketPricesRepo,
      ticketPricesService,
      lightningLaneRepo,
      config: {
        ticketPrices: tpConfig,
      },
    },
    // Feature: dining-plan-calculator (task 8). The Party comes from the Trips and Trip Expenses repos, the stays from
    // `trip_stays`, and the Budget export writes through the same Budget repo instance the Budget routes use.
    feedback: {
      repo: feedbackRepo,
      caps: { perHour: feedbackConfig.perHour, perDay: feedbackConfig.perDay },
      retentionDays: feedbackConfig.retentionDays,
      requireSession: sessionMiddleware,
    },
    onboarding: {
      service: onboardingService,
      requireSession: sessionMiddleware,
    },
    diningPlan: {
      pool,
      requireSession: sessionMiddleware,
      service: createDiningPlanServiceFromRepos({
        pool,
        members: tripRepo,
        guests: tripExpenseRepo,
        budget: tripBudgetRepo,
        logger: createLogger(),
      }),
    },
    tripBooking: {
      repo: tripBookingRepo,
      requireSession: sessionMiddleware,
      pool,
      reminderRunner: tripBookingReminderRunner,
    },
    pins: { repo: pinRepo, requireSession: sessionMiddleware },
    pinShowcase: {
      repo: pinShowcaseRepo,
      pool,
      requireSession: sessionMiddleware,
    },
    foodLog: {
      items: {
        repo: foodItemRepo,
        requireSession: sessionMiddleware,
        menuRetrieval,
      },
      logs: {
        repo: foodItemLogRepo,
        requireSession: sessionMiddleware,
        restaurantVisit: restaurantVisitPort,
        awardPins,
        onRodeWithTagCreated: emitRodeWithTagCreated,
        ...(photoService ? { photoLifecycle: photoService } : {}),
      },
      locations: {
        repo: userSubmittedLocationRepo,
        requireSession: sessionMiddleware,
      },
    },
    foodLists: {
      repo: foodListRepo,
      itemRepo: foodListItemRepo,
      shareRepo: foodListShareRepo,
      affinityRepo: foodListAffinityRepo,
      requireSession: sessionMiddleware,
      emitFoodListShared,
      emitFoodListRoleChanged,
    },
    experienceLists: {
      repo: experienceListRepo,
      itemRepo: experienceListItemRepo,
      shareRepo: experienceListShareRepo,
      affinityRepo: experienceListAffinityRepo,
      requireSession: sessionMiddleware,
      emitExperienceListShared,
      emitExperienceListRoleChanged,
    },
    parkLive: {
      service: parkLiveService,
      requireSession: sessionMiddleware,
    },
    favorite: {
      repo: favoriteRepo,
      requireSession: sessionMiddleware,
    },
    push: { repo: pushRepo, requireSession: sessionMiddleware },
    notificationPreferences: {
      repo: notificationPreferenceRepo,
      requireSession: sessionMiddleware,
    },
    reactions: { repo: reactionsRepo, requireSession: sessionMiddleware },
    stats: { repo: statsRepo, pool, requireSession: sessionMiddleware },
    friendFoodRatings: {
      repo: friendFoodRatingsRepo,
      pool,
      requireSession: sessionMiddleware,
    },
    aggregate: { repo: aggregateRepo },
    leaderboard: { service: leaderboardService },
    leaderboards: {
      service: leaderboardsService,
      requireSession: sessionMiddleware,
    },
    tracking: {
      // Marking a completion can unlock Pins (R21.1 — this write path
      // previously never called the award hook).
      completion: { repo: completionRepo, requireSession: sessionMiddleware, awardPins },
      // Rating/note writes can unlock Reviewer/Critic Pins (R2.2).
      rating: { repo: ratingRepo, requireSession: sessionMiddleware, awardPins },
      note: { repo: noteRepo, requireSession: sessionMiddleware, awardPins },
      friendCompletions: {
        repo: friendCompletionsRepo,
        pool,
        requireSession: sessionMiddleware,
      },
      // A logged experience can unlock most tracks; the newly-awarded ids ride
      // back in the log response to trigger the celebration modal (R2.1, R5.5).
      logs: {
        repo: experienceLogRepo,
        requireSession: sessionMiddleware,
        awardPins,
        tripLog: tripLogPort,
        onRodeWithTagCreated: emitRodeWithTagCreated,
      },
    },
    admin: {
      repo: adminRepo,
      catalogRepo,
      intelligenceRepo,
      pinRepo,
      config,
      runCatalogSync: async () => {
        await runSync({
          repo: catalogRepo,
          redis,
          client: facilitiesClient,
          trigger: 'manual',
        });
      },
      isSyncInProgress: async () => {
        return (await redis.exists(CATALOG_SYNC_LOCK_KEY)) === 1;
      },
      getRateLimiterSnapshot: () =>
        getRateLimiterSnapshot(redis as never, config.disney.requestBudget),
      getDirectorySnapshot: async () => themeParksDirectory.getSnapshot(),
      basicAuth: adminBasicAuth,
      photos: adminPhotos,
      ticketPrices: adminTicketPrices,
      diningPlan: createDiningPlanAdminRepo({ pool, logger: createLogger() }),
      mickeys: adminMickeyService,
      feedback: feedbackRepo,
      pool,
    },
    mickeys: {
      huntService,
      submissionService,
      reportService,
      requireSession: sessionMiddleware,
      config: mickeysConfig,
    },
    photos: {
      photoService,
      requireSession: sessionMiddleware,
      enabled: config.photos.enabled,
      sweepRunner,
      cronSecret: config.photos.cronSecret,
      recapShareGate,
      recapPhotoPort,
      pool,
    },
    accountDeletion: {
      service: accountDeletionService,
      purgeRunner,
      requireSession: sessionMiddleware,
    },
    // Always set `{}` so the gateway rate limiter (Redis-backed default
    // budgets) applies uniformly across every service route. The
    // login-route override is attached inside `authRoutes`.
    rateLimit: {},
  });

  // --- Auth + profile routes (outside BuildServerServices) ------------
  // These plugins are not part of `buildServer`'s surface, so they are
  // registered on the returned instance before `listen()`.
  //
  // IMPORTANT: these are `void`-registered (not awaited), mirroring how
  // `buildServer` registers every one of its own route plugins. The smoke
  // harness `await`s these two registrations, but the harness never enables
  // the gateway rate limiter. With the limiter enabled (production sets
  // `rateLimit: {}` above), `await`ing the auth registration and then
  // `await`ing the profile registration deadlocks avvio's plugin-loading
  // graph: awaiting `app.register(...)` forces a partial `ready()` of the
  // tree, and doing that twice while `@fastify/rate-limit`'s global hooks
  // are pending never resolves. Queueing both with `void` lets Fastify resolve
  // the whole plugin chain in one pass during `app.listen()`/`ready()`,
  // which is exactly the pattern `buildServer` already relies on. Any
  // registration error surfaces through the entrypoint's `listen()` catch.
  void app.register(
    authRoutes({
      pool,
      lockout,
      requireSession: sessionMiddleware,
      accountRestore: accountDeletionService,
    }),
  );
  void app.register(profileRoutes, {
    pool,
    requireAuth: sessionMiddleware,
  });

  return {
    app,
    async dispose(): Promise<void> {
      // Release the composition-owned Redis socket. The shared pool is
      // closed by the entrypoint via `closePool()`.
      try {
        await redis.quit();
      } catch {
        // Best-effort: a quit failure during shutdown must not mask the
        // primary shutdown path.
      }
    },
  };
}

/**
 * Build a `SessionDbAdapter` against the real pool. Copied verbatim from
 * the smoke harness (`makeSessionDbAdapter`) so the production session
 * middleware reads and writes the `sessions` table with the same SQL the
 * tests exercise.
 */
export function makeSessionDbAdapter(pool: DbPool): SessionDbAdapter {
  return {
    async findByTokenHash(tokenHash) {
      const result = await pool.query<SessionRow>(
        `SELECT s.id, s.user_id, s.absolute_expires_at, s.last_seen_at, s.revoked_at,
                u.deletion_state
           FROM sessions s
           JOIN users u ON u.id = s.user_id
          WHERE s.token_hash = $1`,
        [tokenHash],
      );
      const row = result.rows[0];
      return row ?? null;
    },
    async updateActivity(sessionId, now, absoluteExpiresAt) {
      // Throttle last_seen_at writes to at most once per 60 seconds so parallel
      // mobile requests don't serialize on the same sessions row, while still
      // writing immediately whenever a burst rollover extends absolute_expires_at.
      const throttleCutoff = new Date(now.getTime() - 60_000);
      await pool.query(
        `UPDATE sessions
            SET last_seen_at = $2,
                absolute_expires_at = $3
          WHERE id = $1
            AND (last_seen_at <= $4 OR absolute_expires_at <> $3)`,
        [sessionId, now, absoluteExpiresAt, throttleCutoff],
      );
    },
  };
}

// Re-export for the entrypoint's shutdown path so it has a single import
// surface for composition concerns.
export { closePool };
