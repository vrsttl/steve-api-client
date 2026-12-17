/**
 * Spec-shaped collection payloads (`collection` envelope: { pagination, data })
 * for GET /order, /delivery, /product, /stock and /delivery-expense. Values are
 * taken from the live pizzamania catalog and sandbox probes; only the fields the
 * tests assert on matter.
 */

export function makeOrderListItem(orderNumber: string, status = 'processing'): Record<string, unknown> {
  return {
    orderNumber,
    shopCode: 'test_steve_xi',
    status,
    partialDeliveryPending: false,
    delivery: null,
  }
}

export function orderListPage(numbers: string[], page = 1, pageSize = 100): Record<string, unknown> {
  return { pagination: { page, pageSize }, data: numbers.map((n) => makeOrderListItem(n)) }
}

export const orderListEnvelopeWithoutData = { pagination: { page: 1, pageSize: 100 } }

export const orderListPageSizeTooLargeBody = {
  errors: [{ code: 'INVALID_PAGE_SIZE', message: 'pageSize must be <= 100' }],
}

/** Single short page: two products, gross/net weights from the live catalog. */
export const productPageShort = {
  pagination: { page: 1, pageSize: 100, totalCount: 2 },
  data: [
    { productNumber: 'ambrosio-sorrentina-12500g', weightGram: 12550, contentsWeightGram: 12500 },
    { productNumber: 'guglielmi-arso-250ml', weightGram: 493, contentsWeightGram: 229 },
  ],
}

/** Page 1 of a two-page read, exactly pageSize (2) items long. */
export const productPage1Full = {
  pagination: { page: 1, pageSize: 2, totalCount: 3 },
  data: [
    { productNumber: 'gimetal-ac-fr', weightGram: 170, contentsWeightGram: 160 },
    { productNumber: 'gimetal-ac-tp', weightGram: 185, contentsWeightGram: 175 },
  ],
}

/** Page 2: short (1 < pageSize 2), which ends the paging. */
export const productPage2Partial = {
  pagination: { page: 2, pageSize: 2, totalCount: 3 },
  data: [{ productNumber: 'gimetal-pala-33', weightGram: 900, contentsWeightGram: null }],
}

export const emptyPage = { pagination: { page: 2, pageSize: 2, totalCount: 2 }, data: [] }

export const envelopeWithoutData = { pagination: { page: 1, pageSize: 100 } }

export const productBareArray = [{ productNumber: 'guglielmi-arso-250ml', weightGram: 493 }]

/** GET /delivery page holding deliveries for two orders. */
export const deliveryMultiOrderPage = {
  pagination: { page: 1, pageSize: 100 },
  data: [
    { number: 'D-1', orderNumber: 'STEVE-0001', status: 'shipped', shipments: [] },
    { number: 'D-2', orderNumber: 'STEVE-0001', status: 'shipped', shipments: [] },
    { number: 'D-3', orderNumber: 'STEVE-0002', status: 'processing', shipments: [] },
  ],
}

export const stockPage = {
  pagination: { page: 1, pageSize: 100 },
  data: [
    { productNumber: 'effeuno-n3', stocked: 4, reserved: 1, available: 3 },
    { productNumber: 'effeuno-n4', stocked: 0, reserved: 0, available: 0 },
  ],
}

/** GET /delivery-expense for an Effeuno N3 to SK (price as an object, as prod answers). */
export const expenseN3Sk = {
  pagination: { page: 1, pageSize: 100 },
  data: [
    { deliveryServiceCode: 'post_at', countryCode: 'SK', price: { value: 5.11, currency: 'EUR' } },
    { deliveryServiceCode: 'dachser', countryCode: 'SK', price: { value: 83.42, currency: 'EUR' } },
  ],
}
