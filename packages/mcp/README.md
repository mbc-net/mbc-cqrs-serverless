![MBC CQRS serverless framework](https://mbc-cqrs-serverless.mbc-net.com/img/mbc-cqrs-serverless.png)

# @mbc-cqrs-serverless/mcp

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

> **Experimental.** This release implements part of the [embedded MCP design](https://mbc-cqrs-serverless.mbc-net.com/docs/embedded-mcp-design): the `local` exposure, read-only tools and the `AccessTokenPrincipalProvider` interface, which the application implements for its credentials. Do not deploy it to a public endpoint yet.
>
> This package is not [`@mbc-cqrs-serverless/mcp-server`](https://www.npmjs.com/package/@mbc-cqrs-serverless/mcp-server), the MCP server for development tools that runs on the developer's machine.

Adds a [Model Context Protocol](https://modelcontextprotocol.io/) endpoint (revision 2026-07-28, Streamable HTTP, stateless) to an MBC CQRS Serverless application. The endpoint serves `server/discover`, `tools/list` and `tools/call` for the tools the application registers, and checks the caller's credential and current permissions on every request.

## Installation

```bash
npm install @mbc-cqrs-serverless/mcp
```

## Usage

Define the options once and pass the same object to the module and to the Lambda handler wrapper.

```typescript
// mcp-options.ts
import { defineMcpOptions } from '@mbc-cqrs-serverless/mcp'

import { requiredEnv } from './config' // returns the variable or throws
import { NotesModule } from './notes/notes.module'
import { NotesPrincipalProvider, NotesRoleResolver } from './notes/mcp-auth'
import { SearchNotesTool } from './notes/search-notes.tool'

export const mcpOptions = defineMcpOptions(() => ({
  path: 'api/:tenantCode/projects/:projectCode/mcp',
  allowedOrigins: [],
  allowedApiIds: [requiredEnv('MCP_API_ID')], // throws when unset: MCP then answers 503
  exposure: { type: 'local' },
  imports: [NotesModule], // modules that export what the tools and providers inject
  tools: [SearchNotesTool],
  audience: 'https://mcp.example.com',
  principalProvider: NotesPrincipalProvider,
  roleResolver: NotesRoleResolver,
  requiredEndpointRoles: null, // any project member
}))

// app.module.ts
import { McpModule } from '@mbc-cqrs-serverless/mcp'
import { Module } from '@nestjs/common'

@Module({ imports: [McpModule.register(mcpOptions)] })
export class AppModule {}

// main.ts (an MCP-only function)
import { createHandler } from '@mbc-cqrs-serverless/core'
import { createMcpHandler } from '@mbc-cqrs-serverless/mcp'

export const handler = createMcpHandler(
  mcpOptions,
  createHandler({ rootModule: AppModule, writeSwaggerFile: false }),
)
```

- **`path`** must contain `:tenantCode` and `:projectCode` exactly once each, outside optional groups.
- **Tools** implement `McpToolDefinition`: a unique `name`, JSON schemas for input and output, `operation: 'read'`, `requiredScopes`, `requiredRoles`, `dataScopeKeys` and `handle(input, context)`. `handle` returns `{ ok: true, value }`, `{ ok: false, error: 'not_found' }` or `{ ok: false, error: 'invalid_input', message }`.
- **The principal provider** implements `getPrincipal(request)`. It maps the request's credential to an `AccessTokenPrincipal`, or returns `null` (401). It throws on a verifier outage (503). A principal whose `audiences` do not include `audience` also receives 401. Only an explicit `null` restriction (`allowedTools`, `dataScope`) means "not narrowed".
- **The role resolver** implements `resolveMembership(principal, tenantCode, projectCode)` and returns `{ member: false }` or `{ member: true, directRoles, groupRoles }` from the application's permission store on every request. It never reads roles from the token.
- **Schemas** use JSON Schema 2020-12 with the standard formats, and the input schema must have `type: 'object'`. They are compiled in strict mode: an unknown keyword or format, the format comparison keywords of `ajv-formats` (`formatMinimum`, `formatMaximum`, `formatExclusiveMinimum`, `formatExclusiveMaximum`; they are not supported), any `x-*` keyword, a `$schema` other than 2020-12 (for example draft-07 output of a schema generator), and a `__proto__` key anywhere in a schema (Ajv does not validate such a property) make the endpoint unavailable. The output is validated after JSON serialization, exactly as it is sent, so a `toJSON` method cannot add fields. Set `additionalProperties: false` in output schemas, so that a field the tool returns by mistake fails validation instead of reaching the client.
- **`serverInfo`** defaults to this package's name and version. Set it explicitly in a bundled application, where the package's own `package.json` may not be found.
- **Access policies:** `tools/list` calls `canUseTool` for every registered tool, up to 8 at a time. It starts no further call after the deadline or after a call throws, and answers without waiting for calls still running. Keep the policy cheap or cache its lookups when there are many tools.
- **Visibility:** services that tools, providers and resolvers inject must be exported by a module in `imports`. Providers of the root module are not visible to `McpModule`.

## Behaviour

Each request goes through ingress (API ID and exact route), a JSON body check (a POST whose JSON body does not parse gets 400 with `-32700` before NestJS, so before the method and Origin checks; a charset other than UTF-8 gets 400 with `-32600`; like core's body parser, the check decodes a `deflate`, `gzip` or `br` body, and `zstd` where Node supports it, and leaves a body over `REQUEST_BODY_SIZE_LIMIT` to core, which answers 413), method (POST only), Origin, protocol headers and JSON-RPC checks, authentication, access checks, input validation, the tool, and output validation. Each step returns its own status and JSON-RPC error code, as listed in the design's [Request handling](https://mbc-cqrs-serverless.mbc-net.com/docs/embedded-mcp-design#request-handling) table. The whole request has a deadline of `toolTimeoutMs` (default 20000 ms, from the time API Gateway received it). If the deadline passes before the request enters NestJS, for example during a cold start, the wrapper returns 504 without calling the inner handler. If it passes later, the wrapper returns 504 and aborts `context.signal`; a tool keeps running unless it observes the signal.

## Limitations in this release

- Only the `local` exposure is implemented. It requires a Lambda emulator, such as serverless-offline, that delivers API Gateway events with `requestContext.apiId`, and in a deployed function (where `AWS_LAMBDA_RUNTIME_API` is set) the options fail validation, so the wrapper answers 503 as described below. `cloudfront` and `private-rest-api` fail the endpoint closed.
- **The MCP API serves only the MCP route.** From an API in `allowedApiIds`, every other path returns 404. Other APIs reach the application's other routes, but never the MCP route.
- **Wrap only an MCP-only function.** When the options fail to evaluate or validate, the wrapper answers every HTTP event with 503 and throws for any other event. NestJS still starts.
- **Global guards are not supported.** When the application registers an `APP_GUARD` or `useGlobalGuards`, the endpoint answers 503.
- **Global middleware and interceptors** are not detected. Anything registered with `app.use()`, `NestModule.configure` or `useGlobalInterceptors` sees MCP requests, including the `Authorization` header and the body, before the module does. Keep such code out of the MCP function, or make sure it neither logs nor rejects these requests.
- **Invalid tools** (duplicate names, a non-read operation, empty `requiredScopes`, `x-mcp-header` in an input schema, an invalid schema) make the endpoint answer 503 instead of stopping the application.
- **CORS:** the module sends no CORS headers yet, and the core bootstrap answers preflight requests with `Access-Control-Allow-Origin: *`. A POST with an unlisted `Origin` still receives 403.
- **Options reference mismatch:** when the wrapper and the module receive different `defineMcpOptions` results, MCP requests receive 503. If a global guard also exists, its response may come first. No tool runs either way.
- **Bootstrap failure:** without `diagnosticLogPrivacy`, a failed core bootstrap still ends the process, as in other functions. With it, MCP requests receive 503.
- **`LOG_LEVEL=debug`** is rejected, because the Lambda adapter logs raw events, including credentials, at that level.

## License

Copyright © 2024-2026, Murakami Business Consulting, Inc. [https://www.mbc-net.com/](https://www.mbc-net.com/)

This project is under the [MIT License](../../LICENSE.txt).
