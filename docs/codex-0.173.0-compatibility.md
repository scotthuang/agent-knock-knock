# Codex CLI 0.173.0 compatibility

AKK 0.16.26 was tested on macOS arm64 with Codex CLI 0.173.0 and a private
0.173.0 app-server. Pi 0.1.0-poc.34 and DeepSeek Harness 0.1.0-rc.40 use
the same core. The frontend version comes from the physical CLI and the
server version comes from the native connection.

## Shared backend

An already loaded thread accepted its first task before it had any turn
history. Watch followed the original turn to its exact final reply. Reusing
the same Send ID returned the original task. An approve-once decision wrote
one line to a disposable fixture, and a single-choice Plan-mode answer
reached the requested turn. Each of the three turns produced one completion
receipt at the local receiver. AKK also changed the isolated permission
mode from Read Only to Default and verified the return to Read Only.
[Backend verification](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.26/docs/evidence/codex-0.173.0-backend.json).

In the experimental TypeScript bindings emitted by Codex 0.172.0 and
0.173.0, the command approval, file-change approval and blocking-question
requests used by AKK have the same shape. The new release changes Guardian
review metadata and how running threads pick up updated policy. AKK still
uses the currently pending native request and its offered decisions.
[Codex release notes](https://github.com/openai/codex/releases/tag/rust-v0.173.0).

## Terminal controls

Using default status lines, both tmux 3.8 and Herdr 0.9.5 returned the
original native UUID through AKK's closed `/status` operation. For each
transport we made direct discovery return no candidates to exercise
terminal fallback. Each real provider submitted the task text once and the
expected assistant reply arrived in exactly one new turn on the original
thread. [Terminal verification](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.26/docs/evidence/codex-0.173.0-terminal.json).

Codex 0.173.0 also lets a custom status-line provider align its own output.
A custom line can omit the model and directory normally used to recognize an
idle Composer. If AKK cannot identify the input surface, physical controls
remain unavailable. Direct Send can still use a separately verified loaded
thread. A dedicated local provider exercised all four layouts. The
independent backend path returned the exact fixed reply and one local
completion receipt with the custom line enabled. [Upstream status-line change](https://github.com/openai/codex/pull/62569).

The live TUI distinguished an empty Composer from a draft and rendered the
GPT-6.2 Sol model picker, four permission choices and the Full Access
confirmation. The confirmation was dismissed. A separate folder-trust
prompt was recognized and left unanswered.

A clipped asynchronous choice may now show `Scroll to read the entire option`.
AKK recognizes both the scroll notice and the older expand-terminal notice.
It preserves the question and waits for a complete, identifiable choice
before attempting a terminal answer. This case is covered by fixtures.

## Verification boundaries

The live callback tests used an isolated local receiver and in-process
reconciliation. External channel delivery, changing Guardian policy during
a live turn and mixed-version live processes were outside the exercise.
The automated suite retains the earlier CLI profiles, checks frontend and
server versions independently for paginated Watch interactions and covers
draft, modal and request-identity checks. Folder trust and person-only
approval remain manual.
