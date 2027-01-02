# Embedded MCP module: milestone 1 implementation plan

Status: the code and package documentation (phases 1 to 3, 4-1 and 4-2) are in #583, merged into develop on 2026-12-31. The design document update (4-3) is in mbc-net/mbc-cqrs-serverless-doc#183, merged on 2026-12-31. The npm setup (4-3b) and the pre-release (4-4) were done on 2026-12-31. A follow-up pre-release, `v1.10.0-alpha.1`, shipped the fix in #590 on 2027-01-02; see [Release results](#release-results). Created 2026-12-30. Where the implementation differs from the steps below, [Implementation notes](#implementation-notes) records the difference and the reason.

This plan covers the first milestone of the embedded MCP proposal in `docs/embedded-mcp-design.md` of the [mbc-cqrs-serverless-doc](https://github.com/mbc-net/mbc-cqrs-serverless-doc) repository. That milestone is acceptance step 1: the module, one read-only search tool, and `server/discover`, `tools/list` and `tools/call` authenticated by a personal access token (PAT). The plan adds a new package, `@mbc-cqrs-serverless/mcp`, and ships opt-in changes to `@mbc-cqrs-serverless/core` in the same release. Everything in this repository stays application-neutral. A consuming application integrates the package separately, in its own repository, and is out of scope here.

## Assumptions

- The test application in this repository uses a generic `notes` domain. It carries no application-specific names or behaviour.
- Milestone 1 implements only the `local` exposure. `cloudfront` and `private-rest-api` get their types and an "unsupported in this release" configuration error. Verification therefore runs locally (serverless-offline); AWS deployment comes in a later milestone.
- `defineMcpOptions`, `McpModule.register(): Promise<DynamicModule>` and `createMcpHandler(options, inner)` keep the shape given in the design, so later milestones do not break the public API.

## Complexity

High. The plan adds a new package and changes a public core type. The change also touches authentication and authorization.

## Existing patterns to follow

| Aspect | Pattern | Evidence |
|---|---|---|
| Naming | Packages are `@mbc-cqrs-serverless/<name>`; files are kebab-case, such as `<name>.module.ts` | `packages/task/src/task.module.ts` |
| Module registration | `static register(...)` pushes controllers conditionally. Because the options here are a lazily evaluated reference (`McpOptionsRef`), the DynamicModule is written by hand instead of using ConfigurableModuleBuilder | `packages/task/src/task.module.ts:20-61`, `packages/sequence/src/sequence.module.ts:16-43` |
| Package layout | `main: ./dist/index.js`, `files: ["dist", "!dist/tsconfig.tsbuildinfo"]`, core in `dependencies` (not peer), `engines.node >=22`, tsconfig extends `../../tsconfig.build.json` | `packages/task/package.json:2-49`, `packages/task/tsconfig.json` |
| Error handling | Only exception filters exist; there is no shared HTTP error format (no existing pattern). To return the statuses in the design table, the module builds the JSON-RPC error body and HTTP status itself and writes them to `res` | `packages/core/src/filters/dynamodb-exception.filter.ts:59-` |
| Logging | `new Logger(ClassName.name)`. When `diagnosticLogPrivacy` is on, emit only the fixed fields of `DiagnosticLogService.emit` | `packages/core/src/guard/roles.guard.ts:28`, `packages/core/src/bootstrap.ts:181-186` |
| Tests | Unit tests sit next to sources as `src/**/*.spec.ts` (picked up by the root Jest). E2E tests live in `packages/<pkg>/test/*.e2e-spec.ts` with a dedicated Jest JSON; CI adds a `--scope` to `test:e2e-native` | root `package.json` `jest` block, `packages/task/test/jest-task-alarm-privacy.json`, `.github/workflows/ci-cd.yml:314` |
| MCP SDK | Only the development stdio server uses `@modelcontextprotocol/sdk ^1.32.2`. There is no existing pattern for an embedded HTTP implementation (new approach proposed) | `packages/mcp-server/package.json:51` |

## Implementation notes

The steps below are kept as approved. The implementation (#583) differs from them as follows.

| Step | Plan | Implementation | Reason |
|---|---|---|---|
| 1-1 | `CoreHandler` takes `(event, context)` | It also has an optional, ignored third parameter `callback?: unknown` | Callers written against `Handler` from `aws-lambda` keep compiling. `createHandler(...).length` is still 2 |
| 1-2 | `ready()` resolves after bootstrap | It also resolves when the app is not on Lambda and listens on a port; the handler then has no server to call. The privacy path rejects only when the attempt produced no server | Outside Lambda, bootstrap ends with `app.listen`, which is a successful start |
| 1-3, 1-4 | Start the app with env vars and assert on `ready()` | The `ready()` and `writeSwaggerFile` tests are in a separate `bootstrap-ready.spec.ts`. They replace `IS_LAMBDA_RUNNING` with a getter and mock `@nestjs/swagger`; the `writeSwaggerDocument` test mocks `prettier` | `IS_LAMBDA_RUNNING` is fixed at load time, and `prettier` 3 loads with a dynamic ESM import that Jest cannot run |
| 2-1 | `dependencies`: core, ajv, `path-to-regexp`, the SDK | `@modelcontextprotocol/server` and `@modelcontextprotocol/core` pinned to 2.6.0, `ajv`, `ajv-formats`, and `path-to-regexp` pinned to 8.4.2, the version Nest's Express router uses | Formats for strict schemas (see 2-3); the pin keeps the path syntax and parameter parsing the same as Nest's router (8.4.2 in this repository's lockfile) |
| 2-3 | `validateMcpOptions` rejects duplicate tool names, `operation !== 'read'`, empty `requiredScopes` and `x-mcp-header` | These rules run at `onApplicationBootstrap` in `buildToolRegistry` (`src/options/validate-tools.ts`). A violation marks the endpoint unavailable, so MCP returns 503 + `-31003` and Nest still boots. The same step compiles the schemas: JSON Schema 2020-12 in strict mode with the standard formats. `x-mcp-header` in an input schema is `tool-input-declares-mcp-header`. Any other unknown keyword or format, any other `x-*` keyword, or a `$schema` other than 2020-12 is `tool-schema-invalid`, and an input schema whose `type` is not `object` is `tool-input-schema-not-object` | `options.tools` holds classes. Names and schemas exist only on the instances that Nest creates. Strict compilation keeps a schema from validating less than its author meant |
| 2-4 | Accept "a client notification method defined for Streamable HTTP" with 202 | Only `notifications/cancelled` is accepted | The SDK (2.6.0) states that core client notifications do not occur over Streamable HTTP in revision 2026-07-28, where cancellation closes the stream. `notifications/cancelled` is still accepted and ignored, to tolerate clients that send it; every other notification is 404 |
| 2-6 | "Responses are always `Content-Type: application/json`" | Responses with a body are JSON. 401, 405, 202 and the ingress 404 have no body | Neither the design nor the specification needs a body for these statuses |
| 2-6 | Default `serverInfo.version` is the package version | The version is read from the package's `package.json` only when `serverInfo` is not configured. If the file cannot be read, as in a bundled application, it is `unknown` | Loading the package must not fail when the file is missing |
| 2-6 | Not specified | An unexpected method falls through to 500 + `-32603`. That branch is unreachable after 2-4 | Defensive default |
| 2-7 | Exact route matching uses "the same `path-to-regexp` settings as Nest's Express" | Exact matching is case-sensitive and rejects a trailing slash (`sensitive: true`, `trailing: false`). A variant is 404 from any API | Only the canonical path enters Nest; every variant that Nest might also route is answered with 404 at ingress |
| 2-7 | Not specified | An `inner` rejection before the deadline returns 500 + `-32603` and logs only the exception class | Without it, Lambda reports an error and API Gateway answers 502 without a JSON-RPC body |
| 2-8 | Providers include `AccessChecker` | The pipeline creates `McpAccessChecker` itself | It has no dependencies of its own, so it does not need to be a provider |
| 3-1 | Unit tests for 2-3 to 2-7 | Also unit tests for the pipeline (2-6) and `McpRouteGuard`. Several tests check that logs and responses never contain a thrown message, the credential or tool data | The reviews found these paths covered only partly by the e2e |
| 3-3 | Add the CI scope | Also excluded `packages/mcp/test/**` from ESLint in `.eslintrc.js` | The e2e fixtures are outside `tsconfig.json`, so type-aware linting cannot parse them |
| 4-1 | Known differences: CORS, ref mismatch with a global guard, bootstrap failure | The README also states that global middleware and interceptors are not detected, recommends `additionalProperties: false` in output schemas, and explains the difference from `@mbc-cqrs-serverless/mcp-server` | Review findings |
| 4-2 | Add to `Upgrade Notes` | Added under `## Unreleased` > `### Features` | The existing changelog uses `Upgrade Notes` only for changes that need action; both changes are additive |
| 4-3 | "Milestone 1 implemented (local exposure, read tools, PAT provider interface)" | The note names what is implemented and what is not, and links to the package README for the differences. It does not use "milestone 1" (mbc-cqrs-serverless-doc#183) | The design does not define milestones |

The review of #583 led to these further changes:

| Step | Change | Reason |
|---|---|---|
| 2-3 | `path` must contain `:tenantCode` and `:projectCode` exactly once each, outside optional groups. A schema with a `__proto__` key anywhere is `tool-schema-proto-key` | A repeated or optional parameter leaves the route parameters ambiguous or missing. Ajv does not validate the value of a `__proto__` property, and when a schema declares it next to nine or more other properties, Ajv treats the key as declared even under `additionalProperties: false` |
| 2-3, 2-5 | Descriptors are deep-frozen copies that keep a `__proto__` key as an own key. A principal whose `dataScope` has a `__proto__`, `constructor` or `prototype` key is incomplete, so the request is 401 | Copying by assignment replaced the copy's prototype, and these keys can match inherited properties in the scope check |
| 2-5, 2-6 | `tools/list` calls `canUseTool` for up to 8 tools at a time. It starts no call after the deadline, an abort or a failed call, answers the first failure without waiting for calls still running, and logs it once | Checking every tool at once has no bound; checking one at a time adds up policy latency |
| 2-6 | Missing route parameters are 500 + `-32603` before authentication. The deadline check also applies once `context.signal` is aborted. Tool output is serialized once and validated as sent, so a `toJSON` method cannot add fields | Review findings |
| 2-7 | Before NestJS, the wrapper checks the JSON body of a POST as core's `express.json()` reads it: invalid JSON is 400 + `-32700`, a top-level value that is not an object or array is 400 + `-32600`, and a charset other than UTF-8 is 400 + `-32600`. It reads headers as the core adapter does, decodes `deflate`, `gzip`, `br` and, where Node supports it, `zstd` up to `REQUEST_BODY_SIZE_LIMIT`, and leaves a larger body to core (413). The deadline is checked after the body check. A result that settles at or after the deadline is 504 even if the timer has not fired | Core's body parser rejects such bodies before the MCP controller, with a response that is not JSON-RPC and may quote the body |
| 2-1 | `bytes` is a dependency | The body check reads the size limit as core does |

Known and not changed: a policy that throws synchronously still lets up to 8 checks start, and a body with a charset other than UTF-8 that is over the limit gets 400, not 413.

## Phases

### Phase 0: decide whether to use the MCP SDK (spike)

| # | Files | Work | Reason | Depends on | Risk |
|---|---|---|---|---|---|
| 0-1 | Scratch only, not committed | **Done (2026-12-30).** Probed `@modelcontextprotocol/server@2.6.0` and `@modelcontextprotocol/client@2.6.0`. (a) Per-method zod request schemas (`DiscoverRequestSchema`, `ListToolsRequestSchema`, `CallToolRequestSchema`, …) are exported from `@modelcontextprotocol/core`, but they do not enforce the 2026-07-28 `params._meta` envelope. The full envelope check is exported from `@modelcontextprotocol/server` as `classifyInboundRequest(request)`, which returns `{ kind: 'reject', rung, httpStatus, code, settled }` or a `modern`/`legacy` route without throwing. It covers the JSON-RPC shape (`id: null`, `1.5`, wrong `jsonrpc`, and batches that are empty or contain an envelope or an invalid element → 400 + `-32600`; a batch without `_meta` and a posted response object are returned as a `legacy` route, not rejected), the era check (`Mcp-Method` mismatch, unsupported version, `initialize` with 2026-07-28 headers → 400 + `-32020`) and the envelope (missing `_meta` fields → 400 + `-32602`), all `settled: true`. It does not check a missing `MCP-Protocol-Version`, a missing `Mcp-Method`, a missing or mismatched `Mcp-Name`, unknown methods, `tools/call` without `name`, or a request method without `id` (classified as a notification). It checks a version or `Mcp-Method` mismatch only after a valid envelope, so an invalid envelope hides the mismatch. (b) Fails: `createMcpHandler` returns 200 + `-32602` for an unregistered tool, 400 + `-32020` for `initialize` with 2026-07-28 headers, 202 for a request method without `id`, and does no authentication. (c) `authInfo` reaches the factory and tools; the abort signal is `extra.mcpReq.signal`. (d) Holds: the pinned client sends `server/discover` first, then `tools/list`. (e) Both packages load with `require` on Node 24; ts-jest is still to be confirmed in 2-1. Also found: the client sends a header value as is when it is safe printable ASCII, and wraps any other value (non-ASCII, leading or trailing whitespace, empty, or one that looks like the sentinel) in the `=?base64?…?=` form | Decide from the real package, not the documentation, whether the HTTP layer can be delegated | none | medium |
| 0-2 | `mbc-cqrs-serverless-doc/docs/embedded-mcp-design.md` and its ja/en translation JSON | Add one paragraph with the result at the end of "Protocol compliance", using the `{{…}}` placeholder format, add the same keys to both translation JSON files, and run the replacement procedure in that repository's CLAUDE.md. Rules: if (b) fails, the module implements the HTTP pipeline and JSON-RPC envelope checks itself; if (a) holds, `params` are validated with the SDK schemas; the (d) `Client` is always the e2e client | Record the decision | 0-1 | low |

Decision (2026-12-30): the module implements the HTTP pipeline itself (because of (b)) and reuses the SDK for the spec-heavy checks: `classifyInboundRequest` for the JSON-RPC shape, era and `params._meta` envelope, and the `@modelcontextprotocol/core` request schemas for `params`. Everything the classifier does not cover, and every result that differs from the design, is implemented in 2-4. The decision is recorded in the design doc (0-2).

- **Requires**: nothing
- **Provides**: the recorded decision and the final dependency list for `packages/mcp/package.json`: `@modelcontextprotocol/server` (for `classifyInboundRequest`) and `@modelcontextprotocol/core` (for the request schemas) in `dependencies`, both pinned to the same exact version (server depends on core at an exact version). Core is the documented public home of the zod schemas; `specTypeSchemas` from server would also work with a single dependency; `@modelcontextprotocol/client` in `devDependencies`

### Phase 1: opt-in core changes (`packages/core`)

| # | Files | Work | Reason | Depends on | Risk |
|---|---|---|---|---|---|
| 1-0 | Working tree | Run `npm ci` and confirm with `npm ls` that `@nestjs/core` 11.2.14, `express` 5.x and `path-to-regexp` 8.x are installed | A stale `node_modules` (Nest 10, Express 4) does not match the lock file | none | low |
| 1-1 | `packages/core/src/interfaces/core-handler.interface.ts` (new), `packages/core/src/interfaces/index.ts` | Define and export `type CoreHandler = ((event: any, context: Context) => Promise<any>) & { readonly ready: () => Promise<void> }`. `Handler` from `@types/aws-lambda` requires a third `callback` argument (`handler.d.ts:85-90`), so use a two-argument type | Public type used by the mcp package | none | low |
| 1-2 | `packages/core/src/bootstrap.ts` | Make `createHandler` return `CoreHandler` with `ready()` on both the default and the privacy path. On the default path, replace the module-level `serverSubject` (`bootstrap.ts:24`) with a `ReplaySubject(1)` created per `createHandler` call; today a second call in the same process gets a handler that points at the first app. Applications that call it once see no change. Keep the bootstrap promise (`const boot = bootstrap(opts); boot.then((server) => serverSubject.next(server))`) and return `boot.then(() => undefined)` from `ready()`. **Milestone 1 does not change what happens when the default path fails to bootstrap**: a scan or DI failure still reaches `process.abort()` through Nest's default `abortOnError` (`bootstrap.ts:39`, `@nestjs/core/nest-factory.js:122-123`), and an `app.init()` failure still ends the process through the unhandled rejection of the `boot.then` chain. Both fail closed, and no 503 is returned. Catching bootstrap failure and returning 503 belongs to milestone 4. On the privacy path, `ready()` waits only for the current attempt (`let ready`) and never triggers a retry; if no server is produced it rejects with `Error('Core application bootstrap failed')`. Retries stay in the handler. `handler(event, context)` behaves as before | Lets the MCP wrapper wait for bootstrap until the deadline and return 504 without entering Nest once it passes (design "Readiness") | 1-1 | medium |
| 1-3 | `packages/core/src/bootstrap.spec.ts` | Update the two source-regex tests to match the `const handlerFn = async (...) =>` form: `validPattern` at `:66-79` and `callbackPattern` at `:56-63` (otherwise the latter silently matches nothing). Add tests: `ready()` is pending before and resolved after bootstrap; on the privacy path a bootstrap failure rejects `ready()` and calling `ready()` does not add attempts; two `createHandler` calls each get their own app and `ready()`; `createHandler(...).length === 2`. A rejecting `ready()` on the default path is not tested in milestone 1, because it comes with an unhandled rejection that the test cannot catch and jest-circus fails the test; milestone 4 covers it | Keep existing tests meaningful and prove existing applications are unaffected | 1-2 | low |
| 1-4 | `packages/core/src/interfaces/app-module-options.interface.ts`, `packages/core/src/bootstrap.ts`, `packages/core/src/swagger/write-swagger-document.ts` (new), specs | Add optional `writeSwaggerFile?: boolean` to `AppModuleOptions`. Move the `swagger.json` write chain (`import('fs')`, `import('prettier')`, formatting, `writeFileSync`; `bootstrap.ts:91-99`) into `writeSwaggerDocument(document)` in its own module, imported by `bootstrap.ts`, and call it only when `opts.writeSwaggerFile !== false`. Keep it fire-and-forget as today (awaiting it would make a write failure fail bootstrap). Swagger UI setup is unchanged; the default is unchanged. Tests: `jest.mock('./swagger/write-swagger-document')` (an intra-module call cannot be intercepted with `jest.spyOn`); per case call `createHandler`, `await handler.ready()`, then assert it was not called for `false` and called once when unset. A separate unit test for `writeSwaggerDocument` mocks `fs.writeFileSync` and checks that formatted JSON goes to `'swagger.json'`. Start the app with `NODE_ENV=local`, the required core env vars, and `AWS_LAMBDA_FUNCTION_*` set before `require` so `IS_LAMBDA_RUNNING` is true (otherwise `app.listen(3000)` runs; `bootstrap.ts:113-116`) | An MCP-only function started locally would overwrite a tracked `swagger.json` with MCP-only content. Applications that use real tables cannot avoid this by changing `NODE_ENV`, because it is also the table-name prefix (`dynamodb.service.ts:144`). The in-memory e2e in 3-2 can and does use `NODE_ENV=dev` | 1-2 | low |

```typescript
// packages/core/src/bootstrap.ts (default path, sketch)
export function createHandler(opts: AppModuleOptions): CoreHandler {
  const snapshot = snapshotCoreAlarmPrivacyOptions(opts)
  if (snapshot.policy.enabled) {
    // ...existing start / attempts / ready / handler body unchanged (only the handler retries)...
    const handlerFn = async (event: any, context: Context) => { /* existing body */ }
    return Object.assign(handlerFn, {
      ready: async () => {
        const { server } = await ready // wait for the current attempt; never retry
        if (!server) throw new Error('Core application bootstrap failed')
      },
    })
  }
  const serverSubject = new ReplaySubject<Handler>(1) // one per call
  const boot = bootstrap(opts)
  boot.then((server) => serverSubject.next(server)) // unchanged (no catch)
  const handlerFn = async (event: any, context: Context) => {
    const server = await firstValueFrom(serverSubject)
    return server(event, context, null)
  }
  return Object.assign(handlerFn, {
    ready: () => boot.then(() => undefined), // rejects when bootstrap fails
  })
}
```

```typescript
// packages/core/src/bootstrap.ts (swagger write, sketch)
if (configService.get<Environment>('NODE_ENV') === Environment.Local) {
  // ...SwaggerModule.setup unchanged...
  if (opts.writeSwaggerFile !== false) {
    void writeSwaggerDocument(document) // extracted write chain; still not awaited
  }
}
```

- **Requires**: nothing
- **Provides**: `CoreHandler` (`packages/core/src/interfaces/core-handler.interface.ts`), `createHandler(opts: AppModuleOptions): CoreHandler` (`packages/core/src/bootstrap.ts`), `AppModuleOptions.writeSwaggerFile?: boolean`

### Phase 2: the `@mbc-cqrs-serverless/mcp` package (`packages/mcp`)

| # | Files | Work | Reason | Depends on | Risk |
|---|---|---|---|---|---|
| 2-1 | `packages/mcp/package.json`, `tsconfig.json`, `README.md`, `src/index.ts` (all new) | Create the package in the same shape as `packages/task`, at lerna's fixed version. `dependencies`: `@mbc-cqrs-serverless/core`, `ajv`, `path-to-regexp` (same version as Nest's Express), the SDK decided in phase 0. `devDependencies`: `@modelcontextprotocol/client`. `scripts`: `build` and `test:e2e-native` (`jest --config ./test/jest-e2e.json --runInBand`) | Picked up automatically by lerna and the `packages/*` workspace | 0-2, 1-1 | low |
| 2-2 | `packages/mcp/src/interfaces/*.ts` (new) | Define the types from the design's "Provisional interfaces" and "access-token contract" as written: `McpModuleOptions`, `McpExposure`, `McpRequestContext`, `McpAccessPolicy`, `McpMembership`, `McpRoleResolver`, `McpToolDefinition`, `McpToolResult`, `McpToolDescriptor`, `AccessTokenPrincipal`, `AccessTokenPrincipalProvider`, `JsonSchema` | Keep the public API aligned with the design | 2-1 | low |
| 2-3 | `packages/mcp/src/options/mcp-configuration.error.ts`, `validate-mcp-options.ts`, `define-mcp-options.ts` (new) | `McpConfigurationError` carries only a `rule` field and never includes configured values in its message. `validateMcpOptions(o): McpModuleOptions` throws it for: duplicate tool names; `operation !== 'read'`; empty `requiredScopes`; missing `roleResolver`; empty or blank `audience`; a `path` without `:tenantCode` or `:projectCode`; empty `allowedApiIds` or one containing an empty or non-string value; `requiredEndpointRoles` missing, empty or containing an empty string; `allowedOrigins` with `*`, wildcards or a non-`https` origin (`http` allowed only for `local`); missing or unknown `exposure`; `local` while `AWS_LAMBDA_RUNTIME_API` is set; `cloudfront` or `private-rest-api` (rule `exposure-not-supported-in-this-release`); `toolTimeoutMs` not an integer in 1000–22000; `LOG_LEVEL=debug` (serverless-express logs the raw event, including the PAT, only at `debug`, not at `verbose`; the adapter logger is milestone 4); `x-mcp-header` anywhere in an `inputSchema`. `defineMcpOptions(factory): McpOptionsRef` evaluates and validates the factory once on the first `resolve()` and memoizes both the result and any thrown error. The ref also holds package-internal state behind a non-exported symbol: `unavailableRule: string \| null` and `markUnavailable(rule)` | Design startup rules; unimplemented exposures fail closed | 2-2 | medium |
| 2-4 | `packages/mcp/src/protocol/error-codes.ts`, `json-rpc.ts`, `headers.ts`, `methods.ts`, `classify.ts` (new) | `MCP_ERROR_CODES = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603, headerMismatch: -32020, unsupportedVersion: -32022, accessDenied: -31001, unavailable: -31003, deadline: -31004 }`. Run the checks in the design's order and stop at the first failure. Call `classifyInboundRequest({ httpMethod: 'POST', protocolVersionHeader, mcpMethodHeader, mcpNameHeader, body })` once up front and keep its result; apply it at the matching step. (1) Request object: a body that is an array (a batch), or that is not a request or notification (for example a response object), is 400 + `-32600`; the module checks this itself, because the classifier returns a `legacy` route for a batch without `_meta` and for a response. Then apply a classifier rejection at rung `jsonrpc-shape` (400 + `-32600`). (2) Headers: a missing `MCP-Protocol-Version` is 400 + `-32020` (design table row 4; the classifier does not check a missing header). A value other than `2026-07-28` is 400 + `-32022` (`UnsupportedProtocolVersionError`) with the supported versions in `data`. `Mcp-Method` is required; `Mcp-Name` is required for `tools/call`. Compare three pairs, and only when the body field is present and well formed: `MCP-Protocol-Version` with a string `params._meta["io.modelcontextprotocol/protocolVersion"]`, `Mcp-Method` with `method`, and `Mcp-Name` with a string `params.name`. A missing or malformed body field is not compared; it fails at step 4 with `-32602`. As the SDK does, strip only HTTP optional whitespace (SP and HTAB) from the raw header value, then decode a value in the `=?base64?…?=` form; never strip whitespace from a decoded value. A sentinel that is not valid Base64 counts as a mismatch. A missing header or a mismatch is 400 + `-32020`. The module makes these comparisons itself and does not rely on the classifier's `era-classification` rejection, because the classifier checks the envelope first and an invalid envelope would hide a mismatch. (3) Method, split by `id` first. With `id`: anything but `server/discover`, `tools/list`, `tools/call` is 404 + `-32601`, including `initialize`. Without `id`: a client notification method defined for Streamable HTTP is accepted with 202 and ignored; a supported request method is 400 + `-32600` (the classifier calls it a notification); anything else is 404 + `-32601`. (4) `params`: apply a classifier rejection at rung `envelope` (400 + `-32602`), then validate with `DiscoverRequestSchema`, `ListToolsRequestSchema` or `CallToolRequestSchema` from `@modelcontextprotocol/core`; failure is 400 + `-32602`. A classifier rejection at rung `era-classification` is ignored at this point (steps 2 and 3 already decided those cases). Any other classifier rejection, or a `legacy` route not handled above, is 400 with the classifier's code (or `-32600`), logged with its `rung` and `cell`. `Mcp-Session-Id` is ignored. `classify.ts` is the only file that imports the SDK, so an upgrade touches one place | Meets the design's protocol table, including "`initialize` with 2026-07-28 headers is 404 + `-32601`" and "`initialize` without `MCP-Protocol-Version` is 400", while reusing the SDK for the parts of the specification most likely to change | 0-2, 2-2 | medium |
| 2-5 | `packages/mcp/src/access/access-checker.ts` (new) | Implement design "Access checks" 1–4. (1) Token tenant/project restrictions against the URL; mismatch is 403 + `-31001`. (2) `roleResolver.resolveMembership`: not a member is 403 + `-31001`, an exception is 503 + `-31003`; `requiredEndpointRoles` is satisfied by a direct or group role, or by a direct `system_admin`. (3) Per tool: `allowedTools`, all `requiredScopes`, `dataScope` keys within `dataScopeKeys`, `requiredRoles`. (4) `accessPolicy`, if present, only after 1–3 pass; an exception is 500. Only an explicit `null` means "unrestricted"; `undefined`, empty arrays and empty objects are rejected with 401 before any check (an incomplete principal, per the design). Deep-freeze `McpRequestContext` except `signal` | Core of authorization; deny by default | 2-2 | high |
| 2-6 | `packages/mcp/src/pipeline/mcp-request-pipeline.ts` (new) | Connect steps 2–8 inside Nest. Step 2: non-POST is 405. Step 3: if `Origin` is present it must match an `allowedOrigins` entry by scheme, host and port, else 403 + `-31001`. The module sends no CORS headers in milestone 1, but core creates the app with `cors: true` (`bootstrap.ts:38`), so responses carry `Access-Control-Allow-Origin: *` and OPTIONS preflight returns 204 before the controller; the POST Origin check still returns 403. Document this in the README as a known difference until milestone 2. Step 4: parse `Content-Type` as a media type (accept `application/json; charset=utf-8`); anything else is 400 + `-32600` (core registers `express.urlencoded` globally, so form bodies must not reach JSON-RPC checks); then the 2-4 checks. Step 5: `principalProvider.getPrincipal(req)` returning null, or `audiences` lacking `audience`, is 401; a provider exception is 503 + `-31003`. Step 6: the 2-5 checks. Step 7: validate input with ajv; failure is a tool result with `isError: true`; otherwise call `handle(input, context)`. Step 8: validate output; failure is 500 + `-32603`; success returns `structuredContent` plus one JSON text `content`; `not_found` gets fixed wording. `server/discover` returns `supportedVersions: ['2026-07-28']`, `capabilities.tools` and `_meta["io.modelcontextprotocol/serverInfo"]`, without listing tools. `tools/list` returns only permitted tools. Both carry cache hints (`ttlMs: 0`, private). `requestId` comes from the store (2-7 step 6). `serverInfo` comes from the optional `serverInfo: { name, version }`, defaulting to `{ name: 'mbc-cqrs-serverless-mcp', version: <package version> }`. `tools/call` on an unregistered or forbidden tool is 403 + `-32602`. Responses are always `Content-Type: application/json` | Centre of acceptance step 1 | 2-3, 2-4, 2-5 | high |
| 2-7 | `packages/mcp/src/handler/invocation-store.ts`, `create-mcp-handler.ts` (new) | `createMcpHandler(ref: McpOptionsRef, inner: CoreHandler): CoreHandler`. (1) For HTTP events (REST proxy, v2.0, ALB) whose `requestContext.apiId` is not in `allowedApiIds` and whose path broadly matches the MCP route (ignoring case, empty segments and percent-encoding), return 404. (2) From an allowed API, a path that does not exactly match the MCP route is 404. (3) Deadline = `requestContext.timeEpoch` or `requestTimeEpoch` + `toolTimeoutMs`, using the wrapper's receive time if that is earlier. (4) Wait for `inner.ready()` until the deadline, attaching `.catch` first so a losing rejection is not unhandled; on deadline return 504 + `-31004` without calling `inner`; on rejection return 503 + `-31003`. (5) Re-check the deadline after `ready()` resolves and return 504 if it passed (requests whose deadline passes during bootstrap never reach Nest). Then, if the ref's `unavailableRule()` is set (global guard detected, 2-8), return 503 + `-31003`. (6) Enter the `AsyncLocalStorage` store `{ fromMcpApi: true, ref, requestId, deadline, signal }` (`requestId` = `context.awsRequestId`) and call `inner(event, context)` until the deadline; on deadline abort `signal` and return 504 + `-31004`. Attach `.catch` to the losing `inner` promise and log a late success as warn and a late failure as error (request id, step and exception class only, no message). With valid options, non-HTTP events go straight to `inner` without a mark. If option evaluation or validation fails, every HTTP event gets 503 + `-31003` and non-HTTP events throw, so the wrapper must only wrap an MCP-only function (design Deployment: the MCP function has no REST routes or event sources); the README states this. Exact route matching uses the same `path-to-regexp` settings as Nest's Express. The returned `ready` is `inner.ready` | Design step 1 and deadline; keeps existing REST APIs from reaching MCP | 1-1, 2-3 | high |
| 2-8 | `packages/mcp/src/mcp-route.guard.ts`, `mcp-controller.factory.ts`, `mcp.module.ts` (new) | `McpRouteGuard` checks that the store's `fromMcpApi` is true, else 500 + `-32603` with an error log (a request that reached the MCP handler without the wrapper is a misconfiguration). It also checks that the injected `MCP_OPTIONS_REF` and the store's `ref` are the same reference, else 503 + `-31003` with error log `options-ref-mismatch` (design: a wrapper holding a different options object is a configuration error; without this check, global-guard detection could be bypassed through a different ref). Because this comparison runs inside Nest, if refs mismatch and a global guard also exists, that guard's response (e.g. 403) may come first instead of 503; no tool runs either way (fail closed). Document as a known difference. `createMcpController(path)` builds a class with `@Controller()`, `@All(path)` (so non-POST reaches the pipeline for the 405) and `@UseGuards(McpRouteGuard)`, passing `@Req()` and `@Res()` to the pipeline and tagging the handler with private-symbol metadata. `McpModule.register(ref): Promise<DynamicModule>` resolves immediately in milestone 1 (waiting for a bootstrap signal comes later). If `ref.resolve()` throws anything (not only `McpConfigurationError`, but also e.g. a missing-env error thrown by the factory; the design treats all as configuration errors), return an empty DynamicModule with no controllers or providers; Nest still boots and the wrapper, which memoized the same error, answers MCP with 503 + `-31003`. Otherwise include `McpGlobalGuardDetector`, which injects `ApplicationConfig` (registered in every module by Nest, `@nestjs/core/injector/module.js:131-134`) and `MCP_OPTIONS_REF`. In `onApplicationBootstrap`, if `getGlobalGuards().length + getGlobalRequestGuards().length > 0` (the scanner puts `APP_GUARD` in one of them, `scanner.js:453,461`), log `global-guard-not-supported-in-this-release` and call the ref's internal `markUnavailable(...)`. The wrapper checks this after `ready()` and before `inner` (global guards run before controller guards, so Nest cannot stop them; the wrapper must). The design fails bootstrap when a global guard sits outside the guard chain; milestone 1 limits this to failing MCP closed. Providers: tools, `principalProvider`, `roleResolver`, `accessPolicy`, `McpRequestPipeline`, `AccessChecker`, `McpGlobalGuardDetector`, `{ provide: MCP_OPTIONS_REF, useValue: ref }`; imports: `options.imports`. Services injected by tools, providers and resolvers must be exported from modules in `options.imports` (a parent module's providers are not visible to the child `McpModule`); the README states this. Core's `RouterModule` adds `/api` only to the root module (`@nestjs/core/router/router-module.js:49-58`), so register `path: 'api/:tenantCode/projects/:projectCode/mcp'` as is. The global guard chain is out of scope for this phase | Design registration API with a dynamic path | 2-6, 2-7 | medium |

```typescript
// packages/mcp/src/options/define-mcp-options.ts
const REF = Symbol('McpOptionsRef')
export const MCP_REF_INTERNAL = Symbol('McpOptionsRefInternal') // package-internal; not exported from index.ts
export interface McpOptionsRef {
  readonly [REF]: true
  resolve(): McpModuleOptions
  readonly [MCP_REF_INTERNAL]: { unavailableRule(): string | null; markUnavailable(rule: string): void }
}
export function defineMcpOptions(factory: () => McpModuleOptions): McpOptionsRef {
  let state: { ok: true; value: McpModuleOptions } | { ok: false; error: unknown } | undefined
  let unavailable: string | null = null
  return Object.freeze({
    [REF]: true as const,
    [MCP_REF_INTERNAL]: Object.freeze({
      unavailableRule: () => unavailable,
      markUnavailable: (rule: string) => { unavailable ??= rule },
    }),
    resolve() {
      if (!state) {
        try { state = { ok: true, value: validateMcpOptions(factory()) } }
        catch (error) { state = { ok: false, error } } // memoize the error too
      }
      if (!state.ok) throw state.error
      return state.value
    },
  })
}

// packages/mcp/src/handler/create-mcp-handler.ts (outline)
export function createMcpHandler(ref: McpOptionsRef, inner: CoreHandler): CoreHandler {
  const handlerFn = async (event: any, context: Context) => {
    let options: McpModuleOptions
    try { options = ref.resolve() } catch { return configurationFailure(event) } // HTTP: 503 / -31003; otherwise throw
    const http = classifyHttpEvent(event) // 'rest' | 'v2' | 'alb' | null
    if (!http) return inner(event, context)
    const ingress = checkIngress(event, http, options) // { ok: false, response } | { ok: true, isMcp }
    if (!ingress.ok) return ingress.response
    if (!ingress.isMcp) return inner(event, context)
    const deadline = computeDeadline(event, http, options.toolTimeoutMs ?? 20000)
    const ready = settleBefore(deadline, inner.ready()) // 'ok' | 'timeout' | 'failed'; loser already caught
    if ((await ready) === 'timeout') return deadlineResponse()   // 504 / -31004, inner not called
    if ((await ready) === 'failed') return unavailableResponse() // 503 / -31003
    if (deadline.passed()) return deadlineResponse()             // re-check right after bootstrap
    if (ref[MCP_REF_INTERNAL].unavailableRule()) return unavailableResponse() // global guard detected
    return invocationStore.run({ fromMcpApi: true, ref, requestId: context.awsRequestId, deadline: deadline.at, signal: deadline.signal }, () =>
      settleBefore(deadline, inner(event, context), { onLate: logLateCompletion }).then((r) =>
        r.kind === 'ok' ? r.value : (deadline.abort(), deadlineResponse()),
      ),
    )
  }
  return Object.assign(handlerFn, { ready: inner.ready })
}
```

- **Requires**: `CoreHandler` from phase 1 and the dependency decision from phase 0
- **Provides**: `defineMcpOptions(factory): McpOptionsRef`, `McpModule.register(ref): Promise<DynamicModule>`, `createMcpHandler(ref, inner: CoreHandler): CoreHandler` and all 2-2 types, exported from `packages/mcp/src/index.ts`

### Phase 3: tests and CI

| # | Files | Work | Reason | Depends on | Risk |
|---|---|---|---|---|---|
| 3-1 | `packages/mcp/src/**/*.spec.ts` (new) | Unit tests. 2-3: each rule rejects. 2-4: a contract test per design table row (missing and mismatched headers, `Mcp-Name` sent as plain text and in the `=?base64?…?=` form, an invalid sentinel, `id: null` and `1.5`, a wrong `jsonrpc`, an empty batch, a batch without `_meta`, a posted response object, unknown methods before an invalid envelope, a request method without `id`, a defined notification (202) and an unknown one (404), `initialize` 404 and 400, a body missing only `params._meta` protocolVersion (`-32602`), and a version or `Mcp-Method` mismatch together with an invalid envelope (`-32020`)), run against the real SDK classifier, so an SDK upgrade that changes a result fails the build. 2-5: `tenantCode`, `projectCode`, `allowedTools` or `dataScope` `undefined` gives 401; tenant/project mismatch; non-member; resolver exception gives 503; missing scope; `allowedTools`; direct `system_admin` vs group role; policy exception. 2-7: apiId mismatch 404; inexact path 404; non-HTTP events pass through; deadline during bootstrap gives 504 and `inner` is not called even if `ready()` later resolves; `ready()` rejection gives 503; `inner` rejecting after the deadline produces no unhandled rejection (do not use `process.on` in the test file, which is Jest's copy; jest-circus fails a test on an unhandled rejection, so a green test with a late-rejecting `inner` proves it, together with a spy confirming `logLateCompletion` ran from the wrapper's `.catch`); configuration errors give 503 for every HTTP event | Tests first (red → green) on the critical authorization paths | written before each of 2-3 to 2-7 | medium |
| 3-2 | `packages/mcp/test/jest-e2e.json`, `test/fixtures/notes-app/*`, `test/mcp.e2e-spec.ts` (new) | The spec runs only under `test/jest-e2e.json` (the root `testRegex: .*\.spec\.ts$` does not match `*.e2e-spec.ts`). In `beforeAll`, first set every needed env var: `AWS_LAMBDA_FUNCTION_NAME`, `AWS_LAMBDA_FUNCTION_VERSION`, `AWS_LAMBDA_FUNCTION_MEMORY_SIZE` (`IS_LAMBDA_RUNNING` is fixed at load time, `packages/core/src/helpers/index.ts:12-15`); the core ConfigModule's required `NODE_ENV`, `APP_NAME`, `EVENT_SOURCE_DISABLED`, `LOG_LEVEL=info`, `ATTRIBUTE_LIMIT_SIZE`, `S3_BUCKET_NAME`, `SFN_COMMAND_ARN`, `SES_FROM_EMAIL` (`packages/core/src/env.validation.ts`); and `APPSYNC_ENDPOINT` (dummy URL), required when `NOTIFICATION_TRANSPORTS` is unset (`validateBuiltinNotificationTransportEnv`, `env.validation.ts:176`). Use a `NODE_ENV` other than `local` (`dev`), because `local` writes `swagger.json`. Then `require` core, the fixture and spy targets from the same registry (Jest registries are per test file; do not use `jest.isolateModules`). Restore env in `afterAll`. Build the anonymous `notes` app: `NotesModule` exporting an in-memory `NotesRepository`; an `AccessTokenPrincipalProvider` with a fixed token table; a `McpRoleResolver` with a mutable member table; a `search_notes` tool injecting `NotesRepository`. Pass `NotesModule` through `options.imports`, not the root module (to exercise the parent/child visibility pitfall). Create `createMcpHandler(ref, createHandler(...))` and connect the official `Client` with `versionNegotiation` pinned to 2026-07-28, replacing its transport `fetch` with a function that converts to an API Gateway v2 event and calls the handler. Verify: the first request is `server/discover`; `tools/list` and `tools/call` succeed; unauthenticated `server/discover` is 401; right after removing a token from the table (simulated revocation) both calls are 401; right after removing a member both are 403; a token marked expired in the fixture's token table makes both return 401; the provider is called once per request; resolver and handler contexts receive the verified principal; `McpRouteGuard` can read the store; GET is 405; a root module with an `APP_GUARD` makes MCP return 503 (with its own `defineMcpOptions` and `createHandler`, since a shared ref would turn the happy path into 503); a factory missing its API-id env var still boots Nest and MCP returns 503; passing different `defineMcpOptions` results to `createMcpHandler` and `McpModule.register` returns 503 and logs `options-ref-mismatch` | Reproduce acceptance step 1 in this repository without any application-specific code | 2-8 | high |
| 3-3 | `.github/workflows/ci-cd.yml:314` | Add `--scope=@mbc-cqrs-serverless/mcp` | Run the e2e in CI | 3-2 | low |

- **Requires**: everything from phase 2
- **Provides**: `npx lerna run test:e2e-native --scope=@mbc-cqrs-serverless/mcp` and the root `npm run test:cov` both pass

### Phase 4: documentation and release

| # | Files | Work | Reason | Depends on | Risk |
|---|---|---|---|---|---|
| 4-1 | `packages/mcp/README.md`, `packages/core/README.md` | Document options, the `local`-only limitation, `ready()`, `writeSwaggerFile`, and known differences (CORS, ref mismatch with a global guard, bootstrap failure deferred to milestone 4), with `notes` examples | Public documentation is written in English | 3-2 | low |
| 4-2 | `CHANGELOG.md` | Add to `Upgrade Notes`: `**core (additive):** createHandler returns CoreHandler with ready(); new option writeSwaggerFile` and `**mcp (new, experimental):** …` | Follow the existing format | 4-1 | low |
| 4-3 | `mbc-cqrs-serverless-doc/docs/embedded-mcp-design.md` and its ja/en translation JSON | Add one sentence to "Design status": "Milestone 1 implemented (local exposure, read tools, PAT provider interface)", update placeholders and translations, and run the replacement procedure | Keep design and implementation in step | 4-1 | low |
| 4-3b | npm settings (done by someone with npm rights, after approval) | Confirm with `npm view @mbc-cqrs-serverless/mcp` that the name is unused (unused as of 2026-12-30). CI publishes with OIDC only (`.github/workflows/ci-cd.yml:323,465-472`); check in the npm documentation whether OIDC alone can publish a package that does not exist yet. If not, publish `@mbc-cqrs-serverless/mcp@0.0.0` once with a token. A first publish always gets `latest` and it cannot be removed, so the `0.0.0` README says "placeholder" and the version is marked with `npm deprecate @mbc-cqrs-serverless/mcp@0.0.0 "placeholder"`. Then configure the trusted publisher (this repository's `ci-cd.yml`) | Avoid a half release where core publishes and mcp fails | 4-2 | medium |
| 4-4 | Tagging | After merging to develop, pre-release with tag `v1.10.0-alpha.0`, only after approval | Consumers reference the package from npm | 4-3b | low |

- **Requires**: phase 3 passing
- **Provides**: `@mbc-cqrs-serverless/core@1.10.0-alpha.0` and `@mbc-cqrs-serverless/mcp@1.10.0-alpha.0` on npm

#### Release results

All times are UTC.

| Step | Result | Difference from the plan |
|---|---|---|
| 4-3b | On 2026-12-31 the name was still unused. The npm documentation says that a trusted publisher can be configured only for a package that already exists on npm, so the placeholder route was taken. An organization owner published `@mbc-cqrs-serverless/mcp@0.0.0` (no code; the README says it is a placeholder) at 16:23, from an interactive `npm login` session with a one-time password, not with a manually created access token. With that first publish, npm also created `0.0.0-stage` ("Temporary package placeholder for staged publishing", registered at 16:22, just before `0.0.0`). Both were deprecated with `npm deprecate "@mbc-cqrs-serverless/mcp@<=0.0.0" "Placeholder with no code. Use 1.10.0-alpha.0 or later."`. The trusted publisher was then configured for GitHub Actions, this repository and `ci-cd.yml`, with no environment and the permissions publish and stage publish. The organization's developers team was given read-write access, as for the other packages | `0.0.0` was published from a login session with a one-time password, not with a manually created access token. The deprecation covers the range `<=0.0.0`, so that it also covers `0.0.0-stage`, and its message names the version to use instead of only "placeholder" |
| 4-4 | The annotated tag `v1.10.0-alpha.0` was pushed on the develop merge commit `55462f3` at 16:33. The CI run for the tag passed, including the publish job. Lerna published all 12 packages as `1.10.0-alpha.0` under the `alpha` dist-tag, and the job created the GitHub Release. `@mbc-cqrs-serverless/mcp@1.10.0-alpha.0` was published through OIDC alone, and it has a provenance attestation (SLSA v1). It depends on `@mbc-cqrs-serverless/core` `1.10.0-alpha.0` | None |
| 4-4 (alpha.1) | On 2027-01-02, after #590 (the ajv-formats comparison keywords) was merged into develop as `520f7e9`, the annotated tag `v1.10.0-alpha.1` was pushed on that commit at 08:20. Pushes to develop run no CI, so the tree of `520f7e9` was first confirmed to be identical to the PR head `fb04341`, whose CI had passed. The CI run for the tag passed, including the publish job. The publish job reported at 08:39 that Lerna had published all 12 packages as `1.10.0-alpha.1` under the `alpha` dist-tag, and the job created the GitHub Release. `@mbc-cqrs-serverless/mcp@1.10.0-alpha.1` was again published through OIDC alone with a provenance attestation (SLSA v1), and it depends on `@mbc-cqrs-serverless/core` `1.10.0-alpha.1`. The registry dates the new version of every package between 08:40 and 08:43, after the job finished at 08:39, and for a few minutes some packages still showed `1.10.0-alpha.0` as `alpha` | Not in the plan. Besides #590, it also ships everything merged since `v1.10.0-alpha.0`: #582 (a code comment and a test fixture value in core, and the text of an mcp-server skill; no behavior change), #589 (infra template snapshot test), #591 (pins `aws-cdk-lib` in the CLI infra template), #592 (refreshes lockfiles for Dependabot alerts) and #581 (this plan) |

`latest` for `@mbc-cqrs-serverless/mcp` stays on the deprecated `0.0.0` until a stable release. Install the pre-release with `npm install @mbc-cqrs-serverless/mcp@alpha`.

Publishing access: on 2027-01-02 a maintainer with npm rights set the publishing access of 15 packages in the `@mbc-cqrs-serverless` scope on npmjs.com to "Require two-factor authentication and disallow tokens": the 12 packages of this repository, `master-web` and `survey-web` (published from mbc-cqrs-serverless-web), and the deprecated `web`. The earlier note said to match the other packages, but they still had the default (two-factor authentication or a granular access token with bypass 2FA), so `mcp` was changed first and the other 14 packages the same day. The setting affects only token-based publishing. This repository publishes through the trusted publisher (OIDC) alone, and `1.10.0-alpha.1` of all 12 packages was published that way, so releases are not affected. A token can no longer publish these packages; a manual publish needs an interactive login with a one-time password.

## Test strategy

- Unit: every branch of 2-3 to 2-7 (one per design table row), written first.
- Integration: the `notes` e2e with the official client (3-2).
- Browser E2E: not needed. Milestone 1 clients are CLIs and SDKs; Origin and CORS come later.

## Success criteria

Checked against #583. The e2e with the official client covers the protocol, authentication and configuration items. The unit tests for the wrapper cover the deadline and late-rejection items, and the privacy-path bootstrap failure with a rejecting `ready()`.

- [x] With the official client pinned to 2026-07-28, the first request is `server/discover`, and `tools/list` and `tools/call` succeed without falling back to `initialize`.
- [x] Unauthenticated `server/discover` is 401; `initialize` with 2026-07-28 headers is 404 + `-32601`; `initialize` without `MCP-Protocol-Version` is 400.
- [x] Right after revocation, `tools/list` and `tools/call` with the same token return 401 with no wait or retry.
- [x] Expired tokens and removed members are rejected on the next request.
- [x] One token verification per request, and resolver and handler contexts receive the verified principal.
- [x] Existing applications using `createHandler` behave as before (all existing core tests pass).
- [x] `inner` is never called after the deadline, and late rejections produce no unhandled rejection.
- [x] On configuration errors (including missing env vars) or a global guard, MCP returns 503 and Nest still boots.
- [x] On the privacy path (`diagnosticLogPrivacy` enabled), a bootstrap failure makes MCP return 503. A default-path bootstrap failure still ends the process, as today; milestone 4 handles it.
- [x] No code, test or README in this repository contains application-specific names or behaviour.

## Risks and mitigations

- The `AsyncLocalStorage` store might not propagate from serverless-express to the Nest handler: 3-2 first checks that `McpRouteGuard` reads the store. If it does not, pass the mark through a `WeakMap` keyed by the event from `getCurrentInvoke()`.
- Deferring parts of the design (guard chain, body parser, audit log, CORS) might weaken safety assumptions: only the `local` exposure is implemented, and startup is refused when `AWS_LAMBDA_RUNTIME_API` is set. Nothing is deployed until later milestones are done.

## Open questions

1. **Phase 0 outcome**: resolved on 2026-12-30 (see 0-1 and the decision below it).
2. **First npm publish** (4-3b): resolved on 2026-12-31. The npm documentation says that a trusted publisher can be configured only for a package that already exists, so the placeholder route was taken (see [Release results](#release-results)).
3. **Pre-release tag**: resolved on 2026-12-31. `v1.10.0-alpha.0` was approved and pushed (minor bump because core gains a public type).

## Plan review

- The plan was checked against the cited code before publication. Behaviour found to need larger core changes (bootstrap failure handling) was moved to milestone 4. All open questions are now resolved.

## Out of scope (later milestones, each with its own plan)

- M2: steps 2 and 4 (own body parsing, `-32700` and 413, Origin and CORS responses, preflight)
- M3: steps 3, 5, 6 and 7 (tenant and project isolation tests, token narrowing, self-service issuance, all startup rules)
- M4: core guard chain, `rejectPaths`, the `AsyncLocalStorage` invocation context, the adapter logger, and bootstrap failure (step 8): `abortOnError: false` with a caught failure and 503 + `-31003` for functions using the MCP wrapper, a `McpModule.register` that waits for the bootstrap signal, an attempt time limit, and replacing the execution environment, as in the design's "Changes to the core bootstrap"
- M5: failures, deadlines, metrics and the audit log (step 9)
- M6: the administrator endpoint and `private-rest-api` (step 10)
- M7: the `cloudfront` exposure, WAF, CDK constructs, and CLI templates (step 16, Deployment)
- M8: moving the REST side to the token contract (steps 12–14)
- M9: calling another API (step 11)
- M10: Cognito resource binding (step 15)
