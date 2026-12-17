/**
 * Typed Steve Fulfillment API v2 client: the openapi-fetch client generated
 * from the vendored spec, wired to the budget-aware transport, plus paging and
 * batching helpers for the collection endpoints.
 */

import createClient, { type Client, type FetchResponse } from 'openapi-fetch'

import { SteveError, SteveValidationError } from './errors.js'
import type { SteveEnv } from './generated/operations.js'
import type { components, paths as ProdPaths } from './generated/schema.js'
import type { paths as SandboxPaths } from './generated/schema.sandbox.js'
import type { TokenStore } from './token-store.js'
import { createTransport, type FetchLike, type SteveLogger } from './transport.js'

export const STEVE_ENVIRONMENTS = {
  prod: {
    baseUrl: 'https://fulfillment-api.steve.niceshops.com/v2',
    tokenUrl: 'https://authentication-api.steve.niceshops.com/oauth/token',
  },
  sandbox: {
    baseUrl: 'https://fulfillment-api.sandbox.steve.niceshops.com/v2',
    tokenUrl: 'https://authentication-api.sandbox.steve.niceshops.com/oauth/token',
  },
} as const satisfies Record<SteveEnv, { baseUrl: string; tokenUrl: string }>

/** Spec limit: filter[orderNumber] / filter[productNumber] take at most 100 values. */
export const STEVE_FILTER_CHUNK_SIZE = 100
/** Spec limit: pageSize maximum (and default) is 100. */
export const STEVE_PAGE_SIZE_MAX = 100
/** Default hard stop for paging, so a server that ignores `page` cannot spin. */
export const STEVE_DEFAULT_MAX_PAGES = 100

export type StevePaths<E extends SteveEnv> = E extends 'sandbox' ? SandboxPaths : ProdPaths
export type SteveSchemas = components['schemas']
/** Item of a collection as openapi-fetch returns it (writeOnly fields stripped). */
type CollectionItem<P extends '/order' | '/delivery' | '/stock' | '/product'> = ItemOf<
  NonNullable<FetchResponse<ProdPaths[P]['get'], object, 'application/json'>['data']>
>
export type SteveOrder = CollectionItem<'/order'>
export type SteveDelivery = CollectionItem<'/delivery'>
export type SteveStock = CollectionItem<'/stock'>
export type SteveProduct = CollectionItem<'/product'>

export interface SteveClientOptions<E extends SteveEnv = SteveEnv> {
  env: E
  clientId: string
  clientSecret: string
  shopCode: string
  tokenStore?: TokenStore
  /** Longest wait for one token store call; slower counts as a miss. Default 2 000 ms. */
  tokenStoreTimeoutMs?: number
  logger?: SteveLogger
  fetch?: FetchLike
  /** Per-attempt timeout. Default 15 000 ms. */
  timeoutMs?: number
  /** Total attempts including the first. Default 3. */
  maxAttempts?: number
  /** First backoff window. Default 250 ms. */
  initialBackoffMs?: number
  /** Longest Retry-After to wait for; longer ends the call with retryAfterMs set. Default 60 000 ms. */
  maxRetryAfterMs?: number
  jitter?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Override the API base URL (proxy, mock). Defaults to the env host. */
  baseUrl?: string
  /** Override the token URL (proxy, mock). Defaults to the env host. */
  tokenUrl?: string
}

export interface PageRequest {
  page: number
  pageSize: number
}

/** What a page fetcher returns: an openapi-fetch result for a collection endpoint. */
export interface PageResult<D> {
  data?: D
  response: Response
}

/** Item type of a collection payload: `{ data?: T[] }` envelope or a bare `T[]`. */
export type ItemOf<D> = D extends readonly (infer U)[]
  ? U
  : D extends { data?: infer A }
    ? NonNullable<A> extends readonly (infer U)[]
      ? U
      : never
    : never

export interface PaginateOptions {
  /** 1..100, default 100. Fractional or non-finite values are rejected. */
  pageSize?: number
  /** Hard page cap, default 100. Reaching it throws instead of truncating. */
  maxPages?: number
}

export interface SteveClient<E extends SteveEnv = SteveEnv> {
  readonly env: E
  readonly shopCode: string
  /** Typed openapi-fetch client for every operation in the pinned spec. */
  readonly api: Client<StevePaths<E>>
  getAccessToken(): Promise<string>
  /** HTTP attempts per "METHOD /template" (token calls and retries included). */
  requestCounts(): Record<string, number>
  /**
   * Pages a collection endpoint until a short page. A 404 on page 1 means
   * empty; on a later page it throws. Reaching `maxPages` throws.
   */
  paginate<D>(fetchPage: (req: PageRequest) => Promise<PageResult<D>>, opts?: PaginateOptions): AsyncGenerator<ItemOf<D>>
  listAll<D>(fetchPage: (req: PageRequest) => Promise<PageResult<D>>, opts?: PaginateOptions): Promise<ItemOf<D>[]>
  /** GET /order for many order numbers (deduped, 100 per request). Unknown numbers are absent. */
  listOrdersByNumbers(orderNumbers: readonly string[], opts?: { pageSize?: number }): Promise<SteveOrder[]>
  /** GET /delivery for many order numbers (deduped, 100 per request). */
  listDeliveriesByOrderNumbers(orderNumbers: readonly string[], opts?: PaginateOptions): Promise<SteveDelivery[]>
  /** GET /stock for many product numbers (deduped, 100 per request). */
  listStockByProductNumbers(productNumbers: readonly string[], opts?: PaginateOptions): Promise<SteveStock[]>
  /** GET /product for many product numbers (deduped, 100 per request). */
  listProductsByProductNumbers(productNumbers: readonly string[], opts?: PaginateOptions): Promise<SteveProduct[]>
}

/**
 * Query serializer: keys and values are percent-encoded, except that commas
 * stay literal inside `filter[...]` values (Steve's list syntax, as probed
 * against the sandbox). Undefined and null values are skipped.
 */
export function steveQuerySerializer(query: Record<string, unknown> | undefined): string {
  const parts: string[] = []
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null) continue
    let encoded = encodeURIComponent(String(value))
    if (key.startsWith('filter[')) encoded = encoded.replace(/%2C/gi, ',')
    parts.push(`${encodeURIComponent(key)}=${encoded}`)
  }
  return parts.join('&')
}

/** Dedupe (first-seen order) and split into chunks of `size`. */
export function chunkUnique(values: readonly string[], size: number): string[][] {
  if (!Number.isInteger(size) || size < 1) throw new Error('[steve-api-client] chunk size must be a positive integer')
  const unique = [...new Set(values)]
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += size) chunks.push(unique.slice(i, i + size))
  return chunks
}

function resolvePageSize(requested: number | undefined): number {
  if (requested === undefined) return STEVE_PAGE_SIZE_MAX
  if (!Number.isInteger(requested)) {
    throw new SteveValidationError(`pageSize must be an integer, received ${String(requested)}`, {
      reason: 'invalid_page_size',
      details: { pageSize: requested },
    })
  }
  return Math.min(STEVE_PAGE_SIZE_MAX, Math.max(1, requested))
}

function itemsOf<D>(data: D | undefined): ItemOf<D>[] {
  if (Array.isArray(data)) return data as ItemOf<D>[]
  const inner = (data as { data?: unknown } | undefined)?.data
  return (Array.isArray(inner) ? inner : []) as ItemOf<D>[]
}

/** A bare array, or an envelope whose `data` is an array. */
function isCollectionPayload(data: unknown): boolean {
  return Array.isArray(data) || Array.isArray((data as { data?: unknown } | null | undefined)?.data)
}

function resolveMaxPages(maxPages: number | undefined): number {
  const value = maxPages ?? STEVE_DEFAULT_MAX_PAGES
  if (!Number.isInteger(value) || value < 1) {
    throw new Error('[steve-api-client] maxPages must be a positive integer')
  }
  return value
}

/** One page's items, or undefined for a 404 on page 1 (empty collection). */
async function readPage<D>(
  fetchPage: (req: PageRequest) => Promise<PageResult<D>>,
  page: number,
  pageSize: number,
): Promise<ItemOf<D>[] | undefined> {
  const result = await fetchPage({ page, pageSize })
  if (result.response.status === 404) {
    if (page === 1) return undefined
    // Earlier pages proved the collection exists; ending here would truncate it.
    throw new SteveValidationError(`HTTP 404 on page ${page} after earlier pages succeeded; refusing to truncate`, {
      reason: 'not_found',
      httpStatus: 404,
      details: { page },
    })
  }
  if (!result.response.ok) {
    // A custom fetchPage can resolve with a failed response; an empty page here would truncate.
    throw new SteveError(
      `HTTP ${result.response.status} on page ${page}; refusing to return a partial collection`,
      'page_failed',
    )
  }
  if (page > 1 && !isCollectionPayload(result.data)) {
    // Earlier pages proved the collection exists; an absent payload is not its end.
    throw new SteveError(
      `HTTP ${result.response.status} on page ${page} without a payload; refusing to return a partial collection`,
      'page_failed',
    )
  }
  return itemsOf(result.data)
}

function pageCapError(maxPages: number): SteveError {
  return new SteveError(
    `Paging hit the ${maxPages}-page cap; refusing to return a truncated collection`,
    'page_cap_reached',
  )
}

async function* paginate<D>(
  fetchPage: (req: PageRequest) => Promise<PageResult<D>>,
  opts: PaginateOptions = {},
): AsyncGenerator<ItemOf<D>> {
  const pageSize = resolvePageSize(opts.pageSize)
  const maxPages = resolveMaxPages(opts.maxPages)
  for (let page = 1; page <= maxPages; page++) {
    const items = await readPage(fetchPage, page, pageSize)
    if (!items) return
    yield* items
    if (items.length < pageSize) return
  }
  throw pageCapError(maxPages)
}

async function listAll<D>(
  fetchPage: (req: PageRequest) => Promise<PageResult<D>>,
  opts?: PaginateOptions,
): Promise<ItemOf<D>[]> {
  const out: ItemOf<D>[] = []
  for await (const item of paginate(fetchPage, opts)) out.push(item)
  return out
}

export function createSteveClient<E extends SteveEnv>(options: SteveClientOptions<E>): SteveClient<E> {
  const hosts = (STEVE_ENVIRONMENTS as Record<string, { baseUrl: string; tokenUrl: string }>)[options.env]
  if (!hosts) {
    throw new Error(`[steve-api-client] env must be "prod" or "sandbox", received ${JSON.stringify(options.env)}`)
  }
  if (typeof options.shopCode !== 'string' || options.shopCode.length === 0) {
    throw new Error('[steve-api-client] Missing required option shopCode')
  }
  const shopCode = options.shopCode
  const baseUrl = options.baseUrl ?? hosts.baseUrl
  const transport = createTransport({
    env: options.env,
    baseUrl,
    tokenUrl: options.tokenUrl ?? hosts.tokenUrl,
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    tokenStore: options.tokenStore,
    tokenStoreTimeoutMs: options.tokenStoreTimeoutMs,
    logger: options.logger,
    fetch: options.fetch,
    timeoutMs: options.timeoutMs,
    maxAttempts: options.maxAttempts,
    initialBackoffMs: options.initialBackoffMs,
    maxRetryAfterMs: options.maxRetryAfterMs,
    jitter: options.jitter,
    sleep: options.sleep,
  })
  // Prod paths type the helpers; the operations they use are identical in the sandbox spec.
  const api = createClient<ProdPaths>({
    baseUrl: baseUrl.replace(/\/$/, ''),
    fetch: (request) => transport.fetch(request),
    querySerializer: steveQuerySerializer,
  })

  async function listOrdersByNumbers(
    orderNumbers: readonly string[],
    opts: { pageSize?: number } = {},
  ): Promise<SteveOrder[]> {
    const pageSize = resolvePageSize(opts.pageSize)
    const out: SteveOrder[] = []
    for (const chunk of chunkUnique(orderNumbers, STEVE_FILTER_CHUNK_SIZE)) {
      const requested = new Set(chunk)
      const seen = new Set<string>()
      const fetchPage = ({ page }: PageRequest) =>
        api.GET('/order', {
          params: {
            query: { 'filter[orderNumber]': chunk.join(','), 'filter[shopCode]': shopCode, page, pageSize },
          },
        })
      // One chunk fits ceil(chunk / pageSize) pages; allow one spare page, then stop.
      const maxPages = Math.ceil(chunk.length / pageSize) + 1
      for (let page = 1; ; page++) {
        // The transport throws on a GET /order 404, so a page is always read here.
        const items = (await readPage(fetchPage, page, pageSize)) as SteveOrder[]
        for (const order of items) {
          const number = (order as SteveOrder | null)?.orderNumber
          if (typeof number !== 'string' || !requested.has(number)) {
            // The filter was ignored: every absent order would look unknown.
            throw new SteveError(
              `GET /order returned an order that was not requested (${String(number)}); filter[orderNumber] was ignored`,
              'order_batch_unexpected_order_number',
            )
          }
          if (!seen.has(number)) {
            seen.add(number)
            out.push(order)
          }
        }
        if (items.length < pageSize || seen.size === requested.size) break
        if (page >= maxPages) throw pageCapError(maxPages)
      }
    }
    return out
  }

  async function listDeliveriesByOrderNumbers(
    orderNumbers: readonly string[],
    opts?: PaginateOptions,
  ): Promise<SteveDelivery[]> {
    const out: SteveDelivery[] = []
    for (const chunk of chunkUnique(orderNumbers, STEVE_FILTER_CHUNK_SIZE)) {
      const items = await listAll(
        ({ page, pageSize }) =>
          api.GET('/delivery', {
            params: { query: { 'filter[orderNumber]': chunk.join(','), shopCode, page, pageSize } },
          }),
        opts,
      )
      out.push(...items)
    }
    return out
  }

  async function listStockByProductNumbers(
    productNumbers: readonly string[],
    opts?: PaginateOptions,
  ): Promise<SteveStock[]> {
    const out: SteveStock[] = []
    for (const chunk of chunkUnique(productNumbers, STEVE_FILTER_CHUNK_SIZE)) {
      const items = await listAll(
        ({ page, pageSize }) =>
          api.GET('/stock', {
            params: {
              query: { 'filter[productNumber]': chunk.join(','), 'filter[shopCode]': shopCode, page, pageSize },
            },
          }),
        opts,
      )
      out.push(...items)
    }
    return out
  }

  async function listProductsByProductNumbers(
    productNumbers: readonly string[],
    opts?: PaginateOptions,
  ): Promise<SteveProduct[]> {
    const out: SteveProduct[] = []
    for (const chunk of chunkUnique(productNumbers, STEVE_FILTER_CHUNK_SIZE)) {
      const items = await listAll(
        ({ page, pageSize }) =>
          api.GET('/product', {
            params: {
              query: { 'filter[productNumber]': chunk.join(','), 'filter[shopCode]': shopCode, page, pageSize },
            },
          }),
        opts,
      )
      out.push(...items)
    }
    return out
  }

  return {
    env: options.env,
    shopCode,
    api: api as unknown as Client<StevePaths<E>>,
    getAccessToken: () => transport.getAccessToken(),
    requestCounts: () => transport.requestCounts(),
    paginate,
    listAll,
    listOrdersByNumbers,
    listDeliveriesByOrderNumbers,
    listStockByProductNumbers,
    listProductsByProductNumbers,
  }
}
