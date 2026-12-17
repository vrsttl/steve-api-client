import { describe, expect, it } from 'vitest'

import { endpointLabel, isRetrySafe, matchOperation, NOT_FOUND_AS_EMPTY, RETRY_SAFE_WRITES } from '../src/endpoints.js'
import { STEVE_OPERATIONS } from '../src/generated/operations.js'

const BASE = 'https://fulfillment-api.sandbox.steve.niceshops.com/v2'
const TOKEN = 'https://authentication-api.sandbox.steve.niceshops.com/oauth/token'

describe('matchOperation', () => {
  it.each([
    ['GET', '/order', 'getOrderCollection'],
    ['GET', '/order/STEVE-0001', 'getOrder'],
    ['POST', '/order/STEVE-0001', 'postOrder'],
    ['PATCH', '/order/STEVE-0001', 'patchOrder'],
    ['POST', '/order/STEVE-0001/cancel', 'cancelOrder'],
    ['POST', '/order/STEVE-0001/cancel-open-order-items', 'postOrderCancelOpenOrderItems'],
    ['GET', '/delivery', 'getDeliveryCollection'],
    ['GET', '/delivery/D-1', 'getDelivery'],
    ['GET', '/delivery/D-1/document/label', 'getDeliveryDocument'],
    ['PATCH', '/delivery/D-1/shipment/S-1', 'patchDeliveryShipment'],
    ['GET', '/delivery-expense', 'getDeliveryExpenseCollection'],
    ['GET', '/product/ABC%2F1/stock-check', 'getProductStockCheckCollection'],
    ['GET', '/docs/openapi.json', 'getOpenApiInFormat'],
    ['GET', '/docs/changelog.md', 'getChangelogInFormat'],
    ['GET', '/docs', 'getOpenApi'],
    ['GET', '/report/clearing/orders', 'getOrderReportClearingCollection'],
    ['get', '/stock', 'getStockCollection'],
  ])('%s %s -> %s', (method, path, operationId) => {
    expect(matchOperation(method, path)?.operationId).toBe(operationId)
  })

  it('matches the sandbox-only stock/add operation', () => {
    expect(matchOperation('POST', '/product/ABC/stock/add')?.operationId).toBe('postProductStockAdd')
  })

  it('returns undefined for an unknown path or method', () => {
    expect(matchOperation('GET', '/nope')).toBeUndefined()
    expect(matchOperation('DELETE', '/order/STEVE-0001')).toBeUndefined()
    expect(matchOperation('GET', '/order/STEVE-0001/cancel/extra')).toBeUndefined()
    expect(matchOperation('GET', '/docs/openapi')).toBeUndefined()
  })

  it('matches every generated operation against its own template', () => {
    for (const op of STEVE_OPERATIONS) {
      const concrete = op.path.replace(/\{[^}]+\}/g, 'x1')
      expect(matchOperation(op.method, concrete)?.path).toBe(op.path)
    }
  })
})

describe('endpointLabel', () => {
  it('labels the token endpoint as "POST token"', () => {
    expect(endpointLabel('POST', TOKEN, BASE, TOKEN)).toBe('POST token')
  })

  it('labels API calls with the spec template, ignoring the query string', () => {
    expect(endpointLabel('GET', `${BASE}/order/STEVE-1?shopCode=x`, BASE, TOKEN)).toBe('GET /order/{orderNumber}')
    expect(endpointLabel('POST', `${BASE}/order/STEVE-1/cancel`, BASE, TOKEN)).toBe(
      'POST /order/{orderNumber}/cancel',
    )
    expect(endpointLabel('GET', `${BASE}/delivery?filter%5BorderNumber%5D=A,B`, BASE, TOKEN)).toBe('GET /delivery')
  })

  it('collapses unknown API paths into one bucket so ids never create new keys', () => {
    expect(endpointLabel('GET', `${BASE}/nope/123`, BASE, TOKEN)).toBe('GET unmatched')
  })

  it('labels a URL outside both hosts as unmatched', () => {
    expect(endpointLabel('GET', 'https://elsewhere.example/x', BASE, TOKEN)).toBe('GET unmatched')
  })

  it('does not treat a sibling host prefix as the base URL', () => {
    expect(endpointLabel('GET', `${BASE}x/order`, BASE, TOKEN)).toBe('GET unmatched')
  })
})

describe('NOT_FOUND_AS_EMPTY', () => {
  it('lists the read endpoints whose 404 means "nothing there yet"', () => {
    expect([...NOT_FOUND_AS_EMPTY].sort()).toEqual([
      'getDeliveryCollection',
      'getOrder',
      'getProductCollection',
      'getStockCollection',
    ])
  })
})

describe('RETRY_SAFE_WRITES', () => {
  it('lists the writes whose repeat Steve rejects with a documented 409', () => {
    expect([...RETRY_SAFE_WRITES].sort()).toEqual([
      'cancelInboundDelivery',
      'cancelOrder',
      'postInboundDelivery',
      'postOrder',
      'postOrderPartialDelivery',
      'postProductDraft',
      'redactOrder',
    ])
  })

  it('names only write operations of the spec', () => {
    for (const id of RETRY_SAFE_WRITES) {
      const op = STEVE_OPERATIONS.find((o) => o.operationId === id)
      expect(op?.method, id).toMatch(/^(POST|PUT|PATCH|DELETE)$/)
    }
  })
})

describe('isRetrySafe', () => {
  it.each([
    ['GET', 'getStockCollection', true],
    ['get', 'GET unmatched', true],
    ['HEAD', 'HEAD unmatched', true],
    ['POST', 'postOrder', true],
    ['post', 'cancelOrder', true],
    ['POST', 'postProductStockAdd', false],
    ['POST', 'postProductStockCheck', false],
    ['PATCH', 'patchOrder', false],
    ['DELETE', 'deleteProductDraft', false],
    ['POST', 'POST unmatched', false],
    ['PUT', 'PUT unmatched', false],
  ])('%s %s -> %s', (method, op, expected) => {
    expect(isRetrySafe(method, op)).toBe(expected)
  })
})
