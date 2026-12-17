import { describe, expect, it } from 'vitest'

import { createMemoryTokenStore, type TokenStore } from '../src/token-store.js'

describe('createMemoryTokenStore', () => {
  it('returns undefined for an unknown key', async () => {
    const store = createMemoryTokenStore()
    expect(await store.get('prod:client_a')).toBeUndefined()
  })

  it('stores and returns a token per key', async () => {
    const store = createMemoryTokenStore()
    await store.set('prod:client_a', { accessToken: 'tok_a', expiresAt: 1000 })
    await store.set('sandbox:client_a', { accessToken: 'tok_b', expiresAt: 2000 })
    expect(await store.get('prod:client_a')).toEqual({ accessToken: 'tok_a', expiresAt: 1000 })
    expect(await store.get('sandbox:client_a')).toEqual({ accessToken: 'tok_b', expiresAt: 2000 })
  })

  it('overwrites an existing token and deletes it', async () => {
    const store = createMemoryTokenStore()
    await store.set('k', { accessToken: 'old', expiresAt: 1 })
    await store.set('k', { accessToken: 'new', expiresAt: 2 })
    expect(await store.get('k')).toEqual({ accessToken: 'new', expiresAt: 2 })
    await store.delete('k')
    expect(await store.get('k')).toBeUndefined()
  })

  it('returns a copy so callers cannot mutate the stored token', async () => {
    const store = createMemoryTokenStore()
    const token = { accessToken: 'tok', expiresAt: 5 }
    await store.set('k', token)
    token.accessToken = 'mutated'
    const read = await store.get('k')
    read!.expiresAt = 0
    expect(await store.get('k')).toEqual({ accessToken: 'tok', expiresAt: 5 })
  })

  it('keeps separate stores isolated', async () => {
    const a: TokenStore = createMemoryTokenStore()
    const b: TokenStore = createMemoryTokenStore()
    await a.set('k', { accessToken: 'a', expiresAt: 1 })
    expect(await b.get('k')).toBeUndefined()
  })
})
