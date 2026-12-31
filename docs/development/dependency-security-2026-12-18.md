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

The CI/CD Unit Test job runs twenty-one distinct dependency check scripts. Workspace, simulator and example checks run on Node.js 22 and 24. The main CLI application template checks run on Node.js 22 against its own lockfile in a temporary directory.

The simulator smoke tests passed on Node.js 22 as well as Node.js 24. In the isolated root checkout after the final fast-uri update, the pinned DynamoDB Local distribution used by CI supported the core and task native E2E suites. All 45 tests passed. The legacy Serverless E2E recipe uses fixed port 3000, which was already bound by an existing Docker workload.

## Pending work

- The main CLI application template still needs a reproducible generated-project baseline. A direct clean install of the raw template was rejected by npm 11 because of a picomatch lock mismatch. The Node.js 22 npm installation completed, but the raw template build returned 14 TypeScript errors, including missing `@mbc-cqrs-serverless/core` declarations. The CLI normally sets the framework version during project generation.
- Remaining advisories in the two locked examples, the AppSync event client, the CLI infrastructure template, and remaining advisories in the audited lockfiles require further investigation. The template infrastructure lockfile already present in the working directory is untracked and was kept outside the changes.
- The counts are npm audit package entries, including transitive effects. They are separate from the 529 open GitHub alert rows recorded at the start. GitHub alert closure has not been verified against a published branch.


| Tracked lockfile | Initial affected package entries | Latest verified entries |
| --- | ---: | ---: |
| Root workspace | 151 | 126 |
| CLI AppSync simulator | 29 | 13 |
| Core AppSync simulator | 35 | 16 |
| CLI Cognito Local simulator | 9 | 4 |
| Core Cognito Local simulator | 19 | 7 |
| Main CLI application template | 146 | 117 |
| Master example | 14 | 5 |
| Sequence example | 14 | 5 |

The root baseline in this table is the paired audit immediately before the root semver update. The earlier discovery scan returned 150. Other baselines are from the discovery scans.

## 9. proxy-addr in the simulators and examples

Express uses proxy-addr for `request.ip` and `request.ips`. The consumers are Amplify AppSync Simulator, Cognito Local, and Nest's Express adapter in the master and sequence examples.

- Added an HTTP check for client address handling with the default configuration and with a trusted loopback proxy. It passed in all six projects on 2.0.7 before updating.
- Updated only proxy-addr to 2.0.8 in the six lockfiles. The HTTP check passed on Node.js 22 and 24, as did the AppSync checks. The Cognito patch and JWT checks passed on Node.js 24.
- Paired audits no longer list proxy-addr in any of these six projects. [GHSA-jqcg-44mw-7w3h](https://github.com/advisories/GHSA-jqcg-44mw-7w3h)
- Review identified that the test should resolve Express from its consumer to avoid picking up an unrelated hoisted copy after future updates. The corrected test passed in all six projects and re-review found no outstanding issues. CI runs the check on Node.js 22 and 24.

## 10. body-parser in the simulators and examples

AppSync parses GraphQL HTTP bodies through Express, Cognito Local directly parses the AWS JSON media type, and Nest's Express adapter uses body-parser for JSON and URL-encoded forms.

- Extended the CI HTTP regression test to check structured JSON parsing on all six projects and nested URL-encoded form parsing in the Nest examples. The checks passed with the original dependency versions.
- Updated the resolved parser to 1.20.9. The examples override the 1.x parser because Nest and Express pin 1.20.3. Lockfile changes include the parser and its required dependency subtree.
- The CI simulator and example commands passed on Node.js 22 and 24. Actual Express and direct consumer resolution both showed 1.20.9 where applicable. The six audits no longer list body-parser. [GHSA-27r3-jxmh-p828](https://github.com/advisories/GHSA-27r3-jxmh-p828)
- Review confirmed the consumer resolution, successful regression checks, and scope of the lock changes. No outstanding findings.

## 11. qs in the simulators and examples

Express uses qs for structured query strings, and body-parser uses it for extended URL-encoded forms.

- Added a CI HTTP check for a nested query key and repeated parameters. It passed with the original Express-resolved versions in all six projects.
- Added 6.x-only overrides to reach the fixed range without disturbing any future major versions. All six lockfiles resolve 6.17.2 and drop the duplicate nested record.
- The full simulator and example CI commands passed on Node.js 22 and 24. After scoping the overrides to 6.x per review, npm validated all six installations against the same lockfiles. No review findings remain.
- npm audit no longer lists qs in these projects. Remaining package entries were 20 and 26 for CLI and core AppSync, 4 and 13 for CLI and core Cognito Local, and 8 and 11 for the master and sequence examples.

## 12. cross-spawn in the AppSync simulators

Amplify CLI Core uses Execa to launch hook processes and other CLI subprocesses. Execa delegates to cross-spawn.

- Added checks through Amplify's Execa dependency for preserving a spaced argument and reporting a nonzero exit status. Both AppSync projects passed with 7.0.6.
- Updated only cross-spawn to 7.1.2 in both lockfiles. Clean installs and the complete AppSync regression checks passed on Node.js 22 and 24. CI runs the expanded checks.
- The paired audits omit cross-spawn and dropped from 20 to 19 and from 26 to 25. Re-review confirmed the actual Execa dependency and update scope with no findings. [GHSA-w3gc-668g-rf8f](https://github.com/advisories/GHSA-w3gc-668g-rf8f)
- The main CLI application template still has its own cross-spawn copies and needs a reproducible baseline before changing that tree.

## 13. js-yaml in the AppSync simulators and examples

Amplify's CloudFormation helper parses tagged YAML and writes templates. Nest Swagger uses js-yaml to serve OpenAPI YAML.

- Added checks for loading a CloudFormation reference and writing a separate YAML file, plus a Swagger YAML HTTP response in each example. The regression checks passed with the original 4.x versions.
- Updated only js-yaml in the four lockfiles, to 4.3.3. The examples use a 4.x-only override because Swagger pins 4.1.0.
- The paired audits omit js-yaml. AppSync package entry counts fell to 18 and 24, and the two example counts fell to 7 and 10.
- Review identified a round-trip test that could pass if writing was skipped. The corrected test uses a fresh output path and passed on Node.js 22 and 24. Re-review found no remaining issue. Both checks run in CI.

## 14. yaml in the core simulator projects

Amplify CLI Core and patch-package use yaml 2.x to read Yarn v2 lockfiles. These are compatibility paths in upstream tools. The simulator CI installs with npm.

- Added checks for the actual Amplify Yarn lockfile parser and the patch-package package resolver with a temporary Yarn fixture. Both passed before updating.
- Updated only yaml to 2.9.1 in the core AppSync and Cognito Local lockfiles. The full smoke checks passed on Node.js 22 and 24, and are part of CI.
- The paired audits omit yaml and show 23 affected package entries in core AppSync and 12 in core Cognito Local. Review confirmed the consumer paths and cleanup of the isolated fixture. No findings remain.

## 15. Moment in the root workspace and AppSync simulators

AppSync uses Moment and Moment Timezone in its VTL time utilities. The core development scheduler uses the same libraries through node-schedule and cron-parser.

- Added checks for AppSync's timezone-aware timestamp formatting and for the scheduler's next execution time in Asia/Tokyo through the dependency resolved from the core workspace. Both passed on 2.30.1.
- Updated only Moment to 2.31.0 in the three lockfiles. Both smoke checks passed on Node.js 22 and 24. The candidate also passed 11 workspace builds, 210 Jest suites and 45 native DynamoDB E2E tests.
- Paired audits omit Moment in all three lockfiles. Remaining entries are 145 in the root, 17 in CLI AppSync and 22 in core AppSync. The main CLI application template still has its own Moment copy.
- Review requested anchoring the scheduler resolution at the core manifest. The fixed check passed before and after, and re-review found no remaining issue. All checks are called by CI.

## 16. follow-redirects in the root workspace

Serverless Platform Client uses Axios, which uses follow-redirects in its Node.js HTTP adapter.

- Added a CI smoke test through the active Platform Client module. It checks that a redirect over loopback preserves the POST method and JSON body, and passed on 1.16.0.
- Updated only follow-redirects to 1.16.3. The same test passed from a clean install on Node.js 22 and 24. The paired root audit dropped from 145 to 144 entries and no longer lists follow-redirects.
- Independent review verified the consumer resolution, failure handling and scoped lockfile delta. No findings remain. The main CLI application template still has a separate follow-redirects copy.

## 17. Axios in the root workspace

Serverless Platform Client and the Nx client installed by Lerna use Axios for HTTP requests.

- Extended the CI HTTP regression to cover Nx, preserve normal JSON data across redirects, and check how the Platform Client reports an HTTP 422 response. The added coverage passed before updating.
- Updated Axios to 1.22.0. The lockfile also updates its required form-data to 4.0.7, adds the required nested hasown, and removes the obsolete proxy-from-env entry. An initial clean install identified the missing hasown entry. After restoring that required record and preserving unrelated entries, a clean install and an explicit installed-version check passed.
- The same regression passed on Node.js 22 and 24. All 11 workspaces built and all 210 Jest suites passed. Re-review confirmed real consumer resolution and scoped lockfile changes, with no findings.
- The root audit dropped from 144 to 142 affected package entries and no longer lists Axios or form-data. The main CLI application template still has separate copies.

## Verification after round 17

- Ran the CI dependency steps from clean installs under both Node.js 22 and 24. All nine checks passed, including the six independently installed simulator and example projects.
- The final root candidate passed all 11 workspace builds, 210 Jest suites and 45 native DynamoDB E2E tests. The legacy fixed-port Serverless E2E suite remains outside this run.
- Cumulative review confirmed the CI invocations, the real consumer paths, the lockfile scope and the closure of prior findings. No findings remain for the changes recorded through this round.
- The root audit still reports 142 affected package entries, including eight critical entries. Main CLI application template validation and the remaining candidates, including the separate root ws copies, remain open.

## 18. ws in the root workspace and main CLI application template

The local Serverless Offline WebSocket server uses ws 8.x. The local EventBridge plugin's MQTT WebSocket transport uses ws 7.x. Both are configured in the core and scaffolded local Serverless environments.

- Added a loopback test that connects the actual MQTT transport to the actual Serverless Offline WebSocket server, negotiates the MQTT subprotocol and round-trips a binary message. The check passed on the original installs.
- Updated only the two ws records in each lockfile, to 7.5.15 and 8.23.3. The root test passed on Node.js 22 and 24 and the template test passed on Node.js 22. The candidate root passed 11 builds and 210 Jest suites.
- CI tests the root on its existing Node.js matrix. It tests the template tooling on Node.js 22 by installing its own manifest and lockfile in a temporary directory, independently of the generated application build.
- The paired audits dropped from 142 to 141 in the root and from 146 to 145 in the template. Both omit ws. Review verified the actual dependency paths, lock scope and cleanup, with no findings. [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)

## 19. cross-spawn in the main CLI application template

Serverless uses child-process-ext 2.x to run local commands. Its Dashboard plugin also uses child-process-ext 3.x. Those copies select cross-spawn 6.x and 7.x respectively.

- Added a CI check for both actual subprocess wrappers, verifying a spaced argument and the propagation of a nonzero child exit. Both passed before updating.
- Updated only the cross-spawn records to 6.0.10 and 7.1.2. The same checks and the template WebSocket check passed from a clean install on Node.js 22.
- The template audit dropped from 145 to 144 and no longer lists cross-spawn. Independent review verified both consumer paths, test failure handling and the lockfile scope. No findings remain.

## 20. Moment in the main CLI application template

The scaffolded local Serverless scheduler resolves Moment through cron-parser and Moment Timezone, as in the core workspace.

- Reused the timezone-aware schedule check with dependency resolution anchored in the template manifest. The check passed before updating and after a clean install on Node.js 22.
- Updated only Moment to 2.31.0. The template audit dropped from 144 to 143 and no longer lists Moment. The check runs in the template CI step, and re-review found no issues.

## 21. follow-redirects in the main CLI application template

The scaffolded Serverless Platform Client uses the same Axios redirect path as the core workspace.

- Reused the loopback redirect and HTTP error checks through the template's dependency path. Both passed before updating and after a clean install with 1.16.3 on Node.js 22.
- Only the follow-redirects lock record changed. The template audit dropped from 143 to 142 and omits follow-redirects. CI runs the test with the template's own installed tree. Review found no issues.

## 22. Axios in the main CLI application template

The template's Serverless Platform Client uses Axios and its Supertest tooling uses form-data through Superagent.

- Reused the Serverless loopback HTTP check and added a Supertest multipart field assertion. Both passed before updating.
- Updated Axios to 1.22.0, form-data to 4.0.7 and its required hasown to 2.0.4, and removed the now-unused proxy-from-env entry. The same checks passed on Node.js 22 after a clean install and explicit version check.
- The template audit dropped from 142 to 140 and no longer lists Axios or form-data. CI covers both paths, and independent review found no issues.

## 23. Nx in the root workspace

Lerna uses Nx to discover workspace projects and run build targets. The shared Nx development tree also includes its HTTP client.

- Added a CI assertion that Nx discovers the core workspace and its build target. The new check and existing Nx HTTP regression passed on 22.6.1.
- Updated Nx to 22.7.12. Its new pins initially introduced vulnerable copies of Axios, brace-expansion and smol-toml. Added overrides scoped to Axios 1.x, brace-expansion 5.x and Nx's smol-toml. The clean install resolves Axios 1.22.0. Nx 22.7.12 also changes its own dotenv-expand dependency from 11.x to 12.x, the version already used separately by Nest configuration.
- The new Nx layout relocates its HTTP helper under dist. Updated the test to resolve relative to the Nx CLI, which works across both layouts. The graph and HTTP checks passed on Node.js 22 and 24, all 11 workspaces built, and all 210 Jest suites passed.
- Direct Nx advisories disappeared from the root audit without introducing new affected package nodes. Nx is still listed through minimatch. The audit remains at 141 affected package entries, with high severity entries down from 55 to 54. Review confirmed the test path and audit comparison, with no outstanding issues.

## 24. Terser in the root workspace and main CLI application template

The Nest CLI's Webpack path delegates minification to terser-webpack-plugin and its Terser dependency.

- Added a CI check that minifies a fixed program using the actual plugin dependency and verifies smaller output with equivalent behavior. Both projects passed before updating.
- Updated only the Terser lock records, to 5.51.4. The check passed from clean installs and the reviews found no issues.
- The audits omit Terser. The root and template counts fell to 140 and 139 respectively. CI runs the check against the root and the isolated template dependency trees.

## 25. Babel in the root workspace and main CLI application template

Jest uses Babel-Jest for JavaScript transformation and statement coverage instrumentation.

- Added a CI check through the real Jest configuration dependency chain. It instruments a fixed script, runs the transformed output and verifies that statements recorded execution. Both projects passed before updating.
- Updated Babel Core to 7.29.20 and its required parser, generator, helpers and mapping subtree. The template's Babel helpers advisory also cleared. Both checks passed on clean installs. The root built all 11 workspaces and passed all 210 Jest suites.
- Review requested anchoring Babel-Jest via Jest's configuration package. The revised test passed in both projects and there were no remaining findings. The audits omit Babel entries and report 139 affected entries in the root and 137 in the template.

## 26. Nest Common in the sequence example and main CLI application template

The example and template use Nest decorators, pipes and HTTP errors through the Express adapter.

- Added a CI fixture that starts Nest, verifies a typed query parameter on a normal request and verifies HTTP 400 for an invalid integer. The checks passed on the original installs. The master example already used 10.4.16 and also runs the check.
- Used 10.4.16 with its own tslib 2.8.1 instead of 10.4.22, which directly introduces vulnerable file-type 20.x. In the template, the first 10.4.16 candidate still conflicted with an optional file-type peer. The final lock uses an explicit Common pin and places the existing Serverless-only file-type 16.5.4 underneath its actual parent. Nest has no resolved file-type peer, and Serverless still resolves the same version as before.
- The clean installations and the same HTTP checks passed. The sequence audit fell from 10 to 9 and the template audit from 137 to 136. Both omit Nest Common. The existing Nest Core and Serverless file-type findings remain. Review of the revised lock, actual resolution and HTTP tests found no outstanding issues.

## Verification after round 26

- The final root lock passed a clean install, all 11 workspace builds, 210 Jest suites and 45 native DynamoDB E2E tests. The CI dependency commands passed on Node.js 22 and 24. Simulator dependencies were installed from each respective lockfile.
- Re-ran the CI sample step from clean installs on Node.js 22 and 24 and the isolated main CLI application template step on Node.js 22 with the final Nest lock changes. All passed.
- Cumulative review verified the actual dependency resolution paths, CI wiring and scoped lock changes. No findings remain in these changes.
- Direct Nx advisories cleared, but its minimatch-related audit entry remains. The root retains 139 affected package entries (eight critical), the main CLI application template retains 136, and the sequence example retains nine. The template dependency checks passed independently of its full generated application build. Additional same-major candidates remain open.

## 27. Formidable in the main CLI application template

Supertest's Superagent HTTP client uses Formidable when parsing multipart responses.

- Extended the template CI HTTP fixture with a multipart response and asserted the decoded text field. The test passed on 2.1.2 before updating.
- Updated Formidable to 2.1.5 and its required ID-generation subtree. The same CLI template tests passed on Node.js 22 after a clean install. Independent review found no issues.
- The template audit fell from 136 to 135 and no longer lists Formidable.

## 28. ip-address in the root workspace and CLI AppSync simulator

The SOCKS transport used by Lerna's registry tooling and Amplify CLI encodes IP addresses using ip-address. The MCP SDK's authorization rate limiter also uses it for IPv6 subnet keys.

- Added CI checks through the actual SOCKS and MCP dependency paths for normal IPv4/IPv6 byte encoding and subnet keying. The checks passed before updating and after clean installs on Node.js 22 and 24.
- Updated only ip-address to 10.7.7 in the two lockfiles. Root and CLI AppSync audits omit ip-address and show 138 and 16 affected package entries respectively. The core AppSync simulator's separate 9.x copy remains outside this update.
- Independent review confirmed the dependency paths and scope. No findings remain.

## 29. picomatch in the core simulators

The core AppSync simulator's Amplify helper uses globby and fast-glob. Its ts-node-dev watcher also uses anymatch and readdirp. Cognito Local's patch-package uses micromatch to find a Yarn workspace root.

- Added ordinary file inclusion/exclusion checks through the actual AppSync consumers and moved the Cognito Yarn fixture into a workspace member so resolution must search for the root lockfile. Unchanged dependency versions passed all checks.
- Updated only picomatch from 2.3.1 to 2.3.2 in both lockfiles. The expanded CI checks passed on Node.js 22 and 24 after clean installs, and review independently verified the installed version and reran both checks.
- The audits no longer list picomatch. Core AppSync fell from 22 to 21 entries and core Cognito Local from 12 to 11. No review findings remain.

## 30. minimatch in the core simulators

AppSync tooling uses minimatch through Jake's FileList and the glob dependency of ts-node-dev's cleanup. The core Cognito Local patch-package uses glob during temporary-file cleanup.

- Added CI checks for Jake file inclusion/exclusion, ordinary glob selection and cleanup limited to matching files. All passed on the original installs.
- Updated AppSync's 5.x and 3.x copies to 5.1.9 and 3.1.5, respectively, and Cognito's 3.x copy to 3.1.5. The first AppSync candidate left the older 3.x copy in place. Review and audit caught it, and the updated candidate passed all checks again on Node.js 22 and 24.
- Both audits omit minimatch. Core AppSync fell from 21 to 20 affected entries and core Cognito Local from 11 to 10. Re-review found no issues. The root workspace's separate minimatch copies remain.

## 31. path-to-regexp in the examples and core simulators

Express 4 uses its path-to-regexp 0.1 dependency to compile route parameters.

- Extended the actual Express fixture to verify two route parameters on a matched route and a 404 for an unmatched route. The checks passed on the existing versions.
- Scoped the override to 0.1 and updated only the corresponding Express copies from 0.1.12 to 0.1.13 in the two examples and two core simulators. The checks passed on Node.js 22 and 24.
- Audits omit path-to-regexp in all four projects. Counts are five in master, seven in sequence, 19 in core AppSync and nine in core Cognito. Independent review verified the actual versions and behavior. No findings remain.

## 32. bn.js in the core Cognito Local simulator

Cognito Local's AWS Encryption SDK uses bn.js 5.x for elliptic-curve operations and the separate 4.x copy through ASN.1 encoding.

- Added a test through the real AWS Crypto dependency path for P-256 compression/decompression and ASN.1 PEM encoding. It compares the recovered public coordinates with Node's cryptography API using a fixed test-only key. Both Cognito Local fixtures passed before updating.
- Updated only bn.js to 4.12.5 and 5.2.5 in the core Cognito Local lockfile. The complete regression passed on Node.js 22 and 24 after a clean install.
- The audit fell from nine to eight affected entries and omits bn.js. Independent review verified both installed versions and the cryptography fixture, with no remaining issues.

## 33. validator in the sequence example

Nest ValidationPipe uses class-validator, which delegates its URL validation to validator.

- Added ordinary accepted and rejected URL cases to the existing CI Nest fixture. Both passed before updating.
- Updated only validator from 13.15.20 to 13.15.35. The Nest regression passed from a clean install on Node.js 22 and 24. The sequence audit fell from seven to six entries and no longer lists validator.
- Independent review verified the actual consumer and installed version and found no issues.

## 34. Multer in the sequence example

The Nest Express adapter selects Multer for its file interceptor.

- Added a CI multipart upload through Nest's real FileInterceptor and checked the decoded filename and contents. The example passed on 2.0.2.
- Scoped the override to Multer 2.x and updated the sequence lock to 2.5.0. The clean installations and updated route check passed on Node.js 22 and 24. The master example's separately pinned 1.x copy was not changed.
- The sequence audit fell from six to five entries and no longer lists Multer. Review verified the consumer resolution, fixture and scope, with no remaining issues.

## 35. brace-expansion across the root, template and simulators

The affected copies are used through minimatch and glob by ESLint, scaffold tooling, AppSync's file lists and core Cognito's cleanup.

- Added CI checks for normal brace-pattern selection in ESLint and extended the simulator fixture. The template also covers the actual MBC CLI and Nest CLI glob paths, which exercise its 2.x and 5.x copies. These checks passed before updating.
- Updated the affected records within their existing branches to 1.1.21, 2.1.7 or 5.0.12. Clean installs and the matching regression checks passed. Review requested broader template coverage, which was added and passed on both baseline and candidate.
- All five audits omit brace-expansion and the revised diff has no review findings. Counts are 137 in the root, 134 in the main template, 15 in CLI AppSync, 18 in core AppSync and seven in core Cognito Local.

## 36. fast-uri in the main CLI application template

Nest CLI's Webpack schema-utils uses Ajv, which uses fast-uri to resolve schema references.

- Extended the CI Webpack dependency fixture with valid and invalid inputs using a relative schema reference. The original version passed.
- Updated only the fast-uri lock record from 3.1.2 to 3.1.9. Both schema validation and minification passed from a clean Node.js 22 install. Independent re-review found no issues.
- The template audit fell from 134 to 133 entries and no longer lists fast-uri.

## 37. Ajv 6 in the CLI application template and core AppSync

The Nest type checker and ESLint use Ajv for configuration validation. Core AppSync uses it to validate command input JSON.

- Extended the CI fixtures with accepted and rejected inputs through the Nest type checker, ESLint legacy and flat configurations, and the AppSync CLI input validator. Baseline and clean candidate checks passed.
- Updated the affected Ajv 6 copies to 6.15.0. Both audits omit Ajv. The CLI template fell from 133 to 132 entries and core AppSync fell from 18 to 17.
- Independent review requested direct coverage of ESLint's flat configuration validator. The test passed before and after the update, and re-review found no issues.

## 38. Underscore in the root workspace and CLI application template

The local EventBridge plugin filters events via JSONPath. JSONPath uses Underscore to deduplicate union results.

- Extended the existing CI smoke test to exercise positive and negative EventBridge filtering and a JSONPath union with repeated indices. Both environments passed on 1.13.6.
- Scoped the override to JSONPath and updated the single Underscore copy in each lockfile to 1.13.8. Both clean installations passed the same regression and independent review found no issues.
- The audits omit Underscore. The root count fell from 137 to 135 and the template count from 132 to 130.

## 39. baseline-browser-mapping in the root workspace and CLI application template

Jest invokes Babel, whose target resolution uses Browserslist and its Baseline mapping.

- Extended the CI Babel transform to resolve widely available browser targets and check its Chrome and Firefox outputs. The original root and template versions passed. Review moved assertions after the transform so the test also detects a skipped plugin callback.
- Updated only the mapping package in both lockfiles to 2.11.37. Clean installations passed the revised test. Both audits omit the package, falling from 135 to 134 in the root and from 130 to 129 in the template.
- Independent re-review found no issues.

## 40. Browserslist in the root workspace and CLI application template

Webpack and Babel use Browserslist to translate target queries into browser capability requirements.

- Added a Chrome target to the CI Nest Webpack fixture. It checks browser document and optional chaining support and closes the compiler. The Webpack and Babel fixtures passed on both original locks.
- Updated Browserslist 4.28.2 to 4.28.7 and the three browser data dependencies required by the new range. Both clean installations used 4.28.7 and passed both fixtures. Independent review found no issues.
- Both audits omit Browserslist. The root fell from 134 to 133 entries and the template fell from 129 to 128.

## 41. fflate in the root workspace

Nest's file validator uses file-type, which reads compressed ZIP metadata via the tokenizer and fflate.

- Added a CI fixture that recognizes DOCX from a DEFLATE-compressed content-types entry even when the declared MIME differs. The original version passed.
- Updated only the fflate lock record from 0.8.2 to 0.8.4. Both Node.js 22 and 24 clean installations passed the updated fixture.
- The root audit dropped from 133 to 132 entries and omits fflate. Review improved the MIME assertion and narrowed the candidate to one lock record. Re-review found no issues.

## 42. yauzl in core AppSync

Amplify CLI Core uses yauzl to extract local ZIP archives.

- Extended the two AppSync CI fixtures with a normal compressed ZIP and verified extraction of a nested JSON file and skipping metadata. Both baselines passed.
- Updated the core AppSync yauzl lock record from 3.2.0 to 3.3.0. The core fixture passed on Node.js 22 and 24. The audit dropped from 17 to 16 entries and omits yauzl.
- Independent review verified the actual Amplify consumer, fixture cleanup and lock scope, with no findings.

## 43. linkify-it in the root workspace and CLI application template

The local SES plugin uses MailParser for raw email. MailParser uses linkify-it to convert plain-text addresses and URLs to HTML links.

- Added a CI fixture through the SES plugin's actual dependency path. Both baselines rendered ordinary email and HTTPS links as expected.
- Updated linkify-it from 5.0.1 to 5.0.4 in both lockfiles. Limited the override to 5.x under MailParser after review. Both candidate installations passed the test and independent re-review found no issues.
- Both audits omit linkify-it. Root entries fell from 132 to 131 and template entries fell from 128 to 127.

## Verification through round 43

- The dependency-check commands ran locally on Node.js 22 and 24 through round 41. The round 42 AppSync and round 43 offline SES updates passed their CI fixtures separately.
- Eleven workspace builds and 45 native DynamoDB E2E tests passed. Jest reported 210 passing suites, 4,586 passing tests and 44 skipped tests. The npm test command exited with status 1 after reporting those results. The cause remains unresolved.
- Prettier and git diff checks passed. Independent review found no remaining issues in the changes through round 43.
- Audited tracked lockfiles contain 310 affected package entries, down from 417. The counts include transitive effects and repeated packages across lockfiles. Eight critical entries remain in the root and nine in the template.
- Further clean installs were blocked by filesystem ENOSPC. Remaining advisory fixes, the legacy Serverless E2E, a full generated application build, publication and Dependabot closure are pending.

## 44. postcss-selector-parser in the root workspace

Lerna uses npm Arborist, whose workspace query API parses selectors via @npmcli/query.

- Extended the CI Nx fixture with an Arborist workspace selector that finds core and returns an empty result for an absent workspace. The original version passed.
- Updated postcss-selector-parser from 7.1.1 to 7.2.1. Its former dependency cssesc had no other consumers and was removed. Clean installation and the workspace checks passed.
- The root audit dropped from 131 to 130 entries and omits the parser. Independent re-review found no remaining issues.

## 45. @hapi/content in the root workspace and CLI application template

Serverless Offline uses Hapi. Its request parser delegates to @hapi/subtext and @hapi/pez, which consume @hapi/content.

- Extended the existing CI HTTP fixture with a normal JSON request and multipart form submitted via Serverless Offline's Hapi dependency. Both baselines passed.
- Updated the one @hapi/content record in each lockfile to 6.0.3. Clean Node.js 22 installations passed the revised fixture. Both audits omit the package and independent review found no issues.

## 46. velocityjs 2 in the root workspace and CLI application template

The modern Serverless Offline HTTP handler renders mapping templates through velocityjs.

- Extended its CI HTTP fixture to exercise the actual mapping renderer with nested output, route substitution and preservation of numeric values. Both baselines passed.
- Updated the 2.x copy in both lockfiles to 2.1.7. Both clean installations passed the revised test. Review found no issues.
- Both audits now identify only the legacy 1.x copy in serverless-offline-lambda. No independently patched 1.x release was selected, and the package-level audit counts were unchanged.

## 47. @sigstore/core in the root workspace

The registry client used by Lerna resolves Sigstore. Its DSSE bundle builder uses @sigstore/core to encode the artifact before signing.

- Added a CI fixture that signs an ordinary attestation using a local Ed25519 key and verifies the signature independently with Node. The baseline passed.
- Updated only the @sigstore/core lock record to 3.2.1. The clean installation passed the fixture, the audit omits @sigstore/core, and the independent review found no issues.

## 48. @sigstore/verify in the root workspace

The registry client uses the Sigstore verifier for artifact signatures.

- Extended the CI fixture to verify a locally signed DSSE bundle with its trusted key and reject verification with a different key. The original version passed.
- Updated only @sigstore/verify to 3.1.1, which uses the already-updated @sigstore/core. Clean installation and the fixture passed. The root audit omits this package and independent review found no issues.

## 49. fast-xml-parser 5 in the AWS SDK dependency stacks

The S3 client deserializes REST XML through AWS SDK Core and XML Builder. The CLI AppSync simulator's DynamoDB client includes the same XML Builder dependency through SDK Core.

- Added CI tests for S3 listing deserialization with an in-memory response and for the simulator's SDK XML parser. Both preserve list order and decode XML entities. The revised tests passed on the original and updated installations.
- Scoped the updates to the AWS SDK consumers and upgraded fast-xml-parser 5 to 5.12.1. The release requires updated supporting libraries, including the transitive change of @nodable/entities from 2 to 3.
- The root and template audits now identify only the legacy 3.x parser supplied by s3rver. CLI AppSync no longer reports fast-xml-parser. Independent re-review found no issues.

## 50. shell-quote in the CLI application template

The template uses concurrently, which quotes additional arguments before passing them to local commands.

- Extended the CI process fixture to check concurrently's expansion of a spaced argument and a following argument. The baseline passed.
- Updated just the shell-quote record to 1.12.0 within the existing override range. A clean install passed the fixture. The template audit omits shell-quote and independent review found no issues.

## 51. diff in the CLI application template

ts-node's REPL uses diff to execute only the new portion of an incrementally compiled session.

- Added two ordinary REPL evaluations to the template process CI fixture. The second uses a typed declaration from the first. The baseline passed.
- Updated the template diff record to 4.0.4. The clean installation passed the revised fixture, the audit omits diff, and independent review found no issues.

## 52. semver in the CLI application template

Babel, ESLint's import rules, the local process toolchain and Serverless use separate semver 5, 6 and 7 copies.

- Extended the CI ESLint fixture to run the real inline type import merge and version gate. The ESLint, Babel, subprocess and HTTP fixtures passed before the update.
- Updated the five affected records within their existing branches to 5.7.3, 6.3.2 or 7.8.6. All four fixtures passed after a clean installation, the audit omits semver, and independent review found no issues.

## 53. adm-zip in the root workspace and CLI application template

Serverless Platform Client writes deployment-cache ZIP archives and extracts downloaded ones through adm-zip.

- Extended the actual HTTP fixture with a loopback cache upload that verifies the nested file and source map after extraction. The original version passed in both projects.
- Updated the affected pre-1.0 branch from 0.5.16 to 0.6.1 using a scoped Platform Client override. Updated clean installs passed the fixture, both audits omit adm-zip, and independent review found no issues.

## 54. Hono in the root workspace

The MCP SDK packages Hono for its optional Web Standard HTTP adapter. The current MBC server entry point uses stdio.

- Added an in-memory Hono route and actual MCP SDK initialization to the CI MCP fixture. The original lock passed.
- Updated only Hono from 4.12.25 to 4.13.16. Clean installation and the fixture passed. The root audit omits Hono and independent review found no issues.

## 55. Joi 17 in the root workspace and CLI application template

Serverless Step Functions uses Joi to validate state-machine configuration.

- Extended the CI fixture to check the actual plugin schema's defaults and its rejection of an unsupported logging level. Both original installations passed.
- Updated Joi 17.13.3 to 17.13.9, and reran both clean installs and fixtures. Review tightened the dependency resolution to each project's declaring manifest.
- Both audits now report only the old Joi 10/12 copies under the legacy Hapi stack. The package-level audit totals are unchanged. Independent re-review found no issues.

## 56. Pacote in the root workspace

Lerna and npm Arborist use Pacote to resolve and extract packages.

- Extended the workspace CI fixture to read a locally packed manifest and extract it through both actual consumers. The original copies passed.
- Updated the installed Pacote copies to 21.5.3, which npm deduplicates. Lerna's exact 21.0.1 pin required a scoped override. Required npm support dependencies also moved to the versions already used by Arborist's former Pacote copy.
- The clean installation passed the workspace, Sigstore and registry proxy fixtures. Any remaining Pacote audit entry is now inherited through npm-packlist. Independent review found no issues.

## 57. Sigstore in the root workspace

The package registry stack uses Sigstore to create signature verification policies.

- Extended the CI Sigstore fixture to verify normal certificate identity and issuer policy conversion, acceptance of the expected identity and rejection when the issuer is missing. The original version passed.
- Updated only Sigstore to 4.1.1, with dependency ranges satisfied by the installed versions. The updated fixture passed. The audit no longer lists the direct Sigstore advisory. The remaining entry is inherited through TUF and minimatch. Independent review found no issues.
- Changes to the dependency graph and npm's inherited entries raised the root total from 124 before rounds 56 and 57 to 126 after them. Root high-severity entries fell from 47 to 42 over those two rounds.

## Remaining advisory assessment after round 57

- Re-audited all eight tracked npm lockfiles. They contain 293 affected package entries, including inherited entries and repeated packages. Root and main template retain eight critical entries each.
- Matched the directly affected installed versions against all reported direct advisory ranges and npm's published stable versions. Across 174 installed paths and 35 distinct package names, the scan found no higher stable version in the installed major outside every applicable direct advisory range. A non-forced npm audit fix dry run on every lockfile proposed zero additions, removals or updates.
- The remaining findings include unsupported AWS SDK v2 and legacy local Serverless plugin dependencies, plus major-version changes such as NestJS Core and the master sample's Multer. The AWS SDK XML 5, Joi 17 and Velocity 2 updates removed the findings in those branches. The older copies remain affected.
- The dry runs and version scan establish the current-major patch and minor scope for these lockfiles. Changes to major versions, removal or replacement of legacy plugins, the untracked infrastructure lockfile, and confirmation of GitHub Dependabot closure are outside this verified scope.

## Final verification

- Ran the workflow's workspace, simulator and sample dependency checks on Node.js 22 and 24. The Node.js 22 CLI application template step exhausted disk space on its first attempt. After freeing temporary storage, reran that exact step successfully against the final template lockfile.
- Built all 11 workspace packages. The final Jest run completed with exit status 0 and reported 210 passing suites, 4,586 passing tests, 44 skipped tests and 19 passing snapshots. The earlier exit status 1 came from unawaited callbacks in the existing CLI start-action test, reproduced in the baseline log. Updated only that test to await the scheduled work, and reran with the Jest transform cache disabled after a disk-space error.
- All 45 native DynamoDB Local E2E tests passed. The full generated-project build and legacy fixed-port Serverless E2E were not part of this final run.
- Prettier passed for the changed CI workflow and dependency-check scripts. Git diff checks passed. Independent final review found no unresolved issues in the changes. This verification used local copies of the CI commands. The latest changes remain local and GitHub alert closure has not been verified.

## Simple Git and argument parser follow-up

- The workspace and CLI application template each include `serverless@3.40.0`, whose Dashboard plugin uses Simple Git to collect deployment metadata. Added a CI check that runs the plugin against a temporary Git repository and verifies the branch, remote URL, commit SHA and message, committer email, and service-relative path. AWS calls use fixture responses. Both original lockfiles passed after fresh Node.js 22 installs.
- A direct override to Simple Git 4.3.0 failed because Dashboard 7 calls the CommonJS export as a function. Both manifests now point the Dashboard override at the same local adapter, which re-exports the named factory. Simple Git 4.3.0 brings in argument parser 3.1.3 and pathspec 1.0.4. The three upstream packages retain their MIT licenses. The adapter works with lifecycle scripts disabled and is included in the CLI package's template files.
- Both updated Node.js 22 clean installs passed the Dashboard Git check and the existing Serverless HTTP check. The workspace also passed both checks after a Node.js 24 clean install. The CLI template tests passed all 25 cases. A CLI package dry run confirmed that both adapter files are included. The final diff and formatting checks passed, and the final review found no outstanding issues.
- The npm lockfile audit lists neither target package after the update. Critical package entries fell from eight to six in each audited project, with no new affected package entries. A separate audit control using the npm alias with Simple Git 3.36.0 confirmed that npm still attributes advisories to the upstream package. GitHub Dependabot closure requires the changes to reach the default branch.

## Generated NestJS application production audit

- Extended the existing Node.js 22 CI fixture that applies the CLI's NestJS dependency alignment and installs locally packed workspace packages. After the application build and Lambda checks, the fixture reinstalls from the generated lockfile with `npm ci --omit=dev`. It checks that the application and MBC Core resolve the same NestJS 11 installation, logs its version, and runs the production npm audit with the same High threshold as the workspace.
- The generated application's clean production install resolved `@nestjs/core@11.2.14`. The production audit reported zero vulnerabilities in this run. The tracked template lockfile still supports generating projects with older MBC Core versions, so its separate Dependabot finding is outside this verification.

## Hono Node server follow-up

- The MCP server entry point uses stdio. Its SDK also includes a Node HTTP transport backed by `@hono/node-server`. Added a loopback MCP initialization to the existing CI check and kept the existing Web Standard HTTP and schema tests. The expanded fixture passed with `1.19.14`.
- Scoped the override to the MCP SDK and updated the workspace lockfile to `@hono/node-server@2.1.13`. This version satisfies the SDK's declared range and retains the MIT license. The expanded fixture passed on Node.js 22 and 24 after a clean install.
- The production npm audit no longer reports `@hono/node-server`. Three Moderate entries remain for other packages, with zero High or Critical entries. All 283 MCP workspace tests passed with a writable npm cache, and the final diff review found no outstanding issues. The workspace override applies to this repository's installation.

## js-yaml at the workspace root and in the CLI application template

- The workspace pinned js-yaml to 4.3.2 through `overrides`, and the CLI application template declared `^4.3.2`. The production audit, which blocks CI, reported 4.3.2 as High for uncontrolled resource consumption, through `@nestjs/swagger`. [GHSA-2xrw-5p2q-h55j](https://github.com/advisories/GHSA-2xrw-5p2q-h55j)
- Updated the workspace override to 4.3.3 and the template declaration to `^4.3.3`, and changed only the js-yaml entries in both lockfiles. 4.3.3 has the same `argparse` dependency and retains the MIT license.
- A clean install resolved every js-yaml copy in the workspace to 4.3.3 without changing the lockfile. The workspace production audit reported zero vulnerabilities. The template production audit reported no High or Critical entries; four Moderate entries remain for other packages.
- Built all 11 workspace packages. Jest reported 210 passing suites, 4,598 passing tests and 44 skipped tests.
