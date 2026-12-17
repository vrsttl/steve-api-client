import { HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import {
  chunkUnique,
  createSteveClient,
  STEVE_ENVIRONMENTS,
  steveQuerySerializer,
  type SteveClientOptions,
} from '../src/client.js'
import { SteveError, SteveTransientError, SteveValidationError } from '../src/errors.js'
import type { SteveEnv } from '../src/generated/operations.js'
import {
  cancelNotCancelableCode,
} from './fixtures/conflict-409.fixture.js'
import {
  deliveryMultiOrderPage,
  emptyPage,
  envelopeWithoutData,
  expenseN3Sk,
  makeOrderListItem,
  orderListEnvelopeWithoutData,
  orderListPage,
  orderListPageSizeTooLargeBody,
  productBareArray,
  productPage1Full,
  productPage2Partial,
  productPageShort,
  stockPage,
} from './fixtures/collections.fixture.js'
import {
  enqueueResponses,
  jsonResponse,
  PROD_BASE,
  PROD_TOKEN,
  SANDBOX_BASE as BASE,
  SANDBOX_TOKEN,
  tokenResponse,
  useMswServer,
} from './helpers/msw.js'

useMswServer()

const SHOP = 'test_steve_xi'

function makeClient<E extends SteveEnv = 'sandbox'>(opts: Partial<SteveClientOptions<E>> = {}) {
  return createSteveClient<E>({
    env: 'sandbox' as E,
    clientId: 'client_a',
    clientSecret: 'secret_b',
    shopCode: SHOP,
    initialBackoffMs: 0,
    jitter: () => 1,
    ...opts,
  })
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('expected a rejection')
    },
    (e: unknown) => e,
  )
}

const query = (url: string) => Object.fromEntries(new URL(url).searchParams)
const rawQuery = (url: string) => new URL(url).search.slice(1)

describe('createSteveClient: environments and config', () => {
  it('passes tokenStoreTimeoutMs through to the transport', async () => {
    const steve = makeClient({
      tokenStoreTimeoutMs: 10,
      // Answers after 300 ms, well inside the 2 000 ms default: only the
      // forwarded 10 ms timeout turns this into a miss and a fresh token.
      tokenStore: {
        get: () =>
          new Promise((resolve) =>
            setTimeout(() => resolve({ accessToken: 'tok_store', expiresAt: Date.now() + 3_600_000 }), 300),
          ),
        set: () => undefined,
        delete: () => undefined,
      },
    })
    enqueueResponses([() => tokenResponse('tok_live')], BASE, SANDBOX_TOKEN)
    expect(await steve.getAccessToken()).toBe('tok_live')
  })

  it('passes maxRetryAfterMs through to the transport', async () => {
    const steve = makeClient({ maxRetryAfterMs: 1000 })
    const q = enqueueResponses(
      [() => tokenResponse(), () => new Response('', { status: 429, headers: { 'retry-after': '30' } })],
      BASE,
      SANDBOX_TOKEN,
    )
    const err = await rejection(steve.listStockByProductNumbers(['P-1']))
    expect((err as SteveTransientError).retryAfterMs).toBe(30_000)
    expect(q.count).toBe(2)
  })

  it('exposes the documented prod and sandbox hosts', () => {
    expect(STEVE_ENVIRONMENTS).toEqual({
      prod: {
        baseUrl: 'https://fulfillment-api.steve.niceshops.com/v2',
        tokenUrl: 'https://authentication-api.steve.niceshops.com/oauth/token',
      },
      sandbox: {
        baseUrl: 'https://fulfillment-api.sandbox.steve.niceshops.com/v2',
        tokenUrl: 'https://authentication-api.sandbox.steve.niceshops.com/oauth/token',
      },
    })
  })

  it('talks to the prod hosts for env "prod"', async () => {
    const client = makeClient<'prod'>({ env: 'prod' })
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(productPageShort)], PROD_BASE, PROD_TOKEN)
    await client.api.GET('/product', { params: { query: { 'filter[shopCode]': SHOP } } })
    expect(q.requests.map((r) => new URL(r.url).origin)).toEqual([
      new URL(PROD_TOKEN).origin,
      new URL(PROD_BASE).origin,
    ])
    expect(client.env).toBe('prod')
    expect(client.shopCode).toBe(SHOP)
  })

  it('talks to the sandbox hosts for env "sandbox"', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(productPageShort)])
    await client.api.GET('/product', {})
    expect(q.requests[0].url).toBe(SANDBOX_TOKEN)
    expect(q.requests[1].url.startsWith(`${BASE}/product`)).toBe(true)
  })

  it('accepts baseUrl and tokenUrl overrides (proxies, mocks)', async () => {
    const client = makeClient({ baseUrl: 'https://proxy.example/v2', tokenUrl: 'https://proxy.example/oauth/token' })
    const q = enqueueResponses(
      [() => tokenResponse(), () => jsonResponse({})],
      'https://proxy.example/v2',
      'https://proxy.example/oauth/token',
    )
    await client.api.GET('/stock', {})
    expect(q.count).toBe(2)
    expect(client.requestCounts()).toEqual({ 'POST token': 1, 'GET /stock': 1 })
  })

  it('rejects an unknown env', () => {
    expect(() => makeClient({ env: 'staging' as never })).toThrow(/env/)
  })

  it('rejects a missing shopCode', () => {
    expect(() => makeClient({ shopCode: '' })).toThrow(/shopCode/)
  })

  it('forwards transport options (validation reaches the transport)', () => {
    expect(() => makeClient({ maxAttempts: 0 })).toThrow(/maxAttempts/)
  })

  it('getAccessToken and requestCounts come from the transport', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse('tok_c')])
    expect(await client.getAccessToken()).toBe('tok_c')
    expect(client.requestCounts()).toEqual({ 'POST token': 1 })
  })
})

describe('typed client', () => {
  it('GET /order/{orderNumber} returns typed data with the bearer token', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse('tok_t'), () => jsonResponse(makeOrderListItem('STEVE-1'))])
    const { data, response } = await client.api.GET('/order/{orderNumber}', {
      params: { path: { orderNumber: 'STEVE 1' }, query: { shopCode: SHOP } },
    })
    expect(response.status).toBe(200)
    expect(data?.orderNumber).toBe('STEVE-1')
    expect(q.requests[1].url).toBe(`${BASE}/order/STEVE%201?shopCode=${SHOP}`)
    expect(q.requests[1].headers.get('authorization')).toBe('Bearer tok_t')
  })

  it('a 404 on GET /order/{orderNumber} is a response, not an exception', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({ errors: [] }, { status: 404 })])
    const { data, error, response } = await client.api.GET('/order/{orderNumber}', {
      params: { path: { orderNumber: 'STEVE-404' } },
    })
    expect(data).toBeUndefined()
    expect(error).toEqual({ errors: [] })
    expect(response.status).toBe(404)
  })

  it('a cancel 409 throws a typed SteveValidationError', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(cancelNotCancelableCode, { status: 409 })])
    const err = await rejection(
      client.api.POST('/order/{orderNumber}/cancel', { params: { path: { orderNumber: 'STEVE-1' } } }),
    )
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe('not_cancelable')
  })

  it('reaches the sandbox-only stock/add operation on a sandbox client', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse({})])
    await client.api.POST('/product/{productNumber}/stock/add', {
      params: { path: { productNumber: 'effeuno-n3' } },
      body: {} as never,
    })
    expect(q.requests[1].url).toBe(`${BASE}/product/effeuno-n3/stock/add`)
  })

  it('sends delivery-expense parcel sizes as integer query params with the shop code', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(expenseN3Sk)])
    const { data } = await client.api.GET('/delivery-expense', {
      params: {
        query: { shopCode: SHOP, countryCode: 'SK', weight: 26800, length: 680, width: 530, height: 395 },
      },
    })
    expect(query(q.requests[1].url)).toEqual({
      shopCode: SHOP,
      countryCode: 'SK',
      weight: '26800',
      length: '680',
      width: '530',
      height: '395',
    })
    expect(data?.data?.map((e) => e.deliveryServiceCode)).toEqual(['post_at', 'dachser'])
  })

  it('a non-2xx delivery-expense answer throws', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({ errors: [] }, { status: 422 })])
    const err = await rejection(
      client.api.GET('/delivery-expense', {
        params: { query: { countryCode: 'XX', weight: 1, length: 1, width: 1, height: 1 } },
      }),
    )
    expect(err).toBeInstanceOf(SteveValidationError)
  })
})

describe('steveQuerySerializer', () => {
  it('encodes keys and values, keeps commas literal in filter values, skips empty values', () => {
    expect(
      steveQuerySerializer({
        'filter[orderNumber]': 'A 1,B/2',
        search: 'a,b&c',
        page: 2,
        flag: true,
        skipped: undefined,
        nil: null,
      }),
    ).toBe('filter%5BorderNumber%5D=A%201,B%2F2&search=a%2Cb%26c&page=2&flag=true')
  })

  it('serializes an empty or missing query to ""', () => {
    expect(steveQuerySerializer({})).toBe('')
    expect(steveQuerySerializer(undefined)).toBe('')
  })
})

describe('chunkUnique', () => {
  it('dedupes in first-seen order and chunks', () => {
    expect(chunkUnique(['a', 'b', 'a', 'c', 'd'], 2)).toEqual([['a', 'b'], ['c', 'd']])
    expect(chunkUnique([], 100)).toEqual([])
  })

  it('rejects a non-positive chunk size', () => {
    expect(() => chunkUnique(['a'], 0)).toThrow(/size/)
  })
})

describe('paginate / listAll', () => {
  const productPages = (client: ReturnType<typeof makeClient>, pageSize?: number, maxPages?: number) =>
    client.listAll(
      ({ page, pageSize: size }) =>
        client.api.GET('/product', {
          params: { query: { 'filter[shopCode]': SHOP, page, pageSize: size, paginationMode: 'totalCount' } },
        }),
      { pageSize, maxPages },
    )

  it('rejects a later page that came back OK without a payload instead of truncating', async () => {
    const client = makeClient()
    const pages = [
      { data: productPage1Full, response: new Response(null, { status: 200 }) },
      { data: undefined, response: new Response(null, { status: 200 }) },
    ]
    const err = await rejection(
      client.listAll(async ({ page }) => pages[page - 1] as never, { pageSize: 2 }),
    )
    expect(err).toBeInstanceOf(SteveError)
    expect((err as SteveError).steveErrorCode).toBe('page_failed')
  })

  it('rejects a later page whose payload is null, but keeps an explicit empty page', async () => {
    const client = makeClient()
    const nullPages = [
      { data: productPage1Full, response: new Response(null, { status: 200 }) },
      { data: null, response: new Response(null, { status: 200 }) },
    ]
    const err = await rejection(
      client.listAll(async ({ page }) => nullPages[page - 1] as never, { pageSize: 2 }),
    )
    expect((err as SteveError).steveErrorCode).toBe('page_failed')
    const emptyPages = [
      { data: productPage1Full, response: new Response(null, { status: 200 }) },
      { data: { data: [] }, response: new Response(null, { status: 200 }) },
    ]
    const items = await client.listAll(async ({ page }) => emptyPages[page - 1] as never, { pageSize: 2 })
    expect(items).toHaveLength(2)
  })

  it('accepts a later page that is a bare array', async () => {
    const client = makeClient()
    const pages = [
      { data: ['a', 'b'], response: new Response(null, { status: 200 }) },
      { data: ['c'], response: new Response(null, { status: 200 }) },
    ]
    expect(await client.listAll(async ({ page }) => pages[page - 1] as never, { pageSize: 2 })).toEqual(['a', 'b', 'c'])
  })

  it.each([
    ['envelope data that is not an array', { data: {} }],
    ['a primitive payload', 'not a page'],
    ['an envelope without data', { pagination: { totalCount: 3 } }],
  ])('rejects a later page with %s', async (_label, payload) => {
    const client = makeClient()
    const pages = [
      { data: productPage1Full, response: new Response(null, { status: 200 }) },
      { data: payload, response: new Response(null, { status: 200 }) },
    ]
    const err = await rejection(client.listAll(async ({ page }) => pages[page - 1] as never, { pageSize: 2 }))
    expect((err as SteveError).steveErrorCode).toBe('page_failed')
  })

  it('rejects a page that came back as a non-OK response instead of truncating', async () => {
    const client = makeClient()
    const pages = [
      { data: productPage1Full, response: new Response(null, { status: 200 }) },
      { data: undefined, response: new Response(null, { status: 503 }) },
    ]
    const err = await rejection(
      client.listAll(async ({ page }) => pages[page - 1] as never, { pageSize: 2 }),
    )
    expect(err).toBeInstanceOf(SteveError)
    expect((err as SteveError).steveErrorCode).toBe('page_failed')
    expect((err as SteveError).message).toBe('HTTP 503 on page 2; refusing to return a partial collection')
  })

  it('returns a single short page', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(productPageShort)])
    const items = await productPages(client)
    expect(items.map((p) => p.productNumber)).toEqual(['ambrosio-sorrentina-12500g', 'guglielmi-arso-250ml'])
    expect(query(q.requests[1].url)).toEqual({
      'filter[shopCode]': SHOP,
      page: '1',
      pageSize: '100',
      paginationMode: 'totalCount',
    })
  })

  it('keeps paging while pages come back full and stops on the short page', async () => {
    const client = makeClient()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(productPage1Full),
      () => jsonResponse(productPage2Partial),
    ])
    const items = await productPages(client, 2)
    expect(items).toHaveLength(3)
    expect(q.requests.slice(1).map((r) => query(r.url).page)).toEqual(['1', '2'])
  })

  it('handles a catalog that exactly fills the last page (empty page ends it)', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(productPage1Full), () => jsonResponse(emptyPage)])
    expect(await productPages(client, 2)).toHaveLength(2)
  })

  it('throws at the hard page cap instead of returning a truncated list', async () => {
    const client = makeClient()
    enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(productPage1Full),
      () => jsonResponse(productPage1Full),
    ])
    const err = await rejection(productPages(client, 2, 2))
    expect(err).toBeInstanceOf(SteveError)
    expect((err as SteveError).steveErrorCode).toBe('page_cap_reached')
  })

  it('treats a 404 on page 1 as empty', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({}, { status: 404 })])
    expect(await productPages(client)).toEqual([])
  })

  it('throws on a 404 past page 1 instead of truncating', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(productPage1Full), () => jsonResponse({}, { status: 404 })])
    const err = await rejection(productPages(client, 2))
    expect(err).toBeInstanceOf(SteveValidationError)
    expect((err as SteveValidationError).reason).toBe('not_found')
    expect((err as SteveValidationError).details).toEqual({ page: 2 })
  })

  it('reads an envelope without data as an empty page and a bare array as items', async () => {
    const client = makeClient()
    enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(envelopeWithoutData),
      () => jsonResponse(productBareArray),
    ])
    expect(await productPages(client)).toEqual([])
    expect(await productPages(client)).toEqual(productBareArray)
  })

  it.each([
    [500, '100'],
    [0, '1'],
    [-3, '1'],
  ])('clamps pageSize %i to %s', async (pageSize, sent) => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(envelopeWithoutData)])
    await productPages(client, pageSize)
    expect(query(q.requests[1].url).pageSize).toBe(sent)
  })

  it.each([1.5, Number.NaN, Number.POSITIVE_INFINITY])('rejects a non-integer pageSize %s before any call', async (pageSize) => {
    const client = makeClient()
    const q = enqueueResponses([])
    const err = await rejection(productPages(client, pageSize))
    expect((err as SteveValidationError).reason).toBe('invalid_page_size')
    expect(q.count).toBe(0)
  })

  it('rejects a non-positive maxPages', async () => {
    const client = makeClient()
    const err = await rejection(productPages(client, 100, 0))
    expect((err as Error).message).toMatch(/maxPages/)
  })

  it('paginate is a lazy async iterator the caller can stop early', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(productPage1Full)])
    const seen: unknown[] = []
    for await (const item of client.paginate(
      ({ page, pageSize }) => client.api.GET('/product', { params: { query: { page, pageSize } } }),
      { pageSize: 2 },
    )) {
      seen.push(item)
      break
    }
    expect(seen).toHaveLength(1)
    expect(q.count).toBe(2)
  })
})

describe('listOrdersByNumbers', () => {
  it('returns [] without any HTTP call for empty input', async () => {
    const client = makeClient()
    const q = enqueueResponses([])
    expect(await client.listOrdersByNumbers([])).toEqual([])
    expect(q.count).toBe(0)
  })

  it('requests GET /order with a raw-comma filter, encoded brackets, pageSize 100 and filter[shopCode]', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(orderListPage(['STEVE-1', 'STEVE-2']))])
    const orders = await client.listOrdersByNumbers(['STEVE-1', 'STEVE-2', 'STEVE-1'])
    expect(orders.map((o) => o.orderNumber)).toEqual(['STEVE-1', 'STEVE-2'])
    expect(rawQuery(q.requests[1].url)).toBe(
      `filter%5BorderNumber%5D=STEVE-1,STEVE-2&filter%5BshopCode%5D=${SHOP}&page=1&pageSize=100`,
    )
  })

  it('leaves unknown numbers absent', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(orderListPage(['STEVE-1']))])
    expect((await client.listOrdersByNumbers(['STEVE-1', 'STEVE-9'])).map((o) => o.orderNumber)).toEqual(['STEVE-1'])
  })

  it('dedupes and chunks 150 numbers into requests of 100 and 50', async () => {
    const client = makeClient()
    const numbers = Array.from({ length: 150 }, (_, i) => `S-${i}`)
    const q = enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(orderListPage(numbers.slice(0, 100))),
      () => jsonResponse(orderListPage(numbers.slice(100))),
    ])
    const orders = await client.listOrdersByNumbers([...numbers, ...numbers.slice(0, 10)])
    expect(orders).toHaveLength(150)
    const sent = q.requests.slice(1).map((r) => query(r.url)['filter[orderNumber]'].split(','))
    expect(sent.map((s) => s.length)).toEqual([100, 50])
  })

  it('follows pagination while a page is full and the chunk is not yet covered', async () => {
    const client = makeClient()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(orderListPage(['A', 'B'], 1, 2)),
      () => jsonResponse(orderListPage(['C'], 2, 2)),
    ])
    const orders = await client.listOrdersByNumbers(['A', 'B', 'C'], { pageSize: 2 })
    expect(orders.map((o) => o.orderNumber)).toEqual(['A', 'B', 'C'])
    expect(q.count).toBe(3)
  })

  it('stops once every requested number is covered, even on a full page', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(orderListPage(['A', 'B'], 1, 2))])
    await client.listOrdersByNumbers(['A', 'B'], { pageSize: 2 })
    expect(q.count).toBe(2)
  })

  it('throws at the per-chunk page cap when the server ignores paging', async () => {
    const client = makeClient()
    enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(orderListPage(['A'], 1, 1)),
      () => jsonResponse(orderListPage(['A'], 2, 1)),
      () => jsonResponse(orderListPage(['A'], 3, 1)),
    ])
    const err = await rejection(client.listOrdersByNumbers(['A', 'B'], { pageSize: 1 }))
    expect((err as SteveError).steveErrorCode).toBe('page_cap_reached')
  })

  it('throws when the response carries an order that was not requested (filter ignored)', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse(orderListPage(['STEVE-1', 'OTHER']))])
    const err = await rejection(client.listOrdersByNumbers(['STEVE-1']))
    expect((err as SteveError).steveErrorCode).toBe('order_batch_unexpected_order_number')
    expect((err as Error).message).toContain('OTHER')
  })

  it('treats an item without a string orderNumber as unexpected', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({ data: [{ status: 'processing' }] })])
    const err = await rejection(client.listOrdersByNumbers(['STEVE-1']))
    expect((err as SteveError).steveErrorCode).toBe('order_batch_unexpected_order_number')
  })

  it('treats a null item as unexpected instead of throwing a TypeError', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({ data: [null] })])
    const err = await rejection(client.listOrdersByNumbers(['STEVE-1']))
    expect((err as SteveError).steveErrorCode).toBe('order_batch_unexpected_order_number')
  })

  it('tolerates an envelope without data and a bare-array response', async () => {
    const client = makeClient()
    enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(orderListEnvelopeWithoutData),
      () => jsonResponse([makeOrderListItem('STEVE-1')]),
    ])
    expect(await client.listOrdersByNumbers(['STEVE-1'])).toEqual([])
    expect(await client.listOrdersByNumbers(['STEVE-1'])).toHaveLength(1)
  })

  it('does not retry a 404 or a 400 on the collection endpoint', async () => {
    const client = makeClient()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse({}, { status: 404 }),
      () => jsonResponse(orderListPageSizeTooLargeBody, { status: 400 }),
    ])
    expect(((await rejection(client.listOrdersByNumbers(['A']))) as SteveValidationError).reason).toBe('not_found')
    expect(((await rejection(client.listOrdersByNumbers(['A']))) as SteveValidationError).httpStatus).toBe(400)
    expect(q.count).toBe(3)
  })

  it('retries a 5xx on the collection endpoint and then succeeds', async () => {
    const client = makeClient()
    const q = enqueueResponses([
      () => tokenResponse(),
      () => new Response('', { status: 502 }),
      () => jsonResponse(orderListPage(['A'])),
    ])
    expect(await client.listOrdersByNumbers(['A'])).toHaveLength(1)
    expect(q.count).toBe(3)
  })

  it('surfaces a persistent network failure as SteveTransientError', async () => {
    const client = makeClient({ maxAttempts: 2 })
    enqueueResponses([() => tokenResponse(), () => HttpResponse.error(), () => HttpResponse.error()])
    expect(await rejection(client.listOrdersByNumbers(['A']))).toBeInstanceOf(SteveTransientError)
  })
})

describe('listDeliveriesByOrderNumbers', () => {
  it('returns [] without HTTP for empty input', async () => {
    const client = makeClient()
    const q = enqueueResponses([])
    expect(await client.listDeliveriesByOrderNumbers([])).toEqual([])
    expect(q.count).toBe(0)
  })

  it('sends filter[orderNumber] and shopCode and returns every delivery', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(deliveryMultiOrderPage)])
    const deliveries = await client.listDeliveriesByOrderNumbers(['STEVE-0001', 'STEVE-0002'])
    expect(deliveries.map((d) => d.number)).toEqual(['D-1', 'D-2', 'D-3'])
    expect(rawQuery(q.requests[1].url)).toBe(
      `filter%5BorderNumber%5D=STEVE-0001,STEVE-0002&shopCode=${SHOP}&page=1&pageSize=100`,
    )
  })

  it('chunks more than 100 unique numbers and pages within a chunk', async () => {
    const client = makeClient()
    const numbers = Array.from({ length: 101 }, (_, i) => `S-${i}`)
    const full = { data: [{ number: 'D-a', orderNumber: 'S-0' }, { number: 'D-b', orderNumber: 'S-0' }] }
    const q = enqueueResponses([
      () => tokenResponse(),
      () => jsonResponse(full),
      () => jsonResponse({ data: [] }),
      () => jsonResponse({ data: [{ number: 'D-c', orderNumber: 'S-100' }] }),
    ])
    const deliveries = await client.listDeliveriesByOrderNumbers(numbers, { pageSize: 2 })
    expect(deliveries.map((d) => d.number)).toEqual(['D-a', 'D-b', 'D-c'])
    expect(q.requests.slice(1).map((r) => query(r.url).page)).toEqual(['1', '2', '1'])
  })

  it('treats a 404 as no deliveries', async () => {
    const client = makeClient()
    enqueueResponses([() => tokenResponse(), () => jsonResponse({}, { status: 404 })])
    expect(await client.listDeliveriesByOrderNumbers(['STEVE-1'])).toEqual([])
  })
})

describe('listStockByProductNumbers / listProductsByProductNumbers', () => {
  it('reads stock with filter[productNumber] and filter[shopCode]', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(stockPage)])
    const stock = await client.listStockByProductNumbers(['effeuno-n3', 'effeuno-n4'])
    expect(stock.map((s) => s.available)).toEqual([3, 0])
    expect(rawQuery(q.requests[1].url)).toBe(
      `filter%5BproductNumber%5D=effeuno-n3,effeuno-n4&filter%5BshopCode%5D=${SHOP}&page=1&pageSize=100`,
    )
  })

  it('reads products with filter[productNumber] and filter[shopCode]', async () => {
    const client = makeClient()
    const q = enqueueResponses([() => tokenResponse(), () => jsonResponse(productPageShort)])
    const products = await client.listProductsByProductNumbers(['ambrosio-sorrentina-12500g', 'guglielmi-arso-250ml'])
    expect(products).toHaveLength(2)
    expect(query(q.requests[1].url)['filter[productNumber]']).toBe('ambrosio-sorrentina-12500g,guglielmi-arso-250ml')
    expect(query(q.requests[1].url)['filter[shopCode]']).toBe(SHOP)
  })

  it('returns [] without HTTP for empty input', async () => {
    const client = makeClient()
    const q = enqueueResponses([])
    expect(await client.listStockByProductNumbers([])).toEqual([])
    expect(await client.listProductsByProductNumbers([])).toEqual([])
    expect(q.count).toBe(0)
  })
})
