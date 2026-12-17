/**
 * Where the OAuth access token lives between calls. The default keeps it in
 * memory (one token per process or Worker isolate). A Worker that wants to
 * share one token across isolates can back this with KV or a Durable Object.
 *
 * Keys look like `<env>:<clientId>@<tokenUrl>`; values never include the client secret.
 *
 * A 401 drops the rejected token with `get` then `delete`, which a shared
 * store cannot do atomically: a token another client writes between the two
 * calls can be deleted as well. The cost is one extra token request for the
 * clients sharing the store; no call fails because of it.
 */
export interface StoredToken {
  accessToken: string
  /** Absolute expiry, epoch milliseconds. */
  expiresAt: number
}

export interface TokenStore {
  get(key: string): Promise<StoredToken | undefined> | StoredToken | undefined
  set(key: string, token: StoredToken): Promise<void> | void
  delete(key: string): Promise<void> | void
}

export function createMemoryTokenStore(): TokenStore {
  const tokens = new Map<string, StoredToken>()
  return {
    get(key) {
      const token = tokens.get(key)
      return token ? { ...token } : undefined
    },
    set(key, token) {
      tokens.set(key, { ...token })
    },
    delete(key) {
      tokens.delete(key)
    },
  }
}
