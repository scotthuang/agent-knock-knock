# Contributing

Thanks for taking the time to improve Agent Knock Knock.

## Development Setup

Use Node.js 22.19 or newer; Node.js 24 is recommended. Automatic pull-request CI is intentionally disabled during the current rapid-iteration phase, so pull requests must include the local verification results described below. The separately reviewed ClawHub publication workflow runs only by manual dispatch. The supported Node.js boundary remains part of release compatibility even though GitHub does not currently run a hosted matrix.

```bash
npm ci
npm run build
npm run test:fast
```

The fast tier is the only test tier for normal development, review, and local
installation, as required by [AGENTS.md](AGENTS.md). Do not run integration or
full suites merely to open a pull request. Full/release tests are reserved for
the immediate gate before an actual npm or ClawHub publication. See
[docs/testing.md](docs/testing.md) for the tier manifest and release workflow.

For local OpenClaw testing, link the plugin from this checkout:

```bash
openclaw plugins install --link .
openclaw plugins enable agent-knock-knock
openclaw gateway restart
```

## Checks

Before opening a pull request, run:

```bash
npm run typecheck
npm run test:fast
npm pack --dry-run
```

`npm run test:fast` includes the build and Skill consistency check. `npm test`
is an alias for `test:full` and belongs to release validation, not this
development loop. Build, type checking, architecture/evidence validators, and
non-test packaging checks do not authorize a broader test tier.

The pull request description is the verification record while hosted Actions
are disabled: include the local Node.js version, exact commands, pass counts,
and any intentionally skipped credentialed smoke. `package.json` currently has
no separate lint script, so use `git diff --check` as the whitespace/patch
format gate and report that fact explicitly.

Routine releases verify the current build-pinned OpenClaw host through
`npm run test:release`. Run the complete isolated host matrix periodically and
whenever a declared OpenClaw compatibility floor changes:

```bash
npm run compat:openclaw
```

The complete matrix derives the supported Host, Plugin API, and build versions
from `package.json`, then verifies the adjacent failing API boundary. It uses
only temporary OpenClaw state and does not make credentialed coding-agent
turns.

If your change touches logging, callbacks, or trace output, also review the output for secrets and local-only data. Trace output must not expose agent thinking text, raw callback payloads, gateway tokens, API keys, passwords, or proxy credentials.

## Coordinated package releases

Every core release includes fresh Pi and DeepSeek Harness connector releases,
even when their only runtime change is the core dependency. Both connectors
must pin the exact core version being released in their manifests and locks.
They keep independent version numbers: new stable connector publications use
`latest`, and new prerelease publications use `next`. A stable core release does
not automatically promote a prerelease DSH connector to `latest`. A separately
reviewed DSH recommendation may use the explicit tag-only procedure below;
the RC version remains an RC.

1. For a local release, create a [private workspace](#local-release-workspace)
   with `RUN="$(npm run --silent release:workspace)"` and retain the path.
   Check npm for all three candidate versions. Bump both connector versions and
   constants, align their exact core dependencies and lockfiles, update release
   notes, and run `npm run skill:sync`. Test against the candidate core tarball
   in isolation when it is not published yet; do not commit local file dependencies.
2. Immediately before publication run `npm run test:release`, type checking,
   architecture validation, and package-content checks. The release runner
   checks both connector dependencies against the core version, rejects reused
   npm versions with stale core pins, and runs both connector offline gates
   (`typecheck`, `test:fast`, `pack:check`) before the core release checks.
3. Merge the reviewed versioned source onto clean, synchronized `main`. Publish
   and verify the core first. Then publish each connector through its shared gate:

   ```bash
   npm --prefix connectors/pi run release:check -- --publish --confirm-version <pi-version>
   npm --prefix connectors/deepseek-harness run release:check -- --publish --confirm-version <dsh-version>
   ```

   These wrappers require unused npm versions and connector repository tags;
   create `pi-v<version>` and `deepseek-harness-v<version>` after publication,
   alongside the core `v<version>` tag/Release. Preserve the tested core tarball
   for the existing ClawHub publication workflow.
4. Read back each exact version, dist-tag and dependency from npm, download the
   published artifacts, and perform clean-install/tool-registration checks.
   Verify that connector installations resolve the new core, not merely that
   the connector's own version changed. Report ClawHub independently.
5. Verify the public DSH market entry with the official parser and search.
   Once all checks using the local workspace have exited, run
   `npm run release:finish -- "$RUN"` from the original checkout. Include the
   cleanup result in the release handoff.

An interrupted release can leave some versions published. The release preflight
allows an existing connector only when its registry dependency already matches
the candidate core, so the remaining checks can be rerun. This does not authorize
republishing it or prove its artifact matches: compare the existing tarball and
integrity before resuming only the missing publication. Network/authentication
errors are inconclusive, not proof that a version is free. Do not declare the
release complete while either connector remains on the previous core.

### Local release workspace

Use one generated directory per coordinated release. Reuse its path on
resumption. Keep the working repository, installed plugins, credentials and
rollback backups outside the disposable trees. Run the final check from the
original repository. It verifies local copies of the publication evidence and
automatically removes temporary outputs on success. The pre-publication tests
and individual npm publishes finish too early to do this safely.

```bash
# Before preparing the isolated build
RUN="$(npm run --silent release:workspace)" || exit 1
printf '%s\n' "$RUN"
# After the market check in step 5, optionally preview the exact paths
npm run release:finish -- "$RUN" --dry-run
npm run release:finish -- "$RUN"
```

Save the following evidence relative to `$RUN`. See
[`test/release-workspace.test.ts`](test/release-workspace.test.ts) for the
exact JSON fields. Use the real verifier outputs for each release.

| Retained evidence | Required checks |
| --- | --- |
| `artifacts/verification.json`, `artifacts/*.tgz`, `public/*.tgz` | Frozen and downloaded SHA-256 for core, Pi and DSH |
| `public/{core,pi,dsh}-verification.json`, `public/github-release-verification.json` | npm versions, tags, core pins, GitHub release commits and asset hashes |
| `public-<kind>-<suffix>/result.json` | Clean install and registration for each package, including core file counts and hashes |
| `clawhub-live-receipt/receipt.json` | Matching core upload accepted or verified. A pending scan is reported separately |
| `market-public-verification.json` | Public DSH default version, exact install spec, compatibility and real market search |

Use `core`, `pi` or `dsh` for `<kind>` and eight characters from `[a-z0-9_]`
for each random `<suffix>`. Cleanup verifies each installation's
`package.json` name before removing its `node_modules`.

| Temporary install directory | Package name |
| --- | --- |
| `public-<kind>-<suffix>/prefix` | `private-release-smoke` |
| `isolated-host-<kind>` | `release-host-dependency-cache` |
| `unpack-verified-<suffix>/<kind>` | `isolated-archive-load-probe` |

Point the isolated smoke installs at `$RUN/public-smoke-npm-cache` or
`$RUN/public-smoke-npm-cache-<kind>` with a per-command `--cache` option.
Only the `_cacache` subdirectory is disposable. For clean AKK Git checkouts
such as `$RUN/source`, cleanup also clears ignored `node_modules`, `dist` and
connector build outputs. Logs, lockfiles, source, archives and receipts stay
in place.

The command records removed paths in `$RUN/release-cleanup.json`. Repeating a
completed run leaves any new files alone. Missing evidence, a dirty checkout
or a symlink in a target path stops cleanup. Resolve the specific failure and
resume the same run. Keep the evidence if publication or cleanup is interrupted.

## Recommend an existing DSH connector on npm latest

Publication and recommendation are separate actions. The normal connector
publisher continues sending every new RC to `next`; it does not move `latest`
automatically. After an explicitly authorized maintainer review, an already
published and validated DSH RC may be selected as the default install through
`latest`. This is a dist-tag promotion, not a stable-version declaration or a
new package publication. It does not require new core/Pi packages.

1. Preserve the current official registry tags. Verify the exact target exists,
   is not deprecated, pins the expected published core, and has the same
   tarball integrity/SHA-256 and publication timestamp as the reviewed release.
   Its original release gates must already have passed. Recommendation does
   not broaden its supported DSH Host or peer ranges.
2. Immediately before writing, refresh the tags and target metadata. If the
   target is already `latest`, report already effective without writing. If
   any relevant state changed since review, stop rather than overwrite a
   parallel decision. Do not change the clean-tree, artifact or identity checks
   in the normal publication gate.
3. Change only the named connector's `latest` using the existing artifact:

   ```sh
   npm dist-tag add @scotthuang/agent-knock-knock-deepseek-harness@0.1.0-rc.24 latest --registry=https://registry.npmjs.org
   ```

   Do not run `npm publish`, move `next`, retag core/Pi, or rewrite the market
   index when it already pins the target. npm's CLI does not offer a multi-tag
   compare-and-swap transaction: the fresh precheck and independent readback
   are required. A failed/lost write response requires readback before any
   decision to retry; authorization/OTP failures are not bypassed.
4. Read the public registry again. Confirm the exact default version/core pin,
   unchanged other tags, unchanged original version metadata and downloaded
   archive, and verify bare-package resolution in isolation. Record the
   evidence and update the current install guidance. Do not run full/release
   suites merely for this metadata/documentation action; normal repository
   fast-tier policy applies.

On **2026-11-08**, the DSH connector recommendation is **0.1.0-rc.24** with exact
core **0.16.12**. Both `latest` and `next` point to rc.24 at this promotion;
future experiments may advance `next` independently. It is still an RC.
Existing installs, lockfiles and explicit old version pins do not upgrade
when a registry tag changes. DSH Host 0.2.2-rc.1 is outside rc.24's declared and
validated Host set; this promotion adds no compatibility claim for it.

## Native Lifecycle Live-Smoke Diagnostic

This optional diagnostic runs a fresh real-agent check in addition to the
deterministic suite. The runner uses existing authenticated coding-agent
processes and can incur API cost. It never launches, upgrades, restarts, kills,
or arbitrarily selects a process, and ordinary `npm test` never invokes it.
During the current rapid-iteration phase, npm and ClawHub publishing do not
require this diagnostic or consume its evidence.

Prepare one supported Codex pane and one supported Claude Code pane in tmux.
Both must be idle with an empty composer and have no active Turn, approval,
callback, dispatch, or lifecycle transition. Record each exact target, tmux
pane PID, and running agent version:

```bash
tmux list-panes -a -F '#{session_name}:#{window_index}.#{pane_index} #{pane_pid} #{pane_current_command}'
npm run build
node dist/src/cli.js list --terminal-debug
```

Each starting native thread `A` must already be persisted by its agent as an
exact same-workspace resume candidate. In particular, a newly launched Codex
composer with no completed native turn is not a safe origin: `/clear` can erase
its only identity before Codex writes a resumable thread row and rollout. Seed
that pane with one harmless native turn, wait until it is idle, and verify the
thread is listed before running the diagnostic. The diagnostic's internal New preflight
rechecks unique Session ownership and a fresh candidate token before `/clear`.
Do not type in either selected pane while the matrix is running: AKK's locks
serialize AKK operations, but they cannot fence direct human tmux input.

Keep the evidence outside the repository. The worktree must be clean because
the result is bound to `git rev-parse HEAD` and the current `package.json`
version. The runner also fingerprints its compiled JavaScript before and after
the matrix and fails closed if it changes. Run the complete matrix with both
explicit opt-ins:

```bash
AKK_RUN_LIVE_LIFECYCLE_SMOKE=1 npm run smoke:lifecycle -- \
  --confirm-live \
  --codex-target <session:window.pane> \
  --codex-expected-pane-pid <pane-pid> \
  --codex-expected-version <codex-version> \
  --claude-target <session:window.pane> \
  --claude-expected-pane-pid <pane-pid> \
  --claude-expected-version <claude-version> \
  --evidence </absolute/private/path/live-lifecycle-evidence.json>
```

Omit all three `--claude-*` arguments for a Codex-only diagnostic run, or all
three `--codex-*` arguments for a Claude-only run. Complete matrix evidence
still requires both agents.

The runner reports one of three outcomes:

- `passed`: the exact pane completed `A → new B → one Send in B → resume A`
  and finished idle on A with the same process and workspace.
- `failed`: a check failed with a proven outcome. Inspect the named pane and
  evidence before deciding whether to run again.
- `uncertain`: AKK cannot prove whether submitted terminal input completed.
  Do not rerun the lifecycle command. Inspect that exact pane, run
  `node dist/src/cli.js list --terminal-debug`, and recover manually with only
  the newly advertised exact action once the current native thread is known.

The persisted starting thread `A` may already have a managed AKK Session or
may be an unmanaged, verified native thread. Evidence records that distinction
explicitly.
For an unmanaged start, New has no source Session, creates `B` at binding
generation 1, and exact Resume materializes a new Session for `A` at generation
1. For a managed start, exact Resume returns to the same `A` Session and advances
its binding generation by exactly one. Neither lifecycle operation may create a
Turn in either path.

The JSON contains only allowlisted diagnostic facts and salted fingerprints. It
does not contain prompts, replies, transcripts, raw native/Session/Turn/
transition/binding IDs, callback payloads, or credentials. A non-passing run
still writes evidence for diagnosis, but it cannot pass local verification.

To validate passing evidence against the exact clean commit locally:

```bash
release_version="$(node -p "require('./package.json').version")"
release_commit="$(git rev-parse HEAD)"

npm run smoke:lifecycle:attest -- \
  --evidence </absolute/private/path/live-lifecycle-evidence.json> \
  --expected-version "${release_version}" \
  --expected-commit "${release_commit}" \
  --require-matrix \
  --max-age-hours 72
```

The verifier and attestation format remain available so a mandatory release
gate can be restored later without redesigning the lifecycle evidence model.

### Opt-in monitor fault injection

#93 adds a separate liveness check to the #88 diagnostic contract. Run it only
against a disposable, already managed Turn while the OpenClaw Gateway and its
AKK plugin service are running:

1. Start one real background Turn in an explicitly selected idle tmux pane and
   retain its `state_path` and `event_log_path` from the send result.
2. From that Turn's event log, read the latest
   `terminal_bridge_monitor_launch.pid`. Verify it is neither the tmux pane PID
   nor the Codex/Claude process PID, then terminate only that monitor process.
3. Do not invoke AKK `status`, `list`, or `reconcile-monitors`. Let the native
   Turn finish normally.
4. Within 30 seconds after durable completion, while the Store remains
   writable, require evidence for `terminal_bridge_monitor_exit_observed`, a
   `terminal_bridge_monitor_launch` whose reason is
   `unexpected_exit_recovery`, and the replacement
   `terminal_bridge_monitor_started`. The detached child and supervisor append
   their records independently, so do not require those diagnostic records to
   have a total ordering. Require exactly one
   `terminal_bridge_completion_detected`, exactly one
   `terminal_bridge_completion_claimed`, and one immutable `done` callback or
   outbox entry.
5. Verify the replacement kept the same Session, Turn, terminal binding ID and
   binding generation. A changed binding must fence the old monitor instead of
   completing the Turn.

This scenario deliberately kills only AKK's detached monitor. It does not
weaken the lifecycle runner's promise never to launch, restart, upgrade, or
kill a coding-agent process. Store-lock fault injection is deterministic in the
test suite: holding `.akk-writer.lock` beyond ten seconds must produce a
deferred diagnostic, resume after release, and never be reported as binding
supersession.

## Adding a Terminal Agent Adapter

- Implement the `TerminalAgentAdapter` interface defined in `src/terminal-agent-adapter.ts`, including process classification, screen parsing, declared capabilities, ordered approval keys, ordered cancellation keys, and any screen or durable completion detection.
- Add the complete adapter once to `productionTerminalAgentAdapters` in `src/terminal-agent-registry.ts`. Unsupported capabilities must stay disabled so the bridge fails closed.
- Keep tmux discovery, capture, and input in `TerminalControlProvider`; agent-specific prompt and completion parsing belongs in the adapter.
- Add adapter and bridge tests covering discovery, agent-aware IDs, status, send, cancel, approval revalidation and key order, monitoring, completion, and disabled capabilities. Keep legacy `terminal:tmux:<target>:<pid>` IDs working as Codex.

## Pull Requests

- Keep changes focused on one behavior or feature.
- Include tests for CLI behavior, protocol changes, callback delivery, or trace parsing.
- Update `README.md` or `CHANGELOG.md` when user-visible behavior changes.
- Do not commit `dist/`, `node_modules/`, runtime logs, local OpenClaw state, or `.env` files.
- Complete the pull request checklist and attach local typecheck, full test, package, and compatibility results. When hosted Actions are re-enabled, the Node.js 22 and 24 jobs become required again.

For installation and usage help, see [SUPPORT.md](SUPPORT.md).

## Security Reports

Do not report vulnerabilities through public issues. See `SECURITY.md`.
