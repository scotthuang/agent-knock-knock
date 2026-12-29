# Terminal selection and physical input

These are AKK's internal safety checks. Do not perform probes, clear a draft or press keys yourself.

## Pick the scope

On first attach, the target terminal must be explicitly named by the user; never guess which already-running pane should receive the task.

- In terminal diagnostics, use `terminals[]`, `managed.current_turn` and any watches for context. The exact `native_thread_id` identifies a native context. A `session_id` pins that context. Keep the `turn_id` for follow-up and `respond` only to `waiting_for_openclaw`.
- Copy `session_exact` for an existing managed Session, `terminal_follow_current` for a fresh user-directed handoff to the current context on that terminal. A binding change invalidates a cached choice. Never silently change a failed managed Claude Send into physical input.
- For an explicitly selected physical action use only its fresh arguments. AKK verifies the exact live physical terminal/process and a scanned, non-blocked approval state. A questionnaire, editor, menu, or read-only viewer owning input blocks typing. A working or stale management record alone cannot prove input ownership. Neither a shared project nor an old terminal ID proves identity.

## Composer handling

Codex and Claude Code `terminal_user_explicit` policies differ. Read `terminal_user_explicit_composer_policy=per_agent` and `terminal_user_explicit_composer_policies`. The old Codex-named field is a v28 compatibility alias only.

- Codex `replace_current_composer_and_submit` replaces the current draft with `C-u`. Warn about draft loss before choosing physical input. An unreviewed frontend requires a recognized styled Composer before clearing and a fresh empty styled Composer before task text.
- Claude `require_empty_composer_and_submit` requires an empty recognized main Composer, a known native footer, and no running or unproven foreground turn. Background shells alone do not block it. Claude Code refuses an existing stashed draft before input. When checking for a hidden stash, restored content stops task submission and remains for the user.
- On a successful preparation AKK injects the request, waits through the paste window and dispatches Enter exactly once. If input may have occurred, do not retry. A failed Watch attachment cannot revoke a successful Send.

Claude physical-input preparation finishes before task text or Enter. A visible `› stashed` indicator refuses the attempt before any terminal input. When no stash is shown, AKK rechecks the empty main Composer and uses `C-s` once to restore any hidden stash. If content appears, it stops and leaves that content in the input box for the user; it does not re-stash or delete it. If the probe or final empty check is uncertain, it stops without task text or Enter and does not retry the key. This replaces the former sentinel transaction: no new marker is written and no editing keys delete a draft. There is no Composer observation or cleanup after task text or Enter. Ordinary managed Sends, Codex clearing and independent Watch monitoring are unchanged. This is refusal with manual recovery, not a guarantee of protecting drafts against simultaneous human input; avoid typing in the pane during an attempt. Screen capture and key delivery are not an atomic keyboard lock. A transport acknowledgement cannot prove that Claude processed `Ctrl+S`; ignored keys or cropped native indicators can leave stash occupancy unproven. AKK does not overwrite that unknown slot with a marker.

If a stash is reported, ask the user to save any visible input first, restore the stash once in the original idle window, and handle that draft personally. Do not repeatedly toggle the stash or submit an old marker.

## Codex binding

The status-card-only first-task path can have no rollout yet. A handoff after manual Codex `/clear` can also leave multiple candidates.

The human-priority Codex path may proceed when the pane/process and complete open-rollout candidate inventory are exact even though no single foreground UUID can be selected, including a supported manual `/clear` whose new logical thread appears before its rollout materializes. The complete exact inventory domain binds the provider terminal, PID and process birth, workspace and canonical endpoint, and every open rollout's UUID, descriptor, device, inode, canonical path, and pre-submit byte offset. A `/clear` resume hint is advisory only, never routing or acceptance authority. Under the terminal lock, AKK isolates the predecessor, creates a separate zero-UUID provisional Session and Turn, sends the real task once, and binds only the single candidate rollout that durably accepts that exact request. A rollout-backed Codex row therefore advertises `terminal_follow_current` with `terminal_id`, not `session_exact`; a cached strict Session attempt rejects before task text and never downgrades itself. Only released predecessor Turn history from a strictly earlier binding epoch is excluded from current-send authority; unresolved current-epoch state still blocks. Use only the freshly listed semantic-ID action. Until promotion commits, strict `session_id` send, `respond`, managed `approve`, `cancel`, native lifecycle, callback delivery, and `native_inspect` remain unavailable. If delivery or acceptance is uncertain, do not retry automatically. Terminal-scoped manual Codex approval likewise exposes only `terminal_id`, requires explicit confirmation, leaves managed identity unchanged, never participates in auto-approval, and must not be retried blindly after an uncertain result.

On an exact empty idle pane, `agent_knock_knock_identify_foreground({terminal_id})` may send `/status` and Enter once. The proof is diagnostic only. For an explicit combined operation, use the advertised `agent_knock_knock_identify_and_send({terminal_id,request})`. AKK binds a Session only from unique exact request acceptance. Never split this operation into two calls or use it as a fallback for ordinary Send.

Codex `/status` requires an exact viewport of at least 80 columns so the full Session UUID can be proven. That pre-UUID gate applies to native inspection, lifecycle, and strict Session operations that must know the UUID before terminal input. Legacy terminal-scoped ordinary tasks may send once and bind from exact native acceptance afterward without running `/status` or failing merely because the pane is narrow. Codex paginated read-contract candidates attempt their separate closed `/status` binding before physical Send. If an exact callback Watch cannot be prepared safely, AKK may prepare terminal-activity observation; report the receipt's actual callback mode and limitation.

Read compatibility alone grants no response authority. Use the exact attached Watch for follow-up. Activity-only observations cannot prove exact task success.
