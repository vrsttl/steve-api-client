# steve-api-client

> **Unofficial.** This project is not affiliated with, endorsed by, or supported by niceshops GmbH or Steve. "Steve" and "niceshops" are names of their respective owners.

A typed TypeScript client for the Steve Fulfillment API v2 (niceshops 3PL). It wraps the OAuth2
client-credentials flow, types every request and response from the vendored OpenAPI spec in `spec/`,
and sends every call through one budget-aware transport (timeouts, retries, error typing, request
counting). Published to npm as `@vrsttl/steve-api-client`.

It is fetch-only and uses no Node built-ins, so the same build runs in Node 22+ and Cloudflare
Workers. A test fails the build if `src/` ever imports one.

## Disclaimer

This is an unofficial project, not affiliated with or endorsed by niceshops. The software is provided "as is", without warranty of any kind. You use it entirely at your own risk. The authors and contributors accept no responsibility or liability for any use of this package or its results, including requests sent to the Steve API, orders, cancellations, stock changes or other data written to your account, lost sales, fees or other costs. This applies to every published version of this package, past and future. Test against the sandbox first. The full terms are in [LICENSE](LICENSE) (MIT).

## Install

From the public npm registry, no token or `.npmrc` needed:

```bash
pnpm add @vrsttl/steve-api-client
# or: npm install @vrsttl/steve-api-client
```

Coming from the earlier GitHub Packages install? Remove every `@vrsttl:registry=` line, in the
project `.npmrc` and in `~/.npmrc`, otherwise the scope still resolves against GitHub Packages.
Keep the `npm.pkg.github.com` auth token only if other GitHub Packages scopes still need it.

## Usage (Node 22+)

```ts
import { createSteveClient, SteveValidationError } from '@vrsttl/steve-api-client'

const steve = createSteveClient({
  env: 'prod', // or 'sandbox'
  clientId: process.env.STEVE_CLIENT_ID!,
  clientSecret: process.env.STEVE_CLIENT_SECRET!,
  shopCode: process.env.STEVE_SHOP_CODE!,
  logger: { warn: (event, fields) => console.warn(event, fields) }, // optional
})

// Typed openapi-fetch client: paths, params, bodies and responses come from the spec.
const { data, response } = await steve.api.GET('/order/{orderNumber}', {
  params: { path: { orderNumber: 'ABC123' }, query: { shopCode: steve.shopCode } },
})
if (response.status === 404) {
  // Steve has not ingested the order yet (see "404 policy").
}

try {
  await steve.api.POST('/order/{orderNumber}/cancel', { params: { path: { orderNumber: 'ABC123' } } })
} catch (err) {
  if (err instanceof SteveValidationError && err.reason === 'not_cancelable') {
    // already shipped: do not refund
  } else {
    throw err
  }
}

// Helpers
const orders = await steve.listOrdersByNumbers(['A1', 'A2' /* ... any number */])
const deliveries = await steve.listDeliveriesByOrderNumbers(['A1', 'A2'])
const stock = await steve.listStockByProductNumbers(['effeuno-n3'])
const catalog = await steve.listAll(({ page, pageSize }) =>
  steve.api.GET('/product', { params: { query: { 'filter[shopCode]': steve.shopCode, page, pageSize } } }),
)
console.log(steve.requestCounts()) // { 'POST token': 1, 'GET /order': 1, ... }
```

| Option | Default | Notes |
|---|---|---|
| `env` | required | `prod` or `sandbox`; picks the hosts and the path types (`sandbox` adds `POST /product/{productNumber}/stock/add`) |
| `clientId`, `clientSecret`, `shopCode` | required | never logged |
| `tokenStore` | in-memory | see below |
| `tokenStoreTimeoutMs` | 2 000 | longest wait for one store get, set or delete; a slower call is a logged miss |
| `logger` | none | `{ debug?, info?, warn?, error? }`, events named `steve.token.*` / `steve.request.*` |
| `fetch` | `globalThis.fetch` | |
| `timeoutMs` | 15 000 | per attempt |
| `maxAttempts` | 3 | including the first |
| `initialBackoffMs` | 250 | doubled per attempt, plus or minus 20% jitter |
| `maxRetryAfterMs` | 60 000 | a longer `Retry-After` ends the call at once; the error carries `retryAfterMs` |
| `baseUrl`, `tokenUrl` | env hosts | override for a proxy or a mock |

Hosts: prod `https://fulfillment-api.steve.niceshops.com/v2` (token
`https://authentication-api.steve.niceshops.com/oauth/token`), sandbox
`https://fulfillment-api.sandbox.steve.niceshops.com/v2` (token
`https://authentication-api.sandbox.steve.niceshops.com/oauth/token`).

## Usage (Cloudflare Workers)

Same API. Pass secrets from bindings. To share one token across isolates, back the token store
with KV (the default memory store is per isolate). Keys are `<env>:<clientId>@<tokenUrl>`, so
clients share a token only when all three match:

```ts
import { createSteveClient, type TokenStore } from '@vrsttl/steve-api-client'

function kvTokenStore(kv: KVNamespace): TokenStore {
  return {
    get: async (key) => (await kv.get(key, 'json')) ?? undefined,
    set: async (key, token) => {
      await kv.put(key, JSON.stringify(token), { expiration: Math.floor(token.expiresAt / 1000) })
    },
    delete: (key) => kv.delete(key),
  }
}

export default {
  async fetch(_req: Request, env: Env): Promise<Response> {
    const steve = createSteveClient({
      env: 'prod',
      clientId: env.STEVE_CLIENT_ID,
      clientSecret: env.STEVE_CLIENT_SECRET,
      shopCode: env.STEVE_SHOP_CODE,
      tokenStore: kvTokenStore(env.STEVE_TOKENS),
    })
    const stock = await steve.listStockByProductNumbers(['effeuno-n3'])
    return Response.json(stock)
  },
}
```

## Retry and budget rules

niceshops caps API usage (about 10 000 + 100 x orders requests per 14 days), so the transport is
deliberately conservative:

- **4xx is never retried**, 408 included (it surfaces as `SteveTransientError` with `attempts: 1`).
- **5xx, 429 and network errors are retried** up to `maxAttempts`, with exponential backoff, jitter,
  and `Retry-After` (seconds or HTTP-date) as a floor. A `Retry-After` above `maxRetryAfterMs` is
  not waited out: the call fails at once with `retryAfterMs` set, so you can schedule the retry.
  A caller abort also ends the wait.
- **A write is never repeated once Steve may have applied it.** GET and HEAD retry as above. A
  POST, PATCH, PUT or DELETE is retried after a timeout, a network error or a 5xx only when it is
  idempotent by contract, meaning Steve rejects a repeat with a documented 409 (`RETRY_SAFE_WRITES`
  in `src/endpoints.ts`):

  | Operation | 409 on a repeat |
  |---|---|
  | `postOrder` | `ORDER_ALREADY_EXISTS` |
  | `cancelOrder` | `ORDER_ALREADY_CANCELED`, `ORDER_CANCELLATION_ALREADY_EXISTS` |
  | `postInboundDelivery` | `INBOUND_DELIVERY_ALREADY_EXISTS` |
  | `cancelInboundDelivery` | `INBOUND_DELIVERY_ALREADY_CANCELED` |
  | `postProductDraft` | `PRODUCT_DRAFT_ALREADY_EXISTS`, `PRODUCT_ALREADY_EXISTS` |
  | `postOrderPartialDelivery` | `ORDER_PARTIAL_DELIVERY_ALREADY_EXISTS` |
  | `redactOrder` | `ORDER_ALREADY_REDACTED` |

  Every other write (stock add, stock check (its 409 holds only while a check is open), every PATCH and DELETE, tracking URLs, reconsign, order item
  cancels, shop and auth endpoints, unknown paths) is retried only after a 429 or 503 that carries
  `Retry-After` (Steve did not process it). A timeout, network error or other retryable 5xx fails
  it at once with a `SteveTransientError` whose `outcomeUnknown` is `true` (logged as
  `steve.request.write_outcome_unknown`): Steve may have applied it, so check before you repeat
  it. A 429 without `Retry-After` also fails at once, with `outcomeUnknown: false`. A 408 is a 4xx
  and is never retried on any endpoint: it fails at once with a `SteveTransientError` without
  `outcomeUnknown`.
- **401 refreshes the token exactly once.** The retry with the new token does not use up one of the
  `maxAttempts`, so even a 401 on the last attempt gets it. A second 401 is `SteveAuthError` with
  `attemptedRefresh: true`, and that refreshed token is never served again. Token endpoint 4xx (bad
  credentials, wrong token URL) and a token endpoint redirect are a permanent `SteveAuthError`,
  never retried.
- Tokens are reused until 60 s before expiry; concurrent callers share one in-flight token request.
  A late 401 only deletes the token it was sent with, never a newer one. With a shared store the
  check and the delete are two calls, so a token another client writes between them can be deleted
  too; that costs one extra token request, never a failed call. Token store failures (for
  example the KV limit of one write per second per key) and store calls slower than
  `tokenStoreTimeoutMs` are logged as `steve.token.store_failed` (error `TimeoutError` for the
  latter), count as a miss, and never fail or stall a request.
- The per-attempt timeout covers the whole response, body included.
- No request follows a redirect. The token request carries the client secret, and an API call
  carries the bearer token, so both use `redirect: 'manual'` (Node 22 undici and Workers both
  return the 3xx itself). A 3xx from the API, even one whose body cannot be read, is a non-retryable `SteveValidationError` with
  `reason: 'unexpected_redirect'`; a request outside the configured API base URL is refused before
  a token is attached.
- Log events carry error kinds and HTTP statuses, never adapter or fetch messages, response bodies,
  credentials or tokens. Token endpoint errors carry the status and the OAuth `error` code only
  (never the response text), and option errors name the option, never its value.
- A caller's `AbortSignal` is final (no retry), also while the call waits for a token (the shared
  token request keeps running for other callers); the internal timeout is retried as transient.
- `requestCounts()` returns every HTTP attempt (token calls and retries included) per
  `METHOD /spec/template`. Check it before adding a new call path.
- Paging helpers stop on a short page and throw (`page_cap_reached`) at a hard page cap rather than
  return a truncated list. Batched helpers dedupe and send at most 100 values per `filter[...]`.

## Errors

| Class | When | Retry at a higher level? |
|---|---|---|
| `SteveTransientError` | 5xx, 429 or network after all attempts; 408 at once; a non-idempotent write at once | yes, but when `outcomeUnknown` is `true` check Steve first |
| `SteveValidationError` | other 4xx, or a 3xx (`unexpected_redirect`); carries `reason`, `httpStatus`, `steveResponseBody`, `op` | no |
| `SteveAuthError` | token endpoint rejected the credentials, or 401 after the refresh | no |

409 bodies are read for Steve's error code (`errors[].code` in the spec's `errorResponse`):

| Operation | Body code | `reason` |
|---|---|---|
| `cancelOrder` | `ORDER_NOT_CANCELABLE` | `not_cancelable` (already shipped: do not refund) |
| `cancelOrder` | `ORDER_CANCELLATION_ALREADY_EXISTS` | `cancellation_pending` |
| `cancelOrder` | `ORDER_ALREADY_CANCELED` | `already_cancelled` |
| `cancelOrder` | other, empty, non-JSON | `steve_4xx` (not proof that the order is cancelled) |
| `cancelInboundDelivery` | `AMBIGUOUS_INBOUND_DELIVERY` | `ambiguous_reference` (several deliveries share the number) |
| `cancelInboundDelivery` | `INBOUND_DELIVERY_NOT_CANCELABLE` | `not_cancelable` |
| `cancelInboundDelivery` | `INBOUND_DELIVERY_ALREADY_CANCELED` | `already_cancelled` |
| `cancelInboundDelivery` | other, empty, non-JSON | `steve_4xx` (not proof that the delivery is cancelled) |
| `postOrder` | `ORDER_ALREADY_EXISTS` | `already_forwarded` (Steve's idempotency signal) |
| any other | any | `steve_4xx` |

Steve echoes rejected values (a street, a name) in error bodies. Use `withoutSteveBody(err)` before
handing an error to a logger or error tracker; the transport already does this for its own logs.

### 404 policy

A 404 from `getOrder`, `getDeliveryCollection`, `getStockCollection` and `getProductCollection`
means "nothing there yet" and comes back as a normal openapi-fetch result with
`response.status === 404`. Every other 404 throws `SteveValidationError` with `reason: 'not_found'`.
Paged helpers treat a 404 on page 1 as empty and a 404 on a later page as an error.

## Address normalizer

`fitStreetLine(line, houseNumber?)` fits a free-text street line into Steve's `street` (35 chars) and
`streetNumber` fields and returns the rest as `overflow` for `nameLine2`, so an overlong address
never gets an order rejected. `assertMaxLength` throws `SteveValidationError('address_unmappable')`
for fields that must not be truncated.

## Development

Requires Node 22+ and pnpm 10.

```bash
pnpm install
pnpm gen            # regenerate src/generated/* and test/contract/* from spec/
pnpm typecheck      # includes the contract file: every spec operation must type-check
pnpm test --coverage
pnpm build
```

Generated output is committed; CI fails when `pnpm gen` produces a diff.

## Vendored spec

`spec/` holds the Steve Fulfillment API v2 OpenAPI documents (production and sandbox) and the
changelog, with checksums in `spec/SHA256SUMS`. The weekly `spec-drift` workflow re-downloads them
and opens a pull request when any checksum changes. Run it by hand with `workflow_dispatch`
(`dry_run: true` only reports).

## Releasing

Releases are published to npm by `.github/workflows/release.yml` through npm trusted publishing
(OIDC): no npm token is stored anywhere and no 2FA prompt is needed.

1. Bump `version` in `package.json` in a pull request and merge it.
2. Tag the merge commit and push the tag:

   ```bash
   git tag v0.1.3 && git push origin v0.1.3
   ```

The workflow installs, type-checks, tests and builds, then `scripts/check-release-version.mjs` stops
the release when the tag and `package.json` disagree or when npm already has that version. Only
`v*.*.*` tags trigger it.

The first version has to be published by hand, because npm only accepts a trusted publisher for a
package that already exists. From a clean checkout of the merged `main`:

```bash
pnpm install --frozen-lockfile && pnpm build
npm publish --access public --otp=<code>
npm exec --yes npm@latest -- trust github @vrsttl/steve-api-client --repo vrsttl/steve-api-client --file release.yml --allow-publish
```

npm expires a trusted publisher that has not published anything within 48 hours of its creation.
Its first successful tag-triggered release validates it for good. When no release is due that soon,
create the trusted publisher only right before the next tag. When it has already expired, delete
it under the package's Settings on npmjs.com, run the `trust` command again and push the tag
within 48 hours. When the tag was already pushed and its release run failed on the expired
publisher, do not push the tag again (an unchanged remote tag starts no new run): recreate the
publisher, then re-run the failed run with `gh run rerun <run-id> --failed` or the Re-run button
on the Actions page. A re-run keeps the original tag.

## License

MIT, see [LICENSE](LICENSE).
