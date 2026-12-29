# Native operations

Only act on a current offer and an explicit request. Use the matching `agent_knock_knock_*` tool and the exact target type in the offer. Recheck the result before continuing.

## Cancel

Use `agent_knock_knock_cancel` only to stop the selected task. For a managed terminal Turn use its `turn_id`. AKK interrupts the foreground agent and leaves the pane open. Never cancel to decline an approval or stop a Watch.

- Cancel with `cancel({watch_id})` for the exact watched task, or `cancel({conversation_id,expected_native_turn_id})` using the native task ID advertised by fresh Status. A late cancel must never interrupt a newer task. `unwatch` only stops observation. Arbitrary cold loading/resume remains unsupported; explicit creation uses the separate tool below.

## Create a Desktop conversation

When `agent_knock_knock_desktop_create` is available and the user asks for a new Desktop conversation, use it instead of terminal `new_thread`. Available starting in AKK 0.14.5. It needs no existing conversation ID. Pass an exact existing `project` name or native ID, optional `cwd` and `title`, and optional first-task `request`. Omit `project` for a projectless conversation; omit `request` for an empty conversation. A multi-root project needs an explicit directory inside one of its roots. Without a project or directory AKK uses its private Desktop work directory. Creation opens the new conversation in the Desktop UI; it does not submit a hidden bootstrap task or change existing work.

Keep `operation_id`. If opening or uncertain, call the same tool with only that returned `operation_id`; do not issue a new creation or resend the task separately. AKK rejects unknown/foreign operations and preserves the original payload and callback route. `status: ready` proves Desktop ownership, not first-task acceptance: inspect `request_state`, `watch_id`, and `task_status` separately. No request means no task or completion Watch. A supplied request already receives exact automatic monitoring with the shared 720-minute default; retain its Watch and do not add another. An accepted callback proves controller acceptance, not delivery to the user's chat channel.

## Model and permissions

Use only the requested change. Read options from the same conversation and keep the offered scope. Never change permissions to get a task through.

- For an idle Desktop conversation, use `permission_options({conversation_id})` and `set_permissions({conversation_id,mode})` for `read-only`, `default`, or `full-access`. Full Access is an ordinary user-selectable preset without a second confirmation. This affects only the selected conversation; ordinary Send preserves its settings. Read `applied` and `effective`: a native acknowledgement alone is not proof that settings changed.
- `model_options({conversation_id})` reads the current model, reasoning effort, and Plan/default mode. Desktop does not expose a model catalog (`catalog_available=false`). Use `set_model({conversation_id,model,reasoning_effort,collaboration_mode?})` only with an explicitly requested model ID; optional `collaboration_mode` is `plan` or `default`. Omitting it preserves the existing mode. Effective settings do not prove a model is available to the account. An unconfirmed update must be inspected, not blindly replayed.

For Codex CLI prefer offered backend controls. If using terminal controls, follow the terminal-specific requirements below.

For Codex permission changes, first call `agent_knock_knock_permission_options({terminal_id})` from the current row’s advertised action. This sends closed `/status` and `/permissions` inspection input but leaves permissions unchanged; the terminal must be idle, its Composer empty, and its physical and native thread identities verifiable. Use `current`, `scope`, and the returned choice descriptions to select the requested or authorized mode. Then call `agent_knock_knock_set_permissions({terminal_id,mode})` using its exact returned semantic ID in the same controller conversation. Full Access is an ordinary option and needs no additional user confirmation. AKK automatically handles its exact native confirmation inside this permission transaction; do not pause to ask the user to confirm Full Access or call generic `approve` for that dialog. Ordinary Send does not change permissions. Codex 0.160 may report `current="workspace_granular"`; this is a current-only native default, not a selectable mode. Select only an ID actually returned in `choices`. Only currently displayed built-in modes are supported: do not invent `read_only` when the picker omits it, supply a named/custom profile, or pass commands, labels, menu indexes, keys, tokens, or scope overrides. Changes affect the current session/thread, may be retained on Resume, and leave global defaults unchanged. Send the intended task only after `outcome="changed"` or `"already_effective"` with matching `effective.mode`; `"uncertain"` means stop and do not retry automatically. Refresh the catalog after any change or consumed attempt.

For native model control, first call `agent_knock_knock_model_options({terminal_id})` only from the current terminal row's advertised action. This is explicit current-snapshot authority for one exact physical pane/process: Profiled Codex 0.154.0/0.155.1 may use either one exact current native Session or a verified-zero-rollout pane, where `identify_foreground` is diagnostic rather than a prerequisite; Claude Code still requires one exact current native Session. The pane must have no active Turn, approval, questionnaire/editor, or read-only viewer. It normally requires an idle empty Composer; when List advertises `model_options` for one exact stable profiled Codex 0.154.0/0.155.1 `/model` residual, AKK may continue only that residual into read-only catalog discovery. Show the returned `scope`, current selection, and semantic model/effort catalog to the user. Then call `agent_knock_knock_set_model({terminal_id,model,reasoning_effort})` with an exact required tuple from that same result in the same controller conversation. Codex scope is always `current_and_new_sessions`: a successful selection persists the model and an ordinary effort (including `max`) for future sessions, but `ultra` is current-session-only and Codex chooses a non-Ultra future fallback. Always read `effective` and `new_session_defaults` separately. Claude Code scope is always `current_session`. There is no caller-selectable scope. Never pass a display label, menu index, slash command, raw key, token, or fingerprint. A stale or consumed catalog must be refreshed, and `outcome="uncertain"` must never be retried automatically.

### Repair the picker

If the current List also advertises `repair_model_control`, it is the explicit
cleanup-only alternative: call
`agent_knock_knock_repair_model_control({terminal_id})` or the matching
`/akk repair-model-control <exact-terminal-id>` only when the user wants the
residual cleared instead of continuing discovery. For an already-open exact
native picker this is the only model-control action List may advertise: it may
dismiss the picker but has no Enter authority. It accepts no raw text or keys,
never presses Enter, and must prove an empty Composer. Refresh List after
success; never retry an uncertain repair automatically.

## Terminal inspection and lifecycle

Do not treat ordinary Send's whole-draft Composer replacement as a native conversation clear, new-session, fork, branch, side thread, status probe, or resume. Do not send `/clear`, `/new`, `/resume`, `/status`, Codex `/fork`, `/side`, `/btw`, Claude `/branch`, or any other first-line native slash command as ordinary task or answer text. Dedicated native lifecycle and inspection tools own their closed commands, capability checks, serialization, identity verification, and binding fences; express other requests in natural language or leave unsupported native commands to a human in the terminal UI. Each successful lifecycle transition creates no Turn, and native inspection creates no Session or Turn.

- Use `agent_knock_knock_native_inspect` with the exact advertised subject and `inspection` value. A terminal inspection can send input, unlike ordinary List. Require idle, empty Composer, exact pane, process and binding, and no conflicting ownership, task or prompt. Report only the verified fresh result.
- For a new or cleared terminal context use only the offered `agent_knock_knock_new_thread({terminal_id})`. For resume, first list the candidates without input. Both mutations require a verified idle terminal without active or unresolved work. Refuse changed or unverified bindings.
- Explicit requests to resume prior native context: first call `agent_knock_knock_list_resumable_threads`; then call `agent_knock_knock_resume_thread({terminal_id,native_thread_id})` for one `resumable=true` candidate using its complete UUID. For “previous” / “刚才那个”, proceed only when the fresh result advertises `previous.available_actions.resume_thread`; use that exact semantic-ID action and never substitute the newest row. Human-facing numbers and short IDs are resolved privately and are never structured tool arguments.
- A top-level `previous` block, when present, is the only authority for a “previous/刚才那个” request. Never infer it from recency. If missing, ask the user to choose from the current snapshot. Numbers and short references expire with the snapshot. Never pass partial UUIDs.
- A successful transition creates no Turn. Use the newly returned Session for the next task. A stale or uncertain result requires inspection before any further action.
