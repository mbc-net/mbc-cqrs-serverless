# Dependency security remediation, 2026-12-18

## Baseline

- Repository: `mbc-net/mbc-cqrs-serverless`, `develop` at `e89ba16ab358307704c8be4e8a6aca983e179d9f`.
- GitHub returned 529 open Dependabot alerts. The count includes multiple manifests and separate advisories for the same dependency.
- npm audit reported 150 affected packages in the root workspace. Counts for the other tracked lockfiles were 14 each for the master and sequence examples, 146 for the CLI template, 29 and 9 for its AppSync and Cognito simulators, and 35 and 19 for the core test simulators.
- The pre-existing untracked CLI infrastructure lockfile was excluded from tracked-lockfile counts.

## 1. semver in the Cognito Local simulator projects

[GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6) affects both projects' locked `semver@7.6.3`. Both use it through `patch-package` for version parsing and through Cognito Local's `jsonwebtoken` for Node capability checks on asymmetric key validation.

- Before updating, added and ran `node scripts/check-cognito-local-dependencies.cjs <project-path>` against clean installs of both projects. Patch application, the patched error export, and RS256 token signing and verification passed.
- Ran `npm update semver --package-lock-only --ignore-scripts --no-audit` in isolated copies. Only the version, tarball URL, and integrity fields of the two semver records changed. Both now resolve to 7.8.6.
- After updating, repeated clean installs and the same smoke tests. Both passed. `npm ls semver` showed 7.8.6 for both consumers. npm audit dropped from 9 to 8 affected packages in the CLI simulator and from 19 to 18 in the core simulator. Both reports omit semver.
- Review checked the resolved dependency paths, registry integrity, production diff, test coverage for the two callers, and `git diff --check`. No findings in the update. Both pre-update and post-update checks emitted the existing patch filename warning for a patch labeled 3.23.2 applied to Cognito Local 3.23.3. The checks explicitly verified application.

## 2. semver in the AppSync simulator projects

Both projects use semver through Amplify CLI Core's CLI-range filtering and through the AWS CDK cloud assembly reader's schema version checks. AWS CDK also included its own copy in the published archive.

- Baseline and candidate passed `node scripts/check-appsync-simulator-dependencies.cjs <project-path>` in both projects. It verifies CLI-range filtering, assembly save/load and invalid version handling, and an authenticated `sendMessage` request against the simulator using its schema and VTL.
- Updated standalone semver to 7.8.6 and resolved the existing CDK override to `aws-cdk-lib@2.279.0`, which includes the fixed bundled dependencies. `npm ls semver` after clean installs showed 7.8.6 on every path in both projects, including the bundled copies.
- npm audit dropped from 29 to 24 affected packages in the CLI simulator and from 35 to 31 in the core simulator. Both reports omit semver. The AppSync entry points also passed a TypeScript no-emit check with the updated dependencies.
- The first review requested a real GraphQL request and resolution of CDK through Amplify CLI Core. Re-review requested cleanup on partial startup. Added those checks and a shutdown deadline, repeated both baseline and candidate tests, and closed the review findings.

## 3. ws in the AppSync simulator projects

AppSync's realtime subscription endpoint creates its server with ws. Extended the AppSync smoke test to negotiate the authenticated `graphql-ws` connection and verify a ping/pong round trip. Both projects passed with their existing ws versions (8.21.0 and 8.18.0).

- `npm update ws --package-lock-only --ignore-scripts --no-audit` updated the single ws record in each project to 8.23.3. Both clean installs passed the same checks.
- Both npm audits omit ws. The affected package counts dropped from 24 to 23 and 31 to 30, respectively. [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)
- Review confirmed both realtime server modules resolve the updated ws and verified connection failure handling and cleanup. No findings.

## 4. cross-spawn in the Cognito Local simulator projects

The Cognito Local projects use cross-spawn through patch-package's subprocess runner for patch generation. Added checks against the real runner for preserving an argument containing spaces and propagating a child process failure. Both projects passed before updating.

- `npm update cross-spawn --package-lock-only --ignore-scripts --no-audit` changed only the version, URL and integrity of cross-spawn, from 7.0.6 to 7.1.2. Both projects passed the same checks from fresh installs, including the patch application and JWT tests.
- Audits omit cross-spawn. The affected package counts dropped from 8 to 7 and 18 to 17, respectively. [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)
- Review independently verified resolution through patch-package and ran the subprocess checks. No findings. The tests ran on macOS and did not exercise Windows shell execution.

## Root workspace baseline recovery

- The root build passed. The initial full run after building returned 208 passing suites and two failing suites.
- The MCP skills suite passed (70 tests) when npm used a writable cache. The diagnostic alarm suite reproduced two failures on its own. Its `ConfigService.set` call wrote to the process environment and affected subsequent cases.
- Isolated the diagnostic fixture's environment for each case and restored it afterward. Review identified a dependency on inherited SNS variables, which was removed from the fixture copy. All 10 cases passed with both caller variables set. Re-review found no remaining issues.
- A clean install and build with the original root dependency versions and the isolated test fixture passed all 210 suites (4,586 tests passed, 44 skipped).

## 5. semver in the root workspace

The 5.x and 6.x branches are used by older subprocess tooling, JWT verification, Babel and ESLint. The 7.x branch is used by Lerna/Nx, Jest tooling, Nest's build tooling, and Serverless and its helpers. Lerna 9.0.7 declares an exact 7.7.2 dependency, and no examined Lerna 9 release changes that pin.

- Added `node scripts/check-workspace-semver-consumers.cjs <workspace-path>` to verify Lerna package discovery and the version command's prerelease parsing, release increment and range evaluation. The check passed with the original tree.
- Added same-major overrides for 5.7.3, 6.3.2 and 7.8.6. The lockfile diff is limited to semver records. The 7.x override supersedes Lerna's exact pin. A fresh `npm ci --ignore-scripts` validated the resulting tree.
- The same check passed after updating. The build passed in all 11 workspaces, the ESLint configuration loaded, the Serverless CLI printed its version, and all 210 Jest suites passed (4,586 tests passed, 44 skipped).
- Paired lockfile audits reported 151 and 150 affected packages. The only disappearing package was semver. [GHSA-rfgr-cjwv-66j6](https://github.com/advisories/GHSA-rfgr-cjwv-66j6)
- The reviewer requested preserving manifest ordering and exercising Lerna release version calculations. Both points were addressed and re-reviewed with no findings.

## 6. Handlebars in the root workspace

Handlebars renders the Jest configuration in ts-jest and release notes through Lerna's conventional-changelog writer.

- Added `node scripts/check-workspace-handlebars-consumers.cjs <workspace-path>`. It runs the ts-jest configuration generator in a temporary directory and renders a release note through Lerna's actual writer dependency. Both operations passed on 4.7.9.
- Updated Handlebars to 4.7.10. The lockfile difference is restricted to that package record. Both operations passed after a fresh install, and the build and all 210 Jest suites passed.
- The paired audit count fell from 150 to 149 affected packages, and the Handlebars entry disappeared. [GHSA-xw65-4hp5-5hc7](https://github.com/advisories/GHSA-xw65-4hp5-5hc7), [GHSA-8r5x-fm3f-whwj](https://github.com/advisories/GHSA-8r5x-fm3f-whwj), [GHSA-p8wg-vrv2-v86f](https://github.com/advisories/GHSA-p8wg-vrv2-v86f)
- Cumulative review requested resolving the writer through Lerna's consumer chain. The adjusted pre- and post-update smoke checks passed. No outstanding findings in the update.

## 7. JSONata in the root workspace

Serverless Step Functions uses `asl-validator` when definition validation is enabled. The validator uses JSONata to parse expressions. The smoke test covers that optional validation path independently of the existing simulator configuration.

- Added `node scripts/check-step-functions-definition.cjs <workspace-path>` to verify that the validator accepts a valid expression and reports the expected category for an incomplete expression. Both checks passed with JSONata 2.1.0.
- Updated the JSONata lock record to 2.3.3. Both checks passed after a clean install. All 11 workspaces built, and all 210 Jest suites passed.
- The paired audit count fell from 149 to 148 affected packages, and the JSONata entry disappeared. [GHSA-86vw-mfpg-wwv9](https://github.com/advisories/GHSA-86vw-mfpg-wwv9)
- Review confirmed the validator is resolved through the Serverless plugin, the test passes before and after, and the lock diff is confined to JSONata. No findings.

## 8. fast-uri in the root workspace

The MCP SDK's default JSON Schema validator uses Ajv, which delegates URI handling to fast-uri.

- Added `node scripts/check-mcp-schema-references.cjs <workspace-path>` to verify that the SDK resolves a relative schema reference and accepts and rejects the appropriate inputs. The check passed on 3.1.8.
- Updated the root override and lock record to 3.1.9. A fresh install, the same smoke test, all 11 builds and all 210 Jest suites passed.
- The paired audit count fell from 148 to 146 affected packages. The fast-uri entry and its resulting Ajv entry disappeared. [GHSA-w74x-v6f9-j3xg](https://github.com/advisories/GHSA-w74x-v6f9-j3xg)
- Review confirmed that the actual SDK consumer resolves 3.1.9 and verified the update scope. No outstanding findings.

## Additional integration verification

The CI/CD Unit Test job runs all six dependency check scripts as required steps on Node.js 22 and 24. It installs the four simulator projects from their own lockfiles before running their checks.

The simulator smoke tests passed on Node.js 22 as well as Node.js 24. In the isolated root checkout after the final fast-uri update, the pinned DynamoDB Local distribution used by CI supported the core and task native E2E suites. All 45 tests passed. The legacy Serverless E2E recipe uses fixed port 3000, which was already bound by an existing Docker workload.

## Pending work

- The main CLI application template still needs a reproducible generated-project baseline. A direct clean install of the raw template was rejected by npm 11 because of a picomatch lock mismatch. The Node.js 22 npm installation completed, but the raw template build returned 14 TypeScript errors, including missing `@mbc-cqrs-serverless/core` declarations. The CLI normally sets the framework version during project generation.
- The two locked examples, the AppSync event client, the CLI infrastructure template, and remaining advisories in the audited lockfiles require further investigation. The template infrastructure lockfile already present in the working directory is untracked and was kept outside the changes.
- The counts are npm audit package entries, including transitive effects. They are separate from the 529 open GitHub alert rows recorded at the start. GitHub alert closure has not been verified against a published branch.


| Tracked lockfile | Initial affected package entries | Latest verified entries |
| --- | ---: | ---: |
| Root workspace | 151 | 146 |
| CLI AppSync simulator | 29 | 23 |
| Core AppSync simulator | 35 | 30 |
| CLI Cognito Local simulator | 9 | 7 |
| Core Cognito Local simulator | 19 | 17 |
| Main CLI application template | 146 | 146 |
| Master example | 14 | 14 |
| Sequence example | 14 | 14 |

The root baseline in this table is the paired audit immediately before the root semver update. The earlier discovery scan returned 150. Other baselines are from the discovery scans.
