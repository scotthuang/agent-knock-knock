# Claude Code 2.1.331 managed completion

A managed request needs two independent observations. AKK must identify which
Claude input accepted the request, then identify the final parent-agent reply
for that input. AKK 0.16.30 handles two native record shapes that could leave
the monitor polling after Claude had finished.

| Observation | Evidence used | Result |
| --- | --- | --- |
| Claude saves a multiline paste in its cache | The bound session's unique native history record names a paste slot. AKK checks the private cache file's identity, full size, SHA-256 and exact bytes against the original request, then matches its native input UUID. | The original Send acquires a durable acceptance receipt. A missing, unsafe, changing or mismatched file supplies no proof. Conflicting inline text takes precedence. |
| The parent replies while a launched child is pending | The original acceptance receipt anchors the input. Native Agent launches and completed session-task notifications must match the task and the originating tool call. | The intermediate reply stays pending. The final parent reply can complete the original task after every recorded child has finished. |

## Evidence scope

The contributor replayed the original cache-backed incident locally. Their
live inline-paste check produced one final callback. For the async-agent
case, the contributor replayed the recorded session at two points with an
in-memory receiver. It saw no completion at the intermediate reply and one
final callback after resumption across repeated polls. These are separate
observations. The release verification uses synthetic records and a local
test transport for the combined path. See the [paste review](https://github.com/scotthuang/agent-knock-knock/pull/580) and the [async completion review](https://github.com/scotthuang/agent-knock-knock/pull/581).

## Review regressions

The combined callback case accepts a cache-backed multiline paste, removes
the cached copy, observes a pending child, then its native notification and
the resumed parent reply. Repeated polls claim one callback with that reply
and the original input UUID. Stock core 0.16.29 could not establish the
input UUID in the same synthetic case.

Independent review also found that the original #581 head missed final replies
when parallel tool results used sibling parent edges, an intermediate duration
omitted its optional pending count, or a durable reader already held the
accepted input receipt. The release exercises all three. A mismatched tool
owner, missing child notification, or receipt from a different thread still
supplies no final answer. For recovery, the fallback reader can retain the
initial acceptance while the child is pending. The dead-process reader can
recover the final only against the original verified acceptance.
