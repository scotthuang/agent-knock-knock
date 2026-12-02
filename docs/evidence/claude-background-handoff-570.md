# Verifying a managed Claude Turn across a background handoff

[PR #570](https://github.com/scotthuang/agent-knock-knock/pull/570) follows a
task which AKK already submitted and Claude accepted in the foreground.
The callback belongs to that original Turn and controller. A window displaying
a daemon job can identify the current view. The accepted input UUID, request
hash, source handoff, matching successor and completion chain establish which
answer the controller may receive. The worker is observed read-only.

## Evidence from the device

The PR author reports a dedicated macOS run with Claude Code 2.1.303,
DSH connector rc.39, core 0.16.25 and the locally updated product code at
`ef565d1`. After a managed Send and a user-initiated `/background`, the
original controller received the expected fixed reply once. Later polls
produced no duplicate. The initial PR head on core 0.16.26 was `628faec`.
The release review used isolated fixtures for the subsequent fixes. The
author's run is the hardware evidence for the earlier build.

## Release review

Two fixture replays on `628faec` started with the correct answer already on
disk. Each reproduced a lost completion during delayed observation:

- A different, later human task was backgrounded. The original detector
  searched the entire successor transcript for another handoff and left the
  original task pending.
- The same job acquired a newer worker after its first completion. Checking
  the old answer's timestamp against the new worker's start time left it
  pending.

An unrelated empty job directory also obscured the matching daemon manifest.
The revised scan skips an empty directory, while an unreadable manifest, a
nonempty incomplete directory or two matching jobs still prevent attribution.

A separate outbox replay found that a passive window observation could tell
the controller that its Turn had moved to the displayed job. The advisory now
describes what the window shows. Original-task completion still needs the
accepted receipt and its matching source and successor records.

In both timing controls, restoring the original fixture immediately recovered the
expected answer. The release tests exercise both orderings, along with
conflicting job identities, incomplete completion evidence, later independent
answers and the originally reported out-of-order startup notice.

The final release assets include the tested source commit, exact package
digests and gate results. The release checks operate with isolated stores and
synthetic records; external messaging delivery is outside their scope.
