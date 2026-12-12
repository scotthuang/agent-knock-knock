# Codex CLI 0.177.3 compatibility

AKK 0.16.31 supports Codex CLI 0.177.3 on the local shared backend and
with the reviewed tmux and Herdr terminal layouts. Pi 0.1.0-poc.39 and
DeepSeek Harness 0.1.0-rc.45 use that exact core.

## Reading terminal identity

On fresh 0.177.3 sessions in both terminal hosts, AKK 0.16.30 submitted
`/status` once but could not establish the foreground thread. Codex showed
the Overview tab. AKK had selected its older inline reader because it
recognized the tabbed report only for 0.175.0.

The inspection planner and the input guard now select the same tabbed
reader for Codex 0.x starting at 0.175.0. Each navigation key requires
a stable, styled report with the running version, expected active tab and
known shortcuts. AKK reads the directory from Configuration and the UUID
from Session. It checks the original empty composer again after Escape.
Herdr can redraw the single space after the prompt in bold. The status
comparison accepts this specific redraw only after proving the dim empty
placeholder. A typed draft or a changed placeholder still stops the read.
An unreviewed build can attempt this read and still carries an unverified
warning. The change grants no additional authority to answer questions or
approve commands on an unreviewed client/server pair.

## Input and permissions

A Full Access confirmation can leave an empty input box visible underneath.
The normal Send and status paths now treat the dialog as occupying input.
Recognizing it grants no approval action. Only the dedicated permission
flow checks the exact supported profile, warning, selection, styling and
caller confirmation before it can act.

In an isolated tmux session, cancelling the real confirmation kept the
session in Read Only. Replaying the captured dialog through a terminal
provider that intercepted all writes identified an attempted line clear
before the fix. After the fix, Send stopped before any keystroke. Tests
also cover a plain capture, both choices, and an old title without a live
dialog. The test did not enable Full Access.

The installed [0.177.3 release](https://github.com/openai/codex/releases/tag/rust-v0.177.3)
included GPT-6.3-Astra. AKK identified its empty composer at 80 columns,
distinguished typed placeholder text from an empty field, and changed the
reasoning effort from Low to Medium and back. Only verified visible choices
are offered. A separate folder trust prompt received no input.

[Terminal evidence](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.31/docs/evidence/codex-0.177.3-terminal.json)

## Native task and callback checks

The installed 0.175.0 and 0.177.3 binaries generated different
`thread/turns/list` bindings. An entry can now include a metadata page
and a nullable `clientTurnId`. AKK follows the turn page cursor and uses
the native turn ID to select the task. A regression fixture puts a
different result and a matching client ID on a newer turn to ensure
neither replaces the original turn.

A real 0.177.3 TUI and app-server pair passed discovery, first Send on
an empty thread, progress, final answer readback and duplicate suppression.
A native command approval wrote one fixture line. A blocking Plan-mode
question recorded the selected option. Three task Watches each produced
one local completion receipt. A 0.175.0 pair also passed the first-Send
and duplicate checks.

[Backend evidence](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.31/docs/evidence/codex-0.177.3-backend.json)

## Scope

These checks used macOS arm64, disposable local homes and a loopback
Responses fixture for deterministic model output. In separate physical
fallback runs on tmux 3.8 and Herdr 0.9.5, each terminal received one
task and the corresponding native thread recorded one completed turn
with the expected reply. Each terminal receipt alone confirmed only
dispatch of Enter. No production sessions or external message channels
were used. Async questions and mixed-version write restrictions were
checked with fixtures. Cloud sessions, paid models and a full native
lifecycle matrix were outside this run.
