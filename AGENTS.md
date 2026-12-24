# Agent Instructions

For periodic test-value audits or test-case pruning, use the repository's
[test-audit skill](.agents/skills/test-audit/SKILL.md). Its audit workflow does
not change the test execution policy below.

## Test execution policy

- During normal development, debugging, refactoring, review, and local installation or local verification, run only the fast test tier: `npm run test:fast`.
- Do not run `npm test`, `npm run test:full`, `npm run test:integration`, `npm run test:release`, `npm run test:release:live`, or an equivalent command that executes integration/full tests during those workflows.
- Type checking, builds, architecture/evidence validators, and non-test installation or health checks may still be run when relevant. They do not authorize a broader test tier.
- Run the full/release test suite only as the immediate pre-publication gate for an actual npm or ClawHub package release.
- A local install is not a package release and must not trigger the full test suite.
- If full-suite evidence would otherwise be useful outside a release, report that it was skipped under this policy instead of running it.

## Coordinated package releases

- For each local coordinated release, start with `RUN="$(npm run --silent release:workspace)"` and save that path for resumption. Keep disposable checkouts, installs, npm caches and receipts in that run as described in [CONTRIBUTING.md](CONTRIBUTING.md#local-release-workspace). Keep rollback backups outside disposable directories.
- Every core release must also publish updated Pi and DeepSeek Harness connector packages. Update both exact core dependencies, lockfiles, connector versions/constants, generated Skills, and release notes; connector version numbers remain independent.
- Do not reuse a published connector version that pins an older core. Verify all candidate versions before publishing, publish core first, then Pi and DSH with their existing stable/prerelease dist-tags, and verify registry metadata plus clean-install artifacts for all three.
- A core-only publication is a partial release, not a completed coordinated release. Report channel failures separately and resume from registry evidence without republishing immutable versions. See [CONTRIBUTING.md](CONTRIBUTING.md#coordinated-package-releases).
- Always finish a verified local coordinated release with `npm run release:finish -- "$RUN"` from outside the run after the last installation and market check exits. Report the cleanup receipt or the specific blocker. Keep incomplete runs for recovery. Never republish, remove backups, or sweep older directories to work around a cleanup failure.

- Publishing a new prerelease connector still defaults to `next`. An explicitly reviewed DSH recommended release may separately be promoted to `latest` with a dist-tag-only operation; it remains an RC. This does not trigger a core/Pi release or relax publication gates. Preserve other tags and verify the existing artifact and exact core pin before and after promotion; see the DSH promotion procedure in CONTRIBUTING.md.
