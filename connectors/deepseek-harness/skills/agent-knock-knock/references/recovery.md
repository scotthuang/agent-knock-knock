# Watch, recovery and delivery

Use the exact original scope. Tool names below omit `agent_knock_knock_` where unambiguous. Never resubmit a task to repair monitoring or notification delivery.

**Watch inventory:** `agent_knock_knock_watches` / `/akk watches` / CLI `watches` is a read-only Store query, defaulting to the most recent 24 hours, 40 rows per page (maximum 100), with a whole-response budget. `hours` accepts 1–48. Active or unresolved observations older than the window remain visible as `outside_window`; terminal managed Turns are a distinct section. Follow the returned pagination arguments. The query does not create/renew monitoring, reconcile or resend notifications. Use exact Status for actionable questions, approvals, callback recovery or full results. Native completion, controller acceptance and chat delivery are separate; `callback_expected=false` alone is neither failure nor delivery proof.

## Backend or Desktop

For direct Codex CLI and Desktop, use the exact returned `watch_id` or Send `turn_id`; never substitute a conversation ID or guess its latest task. The Host supplies the owning controller identity. Read `task_kind`, `management_state`, `observation_state`, and the advertised actions separately.

- `recover({watch_id})` rechecks the original thread/task and original submission receipt, updates persisted evidence and restarts eligible monitoring. It does not resend work, change the task anchor, extend a deadline, or resume explicitly stopped observation.
- `renew({watch_id,minutes})` verifies the original task and extends its observation deadline. It can resume an expired or unwatched task; a task already finished returns its actual outcome. Closed management cannot be reopened.
- `unwatch({watch_id})` stops observation and withdraws unsent notifications. It does not release a managed Send or cancel Codex work.
- `close({turn_id})` ends Send management and stops its observation. It also releases an unresolved Send reservation without claiming that the native send failed. A standalone Watch is not a managed Send: use Unwatch for it.
- `retry_callback({watch_id,notification_id})` retries one eligible recorded callback using its original notification ID, payload and controller target. Omit `notification_id` only when exactly one callback is eligible. Accepted, in-flight, uncertain and obsolete callbacks are not replayed; a pending interaction must be revalidated. This does not rerun the task or fix a later WeChat/channel failure.

Callbacks already in flight cannot be recalled by Close or Unwatch. `accepted` proves controller acceptance, not user-visible channel delivery. Terminal-specific `reconcile_binding`, `identify_foreground` and `repair_model_control` retain their original terminal semantics; backend Recover performs exact task reconciliation instead.

For a running task started by a person, use the offered `agent_knock_knock_watch({conversation_id})`. A conversation advancing to a newer task never changes the Watch target. If a queued Desktop item disappears, it may have been consumed or removed. Recover against the same Watch for deeper history. A partial scan, edited item, ambiguous turn or missing ACK does not authorize another Send.

For a missing callback, inspect the exact notification status, attempts, error and evidence. Report uncertain acceptance as unconfirmed and retain the original result. Never infer failure to submit from a timeout or empty lookup. Retry only a currently offered, explicitly requested action. A late acknowledgement can still arrive.

## Terminal observation

Terminal Watch follows the exact terminal selected by the user. Codex paginated exact Watch creation uses a closed `/status` transaction in an available main Composer to bind its foreground paginated task; subsequent observation is read-only. Answering a supported native interaction later is a separate explicit, owner-bound mutation. The normal sequence is user selects a Codex or Claude Code terminal → fresh `agent_knock_knock_list` or `/akk list` → copy its complete `terminal_id` and, when present, its advertised `watch` action → retain the returned `watch_id` for status or unwatch. Advertisement is discovery help, not Watch authorization. If the user explicitly supplies one complete exact terminal ID, call `agent_knock_knock_watch({terminal_id})` even when that row does not advertise Watch. Never infer a terminal or use a selector/short ID.

If no exact anchor is available, report `watch_mode="terminal_activity"` and `confidence="best_effort"`. This Watch needs observed work or an approval and then consecutive idle checks on the same terminal. Initial idle or unknown never settles it. A Watch attached to a physical Send must observe activity after that Send.

Treat a terminal-activity completion-shaped callback exactly as labeled: it means the observed terminal activity became idle. It is not proof that one exact task completed or succeeded, and it carries no exact-task completion text. State that limitation plainly to the user. Do not silently upgrade it to managed or exact-task attribution.

A Terminal Watch approval alert is notify-only. An exact Watch may separately advertise a question response on refreshed Status. Observe the action on that exact subject. An existing managed task, stale metadata or absent version evidence does not by itself prevent observing the chosen live terminal.

## Managed terminal recovery

Use `agent_knock_knock_renew` only when AKK marked the same live terminal Turn `stalled`, the process and Turn remain in the same pane, and the user wants monitoring to continue without terminal input. The contextual slash form is `/akk renew @a1b2c3d4 30`.

Use `agent_knock_knock_retry_callback` only for a `callback_failed` managed turn, for example `/akk retry-callback @a1b2c3d4`.

Submission retry remains part of `agent_knock_knock_send`, not callback retry or renewal. Use its exact `{turn_id}` form only from a current advertised `retry_submission` action and only after explicit confirmation. AKK never accepts replacement text from the caller, never clears the composer, and never sends Control-C. It first checks for native acceptance and repairs state without input when possible. Otherwise it fails closed unless it can prove the exact existing draft for one Enter, or prove both that Enter was never attempted and that the live composer is positively empty before retransmitting the immutable original request once. Any terminal, identity, route, draft, modal, approval, working-state, or one-shot reservation drift sends no further input.

Use `agent_knock_knock_close` only for an explicit request to release the selected AKK Turn. It stops management without stopping the coding agent or closing the pane. Report cleanup warnings. No new callback starts or retries are authorized. Refresh List afterward. An explicit Watch can still observe the exact live terminal.

## Binding conflicts

- Explicit requests for low-level recovery of a listed binding conflict: after explicit user confirmation, call only the advertised `agent_knock_knock_reconcile_binding({terminal_id,conflicting_session_id})`. AKK derives its revision and binding fences privately, detaches the stale/conflicting binding without adopting the live thread, and requires a fresh list afterward. Do not use it in place of an advertised follow-current send.
- Explicit requests to move a settled native thread's authority from another AKK Store to this Host: refresh List and use only `available_actions.transfer_store_authority`, including when it appears on a native Claude conversation row. Its tool is `agent_knock_knock_reconcile_binding({operation:"transfer_store_authority",terminal_id})`; keep the advertised physical `terminal_id` and obtain explicit user confirmation for the transfer. If `missing_required` includes `maintenance_acknowledgement`, the legacy record cannot prove the previous Host/writer has stopped: first require the user to stop every Host and old writer using the source Store and explicitly confirm that maintenance condition, then pass `maintenance_acknowledgement:true`. Never prefill or infer this from an idle terminal, a completed task, a resolved ledger, or an elapsed timeout. Visible live or unverifiable owners and unresolved work remain blocked. The transfer sends no coding-agent input and creates no Turn; refresh List afterward and use the same native conversation's newly advertised Send. Never delete ledger or Store files, invent a conflicting Session, pass private tokens/Store paths, or use binding-detach as an authority-transfer substitute.

Never delete a Store, infer that a writer is dead from a timeout, or switch transports to bypass an ownership conflict. Use `/akk doctor` for installation diagnostics.
