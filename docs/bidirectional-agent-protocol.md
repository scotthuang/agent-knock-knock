# Terminal Handoff Protocol

Agent Knock Knock coordinates a controller Host, a local coding agent, and a human through one visible tmux or Herdr terminal.

- OpenClaw, Pi, DeepSeek Harness, or another compatible Host is the orchestrator, requirements owner, and final acceptance decision maker.
- Codex or Claude Code performs the engineering work inside tmux or Herdr.
- AKK owns terminal delivery, monitoring, lifecycle state, and callbacks.
- A human can attach to the same terminal at any time, continue directly, and later hand control back to the Host.
- AKK sends input only after it verifies the selected agent, pane, process, pane/process working directory, approval state, and action-specific composer. Managed paths require idle; an advertised user-explicit physical Send may steer a working mutable composer.
- AKK labels the evidence behind every notification. Managed Turns and exact-task Watches report completion only from correlated evidence; a user-selected terminal-activity Watch may instead report a clearly marked best-effort stable-idle observation that is not exact task-completion proof.

## Identity Model

AKK models shared work as:

```text
tmux or Herdr terminal / verified process incarnation
├─ native Codex or Claude Code session
│  └─ AKK session (session_id)
│     ├─ Turn (turn_id)
│     └─ Turn (turn_id)
└─ Terminal Watch schema v3 (watch_id + exact task anchor or terminal-activity epoch)
```

- The terminal is the physical pane and coding-agent process incarnation.
- The native session is the continuing context owned by Codex or Claude Code.
- The AKK `session_id` identifies a continuing context and is the strict `session_exact` send target. The physical `terminal_id` is the separate `terminal_follow_current` or user-priority `terminal_user_explicit` send target, exactly as advertised.
- A `turn_id` identifies exactly one accepted dispatch through its final monitor and callback state.
- A `watch_id` identifies an independent observation aggregate for a user-selected exact terminal. It prefers one provider-correlated task, may fall back to that terminal/process activity epoch, and may also identify one exact request already delivered through user-explicit unmanaged fallback. It is never a Session, Turn, dispatch receipt, or terminal owner. A new exact Watch may hold a narrowly scoped native-interaction response lease, but only after same-controller Status and fresh exact terminal/native-task revalidation; activity Watches never receive such authority.
- A terminal binding generation identifies one verified terminal-to-native-thread attachment. Native lifecycle transitions advance it even though they create no Turn.

List and Status preserve three independent evidence axes. `screen_state`
classifies the bounded live TUI, `native_identity_state` reports whether the
foreground native session is resolved, ambiguous, verified absent, or
unavailable, and `durable_activity_state` reports exact artifact-backed task
activity when available. The legacy `activity_state` remains conservative for
compatibility; it can be `unknown` while the screen is visibly idle because
native identity or durable activity is ambiguous. These axes are diagnostic
and never replace a current `available_actions` entry as mutation authority.

Human-friendly selectors such as `only`, `codex`, `claude`, and `@short-ref` remain slash-command discovery inputs. The v31 structured model contract carries semantic IDs only and does not expose selectors or opaque authority values. Its core shapes are `send({session_id|terminal_id,request})` with mutually exclusive targets, `watch({terminal_id})`, `model_options({terminal_id})`, the separately advertised Codex-only `repair_model_control({terminal_id})`, followed by `set_model({terminal_id,model,reasoning_effort})`, `native_inspect({terminal_id,inspection})`, `identify_foreground({terminal_id})`, `identify_and_send({terminal_id,request})`, `new_thread({terminal_id})`, `resume_thread({terminal_id,native_thread_id})`, `respond_interaction({turn_id|watch_id,interaction_id,answers,delivery_mode?})` with exactly one subject target and `delivery_mode` present only for an `async_question`, managed `approve({turn_id,decision})` or approve-once-only terminal-scoped `approve({terminal_id})`, and `reconcile_binding({terminal_id,conflicting_session_id})`. The separately advertised `transfer_store_authority` action uses that same tool with `{operation:"transfer_store_authority",terminal_id,maintenance_acknowledgement?:true}`; legacy maintenance acknowledgement requires the user to stop all source-Store Hosts and old writers first. See [terminal recovery](operator-guide.md#terminal-recovery-and-diagnostics). Model selection, model-control residue repair, approval, native interaction response, handoff takeover, and reconciliation require explicit user intent and fresh source state. The trusted plugin/CLI privately derives and revalidates terminal, catalog, binding, candidate, prompt, interaction, composer, handoff, revision, and compare-and-swap fences; the model never transports them. Store format remains 1 and writer protocol is 11; Terminal Watch schema is 3. Protocol 11 fences retired source Session authority after Store transfer against predecessor writers.

## Managed Turn Flow

This flow describes managed Session/Turn delivery. Codex 0.158.0/0.159.0/0.159.2 physical Send
uses an independent exact paginated task Watch and returns `watch_id` without
creating a managed `turn_id`. Its foreground binding, native answer receipts,
and session-only/new/resume and first-modal limits are described in the
[0.158.0/0.159.0/0.159.2 compatibility review](codex-0.159.2-compatibility.md).

1. The controller Host calls ordinary send using the exact current listed action and the user-facing request. `session_exact` carries `session_id`; `terminal_follow_current` and `terminal_user_explicit` carry `terminal_id`. Both target fields may be omitted only when AKK must prove one unique send-ready pane. Initial discovery may first resolve one eligible Codex or Claude Code terminal into an AKK session.
2. AKK verifies that the session is bound to the expected native session, terminal, and idle coding-agent process.
3. AKK creates a unique `turn_id`, writes the request to the verified idle pane, and starts a monitor bound to that Turn, pane, process, and message.
4. The coding agent works in the same terminal that the human can inspect or take over.
5. AKK sends a structured callback containing both `session_id` and `turn_id` to the originating Host session when it has reliable approval, completion, cancellation, stall, or failure evidence.
6. After completion, refresh the terminal list. Another ordinary send through that row's current exact action creates a new Turn without clearing the native coding-agent context.

Steps 2–6 describe managed delivery, which may require an exact empty Composer before input. For an advertised `terminal_user_explicit` Send, the selected live terminal/process and direct input-safety checks authorize the one physical Send; rollout, Session, Store, and callback state are sidecar management evidence rather than vetoes. For Codex, parsed working activity, an existing draft, and ordinary main-Composer visibility do not veto this user-priority path, but a blocked native approval or a proven input-owning questionnaire, editor, menu, or read-only viewer remains a zero-input boundary. Profiled Codex 0.154.0/0.155.1 exact collapsed async-question summaries remain sendable because the main Composer owns input; their expanded, clipped, or ambiguous async editors do not. Claude instead requires an empty recognized main Composer, no existing stashed draft, a known footer and no running or unproven foreground turn. Cross-Store authority conflicts remain fenced. Codex clears the current Composer once with `C-u`; Claude Code refuses an existing stashed draft before input. On a freshly empty main Composer it uses one `C-s` to check for a hidden stash; restored content stops task submission and remains for the user. It writes no sentinel and deletes no draft. Each then injects the request, waits through the paste window, and dispatches Enter exactly once. Codex also freezes the complete pre-send open-rollout inventory and scans those candidates together with newly opened roots after submission. One rollout that uniquely accepts the exact request hash is promoted to the managed Session/Turn; zero matches remain pending/unproven, while multiple matches or changed file/process authority become uncertain without replay. After either agent's text injection, no Composer observation may veto Enter.

If managed preparation still fails before input, physical-terminal authority performs the same single Send and best-effort persists an exact request-bound Terminal Watch. That Watch supplies completion callbacks. Before exact native acceptance it remains notify-only; after acceptance it can emit an idempotent `interaction_required` wake-up and, through same-controller Status, expose one supported native-interaction response offer. Activity/best-effort or manual-only observations emit `interaction_manual_required` and require direct TUI input. Watch attachment failure is reported without changing or retrying the successful Send. Send output treats transport, native acceptance, management, and observation as separate facts through `terminal_input_dispatched`, `agent_acceptance`, `management_mode`, `observation_mode`, and `capabilities`; legacy delivery fields remain compatibility aliases. Once clear or request input may have occurred, an uncertain result must never be retried automatically.

P2 adds an explicit path for an exact-empty idle Codex pane whose foreground
rollout cannot be selected safely. `identify_foreground({terminal_id})` holds
the exact terminal lock and dispatches the closed `/status` probe once. It is
read-only with respect to the AKK Store, but it is terminal input. Its proof is
bound to the pane, process incarnation, real cwd, agent version, and screen
generation, expires after 30 seconds, and grants no binding or mutation
authority after the lock is released. It creates no Session, Turn, receipt,
monitor, or callback.

`identify_and_send({terminal_id,request})` is the atomic actionable form. It
retains one terminal lock from the probe through the requested task, rechecks
the live boundary before task input, and still grants durable Session/Turn
identity only to the rollout that uniquely accepts the exact request. The
status UUID is provisional evidence, never durable ownership. Probe or boundary
uncertainty stops before the task and cannot be retried automatically. This
operation is optional: ordinary human Send continues to follow its independent
user-priority contract and is never implicitly redirected through these
identification actions. List never types an identity probe, and exact bound-task
Status stays read-only. A targeted conversation Status for an unbound, idle
Codex terminal may use a separate closed routing identity inspection; see
[Status and native inspection](operator-guide.md#akk-status-and-native-inspection).
Codex 0.158.0/0.159.0/0.159.2 physical Send
and exact Watch creation use their separate closed `/status` transaction to
bind the foreground paginated thread.

An ordinary send never targets a completed or historical `turn_id`. If the current Turn is in the compatibility state `waiting_for_openclaw` because the coding agent asked a question, the controller Host uses `respond(turn_id, answer)`; that answer remains inside the same Turn.

A native Claude Code or Codex interaction is a separate status-bound flow. In the same owning controller conversation, call Status for the exact managed Turn or exact Watch and present its current `interaction_state` to the user. If that projection is pending and advertises response capability, submit exactly one subject (`turn_id` or `watch_id`) plus only its opaque `interaction_id`, `question_id`, and `option_id` values or bounded typed text. A blocking `questionnaire` owns the input surface and forbids `delivery_mode`. A Codex `async_question` is a parallel pending interaction while terminal activity and its Turn remain `working`; its projection advertises one or both semantic delivery modes, and its response defaults to advertised `steer_current_turn` (or explicitly selects advertised `queue_next_turn`): `steer_current_turn` delivers the answer to the running turn, while `queue_next_turn` queues it for the next turn. One response resolves only the current step; refresh Status before every later question or final confirmation. The callback itself never grants mutation authority. Changed, unprovable, secret-bearing, unsupported, multi-select, manual-required, or uncertain interactions fail closed and must not receive guessed keys, shortcut chords, menu indexes, or automatic retries. Expiry is a freshness boundary: an elapsed offer requires an exact live recapture rather than an unconditional rejection or replay. Codex 0.154.0 and 0.155.1 are separate version-bound TUI profiles; notification and stable-question-identity wrappers added to main after 0.155.1 are not part of either released contract.

If no eligible terminal exists, AKK stops and returns an actionable setup message. It does not launch an invisible replacement agent.

### Trusted controller callback boundary

Callback routing is an administrator/trusted-host concern, never a model
argument. The OpenClaw plugin captures its own authenticated controller
session identity and gives AKK a versioned, secretless `callback_route`; the
durable outbox freezes that route together with a canonical callback envelope
before delivery. A transport returns one explicit outcome: accepted,
retryable failure, permanent failure, or uncertain. Permanent and uncertain
outcomes are not blindly retried, while an accepted checkpoint remains
authoritative if a later wake or observation step fails.

The core outbox, managed-Turn monitor, stall notification, and Terminal Watch
use the host-neutral route/envelope/outcome boundary. First-party adapters
translate that boundary into the Host's own lifecycle: OpenClaw uses its
Gateway session, while Pi and DeepSeek Harness use a local `command_json_v1`
callback path. Existing OpenClaw Store fields remain readable and dual-written
for compatibility; OpenClaw-specific `sessionKey`, Gateway calls, executable
paths, and credentials stay inside the trusted OpenClaw adapter. No route,
profile, controller-session identity, token, composer digest, draft text, or
transport evidence is exposed through the v31 model-facing contract. A new
controller Host still needs a trusted session-context adapter and runtime
integration; the protocol boundary is not a standalone supervisor.

## User-Selected Terminal Watch

Terminal Watch is the read-only, user-intent-first path for observing an exact visible Codex or Claude Code terminal:

1. The user selects one complete `terminal_id`. A fresh `/akk list` and its advertised `available_actions.watch` are the safest discovery path, but advertisement is not authorization and its absence does not veto an explicit Watch request.
2. `agent_knock_knock_watch({terminal_id})`, or `/akk watch <exact-terminal-id>`, observes that exact endpoint/process and attempts to construct one privacy-safe exact task anchor. It does not acquire terminal-input or managed-owner authority.
3. If a unique provider task anchor is available, AKK creates `watch_mode="exact_task"`, `confidence="exact"`; missing or mismatched version evidence remains a warning and does not weaken that otherwise exact anchor. If task artifacts, native identity, or task boundaries cannot establish an anchor, AKK records warnings and creates `watch_mode="terminal_activity"`, `confidence="best_effort"` instead.
4. Status and cancellation target only the returned ID: `agent_knock_knock_status({watch_id})`, `/akk status <watch-id>`, `agent_knock_knock_unwatch({watch_id})`, or `/akk unwatch <watch-id>`.
5. Startup and periodic supervision observe and settle the same Watch, then deliver its durable notification outbox to the originating controller session.

Creating a Watch hard-fails only when the exact terminal is absent, its endpoint/process cannot be identified, neither a durable exact-task anchor nor a read-only screen-status activity path exists, or AKK cannot create/write the durable Watch Store. A missing or mismatched coding-agent version, unusable rollout/transcript artifact when screen activity remains observable, existing managed Turn or other ownership record, missing binding metadata, and missing `available_actions.watch` are diagnostics, never Watch vetoes. If the same exact active Watch already exists, AKK may return it rather than treating the request as a conflict. Because Watch is read-only, it can coexist with a managed monitor without adopting, superseding, or changing its Session/Turn; the managed monitor remains preferable when the user wants exact Turn attribution.

Every aggregate records a revision, exact terminal endpoint/process epoch, workspace, creation warnings, controller route, timestamps/deadline, lifecycle status, last activity, optional settlement, and an append-only notification outbox. An exact-task Watch additionally stores one privacy-safe provider anchor: Codex binds rollout identity and task request/turn byte boundaries; Claude binds transcript identity, root prompt, and current-turn byte boundaries. Exact durable completion already written to that anchor wins, while later replacement, truncation, successor task, changed boundary or fingerprint, or process/thread/endpoint drift invalidates that exact Watch instead of following a different task.

A terminal-activity Watch makes no task-identity claim. Its checkpoint must first observe activity (`working` or `awaiting_approval`) in the selected terminal/process epoch and then observe stable `idle` across consecutive reconciliation sweeps. That transition emits a completion-shaped callback with reason `terminal_activity_became_stably_idle`, but the callback and public status remain labeled `best_effort`: they prove only that observed terminal activity became idle, not that a particular task completed or succeeded. They carry no exact-task completion text. Starting from idle or unknown does not immediately settle; later activity must be seen first.

An approval observation appends at most one notification per exact fingerprint and leaves either Watch mode active. It never sends approval keys and never enters automatic approval; a human must inspect and decide in the TUI. Exact-task completion/failure, best-effort stable idle, timeout, invalidation, or explicit `unwatch` settles once and enqueues one terminal notification. Deterministic notification IDs and idempotency keys, append-only receipts, claim leases, and retry timestamps make callback recovery crash-safe: transport is at-least-once, while the idempotency key makes the logical notification effectively at-most-once.

The current core Host Adapter surface has 22 registered tools and emits list action-contract v31. Its Watch tools map to four internal CLI entries: `watch-terminal`, `watch-status`, `unwatch-terminal`, and `reconcile-watches`. These entries are an internal adapter boundary, not alternate raw terminal controls. The v31 ordinary Send shape remains `send({session_id|terminal_id,request})`; the agent-neutral user-explicit composer policy is advertised as `replace_current_composer_and_submit`, not as another model-supplied argument. The v28 Codex-named field remains a compatibility alias. The interaction tool consumes only the current same-controller Status projection and never exposes its private prompt fingerprint or terminal-key plan. The two foreground-identification tools are separate, advertised Codex-only operations and are never implicit ordinary-Send preprocessing.

## Native Thread Transitions

New/clear and resume are lifecycle transitions, not message types and not ordinary sends:

```text
verified idle terminal + private current-binding fence
├─ new_thread ────> new native thread + new AKK Session
└─ resume_thread ─> exact historical native thread + restored/new AKK Session
                                      (no Turn created)
```

Before either transition, the public action supplies the exact full `terminal_id`; resume additionally supplies the complete `native_thread_id`. AKK then derives a fresh compare-and-swap binding fence and candidate fence privately, and requires a recognized adapter, a complete `x.y.z` agent version, an idle prompt, and no active or unresolved Turn. An exact regression-tested profile is a verification level, not an authorization gate; an unverified version remains callable and carries a compatibility warning. Human-facing numbers and collision-safe short IDs are scoped to a five-minute private runtime snapshot; AKK resolves them to the complete UUID before the structured action and revalidates the entire ordered candidate set, terminal dispatch generation, process, workspace, and binding before input. They are never model arguments or stored as native identity. A replaced or changed transcript/rollout cannot be resumed under stale metadata. `previous` is derived only from the current bound Session's latest committed transition and is advertised only when fresh discovery proves exactly one resumable source; static lineage and recency are not authority. Candidates from another workspace, archived or ambiguous threads, and threads active in another process are not resumable.

The lifecycle operation is serialized against send, approval, monitor, cancellation, and recovery work for that pane. AKK records the previous and next native identities, verifies the post-operation identity and idle prompt, creates or reactivates the corresponding AKK Session, and advances the binding generation. It fails closed if any identity or capability evidence is missing or changed. Monitor supervision never reclassifies a historical binding: only a later lifecycle listing may classify one bound historical Session as resumable when its recorded process has conclusively exited, and the resume mutation compare-and-swap detaches that binding before terminal input. Every first-line native slash command is rejected as ordinary task or answer text, including clear/new/resume/status, Codex fork/side-thread commands, and Claude conversation branching; supported context changes must use the lifecycle boundary.

For the next ordinary send, refresh `agent_knock_knock_list` and use only the resulting terminal row's advertised action. A `session_exact` action supplies `session_id`; a `terminal_follow_current` action supplies `terminal_id`. Either accepted action creates the context's first new `turn_id`. A callback, monitor, approval, receipt, or recovery action bound to an earlier Session, native identity, terminal incarnation, or binding generation cannot mutate the newly active context.

## Native Status Inspection

`agent_knock_knock_status` is an AKK Turn/screen inspection. It does not execute a coding-agent slash command. Native inspection is a separate terminal action advertised when the adapter, terminal identity, private binding fence, idle composer, and ownership state are currently safe. An unverified semantic agent version adds a warning but does not hide the action.

The `agent_knock_knock_native_inspect` contract accepts exactly two fields: the full `terminal_id` and `inspection="status"`. The adapter owns the closed command, and AKK derives the fresh binding fence internally; callers cannot supply a command string or opaque authority. Regression-tested profiles cover Codex 0.146.0/0.146.1/0.147.0/0.148.0/0.149.1/0.150.1/0.151.0/0.153.0/0.153.4/0.154.0/0.155.1 and Claude Code 2.1.218/2.1.226/2.1.237/2.1.251/2.1.259/2.1.263/2.1.266/2.1.267/2.1.285/2.1.331. Other complete `x.y.z` versions use the generic runtime profile with a compatibility warning; unchanged UI behavior succeeds, while incompatible behavior fails or is reported uncertain without automatic retry. Claude's modal Status panel must be freshly proven, parsed, dismissed once, and followed by the same idle empty composer. `/usage`, `/cost`, `/stats`, `/usage-credits`, `/model`, `/compact`, and arbitrary slash commands remain unavailable. Bare Codex `/usage` opens an interactive menu whose later Enter can select an account-side usage-limit reset, so it must not be treated as a read-only inspection.

Native model control is a separate two-step mutation based on explicit authority
for one exact physical pane/process. `model_options({terminal_id})` dynamically
captures the native model/reasoning catalog; `set_model` accepts only one exact
tuple from that same-controller offer. Profiled Codex 0.154.0/0.155.1 accepts either one exact
current native Session or a verified-zero-rollout pane, where
`identify_foreground` is not a prerequisite; Claude Code still requires one
exact current native Session. Both steps require no active Turn, approval,
questionnaire/editor, or read-only viewer. `model_options` normally requires
an idle empty Composer, but current List may bind it to one exact stable Codex
0.154 `/model` residual and authorize continuing only that slash command into
read-only discovery. Every native frame is revalidated under lock. An unproven
postcondition is `uncertain` and must not be retried automatically. Codex reports
`current_and_new_sessions` with the existing current-only Ultra exception;
Claude Code reports `current_session`.

A failed profiled Codex 0.154.0/0.155.1 model-control operation can expose both residual-bound
`model_options({terminal_id})` and the distinct cleanup-only
`repair_model_control({terminal_id})` action when List proves the same
exact physical pane/process, an exact profiled `/model` popup or exact bare
`/model` Composer, no active Turn, and no approval, questionnaire/editor, or
viewer. The trusted adapter consumes the residual-entry authority at the
`model_options` Enter boundary. After exact catalog discovery and dismissal to
an empty Composer, AKK derives a fresh ordinary binding/catalog offer for one
`set_model` attempt. Neither residual-entry nor repair authority is accepted by
`set_model`. Repair never presses Enter or accepts raw text/keys; success
requires an empty Composer. Refresh List and obtain a new model catalog
afterward. An uncertain repair cannot be retried automatically.

Foreground identification is a separate Codex-only capability for a physically
exact but durably ambiguous pane. `agent_knock_knock_identify_foreground`
accepts only the advertised `terminal_id`; it sends `/status` once and returns
a 30-second diagnostic proof while leaving the Store unchanged. That proof is
not an authority object and cannot be supplied to any later call.
`agent_knock_knock_identify_and_send` accepts the advertised `terminal_id` and
one `request`, and consumes the foreground observation only while the same
terminal lock remains held. It neither weakens exact request acceptance nor
turns the status UUID into durable identity.

Native inspection is serialized against send, lifecycle transition, approval, cancellation, monitoring terminal access, and recovery. It verifies the exact slash composer beyond the versioned Enter-suppression window, sends at most one Enter, proves one fresh bounded/redacted status result, and requires an idle postcondition. It creates no Session, Turn, dispatch receipt, monitor, callback, or response-round state. Any stale private fence, non-empty composer, identity/version drift, unresolved Turn/transition/dispatch, unproven Enter, or ambiguous result fails closed without a blind second Enter.

Ordinary `send` and `respond` continue to reject every first-line native slash command. Native inspection is a narrow capability boundary, not a slash-command allowlist.

## Message Types

| Type | Purpose |
| --- | --- |
| `task` | The controller Host starts a new Turn with work for the coding agent. |
| `answer` | The controller Host answers a question inside a `waiting_for_openclaw` Turn. |
| `progress` | AKK reports reliable non-final progress. |
| `blocked` | AKK reports that the task needs attention. |
| `done` | AKK reports that the current terminal turn completed. |
| `error` | AKK reports a terminal, monitor, callback, or protocol failure. |
| `control` | AKK records Turn-level control such as cancellation or timeout. |

The coding agent does not run a callback command and does not need an AKK-specific hook or plugin. AKK's terminal monitor owns callback delivery.

## Terminal Identity

Each managed Turn is bound to a concrete identity, including:

- coding agent (`codex` or `claude`)
- canonical working directory captured for this pane and Turn
- terminal provider endpoint and pane target
- pane and agent process identity
- native session evidence, AKK `session_id`, `turn_id`, and message identity
- terminal binding ID and generation, including the transition that established it
- monitor owner and lease

AKK revalidates that identity before sending tasks, interrupt keys, or approval input. Stale, changed, ambiguous, or replayed actions are rejected.

Approval authorization is prompt-scoped. Managed approval carries only `turn_id`; terminal-scoped approval carries only `terminal_id`, and both require explicit user confirmation. An adapter isolates one complete bounded approval region and keeps its exact unredacted bytes and fingerprint local. The plugin/CLI retains the private confirmation offer, recaptures it under lock, and rejects before an approval key if any prompt, choice, command/secret, process, cwd, owner, or request evidence changed. Missing or ambiguous prompt evidence is never downgraded to whole-screen or parsed-display authority. No prompt fingerprint or terminal token crosses the model-facing boundary.

The active Host runtime supervises eligible terminal monitors and Terminal Watches
independently of interactive commands. At startup and in one non-overlapping
five-second cycle, it runs managed-Turn monitor reconciliation and Terminal
Watch reconciliation as separate coordination steps with separate error
boundaries; a failure in either step does not starve the other. Managed monitor
reconciliation distinguishes a transient Store-lock timeout from proven binding
supersession and preserves the Turn's exactly-once completion claim across
monitor replacement. Watch reconciliation restores observation and retries its
durable idempotent callback outbox. Codex managed completion first scans the
exact accepted native turn in the rollout bound to the Turn; it does not fall
back to another same-workspace rollout after that exact detector reports an
identity or integrity failure. Detector limitations are retained in the Turn
event history for diagnosis.

## Human Handoff

The tmux or Herdr pane remains the source of visible truth:

- Attach to the shared terminal to inspect or continue the work yourself.
- Use AKK status for a bounded remote view.
- Send the next request to `session_id` only when AKK verifies the pane is idle; this creates a new Turn.
- Answer an in-flight agent question only through `respond(turn_id, answer)`.
- Interrupt the current turn without closing the pane.
- Renew monitoring only when the same live task remains in that pane.

This makes handoff reversible: the controller Host and the human operate the same coding-agent session instead of creating parallel, hidden conversations.

If a human context switch conflicts with an active Turn, AKK presents a decision rather than redirecting automatically. After explicit takeover confirmation, the model calls `agent_knock_knock_close({turn_id,reason:"superseded_by_human_context_switch"})`; the plugin/CLI privately resolves and revalidates the exact advertised handoff decision, so no live native UUID or handoff token is transported. Low-level binding repair is similarly explicit: `reconcile_binding({terminal_id,conflicting_session_id})` carries no Session revision, binding ID/generation, or token. Reconciliation only detaches the proven stale binding; it neither adopts the live thread nor sends terminal input.

Native clear/new/resume operations are separate Session-lifecycle features. Ordinary send and Turn creation do not invoke them; successful lifecycle transitions create no Turn.
