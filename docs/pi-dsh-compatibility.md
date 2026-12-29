# Pi and DeepSeek Harness connector compatibility

## Compact Skill — core 0.16.35

Pi `0.1.0-poc.43` and DeepSeek Harness `0.1.0-rc.50` on npm `next` pin
core `0.16.35`. Both include the same short entry file and five on-demand
guides. Host versions and the semantic tool catalog remain unchanged.

## DSH Web 0.3.0-rc.5 — connector rc.49

[Connector `0.1.0-rc.49`](../connectors/deepseek-harness/README.md#compatibility)
on npm `next` adds Web `0.3.0-rc.5` and Cordis `4.2.1`. It pins core
`0.16.34`. Use Node.js `^24.22.3` or `>=26.13.1` for this Host. The eight
earlier Web entries remain supported under their existing conditions.

- Recovery checks the launcher-owned `SessionStore.flush` in
  `@deepseek-ai/dsh-session-store` on 0.3 and `@deepseek-ai/dsh-session` on
  earlier supported Hosts. The controller, query and store must match the
  launcher version. Existing Watch adoption still requires explicit authority.
- Session fingerprints distinguish `side` and `rewind` from ordinary and
  `subagent` sessions. A new child cannot inherit the parent's callback route.
- Fast tests exercise the published native tool registry, JSON batches and
  late Cordis activation with configured Watch adoption. They cover the old
  recovery layout with fixtures. They do not verify a live model round trip or
  cross-version delivery of an in-flight task.

On 2026-12-25, a local Web restart with the patched connector on Node.js
24.24.0 confirmed callback ownership and successful Watch reconciliation for
terminal, Desktop, Codex CLI and Claude Code. The initial Claude inventory
timed out and one history cleanup could not acquire the writer lock. A later
read-only inventory and repeated Watch checks passed with the original reader
configuration. No live task was sent.

## Claude Code 2.1.331 terminal controls — core 0.16.34

Pi `0.1.0-poc.42` and DeepSeek Harness `0.1.0-rc.48` on npm `next` pin core `0.16.34`. Both inherit [Claude terminal status and session-only model selection](./claude-cli-direct.md#claude-code-21331-terminal-controls). Host requirements are unchanged.

## Codex CLI 0.180.0 — core 0.16.33

Pi `0.1.0-poc.41` and DeepSeek Harness `0.1.0-rc.47` pin core `0.16.33` on npm `next`. Both inherit the [Codex CLI 0.180.0 terminal and shared backend changes](./codex-0.180.0-compatibility.md). Connector Host requirements and the separate DSH recommendation are unchanged.

## Claude Code 2.1.331 scheduled Bash completion — core 0.16.32

Pi `0.1.0-poc.40` and DeepSeek Harness `0.1.0-rc.46` on npm `next` pin core `0.16.32`. Both inherit the [managed terminal completion policy](./managed-task-result-delivery.md#completion-and-subsequent-messages) for background commands with an explicit wakeup. Host requirements and the recommended DSH version are unchanged.

## Codex CLI 0.177.3 — core 0.16.31

Pi `0.1.0-poc.39` and DeepSeek Harness `0.1.0-rc.45` pin core `0.16.31` on npm `next`. Both use the updated Codex terminal status reader and retain their existing Host requirements. [Verified operations and limitations](./codex-0.177.3-compatibility.md)

## Claude Code 2.1.331 managed paste and async completion — core 0.16.30

Pi `0.1.0-poc.38` and DeepSeek Harness `0.1.0-rc.44` pin core `0.16.30` on npm `next`. AKK can recover acceptance from Claude’s paste cache and deliver the main agent’s final reply after all its recorded asynchronous agents complete.

## Codex CLI 0.175.0 — core 0.16.29

Pi `0.1.0-poc.37` and DeepSeek Harness `0.1.0-rc.43` each pin core `0.16.29` on npm `next`. The core supplies Codex CLI 0.175.0 compatibility for both connectors. [Verified operations and limitations](./codex-0.175.0-compatibility.md)

## Claude Code 2.1.331 — core 0.16.28

Pi `0.1.0-poc.36` and DeepSeek Harness `0.1.0-rc.42` pin core `0.16.28` on npm `next`. Both connectors can verify an exact multiline paste and follow the accepted task using Claude's job inventory when its private timeline is absent. Their existing Host ranges still apply. [Claude 2.1.331 evidence and coverage](./evidence/claude-background-573.md)

## Claude background handoff — core 0.16.27

Pi `0.1.0-poc.35` and DeepSeek Harness `0.1.0-rc.41` pin core `0.16.27` on npm `next`. When an accepted Claude task moves to the background, AKK verifies the worker and original input before delivering its result to the initiating controller. Both connectors keep their existing Host ranges. [Claude handoff verification](./evidence/claude-background-handoff-570.md)

## Codex CLI 0.173.0 — core 0.16.26

Pi 0.1.0-poc.34 and DeepSeek Harness 0.1.0-rc.40 pin core 0.16.26 and use
their existing `next` channels. The CLI and shared backend compatibility changes
are supplied by that exact core. Both connectors retain their existing Host ranges.
[Codex CLI 0.173.0 checks and limits](./codex-0.173.0-compatibility.md)

## Claude managed Send recovery and Watch reminders — core 0.16.25

Pi 0.1.0-poc.33 and DeepSeek Harness 0.1.0-rc.39 pin core 0.16.25 on `next`.
AKK keeps observing the original Claude submission after a temporary read failure.
Input and permission reminders stay attached to that task across mid-turn additions.
The operator reported testing the patched core on DSH Web 0.2.2-rc.5. This change
adds no Host versions. [PR #560](https://github.com/scotthuang/agent-knock-knock/pull/560)

## Watching tasks entered directly in Claude Code — core 0.16.24

Pi 0.1.0-poc.32 and DeepSeek Harness 0.1.0-rc.38 pin core 0.16.24 on `next`.
This core release tracks the original user task across Claude's background task notifications.
Both connectors retain their existing Host version ranges.

## Desktop queue and explicit Status reads — core 0.16.23

Pi 0.1.0-poc.31 and DeepSeek Harness 0.1.0-rc.37 pin core 0.16.23 on `next`.
They include the updated Desktop queue and answer-display Skill. The Host
versions documented below retain their prior verification status.

## DSH 0.2.2-rc.5 / connector rc.36

Connector 0.1.0-rc.36 pins core 0.16.22 and adds exactly
`0.2.2-rc.5` to both the five DSH peer constraints and the runtime allowlist.
The launcher's anchor and runtime packages must still have the same version;
unknown and mixed package sets fail closed. It does not widen support to a
continuous range, rc.4, or future releases. Existing seven entries are retained.
No Store, profile revision, callback protocol, or permission policy changes.

Compared with the rc.3 SDK, the installed rc.5 Cordis, Agent, commands, tools,
Skill, native tool executor, system prompt and Session JS/declarations are
byte-identical. The LLM JS/declarations add the `CONTENT_REFUSED` error variant;
message creation and tool schemas are unchanged. Runtime helpers and optional
recovery APIs are still resolved from the real launcher's package tree.

The connector's SDK baseline and installed-smoke assertions now use rc.5.
Fast coverage includes exact Host acceptance, rejection of rc.5 with an rc.3
tools package, native tool argument/result preservation, callback routing,
and List/Watches separation. The acceptance regression fails on the original
allowlist. The connector has its own prerelease on npm `next`.

Not established by this adaptation: revalidation of the seven older Hosts,
dual Host coexistence, rollback of in-flight callbacks, external notification
receipt, or real agent Send/resume completion.


These are independently versioned controller connectors. Installing an AKK
core/OpenClaw release does not update an already installed connector. Select
the appropriate recommendation or an exact version. Neither connector update
requires a new core release.

## Codex Desktop build 29513 — core 0.16.22 / Pi poc.30 / DSH rc.35

Both connectors pin core 0.16.22 and ship its matching Skill on `next`.
A verified Desktop writer and native queue can offer Send even when the old
Desktop socket is unavailable. The receipt distinguishes queued work from a
verified execution turn. Approvals, answers and settings require a connection
that advertises those actions. See the [Desktop compatibility and validation
scope](codex-desktop-compatibility.md). Existing Pi and DSH Host ranges apply.

## Claude historical resume — core 0.16.21 / Pi poc.29 / DSH rc.34

Both connectors pin core 0.16.21 and its synchronized Skill. Claude terminal
resume allows live background shells when the exact foreground has completed.
See the [2.1.303 and tmux verification](evidence/claude-resume-540.md) and the
separate original DSH test in [PR #540](https://github.com/scotthuang/agent-knock-knock/pull/540).

## Codex 0.171.0 — core 0.16.20 / Pi poc.28 / DSH rc.33

Both connectors pin core 0.16.20 and its synchronized Skill. The
[Codex 0.171.0 review](codex-0.171.0-compatibility.md) records the app-server
contract comparison and tested terminal operations. Both prereleases use
`next` with the existing Host ranges.

## Custom Codex model labels — core 0.16.19 / Pi poc.27 / DSH rc.32

Both connectors pin core 0.16.19. Its terminal adapter recognizes custom model
labels in the Codex fullscreen input footer. Bridge fixtures cover tmux and
Herdr Send and native status preflight. The reporter’s third-party model
gateway was unavailable for a live retest. Both connectors use `next`.

## Codex 0.170.0 — core 0.16.18 / Pi poc.26 / DSH rc.31

Both connectors pin core **0.16.18** and its synchronized Skill. The
[Codex 0.170.0 review](codex-0.170.0-compatibility.md) adds reviewed terminal
profiles and fixes a version-dependent rejection of an otherwise valid
contextual Composer footer. Ordinary input readiness follows actual closed
frame evidence rather than a release allowlist. Identity, draft, approval and
uncertain-input checks remain mandatory. Host ranges and existing `latest`
recommendations are unchanged; both new prereleases use `next`.

## OpenClaw install-floor alignment — core 0.16.16 / Pi poc.24 / DSH rc.29

Both connectors pin **0.16.16** and its matching Skill. The core package's
OpenClaw install declaration is now `>=2026.5.12`; plugin API, Gateway and peer
floors remain at `2026.5.12`. See the [Linux evidence and installation boundaries](openclaw-operations.md#linux-headless-validation).
This metadata change retains the Codex 0.169.0 and managed Claude fixes; it adds
no Pi/DSH Host version, live model or channel-delivery claim. New prereleases
use `next`; the separately recommended DSH `latest` remains rc.24/core 0.16.12.

## Codex 0.169.0 — core 0.16.15 / Pi poc.23 / DSH rc.28

Both connectors pin core **0.16.15** and its synchronized Skill. This adds the
[Codex CLI 0.169.0 review](codex-0.169.0-compatibility.md), excluding attached
threads from main-CLI discovery and respecting native message presentation
metadata. The release retains #508, #512 and #518; connector Host ranges and
callback ownership/recovery contracts are unchanged. New connector prereleases
use `next`; DSH `latest` remains rc.24/core 0.16.12. Real CLI tests use local
callback receipts, not a live Pi/DSH model or external-channel delivery.

## Claude managed Send repair — core 0.16.14 / Pi poc.22 / DSH rc.27

The coordinated release contains PR #518's exact-PID foreground admission and
shared Composer frame/footer checks. Background shells alone do not make a
completed foreground turn busy; newer work, pending tools, identity failures,
drafts/stash and unknown overlays retain their existing input protections.
Both connectors pin **0.16.14**; an older connector/core does not gain this fix
from a newer source checkout. DSH rc.27 retains rc.26's #512 adaptation and
uses DSH **0.2.2-rc.3 / Cordis 4.1.0** as its SDK smoke baseline.

Validation distinguishes synthetic regression/SDK tests from the earlier
controller-reported live private overlay. The final public artifacts are not
installed into production by this release. The other six DSH versions, dual
Hosts, downgrade, lossless in-flight callback migration, real model consumption
and WeChat delivery are not newly verified. See PR #518 and the release's
verification record for actual commands and results.

## DSH 0.2.2-rc.3 adaptation — connector rc.26 / core 0.16.13

Connector **0.1.0-rc.26**, published on `next`, accepts the exact coherent DSH `0.2.2-rc.3` runtime and Cordis
`4.1.0`, without a version-risk exemption. Schemastery is aligned to `3.19.0`.
DSH now separates its tool registry from its executor: the connector still
registers ordinary tool definitions, while the Host owns executor selection.
The real-SDK fast witnesses mount `NativeToolExecutor`, pass raw JSON calls
through the batch API, and verify correlated results, validation failures,
exact Agent ownership and callback aliases. They do not inject into live users.
The installed launcher resolves both message/schema helpers and the durable
session recovery APIs. Existing compatibility entries are historical coverage;
this change does not claim that unlisted versions work.

Local acceptance used connector `0.1.0-rc.24.dsh022.20261113.1` and core
`0.16.12-dsh022.20261113.1` on DSH `0.2.2-rc.3`. The plugin was active after
restart; List/status worked and discovery returned one Codex plus five Claude
sessions. The user accepted that scope. These private local artifacts are not
published or distributed. The PR is rebased onto current main and retains its
published core `0.16.13` pin; that exact PR dependency combination has not been
reinstalled into the live Host.

The other six accepted DSH versions were not reinstalled with this adaptation.
Dual-Host operation, downgrade, lossless callbacks across Host versions, and a
real dispatch-to-final-callback lifecycle were not tested. Accepted version
entries are explicit declarations, not a continuous range or new live evidence.

The independent release publishes connector **0.1.0-rc.26** on `next`, with an
exact dependency on the existing public core **0.16.13**. No private development
core is needed, no core/Pi package is republished, and `latest` is not promoted.
The connector's canonical release gate covers type checking, fast tests and
packed artifacts; root fast/architecture checks and the isolated public
Host/core/connector List/Status smoke are recorded with the release. That smoke
uses the real native batch executor with synthetic discovery data and no model
or external channel. The published rc.25 artifact does not contain this adaptation.

## Current install channels — 2026-11-17

| Connector | Recommended install | Exact core dependency | Channel boundary |
| --- | --- | --- | --- |
| DeepSeek Harness | Bare package / `latest`: `0.1.0-rc.24` | `0.16.12` | Still RC; separate `next` rc.29 pins core 0.16.16 and retains DSH 0.2.2-rc.3 |
| Pi | `next`: `0.1.0-poc.24` | `0.16.16` | Unchanged; bare `latest` remains the old `0.1.0-poc.1` |

The DSH promotion changes only the default registry selection for new installs.
Existing installations, lockfiles and explicit pins are unchanged. The published
DSH rc.26 uses `0.2.2-rc.3` as its new SDK/isolated-smoke baseline; the older
supported sets retain only their historical coverage. Host `0.2.2-rc.1` remains outside the explicit range. The market index selects a separately pinned published connector and does not
resolve the npm default tag. See the [promotion procedure](../CONTRIBUTING.md#recommend-an-existing-dsh-connector-on-npm-latest).

The dated release records below describe channels and validation at that time,
not the current recommendation.

## Core 0.14.16 alignment — 2026-10-23

| Connector | Release (`next`) | Exact core dependency | Host scope |
| --- | --- | --- | --- |
| Pi | `0.1.0-poc.5` | `0.14.16` | Pi `1.2.0` and `0.84.4` |
| DeepSeek Harness | `0.1.0-rc.8` | `0.14.16` | Existing reviewed DSH/Cordis sets, including `0.2.1-rc.2` / `4.0.5` |

Both connectors inherit the bounded List candidate-folding fix and unchanged
exact Send/Watch identity rules. Core and both connectors now form one release
set; see [the release procedure](../CONTRIBUTING.md). The connectors remain
prereleases on `next`: installing without that tag may select an older `latest`.
Upgrading a standalone core does not change a connector's installed dependency.
This alignment adds no new Host compatibility claim or tclaude preview support.

## Core 0.14.15 alignment — 2026-10-21

| Connector | Version on `next` | Exact core dependency | Retained Host boundary |
| --- | --- | --- | --- |
| Pi | `0.1.0-poc.4` | `0.14.15` | Pi `1.2.0` and `0.84.4` |
| DeepSeek Harness | `0.1.0-rc.7` | `0.14.15` | DSH `0.2.1-rc.2` / Cordis `4.0.5`; earlier reviewed RC/alpha/legacy sets below |

This update aligns manifests, lockfiles, runtime version constants and
regression checks with the published core. Both connectors dynamically
register all **27 tools**, including `agent_knock_knock_watches`, and verify
the bundled canonical Skill against the actual runtime capability handshake.
The HostAdapter and handshake APIs remain compatible; this update does not
broaden the supported Host versions or change callback admission policy.

`/akk list` now returns discoverable conversations only. Use `/akk watches`
for the separate, paginated observation inventory (recent 24 hours by default;
older active or unresolved records remain visible). The core's lifecycle
maintenance removes eligible healthy completed observations after 48 hours,
while preserving unresolved records and deduplication receipts. Existing
absolute deadlines, Store locations and callback routes are not migrated.
The DSH-specific Store and Pi's existing Store configuration remain in effect.
Core `0.14.13` introduced Store writer protocol 10; an older writer cannot
continue writing that Store after activation. A downgrade requires a coherent
backup or a compatible writer, rather than only changing the connector version.

Validation uses the actual pinned core and real Host SDK dependencies in
isolated installations: typecheck, connector fast tests (Pi 30; DSH 40),
package/Skill parity, 27-tool registration and List/Watches command/schema
checks. Pi `1.2.0` also passed an isolated real RPC startup and `/akk`
registration check without a model task. Publication
repeats each connector's own release gate on clean synchronized `main`, followed
by a clean install of the public artifacts. The checks do not send tasks to
business sessions or external chat channels. Full live task/model-consumption
results below are dated historical evidence, not repeated claims for this
core-only update. Daily Host installations are not upgraded by publication.

## Historical verification

The following dated records describe the Host compatibility work behind the
retained support boundary. Their connector/core versions and test counts are
kept as recorded at the time.

## DSH 0.2.1-rc.2 compatibility — 2026-10-17

`@scotthuang/agent-knock-knock-deepseek-harness@0.1.0-rc.6` is an independent
**prerelease on npm `next`**, built against DSH `0.2.1-rc.2`, Cordis `4.0.5` and published
AKK core `0.14.8`. At verification time DSH npm `next` was `0.2.1-rc.2`, while
`latest` remained `0.2.0-rc.2`; neither is a stable release. The connector's
npm `latest` was `0.1.0-rc.1` at that release. Pi and core were unchanged.

The [official DSH release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-rc.2)
adds DeepSeek-V4.1-Flash-1017 support. Comparing its actual packages with the
previous RC and alpha shows that AKK's command, Skill, message-source,
Agent Inbox and ordinary tool contracts remain compatible. PTC cancellation
and tool-mode changes do not affect the interfaces used by this connector.
The update aligns exact peers, SDK dependencies, the runtime version check,
lockfile and core dependency; it does not bypass Host compatibility preflight.

| Verification | Result and evidence boundary |
| --- | --- |
| Current RC SDK | Typecheck, 39 fast tests and package/Skill checks passed. |
| Previous `0.2.0-rc.2` SDK / Cordis `4.0.4` | Final Store patch: isolated typecheck, 39 fast tests and actual coherent launcher/helper resolution passed. |
| Retained `0.1.5-rc.2` / Cordis `4.0.2` and preview `0.2.1-alpha.2` / Cordis `4.0.5-alpha.1` | Each passed typecheck, 39 fast tests and actual coherent launcher/helper resolution with the final product sources. Old Web/model acceptance was not repeated; `0.1.1-rc.2` and `0.1.2-alpha.1` retain historical policy only. |
| Actual `0.2.1-rc.2` launcher and native registries | Official peer preflight, coherent runtime resolution and registration of all 26 tools passed. |
| Native Agent loop and callback helper | Busy injection and idle followup were consumed by a deterministic local provider. Duplicate notifications retained one message/acceptance ID; collisions, disposed/replaced Agents and closed routes were rejected. |
| Approval and typed-question tool contracts | Real upstream ToolRuntime preserved decisions, exact identifiers and Unicode answers. The downstream coding-agent results in these checks were fixtures, not new live approval/question acceptance tests. |

A real account-backed Web task also passed: the DSH model called Send, the
dedicated Codex task completed, its callback was accepted once by the DSH
Inbox, and the DSH model consumed it and replied. This used Codex CLI
`0.162.1` with the already running backend `0.163.0`; neither that backend nor
other business sessions were restarted. No external chat delivery was tested.

The live check exposed a separate shared-Store hazard: another Host can claim
a native callback without the owning DSH profile. An isolated actual-core
reproduction confirmed this failure mode. The connector now defaults tools
and lifecycle workers to one stable DSH-specific Store. Explicit Store paths
are preserved, and old records are neither migrated nor replayed. Parallel
DSH Hosts/profiles still need distinct explicit Store paths; cross-Host
ownership filtering in core is outside this change.

The independent connector publication gate runs typecheck, `test:fast`, and
package/Skill checks on clean synchronized `main`, then publishes to `next`.
The root OpenClaw release suite is not this connector's publication gate.
Callback admission, model consumption and external-chat delivery remain separate facts. Old process-owned callback
routes are not transferred to a restarted Web Host.

## Upstream versions checked on 2026-10-14

| Controller | Upstream version | Release channel | Connector |
| --- | --- | --- | --- |
| Pi (`@earendil-works/pi-coding-agent`) | `1.2.0` | Stable, npm `latest`; published 2026-10-12 UTC | `@scotthuang/agent-knock-knock-pi@0.1.0-poc.3`, npm `next` |
| DeepSeek Harness (`@deepseek-ai/dsh`) | `0.2.0-rc.2` | Release candidate, npm `latest` and `next`; published 2026-09-29 UTC | `@scotthuang/agent-knock-knock-deepseek-harness@0.1.0-rc.5`, npm `next` |
| DeepSeek Harness | `0.2.1-alpha.2` | Alpha preview, npm `alpha`; published 2026-10-09 UTC | Separate preview validation; see the connector guide |

An npm `latest` tag does not make DSH a stable release. Neither connector is
promoted to a stable release by this update. Their existing `latest` tags stay
unchanged; select `next` or the exact connector version above.

Official upstream records:

- [Pi 1.2.0](https://github.com/earendil-works/pi/releases/tag/v1.2.0)
- [DSH 0.2.0-rc.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.0-rc.2)
- [DSH 0.2.1-alpha.2](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.2.1-alpha.2)

## Contract changes

The previous connector manifests pinned core `0.13.3`, while the current source
required a capability handshake introduced later. This update aligns the
installed dependency, lockfile, bundled Skill and registered tool catalog.
The previously published connector artifacts predated that handshake change;
the dependency mismatch was not evidence that those old published artifacts
already called the missing method.

Pi now uses the current tool execution context and supports its startup/busy
message semantics. Completion messages use `triggerTurn: true`; when the Host
is already starting or running, they use `deliverAs: "followUp"`. The
per-process Host Profile records the actual supported Pi version. Approval
confirmation covers exact conversation and Watch targets as well as the older
managed Turn/terminal targets, with explicit decision labels.

DSH 0.2 removed the catch-all `source.kind: "plugin"` type. AKK declares and
uses its own `agent-knock-knock` producer source. Its package peers and runtime
resolver cover reviewed coherent DSH package sets and their Cordis versions;
unknown or mixed DSH package versions still fail closed. Cordis compatibility
is declared through package peers. The native tool registry receives
the actual core schemas after the existing lossless projection and validation.

## Validation record

Validation used Node.js `24.18.0` on macOS, disposable Host profiles/stores and
an explicitly selected dedicated Codex CLI `0.162.1` connected to backend
`0.162.1`. Existing business sessions and the OpenClaw Gateway were not
restarted or used as test receivers.

| Check | Evidence scope |
| --- | --- |
| Root typecheck, architecture validator, fast tier and package dry-run | Passed; 2,982 fast tests. No core runtime logic changed. |
| Pi `1.2.0` | Connector typecheck, 29 fast tests and package checks; real CLI loading from an isolated packed install; real SDK extension/Agent loop with a deterministic local provider. |
| Pi `0.84.4` | Same packed connector loaded in a separate installation of the older real Host; `AKK ready` and `/akk` registration. This is not a repeated full old-version live task matrix. |
| DSH `0.2.0-rc.2` | Connector typecheck, 35 fast tests, package checks, official peer preflight and actual launcher resolver; real native Agent/ToolRuntime and connector mount. |
| DSH `0.2.1-alpha.2` | Separate coherent SDK typecheck/35 fast tests plus the actual alpha launcher resolver and official peer preflight without exemptions. No full alpha Web/model task acceptance claim. |
| DSH `0.1.5-rc.2` | Retained exact SDK dependency-tree typecheck and 35 fast tests with core `0.14.7`; not a new full Web acceptance run. |
| DSH `0.1.1-rc.2` / `0.1.2-alpha.1` | Historical accepted-version policy retained. Not revalidated as live Hosts in this release. |

Pi's real native loop verified idle, startup (`before_agent_start` held) and
active-generation callback consumption, duplicate admission without another
turn, and rejection of a superseded branch route. These checks use upstream
Host code and a deterministic provider, not a fake Extension API.
The real Pi SDK also sent tasks to the dedicated Codex target, read Status,
and consumed completion callbacks. Scripted decisions at Pi's confirmation
UI boundary allowed one command and rejected another; the allowed command
executed, while the rejected task settled as `interrupted` and its marker file
was absent. A native asynchronous question was answered through the exact
advertised interaction. This is not a manual Pi TUI/browser usability test.

DSH's real native tool registry called Send and Status against the dedicated
Codex target, then received and consumed the exact completion callback. A
harmless native command approval was allowed and its execution/result verified;
a native asynchronous question was answered through the advertised exact
interaction. A requested blocking question was unavailable in the target's
Default mode and is not counted as a passed blocking-question test. Idempotent
Send and completed-task recovery did not create another task or callback.
A separate real DSH Agent loop verified busy `inject` consumption, duplicate
admission without a second message, collision rejection, Agent disposal and
replacement with the same ID, and rejection after route closure.

The Host model providers in these loop tests were deterministic local test
providers; the controlled Codex tasks used the real installed CLI/backend and
model. This separates protocol/consumption evidence from claims about a
particular external Pi/DSH model provider or browser UI.

Reproducible repository checks:

```sh
npm run typecheck
npm run validate:architecture
npm run test:fast
npm pack --dry-run
npm --prefix connectors/pi run typecheck
npm --prefix connectors/pi run test:fast
npm --prefix connectors/pi run pack:check
npm --prefix connectors/deepseek-harness run typecheck
npm --prefix connectors/deepseek-harness run test:fast
npm --prefix connectors/deepseek-harness run pack:check
```

The canonical connector publication gate is each connector's
`npm run release:check -- --publish --confirm-version <exact-version>` on clean,
synchronized `main`. It rechecks typecheck, fast tests, packed Skill contents,
dependency/version parity and registry/tag absence immediately before publish.
The root OpenClaw/ClawHub release suite is not the release gate for these
independent packages; this update does not republish core or ClawHub.

## Acceptance and recovery boundaries

A connector callback acknowledgement means admission by the controller Host,
not successful model consumption or delivery to a person's chat channel.
This release does not add WeChat or other external-channel delivery.

Pi persists its callback inbox before acknowledging admission. Its supported
`sendMessage()` APIs return no transactional consumption receipt, so a crash
between dispatch and inbox bookkeeping retains a narrow at-least-once risk.
An old route does not silently migrate to a replacement Host process, session
or branch. DSH binds routes to the exact live Agent object; its accepted map
and route authority are process-local. A restarted Host does not inherit old
routes merely because it uses the same session identifier.

Only use approvals/questions advertised by the current coding target. Pi
requires its native interactive confirmation surface for approval/cancel;
headless contexts cannot bypass it. DSH does not add a native human approval
dialog: the controller must already have the user's explicit decision before
calling an approval tool. Neither connector grants blanket permission.

For installation, supported legacy versions and connector-specific limits,
see the [Pi guide](../connectors/pi/README.md) and
[DSH guide](../connectors/deepseek-harness/README.md).
