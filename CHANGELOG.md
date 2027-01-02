# Change Log

All notable changes to this project will be documented in this file.
See [Conventional Commits](https://conventionalcommits.org) for commit guidelines.

## Unreleased

### Features

- **core:** `createHandler` now returns a `CoreHandler`, the same Lambda handler with a
  `ready()` method that resolves once the application has bootstrapped. The new
  `writeSwaggerFile` option (default `true`) can turn off writing `swagger.json` when `NODE_ENV`
  is `local`, so that an additional handler does not overwrite it.
  Existing handlers need no change.
- **mcp:** new experimental package `@mbc-cqrs-serverless/mcp` adds a Model Context Protocol endpoint
  (revision 2026-07-28, stateless Streamable HTTP) with `server/discover`, `tools/list` and
  `tools/call` for read-only tools. Each request is authenticated by an application-provided
  principal provider and checked against the caller's current roles. This release supports only
  the `local` exposure for development with a Lambda emulator; do not deploy it to a public
  endpoint yet. See the [package README](packages/mcp/README.md) for the limitations.

### Bug Fixes

- **cli:** the infra template that `mbc new` scaffolds now pins `aws-cdk-lib` to `2.280.1` instead of
  `^2.147.0`. A new `aws-cdk-lib` release can change the synthesized template, for example the
  Node.js runtime of the Lambda function behind `AwsCustomResource`, and that broke the template's
  snapshot test without any change in this repository. Existing projects are not affected. When you
  upgrade `aws-cdk-lib`, update the snapshot in the same change.
- **mcp:** tool schemas no longer accept the format comparison keywords of `ajv-formats`
  (`formatMinimum`, `formatMaximum`, `formatExclusiveMinimum`, `formatExclusiveMaximum`). When an
  application installed an older ajv at the top of `node_modules`, a schema with one of them
  passed the startup check and then failed on every `tools/call`. Such a schema now makes the
  endpoint unavailable at startup (`tool-schema-invalid`), like any unknown keyword.

## [1.9.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.9.0) (2026-12-23)

### Upgrade Notes

- **core (breaking):** core now depends on NestJS 11 (`@nestjs/common`, `@nestjs/core` and
  `@nestjs/platform-express` `^11.2.14`), Express 5 and `@nestjs/swagger` 11. Upgrade every
  `@mbc-cqrs-serverless/*` package and every `@nestjs/*` package of the application together,
  then run `npm ls @nestjs/core` to confirm a single 11.x installation. An application that keeps
  NestJS 10 gets a second NestJS under core and fails at startup with dependency injection errors.
  Name Express 5 wildcard routes (`files/*splat`, `forRoutes('{*splat}')`), update
  `@types/express` to v5, and review `@ApiProperty({ type: 'object' })` properties (use
  `selfRequired: false` to mark the property itself optional). Core keeps the extended query
  parser, so nested and array query parameters are parsed as before. See the
  [v1.9.0 migration guide](https://mbc-cqrs-serverless.mbc-net.com/docs/migration/v1.9.0).
  ([#546](https://github.com/mbc-net/mbc-cqrs-serverless/pull/546))
- **core (behaviour change):** `CommandService.updateTtl()` now updates only the `ttl` attribute
  of the previous command version with `UpdateItem` and the condition `attribute_exists(pk)`,
  instead of writing the whole item again. If the previous version is deleted in the meantime, it
  returns `null` and no longer re-creates the row. The Lambda role needs `dynamodb:UpdateItem` on
  the command table; roles that follow the generated template already have it.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))
- **master (behaviour change):** `MasterSettingService.checkExistCode(tenantCode, code)` now
  matches the setting sort key (`MASTER_SETTING#<code>`) instead of `masterCode`. A code that is
  empty or contains `#` or `@` returns `false`, and `USER` and `GROUP` no longer match personal or
  group settings. The `master-rds.handler.ts` template now stores the full code after the first
  `#` in `masterCode`; existing projects keep their own handler and do not need to change it.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))

### Features

- **core:** opt-in `diagnosticLogPrivacy: 'metadata-only-v1'` replaces framework and application
  log output with fixed metadata records and returns generic DynamoDB error bodies.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))
- **core/task:** opt-in `alarmMessagePrivacy: 'metadata-only-v1'` sends core command and task SNS
  alarms that contain only metadata. It requires `diagnosticLogPrivacy` and a separate
  `SNS_ALARM_TOPIC_ARN`. Import alarms are not covered yet.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))
- **core:** opt-in `strictPublication` option of `CommandModule.register()`, which exposes a
  publication-only `StrictPublicationPort` for domains that coordinate DynamoDB ledger ownership,
  and the `strict-inline-v1` safety profile.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))
- **master:** `validateDataWriteKey()` hook and `masterDataService` module option, so that a
  `MasterDataService` subclass validates write keys for the built-in routes, bulk upsert and copy
  task. `prepareBulkKeys()` is now public.
  ([#536](https://github.com/mbc-net/mbc-cqrs-serverless/pull/536))
- **cli:** `mbc new` aligns the NestJS, Swagger, testing and Express type versions of the
  generated project with the selected core release.
  ([#546](https://github.com/mbc-net/mbc-cqrs-serverless/pull/546))

### Bug Fixes

- **core:** preserve JSON request parsing with Express 5 by pinning
  `@codegenie/serverless-express` 4.17.0, and declare the runtime dependencies core needs outside
  the workspace (AWS SDK clients, Smithy utilities, RxJS, Express).
  ([#546](https://github.com/mbc-net/mbc-cqrs-serverless/pull/546))

### Security

- **core:** the NestJS 11 floor includes the fix for
  [CVE-2026-35515](https://github.com/advisories/GHSA-36xv-jgw5-4q75).
  ([#546](https://github.com/mbc-net/mbc-cqrs-serverless/pull/546))
- **cli:** remove the `rimraf` dependency, which pulled in vulnerable `glob` and `minimatch`
  releases (GHSA-3g3m-2fjr-6pw4, GHSA-c859-jr93-m5j4, GHSA-g3hv-75wg-m249). `mbc ui-common` now
  removes files with `fs.promises.rm`.
  ([#569](https://github.com/mbc-net/mbc-cqrs-serverless/pull/569))
- **cli:** update `simple-git` to 4.3.0, with a compatibility adapter for the Serverless
  Dashboard plugin, and update `http-cache-semantics`, `nodemailer` and `aws-ses-v2-local` in the
  template lockfile. These changes only reach newly generated projects.
  ([#547](https://github.com/mbc-net/mbc-cqrs-serverless/pull/547),
  [#562](https://github.com/mbc-net/mbc-cqrs-serverless/pull/562),
  [#565](https://github.com/mbc-net/mbc-cqrs-serverless/pull/565))
- Update audited dependencies in the workspace and the local AppSync and Cognito simulators, and
  update `@hono/node-server` to 2.1.13 (mcp-server). Existing applications should update these in
  their own lockfiles.
  ([#545](https://github.com/mbc-net/mbc-cqrs-serverless/pull/545),
  [#549](https://github.com/mbc-net/mbc-cqrs-serverless/pull/549))

## [1.8.5](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.5) (2026-12-16)

### Upgrade Notes

- **directory (behaviour change):** `GET /api/directory/summary` now returns every tenant only to
  `system_admin` callers, including a tenant-wide `system_admin` (a `custom:roles` entry without
  a tenant) whose JWT has no `custom:tenant`. Every other caller receives only their own tenant's
  entry, and a caller without a resolved tenant gets 403. `DirectoryService.getTenantFileSizeSummary()` now takes
  `{ invokeContext }` like the other service methods; a call without a user context is rejected.

### Security

- **directory:** `GET /api/directory/summary` returned every tenant's code, file count and total
  file size to any authenticated user
  ([GHSA-gh25-vx8x-29r8](https://github.com/mbc-net/mbc-cqrs-serverless/security/advisories/GHSA-gh25-vx8x-29r8)).
  The summary is now scoped to the caller's tenant unless the caller is a `system_admin`.

## [1.8.4](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.4) (2026-12-16)

### Upgrade Notes

- **directory (security, every application that mounts the directory controller):** upgrade
  `@mbc-cqrs-serverless/directory` to 1.8.4. The caller's identity now comes only from the
  authenticated JWT, so clients that change behaviour by sending a different `email` or `tenant`
  get the result for the signed-in user instead:
  - The `email` query/body field of every directory request is deprecated and ignored. The caller
    must have an `email` claim in the JWT (the Cognito ID token has one) for `RESTRICTED` and
    `DOMAIN` permissions to match.
  - `POST /api/directory/file/view` now requires `id`, the directory item id (`{pk}#{sk}`), and
    signs the `s3Key` stored on that item after a read-permission check. The `key` field is
    ignored; requests that send only `key` are rejected with 400.
  - `POST /api/directory/file` ignores the body `tenant` and uploads under the caller's tenant.
  - `PATCH /api/directory/:id/copy` rejects a `path` outside the caller's tenant prefix and now
    requires read permission on the source item.
- Projects scaffolded before v1.8.1 must also apply the v1.8.1 Cognito app-client fix. Otherwise a
  user who can rewrite their own `email` attribute can still match another user's `RESTRICTED` or
  `DOMAIN` permission within the same tenant.

### Security

- **directory:** Enforce tenant isolation and caller identity on every directory operation
  ([GHSA-cqmq-8pr7-47f5](https://github.com/mbc-net/mbc-cqrs-serverless/security/advisories/GHSA-cqmq-8pr7-47f5)).
  In 1.8.3 and earlier, `findOne`, `findHistory`, `restoreHistoryItem`, `restoreTemporary`,
  `rename`, `move` and `copy` did not compare the item's tenant with the caller's, and every
  permission check used the `email` sent by the client. An authenticated user could read another
  tenant's file records by supplying a permitted email address. `POST /api/directory/file/view`
  presigned a download URL for any key in the private bucket, and `POST /api/directory/file`
  presigned an upload URL into any tenant's prefix. All operations now take the tenant and email
  from the JWT, reject items from other tenants, and presign only keys the caller is allowed to
  read or write under their own tenant.
  ([#537](https://github.com/mbc-net/mbc-cqrs-serverless/pull/537))
  Reported by [@kta1kri](https://github.com/kta1kri); fixed by [@tudang-z](https://github.com/tudang-z).

## [1.8.3](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.3) (2026-12-06)

### Bug Fixes

- **core:** Preserve `consistentRead` through `CommandService.getItem` with a
  versionless sort key and `getLatestItem`, including every command-version lookup
  and the initial data-table read. `DataService.getItem` now accepts the same
  optional read options. Calls without options retain eventually consistent reads.
  ([#531](https://github.com/mbc-net/mbc-cqrs-serverless/pull/531))
- **deps:** bump `cross-spawn` to 7.1.2 and 6.0.10.
  ([#532](https://github.com/mbc-net/mbc-cqrs-serverless/pull/532))

## [1.8.2](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.2) (2026-11-25)

### Upgrade Notes

- **core (opt-in):** `EXPLICIT_TENANT_SELECTION_CODES` defaults to empty, so applications
  that do not enable it retain the existing JWT home-tenant selection. Before enabling it,
  clients must omit `x-tenant-code` when no tenant is selected. Use `common` for a named
  selection or `common,*` to allow authorized selection of other tenants as well.
- A selected tenant requires direct membership or `system_admin` authority. Only the selected
  tenant's direct roles and groups are used; `system_admin` authority is retained across scopes.
  Named codes take precedence over `*`: an unauthorized named selection retains the legacy
  home fallback, while an unauthorized wildcard selection resolves no tenant and is denied.
  Missing or empty headers retain home selection, and a literal `*` header is rejected while
  the opt-in is enabled. See [Explicit tenant selection](packages/core/README.md#explicit-tenant-selection-opt-in)
  for the configuration and authorization rules.

### Features

- **core:** support explicit tenant selection consistently in `getUserContext()` and
  `RolesGuard`, including direct membership, scoped/global `system_admin`, selected-tenant
  role and group isolation, and normalized opt-in headers. Applications may now select an
  authorized ordinary tenant even when the JWT home tenant differs.
  ([#522](https://github.com/mbc-net/mbc-cqrs-serverless/pull/522))

### Bug Fixes

- **core:** reject unauthorized wildcard selections and no-home whitespace headers instead
  of authorizing an unintended tenant. The opt-in does not change the defaults of
  `COMMON_TENANT_CODES` or `CROSS_TENANT_ROLES`.
- **cli/build:** await the generation runner, isolate its child-process tests, correct the
  JSONStream type alias and picomatch lock entry, and exclude raw EJS assets from coverage
  while retaining schematic implementation coverage.
  ([#522](https://github.com/mbc-net/mbc-cqrs-serverless/pull/522))

## [1.8.1](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.1) (2026-11-25)

### Upgrade Notes

- **cli (security, every project):** add
  an explicit `writeAttributes` allowlist containing only `name` using
  `ClientAttributes.withStandardAttributes` with `fullname` enabled
  to `apigw-client` in your own `infra/libs/infra-stack.ts` and, in ECS mode, grant the task role
  the Cognito admin actions; then deploy. The client is updated in place (same client ID, existing
  sessions stay valid). Frontends that update any attribute other than `name` themselves must move
  that to an API endpoint. The `mbc-migrate` skill's v1.8.0 → v1.8.1 guide has the exact lines, a
  CLI stopgap for projects that cannot deploy right away, and how to check whether the hole was
  already used.

### Security

- **cli:** The scaffolded Cognito app client (`apigw-client` in `infra/libs/infra-stack.ts`) set
  no write attributes, so Cognito let every signed-in user call `UpdateUserAttributes` with their
  own access token on every writable attribute, including `custom:roles`, `custom:tenant` and
  `custom:groups`. Any user could grant themselves `system_admin`, join a privileged group or move
  to another tenant. New projects now allow users to write only `name`; other attributes are
  updated server-side through
  `AdminUpdateUserAttributes`. The ECS task role now gets the same Cognito admin actions as the
  Lambda, so that path works in ECS mode too. **Every project scaffolded before this release is
  affected and must apply the upgrade note above.** ([#523](https://github.com/mbc-net/mbc-cqrs-serverless/pull/523))

## [1.8.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.8.0) (2026-11-15)

### Upgrade Notes

- **master (behaviour changes):** two copy fixes change behaviour for every application. Master
  copy now reads data from the source setting's tenant instead of a hard-coded tenant,
  and it now copies sequences, which it never did because both keys were built from the target
  tenant. A target sequence behind the source jumps to the source's
  value; the write is conditional, so a target that issued numbers in the meantime is never moved
  back. ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (copy):** with `controllerAuth` set, `POST /api/master-setting/copy` requires
  `system_admin`; roles in `controllerAuth.write` no longer allow it. With a resolver registered,
  `MasterSettingService.copy` requires `system_admin` and a `'*'`/`'*'` write grant; a resolver
  that gives `system_admin` narrower grants blocks copy. For copy, `system_admin` must come from
  the `custom:roles` claim; group-derived roles do not count.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** creating a tenant-level override of a common setting that has no `systemId` now
  treats that common setting as `shared`: a requested `systemId` other than `shared` is rejected
  with 400, write access to `shared` is required, and the override stores no `systemId`.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** a setting code that is empty, equals `MASTER_SETTING` or contains `#` is now rejected
  with 400, for every application: as the `code` of every setting create and upsert (common,
  tenant, group, user and bulk), and as the `settingCode` of data create, upsert, both bulk
  endpoints and `MasterDataService.list` (`GET /api/master-data`). Such a code built the key of
  another row, such as a user's personal setting. Every bulk route checks the keys of all its
  items before the first write. With a resolver registered, `list` also leaves out rows the
  caller may not read.
  `MasterDataService.update` and `delete` (`PUT`/`DELETE /api/master-data/:pk/:sk`) now reject a
  `MASTER_SETTING#...` key: setting rows are changed through `/api/master-setting` only.
  Conversely, `MasterSettingService.updateSetting` and `deleteSetting` (`PATCH`/`DELETE
  /api/master-setting/:pk/:sk`) reject a key that does not start with `MASTER_SETTING#` and a
  code (group and user keys such as `MASTER_SETTING#USER#u1#S1` are still accepted): data rows
  are changed through `/api/master-data` only. The setting-code rule also applies to
  `getSetting` (`GET /api/master-setting/:code`), so a code such as `USER#u1#S1` no longer reads
  another user's personal row, and a master data `code` must be
  non-empty and contain no `#`. Stored rows are not changed or migrated: a master data row already
  stored with `#` in its `code` stays readable and can still be updated or deleted by key through
  `/api/master-data/:pk/:sk`, but a create or upsert that sends such a code is rejected. Check
  integrations that generate codes with `#` before upgrading.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** `@`, the sort-key version separator, is now rejected like `#` in every key segment:
  setting codes, data `settingCode` and `code`, and the `userId` and `groupId` of group and user
  settings (`POST /api/master-setting` with a group or user target). The command service cuts a
  sort key at its last `@`, so such a segment stored a different row from the one that was
  checked: a `userId` of `u1#OTHER@x` wrote the personal setting `OTHER` instead of the requested
  code. `MasterSettingService.updateSetting`/`deleteSetting` and `MasterDataService.update`/`delete`
  also reject a key whose sk contains `@`. **Stored rows can be affected.** In 1.7.0 a single `@`
  silently cut the key there: the setting code `a@b` wrote `MASTER_SETTING#a`, the data code `a@b`
  wrote `S1#a`, and the personal setting `S1` of the user `u@example.com` wrote
  `MASTER_SETTING#USER#u`, possibly over another row. Two or more `@` stored a row whose key still
  holds `@`: the setting code `X@Y@Z` was stored as `MASTER_SETTING#X@Y` and the data code `a@b@c`
  as `S1#a@b`. In 1.8.0 such a row still appears in lists and can be read by its key, but
  `getSetting` (`GET /api/master-setting/:code`) rejects its code and every update and delete
  rejects its key, all with 400. Find these rows by an `sk` containing `@` in the master data
  table in DynamoDB (`<prefix>master-data`) or in the RDS `masters` table (for example
  `WHERE sk LIKE '%@%'`). A key cut at a single `@` has no `@` left, so look in the source systems
  for codes and user or group ids that contain `@`. To make such a row reachable through the API
  again, re-create it under a valid key and remove the old row from DynamoDB and RDS directly (the
  API can no longer change it). Check integrations that use e-mail addresses or other values with
  `@` as a `userId`, `groupId` or code before upgrading.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** a setting update that omits `settingValue` no longer clears the setting's `attributes`
  (and its owner), one that omits `name` keeps the name, and a data update that omits `seq` keeps it.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** for an application that sets neither `controllerAuth` nor a resolver, the other
  changes are: a `__systemId` key sent by a client in `attributes` is now always removed;
  responses go through `toPublicRow`, so a row stored earlier with a client-planted `__systemId`
  returns it as a top-level `systemId`; `GET /api/master-access` is added when the controllers
  are enabled; the DTOs accept `systemId` and `includeCommon`; and `POST /api/master-bulk` upserts
  settings before data instead of both at once.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (bulk):** bulk writes are not transactional. `POST /api/master-bulk` writes its settings
  before it runs the access (resolver and grant) checks of its data items, so with a resolver
  registered a request whose data item is forbidden (403) or has no setting (400) fails after its
  settings were written.
  `POST /api/master-setting/bulk` and `POST /api/master-data/bulk` check access for all of their
  items before writing any of them, and every bulk route and bulk service method checks the keys
  of all items first. Send settings and data in separate requests if a partial write is a
  problem.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (`controllerAuth`):** the guard first runs the core `RolesGuard` tenant check, which
  knows only the `COMMON_TENANT_CODES` environment variable (default `common`), not the module's
  `commonTenantCode`. A caller without a `custom:tenant` claim who names the common tenant in
  `x-tenant-code` and holds no cross-tenant role is therefore rejected with 403 when
  `commonTenantCode` is not listed in `COMMON_TENANT_CODES`. Add it there if such callers read the
  common tenant. ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (RDS):** applications generated earlier must add a nullable `system_id` column and
  write `systemId: getSystemId(cmd)` in their own RDS handler, because `update-scheme.ts` does
  not change an existing schema or handler. Needed only when a resolver is registered. With a
  resolver registered, the application now refuses to start if the Prisma `Master` model has no
  `systemId` field. ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (resolver):** with a resolver registered, read methods called without `invokeContext`
  are denied. Server-side code must pass `{ invokeContext }`, or `skipAccessCheck: true` for
  trusted internal work. See `docs/development/master-access-and-sync.md`.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master, survey-template (MySQL):** list searches now work on MySQL, so applications that
  patched `mode: 'insensitive'` out of the 1.x dist files (for example with `patch-package`) can
  drop the patch. The database is detected from the Prisma client; set `databaseProvider` in
  `MasterModule.register` / `SurveyTemplateModule.register` (or their `registerAsync`) if a
  warning says it could not be detected.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (scaffold):** new projects get `controllerAuth: {}` in `src/master/master.module.ts`, so
  master writes need `system_admin` until roles are configured.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (`registerAsync`):** the static `commonTenantCode`, `databaseProvider` and
  `controllerAuth` options override the values the factory returns, even when the static value is
  `undefined`; pass them statically.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (tasks):** `GET /api/tasks/sfn-task-parent` now resolves the tenant like the rest of the
  framework: the `custom:tenant` claim wins over `x-tenant-code`. It used to read a
  `custom:tenant_code` claim nobody sets, so it always took the tenant from the header.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master (`includeCommon`):** `includeCommon` hides common rows by the codes the tenant already
  holds, so it is bounded. A master data list (`GET /api/master-data/list`) with `includeCommon`
  requires `settingCode` unless the caller is in the common tenant, and on either list a tenant
  holding more than 10,000 matching rows (soft-deleted included) gets a 400 instead of a database
  error; results are not truncated. A settings list with `includeCommon` does not merge the
  common tenant's group and user setting rows.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))

### Features

- **master:** opt-in `controllerAuth` guard for the built-in routes, with tenant checks.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** `systemId` per master setting, an optional `@MasterAccessResolver()` with grants
  per system and setting, `GET /api/master-access`, `assignSystem` for tagging existing data,
  and `includeCommon` on the list endpoints.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** `commonTenantCode` and `enableCopyTask` module options.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** `system_id` RDS column and `systemId` on API responses.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master, survey-template:** `databaseProvider` module option (`'postgresql' | 'mysql'`),
  detected from the Prisma client by default.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))

### Bug Fixes

- **master:** every bulk route now checks the keys of all items before the first write.
  `MasterSettingService.createBulk` wrote its valid items while it rejected an invalid code, and
  `POST /api/master-bulk` wrote its settings before it rejected an invalid data `settingCode` or
  `code`; both now write nothing. ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** master copy reads data from the source setting's tenant (was a hard-coded tenant).
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master:** master copy compares and copies sequences with separate source and target keys.
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **master, survey-template:** name, code and keyword searches failed on MySQL (the default
  database of `mbc new`) because they always sent PostgreSQL-only `mode: 'insensitive'`. The
  setting description search used `path: 'description'`, which is neither the PostgreSQL form
  (an array) nor the MySQL form (a `$.` path); it now uses `['description']` on PostgreSQL and
  `'$.description'` on MySQL. ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))

### Documentation

- **master:** Add the access control and per-system sync guide
  ([docs/development/master-access-and-sync.md](docs/development/master-access-and-sync.md))
  ([#518](https://github.com/mbc-net/mbc-cqrs-serverless/pull/518))
- **mcp-server:** Add the v1.7.0 → v1.8.0 migration guide to the `mbc-migrate` skill and v1.8.0
  to its compatibility matrix.

## [1.7.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.7.0) (2026-11-09)

### Upgrade Notes

- **core (test mocks):** `CommandService` now persists the initial command through
  `DynamoDbService.putItemWithConditions` instead of `putItem` (in `publishSync`, `publishAsync`
  and `duplicate`, and so also in the partial update methods that delegate to them). Unit tests
  that run the real `CommandService` against a hand-written `DynamoDbService` mock object that
  only provides `putItem` now fail with `TypeError: ...putItemWithConditions is not a function`.
  Add a `putItemWithConditions` mock that forwards its first three arguments (table name, item
  and condition) to your existing `putItem` mock. With an auto-mock such as `createMock` from
  `@golevelup/ts-jest`, the call does not fail but no longer reaches `putItem`, so assertions on
  `putItem` must move to `putItemWithConditions` (or forward it the same way). Tests that use a
  real `DynamoDbService` and only spy on or stub its `putItem` keep working, because
  `putItemWithConditions` calls `putItem` when there are no admission conditions. Application code that does not override the new hook
  needs no changes: the runtime behavior is the same conditional `PutItem` as before.
  ([#515](https://github.com/mbc-net/mbc-cqrs-serverless/pull/515))
- **cli (IAM, only if you adopt the hook):** Admission checks run in a DynamoDB transaction that
  needs `dynamodb:ConditionCheckItem` on every witness table. Newly scaffolded projects grant it
  on tables whose names start with the stack prefix. Existing projects must add it to the
  Lambda role by hand; without it, a protected command fails with an access-denied error
  instead of a rejection.
- **core (capacity and contention):** A protected command is written with `TransactWriteItems`.
  DynamoDB performs two underlying operations for every item in a transaction (the command and
  each check) and consumes that capacity even when the transaction is cancelled. Many concurrent commands checking the same
  witness item may be cancelled with `TransactionConflict` (returned as 503). This has not been
  measured on the DynamoDB service, because DynamoDB Local does not reproduce it; load test
  hot witnesses before relying on them.

### Features

- **core:** Add atomic command admission: a protected `CommandService.getCommandAdmissionConditions(command, options)` hook that lets a server-owned subclass fence the initial command write with DynamoDB condition checks ([#515](https://github.com/mbc-net/mbc-cqrs-serverless/pull/515))

  The hook returns a list of AWS SDK `ConditionCheck` objects and defaults to an empty list.
  `publishSync`, `publishAsync` and `duplicate` pass the result to the new
  `DynamoDbService.putItemWithConditions`. With no conditions it delegates to the existing
  `putItem`, so nothing changes unless you override the hook. With conditions it sends one
  `TransactWriteItems` request containing the command `Put` (still guarded by
  `attribute_not_exists(pk) AND attribute_not_exists(sk)`) followed by the checks, so a gate such
  as a maintenance-window generation is checked atomically with the command write. Up to 99
  checks are accepted; malformed checks are rejected with a `TypeError` before serialization or
  S3 upload. TTL updates, projections, status updates and already accepted commands do not
  invoke the hook.

  A cancelled transaction is classified by its cancellation reasons (the first match applies):

  | Cancellation reasons | Exception | HTTP |
  | --- | --- | --- |
  | A check has `ConditionalCheckFailed` | `CommandAdmissionRejectedException` (new) | 409 |
  | The `Put` has `ConditionalCheckFailed` | `ConditionalCheckFailedException` (as for a version conflict today) | 409 |
  | Any entry has `TransactionConflict` | `CommandAdmissionContentionException` (new) | 503 |
  | Anything else | Original `TransactionCanceledException` | 500 |

  Both new exceptions are exported from `@mbc-cqrs-serverless/core` and keep the AWS error as
  `cause`. Core does not retry; a new attempt must capture the witness again, reread and rebuild
  the update.

### Documentation

- Add the atomic command admission guide
  ([docs/development/command-admission.md](docs/development/command-admission.md)): boundary
  and lifecycle, rejection handling, validation limits, IAM, capacity and contention
  ([#515](https://github.com/mbc-net/mbc-cqrs-serverless/pull/515))
- Add `CommandAdmissionRejectedException` and `CommandAdmissionContentionException` to the
  error catalog ([#515](https://github.com/mbc-net/mbc-cqrs-serverless/pull/515))
- Add a runnable configuration-freeze example
  ([examples/command-admission](examples/command-admission/README.md)) with a `CommandService`
  subclass, offline tests, a DynamoDB Local runner and a data migration behind the gate
  ([#515](https://github.com/mbc-net/mbc-cqrs-serverless/pull/515))
- **mcp-server:** Add the v1.6.0 → v1.7.0 migration guide to the `mbc-migrate` skill and v1.7.0
  to its compatibility matrix.

## [1.6.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.6.0) (2026-11-03)

### Breaking Changes

- **all packages:** Require Node.js 22 or later (`engines.node: ">=22"`) ([#512](https://github.com/mbc-net/mbc-cqrs-serverless/pull/512))

  Node.js 18 and 20 are end of life and will not receive the fix for CVE-2026-111497
  (Node2Shell), an RCE in the Brotli decoder bundled with Node.js. The fix ships in Node.js
  22.23.4, 24.22.1 and 26.12.1. `@mbc-cqrs-serverless/core` also now depends on nodemailer 10,
  which itself requires Node.js 20 or later. CI tests only Node.js 22 and 24.

  - **Migration:** Run your application, Lambda functions and Docker images on Node.js 22.23.4
    or later. On Node.js 18 or 20, `npm install` reports `EBADENGINE`, and fails under
    `engine-strict`.
  - **nodemailer types:** nodemailer 10 ships its own types, and its default export is no longer
    a namespace. If your code uses `nodemailer.SendMailOptions` (or `Transporter`,
    `SentMessageInfo`), import them by name instead
    (`import nodemailer, { SendMailOptions } from 'nodemailer'`) and remove `@types/nodemailer`.

- **cli:** New projects use Node.js 22. The Lambda function and layer use `NODEJS_22_X`, and
  the Docker image is based on `node:22-bookworm-slim`, which now installs `openssl` for Prisma.
  The local `infra-local` images use `node:22-alpine`, and `serverless.yml` uses `nodejs22.x`
  (serverless-offline 13.9.0 or later). The CDK pipeline pins `nodejs: 22` in its CodeBuild
  `runtime-versions`, and `@types/node` moves to 22. Existing projects are not changed; the
  `mbc-migrate` skill and the documentation site's v1.6.0 migration guide list the places to
  update by hand.
  ([#512](https://github.com/mbc-net/mbc-cqrs-serverless/pull/512))

### Security

- Clear high and critical advisories in production dependencies: proxy-addr 2.0.8,
  body-parser 1.20.9 / 2.4.0, multer 2.5.0, nodemailer 10.3.1, @modelcontextprotocol/sdk 1.32.2,
  zod 4.6.7 ([#512](https://github.com/mbc-net/mbc-cqrs-serverless/pull/512))
- **cli:** The project template's dependency overrides now also pin proxy-addr 2.0.8,
  body-parser 1.20.9 / 2.4.0 and multer 2.5.0, so newly scaffolded projects no longer ship these
  advisories. The `qs` override (root and template) moves to `^6.16.1`, the minimum that
  body-parser 1.20.9 / 2.4.0 and express 5 require. Root `overrides` do not reach existing
  projects; add the same entries to your own `package.json` to pick them up.

### Documentation

- **mcp-server:** Add the v1.5.0 → v1.6.0 migration guide (Node.js 22, nodemailer 10 types,
  Docker `openssl` for Prisma) to the `mbc-migrate` skill and Node.js 22 to its compatibility
  matrix.
- State the Node.js 22.23.4+ requirement in the README of the repository, the CLI and the MCP
  server.

## [1.5.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.5.0) (2026-09-24)

### Breaking Changes

- **cli:** Replace LocalStack with Floci as the local S3 emulator ([#503](https://github.com/mbc-net/mbc-cqrs-serverless/pull/503))

  LocalStack Community Edition reached end of life in March 2026 — it now requires an auth
  token and no longer receives security updates. The template pinned no version, so
  scaffolded projects silently drifted onto an unmaintained image.

  Floci serves S3 on the same port (4566) with the same path-style addressing, so no
  application code or `.env` value changes. `S3_ENDPOINT`, `LOCAL_S3_PORT`, `S3_REGION`,
  and `S3_BUCKET_NAME` are unaffected. Only the local development stack changes; deployed
  environments are not affected.

  - **Migration:** In `infra-local/docker-compose.yml`, replace the `localstack` service with:

    ```yaml
      floci:
        image: floci/floci:1.6.0
        ports:
          - '${LOCAL_S3_PORT:-4566}:4566'
        environment:
          - FLOCI_DEFAULT_REGION=ap-northeast-1
          - FLOCI_STORAGE_MODE=persistent
        volumes:
          - floci-data:/app/data
    ```

    And declare the named volume at the top level of the same file:

    ```yaml
    volumes:
      floci-data:
    ```

    Then remove `serverless-localstack` from `package.json` if present.

  - **Data loss warning:** `FLOCI_STORAGE_MODE` defaults to `memory`. Omitting that line
    discards all buckets on every `docker compose down`, with no error reported. Existing
    objects under `docker-data/localstack` are not migrated — start the stack
    (`npm run offline:docker`, which stays in the foreground) and, from a second terminal,
    recreate the bucket with `bash infra-local/scripts/resources.sh` (or `npm run resources:win32`
    on Windows).

  - **Migration — bucket CORS (required for presigned URLs):** LocalStack allowed every
    origin through `EXTRA_CORS_ALLOWED_ORIGINS=*`. Floci 1.6.0 does not honor that variable
    (its own global switch is `FLOCI_SECURITY_EXTRA_CORS_ALLOWED_ORIGINS`), so without a CORS
    rule it answers the browser preflight with `403` and presigned upload and view URLs
    (`DirectoryFileService`) fail in the browser. The template applies a bucket CORS rule
    instead, mirroring production. Newly scaffolded projects apply
    the rule in `infra-local/scripts/resources.sh` / `resources.ps1`; existing projects should copy
    the `configure S3 bucket CORS` block from the latest template into their own scripts, or
    apply it once by hand from the project root after the bucket exists:

    ```bash
    set -a; . ./.env; set +a   # load S3_ENDPOINT, S3_BUCKET_NAME and the local credentials
    aws --endpoint-url="$S3_ENDPOINT" s3api put-bucket-cors \
      --bucket "$S3_BUCKET_NAME" \
      --cors-configuration '{"CORSRules":[{"AllowedOrigins":["*"],"AllowedMethods":["GET","PUT","POST","DELETE","HEAD"],"AllowedHeaders":["*"],"ExposeHeaders":["ETag"]}]}'
    ```

    On Windows, pass the JSON as `file://` and write that file **without a BOM** — Windows
    PowerShell 5.1 adds one for `Set-Content -Encoding utf8`, and the AWS CLI rejects it.

  - Existing projects are not required to migrate immediately; the old stack still runs.
    It runs on an image that no longer receives security patches.

### Features

- **directory:** `DirectoryService` methods now take `ICommandOptions` instead of `{ invokeContext: IInvoke }`, so callers can pass `source` and `requestId` through to the command for tracing. Backward compatible: `invokeContext` is still the only required field ([#505](https://github.com/mbc-net/mbc-cqrs-serverless/pull/505))

### Bug Fixes

- **cli:** Fix `mbc new` failing at dependency installation with `npm error EOVERRIDE: Override for js-yaml@^4.1.0 conflicts with direct dependency` (broken since v1.3.5). The template's `js-yaml` override now references the direct dependency (`$js-yaml`), which moves to `^4.3.2` and also clears the high-severity `js-yaml` advisory (4.0.0 – 4.3.1) ([#508](https://github.com/mbc-net/mbc-cqrs-serverless/pull/508))
- **cli:** Fix `npm run migrate` in scaffolded projects. `DATABASE_URL` used `${LOCAL_RDS_PORT:-3306}`, which Prisma does not expand (`P1013: invalid port number`), and `prisma/ddb.ts` loaded `.env` with plain `dotenv`, leaving `${LOCAL_DYNAMODB_PORT:-8000}` literal (`Invalid URL`). `DATABASE_URL` now uses `${LOCAL_RDS_PORT}` and `ddb.ts` expands the env with `dotenv-expand`; `dotenv` / `dotenv-expand` are declared as direct dependencies ([#508](https://github.com/mbc-net/mbc-cqrs-serverless/pull/508))
- **mcp-server:** Ship the Claude Code skills (`skills/`) in the published npm package. They were
  missing from `files`, so the documented `cp -r node_modules/@mbc-cqrs-serverless/mcp-server/skills/* ...`
  install step found nothing ([#506](https://github.com/mbc-net/mbc-cqrs-serverless/pull/506))
- **mcp-server:** Fix the Floci commands in the `mbc-debug` skill to run from `infra-local/`, where the
  compose file lives ([#506](https://github.com/mbc-net/mbc-cqrs-serverless/pull/506))

### Documentation

- **mcp-server:** Add the v1.4.0 → v1.5.0 migration guide (LocalStack → Floci, bucket CORS, data
  migration) to the `mbc-migrate` skill ([#506](https://github.com/mbc-net/mbc-cqrs-serverless/pull/506))

## [1.4.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.4.0) (2026-08-02)

### Features

- **core, master, directory, survey-template, ui-setting:** Make the DynamoDB table names of the domain modules configurable via a backward-compatible `tableName?` option, and add `registerAsync` support to all four modules. Defaults are unchanged (`master` / `directory` / `survey` / `master`), so existing apps upgrade with no code changes ([#493](https://github.com/mbc-net/mbc-cqrs-serverless/pull/493))
  - **directory:** `DirectoryStorageModule` additionally accepts `pkPrefix?` (default `DIRECTORY`) and `prismaModelName?` (default `directory`). The `directory` → `document` rename ([#469](https://github.com/mbc-net/mbc-cqrs-serverless/pull/469)) is now expressed as opt-in configuration (`tableName: 'document'`, `pkPrefix: 'DOCUMENT'`, `prismaModelName: 'document'`) rather than a forced default
- **mcp-server:** Add the v1.3.5 → v1.4.0 migration guide to the `mbc-migrate` skill (configurable table names, how to change a table name, and the central master-table caveat) ([#494](https://github.com/mbc-net/mbc-cqrs-serverless/pull/494))

### Changes (behavior)

- **master, directory, survey-template:** `prismaService` is now always required at registration (previously validated only when `enableController: true`). A missing value now fails fast at startup with a clear message instead of a cryptic dependency-resolution error. Pass `prismaService` explicitly if you registered with `enableController: false` and relied on a globally-provided token ([#493](https://github.com/mbc-net/mbc-cqrs-serverless/pull/493))
- **master, ui-setting:** When `MasterModule` and `SettingModule` share the default `master` table, the framework logs a startup warning if both own the `master_CommandEventHandler` alias (data-sync ownership becomes import-order dependent). Set `registerEventHandlerAlias: false` on `SettingModule` so `MasterModule` owns the alias ([#493](https://github.com/mbc-net/mbc-cqrs-serverless/pull/493))
- **master:** `MasterModule` logs a warning if its `tableName` is overridden — the `master` table is a framework-wide config store read at a fixed `master-data` name by `TtlService` and the sequence package, so renaming it is not fully supported ([#493](https://github.com/mbc-net/mbc-cqrs-serverless/pull/493))
- **core:** `CommandModule.registerAsync()` now throws a clear error (it cannot build the `<tableName>_CommandEventHandler` alias asynchronously); compose CommandModule via `register()` or a domain module ([#493](https://github.com/mbc-net/mbc-cqrs-serverless/pull/493))

## [1.3.5](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.3.5) (2026-08-01)

### Bug Fixes

- **core:** Harden command-handler resume against read-after-write races — `waitConfirmToken` now self-resumes when the predecessor command has already finished, closes the residual TOCTOU window via `STARTED|FINISHED` status checks, retries the predecessor `getItem` with exponential backoff, and classifies `checkNextToken` resume failures so a stuck resume raises an alarm instead of failing silently ([#465](https://github.com/mbc-net/mbc-cqrs-serverless/pull/465))
- **core:** Add `ConsistentRead` support to `DynamoDbService.getItem` and thread it through `CommandService.getItem` / `getNextCommand`, so resume decisions read the latest committed state instead of a possibly stale replica ([#465](https://github.com/mbc-net/mbc-cqrs-serverless/pull/465))
- **cli:** Fix the scaffolded infra template failing `cdk synth`/`deploy` — the import-CSV Step Functions definition referenced an undefined `aws_stepfunctions` identifier (corrected to `cdk.aws_stepfunctions`), which broke every project scaffolded with `mbc new` on v1.3.4. Upgrade to v1.3.5 to restore deployability ([#465](https://github.com/mbc-net/mbc-cqrs-serverless/pull/465))

### Features

- **infra:** Add CloudWatch alarms on the command-handler Step Functions state machine (`ExecutionsFailed` and degraded self-resume paths), add a 24h timeout and catch on `wait_prev_command`, and scope the `SendTaskSuccess` IAM permission to the command state machine ARN ([#465](https://github.com/mbc-net/mbc-cqrs-serverless/pull/465))
- **cli:** Local development tooling for `mbc new` projects — make the local infra ports configurable via `LOCAL_*_PORT` env vars (defaults unchanged), keep cognito-local's JWT issuer in sync with `LOCAL_COGNITO_PORT`, and harden Step Functions Local pre-registration (readiness wait, fail-fast on real errors, tolerate "already exists"); no runtime impact on deployed apps ([#337](https://github.com/mbc-net/mbc-cqrs-serverless/pull/337))

### Security

- Restore the blocking `npm audit --omit=dev --audit-level=high` CI gate that was temporarily disabled, and patch `brace-expansion` (top-level `brace-expansion@2` → `5.0.8`); **root workspace** production audit: 0 critical/high ([#482](https://github.com/mbc-net/mbc-cqrs-serverless/pull/482))
  - Scope note: the scaffolded infra template (`packages/cli/templates/infra`) is not an npm workspace member and ships `@aws/pdk` (build-time cdk-graph diagram tooling) whose transitive tree still carries high advisories. It is now audited in CI (non-blocking, for visibility) and tracked separately in [#486](https://github.com/mbc-net/mbc-cqrs-serverless/issues/486); the "0 critical/high" figure above applies to the root workspace only.

## [1.3.4](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.3.4) (2026-07-17)

### Bug Fixes

- **core, cli:** Lower the default `ATTRIBUTE_LIMIT_SIZE` from `389120` (380 KB) to `102400` (100 KB) in CDK infra templates and env examples — the previous default was sized for DynamoDB's 400 KB item limit, but Step Functions enforces a 256 KB payload limit per state, and the command state machine passes the DynamoDB stream event twice (`input.$` + `context.$`), so inline attributes above ~110 KB could trigger `States.DataLimitExceeded` ([#466](https://github.com/mbc-net/mbc-cqrs-serverless/pull/466))
- **mcp-server:** Update skills with guidance on the new `ATTRIBUTE_LIMIT_SIZE` default ([#470](https://github.com/mbc-net/mbc-cqrs-serverless/pull/470))

## [1.3.2](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.3.2) (2026-06-27)

### Features

- **mcp-server:** Add AP028, AP029, AP030 anti-pattern detectors ([#460](https://github.com/mbc-net/mbc-cqrs-serverless/pull/460), [#461](https://github.com/mbc-net/mbc-cqrs-serverless/pull/461))
  - AP028: Duplicate `DataSyncHandler` registration across NestJS modules — detected and deduplicated with a warning log
  - AP029: Reserved `'dynamodb'` type on `@DataSyncHandler` causes the handler to be silently excluded from dispatch
  - AP030: Fully-qualified table name (ending in `'-command'`) in `@DataSyncHandler` causes silent handler skip

### Bug Fixes

- **core:** Fix `DataSyncHandler` duplicate registration — `ExplorerService` now deduplicates handlers via `Set`; `CommandService` deduplicates via `Map<constructor.name, instance>` and emits a `warn` log for each removed duplicate ([#459](https://github.com/mbc-net/mbc-cqrs-serverless/pull/459))
- **core:** Fix `publishSync` — versioned `sk` is now assigned to `command.sk` before handler dispatch so `IDataSyncHandler.up()` receives the correct key; `updateStatus` errors are no longer silently masked; `pk`/`sk` are now included in `checkNextToken` warn logs ([#460](https://github.com/mbc-net/mbc-cqrs-serverless/pull/460))

### Security

- Harden npm dependencies — resolve high/moderate vulnerabilities via `overrides` (`lodash`, `tmp`, `multer`, `ajv`, `picomatch`, `fast-xml-parser`) and targeted upgrades (`@nestjs/config` ^4.0.4, `@typescript-eslint` v8); root production audit: 0 critical/high ([#445](https://github.com/mbc-net/mbc-cqrs-serverless/pull/445)–[#453](https://github.com/mbc-net/mbc-cqrs-serverless/pull/453))
- **cli:** Upgrade `multer` to v2.2.0 in scaffolded templates to fix CVE-2026-5079 (DoS via deeply nested multipart field names) ([#463](https://github.com/mbc-net/mbc-cqrs-serverless/pull/463))
- Add blocking CI gates: `npm audit --omit=dev --audit-level=high` and ESLint startup check run on every PR, failing the build on any production vulnerability ([#448](https://github.com/mbc-net/mbc-cqrs-serverless/pull/448))

## [1.3.1](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.3.1) (2026-06-02)

### Features

- **core:** Add group-based role authorization
  - `RolesGuard` now checks direct roles from JWT `custom:roles` first, then roles derived from the user's groups in the new `custom:groups` claim (tenant-scoped)
  - Add `@GroupRoleResolver()` decorator and `IGroupRoleResolver` interface — implement exactly one resolver per app to map group IDs to roles (loaded from DynamoDB/RDS/config); the mapping is not stored in the JWT
  - `UserContext` gains `tenantRoles` (direct roles array) and `tenantGroupIds` (group IDs for the active tenant); `tenantRole` (singular) is kept for backward compatibility
  - Opt-in: existing `@Roles()` checks keep working with no code changes

### Bug Fixes

- **core:** Tolerate a malformed `custom:groups` claim (fail-closed to no group roles) instead of throwing, so a bad token degrades to direct-role-only checks rather than crashing the request

## [1.3.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.3.0) (2026-05-21)

### Features

- **core:** Add AppSync Events API support (opt-in, no breaking changes)
  - Introduce `@NotificationTransport('transport-name')` decorator and refactor `NotificationModule` for transport flexibility
  - Activate transports via the `NOTIFICATION_TRANSPORTS` environment variable (e.g. `appsync-graphql,appsync-event`)
  - Add `AppSyncService` initialization, environment variable validation, and a sample AppSync event client
- **cli:** Enhance AppSync Events API integration

## [1.2.6](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.6) (2026-05-06)

### Features

- **core:** Optimize Repository read-your-writes (RYW) session handling with version checks and session deletion logic (transparent; no code changes required)

## [1.2.5](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.5) (2026-04-10)

### Features

- **import:** Enhance ZIP import functionality and validation

### Refactors

- **import:** Remove `ZipImportQueueEventHandler` and streamline import processing

## [1.2.4](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.4) (2026-04-09)

### Breaking Changes

- **master:** `TaskModule.register()` must be called exactly once in the host `AppModule`
  - Duplicate registrations across feature modules cause `"transformTask is not a function"` at runtime
  - **Migration:** Remove `TaskModule.register()` from feature modules and register it only in `AppModule`

### Features

- **core:** Implement SQS client and service for message handling; make `QueueModule` global with SQS support

### Bug Fixes

- **core:** Handle malformed JWT tokens gracefully in `extractInvokeContext`
- **import:** Refine single import routing, error handling, and parent job counters in the import queue/Step Functions handlers

## [1.2.3](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.3) (2026-04-08)

### Bug Fixes

- **import:** Refine SingleImportProcessor routing and error handling in ImportQueueEventHandler
- **import:** Use `event.importEvent` instead of `event.payload` for single import processing
- **import:** Improve error handling in CsvBatchProcessor and ImportQueueEventHandler

## [1.2.2](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.2) (2026-04-08)

### Bug Fixes

- **import:** Fix Head-of-Line Blocking (Poison Pill) in `CsvBatchProcessor` by implementing Smart Retry pattern ([PR #394](https://github.com/mbc-net/mbc-cqrs-serverless/pull/394))
  - Previously, a persistent validation error on the first row caused the entire batch to crash immediately
  - Now, each row is processed independently; errors are collected and a single aggregated error is thrown after the full batch is processed
  - Valid rows are saved successfully; failed rows trigger SQS retry; already-succeeded rows are skipped on retry via EQUAL comparison (idempotency maintained)
- **import:** Fix `ImportQueueEventHandler` passing raw SQS payload instead of parsed `importEvent` to `SingleImportProcessor` ([PR #394](https://github.com/mbc-net/mbc-cqrs-serverless/pull/394))
  - `singleImportProcessor.process()` now receives `event.importEvent` (parsed, rich object) instead of `event.payload` (raw SQS payload)

## [1.2.1](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.1) (2026-04-06)

### Features

- **core:** Add `SqsService` and `SqsClientFactory` for SQS message operations ([PR #383](https://github.com/mbc-net/mbc-cqrs-serverless/pull/383))
  - `sendMessage()` — send a single message to an SQS queue
  - `sendMessageBatch()` — send up to 10 messages in a single API call
  - `receiveMessages()` — receive messages with configurable `MaxNumberOfMessages` (default: 10) and `WaitTimeSeconds` (default: 0)
  - `deleteMessage()` — acknowledge and delete a single processed message
  - `deleteMessageBatch()` — delete up to 10 messages in a single API call
  - `SqsService` is registered in `QueueModule` (global) and injectable across the application
  - Supports `MessageSystemAttributeNames` for receiving system attributes (deprecated `AttributeNames` not exposed)
- **core:** Refactor `SnsClientFactory` to use a singleton `SNSClient` instance ([PR #383](https://github.com/mbc-net/mbc-cqrs-serverless/pull/383))
  - Previously cached a separate client per topic ARN; now a single instance is shared across all publish calls
  - `getClient()` signature changed from `getClient(topicArn: string)` to `getClient()`

## [1.2.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.2.0) (2026-04-02)

### Breaking Changes

- **core:** `CommandService.publishSync()` and `publishPartialUpdateSync()` now return `Promise<CommandModel | null>` (previously `Promise<CommandModel>`)
  - Returns `null` when the command is not dirty (no-op), matching `publishAsync()` / `publishPartialUpdateAsync()`
  - **Migration:** Callers must null-check the result before accessing fields such as `pk` or `version`
- **sequence:** Remove deprecated `SequencesService.genNewSequence()` method
  - Use `generateSequenceItem()` or `generateSequenceItemWithProvideSetting()` instead

### Features

- **core:** Implement read-your-writes (RYW) session management for async command publishing
  - The same user's subsequent reads return pending command data before the DynamoDB Stream sync completes
  - Add DynamoDB session table configuration; enable via the `RYW_SESSION_TTL_MINUTES` environment variable
  - Introduce `CommandSyncMode` enum and `SessionService` to encapsulate the RYW session policy
- **import:** Enhance CSV import processing with a new state-machine definition, publish-mode configuration, and improved result/error handling

## [1.1.6](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.6) (2026-03-30)

### Bug Fixes

- **import:** Correct import status handling for ZIP orchestrator ([#370](https://github.com/mbc-net/mbc-cqrs-serverless/pull/370), [#371](https://github.com/mbc-net/mbc-cqrs-serverless/pull/371))

## [1.1.5](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.5) (2026-03-28)

### Features

- **import:** Implement v2 batch processing architecture for high-throughput CSV imports ([PR #366](https://github.com/mbc-net/mbc-cqrs-serverless/pull/366))
  - Replace per-row `import_tmp` writes with direct in-Lambda command publishing, eliminating Hot Partition bottlenecks
  - Distributed Map now configured with `MaxItemsPerBatch: 100` and `MaxConcurrency: 50` for significantly higher throughput
  - New `finalize_parent_job` state aggregates batch summaries and writes final job status in a single DynamoDB `UpdateItem` call
  - Remove per-row atomic counter updates from `CommandFinishedHandler`, eliminating DynamoDB throttling at scale
  - Add `ImportPublishMode` enum (`SYNC` / `ASYNC`) to `ImportEntityProfile` for per-entity publish mode configuration
  - Add empty `processingResults` guard: job is marked `FAILED` if no batch results are received

### Breaking Changes

- **import:** CSV import no longer provides real-time row-level progress tracking
  - `processedRows`, `succeededRows`, `failedRows` counters are now aggregated once when Step Functions execution completes
  - Individual CSV rows are no longer written to the `import_tmp` DynamoDB table
  - The `import-csv` state machine requires a new `finalize_parent_job` state and `resultPath: '$.processingResults'` — CDK and `serverless.yml` must be updated together with this package

### Tests

- Add SYNC/ASYNC routing tests for `ImportQueueEventHandler` (6 test cases covering EQUAL/NOT_EXIST/CHANGED × SYNC/ASYNC + fallback)
- Add empty `processingResults` guard test for `CsvImportSfnEventHandler`
- Add batch aggregation tests (1,000 + 500 rows, COMPLETED and FAILED scenarios)

## [1.1.4](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.4) (2026-03-27)

### Features

- **core:** Restore audit trail and history parity for `publishSync` ([PR #363](https://github.com/mbc-net/mbc-cqrs-serverless/pull/363))
  - `publishSync` now writes an immutable event to the Command table with `status: 'publish_sync:STARTED'` and `syncMode: 'SYNC'`
  - History table is now populated by `publishSync`, matching the async Step Functions pipeline
  - Command lifecycle follows `publish_sync:STARTED` → `finish:FINISHED` (or `publish_sync:FAILED` on error)
  - Ported `isNotCommandDirty` early-return optimization from `publishAsync` — returns `null` when no changes detected
  - DynamoDB Stream filter updated to exclude `syncMode=SYNC` records, preventing Step Functions double-execution
  - `DefaultEventFactory` also filters `syncMode=SYNC` records for local development environments

### Tests

- Add comprehensive tests for `publishSync` audit trail and history parity

## [1.1.3](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.3) (2026-03-24)

### Bug Fixes

- **import:** Fix CSV import Distributed Map state result exceeding 256KB limit ([PR #348](https://github.com/mbc-net/mbc-cqrs-serverless/pull/348))
  - Set `resultPath: DISCARD` on Distributed Map to prevent child execution results from being aggregated into state data
  - Remove `MapResult` dependency from `CsvImportSfnEventHandler`, use `countCsvRows()` from S3 instead
  - Add error handling for cases where the S3 stream is not readable

### CI/CD

- Switch to npm OIDC trusted publishing, removing dependency on `NPM_TOKEN` secret ([PR #357](https://github.com/mbc-net/mbc-cqrs-serverless/pull/357))
  - Upgrade lerna from v8 to v9 for built-in OIDC support
  - Add `id-token: write` permission to publish job
  - Add lockfile sync step for Node 22+ compatibility

### Tests

- Add comprehensive tests for `CsvImportSfnEventHandler` finalize_parent_job logic
  - Test FAILED status when failedRows > 0
  - Test COMPLETED status when all rows succeed
  - Test no status update when processing is incomplete
  - Test error handling when S3 stream is not readable

## [1.1.2](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.2) (2026-02-25)

### Features

- **master:** Add built-in upsert methods for master settings and data
  - `upsertTenantSetting()`, `upsertSetting()`, `upsertBulk()` for MasterSettingService
  - `upsert()`, `upsertSetting()`, `upsertBulk()` for MasterDataService
  - Automatically creates new records, updates changed records, and skips unchanged records
  - Supports recreating soft-deleted records
- **master:** Add unified bulk upsert API (`/api/master-bulk/`)
  - Single endpoint that handles both settings and data items
  - Items routed by presence of `settingCode` field
  - Preserves original input order in response
  - Tenant code validation enforced
- **master:** Add `@ArrayMaxSize(100)` validation to all bulk DTOs
- **master:** Add tenant code validation to individual bulk endpoints (`/api/master-setting/bulk`, `/api/master-data/bulk`)

### Bug Fixes

- **core:** Fix `checkVersion` error message using hardcoded value instead of actual `commandVersion` ([PR #331](https://github.com/mbc-net/mbc-cqrs-serverless/pull/331))
- **master:** Fix `seq === 0` being treated as falsy in `createSetting` by changing to null check (`seq == null`)
- **master:** Fix DTO mutation in `createSetting` by cloning attributes before modifying seq

### Tests

- Add comprehensive unit tests for MasterBulkController (8 test cases)
- Add unit tests for MasterDataService upsert and upsertBulk methods
- Add unit tests for MasterSettingService upsertTenantSetting and upsertBulk methods
- Add integration tests for master data and setting upsert scenarios

## [1.1.1](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.1) (2026-02-07)

### Bug Fixes

- **cli:** Add missing `import_tmp.json` DynamoDB table template ([PR #323](https://github.com/mbc-net/mbc-cqrs-serverless/pull/323))
  - The `import_tmp` table definition was missing from CLI templates, causing `npm run offline:sls` to fail
  - The `serverless.yml` references `LOCAL_DDB_IMPORT_TMP_STREAM` environment variable, which requires the table to be created during migration
  - See [Common Issues](/docs/common-issues#missing-import-tmp-table) for workaround if using older versions

## [1.1.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.1.0) (2026-02-03)

### Breaking Changes

- **tenant:** Change `TENANT_COMMON` enum value from `'COMMON'` to `'common'` (lowercase)
  - This change affects partition key format: `TENANT#COMMON` → `TENANT#common`
  - **Migration required:** Existing data with `TENANT#COMMON` partition keys needs to be migrated
  - See [Migration Guide](https://mbc-cqrs-serverless.mbc-net.com/docs/migration/v1.1.0) for detailed instructions
- **core:** Remove deprecated `CommandService.publish()` method
  - Use `publishAsync()` instead
- **core:** Remove deprecated `CommandService.publishPartialUpdate()` method
  - Use `publishPartialUpdateAsync()` instead
- **core:** `CommandService.publishSync()` and `publishPartialUpdateSync()` now return `Promise<CommandModel | null>` (previously `Promise<CommandModel>`)
  - Returns `null` when the command is not dirty (no-op), matching `publishAsync()` / `publishPartialUpdateAsync()`
  - **Migration:** Callers must handle `null` before using the result (e.g. `if (result) { ... }` or early return)
- **sequence:** Remove deprecated `SequencesService.genNewSequence()` method
  - Use `generateSequenceItem()` or `generateSequenceItemWithProvideSetting()` instead

### Features

- **core:** Add tenant code normalization for case-insensitive matching
  - Tenant codes are now automatically normalized to lowercase
  - `getUserContext()` returns normalized tenant code
  - All DynamoDB operations use normalized tenant codes for consistency
- **core:** Add `normalizeTenantCode()` utility function for explicit normalization
- **core:** Add `isCommonTenant()` utility function for common tenant detection

### Bug Fixes

- **master:** Fix `TENANT_COMMON` constant usage in MasterSettingService and MasterDataService
  - Previously hardcoded `'COMMON'` strings are now using `SettingTypeEnum.TENANT_COMMON`
  - Ensures consistent partition key generation across the framework

### Tests

- **tenant:** Add comprehensive tests for TenantService methods
  - `getTenant()`: Retrieval tests
  - `updateTenant()`: Update and attribute merge tests
  - `deleteTenant()`: Soft delete tests
  - `addTenantGroup()`: Group management tests
  - `customizeSettingGroups()`: Setting customization tests
  - `createTenantGroup()`: Tenant group creation tests
- **tenant:** Add SettingTypeEnum validation tests
  - Verify `TENANT_COMMON = 'common'` (lowercase)
  - Ensure enum completeness and consistency
- **core:** Add tenant code normalization tests (70+ test cases)
- **core:** Add tenant normalization command tests (30+ test cases)

### Documentation

- Add migration guide for v1.1.0 tenant code changes

## [1.0.26](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.26) (2026-01-26)

### Features

- **cli:** Add configurable local service ports via environment variables ([PR #300](https://github.com/mbc-net/mbc-cqrs-serverless/pull/300))
  - Support for `LOCAL_HTTP_PORT`, `LOCAL_DYNAMODB_PORT`, `LOCAL_RDS_PORT`, and other port variables
  - Allows users to resolve port conflicts with other services
  - Configuration is automatically applied to Docker Compose, Serverless Offline, and trigger scripts

### Security

- Update `diff` package from 4.0.2 to 4.0.4 for security fix ([PR #297](https://github.com/mbc-net/mbc-cqrs-serverless/pull/297), [PR #299](https://github.com/mbc-net/mbc-cqrs-serverless/pull/299))
- Update `lodash` package from 4.17.21 to 4.17.23 for prototype pollution fix ([PR #298](https://github.com/mbc-net/mbc-cqrs-serverless/pull/298))

## [1.0.25](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.25) (2026-01-19)

### Features

- **core:** Enhanced inline template email with advanced variable substitution
  - Support for nested property access in template variables (e.g., user.profile.name in double-brace placeholders)
  - Support for Unicode/Japanese keys in template variables
  - Whitespace trimming inside placeholders so spaces around the variable name are ignored
  - Improved local development fallback for template compilation

## [1.0.24](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.24) (2026-01-17)

### Features

- **mcp-server:** Add Claude Code Skills for guided development assistance
  - `/mbc-generate`: Generate boilerplate code (modules, services, controllers, DTOs, handlers)
  - `/mbc-review`: Review code for best practices and anti-patterns (20 patterns)
  - `/mbc-migrate`: Guide version migrations and breaking changes
  - `/mbc-debug`: Debug and troubleshoot common issues
  - Skills are distributed via npm package and can be installed to `~/.claude/skills/` or `.claude/skills/`
- **cli:** Add `mbc install-skills` command for easy skills installation
  - Install skills to personal directory (`~/.claude/skills/`) or project directory (`.claude/skills/`)
  - Options: `--project`, `--force`, `--list`

### Bug Fixes

- **core:** Fix typo in parameter name `skExpession` to `skExpression`
  - Affected packages: core, directory, master, task, ui-setting
  - This was a breaking change for TypeScript users who referenced the old parameter name

## [1.0.23](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.23) (2026-01-16)

### Features

- **core:** Add inline template email support with `sendInlineTemplateEmail()` method
  - New `sendInlineTemplateEmail(msg: TemplatedEmailNotification)` method in EmailService
  - Support for inline HTML/text templates with dynamic data substitution
  - Local development fallback with manual template compilation when SES is unavailable
  - New interfaces: `InlineTemplateContent`, `TemplatedEmailNotification`

## [1.0.22](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.22) (2026-01-16)

### Features

- **mcp-server:** Add code analysis tools for AI-assisted development
  - `mbc_check_anti_patterns`: Detect common anti-patterns in code with severity levels
  - `mbc_health_check`: Project health check (dependencies, structure, configuration)
  - `mbc_explain_code`: Analyze and explain code in MBC CQRS context

### Bug Fixes

- **mcp-server:** Improve code analysis tools robustness
  - Renumber anti-patterns sequentially (AP001-AP010)
  - Limit regex match range to prevent false positives
  - Add error handling for file reading and JSON parsing
  - Add 18 unit tests for analyze tools

### Security

- Fix security vulnerabilities in dependencies: qs, express, body-parser

### Dependencies

- Bump qs from 6.13.0 to 6.14.1
- Bump @nestjs/platform-express from 10.4.20 to 10.4.22
- Bump express from 4.21.2 to 4.22.1
- Bump body-parser from 1.20.3 to 1.20.4

## [1.0.21](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.21) (2026-01-15)

### Features

- **import:** Add ZIP finalization hooks support to ImportModule
  - New `IZipFinalizationHook` interface for custom post-import processing
  - Register hooks via `zipFinalizationHooks` option in `ImportModule.register()`
  - Hooks receive `ZipFinalizationContext` with results, status, and execution input

## [1.0.20](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.20) (2026-01-11)

### Bug Fixes

- **import:** Fix Step Functions CSV handler always setting COMPLETED status regardless of child job failures
  - Fixed `CsvImportSfnEventHandler.finalizeParentJob()` to correctly set status to FAILED when any child job fails
  - Fixed `CsvImportSfnEventHandler` in `csv_loader` state to correctly set status to FAILED when early finalization occurs with failures
  - Previously, the ternary operator was incorrectly returning COMPLETED for both true and false cases: `failedRows > 0 ? COMPLETED : COMPLETED`
  - Now correctly returns FAILED when failedRows > 0: `failedRows > 0 ? FAILED : COMPLETED`
  - This bug caused Step Functions to report SUCCESS even when child import jobs failed with errors like `ConditionalCheckFailedException`
  - Added comprehensive unit tests for CsvImportSfnEventHandler (5 tests)

## [1.0.19](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.19) (2026-01-11)

### Bug Fixes

- **import:** Fix master job status not updating to FAILED when child import jobs fail
  - Previously, when a child import job failed with errors like `ConditionalCheckFailedException`, the master job status remained `PROCESSING` indefinitely
  - Fixed `incrementParentJobCounters` to correctly set master job status to `FAILED` when any child job fails (was always setting to `COMPLETED`)
  - Fixed `ImportQueueEventHandler.handleImport` to call `incrementParentJobCounters` on error, ensuring parent counters are updated
  - Removed `throw error` in error handler to prevent Lambda crashes and allow proper status propagation
  - This fix completes the Step Functions error handling started in v1.0.18, ensuring `SendTaskFailure` is properly triggered
  - See [ImportQueueEventHandler Error Handling](/docs/import-export-patterns#import-error-handling) for details

## [1.0.18](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.18) (2026-01-10)

### Bug Fixes

- **import:** add SendTaskFailure support to ImportStatusHandler for proper Step Functions error handling ([#275](https://github.com/mbc-net/mbc-cqrs-serverless/pull/275))
  - Previously, when an import job failed, the Step Function would wait indefinitely because only SendTaskSuccess was implemented
  - Now the handler properly sends SendTaskFailure when a job fails, allowing Step Functions to handle errors correctly
  - Added `sendTaskFailure()` method to send `SendTaskFailureCommand`
  - Handler now processes both `COMPLETED` and `FAILED` statuses for CSV import jobs
  - Added comprehensive unit tests for the ImportStatusHandler (16 tests)

## [1.0.17](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.17) (2026-01-08)

### Bug Fixes

- **master:** Fix `masterTypeCode` comparison in `MasterDataService.search()` - Changed from partial match (`contains`) to exact match for `settingCode` search parameter
- **cli:** Stabilize AbstractRunner tests by removing setTimeout to fix flaky CI failures

### Security

- Fix security vulnerabilities in dependencies: jws (HMAC signature verification issue), nodemailer (DoS vulnerability)

### Dependencies

- Bump validator from 13.15.20 to 13.15.26
- Bump @modelcontextprotocol/sdk from 1.25.1 to 1.25.2

### Documentation

- Update README files for all packages with comprehensive API references and usage examples
- Fix `createTenantGroup` parameter name in tenant package README
- Update Japanese guide links to official documentation

## [1.0.16](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.16) (2025-12-31)

### Bug Fixes

- **cli:** Add cleanup for test-generated files and update .gitignore
- **master, directory, task, cli:** Improve error messages for better clarity

### Features

- Include __s3Key in attributes for import creation
- Zip mode provide table name
- Add optional s3Key to CreateImportDto

## [1.0.15](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.15) (2025-12-31)

### Bug Fixes

- **ui-setting:** Improve error messages for better clarity
- **mcp-server:** Use MBC_PROJECT_PATH for ERROR_CATALOG.md lookup

## [1.0.14](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.14) (2025-12-29)

### Features

- **mcp-server:** Add MCP server package for AI tool integration

### Documentation

- Add comprehensive error message catalog
- Add JSDoc comments to core interfaces
- Add operational documentation (FAQ, troubleshooting, security)
- Add AI-friendly documentation files

## [1.0.13](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.13) (2025-12-26)

### Features

- Enhance CreateZipImportDto and ZipImportQueueEventHandler

## [1.0.12](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.12) (2025-12-23)

### Bug Fixes

- Merge tenant attributes in TenantService

## [1.0.11](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.11) (2025-12-22)

### Bug Fixes

- Handle unknown source IP in SequencesService

## [1.0.10](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.10) (2025-11-28)

### Bug Fixes

- Fix createTenantGroup method in TenantService

## [1.0.9](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.9) (2025-11-26)

### Bug Fixes

- Remove callback parameter from Lambda handler for Node.js 24 compatibility

## [1.0.8](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.8) (2025-11-17)

### Security

- Bump jws dependency for security fix

## [1.0.7](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.7) (2025-11-07)

### Security

- Bump validator dependency in examples
- Bump js-yaml dependency for security fix

## [1.0.6](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.6) (2025-11-05)

### Features

- **master:** Add tenantCode support to MasterDataCreateDto and update service logic

## [1.0.5](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.5) (2025-11-04)

### Features

- **master:** Enhance master settings with tenantCode support in DTOs and service logic

## [1.0.4](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.4) (2025-10-29)

### Features

- **core:** Add configurable request body size limit to bootstrap and environment validation
- **master:** Add bulk creation endpoints for master data and settings

### Dependencies

- Bump validator from 13.11.0/13.12.0 to 13.15.20
- Bump multer from 1.4.4-lts.1 to 2.0.2 and @nestjs/platform-express from 10.4.4 to 10.4.20
- Bump axios from 1.7.7 to 1.13.1 in CLI templates

## [1.0.3](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.3) (2025-10-23)

### Features

- **master:** Add bulk creation endpoints for master data and settings, enabling batch operations for improved efficiency

## [1.0.2](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.2) (2025-10-16)

### Features

- **survey:** Add survey template API for managing survey templates

### Dependencies

- Bump @nestjs/common from 10.3.0 to 10.4.16 in /examples/master
- Bump multer from 1.4.4-lts.1 to 2.0.2 and @nestjs/platform-express from 10.4.15 to 10.4.20 in /examples/seq
- Bump @nestjs/cli from 10.4.5 to 11.0.10 and inquirer from 8.2.6 to 8.2.7

## [1.0.1](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.1) (2025-09-19)

### Features

- **import:** Add zip mode support for import module, enabling compressed file imports

## [1.0.0](https://github.com/mbc-net/mbc-cqrs-serverless/releases/tag/v1.0.0) (2025-09-18)

### Highlights

- First stable production release
- Based on beta version 0.1.74

---

## Beta Releases (0.1.x)

## [0.1.75-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.74-beta.0...v0.1.75-beta.0)

### Bug Fixes

- **import:** Add `SendTaskFailure` support to `ImportStatusHandler` for proper Step Functions error handling
  - Previously, when an import job failed, the Step Function would wait indefinitely because only `SendTaskSuccess` was implemented
  - Now the handler properly sends `SendTaskFailure` when a job fails, allowing Step Functions to handle errors correctly
  - Added `sendTaskFailure()` method to send `SendTaskFailureCommand`
  - Handler now processes both `COMPLETED` and `FAILED` statuses for CSV import jobs

## [0.1.74-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.73-beta.0...v0.1.74-beta.0) (2025-08-25)

### Features

- import module ([152115d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/152115d7474bfd0a1cba5feb3d83110be87f486e))
- update infra for import module ([d2f609d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/d2f609d2b4dea9a0265310461617a8a9d46d5d15))
- update infra local for import module ([9c52603](https://github.com/mbc-net/mbc-cqrs-serverless/commit/9c526035bf630a708329539832a80739cda1ed85))

## [0.1.73-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.72-beta.0...v0.1.73-beta.0) (2025-07-31)

### Bug Fixes

- **master:** install package ([288d779](https://github.com/mbc-net/mbc-cqrs-serverless/commit/288d779cc1a6bb5ea150d4388ad82221c4d24108))

## [0.1.72-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.71-beta.0...v0.1.72-beta.0) (2025-07-24)

### Features

- add case-insensitive search for master data and settings ([ee6b965](https://github.com/mbc-net/mbc-cqrs-serverless/commit/ee6b9657fa37cc251212e517c61cda4f7ee0be83))

## [0.1.71-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.70-beta.0...v0.1.71-beta.0) (2025-07-18)

### Bug Fixes

- Core package test failures blocking CI ([1e02300](https://github.com/mbc-net/mbc-cqrs-serverless/commit/1e02300de5a98743f240e0d157200094151ca033))
- github workflow ([2cd9d44](https://github.com/mbc-net/mbc-cqrs-serverless/commit/2cd9d44178f19c2c5d7b3f53e512723e99ffca8c))
- handle step function name limit ([762ab9a](https://github.com/mbc-net/mbc-cqrs-serverless/commit/762ab9aa27baba62c1e8f5e3da8e19d2b32e8f46))
- StepFunctionService execution name length validation ([86291ea](https://github.com/mbc-net/mbc-cqrs-serverless/commit/86291ea9defc1edad7b0439d4e34fbf378ea630e))
- Fix 80-character limit bug in StepFunctionService tests ([cf188ae](https://github.com/mbc-net/mbc-cqrs-serverless/commit/cf188ae8aa07824134d0e6e8c17400e64f9cede3))

### Features

- CLI package comprehensive test enhancement ([edd8426](https://github.com/mbc-net/mbc-cqrs-serverless/commit/edd842662d90f5c1609cde332456489cd6f80062))
- Enhance unit tests for Core package services ([a4d318e](https://github.com/mbc-net/mbc-cqrs-serverless/commit/a4d318ebd1aa5d01861c21ec2acfa0e8fa8cf8c9))
- implement comprehensive unit tests for controllers ([9bef4b0](https://github.com/mbc-net/mbc-cqrs-serverless/commit/9bef4b02a93aae016655f6393836a0b519f33c8e))
- Enhance unit tests for Master package services ([90ca8a9](https://github.com/mbc-net/mbc-cqrs-serverless/commit/90ca8a9365a75b869118585c4cd6f84373b907bb))
- Enhance tests for Sequence service ([8eefb34](https://github.com/mbc-net/mbc-cqrs-serverless/commit/8eefb34ce829b15ecef04607b90faba7bd133571))
- Enhance unit tests for Task service ([3a71b92](https://github.com/mbc-net/mbc-cqrs-serverless/commit/3a71b92c4d46746a5e1a084042184f0d99c98814))
- Implement unit tests for missing services ([2f762ff](https://github.com/mbc-net/mbc-cqrs-serverless/commit/2f762ff93968c678ceec7f7eeaf78db7e74db797))
- Implement unit tests for high-priority packages ([1dc8494](https://github.com/mbc-net/mbc-cqrs-serverless/commit/1dc849452dafb4a628fa72fda32fe20af17316d5))

## [0.1.70-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.69-beta.0...v0.1.70-beta.0) (2025-07-14)

### Bug Fixes

- **master:** master-setting unit test ([c1d75af](https://github.com/mbc-net/mbc-cqrs-serverless/commit/c1d75af4ccb8438842be8ccfa244c288eefe36a1))
- update package version ([fe43ed7](https://github.com/mbc-net/mbc-cqrs-serverless/commit/fe43ed7ad68f6142f830d19e1d7e92ac9ad41f20))
- update package version ([4d1aa9a](https://github.com/mbc-net/mbc-cqrs-serverless/commit/4d1aa9ad7af95b709d6d4f4efc104b8391ac76f5))

### Features

- **master:** add copy to tenant ([bd7036d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/bd7036d851dc92569b343de1c39ccb03ad7d11b9))

## [0.1.69-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.68-beta.0...v0.1.69-beta.0) (2025-07-07)

### Bug Fixes

- **master:** update unit test ([c841a39](https://github.com/mbc-net/mbc-cqrs-serverless/commit/c841a39d7b2fa1bbc43ea5c218429e5c7a752767))

### Features

- **master:** add prisma option ([aab57e1](https://github.com/mbc-net/mbc-cqrs-serverless/commit/aab57e1407a4ee5305b69ab15e457bf555b42322))

## [0.1.68-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.67-beta.0...v0.1.68-beta.0) (2025-07-01)

### Bug Fixes

- build lib ci ([16dbe7c](https://github.com/mbc-net/mbc-cqrs-serverless/commit/16dbe7c0895cd17ef9e7f43ff29a4d53b811ad05))
- update import template master data module ([2159d85](https://github.com/mbc-net/mbc-cqrs-serverless/commit/2159d85f94ba190c4bfb7d21c4bba16406deb16b))

### Features

- add template master api ([501468b](https://github.com/mbc-net/mbc-cqrs-serverless/commit/501468b6f658a3fc672f490b2cd36ecda55e7a77))

## [0.1.67-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.66-beta.0...v0.1.67-beta.0) (2025-06-10)

### Features

- enhance EmailService to support attachments ([1795adb](https://github.com/mbc-net/mbc-cqrs-serverless/commit/1795adbd467130a4b44b96878da574af0e02396c))

## [0.1.66-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.65-beta.0...v0.1.66-beta.0) (2025-05-21)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.65-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.64-beta.0...v0.1.65-beta.0) (2025-05-19)

### Bug Fixes

- empty appsync url ([c413a64](https://github.com/mbc-net/mbc-cqrs-serverless/commit/c413a646235b8be7965dd65f9e3d423916fa0abe))
- test appsync url ([1e37d6d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/1e37d6df1bbec685ac61da9d5c79a1c82713f346))

### Features

- add second appsync ([5336b33](https://github.com/mbc-net/mbc-cqrs-serverless/commit/5336b33a0d8108817899e34cf9eb655ddae471da))

## [0.1.64-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.63-beta.0...v0.1.64-beta.0) (2025-05-15)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.63-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.62-beta.0...v0.1.63-beta.0) (2025-05-12)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.62-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.61-beta.0...v0.1.62-beta.0) (2025-04-29)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.61-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.60-beta.0...v0.1.61-beta.0) (2025-04-29)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.60-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.59-beta.0...v0.1.60-beta.0) (2025-04-26)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.59-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.58-beta.0...v0.1.59-beta.0) (2025-04-25)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.58-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.57-beta.0...v0.1.58-beta.0) (2025-04-24)

### Bug Fixes

- get format sequence from master data item ([19ea7c6](https://github.com/mbc-net/mbc-cqrs-serverless/commit/19ea7c6137fcec83a8e3e24d016d640c75fecbb5))

## [0.1.57-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.56-beta.0...v0.1.57-beta.0) (2025-03-17)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.56-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.55-beta.0...v0.1.56-beta.0) (2025-03-17)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.55-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.54-beta.0...v0.1.55-beta.0) (2025-02-14)

### Features

- update template to use node 20 runtime ([edeaf00](https://github.com/mbc-net/mbc-cqrs-serverless/commit/edeaf00459db3a9e41b57cae8f8a0cda00540c80))

## [0.1.54-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.53-beta.0...v0.1.54-beta.0) (2025-02-13)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.53-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.52-beta.0...v0.1.53-beta.0) (2025-02-12)

### Features

- add queue and sfn for task ([5eb1ec9](https://github.com/mbc-net/mbc-cqrs-serverless/commit/5eb1ec978d3a6a87d6ad8d7cd6467fdc0200bc52))
- task processing by step function ([af7f43e](https://github.com/mbc-net/mbc-cqrs-serverless/commit/af7f43e64f791722aa847f4da90fcd7dcd526842))

## [0.1.52-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.51-beta.0...v0.1.52-beta.0) (2025-01-20)

**Note:** Version bump only for package mbc-cqrs-serverless

## [0.1.51-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.50-beta.0...v0.1.51-beta.0) (2025-01-17)

### Bug Fixes

- correct description text ([2a0c8bf](https://github.com/mbc-net/mbc-cqrs-serverless/commit/2a0c8bf5dd14d41f4853014ce934ebeb5cca2b52))

### Features

- add logger ([c8fdcc6](https://github.com/mbc-net/mbc-cqrs-serverless/commit/c8fdcc65f88407cb5b0d636200cc8713974a42f7))
- add schematic description ([0c7ffbd](https://github.com/mbc-net/mbc-cqrs-serverless/commit/0c7ffbdd9a287f471ac7020a7d485a3d04df2351))
- add schematic for generating controllers ([3dc7df2](https://github.com/mbc-net/mbc-cqrs-serverless/commit/3dc7df2f4a91b7cbfcfe7a18169a282d5fcccbe4))
- add schematic for generating dto, service, entity ([89df08d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/89df08d71824c99071013b98c9fc4198d6a9dc6a))
- add schematic for generating module ([97cdc31](https://github.com/mbc-net/mbc-cqrs-serverless/commit/97cdc313265162411d84c3b3b1e2b858bd38d423))

## [0.1.50-beta.0](https://github.com/mbc-net/mbc-cqrs-serverless/compare/v0.1.49-beta.0...v0.1.50-beta.0) (2025-01-14)

### Bug Fixes

- Fix entity field handling in serialization helper ([89f2499](https://github.com/mbc-net/mbc-cqrs-serverless/commit/89f249917d515d646e23e796e4b58d87fb22b901))

### Features

- Add serialization helper functions — implement internal/external structure conversion helpers, add test cases, and add documentation ([56e7c1d](https://github.com/mbc-net/mbc-cqrs-serverless/commit/56e7c1d7b0ab8c808398e1895e0988d26de350d0))
