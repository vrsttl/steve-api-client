import { http, type DefaultBodyType, type StrictRequest } from 'msw'
import { setupServer } from 'msw/node'
import { afterAll, afterEach, beforeAll } from 'vitest'

export const SANDBOX_BASE = 'https://fulfillment-api.sandbox.steve.niceshops.com/v2'
export const SANDBOX_TOKEN = 'https://authentication-api.sandbox.steve.niceshops.com/oauth/token'
export const PROD_BASE = 'https://fulfillment-api.steve.niceshops.com/v2'
export const PROD_TOKEN = 'https://authentication-api.steve.niceshops.com/oauth/token'

export const server = setupServer()

/** Requests that found the response queue empty; checked after every test. */
const overflow: string[] = []

/** Registers MSW lifecycle hooks for the calling test file. */
export function useMswServer(): void {
  beforeAll(() => server.listen({ onUnhandledFrame: 'error' }))
  afterEach(() => {
    server.resetHandlers()
    const extra = overflow.splice(0)
    // MSW answers a throwing handler with HTTP 500, which the transport would
    // retry, so an extra call has to fail the test from here.
    if (extra.length > 0) throw new Error(`unexpected extra calls: ${extra.join(', ')}`)
  })
  afterAll(() => server.close())
}

export interface RecordedRequest {
  method: string
  url: string
  headers: Headers
  body: string
}

export interface Queue {
  readonly count: number
  readonly requests: RecordedRequest[]
}

/**
 * One handler for both the token endpoint and every API path of `base`; each
 * incoming request consumes the next response in order. Extra calls fail the
 * test.
 */
export function enqueueResponses(
  impls: Array<() => Response | Promise<Response>>,
  base = SANDBOX_BASE,
  token = SANDBOX_TOKEN,
): Queue {
  const queue = [...impls]
  const state = { count: 0, requests: [] as RecordedRequest[] }
  const handler = async ({ request }: { request: StrictRequest<DefaultBodyType> }) => {
    state.count += 1
    state.requests.push({
      method: request.method,
      url: request.url,
      headers: request.headers,
      body: await request.clone().text(),
    })
    const next = queue.shift()
    if (!next) {
      // A fixed route label: the URL itself can carry a token or a secret.
      overflow.push(`${request.method} ${request.url.startsWith(token) ? 'token endpoint' : 'API endpoint'}`)
      return new Response('unexpected extra call', { status: 418 })
    }
    return next()
  }
  server.use(http.all(`${base}/*`, handler), http.all(base, handler), http.all(token, handler))
  return state
}

export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
    ...init,
  })
}

export function tokenResponse(token = 'tok_123', expiresIn = 3600): Response {
  return jsonResponse({ access_token: token, token_type: 'Bearer', expires_in: expiresIn })
}
