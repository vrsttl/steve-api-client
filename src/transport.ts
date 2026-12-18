/**
 * Fetch-level transport for the Steve Fulfillment API: OAuth2 client
 * credentials, timeouts, retries and error typing. Runtime-neutral (fetch,
 * Request, Response, AbortController, crypto only), so it runs in Node 22 and
 * Cloudflare Workers.
 *
 * Budget rules (niceshops caps API calls per 14 days):
 *  - 4xx is never retried (408 included); 5xx, 429 and network errors are,
 *    with exponential backoff, jitter and `Retry-After` as a floor.
 *  - A write outside RETRY_SAFE_WRITES is retried only after a 429 or 503
 *    with Retry-After; any other failure stops it with `outcomeUnknown`.
 *  - A 401 forces exactly one token refresh; the retry with the new token
 *    does not use up one of the `maxAttempts`.
 *  - Every HTTP attempt (token calls and retries included) is counted per
 *    "METHOD /spec/template", readable via `requestCounts()`.
 */

import { endpointLabel, isRetrySafe, matchOperation, NOT_FOUND_AS_EMPTY, pathBelow } from './endpoints.js'
import {
  SteveAuthError,
  SteveTransientError,
  SteveValidationError,
  classifySteveError,
  withoutSteveBody,
  type SteveValidationReason,
} from './errors.js'
import type { SteveEnv } from './generated/operations.js'
import { createMemoryTokenStore, type StoredToken, type TokenStore } from './token-store.js'

export interface SteveLogger {
  debug?(event: string, fields?: Record<string, unknown>): void
  info?(event: string, fields?: Record<string, unknown>): void
  warn?(event: string, fields?: Record<string, unknown>): void
  error?(event: string, error: unknown, fields?: Record<string, unknown>): void
}

export type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

export interface TransportOptions {
  env: SteveEnv
  baseUrl: string
  tokenUrl: string
  clientId: string
  clientSecret: string
  tokenStore?: TokenStore
  /**
   * Longest wait for one token store get, set or delete. A slower call counts
   * as a store failure (logged, treated as a miss). Default 2 000 ms.
   */
  tokenStoreTimeoutMs?: number
  logger?: SteveLogger
  /** Defaults to globalThis.fetch. */
  fetch?: FetchLike
  /** Per-attempt timeout. Default 15 000 ms. */
  timeoutMs?: number
  /** Total attempts including the first. Default 3. */
  maxAttempts?: number
  /** First backoff window. Default 250 ms, doubled per attempt. */
  initialBackoffMs?: number
  /** Returns a number in [0, 1). Defaults to crypto.getRandomValues. */
  jitter?: () => number
  /**
   * Longest Retry-After the transport waits for. A longer one ends the call at
   * once with a SteveTransientError carrying `retryAfterMs`. Default 60 000 ms.
   */
  maxRetryAfterMs?: number
  /** Waits between attempts; should reject when `signal` aborts. Defaults to setTimeout. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
}

export interface SteveTransport {
  /** fetch-compatible entry point (used as openapi-fetch's `fetch`). */
  fetch(request: Request): Promise<Response>
  getAccessToken(): Promise<string>
  /** HTTP attempts per "METHOD /template" since creation, as a copy. */
  requestCounts(): Record<string, number>
}

/** Refresh the token this long before it expires. */
const TOKEN_REFRESH_MARGIN_MS = 60_000
const DEFAULT_TOKEN_LIFETIME_S = 3600

type ErrorAction =
  | { action: 'refresh' }
  | { action: 'reject'; error: SteveAuthError }
  | { action: 'retry'; error: SteveTransientError }
  | { action: 'throw'; error: unknown }

interface DecideContext {
  attemptedRefresh: boolean
  attempt: number
  callerSignal: AbortSignal
  /** GET/HEAD, or a write in RETRY_SAFE_WRITES. */
  retrySafe: boolean
  op: string
}

const noop = (): void => {}

/**
 * Error kind for log fields. Adapter and fetch messages are never logged: a
 * token store or a custom fetch may put a token or the secret into them.
 */
function errorKind(err: unknown): string {
  return err instanceof Error ? err.name : typeof err
}

/**
 * Reads `body` to the end. An abort of `signal` cancels the stream, so a body
 * from an adapter that ignores the signal is not kept open or buffered.
 */
async function readBody(body: ReadableStream<Uint8Array>, signal: AbortSignal): Promise<ArrayBuffer> {
  const reader = body.getReader()
  const onAbort = () => {
    reader.cancel(signal.reason).catch(noop)
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    signal.throwIfAborted()
    const chunks: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      // A cancel on abort ends the read as done; the attempt still failed.
      signal.throwIfAborted()
      if (done) break
      chunks.push(value)
      size += value.byteLength
    }
    const out = new Uint8Array(size)
    let offset = 0
    for (const chunk of chunks) {
      out.set(chunk, offset)
      offset += chunk.byteLength
    }
    return out.buffer
  } catch (err) {
    // Also covers a signal that aborted before the listener was added.
    reader.cancel(err).catch(noop)
    throw err
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * Settles with `promise`, or rejects with the abort reason as soon as `signal`
 * aborts (also when it aborted while `promise` was being created). The
 * underlying promise keeps running for its other waiters.
 */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    // Nobody waits on it here any more; its outcome must not surface as unhandled.
    promise.catch(noop)
    return Promise.reject(signal.reason)
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

function randomUnit(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason)
      return
    }
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Credentials are validated, never altered: a trailing slash can be part of a secret. */
function requireText(value: string, name: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`[steve-api-client] Missing required option ${name}`)
  }
  return value
}

/** Serialized like Request.url (lowercase host, no default port), without a trailing slash. */
function normalizeUrl(value: string, name: string): string {
  const text = requireText(value, name)
  try {
    return new URL(text).href.replace(/\/$/, '')
  } catch {
    // The value is not echoed: a URL can carry credentials in its userinfo.
    throw new Error(`[steve-api-client] ${name} is not a valid URL`)
  }
}

/** tokenUrl is already a valid, normalized URL here. */
function assertTokenUrl(tokenUrl: string): void {
  const pathname = new URL(tokenUrl).pathname
  if (pathname === '/' || pathname === '') {
    throw new Error(
      '[steve-api-client] tokenUrl has no path; expected the full token endpoint (.../oauth/token)',
    )
  }
}

function validateNumbers(
  maxAttempts: number,
  timeoutMs: number,
  initialBackoffMs: number,
  maxRetryAfterMs: number,
  tokenStoreTimeoutMs: number,
): void {
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1) {
    throw new Error('[steve-api-client] maxAttempts must be a positive integer')
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('[steve-api-client] timeoutMs must be a finite number > 0')
  }
  if (!Number.isFinite(initialBackoffMs) || initialBackoffMs < 0) {
    throw new Error('[steve-api-client] initialBackoffMs must be a finite number >= 0')
  }
  if (!Number.isFinite(maxRetryAfterMs) || maxRetryAfterMs < 0) {
    throw new Error('[steve-api-client] maxRetryAfterMs must be a finite number >= 0')
  }
  if (!Number.isFinite(tokenStoreTimeoutMs) || tokenStoreTimeoutMs <= 0) {
    throw new Error('[steve-api-client] tokenStoreTimeoutMs must be a finite number > 0')
  }
}

export function createTransport(options: TransportOptions): SteveTransport {
  const baseUrl = normalizeUrl(options.baseUrl, 'baseUrl')
  const tokenUrl = normalizeUrl(options.tokenUrl, 'tokenUrl')
  const clientId = requireText(options.clientId, 'clientId')
  const clientSecret = requireText(options.clientSecret, 'clientSecret')
  assertTokenUrl(tokenUrl)
  const maxAttempts = options.maxAttempts ?? 3
  const timeoutMs = options.timeoutMs ?? 15_000
  const initialBackoffMs = options.initialBackoffMs ?? 250
  const maxRetryAfterMs = options.maxRetryAfterMs ?? 60_000
  const tokenStoreTimeoutMs = options.tokenStoreTimeoutMs ?? 2_000
  validateNumbers(maxAttempts, timeoutMs, initialBackoffMs, maxRetryAfterMs, tokenStoreTimeoutMs)

  const doFetch: FetchLike = options.fetch ?? ((input, init) => globalThis.fetch(input, init))
  const jitter = options.jitter ?? randomUnit
  const sleep = options.sleep ?? defaultSleep
  const store = options.tokenStore ?? createMemoryTokenStore()
  // Clients share a stored token only when env, client id and token endpoint all match.
  const storeKey = `${options.env}:${clientId}@${tokenUrl}`
  const log = {
    debug: options.logger?.debug?.bind(options.logger) ?? noop,
    info: options.logger?.info?.bind(options.logger) ?? noop,
    warn: options.logger?.warn?.bind(options.logger) ?? noop,
    error: options.logger?.error?.bind(options.logger) ?? noop,
  }
  const counts = new Map<string, number>()
  let inFlightToken: Promise<string> | null = null
  /** Last token this transport acquired; serves requests when the store fails. */
  let localToken: StoredToken | undefined
  /**
   * Tokens Steve answered 401 to; never served again, even by a store that
   * cannot drop them. Entries are kept for one default token lifetime.
   */
  const rejected = new Map<string, number>()

  /**
   * One HTTP attempt. The timeout also covers reading the body: it is buffered
   * before the timer is cleared, so a server that stalls after the headers is
   * aborted and retried like any other timeout.
   */
  async function timedFetch(url: string, init: RequestInit, callerSignal?: AbortSignal): Promise<Response> {
    const label = endpointLabel(String(init.method), url, baseUrl, tokenUrl)
    counts.set(label, (counts.get(label) ?? 0) + 1)
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), timeoutMs)
    const signal = callerSignal ? AbortSignal.any([callerSignal, ac.signal]) : ac.signal
    try {
      const res = await doFetch(url, { ...init, signal })
      if (res.body === null) return res
      if (url === tokenUrl && res.status >= 300 && res.status < 400) {
        // Only the status of a token redirect is used: drop its body unread.
        res.body.cancel().catch(noop)
        return new Response(null, { status: res.status, statusText: res.statusText, headers: res.headers })
      }
      // A 3xx is classified by its status alone: a body that fails or stalls
      // must not turn it into a retried network error. The read is bounded by
      // the attempt signal, so an adapter that ignores it cannot hang the call.
      const redirect = res.status >= 300 && res.status < 400
      const read = readBody(res.body, signal)
      const body = redirect ? await read.catch(() => null) : await read
      const headers = new Headers(res.headers)
      // The buffered body is already decoded; the wire length and encoding no longer apply.
      headers.delete('content-encoding')
      headers.delete('content-length')
      return new Response(body, { status: res.status, statusText: res.statusText, headers })
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Token store calls never fail or stall a request: a failure, or a call
   * slower than tokenStoreTimeoutMs, is logged and treated as a miss. A call
   * that times out keeps running in the store; its outcome is ignored.
   */
  async function storeOp<T>(operation: 'get' | 'set' | 'delete', run: () => T | Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        const err = new Error(`token store ${operation} timed out`)
        err.name = 'TimeoutError'
        reject(err)
      }, tokenStoreTimeoutMs)
    })
    try {
      // The executor calls run() at once; a synchronous throw becomes a rejection.
      return await Promise.race([new Promise<T>((resolve) => resolve(run())), timeout])
    } catch (err) {
      log.warn('steve.token.store_failed', { operation, error: errorKind(err) })
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Waits before the next attempt. A Retry-After above maxRetryAfterMs ends the
   * call instead (the caller can schedule its own retry from `retryAfterMs`);
   * a caller abort ends the wait and the call.
   */
  async function backoff(attempt: number, lastErr: SteveTransientError, signal?: AbortSignal): Promise<void> {
    const retryAfterMs = lastErr.retryAfterMs ?? 0
    if (retryAfterMs > maxRetryAfterMs) throw giveUp(lastErr, attempt + 1)
    const base = initialBackoffMs * 2 ** attempt
    const jittered = base * (0.8 + jitter() * 0.4)
    const wait = Math.max(jittered, retryAfterMs)
    if (wait > 0) await sleep(wait, signal)
    signal?.throwIfAborted()
  }

  function giveUp(lastErr: SteveTransientError, attempts: number): SteveTransientError {
    return new SteveTransientError(lastErr.message, {
      httpStatus: lastErr.httpStatus,
      attempts,
      cause: lastErr.cause,
      retryAfterMs: lastErr.retryAfterMs,
    })
  }

  // ---------------------------------------------------------------------------
  // OAuth token
  // ---------------------------------------------------------------------------

  function usable(token: StoredToken | undefined): token is StoredToken {
    return (
      token !== undefined &&
      !rejected.has(token.accessToken) &&
      Date.now() < token.expiresAt - TOKEN_REFRESH_MARGIN_MS
    )
  }

  /** A valid token from the store, else this transport's own copy, else a fresh one. */
  async function getAccessToken(): Promise<string> {
    const stored = await storeOp('get', () => store.get(storeKey))
    const cached = usable(stored) ? stored : usable(localToken) ? localToken : undefined
    if (cached) {
      log.debug('steve.token.cache_hit')
      return cached.accessToken
    }
    const token = await sharedTokenRequest()
    // A 401 can reject the token while its acquisition is still storing it:
    // never hand that token out, ask for a new one instead (once).
    return rejected.has(token) ? sharedTokenRequest() : token
  }

  /** One token request at a time; concurrent callers join it. */
  function sharedTokenRequest(): Promise<string> {
    inFlightToken ??= fetchToken().finally(() => {
      inFlightToken = null
    })
    return inFlightToken
  }

  async function fetchToken(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: clientId,
      client_secret: clientSecret,
    }).toString()
    let lastErr!: SteveTransientError
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        log.info('steve.token.start', { attempt })
        const res = await timedFetch(tokenUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body,
          // The body carries the client secret: never replay it to a redirect
          // target. 'manual' surfaces the 3xx, which classifyTokenFailure rejects.
          redirect: 'manual',
        })
        if (res.ok) return await storeTokenResponse(res)
        lastErr = await classifyTokenFailure(res, attempt)
      } catch (err) {
        if (err instanceof SteveAuthError) throw err
        if (err instanceof SteveTransientError) {
          // A non-retryable 408 from classifyTokenFailure.
          throw err
        }
        lastErr = classifySteveError(err, { attempts: attempt + 1 }).error as SteveTransientError
        log.warn('steve.token.transient_error', { attempt, error: errorKind(err) })
      }
      if (attempt < maxAttempts - 1) await backoff(attempt, lastErr)
    }
    throw giveUp(lastErr, maxAttempts)
  }

  async function storeTokenResponse(res: Response): Promise<string> {
    const json = (await res.json()) as { access_token?: unknown; expires_in?: unknown }
    if (typeof json.access_token !== 'string') {
      throw new SteveAuthError('Steve auth response missing access_token', {
        httpStatus: res.status,
        attemptedRefresh: false,
      })
    }
    const expiresIn = typeof json.expires_in === 'number' ? json.expires_in : DEFAULT_TOKEN_LIFETIME_S
    const token = { accessToken: json.access_token, expiresAt: Date.now() + expiresIn * 1000 }
    localToken = token
    await storeOp('set', () => store.set(storeKey, token))
    log.info('steve.token.acquired', { expiresIn })
    return token.accessToken
  }

  /**
   * Forget a token Steve rejected, but only where it is still the current
   * one: a late 401 must not delete a token that a newer refresh stored.
   */
  async function dropRejectedToken(token: string): Promise<void> {
    const now = Date.now()
    for (const [value, expiresAt] of rejected) if (expiresAt <= now) rejected.delete(value)
    rejected.set(token, now + DEFAULT_TOKEN_LIFETIME_S * 1000)
    const stored = await storeOp('get', () => store.get(storeKey))
    if (localToken?.accessToken === token) localToken = undefined
    if (stored?.accessToken === token) await storeOp('delete', () => store.delete(storeKey))
  }

  /**
   * Throws SteveAuthError for a redirect or a permanent 4xx, throws a
   * non-retryable SteveTransientError for 408, returns a retryable
   * SteveTransientError for 5xx and 429.
   */
  async function classifyTokenFailure(res: Response, attempt: number): Promise<SteveTransientError> {
    const status = res.status
    if (status >= 300 && status < 400) {
      throw new SteveAuthError(`Steve auth endpoint redirected (${status}); set tokenUrl to the final token URL`, {
        httpStatus: status,
        attemptedRefresh: false,
      })
    }
    // Response bodies stay out of these errors: a proxy can echo the posted client secret.
    if (status === 404) {
      throw new SteveAuthError(
        'Steve auth endpoint returned 404: check that tokenUrl is the full token path ' +
          '(e.g. .../oauth/token), not the base URL',
        { httpStatus: status, attemptedRefresh: false },
      )
    }
    if (status === 408) {
      throw new SteveTransientError('Steve auth 408', { httpStatus: status, attempts: attempt + 1 })
    }
    if (status >= 400 && status < 500 && status !== 429) {
      const code = await oauthErrorCode(res, [clientId, clientSecret])
      throw new SteveAuthError(`Steve auth rejected: ${status}${code ? ` ${code}` : ''}`, {
        httpStatus: status,
        attemptedRefresh: false,
      })
    }
    const retryAfterMs = parseRetryAfter(res)
    log.warn('steve.token.transient_error', { attempt, status, retryAfterMs })
    return new SteveTransientError(`Steve auth ${status}`, { httpStatus: status, attempts: attempt + 1, retryAfterMs })
  }

  // ---------------------------------------------------------------------------
  // API requests
  // ---------------------------------------------------------------------------

  async function fetchApi(request: Request): Promise<Response> {
    const url = request.url
    const method = request.method
    const path = pathBelow(url, baseUrl)
    if (path === undefined) {
      const target = new URL(url)
      throw new Error(
        `[steve-api-client] refusing to send credentials outside the API base URL (${target.origin}${target.pathname})`,
      )
    }
    const operation = matchOperation(method, path)
    const op = operation?.operationId ?? endpointLabel(method, url, baseUrl, tokenUrl)
    const retrySafe = isRetrySafe(method, op)
    const body = request.body ? await request.arrayBuffer() : undefined
    const headers = new Headers(request.headers)
    if (!headers.has('accept')) headers.set('accept', 'application/json')

    let lastErr!: SteveTransientError
    let attemptedRefresh = false
    let attempt = 0
    while (attempt < maxAttempts) {
      // Outside the try: a SteveAuthError from the token endpoint is permanent
      // and must not go through the refresh-once path below. A caller abort
      // ends the wait; the shared token request keeps running for others.
      request.signal.throwIfAborted()
      const token = await untilAborted(getAccessToken(), request.signal)
      headers.set('authorization', `Bearer ${token}`)
      try {
        log.debug('steve.request.start', { op, attempt })
        // Never follow a redirect: the bearer token must not leave the API base URL.
        // 'manual' returns the 3xx itself in Node (undici) and in Workers.
        const res = await timedFetch(url, { method, headers, body, redirect: 'manual' }, request.signal)
        if (res.ok) return res
        if (res.status === 404 && NOT_FOUND_AS_EMPTY.has(op)) {
          log.debug('steve.request.not_found_empty', { op })
          return res
        }
        return await throwForResponse(res, op)
      } catch (err) {
        const decision = decide(err, { attemptedRefresh, attempt, callerSignal: request.signal, retrySafe, op })
        if (decision.action === 'throw') throw decision.error
        if (decision.action === 'reject') {
          // The refreshed token got a 401 too: never serve it again. It is
          // marked rejected at once; the store cleanup is not waited for.
          void dropRejectedToken(token)
          throw decision.error
        }
        if (decision.action === 'refresh') {
          // The one refreshed retry runs outside the attempt budget, so a 401
          // on the last attempt still gets it. A second 401 throws in decide().
          attemptedRefresh = true
          await untilAborted(dropRejectedToken(token), request.signal)
          log.warn('steve.request.refreshing_token', { op, attempt })
          continue
        }
        lastErr = decision.error
      }
      if (attempt < maxAttempts - 1) await backoff(attempt, lastErr, request.signal)
      attempt++
    }
    throw giveUp(lastErr, maxAttempts)
  }

  function decide(err: unknown, ctx: DecideContext): ErrorAction {
    const { attemptedRefresh, attempt, callerSignal, retrySafe, op } = ctx
    if (err instanceof SteveValidationError) {
      const fields = { reason: err.reason, httpStatus: err.httpStatus, attempts: attempt + 1 }
      if (isConfirmedIdempotentConflict(err)) {
        log.warn('steve.request.idempotent_conflict', fields)
      } else {
        log.error('steve.request.permanent_error', withoutSteveBody(err), {
          ...fields,
          steveErrorCode: err.steveErrorCode,
          op: err.op,
        })
      }
      return { action: 'throw', error: err }
    }
    if (err instanceof SteveAuthError) {
      if (!attemptedRefresh) return { action: 'refresh' }
      return {
        action: 'reject',
        error: new SteveAuthError(err.message, { httpStatus: err.httpStatus, attemptedRefresh: true }),
      }
    }
    if (err instanceof SteveTransientError) {
      if (isNonRetryable4xx(err.httpStatus)) {
        log.warn('steve.request.non_retryable_4xx', { attempt, httpStatus: err.httpStatus })
        return {
          action: 'throw',
          error: new SteveTransientError(err.message, {
            httpStatus: err.httpStatus,
            attempts: attempt + 1,
            retryAfterMs: err.retryAfterMs,
          }),
        }
      }
      // A 429 or 503 with Retry-After means Steve did not process the request.
      const notProcessed = err.retryAfterMs !== undefined && (err.httpStatus === 429 || err.httpStatus === 503)
      if (!retrySafe && !notProcessed) {
        // A 429 is a rejection, not a possible write; a 5xx may have been applied.
        const outcomeUnknown = err.httpStatus !== 429
        const event = outcomeUnknown ? 'steve.request.write_outcome_unknown' : 'steve.request.write_not_retried'
        log.warn(event, { op, attempt, httpStatus: err.httpStatus })
        return {
          action: 'throw',
          error: new SteveTransientError(err.message, {
            httpStatus: err.httpStatus,
            attempts: attempt + 1,
            retryAfterMs: err.retryAfterMs,
            outcomeUnknown,
          }),
        }
      }
      log.warn('steve.request.transient_error', { attempt, httpStatus: err.httpStatus, retryAfterMs: err.retryAfterMs })
      return { action: 'retry', error: err }
    }
    // Network failure or abort. A caller abort is final; our own timeout is not.
    if (callerSignal.aborted) return { action: 'throw', error: err }
    const transient = classifySteveError(err, { attempts: attempt + 1 }).error as SteveTransientError
    if (!retrySafe) {
      // The request may have reached Steve before the connection failed or timed out.
      log.warn('steve.request.write_outcome_unknown', { op, attempt, error: errorKind(err) })
      return {
        action: 'throw',
        error: new SteveTransientError(transient.message, { attempts: attempt + 1, cause: err, outcomeUnknown: true }),
      }
    }
    log.warn('steve.request.transient_error', { attempt, error: errorKind(err) })
    return { action: 'retry', error: transient }
  }

  return {
    fetch: fetchApi,
    getAccessToken,
    requestCounts: () => Object.fromEntries(counts),
  }
}

/** Inspect a non-OK response and throw the matching Steve error. */
async function throwForResponse(res: Response, op: string): Promise<never> {
  const status = res.status
  const body = await readResponseBody(res)
  if (status === 401) {
    throw new SteveAuthError(`Steve ${op} unauthorized`, { httpStatus: status, attemptedRefresh: false })
  }
  if (status === 408 || status === 429 || status >= 500) {
    throw new SteveTransientError(`Steve ${op} ${status}`, {
      httpStatus: status,
      attempts: 0,
      retryAfterMs: parseRetryAfter(res),
    })
  }
  let reason: SteveValidationReason = 'steve_4xx'
  let kind = String(status)
  if (status >= 300 && status < 400) {
    reason = 'unexpected_redirect'
    kind = 'redirect'
  } else if (status === 404) {
    reason = 'not_found'
    kind = 'not found'
  } else if (status === 409) {
    reason = classifyConflict(op, body)
    kind = 'conflict'
  } else if (status === 400 || status === 422) {
    kind = 'validation'
  }
  throw new SteveValidationError(`Steve ${op} ${kind}: ${stringifyBody(body)}`, {
    reason,
    httpStatus: status,
    steveResponseBody: body,
    op,
  })
}

/**
 * Cancel 409 codes by operation, as the spec documents them
 * (errorResponse.errors[].code), first match wins:
 *  - cancelOrder: ORDER_ALREADY_CANCELED -> already_cancelled,
 *    ORDER_NOT_CANCELABLE -> not_cancelable,
 *    ORDER_CANCELLATION_ALREADY_EXISTS -> cancellation_pending.
 *  - cancelInboundDelivery: AMBIGUOUS_INBOUND_DELIVERY -> ambiguous_reference
 *    (checked first: an "already canceled" for one of several deliveries
 *    proves nothing), INBOUND_DELIVERY_ALREADY_CANCELED -> already_cancelled,
 *    INBOUND_DELIVERY_NOT_CANCELABLE -> not_cancelable.
 */
const CANCEL_CONFLICT_CODES: ReadonlyMap<string, ReadonlyArray<readonly [string, SteveValidationReason]>> = new Map([
  [
    'cancelOrder',
    [
      ['ORDER_ALREADY_CANCELED', 'already_cancelled'],
      ['ORDER_NOT_CANCELABLE', 'not_cancelable'],
      ['ORDER_CANCELLATION_ALREADY_EXISTS', 'cancellation_pending'],
    ],
  ],
  [
    'cancelInboundDelivery',
    [
      ['AMBIGUOUS_INBOUND_DELIVERY', 'ambiguous_reference'],
      ['INBOUND_DELIVERY_ALREADY_CANCELED', 'already_cancelled'],
      ['INBOUND_DELIVERY_NOT_CANCELABLE', 'not_cancelable'],
    ],
  ],
])

/**
 * 409 by operation:
 *  - a cancel (CANCEL_CONFLICT_CODES): the code is read from a JSON body
 *    only. Anything else (unknown code, empty, non-JSON even when the text
 *    names a code, unparsed shape) -> steve_4xx: only the documented code
 *    proves the order or inbound delivery is cancelled.
 *  - postOrder with ORDER_ALREADY_EXISTS -> already_forwarded (Steve's
 *    idempotency signal for a repeated order number).
 *  - everything else -> steve_4xx.
 */
function classifyConflict(op: string, body: unknown): SteveValidationReason {
  const cancelCodes = CANCEL_CONFLICT_CODES.get(op)
  if (cancelCodes) {
    if (typeof body === 'string') return 'steve_4xx'
    return cancelCodes.find(([code]) => bodyHasErrorCode(body, code))?.[1] ?? 'steve_4xx'
  }
  if (op === 'postOrder' && bodyHasErrorCode(body, 'ORDER_ALREADY_EXISTS')) return 'already_forwarded'
  return 'steve_4xx'
}

/**
 * True when a 409 confirms the requested state already holds (logged at warn).
 * Both reasons come only from their documented code (ORDER_ALREADY_CANCELED or
 * INBOUND_DELIVERY_ALREADY_CANCELED, ORDER_ALREADY_EXISTS); every other 409
 * stays at error level.
 */
function isConfirmedIdempotentConflict(err: SteveValidationError): boolean {
  return err.reason === 'already_cancelled' || err.reason === 'already_forwarded'
}

/**
 * Steve error code in any shape Steve uses: a raw string (case-insensitive
 * substring), `code`, `error`, `errorCode`, or `errors[]` of `{ code | errorCode }`.
 */
function bodyHasErrorCode(body: unknown, target: string): boolean {
  // Whole code only: NOT_ORDER_ALREADY_EXISTS or ORDER_ALREADY_EXISTS_X are other codes.
  if (typeof body === 'string') return new RegExp(`(?<![A-Z0-9_])${target}(?![A-Z0-9_])`).test(body.toUpperCase())
  if (!body || typeof body !== 'object') return false
  const obj = body as Record<string, unknown>
  if (obj.code === target || obj.error === target || obj.errorCode === target) return true
  if (!Array.isArray(obj.errors)) return false
  return obj.errors.some((entry: unknown) => {
    if (!entry || typeof entry !== 'object') return false
    const e = entry as Record<string, unknown>
    return e.code === target || e.errorCode === target
  })
}

/** 4xx statuses that are classified transient but must never be retried (budget rule). */
export function isNonRetryable4xx(httpStatus: number | undefined): boolean {
  return httpStatus !== undefined && httpStatus >= 400 && httpStatus < 500 && httpStatus !== 429
}

/** `Retry-After` (delta-seconds or HTTP-date) in ms, or undefined when absent or unusable. */
export function parseRetryAfter(res: Response): number | undefined {
  const raw = res.headers.get('retry-after')?.trim()
  if (!raw) return undefined
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return seconds >= 0 ? Math.round(seconds * 1000) : undefined
  const epoch = Date.parse(raw)
  return Number.isFinite(epoch) ? Math.max(epoch - Date.now(), 0) : undefined
}

/** The token error codes RFC 6749 section 5.2 defines. */
const OAUTH_ERROR_CODES = new Set([
  'invalid_request',
  'invalid_client',
  'invalid_grant',
  'unauthorized_client',
  'unsupported_grant_type',
  'invalid_scope',
])

/**
 * The RFC 6749 `error` code (e.g. invalid_client) from a JSON token error
 * body. Any other value, a code equal to a configured credential, and free
 * text, which a proxy may fill with the posted form, never reach the message.
 */
async function oauthErrorCode(res: Response, credentials: string[]): Promise<string | undefined> {
  try {
    const code = ((await res.json()) as { error?: unknown }).error
    return typeof code === 'string' && OAUTH_ERROR_CODES.has(code) && !credentials.includes(code) ? code : undefined
  } catch {
    return undefined
  }
}

async function readResponseBody(res: Response): Promise<unknown> {
  const text = await res.text()
  if (!text) return ''
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function stringifyBody(body: unknown): string {
  return (typeof body === 'string' ? body : JSON.stringify(body)).slice(0, 500)
}
