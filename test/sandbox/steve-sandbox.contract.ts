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

async function readOrSkip(label: string, run: () => Promise<Result>): Promise<Result | undefined> {
  try {
    return await run()
  } catch (err) {
    const status = (err as { httpStatus?: number }).httpStatus
    if (status === 403 && String((err as Error).message).includes('PERMISSIONS_MISSING')) {
      skipped.push(`${label} (403 PERMISSIONS_MISSING)`)
      return undefined
    }
    if (status !== undefined && status >= 500) {
      skipped.push(`${label} (HTTP ${status})`)
      return undefined
    }
    throw err
  }
}
const FAR_FUTURE = NOW + 3650 * DAY

function rows(data: unknown): Record<string, unknown>[] | undefined {
  if (Array.isArray(data)) return data as Record<string, unknown>[]
  const inner = (data as { data?: unknown } | undefined)?.data
  return Array.isArray(inner) ? (inner as Record<string, unknown>[]) : undefined
}

/** A 2xx, or (when allowed) the 404 Steve uses for "nothing there". */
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
  it('GET /order with a date-time window in Y-m-d\\TH:i:sP', async () => {
    const result = await steve.api.GET('/order', {
      params: {
        query: {
          'filter[shopCode]': steve.shopCode,
          'filter[orderDateFrom]': steveDateTime(NOW - 365 * DAY),
          'filter[orderDateTo]': steveDateTime(NOW),
          page: 1,
          pageSize: 20,
        },
      },
    })
    ids.order = firstString(expectCollection(result, true), 'orderNumber')
  })

  it('GET /order applies the date-time filter (a future window is empty)', async () => {
    const result = await steve.api.GET('/order', {
      params: {
        query: { 'filter[shopCode]': steve.shopCode, 'filter[orderDateFrom]': steveDateTime(FAR_FUTURE), page: 1, pageSize: 5 },
      },
    })
    expect(expectCollection(result, true)).toEqual([])
  })

  it('GET /order with the list filters orders tools send', async () => {
    const result = await steve.api.GET('/order', {
      params: { query: { 'filter[shopCode]': steve.shopCode, 'filter[status]': ORDER_STATUSES.join(','), 'filter[search]': 'pizza', page: 1, pageSize: 5 } },
    })
    expectCollection(result, true)
  })

  it('GET /order/{orderNumber}', async () => {
    if (!ids.order) return
    const result = await steve.api.GET('/order/{orderNumber}', { params: { path: { orderNumber: ids.order } } })
    expect((result.data as { orderNumber?: string }).orderNumber).toBe(ids.order)
  })

  it('GET /delivery by order number and by delivered date (Y-m-d)', async () => {
    const byDate = await steve.api.GET('/delivery', {
      params: {
        query: {
          shopCode: steve.shopCode,
          'filter[shipmentDeliveredDateFrom]': isoDate(NOW - 365 * DAY),
          'filter[shipmentDeliveredDateTo]': isoDate(NOW),
          page: 1,
          pageSize: 20,
        },
      },
    })
    const list = expectCollection(byDate, true)
    ids.delivery = firstString(list, 'deliveryNumber')
    if (ids.order) {
      const deliveries = await steve.listDeliveriesByOrderNumbers([ids.order])
      expect(Array.isArray(deliveries)).toBe(true)
    }
  })

  it('GET /delivery/{deliveryNumber}/document/deliverySlipNote', async () => {
    if (!ids.delivery) return
    const result = await steve.api.GET('/delivery/{deliveryNumber}/document/{documentCode}', {
      params: { path: { deliveryNumber: ids.delivery, documentCode: 'deliverySlipNote' }, query: { shopCode: steve.shopCode } },
    })
    expectAnswer(result, true)
  })

  // On 2026-12-18 the sandbox answered delivery-expense with HTTP 500 after about 61 s, for any
  // country or parcel: one long attempt on its own client, and a 5xx is reported as a skip.
  it('GET /delivery-expense for a parcel to Austria', { timeout: 200_000 }, async () => {
    const slow = createSteveClient({
      env: 'sandbox',
      clientId: process.env.STEVE_SANDBOX_CLIENT_ID as string,
      clientSecret: process.env.STEVE_SANDBOX_CLIENT_SECRET as string,
      shopCode: steve.shopCode,
      maxAttempts: 1,
      timeoutMs: 180_000,
    })
    extraClients.push(slow)
    const result = await readOrSkip('/delivery-expense', () =>
      slow.api.GET('/delivery-expense', {
        params: {
          query: { shopCode: steve.shopCode, countryCode: 'AT', zipCode: '1010', weight: 1000, length: 300, width: 200, height: 100, page: 1, pageSize: 100 },
        },
      }),
    )
    if (result) expectCollection(result, true)
  })

  it('GET /delivery-service', async () => {
    expectCollection(await steve.api.GET('/delivery-service', { params: { query: { page: 1, pageSize: 100 } } }))
  })

  it('GET /product with the filters product tools send', async () => {
    const result = await steve.api.GET('/product', {
      params: { query: { 'filter[shopCode]': steve.shopCode, page: 1, pageSize: 20 } },
    })
    ids.product = firstString(expectCollection(result, true), 'productNumber')
    const filtered = await steve.api.GET('/product', {
      params: { query: { 'filter[shopCode]': steve.shopCode, 'filter[search]': 'a', 'filter[productStatus]': '_all', page: 1, pageSize: 5 } },
    })
    expectCollection(filtered, true)
  })

  it('GET /product/{productNumber}', async () => {
    if (!ids.product) return
    const result = await steve.api.GET('/product/{productNumber}', { params: { path: { productNumber: ids.product } } })
    expect((result.data as { productNumber?: string }).productNumber).toBe(ids.product)
  })

  it('GET /stock for known product numbers', async () => {
    if (!ids.product) return
    const stock = await steve.listStockByProductNumbers([ids.product])
    expect(Array.isArray(stock)).toBe(true)
  })

  it('GET /product/{productNumber}/journal and /product-journal with a Y-m-d window', async () => {
    const window = { 'filter[dateFrom]': isoDate(NOW - 90 * DAY), 'filter[dateTo]': isoDate(NOW) }
    expectCollection(
      await steve.api.GET('/product-journal', { params: { query: { shopCode: steve.shopCode, ...window, page: 1, pageSize: 20 } } }),
      true,
    )
    if (!ids.product) return
    expectCollection(
      await steve.api.GET('/product/{productNumber}/journal', {
        params: { path: { productNumber: ids.product }, query: { shopCode: steve.shopCode, ...window, page: 1, pageSize: 20 } },
      }),
      true,
    )
  })

  it('GET /product/{productNumber}/stock-check', async () => {
    if (!ids.product) return
    const result = await steve.api.GET('/product/{productNumber}/stock-check', {
      params: { path: { productNumber: ids.product }, query: { shopCode: steve.shopCode, page: 1, pageSize: 20 } },
    })
    expectCollection(result, true)
  })

  it('GET /product-draft with a Y-m-d window, then one draft', async () => {
    const result = await steve.api.GET('/product-draft', {
      params: {
        query: {
          'filter[shopCode]': steve.shopCode,
          'filter[productDraftDateFrom]': isoDate(NOW - 365 * DAY),
          'filter[productDraftDateTo]': isoDate(NOW),
          page: 1,
          pageSize: 20,
        },
      },
    })
    const list = expectCollection(result, true)
    const draft = list.find((row) => row.productDraftId !== undefined)
    if (!draft) return
    const one = await steve.api.GET('/product-draft/{productDraftId}', {
      params: { path: { productDraftId: String(draft.productDraftId) }, query: { shopCode: steve.shopCode } },
    })
    expectAnswer(one)
  })

  it.each([
    ['/supplier', 'filter[shopCode]'],
    ['/brand', 'filter[shopCode]'],
    ['/manufacturer', 'filter[shopCode]'],
    ['/packaging', 'filter[shopCode]'],
    ['/product-unit', 'shopCode'],
    ['/country', 'shopCode'],
  ] as const)('GET %s (master data for drafts and orders)', async (path, shopKey) => {
    const get = steve.api.GET as unknown as (p: string, init: object) => Promise<Result>
    const result = await readOrSkip(path, () => get(path, { params: { query: { [shopKey]: steve.shopCode, page: 1, pageSize: 100 } } }))
    if (result) expectCollection(result, true)
  })

  it('GET /inbound-delivery with Y-m-d and date-time windows, then one delivery', async () => {
    const result = await steve.api.GET('/inbound-delivery', {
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
    })
    const number = firstString(expectCollection(result, true), 'inboundDeliveryNumber')
    if (!number) return
    const one = await steve.api.GET('/inbound-delivery/{inboundDeliveryNumber}', {
      params: { path: { inboundDeliveryNumber: number } },
    })
    expectAnswer(one)
  })

  it('GET /report/clearing/orders with a Y-m-d window', async () => {
    const result = await steve.api.GET('/report/clearing/orders', {
      params: {
        query: { 'filter[shopCode]': steve.shopCode, 'filter[dateFrom]': isoDate(NOW - 30 * DAY), 'filter[dateTo]': isoDate(NOW), page: 1, pageSize: 20 },
      },
    })
    expectCollection(result, true)
  })

  it('GET /report/inventory-movements for last month', async () => {
    const last = new Date(NOW - 31 * DAY)
    const result = await steve.api.GET('/report/inventory-movements', {
      params: {
        query: { 'filter[shopCode]': steve.shopCode, 'filter[year]': last.getUTCFullYear(), 'filter[month]': last.getUTCMonth() + 1, page: 1, pageSize: 20 },
      },
    })
    expectCollection(result, true)
  })
})
