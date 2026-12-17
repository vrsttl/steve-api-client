import { STEVE_OPERATIONS, type SteveOperation } from './generated/operations.js'

interface CompiledOperation {
  op: SteveOperation
  method: string
  segments: Array<string | RegExp>
  /** Static segment count; the most specific template wins a tie. */
  staticCount: number
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function compileSegment(segment: string): string | RegExp {
  if (!segment.includes('{')) return segment
  const pattern = segment
    .split(/(\{[^}]+\})/)
    .map((part) => (part.startsWith('{') ? '[^/]+' : escapeRegExp(part)))
    .join('')
  return new RegExp(`^${pattern}$`)
}

const COMPILED: CompiledOperation[] = STEVE_OPERATIONS.map((op) => {
  const segments = op.path.split('/').slice(1).map(compileSegment)
  return {
    op,
    method: op.method,
    segments,
    staticCount: segments.filter((s) => typeof s === 'string').length,
  }
}).sort((a, b) => b.staticCount - a.staticCount)

/**
 * Find the spec operation for a request. `pathname` is relative to the API
 * base URL (e.g. `/order/STEVE-1/cancel`), without the query string.
 */
export function matchOperation(method: string, pathname: string): SteveOperation | undefined {
  const upper = method.toUpperCase()
  const parts = pathname.split('/').slice(1)
  const hit = COMPILED.find(
    (c) =>
      c.method === upper &&
      c.segments.length === parts.length &&
      c.segments.every((seg, i) => (typeof seg === 'string' ? seg === parts[i] : seg.test(parts[i]))),
  )
  return hit?.op
}

/** Path of `url` below `baseUrl`, or undefined when the URL is not under it. */
export function pathBelow(url: string, baseUrl: string): string | undefined {
  const path = url.split('?')[0]
  return path.startsWith(`${baseUrl}/`) ? path.slice(baseUrl.length) : undefined
}

/**
 * Request-counter key: "METHOD /spec/template" for API calls, "POST token"
 * for the OAuth endpoint, "METHOD unmatched" for anything else (so ids in
 * unknown paths never create unbounded keys).
 */
export function endpointLabel(method: string, url: string, baseUrl: string, tokenUrl: string): string {
  const upper = method.toUpperCase()
  if (url.split('?')[0] === tokenUrl) return `${upper} token`
  const path = pathBelow(url, baseUrl)
  const op = path === undefined ? undefined : matchOperation(upper, path)
  return op ? `${upper} ${op.path}` : `${upper} unmatched`
}

/**
 * Read endpoints whose HTTP 404 means "nothing there (yet)" rather than an
 * error: an order Steve has not ingested, a collection with no rows. The
 * transport passes these 404s through as a response; every other 404 throws
 * SteveValidationError(not_found). Paged helpers still treat a 404 after
 * page 1 as an error.
 */
export const NOT_FOUND_AS_EMPTY: ReadonlySet<string> = new Set([
  'getOrder',
  'getDeliveryCollection',
  'getStockCollection',
  'getProductCollection',
])

/**
 * Writes whose repeat Steve rejects with a documented 409 (spec
 * errorResponse.errors[].code), so a retry after a timeout, a network error
 * or a 5xx can never apply them twice:
 *  - postOrder: ORDER_ALREADY_EXISTS
 *  - cancelOrder: ORDER_ALREADY_CANCELED, ORDER_CANCELLATION_ALREADY_EXISTS
 *  - postInboundDelivery: INBOUND_DELIVERY_ALREADY_EXISTS
 *  - cancelInboundDelivery: INBOUND_DELIVERY_ALREADY_CANCELED
 *  - postProductDraft: PRODUCT_DRAFT_ALREADY_EXISTS, PRODUCT_ALREADY_EXISTS
 *  - postOrderPartialDelivery: ORDER_PARTIAL_DELIVERY_ALREADY_EXISTS
 *  - redactOrder: ORDER_ALREADY_REDACTED
 * postProductStockCheck is left out: STOCK_CHECK_ALREADY_OPEN holds only while
 * the first check is open, so a repeat after it closes opens a second one.
 * Every other write (stock add, PATCH, DELETE, tracking URLs, the generic
 * DATA_ALREADY_EXISTS endpoints, unmatched paths) is retried only after a 429
 * or 503 with Retry-After, which means Steve did not process it.
 */
export const RETRY_SAFE_WRITES: ReadonlySet<string> = new Set([
  'postOrder',
  'cancelOrder',
  'postInboundDelivery',
  'cancelInboundDelivery',
  'postProductDraft',
  'postOrderPartialDelivery',
  'redactOrder',
])

const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD'])

/** True when a request may be repeated after Steve may have processed it. */
export function isRetrySafe(method: string, op: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase()) || RETRY_SAFE_WRITES.has(op)
}
