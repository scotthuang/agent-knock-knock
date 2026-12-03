# Claude Code 2.1.331 background handoff

The December 3, 2026 macOS verification used tclaude 0.1.12, Claude Code
2.1.331, Node 24.19.0 and disposable Herdr panes. AKK used an isolated Store
and a local `command_json_v1` receiver that acknowledged deliveries. Production
DSH and its messaging connector were outside this test. See
[issue #573](https://github.com/scotthuang/agent-knock-knock/issues/573).

## Real managed Send

The registry release (core 0.16.27) successfully delivered
`BG-CHECK-573-BASE` for Turn `turn-20261203T152516-ea6b80b6`. This
2.1.331 job wrote a manifest version, transcript path and private timeline.
Their presence varies between jobs on the same Claude version.

The patched monitor received a proven managed Send in a fresh pane. After
the first tool started, the operator entered `/background`. The public
inventory reported a working job and later a completed job. The monitor
matched the original input, recovered from limited observation and delivered
one final reply to the receiver. Reopening the monitor on the same Store
left the receipt count unchanged.

| Final build, original Turn `turn-20261203T154654-91ed93e3` | Observed value |
| --- | --- |
| Accepted input | `dfa652bd-c80d-489e-8c03-46e13d6160cd` |
| Public job and worker | `d418c8a8`, PID 18768, working → done |
| Completion evidence in the delivered message | `background_state_source=claude_agents_json` |
| Local receiver | One advisory, one final `BG-CHECK-573-FINAL` |
| Acknowledged delivery | `callback-delivery-e5b00999fd9411d454e182feacdb8dddf7dc76232f2876e558c8b2f49d0040c2`, 07:48:49 UTC |
| Monitor reopened | One final before and after, identical receipt log SHA-256, Turn idle, zero stalled events |

The isolated test tarball's SHA-256 was
`37fa19899147f2f1f335eb96e5895e13c0e5c9630590252593c37016df553ea7`.
All 438 runtime JavaScript files matched the fast-test build byte for byte.

## Replay with sparse job records

An isolated copy retained the real source and successor transcripts and
original accepted input UUID and request hash. The replay recalculated the
pre-Send file identity for the copy. It omitted the manifest version,
transcript path, private timeline and exited worker's registry row. With
the same successor's public `done` row, the installed 0.16.27 observer
returned `pending`. The patched observer read the public inventory twice
and returned `completed`, with `background_state_source=claude_agents_json`
and the original reply `BG-CHECK-573-BASE`. This controlled replay covers
the missing-evidence condition separately from the naturally completed jobs.

## Discovery and regression checks

Three discovery consumers shared one invocation of the actual configured
tclaude reader (2.01 s). A controlled reader process exceeded the 10 s
deadline, produced `claude_reader_timeout` once for that List invocation
and recovered on the next independent refresh. The monitor takes fresh
public samples outside the Store writer lock.

The fast tier covers both a parked foreground and an exited foreground,
worker exit and conflicting identity, a later task's completion, and a
public job changing between samples. Stopped and failed jobs remain
unconfirmed. `npm run test:fast` passed 3,627 tests on Node 24.19.0.
