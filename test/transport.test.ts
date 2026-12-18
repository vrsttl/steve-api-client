import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { SteveAuthError, SteveTransientError, SteveValidationError } from '../src/errors.js'
import { createMemoryTokenStore, type TokenStore } from '../src/token-store.js'
import { createTransport, type SteveLogger, type TransportOptions } from '../src/transport.js'
import {
  alreadyCanceledCode,
  alreadyCanceledErrorCode,
  alreadyCanceledErrorsArray,
  cancelNotCancelableCode,
  cancelNotCancelableErrorCode,
  cancelNotCancelableErrorsArray,
  cancelPendingCode,
  createAlreadyExistsCode,
  createAlreadyExistsError,
  createAlreadyExistsErrorsCode,
  createAlreadyExistsErrorsErrorCode,
  createAlreadyExistsPlainText,
  createNonMatchingErrors,
  emptyBody,
  inboundAlreadyCanceledCode,
  inboundAlreadyCanceledErrorsArray,
  inboundAmbiguousAndAlreadyCanceled,
  inboundAmbiguousCode,
  inboundAmbiguousErrorsArray,
  inboundNotCancelableCode,
  inboundNotCancelableErrorsArray,
  STREET,
  streetBody,
  unrecognisedCode,
} from './fixtures/conflict-409.fixture.js'
import {
  enqueueResponses,
  jsonResponse,
  SANDBOX_BASE as BASE,
  SANDBOX_TOKEN as TOKEN,
  server,
  tokenResponse,
  useMswServer,
} from './helpers/msw.js'

useMswServer()

function loggedText(logger: ReturnType<typeof makeLogger>): string {
  return [logger.error, logger.warn, logger.info, logger.debug]
    .flatMap((fn) => fn.mock.calls.flat())
    .map((arg) =>
      arg instanceof Error
        ? // Own properties copied into a plain object: a replacer allowlist would hide nested keys.
          `${arg.message}\n${arg.stack}\n${JSON.stringify(
            Object.fromEntries(Object.getOwnPropertyNames(arg).map((k) => [k, (arg as unknown as Record<string, unknown>)[k]])),
          )}`
        : JSON.stringify(arg),
    )
    .join('\n')
}

/** Token store key: environment, client id and token endpoint. */
const KEY = `sandbox:client_a@${TOKEN}`

afterEach(() => {
  vi.useRealTimers()
})

function makeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  } satisfies Required<SteveLogger>
}

function makeTransport(opts: Partial<TransportOptions> = {}) {
  return createTransport({
    env: 'sandbox',
    baseUrl: BASE,
    tokenUrl: TOKEN,
    clientId: 'client_a',
    clientSecret: 'secret_b',
    maxAttempts: 3,
    timeoutMs: 5000,
    initialBackoffMs: 0,
    jitter: () => 1,
    ...opts,
  })
}

function req(method: string, path: string, init: RequestInit = {}): Request {
  return new Request(`${BASE}${path}`, { method, ...init })
}

const postOrder = () =>
  req('POST', '/order/STEVE-0001', {
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ externalOrderId: 'STEVE-0001' }),
  })

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (e: unknown) => e,
  )
}

describe('token: cache, refresh, retry', () => {
  it('serves a cached token within its lifetime (one token call for two reads)', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse('tok_a', 3600)])
    expect(await t.getAccessToken()).toBe('tok_a')
    expect(await t.getAccessToken()).toBe('tok_a')
    expect(q.count).toBe(1)
  })

  it('posts the client-credentials form to the token endpoint', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse()])
    await t.getAccessToken()
    const sent = q.requests[0]
    expect(sent.method).toBe('POST')
    expect(sent.url).toBe(TOKEN)
    expect(sent.headers.get('content-type')).toBe('application/x-www-form-urlencoded')
    expect(Object.fromEntries(new URLSearchParams(sent.body))).toEqual({
      grant_type: 'client_credentials',
      client_id: 'client_a',
      client_secret: 'secret_b',
    })
  })

  it('refreshes 60 s before expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse('tok_a', 120), () => tokenResponse('tok_b', 120)])
    expect(await t.getAccessToken()).toBe('tok_a')
    vi.setSystemTime(new Date('2026-12-15T10:00:59Z'))
    expect(await t.getAccessToken()).toBe('tok_a')
    vi.setSystemTime(new Date('2026-12-15T10:01:01Z'))
    expect(await t.getAccessToken()).toBe('tok_b')
    expect(q.count).toBe(2)
  })

  it('defaults to a 3600 s lifetime when expires_in is missing', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    const store = createMemoryTokenStore()
    const t = makeTransport({ tokenStore: store })
    enqueueResponses([() => jsonResponse({ access_token: 'tok' })])
    await t.getAccessToken()
    expect(await store.get(KEY)).toEqual({
      accessToken: 'tok',
      expiresAt: Date.parse('2026-12-15T11:00:00Z'),
    })
  })

  it('retries a 5xx and resolves on the third attempt', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => new Response('', { status: 503 }),
      () => new Response('', { status: 502 }),
      () => tokenResponse('tok_ok'),
    ])
    expect(await t.getAccessToken()).toBe('tok_ok')
    expect(q.count).toBe(3)
  })

  it('throws SteveTransientError once the attempts are used up on a persistent 503', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => new Response('', { status: 503 }),
      () => new Response('', { status: 503 }),
      () => new Response('', { status: 503 }),
    ])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(503)
    expect((err as SteveTransientError).attempts).toBe(3)
    expect(q.count).toBe(3)
  })

  it('retries a network error', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => HttpResponse.error(), () => tokenResponse('tok_net')])
    expect(await t.getAccessToken()).toBe('tok_net')
    expect(q.count).toBe(2)
  })

  it.each([400, 401, 403])('a %i from the token endpoint is a permanent SteveAuthError (no retry)', async (status) => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => jsonResponse({ error: 'invalid_client', error_description: 'client_secret=secret_b' }, { status }),
    ])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).httpStatus).toBe(status)
    expect((err as SteveAuthError).attemptedRefresh).toBe(false)
    expect((err as Error).message).toBe(`Steve auth rejected: ${status} invalid_client`)
    expect(q.count).toBe(1)
  })

  it.each([
    ['a reflected form', 'client_secret=secret_b'],
    ['a lowercase non-RFC value', 'secret_value_only_lowercase'],
  ])('an OAuth error field outside the RFC 6749 codes (%s) is left out of the message', async (_label, code) => {
    const t = makeTransport()
    enqueueResponses([() => jsonResponse({ error: code }, { status: 400 })])
    const err = await rejection(t.getAccessToken())
    // Boolean assertion: a failure diff must not print the reflected value.
    expect((err as Error).message === 'Steve auth rejected: 400').toBe(true)
  })

  it('an RFC 6749 code that equals the configured client secret is left out of the message', async () => {
    const t = makeTransport({ clientSecret: 'invalid_client' })
    enqueueResponses([() => jsonResponse({ error: 'invalid_client' }, { status: 401 })])
    const err = await rejection(t.getAccessToken())
    expect((err as Error).message === 'Steve auth rejected: 401').toBe(true)
  })

  it.each([400, 404])('a token endpoint %i body (it may echo the secret) is not put into the error', async (status) => {
    const t = makeTransport()
    enqueueResponses([() => new Response('client_id=client_a&client_secret=secret_b', { status })])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as Error).message.includes('secret_b')).toBe(false)
    expect((err as Error).message).toContain(String(status))
  })

  it('a 404 from the token endpoint names the token URL as the likely misconfiguration', async () => {
    const t = makeTransport()
    enqueueResponses([() => new Response('<html>nope</html>', { status: 404 })])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as Error).message).toContain('tokenUrl')
    expect((err as Error).message).toContain('/oauth/token')
  })

  it('a 408 from the token endpoint is not retried', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => new Response('', { status: 408 })])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(408)
    expect((err as SteveTransientError).attempts).toBe(1)
    expect(q.count).toBe(1)
  })

  it('a 429 from the token endpoint is retried with Retry-After as the backoff floor', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep })
    enqueueResponses([() => new Response('', { status: 429, headers: { 'retry-after': '2' } }), () => tokenResponse()])
    await t.getAccessToken()
    expect((sleep.mock.calls as unknown[][]).map((c) => c[0])).toContain(2000)
  })

  it('a 200 without access_token is a permanent SteveAuthError', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => jsonResponse({ token_type: 'Bearer' })])
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as Error).message).toContain('access_token')
    expect(q.count).toBe(1)
  })

  it('concurrent callers share one in-flight token request', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse('tok_shared')])
    const [a, b, c] = await Promise.all([t.getAccessToken(), t.getAccessToken(), t.getAccessToken()])
    expect([a, b, c]).toEqual(['tok_shared', 'tok_shared', 'tok_shared'])
    expect(q.count).toBe(1)
  })

  it('a failed in-flight fetch does not poison the next call', async () => {
    const t = makeTransport({ maxAttempts: 1 })
    enqueueResponses([() => new Response('', { status: 503 }), () => tokenResponse('tok_after')])
    await rejection(t.getAccessToken())
    expect(await t.getAccessToken()).toBe('tok_after')
  })
})

describe('token store', () => {
  it('never logs adapter or fetch error messages (they may carry a token or secret)', async () => {
    const logger = makeLogger()
    const store: TokenStore = {
      get: () => {
        throw new Error('get failed for tok_leak_1')
      },
      set: () => {
        throw new Error('set failed for tok_leak_2')
      },
      delete: () => undefined,
    }
    let apiCalls = 0
    const fake = async (input: RequestInfo | URL) => {
      if (String(input) === TOKEN) {
        if (apiCalls === 0 && !logger.warn.mock.calls.some((c) => c[0] === 'steve.token.transient_error')) {
          throw new Error('token fetch failed with secret_b')
        }
        return tokenResponse('tok_ok')
      }
      apiCalls += 1
      if (apiCalls === 1) throw new Error('api fetch failed with Bearer tok_ok')
      return jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, logger, fetch: fake as typeof fetch })
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    const text = loggedText(logger)
    for (const leak of ['tok_leak_1', 'tok_leak_2', 'secret_b', 'Bearer tok_ok']) expect(text).not.toContain(leak)
    expect(logger.warn).toHaveBeenCalledWith('steve.token.transient_error', { attempt: 0, error: 'Error' })
    expect(logger.warn).toHaveBeenCalledWith('steve.request.transient_error', { attempt: 0, error: 'Error' })
  })

  it('a rejected token that only another client stored is still remembered, and expired entries are pruned', async () => {
    const base = Date.now()
    let now = base
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    // Reads: first request (A), its 401 (Z), its retry (Z); second request (B) onwards.
    const tokens = ['A', 'Z', 'Z', 'B']
    const expiries = [base + 3_600_000, base + 3_600_000, base + 3_600_000, base + 7_200_000]
    let reads = 0
    const store: TokenStore = {
      get: () => {
        const i = Math.min(reads++, tokens.length - 1)
        return { accessToken: tokens[i], expiresAt: expiries[i] }
      },
      set: () => undefined,
      delete: () => undefined,
    }
    const seen: string[] = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return tokenResponse('C')
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      seen.push(auth)
      return auth === 'Bearer A' || auth === 'Bearer B' ? new Response('', { status: 401 }) : jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    try {
      // A is rejected; the store already holds Z when the 401 is handled.
      expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
      now = base + 3_700_000
      // B is rejected after A's entry (one default token lifetime) expired.
      expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
      expect(seen).toEqual(['Bearer A', 'Bearer Z', 'Bearer B', 'Bearer C'])
    } finally {
      vi.restoreAllMocks()
    }
  })

  it('every token Steve rejected stays ineligible while a broken store keeps serving it', async () => {
    let issued = 0
    const seen: string[] = []
    const store: TokenStore = {
      get: () => ({ accessToken: 'A', expiresAt: Date.now() + 3_600_000 }),
      set: () => {
        throw new Error('read-only')
      },
      delete: () => {
        throw new Error('read-only')
      },
    }
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) {
        issued += 1
        return tokenResponse(issued === 1 ? 'B' : 'C')
      }
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      seen.push(auth)
      // A is always rejected; B works once, then Steve revokes it.
      if (auth === 'Bearer A') return new Response('', { status: 401 })
      if (auth === 'Bearer B') return seen.filter((s) => s === 'Bearer B').length === 1 ? jsonResponse({}) : new Response('', { status: 401 })
      return jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(seen).toEqual(['Bearer A', 'Bearer B', 'Bearer B', 'Bearer C'])
  })

  it('keys the store by environment, client id and token endpoint', async () => {
    const store = createMemoryTokenStore()
    await store.set(`sandbox:client_a@https://other-auth.example/oauth/token`, {
      accessToken: 'foreign',
      expiresAt: Date.now() + 3_600_000,
    })
    const t = makeTransport({ tokenStore: store })
    enqueueResponses([() => tokenResponse('own')])
    expect(await t.getAccessToken()).toBe('own')
    expect((await store.get(KEY))?.accessToken).toBe('own')
  })

  it('a rejected token the store cannot drop never masks the newer local token', async () => {
    let tokenCalls = 0
    const seen: string[] = []
    const store: TokenStore = {
      get: () => ({ accessToken: 'A', expiresAt: Date.now() + 3_600_000 }),
      set: () => {
        throw new Error('read-only')
      },
      delete: () => {
        throw new Error('read-only')
      },
    }
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) {
        tokenCalls += 1
        return tokenResponse('B')
      }
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      seen.push(auth)
      return auth === 'Bearer A' ? new Response('', { status: 401 }) : jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(seen).toEqual(['Bearer A', 'Bearer B', 'Bearer B'])
    expect(tokenCalls).toBe(1)
  })

  it('never follows a redirect with the client secret', async () => {
    let init: RequestInit | undefined
    const fake = async (_input: RequestInfo | URL, i?: RequestInit) => {
      init = i
      return tokenResponse()
    }
    const t = makeTransport({ fetch: fake as typeof fetch })
    await t.getAccessToken()
    expect(init?.redirect).toBe('manual')
  })

  it('a token redirect whose body stalls is still a permanent SteveAuthError after one call', async () => {
    let calls = 0
    const fake = async () => {
      calls += 1
      const stalled = new ReadableStream<Uint8Array>({ start: () => {} })
      return new Response(stalled, { status: 302, headers: { location: 'https://elsewhere.example/token' } })
    }
    const t = makeTransport({ fetch: fake as typeof fetch, timeoutMs: 50 })
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).httpStatus).toBe(302)
    expect(calls).toBe(1)
  })

  it('an API redirect keeps its body on the SteveValidationError', async () => {
    const fake = async (input: RequestInfo | URL) =>
      String(input) === TOKEN
        ? tokenResponse()
        : new Response('{"moved":true}', { status: 302, headers: { location: 'https://elsewhere.example/x' } })
    const t = makeTransport({ fetch: fake as typeof fetch })
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe('unexpected_redirect')
    expect((err as SteveValidationError).steveResponseBody).toEqual({ moved: true })
  })

  it.each([
    ['GET', '/stock'],
    ['POST', '/product/P-1/stock/add'],
  ])('a %s %s redirect whose body stalls is still unexpected_redirect after one call', async (method, path) => {
    let calls = 0
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return tokenResponse()
      calls += 1
      const stalled = new ReadableStream<Uint8Array>({
        start: (c) => init?.signal?.addEventListener('abort', () => c.error(init.signal?.reason)),
      })
      return new Response(stalled, { status: 302, headers: { location: 'https://elsewhere.example/x' } })
    }
    const t = makeTransport({ fetch: fake as typeof fetch, timeoutMs: 50 })
    const err = await rejection(t.fetch(req(method, path, method === 'GET' ? {} : { body: '{}' })))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe('unexpected_redirect')
    expect((err as SteveValidationError).steveResponseBody).toBe('')
    expect(calls).toBe(1)
  })

  it('a redirect whose body errors is still unexpected_redirect', async () => {
    const fake = async (input: RequestInfo | URL) => {
      if (String(input) === TOKEN) return tokenResponse()
      const broken = new ReadableStream<Uint8Array>({ start: (c) => c.error(new Error('reset')) })
      return new Response(broken, { status: 307, headers: { location: 'https://elsewhere.example/x' } })
    }
    const t = makeTransport({ fetch: fake as typeof fetch })
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect((err as SteveValidationError).reason).toBe('unexpected_redirect')
    expect((err as SteveValidationError).httpStatus).toBe(307)
  })

  it('API calls never follow a redirect, whatever the Request asks for', async () => {
    const inits: Array<RequestInit | undefined> = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== TOKEN) inits.push(init)
      return String(input) === TOKEN ? tokenResponse() : jsonResponse({})
    }
    const t = makeTransport({ fetch: fake as typeof fetch })
    await t.fetch(req('GET', '/stock'))
    await t.fetch(req('GET', '/stock', { redirect: 'follow' }))
    expect(inits.map((i) => i?.redirect)).toEqual(['manual', 'manual'])
  })

  it.each([301, 302, 303, 307, 308])(
    'an API %i is a non-retryable unexpected_redirect, and the bearer token never reaches the target',
    async (status) => {
      const elsewhere: Array<string | null> = []
      server.use(
        http.all('https://elsewhere.example/*', ({ request }) => {
          elsewhere.push(request.headers.get('authorization'))
          return HttpResponse.json({})
        }),
      )
      const t = makeTransport()
      const q = enqueueResponses([
        () => tokenResponse('tok_secret'),
        () => new Response(null, { status, headers: { location: 'https://elsewhere.example/steal' } }),
      ])
      const err = await rejection(t.fetch(postOrder()))
      expect(err).toBeInstanceOf(SteveValidationError)
      expect((err as SteveValidationError).reason).toBe('unexpected_redirect')
      expect((err as SteveValidationError).httpStatus).toBe(status)
      expect(q.count).toBe(2)
      expect(elsewhere).toEqual([])
    },
  )

  it('a redirecting token endpoint is a permanent SteveAuthError after one call', async () => {
    let calls = 0
    const fake = async () => {
      calls += 1
      return new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/token' } })
    }
    const t = makeTransport({ fetch: fake as typeof fetch })
    const err = await rejection(t.getAccessToken())
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).httpStatus).toBe(302)
    expect((err as Error).message).toContain('redirected')
    expect(calls).toBe(1)
  })

  it('a failed cache write still serves the fetched token and is logged', async () => {
    const logger = makeLogger()
    const store: TokenStore = {
      get: () => undefined,
      set: () => Promise.reject(new Error('KV write limit')),
      delete: () => undefined,
    }
    const t = makeTransport({ tokenStore: store, logger })
    const q = enqueueResponses([() => tokenResponse('tok_ok')])
    expect(await t.getAccessToken()).toBe('tok_ok')
    // Served from the transport's own copy: no second token call.
    expect(await t.getAccessToken()).toBe('tok_ok')
    expect(q.count).toBe(1)
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'set', error: 'Error' })
  })

  it('a failed cache read counts as a miss and is logged', async () => {
    const logger = makeLogger()
    const store: TokenStore = {
      get: () => Promise.reject(new Error('KV down')),
      set: () => undefined,
      delete: () => undefined,
    }
    const t = makeTransport({ tokenStore: store, logger })
    enqueueResponses([() => tokenResponse('tok_ok')])
    expect(await t.getAccessToken()).toBe('tok_ok')
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'get', error: 'Error' })
  })

  it('a failed cache delete does not block the refreshed retry', async () => {
    const logger = makeLogger()
    let stored: { accessToken: string; expiresAt: number } | undefined
    const store: TokenStore = {
      get: () => stored,
      set: (_k, v) => {
        stored = v
      },
      delete: () => {
        throw 'no delete'
      },
    }
    const t = makeTransport({ tokenStore: store, logger })
    const q = enqueueResponses([
      () => tokenResponse('a', 3600),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b', 3600),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[3].headers.get('authorization')).toBe('Bearer b')
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'delete', error: 'string' })
  })

  it('uses a valid token from the store without calling the token endpoint', async () => {
    const store = createMemoryTokenStore()
    await store.set(KEY, { accessToken: 'stored', expiresAt: Date.now() + 3_600_000 })
    const t = makeTransport({ tokenStore: store })
    const q = enqueueResponses([])
    expect(await t.getAccessToken()).toBe('stored')
    expect(q.count).toBe(0)
  })

  it('refetches when the stored token is inside the 60 s refresh window', async () => {
    const store = createMemoryTokenStore()
    await store.set(KEY, { accessToken: 'old', expiresAt: Date.now() + 30_000 })
    const t = makeTransport({ tokenStore: store })
    enqueueResponses([() => tokenResponse('fresh')])
    expect(await t.getAccessToken()).toBe('fresh')
    expect((await store.get(KEY))?.accessToken).toBe('fresh')
  })

  it('works with an async store and deletes the token after an API 401', async () => {
    const tokens = new Map<string, { accessToken: string; expiresAt: number }>()
    const store: TokenStore = {
      get: vi.fn(async (k: string) => tokens.get(k)),
      set: vi.fn(async (k: string, v: { accessToken: string; expiresAt: number }) => {
        tokens.set(k, v)
      }),
      delete: vi.fn(async (k: string) => {
        tokens.delete(k)
      }),
    }
    const t = makeTransport({ tokenStore: store })
    enqueueResponses([
      () => tokenResponse('tok_1'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('tok_2'),
      () => jsonResponse({ ok: true }),
    ])
    const res = await t.fetch(req('GET', '/order/STEVE-1'))
    expect(res.status).toBe(200)
    expect(store.delete).toHaveBeenCalledWith(KEY)
    expect(tokens.get(KEY)?.accessToken).toBe('tok_2')
  })
})

describe('token store timeout', () => {
  const never = <T>(): Promise<T> => new Promise<T>(() => {})

  it('a store get that never settles is a logged miss after tokenStoreTimeoutMs', async () => {
    const logger = makeLogger()
    const store: TokenStore = { get: () => never(), set: () => undefined, delete: () => undefined }
    const t = makeTransport({ tokenStore: store, logger, tokenStoreTimeoutMs: 10 })
    const q = enqueueResponses([() => tokenResponse('tok_ok'), () => jsonResponse({})])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[1].headers.get('authorization')).toBe('Bearer tok_ok')
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'get', error: 'TimeoutError' })
  })

  it('a store set that never settles still serves the fetched token', async () => {
    const logger = makeLogger()
    const store: TokenStore = { get: () => undefined, set: () => never(), delete: () => undefined }
    const t = makeTransport({ tokenStore: store, logger, tokenStoreTimeoutMs: 10 })
    const q = enqueueResponses([() => tokenResponse('tok_ok')])
    expect(await t.getAccessToken()).toBe('tok_ok')
    expect(await t.getAccessToken()).toBe('tok_ok')
    expect(q.count).toBe(1)
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'set', error: 'TimeoutError' })
  })

  it('a store delete that never settles does not block the refreshed retry', async () => {
    const logger = makeLogger()
    let stored: { accessToken: string; expiresAt: number } | undefined
    const store: TokenStore = {
      get: () => stored,
      set: (_k, v) => {
        stored = v
      },
      delete: () => never(),
    }
    const t = makeTransport({ tokenStore: store, logger, tokenStoreTimeoutMs: 10 })
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[3].headers.get('authorization')).toBe('Bearer b')
    expect(logger.warn).toHaveBeenCalledWith('steve.token.store_failed', { operation: 'delete', error: 'TimeoutError' })
  })

  it('waits 2 000 ms by default', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const store: TokenStore = { get: () => never(), set: () => undefined, delete: () => undefined }
    const fake = async () => tokenResponse('tok_ok')
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    let token: string | undefined
    const pending = t.getAccessToken().then((v) => {
      token = v
    })
    await vi.advanceTimersByTimeAsync(1999)
    expect(token).toBeUndefined()
    await vi.advanceTimersByTimeAsync(1)
    await pending
    expect(token).toBe('tok_ok')
  })

  it('a store that answers in time is used and no timeout is logged', async () => {
    const logger = makeLogger()
    const store: TokenStore = {
      get: async () => ({ accessToken: 'stored', expiresAt: Date.now() + 3_600_000 }),
      set: () => undefined,
      delete: () => undefined,
    }
    const t = makeTransport({ tokenStore: store, logger, tokenStoreTimeoutMs: 1000 })
    expect(await t.getAccessToken()).toBe('stored')
    expect(logger.warn).not.toHaveBeenCalled()
  })

  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])('throws on tokenStoreTimeoutMs %s', (tokenStoreTimeoutMs) => {
    expect(() => makeTransport({ tokenStoreTimeoutMs })).toThrow(/tokenStoreTimeoutMs/)
  })
})

describe('API requests: headers, body and retries', () => {
  it('sends the bearer token, keeps method, query, headers and JSON body', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse('tok_x'), () => jsonResponse({ orderNumber: 'STEVE-0001' })])
    const res = await t.fetch(postOrder())
    expect(await res.json()).toEqual({ orderNumber: 'STEVE-0001' })
    const sent = q.requests[1]
    expect(sent.method).toBe('POST')
    expect(sent.url).toBe(`${BASE}/order/STEVE-0001`)
    expect(sent.headers.get('authorization')).toBe('Bearer tok_x')
    expect(sent.headers.get('accept')).toBe('application/json')
    expect(sent.headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(sent.body)).toEqual({ externalOrderId: 'STEVE-0001' })
  })

  it('keeps a caller accept header', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('%PDF', { status: 200 })])
    await t.fetch(req('GET', '/delivery/D1/document/label', { headers: { accept: 'application/pdf' } }))
    expect(q.requests[1].headers.get('accept')).toBe('application/pdf')
  })

  it('replays the same body on a retry after a 5xx', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 500 }),
      () => jsonResponse({ orderNumber: 'STEVE-0001' }),
    ])
    await t.fetch(postOrder())
    expect(q.requests[1].body).toBe(q.requests[2].body)
    expect(JSON.parse(q.requests[2].body)).toEqual({ externalOrderId: 'STEVE-0001' })
  })

  it('a persistent 5xx surfaces SteveTransientError with the real attempt count', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503 }),
      () => new Response('', { status: 503 }),
      () => new Response('', { status: 503 }),
    ])
    const err = await rejection(t.fetch(postOrder()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(503)
    expect((err as SteveTransientError).attempts).toBe(3)
    expect(q.count).toBe(4)
  })

  it('a persistent 429 surfaces SteveTransientError with attempts and Retry-After', async () => {
    const t = makeTransport({ sleep: async () => {} })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 429, headers: { 'retry-after': '1' } }),
      () => new Response('', { status: 429, headers: { 'retry-after': '1' } }),
      () => new Response('', { status: 429, headers: { 'retry-after': '3' } }),
    ])
    const err = await rejection(t.fetch(postOrder()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(429)
    expect((err as SteveTransientError).attempts).toBe(3)
    expect((err as SteveTransientError).retryAfterMs).toBe(3000)
  })

  it('retries a network error and resolves', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => HttpResponse.error(), () => jsonResponse({})])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.count).toBe(3)
  })

  it('a persistent network error surfaces SteveTransientError keeping the cause', async () => {
    const t = makeTransport({ maxAttempts: 2 })
    enqueueResponses([() => tokenResponse(), () => HttpResponse.error(), () => HttpResponse.error()])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).attempts).toBe(2)
    expect((err as SteveTransientError).cause).toBeInstanceOf(Error)
  })

  it('a request that exceeds timeoutMs is aborted and retried as transient', async () => {
    let calls = 0
    const hanging = (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return Promise.resolve(tokenResponse())
      calls += 1
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
        )
      })
    }
    const t = makeTransport({ fetch: hanging as typeof fetch, timeoutMs: 10, maxAttempts: 2 })
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect(calls).toBe(2)
  })

  it('a response body that stalls past timeoutMs is aborted and retried', async () => {
    let calls = 0
    const stalling = (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return Promise.resolve(tokenResponse())
      calls += 1
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('{"partial":'))
          init?.signal?.addEventListener('abort', () =>
            controller.error(Object.assign(new Error('body aborted'), { name: 'AbortError' })),
          )
        },
      })
      return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'application/json' } }))
    }
    const t = makeTransport({ fetch: stalling as typeof fetch, timeoutMs: 10, maxAttempts: 2 })
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect(calls).toBe(2)
  })

  it.each([
    [302, 1],
    [200, 2],
  ])(
    'a %i body that never ends settles after timeoutMs and is cancelled, even when the adapter ignores the abort signal',
    async (status, expectedCalls) => {
      let calls = 0
      let cancelled = 0
      const deaf = (input: RequestInfo | URL) => {
        if (String(input) === TOKEN) return Promise.resolve(tokenResponse())
        calls += 1
        const endless = new ReadableStream<Uint8Array>({
          start: (c) => c.enqueue(new TextEncoder().encode('{"partial":')),
          cancel: () => {
            cancelled += 1
          },
        })
        const headers = status === 302 ? { location: 'https://elsewhere.example/x' } : undefined
        return Promise.resolve(new Response(endless, { status, headers }))
      }
      const t = makeTransport({ fetch: deaf as typeof fetch, timeoutMs: 10, maxAttempts: 2 })
      const err = await rejection(t.fetch(req('GET', '/stock')))
      if (status === 302) {
        expect(err).toBeInstanceOf(SteveValidationError)
        expect((err as SteveValidationError).reason).toBe('unexpected_redirect')
      } else {
        expect(err).toBeInstanceOf(SteveTransientError)
      }
      expect(calls).toBe(expectedCalls)
      expect(cancelled).toBe(expectedCalls)
    },
    2000,
  )

  it('passes a bodiless 204 through unchanged', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => new Response(null, { status: 204 })])
    const res = await t.fetch(req('POST', '/order/STEVE-1/cancel'))
    expect(res.status).toBe(204)
    expect(res.body).toBeNull()
  })

  it('a buffered response keeps status, status text and headers', async () => {
    const t = makeTransport()
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('{"a":1}', { status: 200, statusText: 'OK go', headers: { 'x-steve': '1' } }),
    ])
    const res = await t.fetch(req('GET', '/stock'))
    expect(res.statusText).toBe('OK go')
    expect(res.headers.get('x-steve')).toBe('1')
    expect(await res.json()).toEqual({ a: 1 })
  })

  it('a caller abort ends the wait for a token; the shared token request still serves other callers', async () => {
    const ac = new AbortController()
    let release: ((res: Response) => void) | undefined
    let apiCalls = 0
    const fake = (input: RequestInfo | URL) => {
      if (String(input) === TOKEN) return new Promise<Response>((resolve) => (release = resolve))
      apiCalls += 1
      return Promise.resolve(jsonResponse({}))
    }
    const t = makeTransport({ fetch: fake as typeof fetch })
    const aborted = rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    await vi.waitFor(() => expect(release).toBeDefined())
    const other = t.getAccessToken()
    ac.abort()
    const outcome = await Promise.race([
      aborted,
      new Promise((resolve) => setTimeout(() => resolve('still waiting for the token'), 200)),
    ])
    release?.(tokenResponse('shared'))
    expect((outcome as Error).name).toBe('AbortError')
    expect(await other).toBe('shared')
    expect(apiCalls).toBe(0)
  })

  it('a caller abort ends a 401 invalidation that waits on a stalled token store', async () => {
    const ac = new AbortController()
    const memory = createMemoryTokenStore()
    const store: TokenStore = {
      get: (key) => memory.get(key),
      set: (key, token) => memory.set(key, token),
      delete: () => {
        ac.abort()
        return new Promise<void>(() => {})
      },
    }
    const t = makeTransport({ tokenStore: store })
    const q = enqueueResponses([() => tokenResponse('a'), () => new Response('', { status: 401 })])
    const outcome = await Promise.race([
      rejection(t.fetch(req('GET', '/stock', { signal: ac.signal }))),
      new Promise((resolve) => setTimeout(() => resolve('still waiting for the store'), 200)),
    ])
    expect((outcome as Error).name).toBe('AbortError')
    expect(q.count).toBe(2)
  })

  it('a caller abort raised inside the token store read ends the call', async () => {
    const ac = new AbortController()
    const store: TokenStore = {
      get: () => {
        ac.abort()
        return undefined
      },
      set: () => {},
      delete: () => {},
    }
    let apiCalls = 0
    const fake = async (input: RequestInfo | URL) => {
      if (String(input) === TOKEN) return tokenResponse()
      apiCalls += 1
      return jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect((err as Error).name).toBe('AbortError')
    expect(apiCalls).toBe(0)
  })

  it('an already aborted caller signal fetches no token', async () => {
    const ac = new AbortController()
    ac.abort()
    const t = makeTransport()
    const q = enqueueResponses([])
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect((err as Error).name).toBe('AbortError')
    expect(q.count).toBe(0)
  })

  it('a caller abort is rethrown as is and never retried', async () => {
    const ac = new AbortController()
    let calls = 0
    const aborting = (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return Promise.resolve(tokenResponse())
      calls += 1
      ac.abort()
      return Promise.reject(init?.signal?.reason)
    }
    const t = makeTransport({ fetch: aborting as typeof fetch })
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect(err).not.toBeInstanceOf(SteveTransientError)
    expect((err as Error).name).toBe('AbortError')
    expect(calls).toBe(1)
  })
})

describe('API requests: write retries', () => {
  const stockAdd = () =>
    req('POST', '/product/P-1/stock/add', {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ quantity: 5 }),
    })

  function apiCalls(q: { requests: Array<{ url: string }> }): number {
    return q.requests.filter((r) => r.url !== TOKEN).length
  }

  it('a non-idempotent write that gets a 5xx is not retried and flags outcomeUnknown', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 500 })])
    const err = await rejection(t.fetch(stockAdd()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(500)
    expect((err as SteveTransientError).attempts).toBe(1)
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect(apiCalls(q)).toBe(1)
    expect(logger.warn).toHaveBeenCalledWith('steve.request.write_outcome_unknown', {
      op: 'postProductStockAdd',
      attempt: 0,
      httpStatus: 500,
    })
  })

  it('a non-idempotent write that hits a network error is not retried and keeps the cause', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => HttpResponse.error()])
    const err = await rejection(t.fetch(stockAdd()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect((err as SteveTransientError).attempts).toBe(1)
    expect((err as SteveTransientError).cause).toBeInstanceOf(Error)
    expect(apiCalls(q)).toBe(1)
  })

  it('a non-idempotent write that times out is not retried', async () => {
    let calls = 0
    const hanging = (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) return Promise.resolve(tokenResponse())
      calls += 1
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })),
        )
      })
    }
    const t = makeTransport({ fetch: hanging as typeof fetch, timeoutMs: 10 })
    const err = await rejection(t.fetch(stockAdd()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect(calls).toBe(1)
  })

  it.each([429, 503])('a non-idempotent write is retried after a %i with Retry-After', async (status) => {
    const t = makeTransport({ sleep: async () => {} })
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status, headers: { 'retry-after': '1' } }),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(stockAdd())).status).toBe(200)
    expect(apiCalls(q)).toBe(2)
  })

  it('a 503 without Retry-After on a non-idempotent write is not retried', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 503 })])
    const err = await rejection(t.fetch(stockAdd()))
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect(apiCalls(q)).toBe(1)
  })

  it('a 429 without Retry-After on a non-idempotent write is not retried, and Steve did not apply it', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 429 })])
    const err = await rejection(t.fetch(stockAdd()))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(429)
    expect((err as SteveTransientError).outcomeUnknown).toBe(false)
    expect(apiCalls(q)).toBe(1)
  })

  it('a failure after a Retry-After retry still stops the write and counts both attempts', async () => {
    const t = makeTransport({ sleep: async () => {} })
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503, headers: { 'retry-after': '1' } }),
      () => new Response('', { status: 502 }),
    ])
    const err = await rejection(t.fetch(stockAdd()))
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect((err as SteveTransientError).attempts).toBe(2)
    expect(apiCalls(q)).toBe(2)
  })

  it('a 401 on a non-idempotent write still refreshes the token once (Steve did not apply it)', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(stockAdd())).status).toBe(200)
    expect(q.requests[3].headers.get('authorization')).toBe('Bearer b')
  })

  it.each([
    ['postOrder', 'POST', '/order/A'],
    ['cancelOrder', 'POST', '/order/A/cancel'],
    ['postInboundDelivery', 'POST', '/inbound-delivery/IB-1'],
    ['cancelInboundDelivery', 'POST', '/inbound-delivery/IB-1/cancel'],
    ['postProductDraft', 'POST', '/product-draft'],
    ['postOrderPartialDelivery', 'POST', '/order/A/partial-delivery'],
    ['redactOrder', 'POST', '/order/A/redact'],
  ])('%s is idempotent by contract and retried after a 5xx', async (_op, method, path) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 502 }), () => jsonResponse({})])
    expect((await t.fetch(req(method, path, { body: '{}' }))).status).toBe(200)
    expect(apiCalls(q)).toBe(2)
  })

  it.each([
    ['PATCH', '/order/A'],
    ['PATCH', '/product/P-1'],
    ['DELETE', '/product-draft/7'],
    ['POST', '/inbound-delivery/IB-1/tracking-url'],
    ['POST', '/order/A/cancel-open-order-items'],
    ['POST', '/order/A/reconsign'],
    ['POST', '/product/P-1/stock-check'],
    ['POST', '/shop'],
    ['POST', '/nope'],
  ])('%s %s is not retried after a 5xx', async (method, path) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 502 })])
    const err = await rejection(t.fetch(req(method, path, method === 'DELETE' ? {} : { body: '{}' })))
    expect((err as SteveTransientError).outcomeUnknown).toBe(true)
    expect(apiCalls(q)).toBe(1)
  })

  it('a GET is still retried after a 5xx', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 500 }), () => jsonResponse({})])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(apiCalls(q)).toBe(2)
  })

  it('an idempotent write that runs out of attempts does not flag outcomeUnknown', async () => {
    const t = makeTransport({ maxAttempts: 2 })
    enqueueResponses([() => tokenResponse(), () => new Response('', { status: 500 }), () => new Response('', { status: 500 })])
    const err = await rejection(t.fetch(postOrder()))
    expect((err as SteveTransientError).attempts).toBe(2)
    expect((err as SteveTransientError).outcomeUnknown).toBe(false)
  })
})

describe('API requests: 4xx are never retried', () => {
  it('a 400 is SteveValidationError(steve_4xx) with the JSON body and op', async () => {
    const t = makeTransport()
    const body = { errors: [{ code: 'INVALID_QUANTITY' }] }
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(body, { status: 400 })])
    const err = await rejection(t.fetch(postOrder()))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe('steve_4xx')
    expect((err as SteveValidationError).httpStatus).toBe(400)
    expect((err as SteveValidationError).steveResponseBody).toEqual(body)
    expect((err as SteveValidationError).op).toBe('postOrder')
    expect((err as Error).message).toContain('INVALID_QUANTITY')
    expect(q.count).toBe(2)
  })

  it('keeps a non-JSON body as a string and an empty body as ""', async () => {
    const t = makeTransport()
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('plain failure', { status: 400 }),
      () => new Response('', { status: 400 }),
    ])
    const a = await rejection(t.fetch(postOrder()))
    const b = await rejection(t.fetch(postOrder()))
    expect((a as SteveValidationError).steveResponseBody).toBe('plain failure')
    expect((b as SteveValidationError).steveResponseBody).toBe('')
  })

  it('truncates a long body in the message to 500 chars', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => new Response('x'.repeat(2000), { status: 422 })])
    const err = await rejection(t.fetch(postOrder()))
    expect((err as Error).message.length).toBeLessThan(600)
  })

  it.each([
    [403, 'steve_4xx'],
    [404, 'not_found'],
    [410, 'steve_4xx'],
    [422, 'steve_4xx'],
  ])('a %i is a SteveValidationError(%s) after one call', async (status, reason) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse({}, { status })])
    const err = await rejection(t.fetch(postOrder()))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe(reason)
    expect(q.count).toBe(2)
  })

  it('a 408 surfaces as SteveTransientError without a retry', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 408 })])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).httpStatus).toBe(408)
    expect((err as SteveTransientError).attempts).toBe(1)
    expect(q.count).toBe(2)
  })

  it('refuses a URL outside the base URL before fetching a token or sending anything', async () => {
    const t = makeTransport()
    const q = enqueueResponses([])
    const err = await rejection(t.fetch(new Request('https://elsewhere.example/x?secret=1')))
    expect((err as Error).message).toBe(
      '[steve-api-client] refusing to send credentials outside the API base URL (https://elsewhere.example/x)',
    )
    expect(q.count).toBe(0)
    expect(t.requestCounts()).toEqual({})
  })

  it('names an unmatched path by its counter label', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => new Response('', { status: 400 })])
    const err = await rejection(t.fetch(req('GET', '/nope/1')))
    expect((err as SteveValidationError).op).toBe('GET unmatched')
  })
})

describe('API requests: 401 refreshes the token exactly once', () => {
  it('a 401 forces one refresh and the retry succeeds', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse('tok_old'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('tok_new'),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[3].headers.get('authorization')).toBe('Bearer tok_new')
  })

  it('a second 401 is a SteveAuthError with attemptedRefresh=true', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => new Response('', { status: 401 }),
    ])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).httpStatus).toBe(401)
    expect((err as SteveAuthError).attemptedRefresh).toBe(true)
    expect(q.count).toBe(4)
  })

  it('a refreshed token that also gets a 401 is not served to the next call', async () => {
    const t = makeTransport()
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('c'),
      () => jsonResponse({}),
    ])
    expect(await rejection(t.fetch(req('GET', '/stock')))).toBeInstanceOf(SteveAuthError)
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[4].url).toBe(TOKEN)
    expect(q.requests[5].headers.get('authorization')).toBe('Bearer c')
  })

  it('with maxAttempts=1 the refreshed retry still runs; a second 401 is SteveAuthError(attemptedRefresh)', async () => {
    const t = makeTransport({ maxAttempts: 1 })
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => new Response('', { status: 401 }),
    ])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).attemptedRefresh).toBe(true)
    expect(q.count).toBe(4)
  })

  it('a 401 on the last attempt still gets its refreshed retry', async () => {
    const t = makeTransport({ maxAttempts: 1 })
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[3].headers.get('authorization')).toBe('Bearer b')
  })

  it('the refreshed retry does not consume one of the transient attempts', async () => {
    const t = makeTransport({ maxAttempts: 2 })
    const q = enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => new Response('', { status: 503 }),
      () => jsonResponse({}),
    ])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.count).toBe(5)
  })

  it('a 401 on a token that only the shared store knows refreshes it', async () => {
    const store = createMemoryTokenStore()
    await store.set(KEY, { accessToken: 'shared', expiresAt: Date.now() + 3_600_000 })
    const t = makeTransport({ tokenStore: store })
    const q = enqueueResponses([() => new Response('', { status: 401 }), () => tokenResponse('own'), () => jsonResponse({})])
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(q.requests[2].headers.get('authorization')).toBe('Bearer own')
    expect((await store.get(KEY))?.accessToken).toBe('own')
  })

  it('a refresh never reuses a token that was rejected while its acquisition was still storing it', async () => {
    const memory = createMemoryTokenStore()
    let release: (() => void) | undefined
    const store: TokenStore = {
      get: (key) => memory.get(key),
      set: async (key, token) => {
        if (token.accessToken === 'A') await new Promise<void>((resolve) => (release = resolve))
        await memory.set(key, token)
      },
      delete: (key) => memory.delete(key),
    }
    const issued = ['A', 'B']
    let tokenCalls = 0
    const seen: string[] = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) {
        tokenCalls += 1
        return tokenResponse(issued.shift())
      }
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      seen.push(auth)
      return auth === 'Bearer A' ? new Response('', { status: 401 }) : jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    const first = t.getAccessToken()
    await vi.waitFor(() => expect(release).toBeDefined())
    const call = t.fetch(req('GET', '/stock'))
    await vi.waitFor(() => expect(seen).toEqual(['Bearer A']))
    await new Promise((resolve) => setTimeout(resolve, 20))
    release?.()
    expect((await call).status).toBe(200)
    expect(seen).toEqual(['Bearer A', 'Bearer B'])
    expect(await first).toBe('B')
    expect(tokenCalls).toBe(2)
  })

  it('a second 401 returns its SteveAuthError without waiting for a stalled store delete', async () => {
    const memory = createMemoryTokenStore()
    const store: TokenStore = {
      get: (key) => memory.get(key),
      set: (key, token) => memory.set(key, token),
      delete: (key) => {
        if ((memory.get(key) as { accessToken: string } | undefined)?.accessToken === 'b') {
          return new Promise<void>(() => {})
        }
        return memory.delete(key)
      },
    }
    const t = makeTransport({ tokenStore: store })
    enqueueResponses([
      () => tokenResponse('a'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('b'),
      () => new Response('', { status: 401 }),
    ])
    const outcome = await Promise.race([
      rejection(t.fetch(req('GET', '/stock'))),
      new Promise((resolve) => setTimeout(() => resolve('still waiting for the store'), 200)),
    ])
    expect(outcome).toBeInstanceOf(SteveAuthError)
  })

  it('a late 401 does not delete a token that a newer refresh already stored', async () => {
    const store = createMemoryTokenStore()
    let tokenCalls = 0
    const seen: string[] = []
    const fake = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === TOKEN) {
        tokenCalls += 1
        return tokenResponse('T1')
      }
      const auth = new Headers(init?.headers).get('authorization') ?? ''
      seen.push(auth)
      if (auth === 'Bearer T1') {
        // Another request already refreshed while this one was in flight.
        await store.set(KEY, { accessToken: 'T2', expiresAt: Date.now() + 3_600_000 })
        return new Response('', { status: 401 })
      }
      return jsonResponse({})
    }
    const t = makeTransport({ tokenStore: store, fetch: fake as typeof fetch })
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(tokenCalls).toBe(1)
    expect(seen).toEqual(['Bearer T1', 'Bearer T2'])
  })

  it('a SteveAuthError from the token endpoint propagates without an API call', async () => {
    const t = makeTransport()
    const q = enqueueResponses([() => new Response('bad', { status: 401 })])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveAuthError)
    expect((err as SteveAuthError).attemptedRefresh).toBe(false)
    expect(q.count).toBe(1)
  })
})

describe('API requests: per-endpoint 404 policy', () => {
  it.each([
    ['GET', '/order/STEVE-1'],
    ['GET', '/delivery?filter%5BorderNumber%5D=STEVE-1'],
    ['GET', '/stock?filter%5BproductNumber%5D=A'],
    ['GET', '/product?page=1'],
  ])('%s %s passes the 404 through as a response (one call)', async (method, path) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse({ errors: [] }, { status: 404 })])
    const res = await t.fetch(req(method, path))
    expect(res.status).toBe(404)
    expect(q.count).toBe(2)
  })

  it.each([
    ['GET', '/order?filter%5BorderNumber%5D=A'],
    ['GET', '/delivery/D-1'],
    ['POST', '/order/STEVE-1/cancel'],
  ])('%s %s throws SteveValidationError(not_found) without a retry', async (method, path) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse({}, { status: 404 })])
    const err = await rejection(t.fetch(req(method, path)))
    expect((err as SteveValidationError).reason).toBe('not_found')
    expect(q.count).toBe(2)
  })
})

describe('API requests: 409 body codes', () => {
  const cancel = () => req('POST', '/order/STEVE-0001/cancel')

  it.each([
    ['code=ORDER_NOT_CANCELABLE', cancelNotCancelableCode, 'not_cancelable'],
    ['errorCode=ORDER_NOT_CANCELABLE', cancelNotCancelableErrorCode, 'not_cancelable'],
    ['errors[].code=ORDER_NOT_CANCELABLE', cancelNotCancelableErrorsArray, 'not_cancelable'],
    ['code=ORDER_CANCELLATION_ALREADY_EXISTS', cancelPendingCode, 'cancellation_pending'],
    ['code=ORDER_ALREADY_CANCELED', alreadyCanceledCode, 'already_cancelled'],
    ['errorCode=ORDER_ALREADY_CANCELED', alreadyCanceledErrorCode, 'already_cancelled'],
    ['errors[] ORDER_ALREADY_CANCELED', alreadyCanceledErrorsArray, 'already_cancelled'],
    ['an unrecognised code', unrecognisedCode, 'steve_4xx'],
    ['an empty body', emptyBody, 'steve_4xx'],
    ['an unparsed shape', { errors: 'ORDER_ALREADY_CANCELED' }, 'steve_4xx'],
  ])('cancel 409 with %s -> %s', async (_label, body, reason) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(body, { status: 409 })])
    const err = await rejection(t.fetch(cancel()))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe(reason)
    expect((err as SteveValidationError).op).toBe('cancelOrder')
    expect(q.count).toBe(2)
  })

  it.each([
    ['code', createAlreadyExistsCode, 'already_forwarded'],
    ['error', createAlreadyExistsError, 'already_forwarded'],
    ['errors[].code', createAlreadyExistsErrorsCode, 'already_forwarded'],
    ['errors[].errorCode', createAlreadyExistsErrorsErrorCode, 'already_forwarded'],
    ['plain text', createAlreadyExistsPlainText, 'already_forwarded'],
    ['plain text with a longer code', 'Conflict: NOT_ORDER_ALREADY_EXISTS', 'steve_4xx'],
    ['plain text with a suffixed code', 'ORDER_ALREADY_EXISTS_ELSEWHERE', 'steve_4xx'],
    ['non-matching errors[]', createNonMatchingErrors, 'steve_4xx'],
    ['a null body', null, 'steve_4xx'],
    ['a numeric body', 42, 'steve_4xx'],
  ])('create 409 with ORDER_ALREADY_EXISTS in %s -> %s', async (_label, body, reason) => {
    const t = makeTransport()
    enqueueResponses([
      () => tokenResponse(),
      () =>
        typeof body === 'string'
          ? new Response(body, { status: 409 })
          : jsonResponse(body, { status: 409 }),
    ])
    const err = await rejection(t.fetch(postOrder()))
    expect((err as SteveValidationError).reason).toBe(reason)
  })

  it.each([
    ['a non-JSON body', 'Conflict'],
    ['a non-JSON body naming a code', 'Expected code ORDER_ALREADY_CANCELED but cancellation is pending'],
    ['an empty text body', ''],
  ])('cancel 409 with %s -> steve_4xx', async (_label, text) => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => new Response(text, { status: 409 })])
    const err = await rejection(t.fetch(cancel()))
    expect((err as SteveValidationError).reason).toBe('steve_4xx')
  })

  const cancelInbound = () => req('POST', '/inbound-delivery/ID-0001/cancel')

  it.each([
    ['code=INBOUND_DELIVERY_ALREADY_CANCELED', inboundAlreadyCanceledCode, 'already_cancelled'],
    ['errors[] INBOUND_DELIVERY_ALREADY_CANCELED', inboundAlreadyCanceledErrorsArray, 'already_cancelled'],
    ['code=INBOUND_DELIVERY_NOT_CANCELABLE', inboundNotCancelableCode, 'not_cancelable'],
    ['errors[] INBOUND_DELIVERY_NOT_CANCELABLE', inboundNotCancelableErrorsArray, 'not_cancelable'],
    ['code=AMBIGUOUS_INBOUND_DELIVERY', inboundAmbiguousCode, 'ambiguous_reference'],
    ['errors[] AMBIGUOUS_INBOUND_DELIVERY', inboundAmbiguousErrorsArray, 'ambiguous_reference'],
    ['AMBIGUOUS_INBOUND_DELIVERY next to ALREADY_CANCELED', inboundAmbiguousAndAlreadyCanceled, 'ambiguous_reference'],
    ['an order-cancel code', alreadyCanceledErrorsArray, 'steve_4xx'],
    ['an unrecognised code', unrecognisedCode, 'steve_4xx'],
    ['an empty body', emptyBody, 'steve_4xx'],
  ])('inbound-delivery cancel 409 with %s -> %s', async (_label, body, reason) => {
    const t = makeTransport()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(body, { status: 409 })])
    const err = await rejection(t.fetch(cancelInbound()))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe(reason)
    expect((err as SteveValidationError).op).toBe('cancelInboundDelivery')
    expect(q.count).toBe(2)
  })

  it.each([
    ['a non-JSON body', 'Conflict'],
    ['a non-JSON body naming a code', 'INBOUND_DELIVERY_ALREADY_CANCELED? no, still receiving'],
    ['an empty text body', ''],
  ])('inbound-delivery cancel 409 with %s -> steve_4xx', async (_label, text) => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => new Response(text, { status: 409 })])
    const err = await rejection(t.fetch(cancelInbound()))
    expect((err as SteveValidationError).reason).toBe('steve_4xx')
  })

  it('an inbound-delivery code on an order cancel stays steve_4xx', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(inboundAlreadyCanceledCode, { status: 409 })])
    const err = await rejection(t.fetch(cancel()))
    expect((err as SteveValidationError).reason).toBe('steve_4xx')
  })

  it('a 409 on any other endpoint is steve_4xx even with a known code', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(createAlreadyExistsCode, { status: 409 })])
    const err = await rejection(t.fetch(req('PATCH', '/order/STEVE-1', { body: '{}' })))
    expect((err as SteveValidationError).reason).toBe('steve_4xx')
  })
})

describe('logging', () => {
  it('logs a confirmed ORDER_ALREADY_CANCELED cancel at warn, not error', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(alreadyCanceledErrorsArray, { status: 409 })])
    await rejection(t.fetch(req('POST', '/order/STEVE-1/cancel')))
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'steve.request.idempotent_conflict',
      expect.objectContaining({ reason: 'already_cancelled', httpStatus: 409, attempts: 1 }),
    )
  })

  it('logs a confirmed INBOUND_DELIVERY_ALREADY_CANCELED cancel at warn, not error', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(inboundAlreadyCanceledErrorsArray, { status: 409 })])
    await rejection(t.fetch(req('POST', '/inbound-delivery/ID-1/cancel')))
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'steve.request.idempotent_conflict',
      expect.objectContaining({ reason: 'already_cancelled', httpStatus: 409, attempts: 1 }),
    )
  })

  it.each([
    ['INBOUND_DELIVERY_NOT_CANCELABLE', inboundNotCancelableCode],
    ['AMBIGUOUS_INBOUND_DELIVERY', inboundAmbiguousCode],
    ['unrecognised code', unrecognisedCode],
  ])('keeps error level for an inbound-delivery cancel 409 with %s', async (_label, body) => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(body, { status: 409 })])
    await rejection(t.fetch(req('POST', '/inbound-delivery/ID-1/cancel')))
    expect(logger.error).toHaveBeenCalledWith(
      'steve.request.permanent_error',
      expect.any(Error),
      expect.objectContaining({ attempts: 1, op: 'cancelInboundDelivery', httpStatus: 409 }),
    )
    expect(logger.warn).not.toHaveBeenCalledWith('steve.request.idempotent_conflict', expect.anything())
  })

  it('logs a create ORDER_ALREADY_EXISTS at warn, not error', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(createAlreadyExistsCode, { status: 409 })])
    await rejection(t.fetch(postOrder()))
    expect(logger.error).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith(
      'steve.request.idempotent_conflict',
      expect.objectContaining({ reason: 'already_forwarded' }),
    )
  })

  it.each([
    ['unrecognised code', unrecognisedCode],
    ['empty body', emptyBody],
    ['ORDER_NOT_CANCELABLE', cancelNotCancelableCode],
    ['ORDER_CANCELLATION_ALREADY_EXISTS', cancelPendingCode],
  ])('keeps error level for a cancel 409 with %s', async (_label, body) => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(body, { status: 409 })])
    await rejection(t.fetch(req('POST', '/order/STEVE-1/cancel')))
    expect(logger.error).toHaveBeenCalledWith(
      'steve.request.permanent_error',
      expect.any(Error),
      expect.objectContaining({ attempts: 1, op: 'cancelOrder', httpStatus: 409 }),
    )
    expect(logger.warn).not.toHaveBeenCalledWith('steve.request.idempotent_conflict', expect.anything())
  })

  it('a 4xx whose body holds a street logs status, code and op but not the street', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(streetBody, { status: 422 })])
    const err = await rejection(t.fetch(postOrder()))
    expect((err as SteveValidationError).steveResponseBody).toEqual(streetBody)
    expect(logger.error).toHaveBeenCalledWith(
      'steve.request.permanent_error',
      expect.any(Error),
      expect.objectContaining({ httpStatus: 422, steveErrorCode: 'steve_validation:steve_4xx', op: 'postOrder' }),
    )
    expect(loggedText(logger)).not.toContain(STREET)
  })

  it('a plain-text 4xx body with an "at " line does not reach the logged stack', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([() => tokenResponse(), () => new Response(`invalid street\n    at ${STREET}`, { status: 422 })])
    await rejection(t.fetch(postOrder()))
    expect(loggedText(logger)).not.toContain(STREET)
  })

  it('a 5xx whose body holds a street never logs the street', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(streetBody, { status: 500 }),
      () => jsonResponse(streetBody, { status: 500 }),
      () => jsonResponse(streetBody, { status: 500 }),
    ])
    await rejection(t.fetch(req('GET', '/order/STEVE-1')))
    expect(logger.warn).toHaveBeenCalledWith(
      'steve.request.transient_error',
      expect.objectContaining({ httpStatus: 500 }),
    )
    expect(loggedText(logger)).not.toContain(STREET)
  })

  it('never logs the client secret or the bearer token', async () => {
    const logger = makeLogger()
    const t = makeTransport({ logger })
    enqueueResponses([
      () => tokenResponse('tok_secret_value'),
      () => new Response('', { status: 401 }),
      () => tokenResponse('tok_secret_value_2'),
      () => jsonResponse({}),
      () => new Response('', { status: 408 }),
    ])
    await t.fetch(req('GET', '/stock'))
    await rejection(t.fetch(req('GET', '/stock')))
    const text = loggedText(logger)
    expect(text).not.toContain('secret_b')
    expect(text).not.toContain('tok_secret_value')
    expect(logger.warn).toHaveBeenCalledWith('steve.request.refreshing_token', expect.anything())
    expect(logger.warn).toHaveBeenCalledWith('steve.request.non_retryable_4xx', expect.anything())
    expect(logger.info).toHaveBeenCalledWith('steve.token.acquired', expect.anything())
  })

  it('works with a partial logger', async () => {
    const warn = vi.fn()
    const t = makeTransport({ logger: { warn } })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503 }),
      () => jsonResponse({}, { status: 400 }),
    ])
    await rejection(t.fetch(req('GET', '/stock')))
    expect(warn).toHaveBeenCalled()
  })
})

describe('backoff and Retry-After', () => {
  it('waits with exponential backoff and jitter (plus or minus 20%)', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, initialBackoffMs: 100, jitter: () => 0.5 })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 500 }),
      () => new Response('', { status: 500 }),
      () => jsonResponse({}),
    ])
    await t.fetch(req('GET', '/stock'))
    expect((sleep.mock.calls as unknown[][]).map((c) => c[0])).toEqual([100, 200])
  })

  it('does not sleep after the final attempt', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, initialBackoffMs: 100, maxAttempts: 2 })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 500 }),
      () => new Response('', { status: 500 }),
    ])
    await rejection(t.fetch(req('GET', '/stock')))
    expect(sleep).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['delta-seconds', '2', 2000],
    ['fractional seconds', '0.5', 500],
  ])('uses Retry-After %s as the floor', async (_label, header, expected) => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, initialBackoffMs: 10 })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 429, headers: { 'retry-after': header } }),
      () => jsonResponse({}),
    ])
    await t.fetch(req('GET', '/stock'))
    expect((sleep.mock.calls as unknown[][]).map((c) => c[0])).toContain(expected)
  })

  it('parses an HTTP-date Retry-After', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503, headers: { 'retry-after': 'Tue, 15 Dec 2026 10:00:05 GMT' } }),
      () => jsonResponse({}),
    ])
    await t.fetch(req('GET', '/stock'))
    expect((sleep.mock.calls as unknown[][]).map((c) => c[0])).toContain(5000)
  })

  it.each([
    ['a past HTTP-date', 'Mon, 14 Dec 2026 10:00:00 GMT'],
    ['whitespace only', '   '],
    ['an unparseable value', 'soon'],
    ['a negative number', '-5'],
  ])('falls back to local backoff for %s', async (_label, header) => {
    // Frozen clock: the "past" HTTP-date must stay in the past whenever the suite runs.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-15T10:00:00Z'))
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, initialBackoffMs: 0 })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503, headers: { 'retry-after': header } }),
      () => jsonResponse({}),
    ])
    await t.fetch(req('GET', '/stock'))
    expect(sleep).not.toHaveBeenCalled()
  })

  it('starts the backoff at 250 ms by default', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, jitter: () => 0.5, initialBackoffMs: undefined })
    enqueueResponses([() => tokenResponse(), () => new Response('', { status: 500 }), () => jsonResponse({})])
    await t.fetch(req('GET', '/stock'))
    expect((sleep.mock.calls as unknown[][]).map((c) => c[0])).toContain(250)
  })

  it('uses real timers and random jitter by default', async () => {
    const t = createTransport({
      env: 'sandbox',
      baseUrl: BASE,
      tokenUrl: TOKEN,
      clientId: 'client_a',
      clientSecret: 'secret_b',
      initialBackoffMs: 5,
    })
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 500 }), () => jsonResponse({})])
    const started = Date.now()
    expect((await t.fetch(req('GET', '/stock'))).status).toBe(200)
    expect(Date.now() - started).toBeGreaterThanOrEqual(3)
    expect(q.count).toBe(3)
  })
})

describe('Retry-After cap and aborts during backoff', () => {
  it('gives up at once when Retry-After exceeds maxRetryAfterMs, keeping retryAfterMs', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep, maxRetryAfterMs: 10_000 })
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 429, headers: { 'retry-after': '3600' } }),
    ])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(err).toBeInstanceOf(SteveTransientError)
    expect((err as SteveTransientError).retryAfterMs).toBe(3_600_000)
    expect((err as SteveTransientError).attempts).toBe(1)
    expect(sleep).not.toHaveBeenCalled()
    expect(q.count).toBe(2)
  })

  it('caps Retry-After at 60 s by default', async () => {
    const sleep = vi.fn(async () => {})
    const t = makeTransport({ sleep })
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503, headers: { 'retry-after': '60' } }),
      () => new Response('', { status: 503, headers: { 'retry-after': '61' } }),
    ])
    const err = await rejection(t.fetch(req('GET', '/stock')))
    expect(sleep).toHaveBeenCalledWith(60_000, expect.any(AbortSignal))
    expect((err as SteveTransientError).attempts).toBe(2)
  })

  it('the token endpoint honours the same cap', async () => {
    const t = makeTransport({ maxRetryAfterMs: 1000 })
    const q = enqueueResponses([() => new Response('', { status: 429, headers: { 'retry-after': '5' } })])
    const err = await rejection(t.getAccessToken())
    expect((err as SteveTransientError).retryAfterMs).toBe(5000)
    expect(q.count).toBe(1)
  })

  it('a caller abort during the default backoff ends the wait and sends nothing more', async () => {
    const ac = new AbortController()
    // jitter runs on entry to the backoff, right before the wait: abort shortly after.
    const jitter = () => {
      setTimeout(() => ac.abort(), 20)
      return 0.5
    }
    const t = makeTransport({ initialBackoffMs: 10_000, jitter, sleep: undefined })
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 503 })])
    const started = Date.now()
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect(Date.now() - started).toBeLessThan(5000)
    expect((err as Error).name).toBe('AbortError')
    expect(q.count).toBe(2)
  })

  it('an already aborted signal ends the default backoff at once', async () => {
    const ac = new AbortController()
    // jitter runs right before the wait: abort there so the wait starts aborted.
    const jitter = () => {
      ac.abort()
      return 0.5
    }
    const t = makeTransport({ initialBackoffMs: 10_000, jitter, sleep: undefined })
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 503 })])
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect((err as Error).name).toBe('AbortError')
    expect(q.count).toBe(2)
  })

  it('a custom sleep that returns after an abort still stops the retry', async () => {
    const ac = new AbortController()
    const sleep = vi.fn(async () => {
      ac.abort()
    })
    const t = makeTransport({ sleep, initialBackoffMs: 5 })
    const q = enqueueResponses([() => tokenResponse(), () => new Response('', { status: 503 })])
    const err = await rejection(t.fetch(req('GET', '/stock', { signal: ac.signal })))
    expect((err as Error).name).toBe('AbortError')
    expect(q.count).toBe(2)
  })
})

describe('request counts', () => {
  it('counts every HTTP attempt per method and spec template, including token calls and retries', async () => {
    const t = makeTransport()
    enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 503 }),
      () => jsonResponse({}),
      () => jsonResponse({}),
      () => jsonResponse({}),
      () => jsonResponse({}, { status: 404 }),
    ])
    await t.fetch(req('GET', '/order/A'))
    await t.fetch(req('GET', '/order/B'))
    await t.fetch(req('POST', '/order/A/cancel'))
    await t.fetch(req('GET', '/delivery?filter%5BorderNumber%5D=A'))
    expect(t.requestCounts()).toEqual({
      'POST token': 1,
      'GET /order/{orderNumber}': 3,
      'POST /order/{orderNumber}/cancel': 1,
      'GET /delivery': 1,
    })
  })

  it('returns a snapshot copy the caller cannot mutate', async () => {
    const t = makeTransport()
    enqueueResponses([() => tokenResponse()])
    await t.getAccessToken()
    const snap = t.requestCounts()
    snap['POST token'] = 99
    expect(t.requestCounts()).toEqual({ 'POST token': 1 })
  })
})

describe('config validation', () => {
  it('sends credentials exactly as given (a trailing slash is part of a secret)', async () => {
    const t = makeTransport({ clientId: 'client/', clientSecret: 'c2VjcmV0/' })
    const q = enqueueResponses([() => tokenResponse()])
    await t.getAccessToken()
    expect(Object.fromEntries(new URLSearchParams(q.requests[0].body))).toMatchObject({
      client_id: 'client/',
      client_secret: 'c2VjcmV0/',
    })
  })

  it('normalizes the base URL so a mixed-case host or default port still maps to spec operations', async () => {
    const t = makeTransport({ baseUrl: 'https://Fulfillment-API.sandbox.steve.niceshops.com:443/v2/' })
    enqueueResponses([() => tokenResponse(), () => jsonResponse(cancelNotCancelableCode, { status: 409 })])
    const err = await rejection(
      t.fetch(new Request('https://fulfillment-api.sandbox.steve.niceshops.com/v2/order/STEVE-1/cancel', { method: 'POST' })),
    )
    expect((err as SteveValidationError).reason).toBe('not_cancelable')
    expect((err as SteveValidationError).op).toBe('cancelOrder')
  })

  it('throws on a baseUrl that is not a URL', () => {
    expect(() => makeTransport({ baseUrl: 'not a url' })).toThrow(/baseUrl/)
  })

  it.each([-1, Number.NaN])('throws on maxRetryAfterMs %s', (maxRetryAfterMs) => {
    expect(() => makeTransport({ maxRetryAfterMs })).toThrow(/maxRetryAfterMs/)
  })

  it.each([['clientId'], ['clientSecret'], ['baseUrl'], ['tokenUrl']] as const)('throws on a missing %s', (key) => {
    expect(() => makeTransport({ [key]: '' })).toThrow(key)
  })

  it.each(['https://authentication-api.steve.niceshops.com', 'https://authentication-api.steve.niceshops.com/'])(
    'throws when tokenUrl %s has no path',
    (tokenUrl) => {
      expect(() => makeTransport({ tokenUrl })).toThrow(/tokenUrl/)
    },
  )

  it.each([
    ['baseUrl', 'https://user:pw_secret@ not a url'],
    ['tokenUrl', 'https://user:pw_secret@ not a url'],
    ['tokenUrl', 'https://user:pw_secret@authentication-api.steve.niceshops.com/'],
  ] as const)('a %s error names the option but never echoes the value', (key, value) => {
    let message = ''
    try {
      makeTransport({ [key]: value })
    } catch (err) {
      message = (err as Error).message
    }
    expect(message).toContain(key)
    expect(message).not.toContain('pw_secret')
  })

  it('throws on a tokenUrl that is not a URL', () => {
    expect(() => makeTransport({ tokenUrl: 'not a url' })).toThrow(/tokenUrl/)
  })

  it('strips a trailing slash from baseUrl and tokenUrl', async () => {
    const t = makeTransport({ baseUrl: `${BASE}/`, tokenUrl: `${TOKEN}/` })
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse({})])
    await t.fetch(req('GET', '/stock'))
    expect(q.requests[0].url).toBe(TOKEN)
    expect(t.requestCounts()).toEqual({ 'POST token': 1, 'GET /stock': 1 })
  })

  it.each([0, -1, 1.5, Number.NaN])('throws on maxAttempts %s', (maxAttempts) => {
    expect(() => makeTransport({ maxAttempts })).toThrow(/maxAttempts/)
  })

  it.each([0, -1, Number.POSITIVE_INFINITY, Number.NaN])('throws on timeoutMs %s', (timeoutMs) => {
    expect(() => makeTransport({ timeoutMs })).toThrow(/timeoutMs/)
  })

  it.each([-1, Number.NaN])('throws on initialBackoffMs %s', (initialBackoffMs) => {
    expect(() => makeTransport({ initialBackoffMs })).toThrow(/initialBackoffMs/)
  })
})
