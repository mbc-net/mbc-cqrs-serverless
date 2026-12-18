# NestJS 11 migration

The workspace moves Nest Common, Core, Platform Express and Testing to 11.2.14, with Swagger 11.4.8. The Nest 11 floor includes the fix for [CVE-2026-35515](https://github.com/advisories/GHSA-36xv-jgw5-4q75). The workspace keeps Node.js 22 and 24.

Express 5 uses the simple query parser by default. Core explicitly configures the extended parser to preserve nested and array query parameters. Swagger 11 requires the open-ended master attributes schema to declare its optional property and additional properties separately. Core pins Serverless Express 4.17.0 because 4.15.0 passes the raw request buffer through Express 5 without parsing it. The adapter regression verifies JSON POST and missing-route responses through the Nest application. Serverless Express 5 officially targets Node.js 24 and later. [NestJS migration guide](https://docs.nestjs.com/v11/migration-guide) · [Serverless Express migration guide](https://github.com/CodeGenieApp/serverless-express/blob/mainline/UPGRADE.md)

## Verification

- Ran 106 existing DI, HTTP, Swagger and serverless adapter tests against the installed Nest 10 baseline. The HTTP fixture also exercised count validation, an upload and nested query parsing.
- The Nest 11 workspace build passed for all 11 packages. The latest workspace Jest run passed 210 suites with 4,588 passing tests and 44 skipped. The native DynamoDB Local E2E run passed all 45 tests. On Node.js 22 the clean install, HTTP checks and 117 targeted Jest tests passed. The production audit reports zero high or critical entries and omits `@nestjs/core`.
- The generated-template CI check packs the local Core, CLI and Sequence builds on Node.js 22. It checks Prisma generation, application compilation, Nest HTTP behavior and API Gateway v2 cold-start handling. An isolated sample startup exposed runtime dependencies that Core previously inherited from the workspace. Core now declares its runtime AWS clients, Smithy utilities, RxJS and local Swagger formatting dependency.
- Both examples now use `CommandService.publishAsync` with invocation context. The sequence example uses the current sequence API with explicit settings and registers its dynamic module once. The examples compile and pass the HTTP smoke tests with the published 1.8.5 packages and with local Nest 11 packages.

## Published consumers

The committed template and example lockfiles resolve published MBC packages on Nest 10. The CLI installs the exact selected Core version and reads its dependency manifest from npm. When that Core uses Nest 11, the CLI aligns the template's Nest framework, Swagger, test and Express types and re-resolves affected lock entries. CLI tests cover both the Nest 10 and Nest 11 paths. The sample lockfiles can move to Nest 11 once the corresponding MBC packages are available from the registry.
