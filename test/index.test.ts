import { describe, expect, it } from 'vitest'

import * as pkg from '../src/index.js'

describe('public entry point', () => {
  it('exports the package name', () => {
    expect(pkg.PACKAGE_NAME).toBe('@vrsttl/steve-api-client')
  })

  it('exports the client, transport, token store, errors, normalizer and operation table', () => {
    expect(Object.keys(pkg).sort()).toEqual(
      [
        'PACKAGE_NAME',
        'STEVE_ADDRESS_LIMITS',
        'STEVE_DEFAULT_MAX_PAGES',
        'STEVE_ENVIRONMENTS',
        'STEVE_FILTER_CHUNK_SIZE',
        'STEVE_OPERATIONS',
        'STEVE_PAGE_SIZE_MAX',
        'SteveAuthError',
        'SteveError',
        'SteveTransientError',
        'SteveValidationError',
        'assertMaxLength',
        'chunkUnique',
        'classifySteveError',
        'createMemoryTokenStore',
        'createSteveClient',
        'createTransport',
        'fitStreetLine',
        'isHouseNumberToken',
        'isNonRetryable4xx',
        'isTransient',
        'matchOperation',
        'normalizeStreetLine',
        'parseRetryAfter',
        'steveQuerySerializer',
        'withoutSteveBody',
      ].sort(),
    )
  })
})
