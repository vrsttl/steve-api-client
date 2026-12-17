import { describe, expect, it } from 'vitest'

import {
  classifySteveError,
  isTransient,
  SteveAuthError,
  SteveError,
  SteveTransientError,
  SteveValidationError,
  withoutSteveBody,
  type SteveValidationReason,
} from '../src/errors.js'

describe('error taxonomy', () => {
  it('SteveTransientError extends SteveError and carries status, attempts, cause and Retry-After', () => {
    const cause = new Error('inner')
    const err = new SteveTransientError('boom', {
      httpStatus: 503,
      attempts: 3,
      cause,
      retryAfterMs: 1500,
    })
    expect(err).toBeInstanceOf(SteveError)
    expect(err).toBeInstanceOf(SteveTransientError)
    expect(err.name).toBe('SteveTransientError')
    expect(err.steveErrorCode).toBe('steve_transient')
    expect(err.httpStatus).toBe(503)
    expect(err.attempts).toBe(3)
    expect(err.cause).toBe(cause)
    expect(err.retryAfterMs).toBe(1500)
    expect(err.outcomeUnknown).toBe(false)
  })

  it('SteveTransientError flags a write whose outcome is unknown', () => {
    const err = new SteveTransientError('boom', { httpStatus: 502, attempts: 1, outcomeUnknown: true })
    expect(err.outcomeUnknown).toBe(true)
  })

  it('SteveValidationError carries a stable reason, details, status, body and op', () => {
    const err = new SteveValidationError('bad', {
      reason: 'missing_sku',
      details: { itemId: 'li_x' },
      httpStatus: 422,
      steveResponseBody: { errors: [] },
      op: 'postOrder',
    })
    expect(err).toBeInstanceOf(SteveError)
    expect(err.name).toBe('SteveValidationError')
    expect(err.reason).toBe<SteveValidationReason>('missing_sku')
    expect(err.steveErrorCode).toBe('steve_validation:missing_sku')
    expect(err.details).toEqual({ itemId: 'li_x' })
    expect(err.httpStatus).toBe(422)
    expect(err.steveResponseBody).toEqual({ errors: [] })
    expect(err.op).toBe('postOrder')
  })

  it('SteveAuthError extends SteveError', () => {
    const err = new SteveAuthError('token rejected', { httpStatus: 401, attemptedRefresh: true })
    expect(err).toBeInstanceOf(SteveError)
    expect(err.name).toBe('SteveAuthError')
    expect(err.steveErrorCode).toBe('steve_auth')
    expect(err.httpStatus).toBe(401)
    expect(err.attemptedRefresh).toBe(true)
  })

  it('SteveError is a plain Error with a stable code', () => {
    const err = new SteveError('x', 'page_cap_reached')
    expect(err).toBeInstanceOf(Error)
    expect(err.name).toBe('SteveError')
    expect(err.steveErrorCode).toBe('page_cap_reached')
  })

  it('isTransient is true only for SteveTransientError', () => {
    expect(isTransient(new SteveTransientError('x', { attempts: 1 }))).toBe(true)
    expect(isTransient(new SteveValidationError('x', { reason: 'missing_sku' }))).toBe(false)
    expect(isTransient(new SteveAuthError('x', { httpStatus: 401, attemptedRefresh: false }))).toBe(false)
    expect(isTransient(new Error('plain'))).toBe(false)
    expect(isTransient(null)).toBe(false)
    expect(isTransient(undefined)).toBe(false)
    expect(isTransient('string')).toBe(false)
  })
})

describe('classifySteveError', () => {
  it('classifies 5xx as transient', () => {
    for (const status of [500, 502, 503, 504]) {
      const result = classifySteveError(new Error('upstream'), { httpStatus: status, attempts: 1 })
      expect(result.kind).toBe('transient')
      expect(result.error).toBeInstanceOf(SteveTransientError)
      expect((result.error as SteveTransientError).httpStatus).toBe(status)
    }
  })

  it('classifies 408 and 429 as transient', () => {
    for (const status of [408, 429]) {
      expect(classifySteveError(new Error('t'), { httpStatus: status }).kind).toBe('transient')
    }
  })

  it('classifies common network error codes as transient', () => {
    for (const code of ['ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EAI_AGAIN', 'EPIPE', 'ECONNREFUSED']) {
      const cause = Object.assign(new Error('net'), { code })
      expect(classifySteveError(cause, { attempts: 0 }).kind).toBe('transient')
    }
  })

  it('classifies AbortError as transient', () => {
    const aborted = Object.assign(new Error('aborted'), { name: 'AbortError' })
    const result = classifySteveError(aborted, {})
    expect(result.kind).toBe('transient')
    expect(result.error.message).toBe('aborted')
  })

  it('classifies 401 after refresh as auth', () => {
    const result = classifySteveError(new Error('unauth'), { httpStatus: 401, attemptedRefresh: true })
    expect(result.kind).toBe('auth')
    expect(result.error).toBeInstanceOf(SteveAuthError)
    expect((result.error as SteveAuthError).attemptedRefresh).toBe(true)
  })

  it('classifies 400, 403, 422 and a pre-refresh 401 as validation steve_4xx', () => {
    for (const status of [400, 401, 403, 422]) {
      const result = classifySteveError(new Error('bad'), { httpStatus: status })
      expect(result.kind).toBe('validation')
      expect((result.error as SteveValidationError).reason).toBe('steve_4xx')
    }
  })

  it('preserves the original error as cause on transient classification', () => {
    const cause = new Error('inner')
    const result = classifySteveError(cause, { httpStatus: 502, attempts: 2 })
    expect((result.error as SteveTransientError).cause).toBe(cause)
    expect((result.error as SteveTransientError).attempts).toBe(2)
  })

  it('passes existing Steve errors through without rewrapping', () => {
    const transient = new SteveTransientError('net', { attempts: 1 })
    const validation = new SteveValidationError('bad', { reason: 'missing_sku' })
    const auth = new SteveAuthError('nope', { httpStatus: 401, attemptedRefresh: true })
    expect(classifySteveError(transient, {})).toEqual({ kind: 'transient', error: transient })
    expect(classifySteveError(validation, {})).toEqual({ kind: 'validation', error: validation })
    expect(classifySteveError(auth, {})).toEqual({ kind: 'auth', error: auth })
  })

  it('falls back to transient with an "unknown" message for unrecognised values', () => {
    expect(classifySteveError(new Error('?'), {}).kind).toBe('transient')
    expect(classifySteveError('just a string', {}).error.message).toBe('unknown')
    expect(classifySteveError(new Error(''), {}).error.message).toBe('unknown')
    expect(classifySteveError(null, {}).kind).toBe('transient')
  })

  it('a non-HTTP status outside 4xx/5xx falls through to the network checks', () => {
    expect(classifySteveError(new Error('odd'), { httpStatus: 302 }).kind).toBe('transient')
  })
})

describe('withoutSteveBody', () => {
  const STREET = 'Presernova cesta 5 Medvode'

  it('returns anything that is not a SteveValidationError with a body unchanged', () => {
    const plain = new Error('x')
    const noBody = new SteveValidationError('x', { reason: 'steve_4xx' })
    const transient = new SteveTransientError(`Steve ${STREET}`, { attempts: 1 })
    expect(withoutSteveBody(plain)).toBe(plain)
    expect(withoutSteveBody(noBody)).toBe(noBody)
    expect(withoutSteveBody(transient)).toBe(transient)
    expect(withoutSteveBody('s')).toBe('s')
  })

  it('drops the body from message and stack but keeps name, code, status, op and frames', () => {
    const err = new SteveValidationError(`Steve postOrder validation: ${STREET}`, {
      reason: 'steve_4xx',
      httpStatus: 422,
      steveResponseBody: { errors: [{ value: STREET }] },
      op: 'postOrder',
    })
    err.stack = `SteveValidationError: ${err.message}\n    at knownFrame (steve.ts:1:1)`
    const safe = withoutSteveBody(err) as Error
    expect(safe).not.toBe(err)
    expect(safe.name).toBe('SteveValidationError')
    expect(safe.message).toBe('Steve rejected the request (steve_validation:steve_4xx, HTTP 422, postOrder)')
    expect(safe.message).not.toContain(STREET)
    expect(safe.stack).not.toContain(STREET)
    expect(safe.stack?.split('\n')[0]).toBe(`SteveValidationError: ${safe.message}`)
    expect(safe.stack?.split('\n').slice(1)).toEqual(['    at knownFrame (steve.ts:1:1)'])
  })

  it('omits the op when the error carries none', () => {
    const err = new SteveValidationError('x', { reason: 'not_found', httpStatus: 404, steveResponseBody: '' })
    expect((withoutSteveBody(err) as Error).message).toBe(
      'Steve rejected the request (steve_validation:not_found, HTTP 404)',
    )
  })

  it('drops a multi-line body even when a body line starts with "at "', () => {
    const err = new SteveValidationError(`invalid street\n    at ${STREET}`, {
      reason: 'steve_4xx',
      httpStatus: 422,
      steveResponseBody: `invalid street\n    at ${STREET}`,
    })
    expect((withoutSteveBody(err) as Error).stack).not.toContain(STREET)
  })

  it('tolerates an error whose stack is missing', () => {
    const err = new SteveValidationError('x', { reason: 'steve_4xx', httpStatus: 400, steveResponseBody: 'b' })
    err.stack = undefined
    const safe = withoutSteveBody(err) as Error
    expect(safe.stack).toBe(`SteveValidationError: ${safe.message}`)
  })
})
