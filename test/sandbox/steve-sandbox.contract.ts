/**
 * Weekly live contract test against the real Steve SANDBOX (read-only, about 30 calls).
 *
 * Covers every read endpoint steve-mcp's tools call, with the query shapes those tools send,
 * including the date and date-time filter formats (Steve wants `Y-m-d` and `Y-m-d\TH:i:sP`;
 * the 2026-12-16 date bug passed every mock and failed only here). Behaviour the spec does not
 * show (a 404 that means "empty", a filter that is silently ignored) fails this suite.
 *
 * Never prod: the client is built for env 'sandbox' only and the test refuses any other host.
 * Run: `pnpm contract:sandbox` with STEVE_SANDBOX_CLIENT_ID, STEVE_SANDBOX_CLIENT_SECRET and
 * STEVE_SANDBOX_SHOP_CODE. Writes the call count to $STEVE_CONTRACT_REPORT when set.
 */
import { writeFileSync } from 'node:fs'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { STEVE_ENVIRONMENTS, createSteveClient, type SteveClient } from '../../src/client.js'

type Sandbox = SteveClient<'sandbox'>
interface Result {
  data?: unknown
  response: Response
}

const DAY = 86_400_000
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10)
/** Steve's date-time filter format, Y-m-d\TH:i:sP. */
const steveDateTime = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}+00:00`
const NOW = Date.now()
/** The status values steve-mcp's tools send (src/tools/orders.ts, inbound.ts in steve-mcp). */
const ORDER_STATUSES = ['new', 'processing', 'delivered', 'deleted', 'canceled', 'locked', 'examination', 'redacted']
const INBOUND_STATUSES = ['open', 'in_progress', 'completed', 'deleted']
/**
 * Reads the sandbox could not answer, with the reason: 403 PERMISSIONS_MISSING (the sandbox
 * credentials lack that permission) or a 5xx after retries (a Steve-side outage). Neither is a
 * contract break this repository can fix, so both are reported, not failed.
 */
const skipped: string[] = []

/** Vitest's context skip: marks the test skipped (never a silent pass). */
type Skip = (note?: string) => never

/** Runs a read; a 403 PERMISSIONS_MISSING or a 5xx is recorded and skips the test. */
async function read<T>(skip: Skip, label: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    const status = (err as { httpStatus?: number }).httpStatus
    let reason: string | undefined
    if (status === 403 && String((err as Error).message).includes('PERMISSIONS_MISSING')) reason = '403 PERMISSIONS_MISSING'
    else if (status !== undefined && status >= 500) reason = `HTTP ${status}`
    if (!reason) throw err
    skipped.push(`${label} (${reason})`)
    return skip(`${label}: ${reason}`)
  }
}

/** The sandbox has no record to read this from: recorded and skipped, never a silent pass. */
function need(skip: Skip, id: string | undefined, label: string): string {
  if (id) return id
  skipped.push(`${label} (no sandbox data)`)
  return skip(`${label}: no sandbox data`)
}
const FAR_FUTURE = NOW + 3650 * DAY

function rows(data: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(data)) return data as Record<string, unknown>[]
  const inner = (data as { data?: unknown } | undefined)?.data
  return Array.isArray(inner) ? (inner as Record<string, unknown>[]) : undefined
}

/**
 * A 2xx, or (when allowed) the 404 Steve uses for "nothing there". Only the operations in
 * NOT_FOUND_AS_EMPTY (src/endpoints.ts) ever hand a 404 back; every other 404 throws.
 */
function expectAnswer(result: Result, emptyOk = false): Record<string, unknown>[] {
  const { status } = result.response
  if (emptyOk && status === 404) return []
  expect(result.response.ok, `HTTP ${status}`).toBe(true)
  return rows(result.data) ?? []
}

function expectCollection(result: Result, emptyOk = false): Record<string, unknown>[] {
  const list = expectAnswer(result, emptyOk)
  if (result.response.status !== 404) expect(rows(result.data), 'collection payload').toBeDefined()
  return list
}

function firstString(list: Record<string, unknown>[], key: string): string | undefined {
  const hit = list.find((row) => typeof row[key] === 'string' && (row[key] as string).length > 0)
  return hit ? (hit[key] as string) : undefined
}

const ids: Record<string, string | undefined> = {}
let steve: Sandbox
const extraClients: Sandbox[] = []

beforeAll(() => {
  const clientId = process.env.STEVE_SANDBOX_CLIENT_ID
  const clientSecret = process.env.STEVE_SANDBOX_CLIENT_SECRET
  const shopCode = process.env.STEVE_SANDBOX_SHOP_CODE
  if (!clientId || !clientSecret || !shopCode) {
    throw new Error('STEVE_SANDBOX_CLIENT_ID, STEVE_SANDBOX_CLIENT_SECRET and STEVE_SANDBOX_SHOP_CODE are required')
  }
  expect(STEVE_ENVIRONMENTS.sandbox.baseUrl).toMatch(/\.sandbox\.steve\.niceshops\.com\//)
  // The sandbox is slower than prod (delivery-expense took over 15 s); 45 s per attempt.
  steve = createSteveClient({ env: 'sandbox', clientId, clientSecret, shopCode, maxAttempts: 2, timeoutMs: 45_000 })
})

afterAll(() => {
  if (!steve) return
  const counts: Record<string, number> = { ...steve.requestCounts() }
  for (const extra of extraClients) {
    for (const [key, n] of Object.entries(extra.requestCounts())) counts[key] = (counts[key] ?? 0) + n
  }
  const calls = Object.values(counts).reduce((sum, n) => sum + n, 0)
  console.log(`steve-sandbox-contract calls=${calls} skipped=${skipped.join(',') || 'none'}`)
  const report = process.env.STEVE_CONTRACT_REPORT
  if (report) writeFileSync(report, `${JSON.stringify({ calls, skipped, counts }, null, 2)}\n`)
})

describe('Steve sandbox read contract', () => {
  it('GET /order with a date-time window in Y-m-d\\TH:i:sP', async ({ skip }) => {
    const result = await read(skip, 'GET /order', () =>
      steve.api.GET('/order', {
        params: {
          query: {
            'filter[shopCode]': steve.shopCode,
            'filter[orderDateFrom]': steveDateTime(NOW - 365 * DAY),
            'filter[orderDateTo]': steveDateTime(NOW),
            page: 1,
            pageSize: 20,
          },
        },
      }),
    )
    ids.order = firstString(expectCollection(result), 'orderNumber')
  })

  it('GET /order applies the date-time filter (a future window is empty)', async ({ skip }) => {
    const result = await read(skip, 'GET /order (future window)', () =>
      steve.api.GET('/order', {
        params: {
          query: { 'filter[shopCode]': steve.shopCode, 'filter[orderDateFrom]': steveDateTime(FAR_FUTURE), page: 1, pageSize: 5 },
        },
      }),
    )
    expect(expectCollection(result)).toEqual([])
  })

  it('GET /order with the list filters orders tools send', async ({ skip }) => {
    const result = await read(skip, 'GET /order (list filters)', () =>
      steve.api.GET('/order', {
        params: {
          query: { 'filter[shopCode]': steve.shopCode, 'filter[status]': ORDER_STATUSES.join(','), 'filter[search]': 'pizza', page: 1, pageSize: 5 },
        },
      }),
    )
    expectCollection(result)
  })

  it('GET /order/{orderNumber}', async ({ skip }) => {
    const order = need(skip, ids.order, 'GET /order/{orderNumber}')
    const result = await read(skip, 'GET /order/{orderNumber}', () =>
      steve.api.GET('/order/{orderNumber}', { params: { path: { orderNumber: order } } }),
    )
    expect((result.data as { orderNumber?: string }).orderNumber).toBe(order)
  })

  it('GET /delivery by delivered date (Y-m-d)', async ({ skip }) => {
    const byDate = await read(skip, 'GET /delivery', () =>
      steve.api.GET('/delivery', {
        params: {
          query: {
            shopCode: steve.shopCode,
            'filter[shipmentDeliveredDateFrom]': isoDate(NOW - 365 * DAY),
            'filter[shipmentDeliveredDateTo]': isoDate(NOW),
            page: 1,
            pageSize: 20,
          },
        },
      }),
    )
    ids.delivery = firstString(expectCollection(byDate, true), 'deliveryNumber')
  })

  it('GET /delivery by order number', async ({ skip }) => {
    const order = need(skip, ids.order, 'GET /delivery (by order number)')
    const deliveries = await read(skip, 'GET /delivery (by order number)', () => steve.listDeliveriesByOrderNumbers([order]))
    expect(Array.isArray(deliveries)).toBe(true)
  })

  it('GET /delivery/{deliveryNumber}/document/deliverySlipNote', async ({ skip }) => {
    const delivery = need(skip, ids.delivery, 'GET /delivery/{deliveryNumber}/document')
    const result = await read(skip, 'GET /delivery/{deliveryNumber}/document', () =>
      steve.api.GET('/delivery/{deliveryNumber}/document/{documentCode}', {
        params: { path: { deliveryNumber: delivery, documentCode: 'deliverySlipNote' }, query: { shopCode: steve.shopCode } },
      }),
    )
    expectAnswer(result)
  })

  // On 2026-12-18 the sandbox answered delivery-expense with HTTP 500 after about 61 s, for any
  // country or parcel: one long attempt on its own client, and a 5xx is reported as a skip.
  it('GET /delivery-expense for a parcel to Austria', { timeout: 200_000 }, async ({ skip }) => {
    const slow = createSteveClient({
      env: 'sandbox',
      clientId: process.env.STEVE_SANDBOX_CLIENT_ID as string,
      clientSecret: process.env.STEVE_SANDBOX_CLIENT_SECRET as string,
      shopCode: steve.shopCode,
      maxAttempts: 1,
      timeoutMs: 180_000,
    })
    extraClients.push(slow)
    const result = await read(skip, '/delivery-expense', () =>
      slow.api.GET('/delivery-expense', {
        params: {
          query: { shopCode: steve.shopCode, countryCode: 'AT', zipCode: '1010', weight: 1000, length: 300, width: 200, height: 100, page: 1, pageSize: 100 },
        },
      }),
    )
    expectCollection(result)
  })

  it('GET /delivery-service', async ({ skip }) => {
    expectCollection(await read(skip, 'GET /delivery-service', () => steve.api.GET('/delivery-service', { params: { query: { page: 1, pageSize: 100 } } })))
  })

  it('GET /product with the filters product tools send', async ({ skip }) => {
    const result = await read(skip, 'GET /product', () =>
      steve.api.GET('/product', { params: { query: { 'filter[shopCode]': steve.shopCode, page: 1, pageSize: 20 } } }),
    )
    ids.product = firstString(expectCollection(result, true), 'productNumber')
    const filtered = await read(skip, 'GET /product (filters)', () =>
      steve.api.GET('/product', {
        params: { query: { 'filter[shopCode]': steve.shopCode, 'filter[search]': 'a', 'filter[productStatus]': '_all', page: 1, pageSize: 5 } },
      }),
    )
    expectCollection(filtered, true)
  })

  it('GET /product/{productNumber}', async ({ skip }) => {
    const product = need(skip, ids.product, 'GET /product/{productNumber}')
    const result = await read(skip, 'GET /product/{productNumber}', () =>
      steve.api.GET('/product/{productNumber}', { params: { path: { productNumber: product } } }),
    )
    expect((result.data as { productNumber?: string }).productNumber).toBe(product)
  })

  it('GET /stock for known product numbers', async ({ skip }) => {
    const product = need(skip, ids.product, 'GET /stock')
    const stock = await read(skip, 'GET /stock', () => steve.listStockByProductNumbers([product]))
    expect(Array.isArray(stock)).toBe(true)
  })

  it('GET /product-journal with a Y-m-d window', async ({ skip }) => {
    const window = { 'filter[dateFrom]': isoDate(NOW - 90 * DAY), 'filter[dateTo]': isoDate(NOW) }
    expectCollection(
      await read(skip, 'GET /product-journal', () =>
        steve.api.GET('/product-journal', { params: { query: { shopCode: steve.shopCode, ...window, page: 1, pageSize: 20 } } }),
      ),
    )
  })

  it('GET /product/{productNumber}/journal with a Y-m-d window', async ({ skip }) => {
    const product = need(skip, ids.product, 'GET /product/{productNumber}/journal')
    const window = { 'filter[dateFrom]': isoDate(NOW - 90 * DAY), 'filter[dateTo]': isoDate(NOW) }
    expectCollection(
      await read(skip, 'GET /product/{productNumber}/journal', () =>
        steve.api.GET('/product/{productNumber}/journal', {
          params: { path: { productNumber: product }, query: { shopCode: steve.shopCode, ...window, page: 1, pageSize: 20 } },
        }),
      ),
    )
  })

  it('GET /product/{productNumber}/stock-check', async ({ skip }) => {
    const product = need(skip, ids.product, 'GET /product/{productNumber}/stock-check')
    const result = await read(skip, 'GET /product/{productNumber}/stock-check', () =>
      steve.api.GET('/product/{productNumber}/stock-check', {
        params: { path: { productNumber: product }, query: { shopCode: steve.shopCode, page: 1, pageSize: 20 } },
      }),
    )
    expectCollection(result)
  })

  it('GET /product-draft with a Y-m-d window', async ({ skip }) => {
    const result = await read(skip, 'GET /product-draft', () =>
      steve.api.GET('/product-draft', {
        params: {
          query: {
            'filter[shopCode]': steve.shopCode,
            'filter[productDraftDateFrom]': isoDate(NOW - 365 * DAY),
            'filter[productDraftDateTo]': isoDate(NOW),
            page: 1,
            pageSize: 20,
          },
        },
      }),
    )
    const draft = expectCollection(result).find((row) => row.productDraftId !== undefined)
    ids.productDraft = draft ? String(draft.productDraftId) : undefined
  })

  it('GET /product-draft/{productDraftId}', async ({ skip }) => {
    const draft = need(skip, ids.productDraft, 'GET /product-draft/{productDraftId}')
    const one = await read(skip, 'GET /product-draft/{productDraftId}', () =>
      steve.api.GET('/product-draft/{productDraftId}', { params: { path: { productDraftId: draft }, query: { shopCode: steve.shopCode } } }),
    )
    expectAnswer(one)
  })

  it.for([
    ['/supplier', 'filter[shopCode]'],
    ['/brand', 'filter[shopCode]'],
    ['/manufacturer', 'filter[shopCode]'],
    ['/packaging', 'filter[shopCode]'],
    ['/product-unit', 'shopCode'],
    ['/country', 'shopCode'],
  ] as const)('GET %s (master data for drafts and orders)', async ([path, shopKey], { skip }) => {
    const get = steve.api.GET as unknown as (p: string, init: object) => Promise<Result>
    expectCollection(await read(skip, path, () => get(path, { params: { query: { [shopKey]: steve.shopCode, page: 1, pageSize: 100 } } })))
  })

  it('GET /inbound-delivery with Y-m-d and date-time windows', async ({ skip }) => {
    const result = await read(skip, 'GET /inbound-delivery', () =>
      steve.api.GET('/inbound-delivery', {
        params: {
          query: {
            'filter[shopCode]': steve.shopCode,
            'filter[status]': INBOUND_STATUSES.join(','),
            'filter[expectedDeliveryDateFrom]': isoDate(NOW - 365 * DAY),
            'filter[expectedDeliveryDateTo]': isoDate(NOW + 365 * DAY),
            'filter[createDateFrom]': steveDateTime(NOW - 730 * DAY),
            'filter[createDateTo]': steveDateTime(NOW),
            page: 1,
            pageSize: 20,
          },
        },
      }),
    )
    ids.inbound = firstString(expectCollection(result), 'inboundDeliveryNumber')
  })

  it('GET /inbound-delivery/{inboundDeliveryNumber}', async ({ skip }) => {
    const number = need(skip, ids.inbound, 'GET /inbound-delivery/{inboundDeliveryNumber}')
    const one = await read(skip, 'GET /inbound-delivery/{inboundDeliveryNumber}', () =>
      steve.api.GET('/inbound-delivery/{inboundDeliveryNumber}', { params: { path: { inboundDeliveryNumber: number } } }),
    )
    expectAnswer(one)
  })

  it('GET /report/clearing/orders with a Y-m-d window', async ({ skip }) => {
    const result = await read(skip, 'GET /report/clearing/orders', () =>
      steve.api.GET('/report/clearing/orders', {
        params: {
          query: { 'filter[shopCode]': steve.shopCode, 'filter[dateFrom]': isoDate(NOW - 30 * DAY), 'filter[dateTo]': isoDate(NOW), page: 1, pageSize: 20 },
        },
      }),
    )
    expectCollection(result)
  })

  it('GET /report/inventory-movements for the previous calendar month', async ({ skip }) => {
    const now = new Date(NOW)
    // Day 1 of the previous month in UTC (Date.UTC rolls month -1 back into December).
    const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1))
    const result = await read(skip, 'GET /report/inventory-movements', () =>
      steve.api.GET('/report/inventory-movements', {
        params: {
          query: { 'filter[shopCode]': steve.shopCode, 'filter[year]': last.getUTCFullYear(), 'filter[month]': last.getUTCMonth() + 1, page: 1, pageSize: 20 },
        },
      }),
    )
    expectCollection(result)
  })
})
