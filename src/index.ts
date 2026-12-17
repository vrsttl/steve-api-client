/** Package name, as published to GitHub Packages. */
export const PACKAGE_NAME = '@vrsttl/steve-api-client'

export {
  STEVE_DEFAULT_MAX_PAGES,
  STEVE_ENVIRONMENTS,
  STEVE_FILTER_CHUNK_SIZE,
  STEVE_PAGE_SIZE_MAX,
  chunkUnique,
  createSteveClient,
  steveQuerySerializer,
  type ItemOf,
  type PageRequest,
  type PageResult,
  type PaginateOptions,
  type SteveClient,
  type SteveClientOptions,
  type SteveDelivery,
  type SteveOrder,
  type StevePaths,
  type SteveProduct,
  type SteveSchemas,
  type SteveStock,
} from './client.js'
export {
  SteveAuthError,
  SteveError,
  SteveTransientError,
  SteveValidationError,
  classifySteveError,
  isTransient,
  withoutSteveBody,
  type ClassifiedError,
  type ClassifyContext,
  type SteveAuthErrorOpts,
  type SteveTransientErrorOpts,
  type SteveValidationErrorOpts,
  type SteveValidationReason,
} from './errors.js'
export {
  createTransport,
  isNonRetryable4xx,
  parseRetryAfter,
  type FetchLike,
  type SteveLogger,
  type SteveTransport,
  type TransportOptions,
} from './transport.js'
export { createMemoryTokenStore, type StoredToken, type TokenStore } from './token-store.js'
export {
  STEVE_ADDRESS_LIMITS,
  assertMaxLength,
  fitStreetLine,
  isHouseNumberToken,
  normalizeStreetLine,
  type FittedStreet,
} from './address-normalizer.js'
export { matchOperation } from './endpoints.js'
export { STEVE_OPERATIONS, type SteveEnv, type SteveOperation } from './generated/operations.js'
export type { components, operations, paths } from './generated/schema.js'
export type {
  components as SandboxComponents,
  operations as SandboxOperations,
  paths as SandboxPaths,
} from './generated/schema.sandbox.js'
