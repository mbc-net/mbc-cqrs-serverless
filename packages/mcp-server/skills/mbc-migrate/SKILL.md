---
name: mbc-migrate
description: Guide version migrations for MBC CQRS Serverless framework. Use this when upgrading framework versions, migrating from deprecated APIs, or understanding breaking changes between versions.
---

## Pre-flight Check (Version Update)

Before executing this skill, check for updates:

1. Run `mbc install-skills --check` to check if a newer version is available
2. If the output shows "Update available: X.Y.Z → A.B.C", ask the user:
   - "A newer version of MBC skills is available (X.Y.Z → A.B.C). Would you like to update before proceeding?"
3. If the user agrees, run `mbc install-skills --force` to update
4. If the user declines or skills are up-to-date, proceed with the skill

**Note**: Skip this check if the user explicitly says to skip updates or if you've already checked in this session.

---

# MBC CQRS Serverless Migration Guide

This skill helps migrate MBC CQRS Serverless projects between versions.

## Version Migration Matrix

| From Version | To Version | Migration Complexity | Key Changes |
|--------------|------------|---------------------|-------------|
| v1.0.16 | v1.0.17 | Low | MasterDataService.search() fix |
| v1.0.17 | v1.0.18 | Low | ImportStatusHandler.sendTaskFailure() |
| v1.0.18 | v1.0.19 | Low | ImportQueueEventHandler error handling |
| v1.0.19 | v1.0.20 | Low | CsvImportSfnEventHandler status fix |
| v1.0.20 | v1.0.21 | Medium | ZIP Finalization Hooks |
| v1.0.21 | v1.0.22 | Low | DynamoDB export filter fix |
| v1.0.22 | v1.0.23 | Low | sendInlineTemplateEmail() |
| v1.0.x | v1.1.0 | **High** | TENANT_COMMON → lowercase; publish() removed |
| v1.1.x | v1.1.4 | Low | publishSync audit trail (transparent) |
| v1.1.x | v1.1.5 | Medium | CSV import v2 batch architecture |
| v1.1.x | v1.2.0 | **High** | publishSync null return; genNewSequence() removed |
| v1.2.0 | v1.2.1 | Low | SqsService added (new feature) |
| v1.2.1 | v1.2.2 | Low | CsvBatchProcessor Poison Pill fix (transparent) |
| v1.2.x | v1.2.4 | Medium | TaskModule.register() must be in AppModule |
| v1.2.4 | v1.2.5 | Low | ZIP import refactor (transparent); MCP AP016–AP020 added |
| v1.2.5 | v1.2.6 | Low | Repository RYW improvements (transparent); `getVersion` API |
| v1.2.7 | v1.3.0 | Low | AppSync Events API support (opt-in, no breaking changes) |
| v1.3.0 | v1.3.1 | Low | Group-based roles (`@GroupRoleResolver`, `custom:groups`); `UserContext.tenantRoles`/`tenantGroupIds` added (opt-in, no breaking changes) |
| v1.3.2 | v1.3.3 | Low | `ATTRIBUTE_LIMIT_SIZE` default lowered 389120 → 102400 for Step Functions payload limit (transparent unless overridden) |
| v1.3.5 | v1.4.0 | Low | Configurable DynamoDB table names (opt-in) + `registerAsync` on domain modules; `prismaService` now always required; `MasterModule`+`SettingModule` shared-table alias warns |
| v1.4.0 | v1.5.0 | Low | Local dev only: LocalStack → Floci as the local S3 emulator; bucket CORS must be applied locally for presigned URLs (no application code changes) |
| v1.5.0 | v1.6.0 | **Medium** | **Node.js 22.23.4+ required** (Node2Shell, CVE-2026-111497): runtime, Lambda (`nodejs22.x`), Docker and CI; nodemailer 10 types (only if you import `nodemailer` directly) |
| v1.6.0 | v1.7.0 | Low | Opt-in atomic command admission (`getCommandAdmissionConditions`, `CommandAdmissionRejectedException` / `CommandAdmissionContentionException`); unit-test mocks of `DynamoDbService` used with the real `CommandService` need `putItemWithConditions`; `dynamodb:ConditionCheckItem` only if you adopt the hook |
| v1.7.0 | v1.8.0 | **Medium** | master only, behaviour changes for every app using master: setting/data codes and user/group ids reject `#` and `@` (400), rows stored with `@` in their key can no longer be updated, deleted or read by `getSetting`; master copy fixes; `POST /api/master-bulk` upserts settings before data; opt-in `controllerAuth`, `systemId` + `@MasterAccessResolver()` (RDS `system_id` column + handler change, `invokeContext` required), MySQL search (`databaseProvider`) |
| v1.8.0 | v1.8.1 | **Medium** | **Security** (cli template): app client may write only `name` (users could rewrite `custom:roles`); ECS task role gets Cognito admin actions; existing projects must edit `infra-stack.ts` and audit `custom:roles` / `custom:tenant` / `custom:groups` |
| v1.8.1 | v1.8.2 | Low | Opt-in explicit tenant selection (`EXPLICIT_TENANT_SELECTION_CODES`, default empty: no change) |
| v1.8.2 | v1.8.3 | Low | `consistentRead` preserved through `CommandService.getItem` / `getLatestItem` (transparent) |
| v1.8.3 | v1.8.4 | **Medium** | **Security** (directory, GHSA-cqmq-8pr7-47f5): tenant and email come from the JWT; `POST /api/directory/file/view` takes `id` instead of `key`; clients must be updated |
| v1.8.4 | v1.8.5 | Low | **Security** (directory, GHSA-gh25-vx8x-29r8): `GET /api/directory/summary` scoped to the caller's tenant; `getTenantFileSizeSummary()` takes `{ invokeContext }` |
| v1.8.5 | v1.9.0 | **High** | **NestJS 11, Express 5, `@nestjs/swagger` 11**: upgrade every `@nestjs/*` package with MBC and keep a single NestJS; name wildcard routes (`*splat`); `updateTtl()` and `checkExistCode()` behaviour changes; opt-in privacy, strict publication and master validation hook |

## Migration Guides

### v1.0.16 → v1.0.17

**Breaking Change:** `MasterDataService.search()` settingCode behavior

**Before (v1.0.16):**
```typescript
// settingCode was incorrectly using partial match
const results = await masterDataService.search({
  settingCode: 'CONFIG', // Matched 'CONFIG', 'CONFIG_A', 'CONFIG_B'
});
```

**After (v1.0.17):**
```typescript
// settingCode now uses exact match
const results = await masterDataService.search({
  settingCode: 'CONFIG', // Only matches 'CONFIG' exactly
});
```

**Migration Steps:**
1. Review all `MasterDataService.search()` calls
2. If you relied on partial matching, update to explicit searches:
   ```typescript
   // If you need multiple settings
   const configs = await Promise.all([
     masterDataService.search({ settingCode: 'CONFIG_A' }),
     masterDataService.search({ settingCode: 'CONFIG_B' }),
   ]);
   ```

---

### v1.0.17 → v1.0.18

**New Feature:** `ImportStatusHandler.sendTaskFailure()`

**Addition:**
```typescript
// New method available for explicit failure signaling
await importStatusHandler.sendTaskFailure({
  taskToken: event.taskToken,
  error: 'ValidationError',
  cause: 'Invalid CSV format',
});
```

**Migration Steps:**
1. No breaking changes
2. Optional: Use `sendTaskFailure()` for better Step Functions integration

---

### v1.0.18 → v1.0.19

**Bug Fix:** `ImportQueueEventHandler` error handling

**Before (v1.0.18):**
- Parent job status not updated correctly on child failures

**After (v1.0.19):**
- Parent job status properly reflects child job failures

**Migration Steps:**
1. No code changes required
2. Verify existing import workflows work correctly

---

### v1.0.19 → v1.0.20

**Bug Fix:** `CsvImportSfnEventHandler` status determination

**Before (v1.0.19):**
- Incorrect status when all rows failed

**After (v1.0.20):**
- Correct `FAILURE` status when `processedRows === 0`

**Migration Steps:**
1. No code changes required
2. Review error handling in import workflows

---

### v1.0.20 → v1.0.21

**New Feature:** ZIP Finalization Hooks

**Addition:**
```typescript
// New interface for ZIP import finalization
interface IZipFinalizationHook {
  afterFinalize(context: ZipFinalizationContext): Promise<void>;
}

// Module registration
@Module({
  imports: [
    ImportModule.register({
      zipFinalizationHooks: [MyCustomFinalizationHook],
    }),
  ],
})
export class AppModule {}
```

**Migration Steps:**
1. No breaking changes
2. Optional: Implement custom finalization hooks for post-import processing

**Example Implementation:**
```typescript
@Injectable()
export class NotificationFinalizationHook implements IZipFinalizationHook {
  constructor(private readonly notificationService: NotificationService) {}

  async afterFinalize(context: ZipFinalizationContext): Promise<void> {
    const { results, status } = context;

    if (status === ImportStatusEnum.SUCCESS) {
      await this.notificationService.sendSuccess({
        message: `Import completed: ${results.processedRows} rows processed`,
      });
    } else {
      await this.notificationService.sendFailure({
        message: `Import failed: ${results.failedRows} rows failed`,
      });
    }
  }
}
```

---

### v1.0.21 → v1.0.22

**Bug Fix:** DynamoDB export S3 filter

**Before (v1.0.21):**
- Export filter not applied correctly

**After (v1.0.22):**
- S3 export filter works as expected

**Migration Steps:**
1. No code changes required

---

### v1.0.22 → v1.0.23

**New Feature:** `sendInlineTemplateEmail()`

**Addition:**
```typescript
// New method for inline email templates
await notificationService.sendInlineTemplateEmail({
  to: ['user@example.com'],
  subject: 'Order Confirmation - {{orderId}}',
  htmlBody: '<h1>Thank you for your order!</h1><p>Order ID: {{orderId}}</p>',
  textBody: 'Thank you for your order! Order ID: {{orderId}}',
  templateData: {
    orderId: 'ORD-12345',
  },
});
```

**Migration Steps:**
1. No breaking changes
2. Optional: Use inline templates instead of SES templates for simple emails

---

---

### v1.1.0 — Breaking Changes (data migration required)

**1. TENANT_COMMON renamed to lowercase**
```typescript
// Before (v1.0.x)
const pk = `MASTER_SETTING#COMMON#${settingCode}`

// After (v1.1.0+)
const pk = `MASTER_SETTING#common#${settingCode}`
```
- All DynamoDB keys using `#COMMON` must be migrated to `#common`
- New utilities: `normalizeTenantCode()`, `isCommonTenant()`

**2. `publish()` and `publishPartialUpdate()` removed**
```typescript
// Removed — compilation error in v1.1.0+
this.commandService.publish(...)
this.commandService.publishPartialUpdate(...)

// Use instead
this.commandService.publishAsync(...)
this.commandService.publishPartialUpdateAsync(...)
```

---

### v1.1.4 — publishSync audit trail (no code changes required)

`publishSync` now writes a full audit trail to Command and History tables (parity with async pipeline). No migration required; behavior is transparent.

---

### v1.1.5 — CSV Import v2 batch architecture

Step Functions state machine changes required:
- `finalize_parent_job` state is now **required**
- Row-level progress tracking via `import_tmp` table is removed
- Counters (`processedRows`, `succeededRows`, `failedRows`) are aggregated at completion

---

### v1.2.0 — Breaking Changes

**1. publishSync / publishPartialUpdateSync return type change**
```typescript
// Before (v1.1.x) — always returned CommandModel
const result = await commandService.publishSync(entity, options)
console.log(result.pk) // safe

// After (v1.2.0+) — returns null when command is not dirty (no-op)
const result = await commandService.publishSync(entity, options)
if (!result) return // no-op
console.log(result.pk) // safe after null check
```

**2. SequenceService.genNewSequence() removed**
```typescript
// Removed — compilation error in v1.2.0+
await sequenceService.genNewSequence(...)

// Use instead
await sequenceService.generateSequenceItem(...)
// or
await sequenceService.generateSequenceItemWithProvideSetting(...)
```

**3. Read-Your-Writes (RYW) consistency (new optional feature)**
```typescript
import { DetailKey, Repository } from '@mbc-cqrs-serverless/core'

// Enable: set RYW_SESSION_TTL_MINUTES env var (e.g. "5")
// Session table {NODE_ENV}-{APP_NAME}-session must be created
// No effect if unset — zero impact on existing projects
```

---

### v1.2.2 — Bug fixes (no code changes required)

- **CsvBatchProcessor Poison Pill fix**: Per-row try/catch now prevents Head-of-Line Blocking in SQS batches
- **ImportQueueEventHandler**: `singleImportProcessor.process()` now receives `event.importEvent` instead of `event.payload`

Both fixes are transparent — no migration steps needed.

---

### v1.2.4 — TaskModule global registration

**Breaking for apps using `@mbc-cqrs-serverless/master`**

`TaskModule.register()` is now global (`global: true`) and must be called **exactly once** in the host `AppModule`. `MasterModule` no longer registers `TaskModule` internally.

```typescript
// Before (v1.2.3 and earlier) — worked automatically
@Module({
  imports: [MasterModule.register({ enableController: true, prismaService: PrismaService })],
})
export class AppModule {}

// After (v1.2.4+) — must register explicitly
import { TaskModule, TaskQueueEventFactory } from '@mbc-cqrs-serverless/master'

@Module({
  imports: [
    TaskModule.register({ taskQueueEventFactory: MyTaskQueueEventFactory }),
    MasterModule.register({ enableController: true, prismaService: PrismaService }),
  ],
})
export class AppModule {}
```

**Migration steps:**
1. Create a factory extending `TaskQueueEventFactory` from `@mbc-cqrs-serverless/master`
2. Call `TaskModule.register()` once in `AppModule`
3. Remove `TaskModule.register()` from all feature modules

**Symptom if skipped:** App crashes at startup with `Nest can't resolve dependencies of MyTaskService (?)`.

---

### v1.2.5 — ZIP import refactor + MCP anti-pattern expansion (no migration steps required)

**Framework changes (transparent):**

- `ZipImportQueueEventHandler` removed; ZIP import jobs are now processed directly inside `ImportService`.
- `ImportEventHandler` no longer publishes SQS messages for `ZIP_MASTER_JOB` events.
- Enhanced ZIP import validation in `CreateZipImportDto` and improved error handling/logging.

No application code changes are required. If you previously imported `ZipImportQueueEventHandler` directly (uncommon), remove the import.

**MCP server changes:**

- `mbc_check_anti_patterns` tool expanded from 15 to 20 detectors (AP016–AP020 added):
  - AP016: Missing Error Logging Before Rethrow (High)
  - AP017: Incorrect Attribute Merging on Partial Update (High)
  - AP018: Missing Swagger Documentation / `@ApiTags` (Low)
  - AP019: Missing Pagination in List Queries (High)
  - AP020: Missing `getCommandSource` for Tracing (Low)
- `@modelcontextprotocol/sdk` updated 1.26.0 → 1.29.0.

---

### v1.2.6 — Repository RYW improvements (no migration steps required)

The `Repository` class now actively purges stale RYW sessions when the data table catches up to or surpasses the session version. This eliminates the "stale override" issue where a user could see their own older write even after an external update was already absorbed into the data table.

**Behavior changes (transparent — no code changes required):**

- `getItem`: when `existing.version >= session.version`, the session is purged in the background and the persisted data is returned directly (skipping the unnecessary command-table read).
- `listItemsByPk`: synchronized sessions are cleaned up in-place during the merge loop.
- `listItems` (RDS path): per-session checks are now parallelized via `Promise.all`, eliminating sequential N+1 latency.

**New optional optimization for `listItems`:**

```typescript
// If your RDS rows already carry `version`, supply `getVersion` to skip the
// extra DynamoDB GetItem entirely when the existing RDS row proves caught-up.
await repository.listItems(
  () => rdsQuery(),
  {
    latestFlg: true,
    transformCommand: (cmd) => ({
      id: cmd.id,
      version: cmd.version,
      // ...map other CommandModel fields to your RDS row shape
    }),
    getVersion: (item) => item.version,  // ← new in v1.2.6
  },
  options,
)
```

**Note:** `getVersion` only short-circuits the **update path** (when the session's `itemId` matches an existing RDS row). Create-new items (session present but not yet reflected in RDS) still fetch the command as before — there is no existing row to derive a version from.

All changes are backward-compatible: `getVersion` is optional, and the cleanup behavior is automatic when `RYW_SESSION_TTL_MINUTES` is enabled. Projects with RYW disabled (env var unset) are unaffected.

---

## Deprecated API Migration

### publish() → publishAsync()

**Deprecated in:** v1.0.0
**Removed in:** TBD

**Before:**
```typescript
await this.commandService.publish(command, options);
```

**After:**
```typescript
await this.commandService.publishAsync(command, options);
```

**Migration Script:**
```bash
# Find all occurrences
grep -r "\.publish(" --include="*.ts" src/

# Replace (use with caution)
find src/ -name "*.ts" -exec sed -i '' 's/\.publish(/\.publishAsync(/g' {} \;
```

---

### publishPartialUpdate() → publishPartialUpdateAsync()

**Deprecated in:** v1.0.0
**Removed in:** TBD

**Before:**
```typescript
await this.commandService.publishPartialUpdate(command, options);
```

**After:**
```typescript
await this.commandService.publishPartialUpdateAsync(command, options);
```

---

### publishSync() Considerations

**Status:** Not deprecated, but use sparingly

**Recommendation:**
```typescript
// Only use publishSync when immediate consistency is required
// Example: User registration where we need the user ID immediately
const result = await this.commandService.publishSync(command, options);

// For most cases, prefer publishAsync
await this.commandService.publishAsync(command, options);
```

---

## Migration Checklist

### Before Migration

- [ ] Backup database
- [ ] Review changelog for target version
- [ ] Check for breaking changes
- [ ] Run test suite on current version
- [ ] Document current API usage patterns

### During Migration

- [ ] Update package.json dependencies
- [ ] Run `npm install`
- [ ] Fix any TypeScript compilation errors
- [ ] Update deprecated API calls
- [ ] Run test suite
- [ ] Test critical workflows manually

### After Migration

- [ ] Deploy to staging environment
- [ ] Run E2E tests
- [ ] Monitor error logs
- [ ] Verify data integrity
- [ ] Update documentation
- [ ] Deploy to production

---

## Automated Migration Checks

When using this skill, Claude will:

1. **Analyze Current Version:**
   ```bash
   npm list @mbc-cqrs-serverless/core
   ```

2. **Check for Deprecated Usage:**
   ```bash
   # Search for deprecated patterns
   grep -r "\.publish(" --include="*.ts" src/
   grep -r "\.publishPartialUpdate(" --include="*.ts" src/
   grep -r "publishSync" --include="*.ts" src/
   ```

3. **Identify Breaking Changes:**
   - Compare current usage against migration guide
   - Flag any patterns that need updating

4. **Generate Migration Plan:**
   - List all files requiring changes
   - Provide specific code updates needed
   - Estimate migration effort

---

## Common Migration Issues

### Issue: ConditionalCheckFailedException after update

**Cause:** Version field handling changed
**Solution:**
```typescript
// Always fetch current version before update
const existing = await this.dataService.getItem(key);
await this.commandService.publishPartialUpdateAsync({
  ...updateData,
  version: existing.version,
}, options);
```

### Issue: DataSyncHandler not triggering

**Cause:** Type mismatch in decorator
**Solution:**
```typescript
// Ensure type matches entity's type field
@DataSyncHandler({ type: 'ORDER' }) // Must match command.type
export class OrderDataSyncRdsHandler implements IDataSyncHandler {}
```

### Issue: Import job stuck in PROCESSING

**Cause:** Missing error handling in v1.0.18
**Solution:** Upgrade to v1.0.19+ for proper error propagation

---

---

### v1.2.7 → v1.3.0

**Change:** AppSync Events API support added (opt-in, no breaking changes)

No code changes are required. `AppSyncEventsService` is registered in `NotificationModule` automatically but does nothing unless `NOTIFICATION_TRANSPORTS` includes `appsync-event`.

**To adopt the new Events API transport:**

**Step 1 — Provision infrastructure (CDK)**

Add `appsyncEvents` and `notificationTransports` to your `Config`:

```typescript
// infra/config/config.ts
export const config: Config = {
  appsyncEvents: {
    enabled: true,
    namespace: 'default',       // must match the ChannelNamespace created in AppSync
    apiKeyExpireDays: 365,
  },
  notificationTransports: 'appsync-graphql,appsync-event', // dual-publish during migration
}
```

Run `cdk deploy` to create the `EventApi` and `ChannelNamespace`. The stack outputs `AppSyncEventsHttpEndpoint` and `AppSyncEventsNamespace`.

**Step 2 — Enable dual-publish (migration phase)**

When `appsyncEvents.enabled: true`, the CDK stack automatically injects these env vars into Lambda/ECS:

```bash
NOTIFICATION_TRANSPORTS=appsync-graphql,appsync-event   # dual-publish
APPSYNC_EVENTS_ENDPOINT=https://xxxx.appsync-api.ap-northeast-1.amazonaws.com/event
APPSYNC_EVENTS_NAMESPACE=default
APPSYNC_ENDPOINT=https://xxxx.appsync-api.ap-northeast-1.amazonaws.com/graphql  # keep existing
```

**Step 3 — Switch to Events API only**

Once all clients have migrated to the Events API, update `notificationTransports` in CDK Config:

```typescript
notificationTransports: 'appsync-event',  // Events API only
```

Then redeploy. `APPSYNC_ENDPOINT` can be removed from the environment.

**Channel subscription patterns (for client-side code):**

```javascript
// All events for a tenant
appsyncClient.subscribe(`/${namespace}/${tenantCode}/*`)

// Filtered by action
appsyncClient.subscribe(`/${namespace}/${tenantCode}/${action}/*`)

// Track one specific command result
appsyncClient.subscribe(`/${namespace}/${tenantCode}/${action}/${sanitizedId}`)
```

Non-alphanumeric characters in `id` (e.g. `#`, `@` from DynamoDB pk/sk) are sanitized to `-` automatically on the server side. Client-side code using `EventsSubscriptionClientImpl` from the example app applies the same sanitization.

**Migration Steps:**
1. Add `appsyncEvents` and `notificationTransports` to CDK `Config` and deploy
2. Verify events arrive via both transports (dual-publish phase)
3. Migrate frontend clients to subscribe via AppSync Events API channels
4. Once all clients migrated, set `notificationTransports: 'appsync-event'` and redeploy

---

### v1.3.0 → v1.3.1

**Change:** Group-based roles added (opt-in, no breaking changes).

`RolesGuard` now checks direct roles from `custom:roles` first, then roles derived from the user's groups in `custom:groups`. `UserContext` gains two fields — `tenantRoles` (direct roles array) and `tenantGroupIds` (group IDs for the active tenant) — while `tenantRole` (singular) is kept for backward compatibility. No code changes are required to upgrade; existing role checks keep working.

**To adopt group-based roles:**

**Step 1 — Add `custom:groups` to the JWT** (tenant-scoped; group → role mappings are NOT in the token):

```json
{
  "custom:roles": "[{\"tenant\":\"tenant-a\",\"role\":\"admin\"}]",
  "custom:groups": "[{\"tenant\":\"tenant-a\",\"groups\":[\"sales-team\"]}]"
}
```

**Step 2 — Implement exactly one resolver** that maps group IDs to roles (loaded from DynamoDB/RDS/config):

```typescript
import {
  GroupRoleResolver,
  IGroupRoleResolver,
} from '@mbc-cqrs-serverless/core';

// Do NOT add @Injectable() — @GroupRoleResolver() already registers the provider
// as a singleton. A second @Injectable() can override the scope and break bootstrap.
@GroupRoleResolver()
export class AppGroupRoleResolver implements IGroupRoleResolver {
  async resolveRoles({ tenantCode, groupIds, claims }) {
    // Map the user's group IDs to roles for this tenant
    return ['viewer', 'reporter'];
  }
}
```

Register the class in your module `providers`. `AuthModule` is imported automatically via `AppModule.forRoot()`.

**Notes / gotchas:**
- The resolver must be a **singleton** — it is resolved once at bootstrap. Avoid `REQUEST`/`TRANSIENT` scope.
- A resolver failure (e.g. DB outage) **propagates as a 5xx**, not a silent 403, so a backend outage is distinguishable from a genuine access denial. Make the resolver resilient (timeouts/retries) if its backing store can be unavailable.
- Malformed `custom:groups` is tolerated (fail-closed → no group roles), so a bad token degrades to direct-role-only checks rather than crashing.
- `getUserRole()` on `RolesGuard` is **deprecated** and no longer called by the default guard. For custom authorization, override `verifyRole`, `resolveGroupRoles`, or `canOverrideTenant` instead.
- Role-name matching is case-sensitive; keep the casing in `custom:roles` consistent with your `@Roles(...)` values.

**Migration Steps:**
1. Upgrade to v1.3.1 — no code changes required; existing `@Roles()` checks keep working.
2. (Optional) Populate `custom:groups` in the JWT and implement one `@GroupRoleResolver()`.
3. Register the resolver in your NestJS module `providers`.

---

### v1.3.2 → v1.3.3 (no code changes required, unless you hardcoded the old default)

**Change:** The framework's default `ATTRIBUTE_LIMIT_SIZE` in generated CDK templates (`infra/libs/infra-stack.ts`) and env examples (`.env.local`, `.env.example`) is lowered from `389120` (380 KB) to `102400` (100 KB).

**Why:** The old default was sized for DynamoDB's 400 KB item limit, but AWS Step Functions enforces a 256 KB payload limit per state. The command state machine passes the DynamoDB stream event twice per state (`input.$` + `context.$`), so inline attributes above ~110 KB could trigger `States.DataLimitExceeded` in production. See [Debug Guide — States.DataLimitExceeded](../mbc-debug/SKILL.md) for the full symptom/cause/fix.

**Action required:**
- If you never customized `ATTRIBUTE_LIMIT_SIZE` and redeploy your CDK stack, the new lower default takes effect automatically — no code changes needed.
- If you explicitly set `ATTRIBUTE_LIMIT_SIZE=389120` (or another value above ~110 KB) in your own `.env` or CDK stack, lower it to `102400` or less to avoid `States.DataLimitExceeded`. Attributes above the limit are automatically offloaded to S3, so lowering the value does not lose data.

---

### v1.3.5 → v1.4.0 (opt-in new features; no changes required if you keep defaults)

v1.4.0 makes the DynamoDB table names of the domain modules (`master`, `directory`, `survey-template`, `ui-setting`) configurable and adds `registerAsync` support. **All new options default to the current names, so existing apps upgrade with no code changes.**

**New capabilities (opt-in):**
- `tableName?` on `MasterModule` / `DirectoryStorageModule` / `SurveyTemplateModule` / `SettingModule` (defaults: `master` / `directory` / `survey` / `master`).
- `DirectoryStorageModule` also accepts `pkPrefix?` (default `DIRECTORY`) and `prismaModelName?` (default `directory`).
- `registerAsync(...)` on all four modules.

**Behavior changes to be aware of (not breaking for the common setup):**
- `prismaService` is now **always required** when registering `MasterModule` / `DirectoryStorageModule` / `SurveyTemplateModule` (previously it was only validated when `enableController: true`). The domain services inject `PRISMA_SERVICE` unconditionally, so a missing `prismaService` now fails fast at startup with a clear message instead of a cryptic `UnknownDependenciesException`. **Action:** if you registered one of these modules with `enableController: false` and omitted `prismaService` (relying on a globally-provided token), pass `prismaService` explicitly.
- If you use **`MasterModule` + `SettingModule` on the same (default `master`) table**, the framework now logs a **warning** at startup when both own the `master_CommandEventHandler` alias, and which module's data-sync handlers run is import-order dependent. Set `registerEventHandlerAlias: false` on `SettingModule` so `MasterModule` owns the alias (deterministic). This was a silent ambiguity before; nothing breaks, but the warning is new.

#### How to change a table name

Changing a table name is opt-in and backward compatible. Example: run the directory module as `document` (this is how the v1.3.x `directory` → `document` rename is now expressed — as configuration, not a forced default):

```ts
// Synchronous
DirectoryStorageModule.register({
  enableController: true,
  prismaService: PrismaService,
  tableName: 'document',        // physical tables: <env>-<app>-document-command/-data/-history
  pkPrefix: 'DOCUMENT',         // partition key: DOCUMENT#<tenantCode>
  prismaModelName: 'document',  // RDS reads via prismaService.document
})

// Async — the factory must resolve and return the PrismaService INSTANCE
DirectoryStorageModule.registerAsync({
  tableName: 'document',
  pkPrefix: 'DOCUMENT',
  prismaModelName: 'document',
  imports: [PrismaModule],
  inject: [PrismaService],
  useFactory: (prisma) => ({ prismaService: prisma }),
})
```

For `MasterModule` / `SurveyTemplateModule` / `SettingModule`, only `tableName` applies:

```ts
MasterModule.register({ enableController: true, prismaService: PrismaService, tableName: 'catalog' })
```

**Set all three (`tableName` + `pkPrefix` + `prismaModelName`) together for directory** — changing only `tableName` leaves the PK as `DIRECTORY#` and reads `prismaService.directory`, which is inconsistent.

**Required provisioning and data migration (application responsibility):**
1. **DynamoDB:** add the **raw base name** (e.g. `"document"`) — not the `-command`/`-data`/`-history` variants — to `prisma/dynamodbs/cqrs.json`, then run `npm run migrate:ddb` (`prisma/ddb.ts`). This creates `<name>-command/-data/-history`. Only `@mbc-cqrs-serverless/master`'s postinstall auto-adds its default `master`; every other module and every custom name must be added to `cqrs.json` by hand. Mirror the three physical tables in your IaC.
2. **RDS:** add the corresponding Prisma model (e.g. `model Document { ... }` for `prismaModelName: 'document'`) to `schema.prisma`, then run `npm run migrate:rds` (`prisma migrate deploy`).
3. **Data:** `migrate` only creates the (empty) tables. Copying existing rows from `directory-*` / `DIRECTORY#` / the `directory` model to the new `document-*` / `DOCUMENT#` / `document` targets is your responsibility (DynamoDB scan-and-rewrite + an RDS data migration). See [Data Migration Patterns](/docs/data-migration-patterns).

> **Caveat — do NOT rename the `master` table.** The `master` table is a framework-wide central config store: `TtlService` (TTL config) and `@mbc-cqrs-serverless/sequence` (numbering formats) read a fixed `master-data` name. Overriding `MasterModule`'s `tableName` makes those readers miss their config (TTLs not applied, sequence formats fall back silently); `MasterModule.register`/`registerAsync` logs a warning in that case. Renaming `directory` / `survey-template` / `ui-setting` has no such caveat.

**Action required:** none if you keep the defaults. To adopt a custom name, follow the steps above.

---

### v1.4.0 → v1.5.0 (local development stack only; no application code changes)

v1.5.0 replaces LocalStack with [Floci](https://github.com/floci-io/floci) (`floci/floci:1.6.0`) as the local S3 emulator. LocalStack Community Edition reached end of life in March 2026 (it now requires an auth token and no longer receives security updates), and the template pinned no image version. Floci serves S3 on the same port (`4566`) with the same path-style addressing, so **application code and `.env` values (`S3_ENDPOINT`, `LOCAL_S3_PORT`, `S3_REGION`, `S3_BUCKET_NAME`) do not change**. Deployed environments are not affected.

Newly scaffolded projects (`mbc new`) already use Floci. Existing projects keep working on LocalStack, but that image no longer receives security patches, so migrate when convenient.

**Step 1 — Replace the compose service.** In `infra-local/docker-compose.yml`, replace the `localstack` service with:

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

and declare the named volume at the top level of the same file:

```yaml
volumes:
  floci-data:
```

`FLOCI_STORAGE_MODE=persistent` is required: the default is `memory`, which silently discards every bucket on `docker compose down`. The volume is project-scoped through `COMPOSE_PROJECT_NAME` in `.env`, so projects on the same machine do not share S3 data.

**Step 2 — Remove the plugin.** Remove `serverless-localstack` from `package.json` (and any commented `localStackConfig` block in `infra-local/serverless.yml`), then run `npm install`.

**Step 3 — Add the bucket CORS rule to your resource scripts (required for presigned URLs).** LocalStack allowed every origin through `EXTRA_CORS_ALLOWED_ORIGINS=*`. Floci 1.6.0 does not honor that variable (its own global switch is `FLOCI_SECURITY_EXTRA_CORS_ALLOWED_ORIGINS`), so without a CORS rule it answers the browser preflight with `403` and presigned upload/view URLs from `DirectoryFileService` fail in the browser. The template applies a bucket CORS rule instead, mirroring how production configures CORS on the bucket in the CDK stack. Copy the `configure S3 bucket CORS` block from the latest template's `infra-local/scripts/resources.sh` / `resources.ps1` into your own scripts, so the rule is re-applied every time the scripts run (`npm run offline:sls` runs them for you).

On Windows, the template passes the JSON as `file://` and writes the file **without a BOM**: Windows PowerShell 5.1 adds one for `Set-Content -Encoding utf8`, and the AWS CLI rejects it with `Error parsing parameter '--cors-configuration'`. Keep the template's `[System.IO.File]::WriteAllText($path, $json, (New-Object System.Text.UTF8Encoding $false))` and `$LASTEXITCODE` check when you copy the block.

**Step 4 — Start Floci and recreate the bucket.** Objects under `docker-data/localstack` are not migrated. `npm run offline:docker` runs `docker compose up` in the foreground and does not return, so use two terminals from the project root:

```bash
# Terminal 1 — keeps running
npm run offline:docker
```

```bash
# Terminal 2 — once Floci is up: creates the bucket and applies the CORS rule
bash infra-local/scripts/resources.sh   # Windows: npm run resources:win32
```

`npm run offline:sls` also runs these scripts, but on macOS/Linux it starts them in the background alongside Serverless Offline (not before it, and without stopping on failure); only on Windows does it wait for them. Run `resources.sh` by hand once as above and confirm it succeeded before you test presigned URLs.

If you did not update the scripts in Step 3, apply the rule once by hand **after** the bucket exists:

```bash
set -a; . ./.env; set +a   # load S3_ENDPOINT, S3_BUCKET_NAME and the local credentials
aws --endpoint-url="$S3_ENDPOINT" s3api put-bucket-cors \
  --bucket "$S3_BUCKET_NAME" \
  --cors-configuration '{"CORSRules":[{"AllowedOrigins":["*"],"AllowedMethods":["GET","PUT","POST","DELETE","HEAD"],"AllowedHeaders":["*"],"ExposeHeaders":["ETag"]}]}'
```

**Verify** (from the project root, with `.env` loaded as above):

```bash
aws --endpoint-url="$S3_ENDPOINT" s3 ls
aws --endpoint-url="$S3_ENDPOINT" s3api get-bucket-cors --bucket "$S3_BUCKET_NAME"
```

**Action required:** Steps 1–4 for existing projects that want to leave LocalStack. None for application code.

---

### v1.5.0 → v1.6.0 (Node.js 22 required)

Every `@mbc-cqrs-serverless/*` package now declares `engines.node: ">=22"`. Node.js 18 and 20 are end of life and will not receive the fix for CVE-2026-111497 (Node2Shell), a remote code execution vulnerability in the Brotli decoder bundled with Node.js. The fix ships in **Node.js 22.23.4, 24.22.1 and 26.12.1**, so use one of those versions or later. On Node.js 18 or 20, `npm install` reports `EBADENGINE` (and fails when `engine-strict` is enabled). The public API of the framework (classes, method signatures, NestJS 10.x) does not change.

Newly scaffolded projects (`mbc new`) already use Node.js 22. Existing projects are not changed automatically; update every place that pins a Node.js version:

**Step 1 — Local and CI.** Install Node.js 22.23.4 or later (`node -v`), and update `.nvmrc` / `.node-version` / `engines` if your project has them, plus `node-version` in your CI workflows (for example `actions/setup-node`).

**Step 2 — Lambda runtime (CDK).** In `infra/libs/infra-stack.ts`, change the Lambda function runtime and the layer's `compatibleRuntimes`:

```typescript
// Before
runtime: cdk.aws_lambda.Runtime.NODEJS_20_X,
compatibleRuntimes: [cdk.aws_lambda.Runtime.NODEJS_20_X],
// After
runtime: cdk.aws_lambda.Runtime.NODEJS_22_X,
compatibleRuntimes: [cdk.aws_lambda.Runtime.NODEJS_22_X],
```

Rebuild the layer on Node.js 22 (the layer is built on the deploying host), then `cdk deploy`. The update is in place; deploy to a non-production stage first.

If you deploy through the scaffolded CDK pipeline (`infra/libs/pipeline-stack.ts`), also pin the CodeBuild Node.js version, so that `npm ci`, the tests, the synth and the layer build run on Node.js 22 rather than the CodeBuild image's default (which can change):

```typescript
const pipeline = new CodePipeline(this, idName + 'PipelineV3', {
  selfMutation: true,
  codeBuildDefaults: {
    partialBuildSpec: BuildSpec.fromObject({
      phases: { install: { 'runtime-versions': { nodejs: '22' } } },
    }),
  },
  // ...
})
```

The pipeline updates itself (`selfMutation`) on the next run after you push this change.

**Step 3 — Local Serverless config.** In `infra-local/serverless.yml`, set `provider.runtime: nodejs22.x`, and use `serverless-offline` `^13.9.0` or later (earlier 13.x releases do not know `nodejs22.x`).

**Step 4 — Docker images.**
- `Dockerfile` (ECS API image): `node:20-bullseye-slim` → `node:22-bookworm-slim` in both stages. **If you use Prisma, also install `openssl` in both stages** — bookworm-slim ships no libssl, and Prisma's query engine then fails to load with `libssl.so.1.1: cannot open shared object file`:

  ```dockerfile
  RUN apt-get update -y && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/*
  ```

  Then rebuild the image. The `prisma generate` that runs during `npm install` / `npm ci` **inside the image** (the template's `postinstall` script) detects OpenSSL 3 and generates the `debian-openssl-3.0.x` engine there. Running `npx prisma generate` on a macOS or Windows host does not produce that engine; if your Dockerfile copies a client generated on the host instead of installing inside the image, add `debian-openssl-3.0.x` (and `linux-arm64-openssl-3.0.x` for arm64) to `binaryTargets` in `prisma/schema.prisma`.
- `infra-local/appsync-simulator/Dockerfile` and `infra-local/cognito-local/Dockerfile`: `node:18-alpine` → `node:22-alpine`, then rebuild with `docker compose build`.

**Step 5 — nodemailer 10 types (only if your code imports `nodemailer` directly).** `@mbc-cqrs-serverless/core` now depends on nodemailer 10, which ships its own type definitions; its default export is no longer a namespace, so `nodemailer.SendMailOptions`, `nodemailer.Transporter` and `nodemailer.SentMessageInfo` no longer compile. Import the types by name and remove `@types/nodemailer`:

```typescript
// Before
import nodemailer from 'nodemailer'
const options: nodemailer.SendMailOptions = { /* ... */ }

// After
import nodemailer, { SendMailOptions } from 'nodemailer'
const options: SendMailOptions = { /* ... */ }
```

```bash
npm uninstall @types/nodemailer
```

Apps that only send mail through `EmailService` need no code changes.

**Optional — dependency overrides.** v1.6.0 clears the high/critical production advisories in proxy-addr, body-parser and multer through the framework's and the template's `overrides`, and raises `qs` to the minimum that the patched body-parser and express 5 require. These overrides do not reach existing projects. To pick them up, add the same entries to your project's `package.json` and run `npm install`:

```json
"overrides": {
  "multer": "^2.5.0",
  "proxy-addr": "^2.0.8",
  "body-parser@1": "^1.20.9",
  "body-parser@2": "^2.4.0",
  "qs": "^6.16.1"
}
```

If your project lists any of these packages directly in `dependencies` (for example `multer`), override it as `"multer": "$multer"` and raise the direct dependency instead; otherwise npm aborts with `EOVERRIDE: Override for multer@^2.5.0 conflicts with direct dependency`. Then confirm with `npm audit --omit=dev --audit-level=high`.

**Verify:**

```bash
node -v                                   # v22.23.4 or later
npm ls @mbc-cqrs-serverless/core          # 1.6.0
npx tsc --noEmit                          # no nodemailer type errors
npm audit --omit=dev --audit-level=high   # no high/critical advisories
```

**Action required:** Steps 1–3 for every project (the CodeBuild pin in Step 2 only if you deploy through the scaffolded CDK pipeline). Step 4 for the Docker images you build (the `openssl` install only if the image runs Prisma). Step 5 only if you import `nodemailer` directly.

---

### v1.6.0 → v1.7.0 (opt-in atomic command admission; test mocks may need a new method)

v1.7.0 adds atomic command admission: a protected `CommandService.getCommandAdmissionConditions(command, options)` hook that lets a server-owned `CommandService` subclass check DynamoDB conditions (for example a maintenance-window generation) atomically with the initial command write. The hook defaults to `[]`, and with no conditions the command is written with the same conditional `PutItem` as before, so **applications that do not override the hook need no code changes**. Two exceptions are added to `@mbc-cqrs-serverless/core`: `CommandAdmissionRejectedException` (409, a check failed) and `CommandAdmissionContentionException` (503, `TransactionConflict`). See `docs/development/command-admission.md` and `examples/command-admission/` in the framework repository.

The one change that can affect existing projects is internal: `publishSync`, `publishAsync` and `duplicate` (and the partial update methods that delegate to them) now persist the initial command through `DynamoDbService.putItemWithConditions(tableName, item, condition, admissionConditions)` instead of `putItem`. With an empty `admissionConditions` it calls `this.putItem(tableName, item, condition)`.

**Step 1 — Update packages.**

```bash
npm install @mbc-cqrs-serverless/core@^1.7.0 @mbc-cqrs-serverless/cli@^1.7.0
# also update any other @mbc-cqrs-serverless/* packages you use to the same version
```

**Step 2 — Fix unit-test mocks of `DynamoDbService`.** Only tests that run the **real** `CommandService` against a mocked `DynamoDbService` are affected:

| How the test provides `DynamoDbService` | Result after upgrading | Fix |
|---|---|---|
| Hand-written object with only `putItem` (`useValue: { putItem: jest.fn(), ... }`) | `TypeError: ...putItemWithConditions is not a function` | Add `putItemWithConditions` that forwards to `putItem` (below) |
| Auto-mock (`createMock<DynamoDbService>()` from `@golevelup/ts-jest`) | No error, but `putItem` is no longer called, so `putItem` assertions fail | Assert on `putItemWithConditions`, or forward it to `putItem` as below |
| Real `DynamoDbService` with `jest.spyOn(dynamoDbService, 'putItem')` | Works unchanged (empty conditions delegate to `putItem`) | None |

```typescript
const dynamoDbServiceMock = {
  putItem: jest.fn(async (tableName: string, item: any) => item),
  // v1.7.0: CommandService writes the initial command through this method
  putItemWithConditions: jest.fn(function (
    tableName: string,
    item: any,
    condition: string,
  ) {
    return this.putItem(tableName, item, condition)
  }),
  // ...the other methods your test already mocks
}
```

Tests that mock `CommandService` itself (the usual pattern for testing your own services) are not affected.

**Step 3 — IAM (only if you override `getCommandAdmissionConditions`).** A protected command is written with `TransactWriteItems`, which needs `dynamodb:ConditionCheckItem` on every witness table in addition to `dynamodb:PutItem` on the command table. Newly scaffolded projects grant it on tables whose names start with the stack prefix. In an existing project, add it to the Lambda role's DynamoDB statement in `infra/libs/infra-stack.ts`:

```typescript
actions: [
  // ...existing DynamoDB actions
  'dynamodb:ConditionCheckItem',
],
```

Without it, a protected command fails with an access-denied error rather than `CommandAdmissionRejectedException`. Also note: every item in a transaction costs two underlying operations (also when the transaction is cancelled), and many concurrent commands checking the same witness item may be cancelled with `TransactionConflict` (503). That contention has not been measured on the DynamoDB service (DynamoDB Local does not reproduce it), so load test a hot witness before relying on it. Core does not retry; a new attempt must capture the witness again, reread and rebuild the update.

**Verify:**

```bash
npm ls @mbc-cqrs-serverless/core   # 1.7.0
npm test                           # no "putItemWithConditions is not a function" errors
```

**Action required:** Step 1 for every project. Step 2 only if your unit tests run the real `CommandService` with a mocked `DynamoDbService`. Step 3 only if you adopt the admission hook.

---

### v1.7.0 → v1.8.0 (master: per-system scope, stricter keys, MySQL search)

v1.8.0 changes only `@mbc-cqrs-serverless/master` and `@mbc-cqrs-serverless/survey-template`. It adds opt-in access control for master data: a `controllerAuth` guard for the built-in routes, a `systemId` per master setting with an optional `@MasterAccessResolver()` that grants read and write per system and setting, `GET /api/master-access`, `assignSystem` and `includeCommon`. See `docs/development/master-access-and-sync.md` in the framework repository. **Some changes apply to every application that uses master**, with or without the new options: stricter key rules, the copy fixes, and the bulk ordering.

**Step 1 — Update packages.**

```bash
npm install @mbc-cqrs-serverless/core@^1.8.0 @mbc-cqrs-serverless/master@^1.8.0 @mbc-cqrs-serverless/cli@^1.8.0
# also update any other @mbc-cqrs-serverless/* packages you use (e.g. survey-template) to the same version
```

**Step 2 — Check the key rules (every application).** A key segment must be non-empty and contain neither `#` nor `@` (`@` is the sort-key version separator). Requests that break the rule now get a 400:

| Value | Rejected when it is |
|---|---|
| Setting `code` | empty, `MASTER_SETTING`, or contains `#` or `@` (every setting create/upsert, bulk, and `GET /api/master-setting/:code`) |
| Data `settingCode` | the same rule (data create/upsert, both bulk routes, `GET /api/master-data`) |
| Data `code` | empty or contains `#` or `@` |
| `userId` / `groupId` of user and group settings | empty or contains `#` or `@` |
| `sk` on update/delete | contains `@`; `/api/master-data` also rejects `MASTER_SETTING#...` keys and `/api/master-setting` rejects data keys |

Every bulk route checks the keys of all items before the first write. Fix integrations that send e-mail addresses or other values with `@` (or `#`) as a code, `userId` or `groupId`.

**Stored rows can be affected.** In v1.7.0 the command service cut a sort key at its last `@`: a single `@` silently stored a different, shorter key (setting code `a@b` → `MASTER_SETTING#a`, data code `a@b` → `S1#a`, user `u@example.com` → `MASTER_SETTING#USER#u`), and two or more `@` stored a key that still holds `@` (setting code `X@Y@Z` → `MASTER_SETTING#X@Y`, data code `a@b@c` → `S1#a@b`). In v1.8.0 such a row is still listed and readable by its key, but `getSetting`, update and delete reject it with 400. Find them:

```bash
# DynamoDB master data table
aws dynamodb scan --table-name <prefix>master-data \
  --filter-expression "contains(sk, :at)" \
  --expression-attribute-values '{":at":{"S":"@"}}' \
  --projection-expression "pk, sk, code"
```

```sql
-- RDS
SELECT id, pk, sk, code FROM masters WHERE sk LIKE '%@%';
```

A key cut at a single `@` has no `@` left; look in your source systems for codes and user or group ids containing `@`. To make an affected row reachable through the API again, re-create it under a valid key and remove the old row from DynamoDB and RDS directly (the API can no longer change it).

**Step 3 — RDS `system_id` column (only if you register a resolver).** `update-scheme.ts` does not change an existing schema or handler. In projects generated before v1.8.0, add the column to the Prisma `Master` model and write it in your own `src/master/handler/master-rds.handler.ts`:

```prisma
systemId String? @map("system_id")
@@index([tenantCode, systemId])
```

```typescript
import { getSystemId } from '@mbc-cqrs-serverless/master'

// in both the update and create blocks of prismaService.master.upsert(...)
systemId: getSystemId(cmd),
```

Order: add the column (migration), update the handler, deploy, then register the resolver. With a resolver registered and no `systemId` field on the Prisma `Master` model, the application refuses to start. Then tag existing data with `MasterSettingService.assignSystem` (untagged rows count as `shared`).

**Step 4 — Protect the built-in routes with `controllerAuth` (recommended).** Without it the routes stay unguarded and `MasterModule` logs a startup warning. New projects get `controllerAuth: {}`, which means any logged-in user may read and only `system_admin` may write:

```typescript
MasterModule.register({
  enableController: true,
  controllerAuth: { read: [], write: ['master_editor'] },
  prismaService: PrismaService,
})
```

If you set `commonTenantCode` to a value other than `common`, also add it to the `COMMON_TENANT_CODES` environment variable: the guard first runs the core `RolesGuard` tenant check, which does not know `commonTenantCode`, so a caller without a `custom:tenant` claim who names the common tenant in `x-tenant-code` (and holds no cross-tenant role) otherwise gets 403.

**Step 5 — Pass `invokeContext` from server-side code (only with a resolver).** With a resolver registered, master service methods, including reads, called without `invokeContext` are denied (403). Pass `{ invokeContext }`, or `{ skipAccessCheck: true }` for trusted internal work.

**Step 6 — Master copy needs `system_admin`.** With `controllerAuth`, `POST /api/master-setting/copy` requires `system_admin` from the `custom:roles` claim (roles in `controllerAuth.write` and group-derived roles do not count). With a resolver, `MasterSettingService.copy` also needs a `'*'`/`'*'` write grant. Copy now reads data from the source setting's tenant (it used to read a hard-coded tenant) and now copies sequences (a target behind the source jumps forward).

**Step 7 — MySQL (`databaseProvider`).** Name, code and keyword searches now work on MySQL. Remove any `patch-package` patch that stripped `mode: 'insensitive'` from the dist files. The provider is detected from the Prisma client; if a warning says it could not be detected, set it explicitly:

```typescript
MasterModule.register({ /* ... */ databaseProvider: 'mysql' })
SurveyTemplateModule.register({ /* ... */ databaseProvider: 'mysql' })
```

**Step 8 — `registerAsync`: pass these options statically.** In `MasterModule.registerAsync`, the static `commonTenantCode`, `databaseProvider` and `controllerAuth` options override what `useFactory` returns, even when the static value is `undefined`. Move them out of the factory:

```typescript
MasterModule.registerAsync({
  controllerAuth: {},
  commonTenantCode: 'common',
  databaseProvider: 'mysql',
  prismaService: PrismaService,
  useFactory: () => ({ /* other options */ }),
})
```

**Other behaviour changes to be aware of:**
- `POST /api/master-bulk` upserts settings first, then data. It is not a transaction: with a resolver, a data item that fails its access check (403) or has no setting (400) fails the request after the settings were written.
- A setting update that omits `settingValue` no longer clears `attributes`; one that omits `name` keeps it; a data update that omits `seq` keeps it.
- A client-sent `__systemId` in `attributes` is always removed; responses expose `systemId` at the top level.
- `GET /api/tasks/sfn-task-parent` takes the tenant from the `custom:tenant` claim before `x-tenant-code`.
- `includeCommon` lists are bounded: the data list needs `settingCode` (outside the common tenant), and a tenant with more than 10,000 matching rows gets a 400.

**Verify:**

```bash
npm ls @mbc-cqrs-serverless/master   # 1.8.0
npm ls @mbc-cqrs-serverless/core     # 1.8.0
npm test                             # no 400s from codes or ids containing # or @
```

**Action required:** Steps 1 and 2 for every project that uses master. Step 3 and Step 5 only if you register a resolver. Step 4 recommended for every project with `enableController`. Step 6 if you use master copy. Step 7 on MySQL. Step 8 if you use `MasterModule.registerAsync`.

---

### v1.8.0 → v1.8.1 (cli: app client write attributes, security)

**Why:** the Cognito app client that `mbc new` scaffolded (`apigw-client` in `infra/libs/infra-stack.ts`) set no write attributes. Cognito then lets every signed-in user call `UpdateUserAttributes` with their own access token on every writable attribute, including `custom:roles`, `custom:tenant` and `custom:groups`. Any user could set `custom:roles` to `[{"tenant":"...","role":"system_admin"}]`, add themselves to a privileged group through `custom:groups`, or switch `custom:tenant`, and `RolesGuard` trusts the claims from their next token. **Every project scaffolded before v1.8.1 is affected, in Lambda and ECS mode.** Upgrading packages does not fix it: the client lives in your own infra code.

**Step 1 — Fix the stack (every project).** In `infra/libs/infra-stack.ts`, add `writeAttributes` to `apigw-client`:

```ts
const userPoolClient = new cdk.aws_cognito.UserPoolClient(this, 'apigw-client', {
  userPool,
  authFlows: { userPassword: true, userSrp: true },
  // Users may change only their own name: custom:roles / custom:tenant
  // drive authorization and are updated server-side via AdminUpdateUserAttributes.
  writeAttributes: new cdk.aws_cognito.ClientAttributes().withStandardAttributes({
    fullname: true,
  }),
})
```

In ECS mode (`config.ecs` set), also grant the task role the Cognito admin actions the Lambda already has, inside the `if (!!taskRole)` block — without them, server-side user management fails on ECS:

```ts
userPool.grant(
  taskRole,
  'cognito-idp:AdminGetUser',
  'cognito-idp:AdminAddUserToGroup',
  'cognito-idp:AdminCreateUser',
  'cognito-idp:AdminDeleteUser',
  'cognito-idp:AdminDisableUser',
  'cognito-idp:AdminEnableUser',
  'cognito-idp:AdminSetUserPassword',
  'cognito-idp:AdminResetUserPassword',
  'cognito-idp:AdminUpdateUserAttributes',
)
```

Deploy. `cdk diff` should show only `WriteAttributes` added to the `AWS::Cognito::UserPoolClient` (plus the ECS role policy). The client is updated in place: same client ID, existing tokens stay valid. If you added other app clients yourself, give each one `writeAttributes` too.

**Step 2 — Stopgap without a deploy (optional).** `update-user-pool-client` resets every setting you leave out to its default, so never run it with only `--write-attributes name`. Copy the current settings and change only `WriteAttributes`:

```bash
aws cognito-idp describe-user-pool-client --user-pool-id "$POOL_ID" --client-id "$CLIENT_ID" \
  --query UserPoolClient > client.json
jq '{UserPoolId, ClientId, ClientName, RefreshTokenValidity, AccessTokenValidity,
     IdTokenValidity, TokenValidityUnits, ReadAttributes, ExplicitAuthFlows,
     SupportedIdentityProviders, CallbackURLs, LogoutURLs, DefaultRedirectURI,
     AllowedOAuthFlows, AllowedOAuthScopes, AllowedOAuthFlowsUserPoolClient,
     AnalyticsConfiguration, PreventUserExistenceErrors, EnableTokenRevocation,
     EnablePropagateAdditionalUserContextData, AuthSessionValidity, RefreshTokenRotation}
    | with_entries(select(.value != null)) | .WriteAttributes = ["name"]' client.json > update.json
aws cognito-idp update-user-pool-client --cli-input-json file://update.json
```

Check `describe-user-pool-client` afterwards. The next CDK deploy puts the old client settings back unless you also do Step 1.

**Step 3 — Frontends.** A user's own `UpdateUserAttributes` call (Amplify `updateUserAttributes`) for any attribute other than `name` now fails with `NotAuthorizedException`. Move those edits to an API endpoint that checks the caller's permission and calls `AdminUpdateUserAttributes`. Reading attributes is unchanged.

**Step 4 — Check whether the hole was used.** Compare the authorization attributes of **every** user — `custom:roles`, `custom:tenant`, `custom:groups` (group-based roles) and any other attribute your application authorizes on — with your application's source of truth. Calls older than your CloudTrail retention leave no event, and an attacker may have added a non-admin role in another tenant rather than an admin role, so sweep all users:

```bash
aws cognito-idp list-users --region "$REGION" --user-pool-id "$POOL_ID" --output json \
  | jq -r '.Users[] | (.Attributes | from_entries) as $a
      | [.Username, $a["custom:tenant"], $a["custom:roles"], $a["custom:groups"]] | @tsv'
```

To see who called the API recently, query CloudTrail **in the user pool's region** (Event history covers 90 days; use a trail or CloudTrail Lake for older events):

```bash
aws cloudtrail lookup-events --region "$REGION" \
  --lookup-attributes AttributeKey=EventName,AttributeValue=UpdateUserAttributes \
  --start-time "$START"   # ISO 8601, e.g. 2026-09-01T00:00:00Z
```

Cognito records the caller's `sub` (in `additionalEventData`), not the username, and may redact attribute values. Resolve each `sub` with `aws cognito-idp list-users --region "$REGION" --user-pool-id "$POOL_ID" --filter "sub = \"$SUB\""` and check that user's attributes. For every user whose attributes you correct, also run `aws cognito-idp admin-user-global-sign-out`: tokens they already hold keep the escalated claims until they expire.

**Local development:** `infra-local/cognito-local/db/clients.json` now carries `"WriteAttributes": ["name"]` to mirror AWS, but cognito-local (3.23.x) does not enforce it. Local dev will not catch a frontend that still updates custom attributes itself — test that against a deployed pool.

**Action required:** Steps 1, 3 and 4 for every project. Step 2 only if you cannot deploy right away.

---

### v1.8.1 → v1.8.2 (core: explicit tenant selection, opt-in)

No change is required. `EXPLICIT_TENANT_SELECTION_CODES` defaults to empty, so applications that do not set it keep selecting the JWT home tenant.

To opt in, set `EXPLICIT_TENANT_SELECTION_CODES` (for example `common`, or `common,*` to also allow authorized selection of other tenants) and make clients omit `x-tenant-code` when no tenant is selected:

- A selected tenant requires direct membership or `system_admin` authority. Only the selected tenant's direct roles and groups are used.
- An unauthorized named selection falls back to the home tenant; an unauthorized wildcard selection resolves no tenant and is denied.
- A literal `*` header is rejected while the opt-in is enabled.

See [Explicit tenant selection](https://github.com/mbc-net/mbc-cqrs-serverless/blob/main/packages/core/README.md#explicit-tenant-selection-opt-in) for the rules.

---

### v1.8.2 → v1.8.3 (core: consistentRead fix, no code changes required)

`CommandService.getItem` with a versionless sort key and `getLatestItem` now pass `consistentRead` to every command-version lookup and the initial data-table read, and `DataService.getItem` accepts the same optional read options. Calls without options keep eventually consistent reads.

---

### v1.8.3 → v1.8.4 (directory: tenant isolation, security)

**Why:** in 1.8.3 and earlier, the directory module trusted the `email` and `tenant` sent by the client and presigned S3 URLs for any key ([GHSA-cqmq-8pr7-47f5](https://github.com/mbc-net/mbc-cqrs-serverless/security/advisories/GHSA-cqmq-8pr7-47f5)). An authenticated user could read another tenant's file records and download or upload files in another tenant's S3 prefix. **Every application that mounts the directory controller is affected.**

```bash
npm install @mbc-cqrs-serverless/directory@1.8.4
# also update any other @mbc-cqrs-serverless/* packages you use to the same version
```

Update clients, because the caller's identity now comes only from the JWT:

- The `email` query/body field of every directory request is ignored. The JWT must carry an `email` claim (the Cognito ID token has one) for `RESTRICTED` and `DOMAIN` permissions to match.
- `POST /api/directory/file/view` requires `id`, the directory item id (`{pk}#{sk}`), instead of `key`. Requests that send only `key` get 400.
- `POST /api/directory/file` ignores the body `tenant` and uploads under the caller's tenant.
- `PATCH /api/directory/:id/copy` rejects a `path` outside the caller's tenant prefix and requires read permission on the source item.

Review your S3 access logs for presigned requests to keys outside the caller's tenant prefix. Projects scaffolded before v1.8.1 must also apply the [v1.8.1 app-client fix](#v180--v181-cli-app-client-write-attributes-security): otherwise a user who can rewrite their own `email` can still match another user's `RESTRICTED` or `DOMAIN` permission.

---

### v1.8.4 → v1.8.5 (directory: tenant-scoped summary, security)

**Why:** `GET /api/directory/summary` returned every tenant's code, file count and total file size to any authenticated user ([GHSA-gh25-vx8x-29r8](https://github.com/mbc-net/mbc-cqrs-serverless/security/advisories/GHSA-gh25-vx8x-29r8)).

```bash
npm install @mbc-cqrs-serverless/directory@1.8.5
```

- Only `system_admin` callers, including a tenant-wide `system_admin` without `custom:tenant`, receive every tenant. Other callers receive only their own tenant, and a caller without a resolved tenant gets 403.
- Code that calls `DirectoryService.getTenantFileSizeSummary()` directly must pass `{ invokeContext }`.

---

### v1.8.5 → v1.9.0 (NestJS 11, Express 5, @nestjs/swagger 11)

**Why:** core now depends on NestJS 11 (`@nestjs/common`, `@nestjs/core` and `@nestjs/platform-express` `^11.2.14`), Express 5 and `@nestjs/swagger` 11. The NestJS 11 floor includes the fix for [CVE-2026-35515](https://github.com/advisories/GHSA-36xv-jgw5-4q75). **Every application must upgrade its own NestJS packages.** If the application keeps NestJS 10, npm installs a second NestJS under core and the application fails at startup with errors such as `Nest can't resolve dependencies`.

**Step 1 — Update MBC and NestJS packages together.** Only install the MBC packages you already use. If `package.json` pins an exact NestJS version (such as `"@nestjs/common": "10.4.16"`), replace it. Projects generated by the CLI list NestJS in `devDependencies`; keep them there.

```bash
npm install \
  @mbc-cqrs-serverless/core@1.9.0 \
  @nestjs/common@^11.2.14 \
  @nestjs/core@^11.2.14 \
  @nestjs/platform-express@^11.2.14 \
  @nestjs/swagger@^11.4.8

npm install -D \
  @mbc-cqrs-serverless/cli@1.9.0 \
  @nestjs/testing@^11.2.14 \
  @nestjs/schematics@^11.1.0 \
  @types/express@^5.0.6
```

Also upgrade other NestJS packages (`@nestjs/config` `^4`, `@nestjs/mapped-types` `^2.1`, `@nestjs/cli` `^11`) and third-party NestJS libraries (Passport, JWT, Prisma integrations) to releases that support NestJS 11.

**Step 2 — Verify a single NestJS installation.**

```bash
npm ls @nestjs/core @nestjs/common @mbc-cqrs-serverless/core
```

Every entry must resolve the same 11.x version without `invalid` or `ERESOLVE`. If a nested copy remains under `node_modules/@mbc-cqrs-serverless/core/node_modules`, find the package that still requests NestJS 10 and upgrade it.

**Step 3 — Name Express 5 wildcards.**

```typescript
// Before (v1.8.x, Express 4)
@Get('files/*')
consumer.apply(LoggerMiddleware).forRoutes('*')

// After (v1.9.0, Express 5)
@Get('files/*splat')
consumer.apply(LoggerMiddleware).forRoutes('{*splat}')
```

Find candidates with `grep -rnE "@(Get|Post|Put|Patch|Delete|All)\('[^']*\*" src/` and `grep -rn "forRoutes(" src/`. Core keeps the extended query parser, so nested and array query parameters (`?filter[name]=a&ids[]=1`) are parsed as before.

**Step 4 — Review Swagger decorators.** With `@nestjs/swagger` 11, `required` on a `type: 'object'` property describes the object's own properties. Mark the property itself optional with `selfRequired: false`:

```typescript
@ApiProperty({ type: 'object', additionalProperties: true, selfRequired: false })
attributes?: Record<string, any>
```

Replace deep imports such as `@nestjs/swagger/dist/constants` with imports from the package entry point.

**Step 5 — Check the behaviour changes without opt-in.**

- `CommandService.updateTtl()` updates only the `ttl` attribute of the previous command version with `UpdateItem` (condition `attribute_exists(pk)`). If that version was deleted in the meantime, it returns `null` and no longer re-creates the row. The Lambda role needs `dynamodb:UpdateItem` on the command table; roles that follow the generated template already have it.
- `MasterSettingService.checkExistCode(tenantCode, code)` matches the setting sort key (`MASTER_SETTING#<code>`). A code that is empty or contains `#` or `@` returns `false`, and `USER` and `GROUP` no longer match personal or group settings.
- The `master-rds.handler.ts` template now stores the full code after the first `#` in `masterCode` (`skSplit.slice(1).join(KEY_SEPARATOR)`). Existing projects keep their own handler and do not need to change it.

**Step 6 — Build, test and run locally.**

```bash
npm run build:prod
npm run test
npm run offline:sls
npm ls @mbc-cqrs-serverless/core   # 1.9.0
```

Check a JSON `POST`, a request with nested query parameters, and a route that does not exist (404).

**Opt-in features (no change until enabled):** `diagnosticLogPrivacy: 'metadata-only-v1'` and `alarmMessagePrivacy: 'metadata-only-v1'` (metadata-only logs and SNS alarms), the `strictPublication` option of `CommandModule.register()` (publication-only `StrictPublicationPort`), and the master `validateDataWriteKey()` hook with the `masterDataService` module option. See the [v1.9.0 migration guide](https://mbc-cqrs-serverless.mbc-net.com/docs/migration/v1.9.0) for details.

**Action required:** Steps 1–4 and 6 for every project. Step 5 only if you rely on the changed behaviour.

---

## Version Compatibility Matrix

| Core Version | CLI Version | NestJS | Node.js | TypeScript |
|--------------|-------------|--------|---------|------------|
| v1.9.0 | v1.9.0 | 11.x | 22.23.4+ | 5.x |
| v1.8.5 | v1.8.5 | 10.x | 22.23.4+ | 5.x |
| v1.8.4 | v1.8.4 | 10.x | 22.23.4+ | 5.x |
| v1.8.3 | v1.8.3 | 10.x | 22.23.4+ | 5.x |
| v1.8.2 | v1.8.2 | 10.x | 22.23.4+ | 5.x |
| v1.8.1 | v1.8.1 | 10.x | 22.23.4+ | 5.x |
| v1.8.0 | v1.8.0 | 10.x | 22.23.4+ | 5.x |
| v1.7.0 | v1.7.0 | 10.x | 22.23.4+ | 5.x |
| v1.6.0 | v1.6.0 | 10.x | 22.23.4+ | 5.x |
| v1.5.0 | v1.5.0 | 10.x | 18+ | 5.x |
| v1.4.0 | v1.4.0 | 10.x | 18+ | 5.x |
| v1.3.0 | v1.3.0 | 10.x | 18+ | 5.x |
| v1.0.23 | v1.0.23 | 10.x | 18+ | 5.x |
| v1.0.22 | v1.0.22 | 10.x | 18+ | 5.x |
| v1.0.21 | v1.0.21 | 10.x | 18+ | 5.x |
| v1.0.20 | v1.0.20 | 10.x | 18+ | 5.x |

---

## Getting Help

If you encounter migration issues:

1. Check the [changelog](/docs/changelog) for detailed notes
2. Search [GitHub issues](https://github.com/mbc-net/mbc-cqrs-serverless/issues)
3. Review [error catalog](/docs/error-catalog) for specific errors
4. Ask Claude Code for specific migration assistance
