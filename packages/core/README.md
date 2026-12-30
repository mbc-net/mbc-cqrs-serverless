![MBC CQRS serverless framework](https://mbc-cqrs-serverless.mbc-net.com/img/mbc-cqrs-serverless.png)

# @mbc-cqrs-serverless/core

[![npm version](https://badge.fury.io/js/@mbc-cqrs-serverless%2Fcore.svg)](https://www.npmjs.com/package/@mbc-cqrs-serverless/core)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

The core package of the MBC CQRS Serverless framework, providing a complete implementation of CQRS (Command Query Responsibility Segregation) and Event Sourcing patterns for AWS serverless architectures.

![Quick Start Demo](https://mbc-cqrs-serverless.mbc-net.com/demo/quick-start.gif)

## Features

- **CQRS Pattern**: Separate command (write) and query (read) operations for better scalability
- **Event Sourcing**: Full audit trail with versioned commands and optimistic locking
- **AWS Integration**: Built-in support for DynamoDB, Step Functions, SNS, SQS, S3, and Cognito
- **Multi-tenancy**: Tenant isolation with automatic context management
- **NestJS Framework**: Leverage dependency injection, decorators, and modular architecture
- **TypeScript First**: Full type safety and excellent IDE support

## Installation

```bash
npm install @mbc-cqrs-serverless/core
```

## Quick Start

### 1. Configure the Module

```typescript
import { Module } from '@nestjs/common';
import { CommandModule, DataService, CommandService } from '@mbc-cqrs-serverless/core';

@Module({
  imports: [
    CommandModule.register({
      tableName: 'todo',
    }),
  ],
})
export class TodoModule {}
```

### 2. Inject Services

```typescript
import { Injectable } from '@nestjs/common';
import {
  CommandService,
  DataService,
  generateId,
  getUserContext,
  VERSION_FIRST,
  IInvoke,
} from '@mbc-cqrs-serverless/core';

@Injectable()
export class TodoService {
  constructor(
    private readonly commandService: CommandService,
    private readonly dataService: DataService,
  ) {}

  async create(dto: CreateTodoDto, opts: { invokeContext: IInvoke }) {
    const { tenantCode } = getUserContext(opts.invokeContext);
    const pk = `TODO#${tenantCode}`;
    const sk = `TODO#${Date.now()}`;

    const command = {
      pk,
      sk,
      id: generateId(pk, sk),
      tenantCode,
      code: sk,
      type: 'TODO',
      version: VERSION_FIRST,
      name: dto.name,
      attributes: dto.attributes,
    };

    return await this.commandService.publishAsync(command, opts);
  }

  async findOne(pk: string, sk: string) {
    return await this.dataService.getItem({ pk, sk });
  }
}
```

## Key Concepts

### CQRS Architecture

```
┌─────────────┐     ┌─────────────────┐     ┌─────────────────┐
│   Client    │────▶│  CommandService │────▶│ DynamoDB        │
│   (Write)   │     │  (publishAsync) │     │ (Command Table) │
└─────────────┘     └─────────────────┘     └────────┬────────┘
                                                     │
                                                     ▼ DynamoDB Streams
                                            ┌─────────────────┐
                                            │ Step Functions  │
                                            │ (Data Sync)     │
                                            └────────┬────────┘
                                                     │
┌─────────────┐     ┌─────────────────┐     ┌────────▼────────┐
│   Client    │────▶│   DataService   │────▶│ DynamoDB        │
│   (Read)    │     │   (getItem)     │     │ (Data Table)    │
└─────────────┘     └─────────────────┘     └─────────────────┘
```

### Command vs Data Tables

| Aspect | Command Table | Data Table |
|--------|---------------|------------|
| Purpose | Event log / Audit trail | Current state |
| Versioning | All versions stored | Latest version only |
| Sort Key | Includes version (sk#v001) | No version suffix |
| Use Case | Write operations | Read operations |

### Version Control

Every command includes a version number for optimistic locking:

```typescript
// VERSION_FIRST = 0 for new items
const command = { pk, sk, version: VERSION_FIRST, ... };
await commandService.publishAsync(command, opts);

// Updates require the current version
const updateCommand = { pk, sk, version: currentVersion, ... };
await commandService.publishPartialUpdateAsync(updateCommand, opts);
```

## API Reference

### CommandService

The primary service for write operations.

| Method | Description |
|--------|-------------|
| `publishAsync(input, options)` | Create or update an item asynchronously via Step Functions |
| `publishSync(input, options)` | Create or update an item synchronously (bypasses Step Functions) |
| `publishPartialUpdateAsync(input, options)` | Partial update with field merging (async) |
| `publishPartialUpdateSync(input, options)` | Partial update with field merging (sync) |
| `getItem(key, options?)` | Get a specific command version, or the latest version when `sk` has no version suffix |
| `getLatestItem(key, options?)` | Get the latest command version |
| `duplicate(key, options)` | Duplicate an existing command |
| `reSyncData()` | Re-synchronize all data to sync handlers |

Both read methods accept `options?: { consistentRead?: boolean }`. Set
`consistentRead: true` for strongly consistent reads. This also works with a
versionless `sk`: the option applies to the initial data-table read and every
command-table read used to find the latest version. Omitting the option retains
eventually consistent reads and does not set DynamoDB's `ConsistentRead` parameter.

```typescript
const latest = await commandService.getItem(
  { pk, sk }, // sk without a version suffix
  { consistentRead: true },
);
// The same option is supported by commandService.getLatestItem({ pk, sk }, options).
```

### DataService

The primary service for read operations.

| Method | Description |
|--------|-------------|
| `getItem(key, options?)` | Retrieve a single item by pk and sk |
| `listItemsByPk(pk, options)` | List items by partition key with filtering and pagination |

`getItem` accepts `options?: { consistentRead?: boolean }` and forwards it to
DynamoDB. For example, `dataService.getItem({ pk, sk }, { consistentRead: true })`
reads the current committed data-table item. Omitting the option retains eventually
consistent reads. Strong consistency on the data table does not wait for asynchronous
command-to-data synchronization.

### Helper Functions

```typescript
import {
  generateId,        // Generate unique ID from pk and sk
  getUserContext,    // Extract user info from Lambda context
  addSortKeyVersion, // Add version suffix to sort key
  removeSortKeyVersion, // Remove version suffix from sort key
  getTenantCode,     // Extract tenant code from partition key
} from '@mbc-cqrs-serverless/core';
```

### Constants

```typescript
import {
  VERSION_FIRST,   // Initial version (0)
  VERSION_LATEST,  // Marker for latest version (-1)
  VER_SEPARATOR,   // Version separator in sort key ('#')
} from '@mbc-cqrs-serverless/core';
```

## Data Sync Handlers

Extend data synchronization to custom destinations (e.g., RDS, Elasticsearch):

```typescript
import { Injectable } from '@nestjs/common';
import {
  IDataSyncHandler,
  DataSyncHandler,
  CommandModel,
} from '@mbc-cqrs-serverless/core';
import { PrismaService } from '../prisma/prisma.service';

@DataSyncHandler({ tableName: 'todo' })
@Injectable()
export class TodoDataSyncHandler implements IDataSyncHandler {
  type = 'rds';

  constructor(private readonly prisma: PrismaService) {}

  async up(cmd: CommandModel): Promise<void> {
    await this.prisma.todo.upsert({
      where: { pk_sk: { pk: cmd.pk, sk: cmd.sk } },
      create: { /* ... */ },
      update: { /* ... */ },
    });
  }

  async down(cmd: CommandModel): Promise<void> {
    // Optional: handle rollback
  }
}
```

## Group-based roles

`RolesGuard` checks direct roles from JWT `custom:roles` first, then roles from groups in `custom:groups` (tenant-scoped). Group → role mappings are **not** stored in the JWT; implement a resolver in your app.

**JWT example:**

```json
{
  "custom:roles": "[{\"tenant\":\"tenant-a\",\"role\":\"admin\"}]",
  "custom:groups": "[{\"tenant\":\"tenant-a\",\"groups\":[\"sales-team\"]}]"
}
```

**Resolver (one per app):**

```typescript
import {
  GroupRoleResolver,
  IGroupRoleResolver,
} from '@mbc-cqrs-serverless/core';

// Do not add @Injectable() — @GroupRoleResolver() already registers the provider.
@GroupRoleResolver()
export class AppGroupRoleResolver implements IGroupRoleResolver {
  async resolveRoles({ tenantCode, groupIds, claims }) {
    // Load roles from DynamoDB, RDS, config, etc.
    return ['viewer', 'reporter'];
  }
}
```

Register the class in your NestJS module `providers`. `AuthModule` is imported automatically via core `AppModule.forRoot()` and exports `GroupRoleResolverRegistry` globally for `@Auth()` / `RolesGuard`.

### Extending authorization

`RolesGuard` evaluates `tenantRoles` from the JWT (not `getUserRole()`). The protected `getUserRole()` method is **deprecated** and not called by the default guard. Subclasses should override `verifyRole` or `resolveGroupRoles` for custom logic.

### Explicit tenant selection (opt-in)

By default, `getUserContext()` gives the JWT `custom:tenant` priority over
`x-tenant-code`. To allow explicit selection of designated tenants, configure:

```bash
EXPLICIT_TENANT_SELECTION_CODES=common
```

This comma-separated setting is read at runtime, trims configuration entries,
ignores empty entries, and matches tenant codes case-insensitively. The default
is empty, so existing applications keep their tenant resolution behavior.
For opted-in selection, header values and matching role/group tenant codes are
also trimmed. Values outside the opt-in list retain legacy normalization.
Add `*` to enable selection of all other nonempty tenant codes:

```bash
EXPLICIT_TENANT_SELECTION_CODES=common,*
```

For an opted-in header value, a nonempty direct `custom:roles` entry for that
tenant, or `system_admin` in any tenant/global entry, selects the header tenant
before the home tenant. `tenantRole`, `tenantRoles`, and `tenantGroupIds` then
refer to the selected tenant. Only its direct roles are included; global roles
such as `admin` are not inherited during explicit selection. A `system_admin`
entry from any scope is preserved in `tenantRoles` and takes priority in
`tenantRole`. Group roles are resolved for the selected tenant and its group IDs;
group membership alone does not qualify a caller to select an opted-in tenant.

For example, a home `admin` who is a `common` `user` remains a user when selecting
`common`; a home `user` who is a `common` `admin` receives the common admin role.
`RolesGuard` and services calling `getUserContext()` use the same selection.

A caller without a qualifying membership for a **named code** keeps their home
tenant, supporting older clients that always sent a default `common` header.
Named codes take precedence over `*`, regardless of configuration order.
Without a home tenant, an unauthorized named header produces no resolved tenant.
For a **wildcard-selected code**, an unauthorized request always produces no
resolved tenant; it never silently falls back to the home tenant. `RolesGuard`
denies unresolved access, including routes without role metadata. A literal `*`
header is rejected while the opt-in is enabled, even for a system administrator.
Missing or empty headers retain home selection. Header values outside the
opt-in list keep the existing behavior. This setting is independent of
`COMMON_TENANT_CODES` (legacy public header access) and `CROSS_TENANT_ROLES`;
application-specific guards and package-specific policies still apply. In
particular, the master package's optional access policy can independently reject
no-home access to a non-common tenant even if core accepts its explicit selection.

Deploy clients that omit `x-tenant-code` when no tenant is selected before enabling
this setting on the server. An opted-in header from an eligible caller is always
an explicit choice, including when their home tenant differs.

## Lambda Handler

`createHandler` returns the Lambda handler of the application, a `CoreHandler`:

```typescript
import { createHandler } from '@mbc-cqrs-serverless/core'

import { AppModule } from './app.module'

export const handler = createHandler({ rootModule: AppModule })
```

- **`handler.ready()`** returns a promise that resolves once the application has bootstrapped, and also when the application listens on a port outside Lambda. With `diagnosticLogPrivacy`, it rejects with a fixed error when bootstrap fails. Without it, a failed bootstrap still ends the process, as before.
- **`writeSwaggerFile`** (default `true`) writes the generated OpenAPI document to `swagger.json` in the working directory when `NODE_ENV` is `local`. Set it to `false` for an additional handler, such as an MCP-only function, so that it does not overwrite the application's `swagger.json`. Swagger UI is set up either way.

## Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `EXPLICIT_TENANT_SELECTION_CODES` | Named tenant codes and optional `*` allowing authorized header selection before JWT home tenant | Empty (disabled) |
| `DYNAMODB_ENDPOINT` | DynamoDB endpoint URL | AWS default |
| `DYNAMODB_REGION` | DynamoDB region | AWS default |
| `SFN_ENDPOINT` | Step Functions endpoint | AWS default |
| `SFN_REGION` | Step Functions region | AWS default |
| `SNS_ENDPOINT` | SNS endpoint | AWS default |
| `SQS_ENDPOINT` | SQS endpoint | AWS default |
| `COGNITO_ENDPOINT` | Cognito endpoint | AWS default |
| `COGNITO_REGION` | Cognito region | AWS default |

## Related Packages

| Package | Description |
|---------|-------------|
| [@mbc-cqrs-serverless/cli](https://www.npmjs.com/package/@mbc-cqrs-serverless/cli) | CLI for project scaffolding |
| [@mbc-cqrs-serverless/sequence](https://www.npmjs.com/package/@mbc-cqrs-serverless/sequence) | Sequence number generation |
| [@mbc-cqrs-serverless/task](https://www.npmjs.com/package/@mbc-cqrs-serverless/task) | Async task processing |
| [@mbc-cqrs-serverless/master](https://www.npmjs.com/package/@mbc-cqrs-serverless/master) | Master data management |
| [@mbc-cqrs-serverless/tenant](https://www.npmjs.com/package/@mbc-cqrs-serverless/tenant) | Multi-tenancy support |
| [@mbc-cqrs-serverless/import](https://www.npmjs.com/package/@mbc-cqrs-serverless/import) | Data import utilities |
| [@mbc-cqrs-serverless/ui-setting](https://www.npmjs.com/package/@mbc-cqrs-serverless/ui-setting) | UI configuration |
| [@mbc-cqrs-serverless/mcp](https://www.npmjs.com/package/@mbc-cqrs-serverless/mcp) | Embedded MCP endpoint (experimental) |

## Documentation

Full documentation is available at [https://mbc-cqrs-serverless.mbc-net.com/](https://mbc-cqrs-serverless.mbc-net.com/)

- [Getting Started](https://mbc-cqrs-serverless.mbc-net.com/docs/introduction)
- [Build a Todo App Tutorial](https://mbc-cqrs-serverless.mbc-net.com/docs/build-todo-app)
- [Architecture Guide](https://mbc-cqrs-serverless.mbc-net.com/docs/architecture-overview)
- [API Reference](https://mbc-cqrs-serverless.mbc-net.com/docs/command-service)

## License

Copyright © 2024-2025, Murakami Business Consulting, Inc. [https://www.mbc-net.com/](https://www.mbc-net.com/)

This project is under the [MIT License](../../LICENSE.txt).
