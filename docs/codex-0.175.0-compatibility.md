# Codex CLI 0.175.0 compatibility

AKK 0.16.29 covers the local macOS arm64 CLI and a 0.175.0 shared
app-server. The frontend version comes from the CLI process. AKK reads the
backend version on the native connection. Pi 0.1.0-poc.37 and DeepSeek
Harness 0.1.0-rc.43 pin this core.

## Terminal input

Codex can draw horizontal rules above and below its input box. On a real
0.175.0 terminal, AKK 0.16.28 could not recognize the empty input with
either the full 200-column layout or the new 80-column conversation-width
setting. AKK now recognizes a matching pair of rules while retaining the
original styled text for the input checks. In the same 80-column pane,
typing the literal placeholder `Ask Codex to do anything` yielded a draft.
The genuine placeholder was recognized as empty.
[Upstream width setting](https://github.com/openai/codex/pull/65216)

## Terminal identity and physical Send

Codex moved the thread UUID to the Session tab of its native `/status`
report. AKK reads the current configuration and session fields from their
respective tabs. It checks that the terminal returned to its original empty
composer before reporting the result. Both tmux 3.8 and Herdr 0.9.5
returned the same thread ID as their own live backend. In independent
fallback runs with backend discovery disabled, each terminal received the
task text once and the backend recorded one completed turn with the
expected answer. Those physical Send receipts confirmed the Enter key;
completion was checked separately in the native thread.
[Terminal evidence](evidence/codex-0.175.0-terminal.json) · [Upstream tabbed status](https://github.com/openai/codex/pull/64772)

The model picker returned eight models in the test account. Switching effort
from Low to Medium and back to Low worked in the isolated terminal. The
permission picker exposed four choices. Cancelling the Full Access
confirmation left Read Only effective on the original thread. A separate
untrusted folder produced a native trust prompt with a new quit hint. AKK
reported it as blocked, requiring a local decision. The harness sent no
input to that prompt. Asynchronous question chrome was checked against
upstream and replay fixtures only.

## Shared backend

The real frontend opened an empty thread on a private app-server. An AKK
Send reached that thread, its Watch matched the original native turn and
the local receiver got one completion receipt. Reusing the same Send ID
created no additional turn. A native command approval executed a one-line
fixture write once. A blocking Plan-mode question accepted its selected
answer. The permission test changed Read Only to Default, read it back and
restored Read Only. All three original Watches completed with one receipt
each. A separate 0.173.0 CLI and backend also passed discovery, Status,
Send and deduplication using this candidate.
[Backend verification](evidence/codex-0.175.0-backend.json)

Codex also added optional input-scoring metadata to the moderation envelope
of assistant messages. The recovered-answer reader follows the native
display directive and omits the private scores. The command approval,
file-change approval and blocking-question request/response types are
unchanged in the generated 0.173.0 and 0.175.0 bindings. Fixtures cover ordinary
text, show with a contact notice, hide, block and an unknown directive.
[Upstream protocol change](https://github.com/openai/codex/pull/63886)

## Scope

The terminal and backend tests used disposable sessions. A loopback
Responses provider supplied deterministic replies so the tests could verify
the native turns and exact results without using a paid model. Callbacks
were captured locally. Production accounts, external messaging delivery
and Cloud sessions were outside this verification.
[Codex 0.175.0 release notes](https://github.com/openai/codex/releases/tag/rust-v0.175.0)
