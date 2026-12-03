/**
 * Public surface of `@dwt/shared`.
 *
 * Anything intended to be imported by `apps/api`, `apps/mobile`, or another
 * future package must be re-exported from this barrel. The intent is that a
 * consumer never reaches into a deeper file path: a single import like
 *
 *   import { registerInputSchema, ErrorCode, ExperienceCategory } from '@dwt/shared';
 *
 * resolves cleanly. Internal helpers (e.g. raw enum tuples in
 * `./enums.ts`) are still exposed because property tests benefit from
 * iterating over them.
 */

// Enums (runtime tuples + derived union types).
export {
  EXPERIENCE_CATEGORIES,
  AREA_TYPES,
  PARKS,
  SHARE_PAYLOAD_KINDS,
  SHARE_REACTION_VALUES,
  TRIP_REACTION_VALUES,
  WALKING_SPEEDS,
  WALK_WAIT_WEIGHTINGS,
  PLANNED_ITEM_TYPES,
  RESERVATION_KINDS,
  PIN_TIERS,
  PIN_TRACKS,
  PIN_COUNT_METRICS,
  FESTIVAL_SLUGS,
  FESTIVAL_SLUG_LABELS,
  EXPENSE_SPLIT_MODES,
  EXPENSE_CATEGORIES,
  CHARGE_LINE_KINDS,
  STAY_TYPES,
  LIGHTNING_LANE_TIMINGS,
  WINDOW_KINDS,
  WINDOW_STATUSES,
  REMINDER_LEADS,
  PACKING_CATEGORIES,
  BUDGET_CATEGORIES,
  PRICE_SOURCES,
  CREATABLE_PRICE_SOURCES,
  PRICE_LABEL_KINDS,
  AGE_BRACKETS,
  TICKET_OPTIONS,
  TICKET_DISCOUNT_GROUPS,
  TRAVELER_PASS_TYPES,
  LL_PASS_TYPES,
  TICKET_PARKS,
  TICKET_PARK_BY_CANONICAL_PARK,
  TIP_BEARING_SERVICE_STYLES,
  isTipBearingServiceStyle,
} from './enums.js';
export type {
  ExperienceCategory,
  AreaType,
  Park,
  SharePayloadKind,
  ShareReactionValue,
  TripReactionValue,
  WalkingSpeed,
  WalkWaitWeighting,
  PlannedItemType,
  ReservationKind,
  PinTier,
  PinTrack,
  PinCountMetric,
  FestivalSlug,
  ExpenseSplitMode,
  ExpenseCategory,
  ChargeLineKind,
  StayType,
  LightningLaneTiming,
  WindowKind,
  WindowStatus,
  ReminderLead,
  PackingCategory,
  BudgetCategory,
  PriceSource,
  CreatablePriceSource,
  PriceLabelKind,
  AgeBracket,
  TicketOption,
  TicketDiscountGroup,
  TravelerPassType,
  LLPassType,
  TicketPark,
} from './enums.js';

// Avatar preset catalog (allowlist of bundled illustration ids).
export {
  AVATAR_PRESET_IDS,
  isAvatarPresetId,
} from './constants/avatarPresets.js';
export type { AvatarPresetId } from './constants/avatarPresets.js';

// Navigation & Live-Waits constants
export {
  WALK_ON_THRESHOLD_MINUTES,
  MAX_INLINE_FRIENDS,
  HEADLINER_EXPERIENCE_IDS,
  PARK_LIVE_CACHE_TTL_SECONDS,
  PARK_LIVE_CACHE_RETENTION_SECONDS,
} from './constants/navigation.js';

// Friend Food Ratings constants
export {
  FRIEND_FOOD_PAGE_SIZE_DEFAULT,
  FRIEND_FOOD_PAGE_SIZE_MAX,
  FRIEND_FOOD_HIGHLIGHT_COUNT,
  FRIEND_FOOD_HIGHLIGHT_MIN_RATED_LOGS,
  FRIEND_FOOD_SEARCH_MAX_LENGTH,
  FRIEND_FOOD_SEARCH_DEBOUNCE_MS,
  FRIEND_FOOD_SCOPES_MAX,
  FRIEND_FOOD_INLINE_MAX_FRIENDS,
  FRIEND_FOOD_BATCH_MAX_ROWS,
  FRIEND_FOOD_SORTS,
} from './constants/friendFoodRatings.js';

// Photo constants and enums
export {
  PHOTO_TARGET_KINDS,
  PHOTO_STATUSES,
  PHOTO_REJECT_REASONS,
  PHOTO_REPORT_REASONS,
  PHOTO_FULL_LONG_EDGE_PX,
  PHOTO_JPEG_QUALITY,
  PHOTO_THUMB_LONG_EDGE_PX,
  PHOTO_THUMB_JPEG_QUALITY,
  PHOTO_CONTENT_TYPE,
  PHOTO_REPORT_NOTE_MAX,
  PHOTO_POST_CAPTION_MAX,
  PHOTO_MAX_DIMENSION_PX,
  PHOTO_MAX_ITEMS_PER_INITIATE,
  PHOTO_PICKER_GUIDANCE,
  PHOTO_FULL_JPEG_QUALITY,
  PHOTO_STATUS_POLL_CADENCE_INITIAL_MS,
  PHOTO_STATUS_POLL_CADENCE_FALLBACK_MS,
  PHOTO_STATUS_POLL_INITIAL_WINDOW_MS,
  PHOTO_GALLERY_STALE_TIME_MS,
  PHOTO_DEFAULT_RECAP_HIGHLIGHT_MAX,
  PHOTO_RECAP_HIGHLIGHT_MIN,
  PHOTO_RECAP_HIGHLIGHT_MAX_LIMIT,
  PHOTO_DEFAULT_EXPERIENCE_STRIP_MAX,
  PHOTO_EXPERIENCE_STRIP_MIN,
  PHOTO_EXPERIENCE_STRIP_MAX_LIMIT,
  PHOTO_REJECT_MESSAGES,
  PHOTO_UPLOADS_DISABLED_REASONS,
  PHOTO_UPLOADS_DISABLED_MESSAGE_KILL_SWITCH,
  PHOTO_UPLOADS_DISABLED_MESSAGE_GLOBAL_CAP,
  PHOTO_UPLOADS_DISABLED_MESSAGES,
  PHOTO_EXPERIENCE_STRIP_MAX_DEFAULT,
  PHOTO_EXPERIENCE_STRIP_HEADING,
  PHOTO_STRIP_BLANK_DISH_LABEL,
  MY_PHOTOS_DEFAULT_LIMIT,
  MY_PHOTOS_MAX_LIMIT,
} from './constants/photos.js';
export type {
  PhotoTargetKind,
  PhotoStatus,
  PhotoRejectReason,
  PhotoReportReason,
  PhotoUploadsDisabledReason,
} from './constants/photos.js';

// Account-deletion constants and the placeholder-id helper.
export {
  DELETE_ACCOUNT_CONFIRMATION_PHRASE,
  DELETED_USER_DISPLAY_NAME,
  DELETED_USER_ID_PREFIX,
  isDeletedUserId,
} from './constants/deletedUser.js';

// Account-deletion schemas (reauth, deletion request/response, auth session body).
export {
  reauthRequestSchema,
  reauthResponseSchema,
  deleteAccountRequestSchema,
  deleteAccountResponseSchema,
  authSessionResponseSchema,
} from './schemas/index.js';
export type {
  ReauthRequest,
  ReauthResponse,
  DeleteAccountRequest,
  DeleteAccountResponse,
  AuthSessionResponse,
} from './schemas/index.js';

// Error code catalog and uniform JSON envelope.
export {
  ERROR_CODES,
  errorCodeToHttpStatus,
} from './errors.js';
export type {
  ErrorCode,
  ErrorEnvelope,
  ErrorEnvelopeBody,
} from './errors.js';

// DTOs (types only — no runtime payload).
export type {
  UserDTO,
  ForgotPasswordResponseDTO,
  ResetPasswordSuccessDTO,
  AuthSessionResponseDTO,
  ProfileDTO,
  ExperienceDTO,
  FacetValueDTO,
  GroupedFacetsDTO,
  HeightRequirementDTO,
  WhyThisDTO,
  ResortDTO,
  ResortTier,
  ResortRecreationItemDTO,
  ResortLoreItemDTO,
  MealPeriodDTO,
  MenuDTO,
  CompletionDTO,
  CompletionEntryDTO,
  FriendCompletionsDTO,
  ExperienceLogDTO,
  ExperienceVisitHistoryDTO,
  RatingDTO,
  NoteDTO,
  FriendRequestDTO,
  FriendshipDTO,
  ShareDTO,
  SentShareDTO,
  SharePayload,
  ExperienceSharePayload,
  ProgressSharePayload,
  PinShowcaseSharePayload,
  TripSummarySharePayload,
  ShareRecipientDTO,
  ShareReactionDTO,
  NotificationPreferenceDTO,
  InboxItemDTO,
  InboxResponse,
  AggregateRatingDTO,
  LeaderboardEntryDTO,
  StatsDTO,
  StatsBreakdown,
  FestivalStatsDTO,
  CompletionCell,
  ActivityStatistics,
  MostRiddenAttraction,
  PersonalRecords,
  MostLoggedFoodItem,
  HighestRatedFoodItem,
  FoodPersonalRecords,
  FoodActivityStatistics,
  OperatingStatus,
  ForecastEntry,
  Showtime,
  OperatingHours,
  DiningAvailabilityEntry,
  LightningLaneState,
  BoardingGroupState,
  LiveDetailDTO,
  LiveDetailResponseDTO,
  CrowdCalendarDayDTO,
  ParkCrowdSummary,
  WaitSnapshot,
  WaitInsightsDTO,
  PinDTO,
  PinCriteria,
  SingleDayFeat,
  ParkCompletionScope,
  CatalogCompletionScope,
  SetRequirement,
  UserPinProgressDTO,
  PinTierSummaryDTO,
  PinBoardDTO,
  PinShowcasePlacementDTO,
  PinShowcaseDTO,
  PlacePinRequest,
  FoodItemDTO,
  SubmitFoodItemInputDTO,
  FoodItemsResponseDTO,
  FoodItemLogDTO,
  FoodItemLogHistoryDTO,
  CreateFoodItemLogInputDTO,
  FoodLogRestaurantVisitDTO,
  CreateFoodItemLogResponseDTO,
  UpdateFoodItemLogInputDTO,
  FoodItemLogWithContextDTO,
  UserSubmittedLocationDTO,
  CreateUserSubmittedLocationInputDTO,
  LocationSuggestionDTO,
  LocationSuggestionsResponseDTO,
  FoodListDTO,
  FoodListItemDTO,
  FoodListRole,
  FoodListDetailDTO,
  FoodListCollectionDTO,
  FoodListDiscoveryPageDTO,
  CreateFoodListInputDTO,
  UpdateFoodListInputDTO,
  AddFoodListItemInputDTO,
  ReorderFoodListItemsInputDTO,
  FoodListShareRole,
  ShareFoodListInputDTO,
  FoodListShareDTO,
  ExperienceListDTO,
  ExperienceListItemDTO,
  ExperienceListRole,
  ExperienceListDetailDTO,
  ExperienceListCollectionDTO,
  ExperienceListDiscoveryPageDTO,
  ExperienceListVisibility,
  CreateExperienceListInputDTO,
  UpdateExperienceListInputDTO,
  AddExperienceListItemInputDTO,
  ReorderExperienceListItemsInputDTO,
  ExperienceListShareRole,
  ShareExperienceListInputDTO,
  ExperienceListShareDTO,
  ParkLiveEntryDTO,
  ParkLiveSnapshotDTO,
  CurrentWeatherDTO,
  VisitSummaryDTO,
  VisitSummaryResponseDTO,
  FavoritesResponseDTO,
  GroupFavoriteDTO,
  GroupFavoritesResponseDTO,
  PhotoUploaderDTO,
  PhotoUploadSlotDTO,
  PhotoInitiateResponseDTO,
  PhotoConfirmResultDTO,
  PhotoConfirmResponseDTO,
  MyPhotoDTO,
  MyPhotoStatusResponseDTO,
  FoodPhotoDTO,
  RestaurantFoodPhotoDTO,
  TripPhotoDTO,
  TripPostSlotState,
  TripPostPhotoSlotDTO,
  SharedSummaryPhotoDTO,
  TripSummaryPhotosDTO,
  TripRecapSuperlativeDTO,
  TripRecapFiguresDTO,
  TripRecapTopRatedDTO,
  TripRecapDTO,
  TripRecapPhotosDTO,
  PhotoPageDTO,
  PhotoClientConfigDTO,
  BlockedUserDTO,
} from './dto/index.js';

export {
  SHOWCASE_MAX_PINS,
  SHOWCASE_PIN_SIZE,
  SHOWCASE_BOARD_MARGIN,
  SHOWCASE_MIN_PIN_CLEARANCE,
  SHOWCASE_REFERENCE_SIZE,
  overlapsAnyOtherPin,
  placementToReferencePx,
  FOOD_STATS_MIN_RATED_LOGS,
  VISIT_SUMMARY_MAX_IDS,
} from './dto/index.js';

// Disney source-resilience transport-facing types (closed-set value tuples).
export {
  SYNC_RUN_OUTCOMES,
  DISNEY_TARGETS,
  DISNEY_FAILURE_KINDS,
} from './dto/index.js';
export type {
  SyncRunOutcome,
  DisneyTarget,
  DisneyRequestSpec,
  DisneyResponse,
  DisneyFailureKind,
  DisneyClassification,
  BackoffConfig,
  RateLimiterConfig,
  StoredDocument,
} from './dto/index.js';

// Zod schemas + input types.
export {
  // primitives
  uuidSchema,
  emailSchema,
  displayNameSchema,
  passwordSchema,
  ratingValueSchema,
  noteBodySchema,
  isoDateSchema,
  ianaTzSchema,
  isoTimestampSchema,
  searchQuerySchema,
  recipientListSchema,
  experienceCategorySchema,
  parkSchema,
  sharePayloadKindSchema,
  shareReactionValueSchema,
  tripReactionValueSchema,
  completionPercentSchema,
  foodListNameSchema,
  // DTO schemas
  userSchema,
  registerInputSchema,
  loginInputSchema,
  changePasswordInputSchema,
  forgotPasswordInputSchema,
  resetPasswordInputSchema,
  webResetPasswordInputSchema,
  profileSchema,
  profileDisplayNameInputSchema,
  profileAvatarInputSchema,
  experienceSchema,
  completionSchema,
  completionInputSchema,
  experienceLogSchema,
  experienceVisitHistorySchema,
  createExperienceLogInputSchema,
  ratingSchema,
  ratingInputSchema,
  noteSchema,
  noteInputSchema,
  friendRequestSchema,
  friendRequestInputSchema,
  friendshipSchema,
  shareSchema,
  sharePayloadSchema,
  experienceSharePayloadSchema,
  progressSharePayloadSchema,
  tripSummarySharePayloadSchema,
  shareInputSchema,
  tripSummaryShareInputSchema,
  shareRecipientSchema,
  shareReactionSchema,
  notificationPreferenceSchema,
  notificationPreferenceInputSchema,
  inboxItemSchema,
  inboxResponseSchema,
  aggregateRatingSchema,
  leaderboardEntrySchema,
  statsSchema,
  festivalStatsSchema,
  festivalSlugSchema,
  completionCellSchema,
  userSearchInputSchema,
  // Live_Detail schemas
  liveDetailSchema,
  liveDetailResponseSchema,
  operatingStatusSchema,
  forecastEntrySchema,
  showtimeSchema,
  operatingHoursSchema,
  diningAvailabilityEntrySchema,
  lightningLaneStateSchema,
  boardingGroupStateSchema,
} from './schemas/index.js';

export {
  crowdCalendarDaySchema,
  parkCrowdSummarySchema,
  waitSnapshotSchema,
  waitInsightsSchema,
  parkLiveEntrySchema,
  parkLiveSnapshotSchema,
  currentWeatherSchema,
} from './schemas/index.js';

// Pin-collection schemas.
export {
  pinTierSchema,
  pinTrackSchema,
  pinCountMetricSchema,
  pinCriteriaSchema,
  pinSchema,
  userPinProgressSchema,
  pinShowcasePlacementSchema,
  pinShowcaseSchema,
  placePinRequestSchema,
  pinShowcaseSharePayloadSchema,
  foodItemNameSchema,
  foodItemSchema,
  submitFoodItemInputSchema,
  foodItemLogSchema,
  foodItemLogHistorySchema,
  createFoodItemLogInputSchema,
  updateFoodItemLogInputSchema,
  foodItemLogWithContextSchema,
  userSubmittedLocationSchema,
  createUserSubmittedLocationInputSchema,
  locationSuggestionSchema,
  foodListVisibilitySchema,
  foodListRoleSchema,
  foodListShareRoleSchema,
  createFoodListInputSchema,
  updateFoodListInputSchema,
  addFoodListItemInputSchema,
  reorderFoodListItemsInputSchema,
  shareFoodListInputSchema,
  foodListItemSchema,
  foodListSchema,
  foodListDetailSchema,
  foodListShareSchema,
  savedFoodListItemSchema,
  foodListCollectionSchema,
  foodListDiscoveryPageSchema,
  photoUploadItemSchema,
  photoInitiateSchema,
  photoConfirmSchema,
  photoStatusQuerySchema,
  photoReportSchema,
  blockCreateSchema,
  tripPostCreateSchema,
  tripAlbumQuerySchema,
  tripRecapPhotosQuerySchema,
  myPhotosQuerySchema,
  foodGalleryQuerySchema,
  myPhotosAllQuerySchema,
  photoUploadsRequestSchema,
  photoConfirmRequestSchema,
  photoReportCreateSchema,
} from './schemas/index.js';

export {
  experienceListNameSchema,
  experienceListVisibilitySchema,
  experienceListRoleSchema,
  experienceListShareRoleSchema,
  createExperienceListInputSchema,
  updateExperienceListInputSchema,
  addExperienceListItemInputSchema,
  reorderExperienceListItemsInputSchema,
  shareExperienceListInputSchema,
  experienceListItemSchema,
  experienceListSchema,
  experienceListDetailSchema,
  experienceListShareSchema,
  savedExperienceListItemSchema,
  experienceListCollectionSchema,
  experienceListDiscoveryPageSchema,
} from './schemas/index.js';

// Pin-collection Series 1 catalog (roster + set registry).
export { PINS, PIN_SETS } from './pins/catalog.js';
export type { SetResolution } from './pins/catalog.js';

export type {
  RegisterInput,
  LoginInput,
  ChangePasswordInput,
  ProfileDisplayNameInput,
  ProfileAvatarInput,
  CompletionInput,
  CreateExperienceLogInput,
  RatingInput,
  NoteInput,
  FriendRequestInput,
  ShareInput,
  TripSummaryShareInput,
  UserSearchInput,
  NotificationPreferenceInput,
  SubmitFoodItemInput,
  CreateFoodItemLogInput,
  UpdateFoodItemLogInput,
  FoodItemLogWithContext,
  CreateUserSubmittedLocationInput,
} from './schemas/index.js';

// Trips domain: schemas + input types + DTOs.
export {
  // primitives
  tripNameSchema,
  tripDescriptionSchema,
  tripCalendarDateSchema,
  tripCommentBodySchema,
  tripResortIdsSchema,
  TRIP_RESORT_LIMIT,
  MEAL_PERIODS,
  MEAL_WINDOWS,
  MEAL_SERVICE_WINDOWS,
  isMealPeriodServed,
  CONFIRMATION_NUMBER_MAX,
  PARTY_SIZE_MIN,
  PARTY_SIZE_MAX,
  // input schemas
  dayTouringHoursSchema,
  dayParkSetSchema,
  dayParkParamsSchema,
  tripCreateSchema,
  tripEditSchema,
  plannedItemAddSchema,
  plannedItemEditSchema,
  tripOptimizationInputSchema,
  scheduleReorderInputSchema,
  tripLogEntryCreateSchema,
  rodeWithResolutionSchema,
  rodeWithConfirmSchema,
  tripReactionInputSchema,
  tripCommentInputSchema,
  attachFoodListSchema,
  attachExperienceListSchema,
  // DTO schemas
  pendingRodeWithTagSchema,
  tripFoodListSchema,
  tripExperienceListSchema,
  tripIncomingInviteSchema,
} from './trips.js';
export type {
  // value types
  TripStatus,
  TripRole,
  TripInviteState,
  RodeWithTagState,
  TripFeedTargetType,
  DayTouringHoursDTO,
  TouringStartMode,
  DayParkSetInput,
  DayParkParams,
  OptimizationStartMode,
  MealPeriod,
  // input types
  TripCreateInput,
  TripEditInput,
  PlannedItemAddInput,
  PlannedItemEditInput,
  TripOptimizationInput,
  ScheduleReorderInput,
  TripLogEntryCreateInput,
  RodeWithResolution,
  RodeWithConfirmInput,
  TripReactionInput,
  TripCommentInput,
  AttachFoodListInput,
  AttachExperienceListInput,
  // DTOs
  TripDTO,
  TripResortDTO,
  TripFoodListDTO,
  TripExperienceListDTO,
  TripMemberDTO,
  TripInviteDTO,
  TripIncomingInviteDTO,
  TripPendingInviteDTO,
  PendingRodeWithTagDTO,
  PlannedItemDTO,
  TripLogEntryDTO,
  TripFeedItemDTO,
  TripReactionSummary,
  TripCommentDTO,
  TripSummaryDTO,
  TripSuperlativeDTO,
  TripOptimizationResult,
  OptimizedItem,
  TripTravelLeg,
} from './trips.js';

// Trip Expenses domain: constants, schemas, DTOs.
export {
  EXPENSE_AMOUNT_MAX_CENTS,
  EXPENSE_LIMIT,
  GUEST_NAME_MAX,
  EXPENSE_DESCRIPTION_MAX,
  EXPENSE_TIER_NAME_MAX,
  EXPENSE_ITEM_NAME_MAX,
  SETTLEMENT_NOTE_MAX,
  expenseShareInputSchema,
  expenseTierInputSchema,
  expenseTierCountInputSchema,
  expenseItemInputSchema,
  chargeLineInputSchema,
  expenseCreateSchema,
  expenseEditSchema,
  settlementCreateSchema,
  tripGuestAddSchema,
  tripGuestRenameSchema,
  refundCreateSchema,
} from './tripExpenses.js';
export type {
  ExpenseShareInput,
  ExpenseTierInput,
  ExpenseTierCountInput,
  ExpenseItemInput,
  ChargeLineInputDTO,
  ExpenseCreateInput,
  ExpenseEditInput,
  SettlementCreateInput,
  TripGuestAddInput,
  TripGuestRenameInput,
  RefundCreateInput,
  ExpenseDTO,
  ExpenseShareDTO,
  ExpenseTierDTO,
  ExpenseTierCountDTO,
  ExpenseItemDTO,
  ChargeLineDTO,
  RefundDTO,
  SettlementDTO,
  TripGuestDTO,
  NetBalanceDTO,
  PairwiseBalanceDTO,
  TripBalancesResponseDTO,
  BalanceDrillDownEntryDTO,
} from './tripExpenses.js';

// Planned List Completion Sync: pure, I/O-free derivation core shared by the
// mobile Planned_List presentation and the server Trip_Summary planned counts,
// so the two cannot drift.
export {
  completedExperienceIdsFromFeed,
  derivePlannedListPresentation,
  derivePlannedCounts,
} from './plannedCompletion.js';
export type {
  PlannedItemCompletionState,
  PlannedItemView,
  PlannedListProgress,
  PlannedListPresentation,
} from './plannedCompletion.js';

// Notification_Center pure attention model: domain-agnostic, dependency-free
// types for the merge / order / badge / failure-handling core shared by the
// Attention_Feed and the Attention_Badge so the two cannot drift.
export {
  SUMMARY_MAX_LENGTH,
  summarize,
  toAttentionItem,
} from './attention.js';
export type {
  AttentionDomain,
  AttentionItemRef,
  AttentionDestination,
  AttentionItem,
  AttentionSourceOutcome,
  AttentionSourceDTO,
  SortMode,
  BadgeDisplay,
  AttentionState,
} from './attention.js';

// Notification_Center pure ordering functions (value exports): the fixed domain
// sequence and the total-order comparator / feed orderer (R1.4–R1.8).
export { DOMAIN_ORDER, compareItems, orderItems } from './attention.js';

// Notification_Center pure attention functions: badge display derivation and
// the top-level state reducer that composes the feed + badge from per-source
// outcomes (R4.2–R4.6, R8.1, R8.4, R8.7).
export { badgeDisplayFor, buildAttentionState } from './attention.js';

// Notification_Center pure view classifier: the mutually-exclusive
// loading / empty / error / list view derivation from in-flight status and
// per-source outcomes (Property 12; R9.2, R9.3, R9.6).
export { classifyView } from './attention.js';
export type { AttentionView } from './attention.js';

// Notification_Center pure retry-merge: recompute the state from every source's
// latest outcome (retried successes replace prior failures and merge with the
// previously loaded successful items; still-failed sources remain failed)
// (R8.5, R8.6).
export { mergeOutcomes, recomputeAfterRetry } from './attention.js';

// Experience search pure normalizer, union matching, and flat-tier relevance ranking.
export {
  QUOTES_AND_APOSTROPHES_REGEX,
  MAX_METADATA_FALLBACK_ROWS,
  normalizeSearchText,
  tokenizeSearchQuery,
  scoreExperienceSearch,
  filterAndRankExperiences,
  CURATED_EXPERIENCE_ALIASES,
  checkExperienceAliasMatch,
  FUZZY_MIN_TOKEN_LENGTH,
  MAX_FUZZY_EDIT_DISTANCE,
  damerauLevenshteinDistance,
  isFuzzyTokenMatch,
} from './search/index.js';
export type {
  SearchableExperience,
  SearchMatchTier,
  SearchScoredResult,
  SearchAliasEntry,
  AliasMatchResult,
} from './search/index.js';

// Catalog & Explore constants
export {
  DEFAULT_RESORT_SECTION_LIMIT,
  EXPLORE_UTILITY_TILES,
  THEME_PARKS_EXPLORE_GRID,
} from './constants/catalog.js';
export type {
  ExploreUtilityTile,
  ExploreUtilityTileId,
  ThemeParkExploreGridItem,
} from './constants/catalog.js';

// Trip Booking domain: rules, limits, starter list, helpers, schemas, DTOs.
export {
  BOOKING_RULES_VERSION,
  BOOKING_RULES,
  REMINDER_LEAD_SCHEDULE,
  CHECK_IN_OVERRIDE_MAX_DAYS_BEFORE_START,
  PACKING_LIST_MAX_ITEMS,
  PACKING_NAME_MAX,
  PACKING_QUANTITY_MIN,
  PACKING_QUANTITY_MAX,
  BOOKING_REMINDER_BODY_MAX,
  STARTER_PACKING_LIST,
  addCalendarDays,
  diffCalendarDays,
  listCalendarDates,
  checkInOverrideRange,
  isCheckInOverrideValid,
  formatMonthDay,
  formatDateRange,
  bookingSettingsUpdateSchema,
  windowDoneSchema,
  reminderMuteSchema,
  windowDoneParamsSchema,
  packingItemCreateSchema,
  packingItemUpdateSchema,
  packingItemPackedSchema,
} from './tripBooking.js';
export type {
  WindowRule,
  StarterPackingEntry,
  BookingWindowDTO,
  BookingTimelineDTO,
  BookingTimelineStayDTO,
  BookingSettingsDTO,
  BookingReminderMuteDTO,
  PackingItemDTO,
  PackingListDTO,
  BookingSettingsUpdateInput,
  PackingItemCreateInput,
  PackingItemUpdateInput,
} from './tripBooking.js';

// Trip lodging stays (trip-lodging-stays): dated hotel stays and the effectiveStays resolver.
export {
  TRIP_STAY_LIMIT,
  TRIP_STAY_MAX_NIGHTS,
  TRIP_STAY_SPAN_MAX_DAYS,
  TRIP_STAY_PLACE_NAME_MAX,
  TRIP_STAY_PARTY_KEYS_MAX,
  TRIP_STAY_NO_LODGING_NAME,
  personKeySchema,
  tripStayInputSchema,
  tripStaysPutSchema,
  isScheduledStay,
  stayNights,
  validateStays,
  effectiveStays,
  stayForNight,
  tonightsStay,
  computeStayWarnings,
} from './tripStays.js';

export type {
  TripStayInput,
  TripStaysPutInput,
  StayRecord,
  TripStayDTO,
  TripStayWarningCode,
  TripStayWarningDTO,
  EffectiveStaySource,
  EffectiveStay,
  StayValidationCode,
  StayValidationError,
  StayDateFields,
} from './tripStays.js';

// Dining Plan Calculator (dining-plan-calculator): constants, schemas, config defaults, DTOs.
export {
  DINING_PLAN_CODES,
  DINING_SCENARIO_CODES,
  DINING_STAY_OPTION_CODES,
  DINING_PLAN_ENTITLEMENTS_PER_NIGHT,
  DINING_MEAL_PERIODS,
  DINING_ORDER_STYLES,
  DINING_ORDER_STYLE_PERCENTILE,
  DINING_BEVERAGES,
  DINING_STAY_TYPES,
  DINING_SERVICE_TYPES,
  DINING_ENTRY_KINDS,
  DINING_PLACEHOLDER_KINDS,
  DINING_MENU_BASES,
  DINING_VERDICTS,
  DINING_UNAVAILABLE_REASONS,
  DINING_COVERAGE,
  DINING_UNCOVERED_REASONS,
  DINING_RULE_STATUSES,
  DINING_STAY_PLAN_STATUSES,
  DINING_STAY_CHANNELS,
  DINING_PLAN_STAY_SOURCES,
  DINING_EXPORT_GROUPS,
  DINING_PLAN_PARTY_MAX,
  DINING_PLAN_ENTRIES_MAX,
  DINING_PLAN_MAX_NIGHTS,
  DINING_EVEN_FLOOR_CENTS,
  DINING_EVEN_BPS,
  DINING_PLAN_READ_MAX_STATEMENTS,
  DINING_STANDALONE_DEBOUNCE_MS,
  DINING_PLAN_COMPARE_STAYS_MAX,
  DINING_PLAN_SPAN_MAX_DAYS,
  DINING_PLAN_STAYS_MAX,
  DINING_STAY_KEY_MAX,
  DINING_EXCLUDED_KEYS_MAX,
  DINING_SOURCE_NOTE_MAX,
  DINING_EXPORT_KEY_PREFIX,
  DINING_EXPORT_KEY_MAX,
  diningExportKey,
  diningConfigSchema,
  DINING_CONFIG_DEFAULTS,
  stayPlanSettingSchema,
  DINING_STAY_PLAN_SETTING_DEFAULT,
  diningPlanSettingsSchema,
  diningPlanEntryBodySchema,
  diningPlanImportBodySchema,
  diningCalculateStaySchema,
  diningCalculateBodySchema,
  diningCreditCostByPeriodSchema,
  diningSeedRuleSchema,
  diningBudgetExportBodySchema,
} from './diningPlan.js';
export type {
  DiningPlanCode,
  DiningScenarioCode,
  DiningStayOptionCode,
  DiningMealPeriod,
  DiningOrderStyle,
  DiningBeverage,
  DiningStayType,
  DiningServiceType,
  DiningEntryKind,
  DiningPlaceholderKind,
  DiningMenuBasis,
  DiningVerdict,
  DiningUnavailableReason,
  DiningCoverage,
  DiningUncoveredReason,
  DiningRuleStatus,
  DiningRuleBasis,
  DiningStayPlanStatus,
  DiningStayChannel,
  DiningExportGroup,
  DiningConfig,
  StayPlanSetting,
  DiningPlanSettings,
  DiningPlanSettingsInput,
  DiningPlanEntryBody,
  DiningPlanImportBody,
  DiningCalculateBody,
  DiningCreditCostByPeriod,
  DiningSeedRule,
  DiningBudgetExportBody,
  DiningBudgetExportWarningCode,
  DiningBudgetExportLineDTO,
  DiningBudgetExportResultDTO,
  EnginePlanStay,
  DiningTripStayRecord,
  DiningPartyPersonDTO,
  DiningStayDTO,
  DiningEntryDTO,
  DiningSuggestionDTO,
  DiningMealLineDTO,
  CreditCount,
  DiningCreditSummaryDTO,
  DiningAgeGroupCostDTO,
  DiningPerPersonAmounts,
  DiningScenarioResultDTO,
  DiningPlanStayResultDTO,
  DiningCombinationAlternativeDTO,
  DiningResultWarningCode,
  DiningPlanResultDTO,
  DiningPlanDTO,
  DiningPlanImportResultDTO,
} from './diningPlan.js';

// Friend Food Ratings DTOs and schemas
export type {
  FriendFoodSort,
  FoodScopeKind,
  FriendDishRatingDTO,
  FriendFoodScopeDTO,
  FriendFoodRatingsPageDTO,
  FriendDishFriendRatingDTO,
  FriendDishSocialProofDTO,
  FriendFoodSocialProofResponseDTO,
} from './dto/FriendFoodRatings.js';

export { friendFoodRatingsQuerySchema } from './schemas/FriendFoodRatings.js';
export type { FriendFoodRatingsQuery } from './schemas/FriendFoodRatings.js';

// Shared money helpers
export {
  bpsOf,
  splitCentsEvenly,
} from './money.js';

// Menu DTO additions and validation schemas
export type {
  MenuGroupDTO,
  MenuItemDTO,
  MenuPriceEntry,
} from './dto/Menu.js';

export {
  menuPriceEntrySchema,
  menuDtoSchema,
} from './schemas/Menu.js';

// Menu pricing pure parsers and tier extractors
export {
  parseDollarAmounts,
  parseMenuPriceString,
  extractMenuPriceOffers,
  extractTierPriceSuggestions,
  isAlcoholGroupType,
  formatCentsAsDollarString,
  normalizeMenuName,
  normalizeTierName,
  computeMenuEstimatePerPerson,
  classifyMenuGroup,
  menuGroupItemCents,
} from './menuPricing.js';
export type {
  MenuGroupClass,
  MenuPriceOffer,
  MenuEstimatePerPerson,
} from './menuPricing.js';

// Trip Budget domain: constants, schemas, DTOs, helpers
export {
  BUDGET_LINE_LIMIT,
  BUDGET_ALLOCATIONS_PER_LINE_MAX,
  BUDGET_DISMISSED_LIMIT,
  BUDGET_MENU_ITEMS_PER_LINE_MAX,
  BUDGET_READ_MAX_STATEMENTS,
  BUDGET_DESCRIPTION_MAX,
  BUDGET_TOTAL_CAP_CENTS,
  BUDGET_DEFAULT_TAX_BPS,
  BUDGET_DEFAULT_DINING_TIP_BPS,
  BUDGET_TO_EXPENSE_CATEGORY,
  MENU_SHAPE_VERSION,
  ticketPriceRefSchema,
  llPriceRefSchema,
  menuPriceRefSchema,
  priceRefSchema,
  budgetAllocationInputSchema,
  budgetLineInputSchema,
  budgetLineReplaceSchema,
  budgetLineLinkBodySchema,
  dismissSuggestionBodySchema,
  travelerProfileInputSchema,
  budgetSettingsPatchSchema,
  priceQuoteRequestSchema,
  priceQuoteBodySchema,
  budgetSuggestionDtoSchema,
  formatCalendarDateAsOf,
  priceLabelText,
} from './tripBudget.js';
export type {
  TicketPriceRef,
  LlPriceRef,
  MenuPriceRef,
  PriceRef,
  BudgetAllocationInput,
  BudgetLineInput,
  BudgetLineReplace,
  BudgetLineLinkBody,
  DismissSuggestionBody,
  TravelerProfileInput,
  BudgetSettingsPatch,
  PriceQuoteRequest,
  PriceQuoteBody,
  PriceStampDTO,
  BudgetAllocationDTO,
  BudgetLineDTO,
  BudgetBucketDTO,
  SavingsPlanDTO,
  VsActualDTO,
  TravelerProfileDTO,
  BudgetSettingsDTO,
  BudgetDTO,
  BudgetSuggestionDraft,
  BudgetSuggestionDTO,
  PriceQuoteDTO,
} from './tripBudget.js';

// Unified experience logging (unified-experience-logging).
export {
  isDateWithinTrip,
  preselectTripId,
  reconcileDraft,
  ridingWithCandidates,
  ridingWithLabel,
  offersDishPrompt,
  buildLogSubmission,
  formatLogToast,
} from './unifiedLogging.js';
export type {
  LogTripRef,
  LogDraft,
  DraftHint,
  LogSubmission,
} from './unifiedLogging.js';

// Unified dining & dish logging (unified-dining-logging).
export {
  hasVisitOnDate,
  groupDishesByVisitDate,
} from './diningLogging.js';
export type { InlineDishDraft } from './diningLogging.js';

// Hidden Mickeys (hidden-mickeys)
export {
  MICKEY_ZONES,
  MICKEY_DIFFICULTIES,
  MICKEY_STATUSES,
  MICKEY_SOURCES,
  MICKEY_CONFIDENCE_LABELS,
  MICKEY_REPORT_REASONS,
  MICKEY_REPORT_STATUSES,
  MICKEY_SCOPES,
  MICKEY_FOUND_FILTERS,
  MICKEY_AREA_TYPES,
  MICKEY_HINT_LEVELS,
  MICKEY_CLUE1_MIN,
  MICKEY_CLUE1_MAX,
  MICKEY_CLUE2_MIN,
  MICKEY_CLUE2_MAX,
  MICKEY_REVEAL_MIN,
  MICKEY_REVEAL_MAX,
  MICKEY_NOTE_MAX,
  MICKEY_REVIEW_NOTE_MAX,
  MICKEY_LIST_DEFAULT_LIMIT,
  MICKEY_LIST_MAX_LIMIT,
  MICKEY_SEARCH_MIN,
  MICKEY_SEARCH_MAX,
  MICKEY_PHOTO_URL_MAX,
  MICKEY_REPORT_REASON_LABELS,
} from './constants/mickeys.js';
export type {
  MickeyZone,
  MickeyDifficulty,
  MickeyStatus,
  MickeySource,
  MickeyConfidenceLabel,
  MickeyReportReason,
  MickeyReportStatus,
  MickeyScope,
  MickeyFoundFilter,
  MickeyAreaType,
  MickeyHintLevel,
} from './constants/mickeys.js';

export type {
  MickeyListItemDTO,
  MickeyDetailDTO,
  MickeyProgressDTO,
  MickeyListPageDTO,
  MickeySummaryDTO,
  MickeySubmissionDTO,
  FriendMickeyFindDTO,
  FriendMickeyFindsPageDTO,
  TripMickeysDTO,
  MickeyClientConfigDTO,
} from './dto/index.js';

export {
  mickeyListQuerySchema,
  mickeyHintBodySchema,
  mickeyFindBodySchema,
  mickeyVoteBodySchema,
  mickeyReportBodySchema,
  mickeySubmissionBodySchema,
  seedMickeyEntrySchema,
  aliasFileEntrySchema,
} from './schemas/index.js';
export type {
  MickeyListQuery,
  MickeyHintBody,
  MickeyFindBody,
  MickeyVoteBody,
  MickeyReportBody,
  MickeySubmissionBody,
  SeedMickeyEntry,
  AliasFileEntry,
} from './schemas/index.js';

// In-app feedback (.kiro/specs/in-app-feedback)
export {
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  FEEDBACK_PLATFORMS,
  FEEDBACK_MESSAGE_MAX,
  FEEDBACK_DEVICE_FIELD_MAX,
  feedbackDeviceSchema,
  feedbackSubmitInputSchema,
} from './feedback.js';
export type {
  FeedbackKind,
  FeedbackStatus,
  FeedbackPlatform,
  FeedbackDevice,
  FeedbackSubmitInput,
  FeedbackSubmitResponse,
} from './feedback.js';

// First-run onboarding (.kiro/specs/first-run-onboarding)
export {
  ONBOARDING_INTENTS,
  ONBOARDING_PARKS,
  QUICK_COMPLETIONS_MIN,
  QUICK_COMPLETIONS_MAX,
} from './constants/onboarding.js';
export type {
  OnboardingIntent,
  OnboardingPark,
  StarterChecklistDTO,
  OnboardingStateDTO,
  QuickCompletionsResponseDTO,
} from './dto/index.js';
export {
  onboardingIntentSchema,
  onboardingParkSchema,
  onboardingPatchSchema,
  quickCompletionsInputSchema,
} from './schemas/index.js';
export type {
  OnboardingPatchInput,
  QuickCompletionsInput,
} from './schemas/index.js';

// Leaderboards (.kiro/specs/leaderboards)
export {
  FRIENDS_LEADERBOARD_METRICS,
  LEADERBOARD_SCOPES,
  COMMUNITY_LEADERBOARD_KINDS,
  COMMUNITY_LEADERBOARD_DEFAULT_LIMIT,
  COMMUNITY_LEADERBOARD_MAX_LIMIT,
  COMMUNITY_LEADERBOARD_MIN_RATINGS,
  COMMUNITY_DISH_MIN_RATERS,
} from './constants/leaderboards.js';
export type {
  FriendsLeaderboardMetric,
  LeaderboardScope,
  CommunityLeaderboardKind,
  CommunityExperienceCategoryFilter,
  FriendsLeaderboardEntryDTO,
  FriendsLeaderboardResponseDTO,
  CommunityExperienceEntryDTO,
  CommunityExperiencesResponseDTO,
  CommunityDishEntryDTO,
  CommunityDishesResponseDTO,
} from './dto/index.js';
export {
  friendsLeaderboardMetricSchema,
  leaderboardScopeSchema,
  communityLeaderboardKindSchema,
  communityExperienceCategoryFilterSchema,
  friendsLeaderboardQuerySchema,
  communityExperiencesQuerySchema,
  communityDishesQuerySchema,
  pinTierCountsSchema,
  friendsLeaderboardEntrySchema,
  friendsLeaderboardResponseSchema,
  communityExperienceEntrySchema,
  communityExperiencesResponseSchema,
  communityDishEntrySchema,
  communityDishesResponseSchema,
} from './schemas/index.js';
export type {
  FriendsLeaderboardQuery,
  CommunityExperiencesQuery,
  CommunityDishesQuery,
} from './schemas/index.js';




