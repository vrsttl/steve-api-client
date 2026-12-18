/**
 * Steve error taxonomy.
 *
 *  - SteveTransientError: retried internally; surfaces only after the attempts
 *    are used up (or at once for a non-retryable status, see transport.ts).
 *  - SteveValidationError: permanent. Carries a stable `reason` so callers can
 *    branch on it without parsing messages.
 *  - SteveAuthError: permanent for the current call (the single forced token
 *    refresh already happened, or the token endpoint rejected the credentials).
 */

export type SteveValidationReason =
  | 'missing_sku'
  | 'invalid_quantity'
  | 'missing_phone'
  | 'missing_address'
  | 'address_unmappable'
  | 'unmapped_shipping_option'
  | 'unmapped_locale'
  | 'empty_order'
  | 'steve_4xx'
  | 'already_cancelled'
  | 'already_forwarded'
  | 'not_found'
  | 'invalid_parcel'
  | 'invalid_page_size'
  // A cancel 409 whose body code is ORDER_NOT_CANCELABLE (already shipped),
  // INBOUND_DELIVERY_NOT_CANCELABLE or ORDER_CANCELLATION_ALREADY_EXISTS
  // (awaiting manual approval) is NOT an idempotent success; callers must not
  // treat the order or inbound delivery as cancelled.
  | 'not_cancelable'
  | 'cancellation_pending'
  // AMBIGUOUS_INBOUND_DELIVERY: the number matches several inbound deliveries,
  // so Steve changed none of them.
  | 'ambiguous_reference'
  // The API answered 3xx. API calls never follow a redirect: the bearer token
  // must not reach another URL.
  | 'unexpected_redirect'

export class SteveError extends Error {
  /** Stable string code so log and alert queries do not depend on message text. */
  readonly steveErrorCode: string

  constructor(message: string, steveErrorCode: string) {
    super(message)
    this.name = 'SteveError'
    this.steveErrorCode = steveErrorCode
  }
}

export interface SteveTransientErrorOpts {
  httpStatus?: number
  attempts: number
  cause?: unknown
  /** Server-directed retry window (ms) parsed from `Retry-After`. */
  retryAfterMs?: number
  /**
   * A non-idempotent write was stopped after Steve may have applied it
   * (timeout, network error, 5xx). Check Steve before retrying it.
   */
  outcomeUnknown?: boolean
}

export class SteveTransientError extends SteveError {
  readonly httpStatus?: number
  readonly attempts: number
  override readonly cause?: unknown
  readonly retryAfterMs?: number
  readonly outcomeUnknown: boolean

  constructor(message: string, opts: SteveTransientErrorOpts) {
    super(message, 'steve_transient')
    this.name = 'SteveTransientError'
    this.httpStatus = opts.httpStatus
    this.attempts = opts.attempts
    this.cause = opts.cause
    this.retryAfterMs = opts.retryAfterMs
    this.outcomeUnknown = opts.outcomeUnknown ?? false
  }
}

export interface SteveValidationErrorOpts {
  reason: SteveValidationReason
  details?: Record<string, unknown>
  httpStatus?: number
  steveResponseBody?: unknown
  /** Spec operationId (or endpoint label) of the call that Steve rejected. */
  op?: string
}

export class SteveValidationError extends SteveError {
  readonly reason: SteveValidationReason
  readonly details?: Record<string, unknown>
  readonly httpStatus?: number
  readonly steveResponseBody?: unknown
  readonly op?: string

  constructor(message: string, opts: SteveValidationErrorOpts) {
    super(message, `steve_validation:${opts.reason}`)
    this.name = 'SteveValidationError'
    this.reason = opts.reason
    this.details = opts.details
    this.httpStatus = opts.httpStatus
    this.steveResponseBody = opts.steveResponseBody
    this.op = opts.op
  }
}

export interface SteveAuthErrorOpts {
  httpStatus: number
  attemptedRefresh: boolean
}

export class SteveAuthError extends SteveError {
  readonly httpStatus: number
  readonly attemptedRefresh: boolean

  constructor(message: string, opts: SteveAuthErrorOpts) {
    super(message, 'steve_auth')
    this.name = 'SteveAuthError'
    this.httpStatus = opts.httpStatus
    this.attemptedRefresh = opts.attemptedRefresh
  }
}

/**
 * Steve echoes rejected values (a street, a name) in its error body, and the
 * transport embeds that body in the error message. Error trackers do not scrub
 * exception values, so loggers get a copy that keeps the name, error code,
 * HTTP status, op and stack frames but not the body. Callers still receive
 * (and may rethrow) the original error.
 */
export function withoutSteveBody(err: unknown): unknown {
  if (!(err instanceof SteveValidationError) || err.steveResponseBody === undefined) {
    return err
  }
  const op = err.op ? `, ${err.op}` : ''
  const safe = new Error(`Steve rejected the request (${err.steveErrorCode}, HTTP ${err.httpStatus}${op})`)
  safe.name = err.name
  safe.stack = [
    `${safe.name}: ${safe.message}`,
    // Skip the header lines (name + message, which embeds the body) before
    // keeping frames: a body line can itself start with "at ".
    ...String(err.stack ?? '')
      .split('\n')
      .slice(err.message.split('\n').length)
      .filter((line) => line.trimStart().startsWith('at ')),
  ].join('\n')
  return safe
}

export interface ClassifiedError {
  kind: 'transient' | 'validation' | 'auth'
  error: SteveTransientError | SteveValidationError | SteveAuthError
}

export interface ClassifyContext {
  httpStatus?: number
  attempts?: number
  attemptedRefresh?: boolean
}

const TRANSIENT_HTTP_STATUSES = new Set([408, 429, 500, 502, 503, 504])
const TRANSIENT_NETWORK_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ECONNREFUSED'])

/** Type guard: only a SteveTransientError is worth retrying at a higher level. */
export function isTransient(err: unknown): err is SteveTransientError {
  return err instanceof SteveTransientError
}

/**
 * Map an unknown thrown value (HTTP context optional) to a typed Steve error.
 * Existing Steve errors pass through unchanged.
 */
export function classifySteveError(err: unknown, ctx: ClassifyContext): ClassifiedError {
  if (err instanceof SteveTransientError) return { kind: 'transient', error: err }
  if (err instanceof SteveValidationError) return { kind: 'validation', error: err }
  if (err instanceof SteveAuthError) return { kind: 'auth', error: err }

  const status = ctx.httpStatus
  const attempts = ctx.attempts ?? 0

  if (status === 401 && ctx.attemptedRefresh === true) {
    return {
      kind: 'auth',
      error: new SteveAuthError(messageOf(err, 'auth_failure'), { httpStatus: status, attemptedRefresh: true }),
    }
  }

  if (typeof status === 'number') {
    if (TRANSIENT_HTTP_STATUSES.has(status)) {
      return {
        kind: 'transient',
        error: new SteveTransientError(messageOf(err, 'transient'), { httpStatus: status, attempts, cause: err }),
      }
    }
    if (status >= 400 && status < 500) {
      return {
        kind: 'validation',
        error: new SteveValidationError(messageOf(err, 'steve_4xx'), { reason: 'steve_4xx', httpStatus: status }),
      }
    }
  }

  const code = (err as { code?: unknown } | null)?.code
  const name = (err as { name?: unknown } | null)?.name
  if ((typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) || name === 'AbortError') {
    return { kind: 'transient', error: new SteveTransientError(messageOf(err, 'network'), { attempts, cause: err }) }
  }

  // Unknown errors default to transient; the bounded retry loop prevents hot loops.
  return { kind: 'transient', error: new SteveTransientError(messageOf(err, 'unknown'), { attempts, cause: err }) }
}

function messageOf(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback
}
