# Codex CLI 0.180.0 compatibility

AKK 0.16.33 supports a Codex CLI 0.180.0 terminal with a 0.180.0 or
0.179.0 shared app-server. A CLI update can leave the existing server
running. Keep the session open. The Pi 0.1.0-poc.41 and DeepSeek Harness
0.1.0-rc.47 connectors both pin this core.

## Model selection

The 0.180.0 terminal shows `GPT-6.3 Astra`, while the native catalog
returns `GPT-6.3-Astra` with the ID `gpt-6.3-astra`. The old parser missed
the idle model and rejected the picker. The selected slash completion
now includes the model name as well. The previous static match stopped
before Enter.

AKK checks the dynamic completion against the active model footer and
requires the styled selection and exact composer. The footer, model menu
and reasoning menu share the reviewed label mapping. Missing, ambiguous
or hidden rows cannot authorize navigation. Older terminal profiles keep
their existing popup grammar.

## Session and backend identity

The version pair is directional. Drawing a terminal on 0.180.0 does not
change the identity of a running 0.179.0 server. After a backend change, read-only observation can
continue when the history still proves the original task. A reply to a
pending question requires the exact bound server version and an audited
pair. Refresh Status before a new operation. The pair grants no general permission
for other mixed versions.

The [0.180.0 release](https://github.com/openai/codex/releases/tag/rust-v0.180.0)
changes paginated result types and adds optional image deferral and
revision metadata. AKK reads fresh pages and follows exact thread and
turn IDs. A message's file environment is not the thread workspace.
A sandbox retry can reuse a command item with a new approval ID. The
previous approval cannot answer it.

## Verification on macOS arm64

- Generated TypeScript and JSON Schema from 0.177.3 and 0.180.0 with
  `codex app-server generate-ts` and `generate-json-schema`, with and
  without `--experimental`. The 16 reviewed requests gained no new
  required top-level parameter.
- Used isolated real Codex processes, private sockets and a deterministic
  loopback Responses fixture. Both backend combinations completed a first
  Send with public progress, a command approval and a blocking Plan
  question. Each produced three exact turns and three local completion
  receipts. Repeating the original request created no extra turn.
  The 0.177.3 pair also passed the first-task regression.
- On tmux 3.8 and Herdr 0.9.5, tabbed `/status` identified distinct
  threads in one workspace. With backend discovery suppressed in the
  harness, each terminal fallback wrote once and submitted once. A separate
  native read verified one completed turn per terminal. The raw Enter
  receipt alone did not prove acceptance.
- Tested model and permission menus on tmux. Replayed 80- and 200-column
  terminal captures, including a draft identical to the placeholder.
  An untrusted folder prompt received no input.
- Automated fixtures exercise exact backend pinning, authority drift,
  paginated reads, sandbox retries, asynchronous questions and modal
  safety. Live coverage excludes external models, production Gateway
  delivery, real messaging channels and unattended credentialed lifecycle
  smoke tests.

[Native receipts](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.33/docs/evidence/codex-0.180.0-native.json)
 · [Terminal observations](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.33/docs/evidence/codex-0.180.0-terminal.json)
 · [Generated protocol comparison](https://github.com/scotthuang/agent-knock-knock/blob/v0.16.33/docs/evidence/codex-0.180.0-protocol.json)
