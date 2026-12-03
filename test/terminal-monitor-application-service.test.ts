import test from "node:test";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { observeManagedClaudeHandoff } from "../src/claude-background-continuation-cli.js";
import { createClaudeBackgroundContinuationFixture } from "./support/claude-background-continuation.js";
import { createTerminalRuntimeCliAdapter } from "../src/terminal-runtime-cli-adapter.js";
import { TerminalAgentBridge } from "../src/terminal-agent-bridge.js";
import { StaticTerminalControlProvider } from "../src/terminal-control-provider.js";
import { claudeMonitorIncident } from "./support/claude-monitor-incident.js";
import { claudeTerminalObservationError } from "../src/claude-terminal-agent-observation.js";
import assert from "node:assert/strict";
import { callbackRouteFingerprintForConversation } from
  "../src/callback-route-authority.js";
import type {
  CallbackExecutionResult,
  PreparedCallback
} from "../src/callback-outbox-service.js";
import type { Conversation } from "../src/protocol.js";
import type {
  TerminalCompletionEvidence,
  TerminalControlRef
} from "../src/terminal-agent-adapter.js";
import type {
  TerminalBridgeStatus,
  TerminalMonitorPoll
} from "../src/terminal-agent-bridge.js";
import {
  TERMINAL_INTERACTION_SCHEMA,
  TERMINAL_INTERACTION_SUBJECT_VERSION,
  TERMINAL_INTERACTION_VERSION
} from "../src/terminal-interaction-protocol.js";
import {
  pollTerminalMonitor,
  reconcileMonitorAcceptance,
  recordMonitorApprovalNotification,
  recordMonitorInteractionNotification,
  repairLaggingAcceptedMonitorAuthority,
  recoverPreparedMonitorSubmission,
  terminalMonitorStoreOperationTimeout
} from "../src/terminal-monitor-cli-adapter.js";
import {
  runTerminalMonitor,
  runTerminalMonitorWithStoreDeferral,
  type TerminalMonitorServicePorts
} from "../src/terminal-monitor-application-service.js";
import {
  terminalMonitorReconciliationEligibility,
  type TerminalMonitorEligibilityObservation
} from "../src/terminal-monitor-reconciliation-eligibility.js";
import { reconcileTerminalMonitorStateCandidate } from
  "../src/terminal-monitor-state-reconciliation-service.js";
import { isRecord } from "../src/value-guards.js";
import { retireAbsentAsyncQuestionInSnapshot } from "../src/terminal-monitor-interaction-store.js";
import { detectClaudeTranscriptAcceptance } from "../src/claude-local-transcript-provider.js";
import { TerminalAcceptanceApplicationService } from "../src/terminal-acceptance-application-service.js";
import { detectorDiagnostic, prepareDetectorNotification } from "../src/terminal-monitor-diagnostic-notification.js";
import { createTerminalIdentityAuthorityCliAdapter } from "../src/terminal-identity-authority-cli-adapter.js";
import { TerminalDispatchRecoveryService } from "../src/terminal-dispatch-recovery-service.js";
import { terminalControlEvidence } from "../src/terminal-control-ref.js";
import { verifiedDeadTerminalAgentProcessEvidenceId } from "../src/verified-dead-agent-policy.js";

const CONTROL: TerminalControlRef = {
  kind: "tmux",
  target: "monitor:0.1",
  session: "monitor",
  window: 0,
  pane: 1,
  panePid: 4242,
  currentPath: "/workspace",
  capabilities: []
};

const COMPLETION: TerminalCompletionEvidence = {
  source: "durable",
  outcome: "success",
  text: "done",
  id: "completion-1",
  metadata: { context_match: "exact" }
};

function conversation(
  takeover: Record<string, unknown> = {},
  status: Conversation["status"] = "waiting_for_agent"
): Conversation {
  return {
    session_id: "session-1",
    turn_id: "turn-1",
    conversation_id: "turn-1",
    user_request: "do work",
    openclaw_session: "openclaw-1",
    claude_session: "codex-1",
    executor: {
      kind: "codex",
      actor: "codex",
      session: "codex-1",
      display_name: "Codex",
      transport: "tmux"
    },
    workspace: "/workspace",
    status,
    response_rounds_used: 0,
    soft_limit: 5,
    hard_limit: 10,
    created_at: "1970-01-01T00:00:00.000Z",
    updated_at: "1970-01-01T00:00:00.000Z",
    native_session_takeover: {
      terminal_bridge: true,
      terminal_bridge_message_id: "message-1",
      terminal_bridge_started_at: "1970-01-01T00:00:00.000Z",
      terminal_bridge_last_activity_at: "1970-01-01T00:00:00.000Z",
      ...takeover
    }
  };
}

function status(
  approvalState: TerminalBridgeStatus["approval_state"] = {
    scanned: true,
    blocked: false,
    approvable: false
  }
): TerminalBridgeStatus {
  return {
    provider: "tmux",
    target: CONTROL.target,
    agent: "codex",
    reachable: true,
    capabilities: {} as TerminalBridgeStatus["capabilities"],
    activity_state: "idle",
    activity_reason: "idle",
    approval_state: approvalState,
    screen: { digest: "screen-1" }
  };
}

const INTERACTION_FINGERPRINT = "a".repeat(64);
const INTERACTION_SURFACE_ID = `tis_${"b".repeat(40)}`;

function interactionStatus(input: {
  agent?: "codex" | "claude";
  fingerprint?: string;
  interactionId?: string;
  questionId?: string;
  surfaceId?: string;
  kind?: "questionnaire" | "async_question";
} = {}): TerminalBridgeStatus {
  const agent = input.agent ?? "codex";
  const kind = input.kind ?? "questionnaire";
  return {
    ...status(),
    agent,
    activity_state: kind === "async_question" ? "working" : "unknown",
    activity_reason: `native ${kind} visible`,
    screen: { digest: "screen-question" },
    interaction_prompt_fingerprint:
      input.fingerprint ?? INTERACTION_FINGERPRINT,
    interaction_surface_id: input.surfaceId ?? INTERACTION_SURFACE_ID,
    interaction_state: {
      schema: TERMINAL_INTERACTION_SCHEMA,
      version: TERMINAL_INTERACTION_VERSION,
      interaction_id: input.interactionId ?? "interaction-1",
      turn_id: "turn-1",
      agent,
      kind,
      state: "pending",
      step: { index: 1, total: 1 },
      questions: [{
        question_id: input.questionId ?? "question-1",
        prompt: "Choose a color",
        response_kind: "single_select",
        required: true,
        options: [
          { option_id: "red", label: "Red" },
          { option_id: "blue", label: "Blue" }
        ]
      }],
      ...(kind === "async_question"
        ? {
            delivery_modes: [
              "steer_current_turn" as const,
              "queue_next_turn" as const
            ]
          }
        : {}),
      expires_at: "2099-01-01T00:00:00.000Z",
      capabilities: {
        respond: true,
        batch_response: false,
        free_text: false,
        multi_select: false
      }
    }
  };
}

function subjectAwareInteractionStatus(): TerminalBridgeStatus {
  const legacy = interactionStatus();
  const projection = legacy.interaction_state!;
  return {
    ...legacy,
    interaction_state: {
      schema: TERMINAL_INTERACTION_SCHEMA,
      version: TERMINAL_INTERACTION_SUBJECT_VERSION,
      interaction_id: projection.interaction_id,
      subject: {
        kind: "managed_turn",
        turn_id: "turn-1",
        message_id: "message-1"
      },
      agent: projection.agent,
      kind: projection.kind,
      state: projection.state,
      step: projection.step,
      questions: projection.questions,
      ...(projection.delivery_modes === undefined
        ? {}
        : { delivery_modes: projection.delivery_modes }),
      expires_at: projection.expires_at,
      surface_id: INTERACTION_SURFACE_ID,
      prompt_fingerprint: INTERACTION_FINGERPRINT,
      response_authority: "executable",
      capabilities: projection.capabilities
    }
  };
}

function fakePrepared(owner: Conversation): PreparedCallback {
  return {
    outcome: "record_only",
    conversation: owner,
    message: {
      id: "callback-1",
      ts: owner.updated_at,
      conversation_id: owner.conversation_id,
      session_id: owner.session_id,
      turn_id: owner.turn_id,
      from: owner.executor.actor,
      to: "openclaw",
      type: "done",
      requires_response: false,
      round: 0,
      max_rounds: owner.soft_limit,
      body: "done",
      metadata: {}
    }
  };
}

function callbackResult(owner: Conversation): CallbackExecutionResult {
  return {
    delivered: true,
    duplicate: false,
    conversation: owner,
    message: { id: "callback-1" }
  };
}

function fakePorts(
  trace: string[],
  initial: Conversation
): TerminalMonitorServicePorts {
  let current = initial;
  return {
    state: {
      load: () => {
        trace.push("state.load");
        return current;
      },
      appendEvent: (event) => trace.push(`event:${event.event}`),
      markStalled: (reason) => {
        trace.push("state.markStalled");
        current = { ...current, status: "stalled", stalled_reason: reason };
        return current;
      },
      persistActivity: (input) => {
        trace.push("state.persistActivity");
        current = input.conversation;
        return current;
      },
      persistDetectorDiagnostic: () => ({ conversation: current }),
      markApprovalPromptCleared: () => ({
        conversation: current,
        marked: false
      }),
      recordApprovalNotification: () => {
        trace.push("approval.record");
        return { conversation: current, duplicate: true, stale: false };
      },
      recordInteractionNotification: () => {
        trace.push("interaction.record");
        return { conversation: current, duplicate: true, stale: false };
      }
    },
    authority: {
      initialize: () => {},
      terminalControl: () => CONTROL,
      submission: (owner) => {
        const takeover = isRecord(owner.native_session_takeover)
          ? owner.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      },
      isWaitingForAgent: (value) => value === "waiting_for_agent",
      isProcessAlive: () => false,
      markAcceptanceUncertain: ({ conversation: owner }) => owner,
      reconcileAcceptance: async (input) => input.apply({ outcome: "pending" }),
      recoverPreparedSubmission: async ({ conversation: owner }) => owner,
      repairLaggingAcceptedAuthority: async ({ conversation: owner }) => owner,
      assertBindingCurrent: () => trace.push("binding.assert"),
      bindingSuperseded: () => undefined,
      storeOperationTimeout: () => undefined,
      storeLeaseTimeout: () => undefined,
      observeBackgroundContinuation: async () => undefined,
      poll: async () => {
        throw new Error("test did not provide a monitor poll");
      }
    },
    callbacks: {
      prepareCompletion: ({ conversation: owner }) => {
        trace.push("completion.prepare");
        return {
          claimed: true,
          conversation: owner,
          prepared: fakePrepared(owner)
        };
      },
      verifiedDead: async () => {
        trace.push("death.verify");
        return { stalled: false, conversation: current };
      },
      run: (prepared) => {
        trace.push("callback.run");
        return callbackResult(prepared.conversation);
      },
      emit: () => trace.push("callback.emit")
    },
    runtime: {
      now: () => {
        trace.push("clock.now");
        return new Date(0);
      },
      nowMs: () => {
        trace.push("clock.nowMs");
        return 0;
      },
      pid: () => 99,
      sleep: () => trace.push("sleep"),
      log: (_level, event) => trace.push(`log:${event}`),
      exitAfterApprovalCallback: () => false,
      exit: (code) => {
        throw new Error(`unexpected exit ${code}`);
      }
    },
    presentation: {
      emit: (result) => trace.push(`present:${result.kind}`)
    }
  };
}

function restartEligibility(
  owner: Conversation,
  ledger: Record<string, unknown>
) {
  const staged = terminalMonitorReconciliationEligibility(owner);
  let step = staged.next();
  while (!step.done) {
    const request = step.value;
    let observation: TerminalMonitorEligibilityObservation;
    switch (request.kind) {
      case "control":
        observation = { kind: "control", terminalControl: CONTROL };
        break;
      case "dispatch":
        observation = { kind: "dispatch", ledger };
        break;
      case "store":
        observation = { kind: "store", storeDir: "/store" };
        break;
      case "runtime":
        observation = {
          kind: "runtime",
          runtime: { pid: 4201, cwd: "/workspace" }
        };
        break;
      case "deferred":
        throw new Error("restart fixture has no deferred transfer");
    }
    step = staged.next(observation);
  }
  return step.value;
}

async function reconcileRestartCandidate(
  owner: Conversation,
  ledger: Record<string, unknown>
) {
  return reconcileTerminalMonitorStateCandidate({
    storeDir: "/store",
    listed: owner,
    paths: {
      statePath: "/store/conversations/turn-1/state.json",
      logPath: "/store/conversations/turn-1/events.ndjson"
    },
    includeCallbackRecovery: false,
    ports: {
      state: { isTerminalBridge: () => true },
      completion: {
        settleLocal: () => ({ handled: false }),
        verifiedDead: async ({ conversation: candidate }) => ({
          stalled: false,
          conversation: candidate
        })
      },
      callbacks: {
        reconcile: () => ({ handled: false }),
        run: () => { throw new Error("restart fixture has no callback"); }
      },
      authority: {
        migrateIdentity: async (candidate) => candidate,
        recoverSubmissionRetry: async (_storeDir, candidate) => candidate,
        recoverDeferred: async (_storeDir, candidate) => candidate,
        recoverVirgin: async (candidate) => candidate,
        assertBindingCurrent: () => undefined,
        eligibility: (candidate) => restartEligibility(candidate, ledger)
      }
    }
  });
}

const CONFIGURATION = {
  pollIntervalMs: 50,
  timeoutMinutes: 5,
  hardTimeoutMinutes: 60,
  activityPersistIntervalMs: 1_000
};

test("replaced generation exits before configuration and effect initialization", async () => {
  const trace: string[] = [];
  const owner = conversation({ terminal_bridge_message_id: "message-2" });
  const ports = fakePorts(trace, owner);
  ports.authority.initialize = () => trace.push("authority.initialize");

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => {
      trace.push("configuration");
      return CONFIGURATION;
    },
    lifecycle: { startedRecorded: false },
    ports
  });

  assert.ok(!trace.includes("configuration"));
  assert.ok(!trace.includes("authority.initialize"));
  assert.ok(trace.includes("present:generation_replaced"));
});

test("monitor application preserves poll -> activity -> stable completion callback order", async () => {
  const trace: string[] = [];
  const owner = conversation();
  const ports = fakePorts(trace, owner);
  let polls = 0;
  ports.authority.poll = async () => {
    trace.push(`poll:${++polls}`);
    return {
      kind: "observed",
      poll: { status: status(), completion: COMPLETION }
    };
  };

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.equal(polls, 2);
  assert.deepEqual(
    trace.filter((item) =>
      item.startsWith("poll:") ||
      ["completion.prepare", "callback.run", "death.verify"].includes(item)
    ),
    ["poll:1", "poll:2", "completion.prepare", "callback.run"]
  );
});

test("monitor application reconciles a live dispatcher before any terminal poll", async () => {
  const trace: string[] = [];
  const waiting = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "text_injected",
      dispatcher_pid: 7331
    }
  });
  const stopped = { ...waiting, status: "idle" as const };
  const ports = fakePorts(trace, waiting);
  let loads = 0;
  ports.state.load = () => {
    trace.push("state.load");
    return loads++ === 0 ? waiting : stopped;
  };
  ports.authority.isProcessAlive = (pid) => {
    trace.push(`process:${pid}`);
    return true;
  };
  ports.authority.poll = async () => {
    trace.push("poll");
    return { kind: "observed", poll: { status: status() } };
  };

  await runTerminalMonitor({
    initialConversation: waiting,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.deepEqual(trace.filter((item) =>
    item === "state.load" || item === "sleep" || item === "poll" ||
    item.startsWith("process:") || item.startsWith("present:")
  ), [
    "state.load",
    "process:7331",
    "sleep",
    "state.load",
    "present:conversation_no_longer_waiting"
  ]);
});

test("acceptance reconciliation applies every terminal outcome before lock release", async () => {
  for (const outcome of ["not_accepted", "uncertain"] as const) {
    const trace: string[] = [];
    const owner = conversation({
      terminal_bridge_submission: {
        message_id: "message-1",
        status: "enter_dispatched",
        dispatcher_pid: 7331
      }
    });
    const ports = fakePorts(trace, owner);
    ports.authority.markAcceptanceUncertain = ({ conversation: current }) => {
      trace.push("uncertain.write");
      return current;
    };
    ports.authority.reconcileAcceptance = (input) =>
      reconcileMonitorAcceptance({
        terminalControl: input.terminalControl,
        acquireTerminal: () => {
          trace.push("terminal.acquire");
          return () => trace.push("terminal.release");
        },
        reconcile: async () => {
          trace.push("acceptance.reconcile");
          if (outcome === "uncertain") {
            throw new Error("acceptance failed");
          }
          return { outcome: "not_accepted", conversation: owner };
        },
        apply: input.apply,
        recover: input.recover
      });

    await runTerminalMonitor({
      initialConversation: owner,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle: { startedRecorded: true },
      ports
    });

    assert.deepEqual(trace.filter((item) =>
      item.startsWith("terminal.") ||
      item === "acceptance.reconcile" ||
      item === "uncertain.write" ||
      item.startsWith("present:submission_")
    ), outcome === "not_accepted"
      ? [
          "terminal.acquire",
          "acceptance.reconcile",
          "present:submission_not_accepted",
          "terminal.release"
        ]
      : [
          "terminal.acquire",
          "acceptance.reconcile",
          "uncertain.write",
          "present:submission_uncertain",
          "terminal.release"
        ]);
  }
});

test("pending acceptance releases the terminal lock before poll backoff", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "enter_dispatched",
      dispatcher_pid: 7331
    }
  });
  const stopped = { ...owner, status: "idle" as const };
  const ports = fakePorts(trace, owner);
  let loads = 0;
  ports.state.load = () => loads++ === 0 ? owner : stopped;
  ports.authority.reconcileAcceptance = (input) =>
    reconcileMonitorAcceptance({
      terminalControl: input.terminalControl,
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      reconcile: async () => {
        trace.push("acceptance.reconcile");
        return { outcome: "pending" };
      },
      apply: input.apply,
      recover: input.recover
    });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.deepEqual(trace.filter((item) =>
    item.startsWith("terminal.") || item === "acceptance.reconcile" ||
    item === "sleep"
  ), [
    "terminal.acquire",
    "acceptance.reconcile",
    "terminal.release",
    "sleep"
  ]);
});

test("verified death probe runs before a fresh timeout clock read", async () => {
  const trace: string[] = [];
  const owner = conversation();
  const ports = fakePorts(trace, owner);
  const clock = [0, 70_000];
  ports.runtime.nowMs = () => {
    const value = clock.shift() ?? 70_000;
    trace.push(`clock.nowMs:${value}`);
    return value;
  };
  ports.authority.poll = async () => {
    trace.push("poll");
    return { kind: "observed", poll: { status: status() } };
  };

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => ({ ...CONFIGURATION, hardTimeoutMinutes: 1 }),
    lifecycle: { startedRecorded: true },
    ports
  });

  const selected = trace.filter((item) =>
    item === "poll" || item === "death.verify" ||
    item === "clock.nowMs:70000" || item === "state.markStalled" ||
    item === "event:terminal_bridge_hard_timeout_reached"
  );
  assert.deepEqual(selected, [
    "poll",
    "death.verify",
    "clock.nowMs:70000",
    "event:terminal_bridge_hard_timeout_reached",
    "state.markStalled"
  ]);
});

test("question and error approval events expose the right facts before recording", async () => {
  for (const kind of ["question", "error"] as const) {
    const trace: string[] = [];
    const owner = conversation();
    const ports = fakePorts(trace, owner);
    const approval = {
      scanned: true,
      blocked: true,
      approvable: kind === "question",
      fingerprint: "approval-fingerprint"
    } as TerminalBridgeStatus["approval_state"];
    const approvalEvents: Array<Record<string, unknown>> = [];
    let recorded: { kind: "question" | "error"; fingerprint?: string; reason?: string }
      | undefined;
    ports.state.appendEvent = (event) => {
      trace.push(`event:${event.event}`);
      if (event.event.startsWith("terminal_bridge_approval_")) {
        approvalEvents.push(event as Record<string, unknown>);
      }
    };
    ports.state.recordApprovalNotification = (input) => {
      trace.push("approval.record");
      recorded = input;
      return { conversation: owner, duplicate: true, stale: false };
    };
    ports.authority.poll = async () => ({
      kind: "observed",
      poll: { status: status(approval) }
    });

    await runTerminalMonitor({
      initialConversation: owner,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle: { startedRecorded: true },
      ports
    });

    assert.equal(approvalEvents.length, 1);
    const event = approvalEvents[0];
    if (kind === "question") {
      assert.equal(event.event, "terminal_bridge_approval_detected");
      assert.equal(event.fingerprint, "approval-fingerprint");
      assert.equal(Object.hasOwn(event, "reason"), false);
    } else {
      assert.equal(event.event, "terminal_bridge_approval_not_approvable");
      assert.equal(Object.hasOwn(event, "fingerprint"), false);
      assert.equal(typeof event.reason, "string");
    }
    assert.equal(recorded?.kind, kind);
    assert.equal(recorded?.fingerprint, "approval-fingerprint");
    assert.equal(recorded?.reason, event.reason);
    assert.ok(trace.indexOf(`event:${event.event}`) < trace.indexOf("approval.record"));
  }
});

test("native questionnaire callback runs before completion and uses its own notification path", async () => {
  const trace: string[] = [];
  const owner: Conversation = {
    ...conversation({
      terminal_bridge_pre_send_screen_fingerprint: "screen-before"
    }),
    claude_session: "claude-1",
    executor: {
      kind: "claude",
      actor: "claude-code",
      session: "claude-1",
      display_name: "Claude Code",
      transport: "tmux"
    }
  };
  const recordedOwner: Conversation = {
    ...owner,
    native_session_takeover: {
      ...(owner.native_session_takeover as Record<string, unknown>),
      terminal_bridge_interaction_notification: {
        prompt_fingerprint: INTERACTION_FINGERPRINT
      }
    },
    callback_delivery: { kind: "interaction_notification", status: "pending" }
  };
  const ports = fakePorts(trace, owner);
  let emitted: CallbackExecutionResult | undefined;
  ports.state.recordInteractionNotification = () => {
    trace.push("interaction.record");
    return {
      conversation: recordedOwner,
      duplicate: false,
      stale: false,
      recorded: { prepared: fakePrepared(recordedOwner) }
    };
  };
  ports.callbacks.emit = (result) => {
    trace.push("callback.emit");
    emitted = result;
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: {
      status: interactionStatus({ agent: "claude" }),
      completion: COMPLETION
    }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.deepEqual(trace.filter((item) =>
    item === "event:terminal_bridge_interaction_detected" ||
    item === "interaction.record" ||
    item === "callback.run" ||
    item === "callback.emit" ||
    item === "completion.prepare"
  ), [
    "interaction.record",
    "event:terminal_bridge_interaction_detected",
    "callback.run",
    "callback.emit"
  ]);
  assert.equal(emitted?.conversation.native_session_takeover, undefined);
  assert.equal(emitted?.conversation.callback_delivery, undefined);
  assert.doesNotMatch(JSON.stringify(emitted), /prompt_fingerprint/u);
});

test("unanswered async question callback failure does not stop monitoring or duplicate notification", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  });
  const recordedOwner: Conversation = {
    ...owner,
    native_session_takeover: {
      ...(owner.native_session_takeover as Record<string, unknown>),
      terminal_bridge_interaction_notification: {
        terminal_bridge_message_id: "message-1",
        interaction_id: "interaction-1",
        prompt_fingerprint: INTERACTION_FINGERPRINT,
        surface_id: INTERACTION_SURFACE_ID
      }
    },
    callback_notification_delivery: {
      kind: "interaction_notification", status: "failed"
    }
  };
  const ports = fakePorts(trace, owner);
  let current = owner;
  ports.state.load = () => current;
  let deliveries = 0;
  ports.callbacks.run = (prepared) => {
    trace.push("callback.run");
    if (++deliveries === 1) throw new Error("notification transport unavailable");
    return callbackResult(prepared.conversation);
  };
  ports.state.recordInteractionNotification = (input) => {
    trace.push("interaction.record");
    assert.equal(input.terminalStatus.activity_state, "working");
    assert.equal(input.terminalStatus.interaction_state?.kind, "async_question");
    const duplicate = current === recordedOwner;
    current = recordedOwner;
    return {
      conversation: recordedOwner,
      duplicate,
      stale: false,
      recorded: { prepared: fakePrepared(recordedOwner) }
    };
  };
  let polls = 0;
  ports.authority.poll = async () => {
    assert.ok(++polls < 8, "monitor must finish after the native task completes");
    return {
      kind: "observed",
      poll: polls <= 2
        ? { status: interactionStatus({ kind: "async_question" }) }
        : polls === 3
          ? { status: { ...status(), activity_state: "working" } }
          : { status: status(), completion: COMPLETION }
    };
  };

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.ok(trace.includes("event:terminal_bridge_interaction_detected"));
  assert.ok(trace.includes("callback.run"));
  assert.equal(trace.filter((event) => event === "interaction.record").length, 2);
  assert.equal(deliveries, 2, "one optional notification and one completion");
  assert.equal(trace.includes("completion.prepare"), true);
  assert.equal(current.status, "waiting_for_agent");
  assert.ok(trace.includes("log:terminal_bridge_async_question_callback_deferred"));
});

test("an async notification deferred by its outbox does not hide durable completion", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  });
  const ports = fakePorts(trace, owner);
  ports.state.recordInteractionNotification = () => ({
    conversation: owner, duplicate: false, stale: true
  });
  let polls = 0;
  ports.authority.poll = async () => {
    assert.ok(++polls < 8);
    return {
      kind: "observed",
      poll: {
        status: interactionStatus({ kind: "async_question" }),
        completion: COMPLETION
      }
    };
  };
  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });
  assert.equal(trace.includes("completion.prepare"), true);
  assert.equal(trace.includes("event:terminal_bridge_interaction_detected"), false);
});

test("uncertain async answer retains read-only monitoring through exact task completion", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before",
    terminal_bridge_interaction_dispatch: {
      state: "uncertain",
      interaction_id: "interaction-1",
      terminal_bridge_message_id: "message-1"
    }
  });
  const ports = fakePorts(trace, owner);
  const pending = interactionStatus({ kind: "async_question" });
  const uncertain: TerminalBridgeStatus = {
    ...pending,
    interaction_state: {
      ...pending.interaction_state!,
      state: "response_uncertain",
      capabilities: {
        ...pending.interaction_state!.capabilities,
        respond: false
      }
    }
  };
  let polls = 0;
  ports.authority.poll = async () => {
    assert.ok(++polls < 6);
    return {
      kind: "observed",
      poll: polls === 1
        ? { status: uncertain }
        : { status: status(), completion: COMPLETION }
    };
  };

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.ok(polls >= 3);
  assert.equal(trace.filter((item) => item === "completion.prepare").length, 1);
  assert.equal(trace.filter((item) => item === "callback.run").length, 1);
  assert.equal(trace.includes("state.markStalled"), false);
  assert.equal(trace.includes("present:conversation_no_longer_waiting"), false);
});

test("async monitor callback describes optional input without asking the Turn to wait", () => {
  const observed = interactionStatus({ kind: "async_question" });
  const projection = observed.interaction_state!;
  const owner = conversation({
    terminal_bridge_interaction_notification: {
      interaction_id: projection.interaction_id,
      question_id: projection.questions[0]!.question_id,
      surface_id: INTERACTION_SURFACE_ID,
      interaction_state: projection
    }
  });
  let prepared = false;
  recordMonitorInteractionNotification({
    conversation: owner,
    executor: owner.executor,
    terminalControl: CONTROL,
    terminalStatus: observed,
    currentMessageId: "message-1",
    interactionId: projection.interaction_id,
    questionId: projection.questions[0]!.question_id,
    fingerprint: INTERACTION_FINGERPRINT,
    surfaceId: INTERACTION_SURFACE_ID,
    ports: {
      record: ({ onRecorded }) => ({
        conversation: owner,
        duplicate: false,
        stale: false,
        recorded: onRecorded(owner)
      }),
      prepare: (input) => {
        prepared = true;
        assert.equal(input.requiresResponse, false);
        assert.match(input.body, /optional async question and continues working/u);
        assert.match(input.body, /agent_knock_knock_respond_interaction/u);
        return { prepared: fakePrepared(owner) };
      }
    }
  });
  assert.equal(prepared, true);
});

test("exact async absence retires only the same unreserved notification snapshot", () => {
  const owner = conversation({
    terminal_bridge_interaction_notification: {
      terminal_bridge_message_id: "message-1",
      interaction_id: "interaction-1",
      prompt_fingerprint: INTERACTION_FINGERPRINT,
      callback_message_id: "question-callback",
      interaction_state: { kind: "async_question" }
    }
  });
  owner.callback_delivery = { kind: "lifecycle", status: "delivered" };
  owner.callback_notification_delivery = {
    kind: "interaction_notification", status: "failed",
    message: {
      id: "question-callback",
      metadata: {
        source: "terminal_bridge", reason: "interaction_required",
        interaction_state: { interaction_id: "interaction-1", turn_id: "turn-1" }
      }
    }
  };
  const now = "1970-01-01T00:01:00.000Z";
  assert.strictEqual(retireAbsentAsyncQuestionInSnapshot(owner, owner, false, now), owner);
  const retired = retireAbsentAsyncQuestionInSnapshot(owner, owner, true, now);
  assert.equal((retired.native_session_takeover as Record<string, unknown>)
    .terminal_bridge_interaction_notification, undefined);
  assert.equal((retired.callback_notification_delivery as Record<string, unknown>)
    .status, "superseded");
  assert.strictEqual(retired.callback_delivery, owner.callback_delivery);
  assert.equal(retired.status, "waiting_for_agent");
  const changed = { ...owner, updated_at: now };
  assert.strictEqual(retireAbsentAsyncQuestionInSnapshot(changed, owner, true, now), changed);
  for (const state of ["reserved", "uncertain"]) {
    const reserved = {
      ...owner,
      native_session_takeover: {
        ...(owner.native_session_takeover as Record<string, unknown>),
        terminal_bridge_interaction_dispatch: { state }
      }
    };
    assert.strictEqual(retireAbsentAsyncQuestionInSnapshot(reserved, reserved, true, now), reserved);
  }
});

test("monitor withdraws stale async notification only after positive complete-frame absence", async () => {
  const trace: string[] = [];
  let current = conversation({
    terminal_bridge_interaction_notification: {
      interaction_state: { kind: "async_question" }
    }
  });
  const owner = current;
  const ports = fakePorts(trace, current);
  ports.state.load = () => current;
  let retired = 0;
  ports.state.retireAsyncInteractionNotification = ({ absenceProven }) => {
    assert.equal(absenceProven, true);
    retired += 1;
    current = conversation();
    return current;
  };
  let polls = 0;
  ports.authority.poll = async () => {
    assert.ok(++polls < 8);
    const observed = { ...status(), activity_state: "working" as const };
    if (polls === 1) assert.equal(retired, 0);
    if (polls === 2) {
      assert.equal(retired, 0, "missing offer alone is not proof of disappearance");
      observed.screen = { ...observed.screen, async_question_absent: true };
    }
    return { kind: "observed", poll: {
      status: observed,
      ...(polls > 2 ? { completion: COMPLETION } : {})
    } };
  };
  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });
  assert.equal(retired, 1);
  assert.ok(trace.includes("completion.prepare"));
});

test("monitor consumes v2 ownership internally and persists managed compatibility v1", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  });
  const ports = fakePorts(trace, owner);
  ports.state.recordInteractionNotification = (input) => {
    trace.push("interaction.record");
    assert.equal(input.terminalStatus.interaction_state?.version, 1);
    assert.equal(input.terminalStatus.interaction_state?.turn_id, "turn-1");
    return {
      conversation: owner,
      duplicate: false,
      stale: false,
      recorded: { prepared: fakePrepared(owner) }
    };
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: { status: subjectAwareInteractionStatus() }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.ok(trace.includes("interaction.record"));
  assert.ok(trace.includes("callback.run"));
});

test("a consumed native questionnaire fingerprint is never replayed", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before",
    terminal_bridge_last_interaction_message_id: "message-1",
    terminal_bridge_last_interaction_id: "interaction-1",
    terminal_bridge_last_interaction_fingerprint: INTERACTION_FINGERPRINT,
    terminal_bridge_last_interaction_at: "1970-01-01T00:00:00.000Z"
  });
  const stopped = { ...owner, status: "idle" as const };
  const ports = fakePorts(trace, owner);
  let loads = 0;
  ports.state.load = () => {
    trace.push("state.load");
    return loads++ === 0 ? owner : stopped;
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: { status: interactionStatus() }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.equal(trace.includes("interaction.record"), false);
  assert.ok(trace.includes(
    "log:terminal_bridge_consumed_interaction_screen_still_visible"
  ));
});

test("a questionnaire without an exact private surface claim is not notified", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  });
  const stopped = { ...owner, status: "idle" as const };
  const withoutSurface = interactionStatus();
  delete withoutSurface.interaction_surface_id;
  const ports = fakePorts(trace, owner);
  let loads = 0;
  ports.state.load = () => {
    trace.push("state.load");
    return loads++ === 0 ? owner : stopped;
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: { status: withoutSurface }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.equal(trace.includes("interaction.record"), false);
  assert.ok(trace.includes("log:terminal_bridge_interaction_not_actionable"));
});

test("a distinct questionnaire step after a consumed response is notified", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before",
    terminal_bridge_last_interaction_message_id: "message-1",
    terminal_bridge_last_interaction_id: "interaction-1",
    terminal_bridge_last_interaction_fingerprint: INTERACTION_FINGERPRINT,
    terminal_bridge_last_interaction_at: "1970-01-01T00:00:00.000Z"
  });
  const ports = fakePorts(trace, owner);
  ports.state.recordInteractionNotification = () => {
    trace.push("interaction.record");
    return {
      conversation: owner,
      duplicate: false,
      stale: false,
      recorded: { prepared: fakePrepared(owner) }
    };
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: {
      status: interactionStatus({
        fingerprint: "b".repeat(64),
        interactionId: "interaction-2",
        questionId: "question-2"
      })
    }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.ok(trace.includes("interaction.record"));
  assert.ok(trace.includes("callback.run"));
});

test("a cancelling Turn never creates a questionnaire callback", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  }, "cancelling");
  const cancelled = { ...owner, status: "cancelled" as const };
  const ports = fakePorts(trace, owner);
  let loads = 0;
  ports.state.load = () => {
    trace.push("state.load");
    return loads++ === 0 ? owner : cancelled;
  };
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: { status: interactionStatus() }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.equal(trace.includes("interaction.record"), false);
  assert.equal(trace.includes("callback.run"), false);
});

test("manual multi-select projection notifies without stopping managed monitoring", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before"
  });
  const manual = interactionStatus();
  manual.interaction_state = {
    ...manual.interaction_state!,
    state: "manual_required",
    questions: [{
      question_id: "question-multi",
      prompt: "Choose several colors",
      response_kind: "multi_select",
      required: true,
      options: [
        { option_id: "red", label: "Red" },
        { option_id: "blue", label: "Blue" }
      ]
    }],
    capabilities: {
      respond: false,
      batch_response: false,
      free_text: false,
      multi_select: true
    }
  };
  const ports = fakePorts(trace, owner);
  ports.state.recordInteractionNotification = () => {
    trace.push("interaction.record");
    return {
      conversation: owner,
      duplicate: false,
      stale: false,
      recorded: { prepared: fakePrepared(owner) }
    };
  };
  let polls = 0;
  ports.authority.poll = async () => {
    polls += 1;
    return {
      kind: "observed",
      poll: polls === 1
        ? { status: manual }
        : { status: status(), completion: COMPLETION }
    };
  };

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.equal(trace.includes("interaction.record"), true);
  assert.equal(trace.includes("callback.run"), true);
  assert.equal(trace.includes("callback.emit"), false);
  assert.equal(trace.includes(
    "event:terminal_bridge_interaction_manual_required"
  ), true);
  assert.equal(trace.includes(
    "event:terminal_bridge_interaction_manual_notification_dispatched"
  ), true);
  assert.equal(trace.includes("completion.prepare"), true);
});

test("monitor continues when interaction response is consumed during callback delivery", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before",
    terminal_bridge_interaction_notification: {
      interaction_id: "interaction-1"
    }
  });
  const consumed = conversation({
    terminal_bridge_pre_send_screen_fingerprint: "screen-before",
    terminal_bridge_last_interaction_message_id: "message-1",
    terminal_bridge_last_interaction_id: "interaction-1",
    terminal_bridge_last_interaction_fingerprint: INTERACTION_FINGERPRINT,
    terminal_bridge_last_activity_at: "1970-01-01T00:00:01.000Z",
    terminal_bridge_last_activity_reason: "interactive response dispatched"
  });
  const stopped = { ...consumed, status: "idle" as const };
  const ports = fakePorts(trace, owner);
  let loads = 0;
  ports.state.load = () => {
    trace.push("state.load");
    return [owner, consumed, stopped][loads++] ?? stopped;
  };
  ports.state.recordInteractionNotification = () => ({
    conversation: owner,
    duplicate: false,
    stale: false,
    recorded: { prepared: fakePrepared(owner) }
  });
  ports.authority.poll = async () => ({
    kind: "observed",
    poll: { status: interactionStatus() }
  });

  await runTerminalMonitor({
    initialConversation: owner,
    expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION,
    lifecycle: { startedRecorded: true },
    ports
  });

  assert.ok(trace.includes(
    "event:terminal_bridge_monitor_continued_after_interaction"
  ));
  assert.equal(trace.includes("callback.emit"), false);
});

test("interaction outbox recovery reuses the persisted immutable projection", () => {
  const storedStatus = interactionStatus();
  const storedProjection = storedStatus.interaction_state!;
  const currentStatus: TerminalBridgeStatus = {
    ...storedStatus,
    interaction_state: {
      ...storedProjection,
      expires_at: "2099-01-01T00:10:00.000Z"
    }
  };
  const owner = conversation({
    terminal_bridge_interaction_notification: {
      terminal_bridge_message_id: "message-1",
      interaction_id: storedProjection.interaction_id,
      question_id: storedProjection.questions[0]!.question_id,
      prompt_fingerprint: INTERACTION_FINGERPRINT,
      surface_id: INTERACTION_SURFACE_ID,
      callback_message_id: "callback-interaction-1",
      callback_message_ts: "1970-01-01T00:00:00.000Z",
      interaction_state: storedProjection
    }
  });
  let preparedMetadata: Record<string, unknown> | undefined;

  recordMonitorInteractionNotification({
    conversation: owner,
    executor: owner.executor,
    terminalControl: CONTROL,
    terminalStatus: currentStatus,
    currentMessageId: "message-1",
    interactionId: storedProjection.interaction_id,
    questionId: storedProjection.questions[0]!.question_id,
    fingerprint: INTERACTION_FINGERPRINT,
    surfaceId: INTERACTION_SURFACE_ID,
    ports: {
      record: ({ onRecorded }) => ({
        conversation: owner,
        duplicate: false,
        stale: false,
        recorded: onRecorded(owner, { recoverMissingOutbox: true })
      }),
      prepare: (input) => {
        preparedMetadata = input.metadata;
        return { prepared: fakePrepared(owner) };
      }
    }
  });

  const preparedProjection = preparedMetadata?.interaction_state as
    Record<string, unknown>;
  assert.equal(preparedProjection.version, 1);
  assert.equal(preparedProjection.expires_at, storedProjection.expires_at);
  assert.notEqual(
    preparedProjection.expires_at,
    currentStatus.interaction_state?.expires_at
  );
  assert.equal(Object.hasOwn(preparedMetadata ?? {}, "surface_id"), false);
  assert.equal(
    JSON.stringify(preparedMetadata).includes(INTERACTION_SURFACE_ID),
    false,
    "owner-private surface identity must not enter callback metadata"
  );
});

test("manual interaction callback is notification-only and gives no response command", () => {
  const manualStatus = interactionStatus();
  const projection = {
    ...manualStatus.interaction_state!,
    state: "manual_required" as const,
    questions: [{
      question_id: "question-manual",
      prompt: "Select every applicable option",
      response_kind: "multi_select" as const,
      required: true,
      options: [
        { option_id: "one", label: "One" },
        { option_id: "two", label: "Two" }
      ]
    }],
    capabilities: {
      respond: false,
      batch_response: false,
      free_text: false,
      multi_select: true
    }
  };
  manualStatus.interaction_state = projection;
  const owner = conversation({
    terminal_bridge_interaction_notification: {
      terminal_bridge_message_id: "message-1",
      interaction_id: projection.interaction_id,
      question_id: "question-manual",
      prompt_fingerprint: INTERACTION_FINGERPRINT,
      surface_id: INTERACTION_SURFACE_ID,
      callback_message_id: "callback-manual-1",
      callback_message_ts: "1970-01-01T00:00:00.000Z",
      interaction_state: projection
    }
  });
  let preparation: {
    body: string;
    metadata: Record<string, unknown>;
    requiresResponse: boolean;
  } | undefined;

  recordMonitorInteractionNotification({
    conversation: owner,
    executor: owner.executor,
    terminalControl: CONTROL,
    terminalStatus: manualStatus,
    currentMessageId: "message-1",
    interactionId: projection.interaction_id,
    questionId: "question-manual",
    fingerprint: INTERACTION_FINGERPRINT,
    surfaceId: INTERACTION_SURFACE_ID,
    ports: {
      record: ({ onRecorded }) => ({
        conversation: owner,
        duplicate: false,
        stale: false,
        recorded: onRecorded(owner)
      }),
      prepare: (input) => {
        preparation = input;
        return { prepared: fakePrepared(owner) };
      }
    }
  });

  assert.equal(preparation?.requiresResponse, false);
  assert.equal(preparation?.metadata.reason, "interaction_manual_required");
  assert.match(preparation?.body ?? "", /answer this questionnaire directly/u);
  assert.doesNotMatch(
    preparation?.body ?? "",
    /agent_knock_knock_respond_interaction/u
  );
});

test("approval adapter maps the executor actor into callback preparation", () => {
  const owner = conversation();
  let preparedActor: string | undefined;
  const result = recordMonitorApprovalNotification({
    conversation: owner,
    executor: owner.executor,
    terminalControl: CONTROL,
    terminalStatus: status(),
    currentMessageId: "message-1",
    fingerprint: "approval-1",
    kind: "question",
    ports: {
      record: ({ onRecorded }) => ({
        conversation: owner,
        duplicate: false,
        stale: false,
        recorded: onRecorded(owner)
      }),
      prepare: (input) => {
        preparedActor = input.actor;
        return { prepared: fakePrepared(owner) };
      },
      approvalInstructions: () => "approve?",
      approvalCandidate: () => ({ request_id: "request-1" })
    }
  });

  assert.equal(preparedActor, "codex");
  assert.equal(result.recorded?.prepared?.conversation, owner);
});

test("raw lock timeout retries outside the service without duplicating monitor start", async () => {
  const trace: string[] = [];
  const owner = conversation();
  const lifecycle = { startedRecorded: false };
  const ports = fakePorts(trace, owner);
  let bindingChecks = 0;
  ports.authority.assertBindingCurrent = () => {
    trace.push("binding.assert");
    if (++bindingChecks === 1) {
      throw Object.assign(new Error("raw file lock timeout"), {
        code: "LOCK_TIMEOUT"
      });
    }
  };
  ports.authority.storeOperationTimeout = terminalMonitorStoreOperationTimeout;
  ports.authority.poll = async () => ({
    kind: "fenced",
    ledgerStatus: "prepared"
  });

  await runTerminalMonitorWithStoreDeferral({
    initialConversation: owner,
    terminalMessageId: "message-1",
    run: () => runTerminalMonitor({
      initialConversation: owner,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle,
      ports
    }).then(() => undefined),
    ports: {
      state: ports.state,
      authority: {
        terminalControl: ports.authority.terminalControl,
        bindingSuperseded: ports.authority.bindingSuperseded,
        storeOperationTimeout: ports.authority.storeOperationTimeout
      },
      runtime: ports.runtime,
      presentation: ports.presentation
    }
  });

  assert.equal(lifecycle.startedRecorded, true);
  assert.equal(
    trace.filter((item) =>
      item === "event:terminal_bridge_monitor_started"
    ).length,
    1
  );
  assert.ok(trace.includes("log:terminal_bridge_monitor_binding_check_failed"));
  assert.ok(trace.includes("log:terminal_bridge_monitor_store_operation_deferred"));
  assert.ok(!trace.includes("log:terminal_bridge_monitor_binding_check_deferred"));
});

test("prepared recovery releases state, writer, and terminal locks in legacy order", async () => {
  const trace: string[] = [];
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "prepared",
      prepared_at: "1970-01-01T00:00:00.000Z"
    }
  });

  const recovered = await recoverPreparedMonitorSubmission({
    conversation: owner,
    statePath: "/store/state.json",
    logPath: "/store/events.ndjson",
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    dispatcherPid: 7331,
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      loadConversation: () => {
        trace.push("state.load");
        return owner;
      },
      loadLedger: () => {
        trace.push("ledger.load");
        return {
          message_id: "message-1",
          status: "submitted",
          submitted_at: "1970-01-01T00:00:01.000Z"
        };
      },
      saveLedger: () => trace.push("ledger.save"),
      saveConversation: () => trace.push("state.save"),
      submission: (candidate) => {
        trace.push("submission.read");
        const takeover = isRecord(candidate.native_session_takeover)
          ? candidate.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      },
      applySubmission: (mutation) => {
        trace.push(`submission.apply:${mutation.status}`);
        return {
          ...mutation.conversation,
          native_session_takeover: {
            ...(isRecord(mutation.conversation.native_session_takeover)
              ? mutation.conversation.native_session_takeover
              : {}),
            terminal_bridge_submission: {
              message_id: mutation.messageId,
              status: mutation.status
            }
          }
        };
      },
      requestFingerprint: () => "request-hash",
      now: () => new Date(0),
      appendEvent: () => trace.push("event"),
      stallCollateral: () => trace.push("collateral")
    }
  });

  assert.equal(
    (recovered.native_session_takeover as Record<string, unknown>)
      .terminal_bridge_submission instanceof Object,
    true
  );
  assert.deepEqual(trace, [
    "terminal.acquire",
    "writer.acquire",
    "state.acquire",
    "state.load",
    "submission.read",
    "ledger.load",
    "submission.apply:submitted",
    "submission.read",
    "state.save",
    "state.release",
    "submission.read",
    "writer.release",
    "terminal.release"
  ]);
});

test("explicit Close fences prepared recovery both before and inside canonical locks", async () => {
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "prepared",
      prepared_at: "1970-01-01T00:00:00.000Z"
    }
  });
  const closed: Conversation = {
    ...owner,
    status: "closed",
    disposition: "user_abandoned_management",
    closed_at: "1970-01-01T00:00:01.000Z",
    close_reason: "closed by request"
  };
  let outerOperations = 0;
  const outer = await recoverPreparedMonitorSubmission({
    conversation: closed,
    statePath: "/store/state.json",
    logPath: "/store/events.ndjson",
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    dispatcherPid: 7331,
    ports: {
      acquireTerminal: () => {
        outerOperations += 1;
        return () => undefined;
      }
    } as never
  });
  assert.strictEqual(outer, closed);
  assert.equal(outerOperations, 0);

  const trace: string[] = [];
  let writes = 0;
  const raced = await recoverPreparedMonitorSubmission({
    conversation: owner,
    statePath: "/store/state.json",
    logPath: "/store/events.ndjson",
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    dispatcherPid: 7331,
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      loadConversation: () => {
        trace.push("state.load");
        return closed;
      },
      loadLedger: () => {
        trace.push("ledger.load");
        return undefined;
      },
      saveLedger: () => { writes += 1; },
      saveConversation: () => { writes += 1; },
      submission: () => {
        trace.push("submission.read");
        return undefined;
      },
      applySubmission: () => {
        throw new Error("closed prepared recovery cannot apply a receipt");
      },
      requestFingerprint: () => undefined,
      now: () => new Date(0),
      appendEvent: () => { writes += 1; },
      stallCollateral: () => { writes += 1; }
    }
  });

  assert.strictEqual(raced, closed);
  assert.equal(writes, 0);
  assert.deepEqual(trace, [
    "terminal.acquire",
    "writer.acquire",
    "state.acquire",
    "state.load",
    "state.release",
    "writer.release",
    "terminal.release"
  ]);
});

test("prepared monitor recovery fences callback authority before a retryable state crash", async () => {
  for (const routed of [true, false]) {
    const callbackFields = routed
      ? {
          gateway_method: "agent-knock-knock.callback",
          gateway_session: "agent:controller:prepared-restart"
        }
      : {};
    const authority = callbackRouteFingerprintForConversation(callbackFields) ?? null;
    let durableConversation: Conversation = {
      ...conversation({
        terminal_bridge_request_text: "do work",
        terminal_bridge_inactivity_timeout_minutes: 5,
        terminal_bridge_hard_timeout_minutes: 60,
        terminal_bridge_inactivity_deadline_at: "1970-01-01T00:05:00.000Z",
        terminal_bridge_hard_deadline_at: "1970-01-01T01:00:00.000Z",
        terminal_bridge_submission: {
          message_id: "message-1",
          status: "prepared",
          prepared_at: "1970-01-01T00:00:00.000Z"
        }
      }),
      ...callbackFields,
      store_dir: "/store",
      state_path: "/store/conversations/turn-1/state.json",
      event_log_path: "/store/conversations/turn-1/events.ndjson",
      terminal_binding_id: "binding-1",
      terminal_binding_generation: 1
    };
    let ledger: Record<string, unknown> = {
      generation_id: "message-1",
      conversation_id: "turn-1",
      session_id: "session-1",
      turn_id: "turn-1",
      message_id: "message-1",
      status: "submitted",
      submitted_at: "1970-01-01T00:00:01.000Z",
      state_path: "/store/conversations/turn-1/state.json",
      store_dir: "/store",
      binding_id: "binding-1",
      binding_generation: 1,
      terminal_control: CONTROL,
      callback_expected: routed
    };
    let stateSaveAttempts = 0;
    const trace: string[] = [];
    const ports = {
      acquireTerminal: () => () => undefined,
      withWriter: async <Value>(use: () => Promise<Value>) => use(),
      acquireState: () => () => undefined,
      loadConversation: () => durableConversation,
      loadLedger: () => ledger,
      saveLedger: (_control: TerminalControlRef, next: Record<string, unknown>) => {
        trace.push("ledger.save");
        ledger = next;
      },
      saveConversation: (candidate: Conversation) => {
        trace.push("state.save");
        stateSaveAttempts += 1;
        if (stateSaveAttempts === 1) throw new Error("simulated state crash");
        durableConversation = candidate as typeof durableConversation;
      },
      submission: (candidate: Conversation) => {
        const takeover = isRecord(candidate.native_session_takeover)
          ? candidate.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      },
      applySubmission: (mutation: {
        conversation: Conversation;
        messageId: string;
        status: string;
      }) => ({
        ...mutation.conversation,
        native_session_takeover: {
          ...(isRecord(mutation.conversation.native_session_takeover)
            ? mutation.conversation.native_session_takeover
            : {}),
          terminal_bridge_submission: {
            message_id: mutation.messageId,
            status: mutation.status,
            callback_route_fingerprint: authority
          }
        }
      }),
      requestFingerprint: () => "request-hash",
      now: () => new Date(0),
      appendEvent: () => undefined,
      stallCollateral: () => undefined
    };
    const input = {
      conversation: durableConversation,
      statePath: "/store/conversations/turn-1/state.json",
      logPath: "/store/conversations/turn-1/events.ndjson",
      terminalControl: CONTROL,
      currentMessageId: "message-1",
      dispatcherPid: 7331,
      ports
    };
    await assert.rejects(
      recoverPreparedMonitorSubmission(input as never),
      /simulated state crash/u
    );
    assert.equal(ledger.callback_route_fingerprint, authority);
    assert.deepEqual(trace.slice(0, 2), ["ledger.save", "state.save"]);

    const reconciled = await reconcileRestartCandidate(
      durableConversation,
      ledger
    );
    assert.equal(reconciled.kind, "candidate");
    if (reconciled.kind !== "candidate") assert.fail("restart must relaunch");
    const monitorTrace: string[] = [];
    const monitorPorts = fakePorts(monitorTrace, reconciled.conversation);
    monitorPorts.state.load = () => {
      monitorTrace.push("state.load");
      return durableConversation;
    };
    monitorPorts.authority.recoverPreparedSubmission = (request) =>
      recoverPreparedMonitorSubmission({
        ...request,
        statePath: "/store/conversations/turn-1/state.json",
        logPath: "/store/conversations/turn-1/events.ndjson",
        ports: ports as never
      });
    monitorPorts.authority.poll = async () => {
      monitorTrace.push("terminal.poll");
      assert.equal(
        ports.submission(durableConversation)?.callback_route_fingerprint,
        authority
      );
      return { kind: "fenced", ledgerStatus: "submitted" };
    };
    await runTerminalMonitor({
      initialConversation: reconciled.conversation,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle: { startedRecorded: true },
      ports: monitorPorts
    });
    assert.equal(
      ports.submission(durableConversation)?.callback_route_fingerprint,
      authority
    );
    assert.equal(trace.filter((entry) => entry === "ledger.save").length, 1);
    assert.equal(trace.at(-1), "state.save");
    assert.equal(monitorTrace.filter((entry) => entry === "terminal.poll").length, 1);
    assert.equal(monitorTrace.includes("callback.run"), false);
  }
});

test("prepared monitor recovery rejects a callback route redirect before writes", async () => {
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "prepared",
      prepared_at: "1970-01-01T00:00:00.000Z"
    }
  });
  let writes = 0;
  await assert.rejects(recoverPreparedMonitorSubmission({
    conversation: owner,
    statePath: "/store/state.json",
    logPath: "/store/events.ndjson",
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    dispatcherPid: 7331,
    ports: {
      acquireTerminal: () => () => undefined,
      withWriter: async (use) => use(),
      acquireState: () => () => undefined,
      loadConversation: () => owner,
      loadLedger: () => ({
        message_id: "message-1",
        status: "submitted",
        submitted_at: "1970-01-01T00:00:01.000Z",
        callback_route_fingerprint: `sha256:${"b".repeat(64)}`
      }),
      saveLedger: () => { writes += 1; },
      saveConversation: () => { writes += 1; },
      submission: (candidate) => {
        const takeover = isRecord(candidate.native_session_takeover)
          ? candidate.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      },
      applySubmission: (mutation) => ({
        ...mutation.conversation,
        native_session_takeover: {
          ...(isRecord(mutation.conversation.native_session_takeover)
            ? mutation.conversation.native_session_takeover
            : {}),
          terminal_bridge_submission: {
            message_id: mutation.messageId,
            status: mutation.status,
            callback_route_fingerprint: `sha256:${"a".repeat(64)}`
          }
        }
      }),
      requestFingerprint: () => "request-hash",
      now: () => new Date(0),
      appendEvent: () => undefined,
      stallCollateral: () => undefined
    }
  }), /callback route conflicts with its dispatch ledger/u);
  assert.equal(writes, 0);
});

test("explicit Close fences lagging accepted authority repair before ledger mutation", async () => {
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "enter_dispatched",
      enter_dispatched_at: "1970-01-01T00:00:01.000Z"
    }
  });
  const closed: Conversation = {
    ...owner,
    status: "closed",
    disposition: "user_abandoned_management",
    closed_at: "1970-01-01T00:00:02.000Z",
    close_reason: "closed by request"
  };
  const trace: string[] = [];
  let ledgerMutations = 0;
  const repaired = await repairLaggingAcceptedMonitorAuthority({
    conversation: owner,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      loadConversation: () => {
        trace.push("state.load");
        return closed;
      },
      loadLedger: () => {
        trace.push("ledger.load");
        return undefined;
      },
      reconcileLedger: () => {
        ledgerMutations += 1;
        return undefined;
      },
      submission: (candidate) => {
        trace.push("submission.read");
        const takeover = isRecord(candidate.native_session_takeover)
          ? candidate.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      }
    }
  });

  assert.strictEqual(repaired, closed);
  assert.equal(ledgerMutations, 0);
  assert.deepEqual(trace, [
    "submission.read",
    "terminal.acquire",
    "writer.acquire",
    "state.acquire",
    "state.load",
    "state.release",
    "writer.release",
    "terminal.release"
  ]);
});

test("restart repairs lagging accepted authority before acceptance or terminal I/O", async () => {
  for (const routed of [true, false]) {
    const callbackFields = routed
      ? {
          gateway_method: "agent-knock-knock.callback",
          gateway_session: "agent:controller:lagging-restart"
        }
      : {};
    const authority = callbackRouteFingerprintForConversation(callbackFields) ?? null;
    let durableConversation: Conversation = {
      ...conversation({
        terminal_bridge_request_text: "do work",
        terminal_bridge_inactivity_timeout_minutes: 5,
        terminal_bridge_hard_timeout_minutes: 60,
        terminal_bridge_inactivity_deadline_at: "1970-01-01T00:05:00.000Z",
        terminal_bridge_hard_deadline_at: "1970-01-01T01:00:00.000Z",
        terminal_bridge_submission: {
          message_id: "message-1",
          status: "enter_dispatched",
          enter_dispatched_at: "1970-01-01T00:00:01.000Z"
        }
      }),
      ...callbackFields,
      store_dir: "/store",
      state_path: "/store/conversations/turn-1/state.json",
      event_log_path: "/store/conversations/turn-1/events.ndjson",
      terminal_binding_id: "binding-1",
      terminal_binding_generation: 1
    };
    const ledger: Record<string, unknown> = {
      generation_id: "message-1",
      conversation_id: "turn-1",
      session_id: "session-1",
      turn_id: "turn-1",
      message_id: "message-1",
      status: "agent_accepted",
      state_path: "/store/conversations/turn-1/state.json",
      store_dir: "/store",
      binding_id: "binding-1",
      binding_generation: 1,
      terminal_control: CONTROL,
      callback_expected: routed,
      callback_route_fingerprint: authority
    };
    const submission = (candidate: Conversation) => {
      const takeover = isRecord(candidate.native_session_takeover)
        ? candidate.native_session_takeover
        : undefined;
      return isRecord(takeover?.terminal_bridge_submission)
        ? takeover.terminal_bridge_submission
        : undefined;
    };
    const reconciled = await reconcileRestartCandidate(
      durableConversation,
      ledger
    );
    assert.equal(reconciled.kind, "candidate");
    if (reconciled.kind !== "candidate") assert.fail("restart must relaunch");

    const trace: string[] = [];
    const monitorPorts = fakePorts(trace, reconciled.conversation);
    monitorPorts.state.load = () => {
      trace.push("state.load:monitor");
      return durableConversation;
    };
    monitorPorts.authority.reconcileAcceptance = async () => {
      trace.push("acceptance.observe");
      throw new Error("authority repair must precede acceptance observation");
    };
    monitorPorts.authority.repairLaggingAcceptedAuthority = (request) =>
      repairLaggingAcceptedMonitorAuthority({
        ...request,
        ports: {
          acquireTerminal: () => {
            trace.push("terminal.acquire");
            return () => trace.push("terminal.release");
          },
          withWriter: async (use) => {
            trace.push("writer.acquire");
            try {
              return await use();
            } finally {
              trace.push("writer.release");
            }
          },
          acquireState: () => {
            trace.push("state.acquire");
            return () => trace.push("state.release");
          },
          loadConversation: () => {
            trace.push("state.load:repair");
            return durableConversation;
          },
          loadLedger: () => {
            trace.push("ledger.load");
            return ledger;
          },
          reconcileLedger: () => {
            trace.push("ledger.reconcile");
            const takeover = durableConversation.native_session_takeover as
              Record<string, unknown>;
            durableConversation = {
              ...durableConversation,
              native_session_takeover: {
                ...takeover,
                terminal_bridge_submission: {
                  ...(takeover.terminal_bridge_submission as
                    Record<string, unknown>),
                  status: "agent_accepted",
                  callback_route_fingerprint: authority
                }
              }
            };
            return ledger;
          },
          submission
        }
      });
    monitorPorts.authority.poll = async () => {
      trace.push("terminal.observe");
      return { kind: "fenced", ledgerStatus: "agent_accepted" };
    };
    await runTerminalMonitor({
      initialConversation: reconciled.conversation,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle: { startedRecorded: true },
      ports: monitorPorts
    });

    assert.equal(
      submission(durableConversation)?.callback_route_fingerprint,
      authority
    );
    assert.equal(trace.includes("acceptance.observe"), false);
    assert.equal(trace.includes("callback.run"), false);
    assert.deepEqual(trace.filter((entry) => [
      "terminal.acquire",
      "writer.acquire",
      "state.acquire",
      "ledger.reconcile",
      "state.release",
      "writer.release",
      "terminal.release",
      "terminal.observe"
    ].includes(entry)), [
      "terminal.acquire",
      "writer.acquire",
      "state.acquire",
      "ledger.reconcile",
      "state.release",
      "writer.release",
      "terminal.release",
      "terminal.observe"
    ]);
  }
});

test("lagging accepted authority repair fails closed on a route conflict", async () => {
  const owner = {
    ...conversation({
      terminal_bridge_submission: {
        message_id: "message-1",
        status: "enter_dispatched"
      }
    }),
    gateway_method: "agent-knock-knock.callback",
    gateway_session: "agent:controller:current"
  };
  const trace: string[] = [];
  await assert.rejects(repairLaggingAcceptedMonitorAuthority({
    conversation: owner,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      loadConversation: () => owner,
      loadLedger: () => ({
        message_id: "message-1",
        status: "agent_accepted",
        callback_route_fingerprint: `sha256:${"f".repeat(64)}`
      }),
      reconcileLedger: () => {
        trace.push("ledger.reconcile");
        return undefined;
      },
      submission: (candidate) => {
        const takeover = candidate.native_session_takeover as
          Record<string, unknown>;
        return takeover.terminal_bridge_submission as Record<string, unknown>;
      }
    }
  }), /conflicts with the current callback route/u);
  assert.deepEqual(trace, [
    "terminal.acquire",
    "writer.acquire",
    "state.acquire",
    "state.release",
    "writer.release",
    "terminal.release"
  ]);
});

test("restart repairs a state-first accepted authority on the first poll", async () => {
  for (const routed of [true, false]) {
    const callbackFields = routed
      ? {
          gateway_method: "agent-knock-knock.callback",
          gateway_session: "agent:controller:accepted-restart"
        }
      : {};
    const authority = callbackRouteFingerprintForConversation(callbackFields) ?? null;
    const owner: Conversation = {
      ...conversation({
        terminal_bridge_request_text: "do work",
        terminal_bridge_inactivity_timeout_minutes: 5,
        terminal_bridge_hard_timeout_minutes: 60,
        terminal_bridge_inactivity_deadline_at: "1970-01-01T00:05:00.000Z",
        terminal_bridge_hard_deadline_at: "1970-01-01T01:00:00.000Z",
        terminal_bridge_submission: {
          message_id: "message-1",
          status: "agent_accepted",
          agent_accepted_at: "1970-01-01T00:00:01.000Z",
          callback_route_fingerprint: authority
        }
      }),
      ...callbackFields,
      store_dir: "/store",
      state_path: "/store/conversations/turn-1/state.json",
      event_log_path: "/store/conversations/turn-1/events.ndjson",
      terminal_binding_id: "binding-1",
      terminal_binding_generation: 1
    };
    let ledger: Record<string, unknown> = {
      generation_id: "message-1",
      conversation_id: "turn-1",
      session_id: "session-1",
      turn_id: "turn-1",
      message_id: "message-1",
      status: "enter_dispatched",
      state_path: "/store/conversations/turn-1/state.json",
      store_dir: "/store",
      binding_id: "binding-1",
      binding_generation: 1,
      terminal_control: CONTROL,
      callback_expected: routed
    };
    const reconciled = await reconcileRestartCandidate(owner, ledger);
    assert.equal(reconciled.kind, "candidate");
    if (reconciled.kind !== "candidate") assert.fail("restart must relaunch");

    const trace: string[] = [];
    const monitorPorts = fakePorts(trace, owner);
    monitorPorts.authority.poll = async (request) => {
      const polled = await pollTerminalMonitor({
        ...request,
        scrollbackLines: 120,
        terminalBridge: {
          monitorPoll: async () => {
            trace.push("terminal.observe");
            return { status: status() } as TerminalMonitorPoll;
          }
        } as never,
        ports: {
          acquireTerminal: () => {
            trace.push("terminal.acquire");
            return () => trace.push("terminal.release");
          },
          withWriter: async (use) => use(),
          acquireState: () => () => undefined,
          reconcileLedger: () => {
            trace.push("ledger.reconcile");
            ledger = {
              ...ledger,
              status: "agent_accepted",
              callback_route_fingerprint: authority
            };
            return ledger;
          },
          loadLedger: () => ledger,
          saveLedger: (_control, next) => { ledger = next; },
          submission: monitorPorts.authority.submission,
          loadConversation: () => owner,
          terminalControl: () => CONTROL,
          sameIncarnation: () => true,
          runtime: () => ({ pid: 4201, cwd: "/workspace" }),
          durableRequest: () => ({ context: {} }),
          appendEvent: () => undefined,
          now: () => new Date(0)
        }
      });
      assert.equal(polled.kind, "observed");
      return { kind: "fenced", ledgerStatus: "agent_accepted" };
    };
    await runTerminalMonitor({
      initialConversation: reconciled.conversation,
      expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION,
      lifecycle: { startedRecorded: true },
      ports: monitorPorts
    });

    assert.equal(ledger.callback_route_fingerprint, authority);
    assert.deepEqual(trace.filter((entry) => [
      "terminal.acquire", "ledger.reconcile", "terminal.observe",
      "terminal.release"
    ].includes(entry)), [
      "terminal.acquire", "ledger.reconcile", "terminal.observe",
      "terminal.release"
    ]);
    assert.equal(trace.includes("acceptance.observe"), false);
    assert.equal(trace.includes("callback.run"), false);
  }
});

test("fresh poll retry releases the terminal lock and performs no terminal I/O", async () => {
  const trace: string[] = [];
  const listed = conversation();
  const changed = { ...listed, updated_at: "1970-01-01T00:00:01.000Z" };
  const result = await pollTerminalMonitor({
    conversation: listed,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    executor: listed.executor,
    screenChangedSinceSend: false,
    scrollbackLines: 120,
    terminalBridge: {
      monitorPoll: async () => {
        trace.push("terminal.poll");
        return { status: status() } as TerminalMonitorPoll;
      }
    } as never,
    onFenced: () => trace.push("present:fenced"),
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      reconcileLedger: () => undefined,
      loadLedger: () => undefined,
      saveLedger: () => trace.push("ledger.save"),
      submission: () => undefined,
      loadConversation: () => changed,
      terminalControl: () => CONTROL,
      sameIncarnation: () => true,
      runtime: () => ({ pid: 4242 }),
      durableRequest: () => ({ context: {} }),
      appendEvent: () => trace.push("event"),
      now: () => new Date(0)
    }
  });

  assert.deepEqual(result, { kind: "retry", conversation: changed });
  assert.deepEqual(trace, [
    "terminal.acquire",
    "writer.acquire",
    "state.acquire",
    "state.release",
    "writer.release",
    "terminal.release"
  ]);
});

test("Close winning the poll writer barrier prevents ledger repair and terminal observation", async (t) => {
  const trace: string[] = [];
  const listed = conversation();
  const closed: Conversation = {
    ...listed,
    status: "closed",
    disposition: "user_abandoned_management",
    closed_at: "1970-01-01T00:00:01.000Z",
    close_reason: "closed by request",
    updated_at: "1970-01-01T00:00:01.000Z"
  };
  let current = listed;
  let releaseWriter: (() => void) | undefined;
  const writerBarrier = new Promise<void>((resolve) => {
    releaseWriter = resolve;
  });
  let reportWriterWait: (() => void) | undefined;
  const writerWaiting = new Promise<void>((resolve) => {
    reportWriterWait = resolve;
  });
  t.after(() => releaseWriter?.());
  let ledgerReads = 0;
  let ledgerWrites = 0;
  let terminalReads = 0;
  const pending = pollTerminalMonitor({
    conversation: listed,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    executor: listed.executor,
    screenChangedSinceSend: false,
    scrollbackLines: 120,
    terminalBridge: {
      monitorPoll: async () => {
        terminalReads += 1;
        return { status: status() } as TerminalMonitorPoll;
      }
    } as never,
    onFenced: () => trace.push("present:fenced"),
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => {
        trace.push("writer.wait");
        reportWriterWait?.();
        await writerBarrier;
        trace.push("writer.acquire");
        try {
          return await use();
        } finally {
          trace.push("writer.release");
        }
      },
      acquireState: () => {
        trace.push("state.acquire");
        return () => trace.push("state.release");
      },
      reconcileLedger: () => {
        ledgerWrites += 1;
        return undefined;
      },
      loadLedger: () => {
        ledgerReads += 1;
        return undefined;
      },
      saveLedger: () => { ledgerWrites += 1; },
      submission: () => undefined,
      loadConversation: () => {
        trace.push("state.load");
        return current;
      },
      terminalControl: () => {
        terminalReads += 1;
        return CONTROL;
      },
      sameIncarnation: () => true,
      runtime: () => {
        terminalReads += 1;
        return { pid: 4242 };
      },
      durableRequest: () => {
        terminalReads += 1;
        return { context: {} };
      },
      appendEvent: () => { ledgerWrites += 1; },
      now: () => new Date(0)
    }
  });

  await writerWaiting;
  current = closed;
  releaseWriter?.();
  const result = await pending;

  assert.deepEqual(result, { kind: "retry", conversation: closed });
  assert.equal(ledgerReads, 0);
  assert.equal(ledgerWrites, 0);
  assert.equal(terminalReads, 0);
  assert.deepEqual(trace, [
    "terminal.acquire",
    "writer.wait",
    "writer.acquire",
    "state.acquire",
    "state.load",
    "state.release",
    "writer.release",
    "terminal.release"
  ]);
});

test("poll repair synchronizes callback route authority from the durable Turn", async () => {
  const fingerprint = `sha256:${"c".repeat(64)}`;
  for (const authority of [fingerprint, null, undefined] as const) {
    const submission = {
      message_id: "message-1",
      status: "submitted",
      submitted_at: "1970-01-01T00:00:01.000Z",
      ...(authority !== undefined
        ? { callback_route_fingerprint: authority }
        : {})
    };
    const owner = conversation({ terminal_bridge_submission: submission });
    const changed = { ...owner, updated_at: "1970-01-01T00:00:02.000Z" };
    let ledger: Record<string, unknown> = {
      message_id: "message-1",
      status: "prepared"
    };
    const result = await pollTerminalMonitor({
      conversation: owner,
      terminalControl: CONTROL,
      currentMessageId: "message-1",
      executor: owner.executor,
      screenChangedSinceSend: false,
      scrollbackLines: 120,
      terminalBridge: {} as never,
      onFenced: () => undefined,
      ports: {
        acquireTerminal: () => () => undefined,
        withWriter: async (use) => use(),
        acquireState: () => () => undefined,
        reconcileLedger: (_control, current) => current,
        loadLedger: () => ledger,
        saveLedger: (_control, next) => { ledger = next; },
        submission: (candidate) => {
          const takeover = isRecord(candidate.native_session_takeover)
            ? candidate.native_session_takeover
            : undefined;
          return isRecord(takeover?.terminal_bridge_submission)
            ? takeover.terminal_bridge_submission
            : undefined;
        },
        loadConversation: () => changed,
        terminalControl: () => CONTROL,
        sameIncarnation: () => true,
        runtime: () => ({ pid: 4242 }),
        durableRequest: () => ({ context: {} }),
        appendEvent: () => undefined,
        now: () => new Date(0)
      }
    });
    assert.equal(result.kind, "retry");
    assert.equal(
      Object.hasOwn(ledger, "callback_route_fingerprint"),
      authority !== undefined
    );
    assert.equal(ledger.callback_route_fingerprint, authority);
  }
});

test("poll repair rejects conflicting callback route authority", async () => {
  const owner = conversation({
    terminal_bridge_submission: {
      message_id: "message-1",
      status: "submitted",
      submitted_at: "1970-01-01T00:00:01.000Z",
      callback_route_fingerprint: `sha256:${"a".repeat(64)}`
    }
  });
  let writes = 0;
  await assert.rejects(pollTerminalMonitor({
    conversation: owner,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    executor: owner.executor,
    screenChangedSinceSend: false,
    scrollbackLines: 120,
    terminalBridge: {} as never,
    onFenced: () => undefined,
    ports: {
      acquireTerminal: () => () => undefined,
      withWriter: async (use) => use(),
      acquireState: () => () => undefined,
      reconcileLedger: (_control, current) => current,
      loadLedger: () => ({
        message_id: "message-1",
        status: "prepared",
        callback_route_fingerprint: `sha256:${"b".repeat(64)}`
      }),
      saveLedger: () => { writes += 1; },
      submission: (candidate) => {
        const takeover = isRecord(candidate.native_session_takeover)
          ? candidate.native_session_takeover
          : undefined;
        return isRecord(takeover?.terminal_bridge_submission)
          ? takeover.terminal_bridge_submission
          : undefined;
      },
      loadConversation: () => owner,
      terminalControl: () => CONTROL,
      sameIncarnation: () => true,
      runtime: () => ({ pid: 4242 }),
      durableRequest: () => ({ context: {} }),
      appendEvent: () => undefined,
      now: () => new Date(0)
    }
  }), /callback route conflicts with its dispatch ledger/u);
  assert.equal(writes, 0);
});

test("dispatch fencing is presented before the poll terminal lock releases", async () => {
  const trace: string[] = [];
  const owner = conversation();
  const result = await pollTerminalMonitor({
    conversation: owner,
    terminalControl: CONTROL,
    currentMessageId: "message-1",
    executor: owner.executor,
    screenChangedSinceSend: false,
    scrollbackLines: 120,
    terminalBridge: {} as never,
    onFenced: () => trace.push("present:fenced"),
    ports: {
      acquireTerminal: () => {
        trace.push("terminal.acquire");
        return () => trace.push("terminal.release");
      },
      withWriter: async (use) => use(),
      acquireState: () => () => undefined,
      reconcileLedger: (_control, ledger) => ledger,
      loadLedger: () => ({
        message_id: "message-1",
        status: "uncertain"
      }),
      saveLedger: () => trace.push("ledger.save"),
      submission: () => undefined,
      loadConversation: () => owner,
      terminalControl: () => CONTROL,
      sameIncarnation: () => true,
      runtime: () => ({ pid: 4242 }),
      durableRequest: () => ({ context: {} }),
      appendEvent: () => trace.push("event:fenced"),
      now: () => new Date(0)
    }
  });

  assert.deepEqual(result, { kind: "fenced", ledgerStatus: "uncertain" });
  assert.deepEqual(trace, [
    "terminal.acquire",
    "event:fenced",
    "present:fenced",
    "terminal.release"
  ]);
});


for (const { taskDirectory, readerFailure } of [
  ...["projects/example/apps/editor", "clients/mobile", "apps/editor"].map(taskDirectory => ({ taskDirectory, readerFailure: false })),
  { taskDirectory: "clients/mobile", readerFailure: true }
]) {
  test(`managed acceptance deadline and recovery deliver foreground result after cd to ${taskDirectory}${readerFailure ? " with reader outage" : ""}`, async t => {
    const incident = claudeMonitorIncident(t, taskDirectory);
    let owner = conversation(incident.takeover);
    owner.executor = { ...owner.executor, kind: "claude", display_name: "Claude" };
    const enteredAt = Date.parse("2026-11-10T09:18:43.170Z");
    let now = enteredAt, sleeps = 0, acceptanceCount = 0, finalCount = 0, notices = 0;
    owner.native_session_takeover = { ...incident.takeover, terminal_bridge_submission: {
      message_id: "message-1", status: "enter_dispatched", enter_dispatched_at: new Date(enteredAt).toISOString()
    } };
    const trace: string[] = [], ports = fakePorts(trace, owner);
    incident.write(readerFailure, readerFailure);
    let readerAttempts = 0;
    ports.state.load = () => owner;
    ports.runtime.now = () => new Date(now); ports.runtime.nowMs = () => now;
    ports.runtime.sleep = () => {
      assert.ok(++sleeps <= 6, "acceptance must recover instead of looping forever");
      now += 30_000;
      if (sleeps === 4) incident.write(true);
    };
    const acceptance = new TerminalAcceptanceApplicationService<Conversation>({
      clock: { nowMs: () => now },
      binding: { recover: async turn => ({ turn, state: "not_applicable" }) },
      acceptance: { detect: async () => {
        if (readerFailure && ++readerAttempts <= 2) {
          const code = readerAttempts === 1 ? "claude_registry_sample_changed" : "claude_registry_process_observation_unavailable";
          throw claudeTerminalObservationError({ rows: [], rejectedPids: [], errors: [code] });
        }
        return detectClaudeTranscriptAcceptance(incident.request, { claudeHome: incident.home, agentRows: [incident.row] });
      } },
      terminal: { proveExactDraftStillPresent: async () => false },
      repository: { commit: async input => {
        assert.equal(input.resolution.outcome, "agent_accepted");
        acceptanceCount++;
        owner = { ...owner, native_session_takeover: { ...(isRecord(owner.native_session_takeover) ? owner.native_session_takeover : {}),
          terminal_bridge_submission: { message_id: "message-1", status: "agent_accepted" } } };
        return owner;
      } }
    });
    ports.authority.reconcileAcceptance = async input => {
      try {
        const result = await acceptance.reconcile({ executor: "claude", turn: owner,
          project: () => ({ turnStatus: owner.status, messageId: "message-1", submissionStatus: "enter_dispatched",
            requestText: incident.request.requestText, enterDispatchedAtMs: enteredAt }) });
        return input.apply(result.outcome === "pending" ? result : { outcome: result.outcome, conversation: result.turn });
      } catch (error) { return input.recover(error); }
    };
    const diagnostics: string[] = [];
    ports.state.persistDetectorDiagnostic = input => {
      const existing = (isRecord(owner.native_session_takeover) ? owner.native_session_takeover.terminal_bridge_detector_diagnostic : undefined) as Record<string, unknown> | undefined;
      const diagnostic = detectorDiagnostic(input, existing, new Date(now).toISOString());
      assert.ok(diagnostic);
      diagnostics.push(String(diagnostic.status));
      if (input.limitation) {
        assert.ok(readerFailure || now - enteredAt >= 60_000, "do not alarm during ordinary acceptance latency");
        assert.match(input.limitation, readerFailure ? /claude_acceptance_observation_unavailable/u : /claude_acceptance_confirmation_pending/u);
        diagnostic.notification_message_id = "notice-1";
      }
      owner = { ...owner, native_session_takeover: { ...(isRecord(owner.native_session_takeover) ? owner.native_session_takeover : {}),
        terminal_bridge_detector_diagnostic: diagnostic } };
      return { conversation: owner, diagnostic, ...(input.limitation ? { prepared: {
        ...fakePrepared(owner), message: { ...fakePrepared(owner).message, id: "notice-1" }
      } } : {}) };
    };
    ports.authority.poll = async () => {
      assert.equal(acceptanceCount, 1, "completion cannot bypass native acceptance");
      return { kind: "observed", poll: await incident.poll() };
    };
    ports.callbacks.run = prepared => {
      if (prepared.message.id === "notice-1") { notices++; throw new Error("controller offline; durable outbox retains notice"); }
      finalCount++;
      assert.match(prepared.message.body, /done/u);
      return callbackResult(owner);
    };
    await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
    assert.deepEqual(diagnostics, ["limited", "recovered"]);
    assert.equal(notices, 1, "repeated pending polls must not duplicate the advisory");
    assert.equal(finalCount, 1);
    assert.equal(trace.includes("state.markStalled"), false);
  });
}

test("managed Claude monitor reports a background handoff, then settles the accepted original input once", async t => {
  const f = createClaudeBackgroundContinuationFixture(t);
  const receipt = { status: "agent_accepted", turn_id: "turn-1", message_id: "message-1",
    executor_kind: "claude", native_thread_id: f.sessionId, request_hash: f.request.requestHash,
    acceptance_evidence: f.acceptanceEvidence };
  const takeover = { ...f.request.context.nativeTakeover, terminal_bridge: true,
    terminal_bridge_message_id: receipt.message_id, terminal_bridge_submission: receipt };
  const owner = conversation(takeover);
  owner.executor = { ...owner.executor, kind: "claude", display_name: "Claude" };
  owner.native_thread_id = f.sessionId;
  const request = { ...f.request, context: { ...f.request.context, nativeTakeover: takeover, conversation: owner } };
  const runtime = createTerminalRuntimeCliAdapter({ options: { claudeHome: f.claudeHome, listDiscoveryOnly: true },
    dependencies: {}, completion: { detectExactBound: () => ({ handled: false }), loadCodexContexts: async () => [] },
    identity: { resolveCurrent: async () => undefined, assertRuntime() {} }, workspace: { assertConfigured() {} } });
  const bridge = new TerminalAgentBridge({ registry: runtime.createAgentRegistry(),
    terminalProvider: new StaticTerminalControlProvider({ panes: [] }) });
  const control: TerminalControlRef = { ...CONTROL, currentPath: f.cwd, capabilities: ["durable_completion"] };
  const poll = () => bridge.monitorPoll({ agent: "claude", terminalControl: control, durableRequest: request });
  receipt.status = "enter_dispatched";
  assert.equal((await poll()).completion, undefined, "even a fully copied transcript cannot complete an unaccepted Turn");
  receipt.status = "agent_accepted";
  owner.status = "closed";
  assert.equal((await poll()).completion, undefined, "a closed Turn cannot reacquire completion observation");
  owner.status = "waiting_for_agent";
  writeFileSync(f.successorTranscript, f.jsonl(f.targetRows.slice(0, 1)));
  const trace: string[] = [], ports = fakePorts(trace, owner);
  let polls = 0;
  const advisories: unknown[] = [], finals: string[] = [];
  ports.authority.poll = async () => {
    assert.ok(++polls <= 6, "the already-finished original task must converge even if the job accepts later work");
    if (polls === 3) writeFileSync(f.successorTranscript, f.jsonl(f.targetRows));
    return { kind: "observed", poll: await poll() };
  };
  let previous: Record<string, unknown> | undefined;
  ports.state.persistDetectorDiagnostic = input => {
    const diagnostic = detectorDiagnostic(input, previous, new Date().toISOString());
    previous = diagnostic;
    if (diagnostic?.status === "limited") {
      advisories.push(diagnostic.background_view);
      diagnostic.notification_message_id = "notice-1";
    }
    if (diagnostic && isRecord(owner.native_session_takeover)) {
      owner.native_session_takeover.terminal_bridge_detector_diagnostic = diagnostic;
    }
    return { conversation: owner, diagnostic };
  };
  const prepare = ports.callbacks.prepareCompletion;
  ports.callbacks.prepareCompletion = input => {
    finals.push(input.completion.text);
    assert.equal(input.completion.metadata?.background_session_id, f.successor);
    return prepare(input);
  };
  await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: receipt.message_id,
    configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
  assert.deepEqual(advisories, [{ window_role: "background_view", foreground_pid: f.pid, job_id: f.jobId, worker_pid: f.workerPid }]);
  assert.deepEqual(finals, ["Original build finished"]);
  assert.equal(trace.filter(x => x === "callback.run").length, 1);
});

for (const scenario of ["legacy", "no_transfer", "public_parked", "public_exited"] as const) test(
  `accepted Claude monitor delivers the original callback or records a verified-dead stall (${scenario})`, {
  skip: process.platform === "win32"
}, async t => {
  const transferred = scenario !== "no_transfer", usesReader = scenario.startsWith("public");
  const parked = scenario === "public_parked";
  const f = createClaudeBackgroundContinuationFixture(t, parked ? "parked" : "exited",
    transferred ? "prewritten_notice" : "ordered", usesReader ? "2.1.331" : "2.1.303");
  if (!transferred) writeFileSync(f.originTranscript, readFileSync(f.originTranscript, "utf8").split("\n")[0] + "\n");
  const reader = path.join(f.claudeHome, "fixture-reader"), writer = path.join(f.claudeHome, "writer-held");
  const observations = path.join(f.claudeHome, "reader-observations"), inventory = path.join(f.claudeHome, "inventory");
  const publicJob = { id: f.jobId, sessionId: f.successor, cwd: f.cwd, kind: "background", startedAt: f.bg.startedAt };
  if (usesReader) {
    t.mock.method(Date, "now", () => Date.parse(f.at(9000)));
    writeFileSync(reader, '#!/bin/sh\nif test -f "$CLAUDE_CONFIG_DIR/writer-held"; then echo locked; else echo released; fi >> "$CLAUDE_CONFIG_DIR/reader-observations"\ncat "$CLAUDE_CONFIG_DIR/inventory"\n', { mode: 0o700 });
    writeFileSync(inventory, JSON.stringify([{ ...publicJob, state: "working", pid: f.workerPid }]));
  }
  async function withWriter<Result>(observe: () => Promise<Result>) {
    writeFileSync(writer, "");
    try { return await observe(); } finally { rmSync(writer); }
  }
  const options = { claudeHome: f.claudeHome, listDiscoveryOnly: true, ...(usesReader ? { claudeBin: reader } : {}) };
  const control: TerminalControlRef = { ...CONTROL, currentPath: f.cwd, capabilities: ["durable_completion"] };
  const anchor = f.request.context.nativeTakeover.claude_transcript_anchor;
  const processUuid = `claude-pid:${f.pid}:started:${anchor.agent_started_at_ms}`;
  const receipt = { status: "agent_accepted", turn_id: "turn-1", message_id: "message-1", executor_kind: "claude",
    native_thread_id: f.sessionId, request_hash: f.request.requestHash, acceptance_evidence: f.acceptanceEvidence };
  let owner = conversation({ ...f.request.context.nativeTakeover, source_cwd: f.cwd, terminal_agent_pid: f.pid,
    terminal_agent_process_uuid: processUuid, terminal_agent_session_id: f.sessionId, terminal_bridge_started_at: f.request.startedAt,
    terminal_bridge_submission: receipt, terminal_bridge_request_text: f.request.requestText, terminal_bridge_request_hash: receipt.request_hash });
  owner = { ...owner, workspace: f.cwd, gateway_method: "agent-knock-knock.callback", native_thread_id: f.sessionId,
    executor: { ...owner.executor, kind: "claude", actor: "claude-code", display_name: "Claude" } };
  const trace: string[] = [], ports = fakePorts(trace, owner);
  const runtime = createTerminalRuntimeCliAdapter({ options, dependencies: {},
    completion: { detectExactBound: () => ({ handled: false }), loadCodexContexts: async () => [] },
    identity: { resolveCurrent: async () => undefined, assertRuntime() {} }, workspace: { assertConfigured() {} } });
  // The read-only dead-process detector needs no mutable Store or lifecycle ports.
  const identity = createTerminalIdentityAuthorityCliAdapter({ runtime: {} as never,
    store: undefined as never, completion: undefined as never, authority: undefined as never, environment: undefined as never });
  const bridge = new TerminalAgentBridge({ registry: runtime.createAgentRegistry(), terminalProvider: new StaticTerminalControlProvider({ panes: [] }) });
  const fail = (): never => assert.fail("no stall or local completion should be written for a verified continuation");
  const recovery = new TerminalDispatchRecoveryService<PreparedCallback>({
    transaction: { verifiedDead: (_request, inspect) => withWriter(() => inspect({ scope: {}, conversation: owner, terminalControl: control, messageId: receipt.message_id })),
      localCompletion: fail },
    authority: {
      assertBinding() {}, basicAcceptedDispatch: () => true, assertAcceptedDispatch() {},
      persistedDeath: () => ({ status: "absent" }), priorStall: () => ({ status: "absent" }), assertLocalCompletion: fail,
      observeDeath: async () => parked ? { status: "alive", pid: f.pid } : ({ status: "verified_dead", proof: {
        kind: "exact_pid_absent_from_complete_process_inventory", agent: "claude", pid: f.pid, process_uuid: processUuid,
        conversation_id: owner.conversation_id, session_id: owner.session_id, turn_id: receipt.turn_id, binding_id: "binding-1",
        binding_generation: 1, message_id: receipt.message_id, terminal_control: control,
        terminal_endpoint: terminalControlEvidence(control), observed_at: f.at(1100) } }),
      durableCompletion: ({ conversation }) => identity.observeDurableCompletionBeforeDeadStall({ options, conversation, terminalControl: control })
    },
    evidence: { ensureDeath: ({ proof }) => ({ proof, evidenceId: verifiedDeadTerminalAgentProcessEvidenceId(proof), recordedAt: proof.observed_at }),
      ensureStall: () => trace.push("verified-dead stall") },
    state: { save: (_context, conversation) => { owner = conversation; }, crashAfterStallEvents() {}, logDeath() {}, settleLocalCompletion: fail },
    completion: { prepareAfterStateRelease: (_, completion) => ports.callbacks.prepareCompletion({ conversation: owner,
      executor: owner.executor, terminalControl: control, terminalMessageId: receipt.message_id, completion, completionFingerprint: completion.id! }) }
  });
  const working = { ...f.job, firstTerminalAt: undefined };
  writeFileSync(f.jobManifest, JSON.stringify(working));
  writeFileSync(f.timeline, f.jsonl([{ at: f.at(1100), state: "working" }]));
  const firstCall = f.targetRows.findIndex(row => row.type === "assistant");
  writeFileSync(f.successorTranscript, f.jsonl(f.targetRows.slice(0, firstCall + 1)));
  let polls = 0, deathObservations = 0;
  ports.authority.poll = async () => {
    assert.ok(++polls <= 6, "dead foreground must converge once the successor finishes");
    if (polls === 3) {
      writeFileSync(f.jobManifest, JSON.stringify({ ...f.job, state: "done" }));
      writeFileSync(f.timeline, f.jsonl([{ at: f.at(1100), state: "working" }, { at: f.job.firstTerminalAt, state: "done" }]));
      const laterTask = f.targetRows.findIndex(rec => rec.type === "user" && rec.uuid !== f.acceptanceEvidence.acceptanceId &&
        typeof (rec.message as { content?: unknown }).content === "string");
      writeFileSync(f.successorTranscript, f.jsonl(usesReader ? f.targetRows.slice(0, laterTask) : f.targetRows));
      if (usesReader) writeFileSync(inventory, JSON.stringify([{ ...publicJob, pid: f.workerPid, state: "done" }]));
    }
    const request = identity.terminalDurableRequestForConversation(owner, control);
    return { kind: "observed", poll: await withWriter(() => bridge.monitorPoll({ agent: "claude", terminalControl: control, durableRequest: request })) };
  };
  ports.authority.observeBackgroundContinuation = ({ conversation, terminalControl, foregroundVerifiedDead }) => {
    assert.equal(foregroundVerifiedDead, !parked);
    return observeManagedClaudeHandoff(identity.terminalDurableRequestForConversation(conversation, terminalControl), options, foregroundVerifiedDead);
  };
  ports.callbacks.verifiedDead = async ({ conversationId, messageId, ...probe }) => {
    deathObservations++;
    return recovery.stallAcceptedForVerifiedDead({ storeDir: "/store", statePath: "/store/state.json", logPath: "/store/events.ndjson",
      expectedConversationId: conversationId, expectedMessageId: messageId, ...probe });
  };
  ports.state.load = () => owner;
  ports.state.persistActivity = input => owner = input.conversation;
  ports.state.persistDetectorDiagnostic = input => {
    const takeover = owner.native_session_takeover;
    assert.ok(isRecord(takeover));
    const prior = takeover.terminal_bridge_detector_diagnostic;
    const diagnostic = detectorDiagnostic(input, isRecord(prior) ? prior : undefined, f.at(1800));
    assert.ok(diagnostic);
    takeover.terminal_bridge_detector_diagnostic = diagnostic;
    const result = prepareDetectorNotification({ conversation: owner, diagnostic, statePath: "/store/state.json", logPath: "/store/events.ndjson",
      prepare: ({ conversation, message }) => ({ callbackMessage: message, prepared: { outcome: "record_only", conversation, message } }) });
    owner = result.conversation;
    return result;
  };
  ports.callbacks.prepareCompletion = ({ completion, terminalMessageId }) => {
    assert.equal(terminalMessageId, receipt.message_id);
    assert.equal(completion.metadata?.prompt_uuid, f.acceptanceEvidence.acceptanceId);
    owner = { ...owner, status: "idle" };
    const prepared = fakePrepared(owner);
    return { claimed: true, conversation: owner, prepared: { ...prepared, message: { ...prepared.message, body: completion.text } } };
  };
  const delivered: PreparedCallback["message"][] = [];
  ports.callbacks.run = prepared => {
    trace.push("delivered:" + prepared.message.type);
    delivered.push(prepared.message);
    return callbackResult(prepared.conversation);
  };
  const run = () => runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: receipt.message_id,
    configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
  await run();
  assert.ok(deathObservations > 0, "the explicit complete-inventory death branch must run");
  if (!transferred) {
    assert.equal(owner.status, "stalled");
    assert.deepEqual(delivered.map(m => [m.type, m.metadata?.reason]), [["error", "completion_detection_unavailable"]]);
    assert.deepEqual(trace.filter(x => x === "delivered:error" || x === "verified-dead stall"), ["delivered:error", "verified-dead stall"]);
    return;
  }
  const takeover = owner.native_session_takeover;
  assert.ok(isRecord(takeover) && isRecord(takeover.terminal_bridge_detector_diagnostic));
  assert.equal(takeover.terminal_bridge_detector_diagnostic.status, "recovered");
  await run(); // A restarted monitor must not issue a second final callback.
  assert.deepEqual(delivered.map(m => [m.turn_id, m.type]), [[receipt.turn_id, "error"], [receipt.turn_id, "done"]]);
  assert.equal(delivered[0].metadata?.reason, "claude_background_view");
  assert.deepEqual(delivered[0].metadata?.background_view, { window_role: "background_view", foreground_pid: f.pid, job_id: f.jobId, worker_pid: f.workerPid });
  for (const expected of [f.jobId, String(f.workerPid)]) assert.ok(delivered[0].body.includes(expected));
  assert.equal(delivered[1].body, "BG-CHECK-1202");
  if (usesReader) {
    const reads = readFileSync(observations, "utf8").trim().split("\n");
    assert.ok(reads.length >= 3, "observe running and independently corroborate done twice");
    assert.ok(reads.every(phase => phase === "released"), "the public reader must never run under a Store writer");
  }
});

test("detector failure notifies without ending monitoring and recovery still delivers completion", async () => {
  const trace: string[] = [];
  const owner = conversation({ claude_transcript_anchor: {}, terminal_bridge_submission: {
    status: "agent_accepted", message_id: "message-1" } });
  owner.executor = { ...owner.executor, kind: "claude" };
  const ports = fakePorts(trace, owner);
  let polls = 0;
  let advisory = false, probes = 0;
  const passiveReason = "The foreground displays a background job; its owner is unknown";
  ports.authority.observeBackgroundContinuation = async ({ foregroundVerifiedDead }) => {
    assert.equal(foregroundVerifiedDead, false);
    probes++;
    return undefined;
  };
  ports.authority.poll = async () => {
    assert.ok(++polls < 6);
    return { kind: "observed", poll: polls === 1
      ? { status: { ...status(), background_view: { window_role: "background_view", foreground_pid: 42 }, capability_limitation: passiveReason } }
      : { status: status(), completion: COMPLETION } };
  };
  ports.state.persistDetectorDiagnostic = input => {
    if (input.limitation) assert.equal(input.limitation, passiveReason, "a passive view cannot attribute a handoff to this Turn");
    const diagnostic = { status: input.limitation ? "limited" : "recovered",
      fingerprint: input.fingerprint, notification_message_id: "notice-1" };
    return { conversation: owner, diagnostic,
      ...(input.limitation ? { prepared: fakePrepared(owner) } : {}) };
  };
  ports.callbacks.run = prepared => {
    if (!advisory) { advisory = true; throw new Error("controller offline"); }
    trace.push("final.delivered");
    return callbackResult(prepared.conversation);
  };
  await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
  assert.equal(advisory, true);
  assert.equal(probes, 1);
  assert.equal(trace.includes("state.markStalled"), false);
  assert.equal(trace.filter(item => item === "final.delivered").length, 1);
});

for (const scenario of ["completed", "conflicting", "timeout", "inactivity", "running", "unreadable"] as const) {
  test(`Claude detached monitor ${scenario}: exact observation survives old background shell and delivers final result`, async t => {
    const incident = claudeMonitorIncident(t);
    const owner = conversation(incident.takeover);
    owner.executor = { ...owner.executor, kind: "claude", actor: "codex", display_name: "Claude" };
    const trace: string[] = [], ports = fakePorts(trace, owner);
    let polls = 0;
    const limitations: string[] = [];
    const now = new Date(scenario === "timeout" ? "2026-11-10T11:20:00.000Z" : scenario === "inactivity" ? "2026-11-10T09:30:00.000Z" : "2026-11-10T09:21:00.000Z");
    ports.runtime.now = () => now; ports.runtime.nowMs = () => now.getTime();
    ports.authority.poll = async () => {
      assert.ok(++polls <= 5, "completion must converge without waiting for the old shell");
      incident.row.status = ["conflicting", "running"].includes(scenario) && polls === 1 ? "busy" : "shell";
      incident.write(!["timeout", "inactivity", "running"].includes(scenario) || polls > 1);
      const savedHash = incident.request.requestHash;
      if (scenario === "unreadable" && polls === 1) incident.request.requestHash = "invalid";
      const poll = await incident.poll();
      incident.request.requestHash = savedHash;
      return { kind: "observed", poll };
    };
    ports.state.persistDetectorDiagnostic = input => {
      if (input.limitation) limitations.push(input.limitation);
      return { conversation: owner, diagnostic: { status: input.limitation ? "limited" : "recovered",
        fingerprint: input.fingerprint, notification_message_id: "notice-1" },
        ...(input.limitation ? { prepared: fakePrepared(owner) } : {}) };
    };
    const completions: string[] = [];
    const prepare = ports.callbacks.prepareCompletion;
    ports.callbacks.prepareCompletion = input => {
      completions.push(input.completion.text);
      return prepare(input);
    };
    await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: "message-1",
      configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
    assert.equal(completions.length, 1);
    assert.match(completions[0], /Foreground done/u);
    assert.equal(trace.includes("state.markStalled"), false);
    assert.ok(incident.selected.includes(incident.row.pid));
    if (["completed", "running"].includes(scenario)) assert.deepEqual(limitations, []);
    else assert.match(limitations.join(" "), scenario === "conflicting" ? /observation_conflict/u
      : scenario === "timeout" ? /completion_hard_timeout/u : scenario === "inactivity" ? /completion_inactivity_timeout/u : /metadata cannot be verified/u);
    assert.equal(trace.filter(s => s === "callback.run").length, ["completed", "running"].includes(scenario) ? 1 : 2);
  });
}


for (const observation of ["temporary reader failure", "no acceptance evidence"] as const) {
  test(`unconfirmed Claude Enter reaches its hard deadline after ${observation}`, async () => {
    const owner = conversation({ terminal_bridge_submission: { message_id: "message-1", status: "enter_dispatched" } });
    owner.executor = { ...owner.executor, kind: "claude" };
    const trace: string[] = [], ports = fakePorts(trace, owner);
    const reads: number[] = [];
    let now = 59_000;
    ports.runtime.nowMs = () => now;
    ports.runtime.sleep = () => {
      assert.ok(now < 60_000, "monitor kept polling an unconfirmed Enter past its hard deadline");
      now = 60_000;
    };
    ports.authority.reconcileAcceptance = async input => {
      reads.push(now);
      return observation === "temporary reader failure"
        ? input.recover(claudeTerminalObservationError({ rows: [], rejectedPids: [], errors: ["claude_reader_failed"] }))
        : input.apply({ outcome: "pending" });
    };
    ports.authority.markAcceptanceUncertain = input => {
      assert.equal(now, 60_000);
      assert.equal(input.conversation, owner);
      assert.equal(input.terminalControl, CONTROL);
      assert.match(input.reason, /hard.*deadline.*acceptance remains unverified/iu);
      trace.push("original-enter.uncertain");
      return { ...owner, status: "stalled", stalled_reason: input.reason };
    };
    await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: "message-1",
      configuration: () => ({ ...CONFIGURATION, hardTimeoutMinutes: 1 }),
      lifecycle: { startedRecorded: true }, ports });
    assert.deepEqual(reads, [59_000, 60_000]);
    assert.deepEqual(trace.filter(event => event === "original-enter.uncertain" || event.startsWith("present:")),
      ["original-enter.uncertain", "present:submission_uncertain"]);
  });
}

test("successful observation with no bound Claude PID still marks acceptance uncertain and finishes", async t => {
  const incident = claudeMonitorIncident(t);
  let owner = conversation({ ...incident.takeover, terminal_bridge_submission: { message_id: "message-1", status: "enter_dispatched" } });
  owner.executor = { ...owner.executor, kind: "claude" };
  const trace: string[] = [], ports = fakePorts(trace, owner);
  ports.authority.reconcileAcceptance = async input => {
    try { detectClaudeTranscriptAcceptance(incident.request, { claudeHome: incident.home, agentRows: [] }); }
    catch (error) { return input.recover(error); }
    throw new Error("missing PID must not be accepted");
  };
  ports.authority.markAcceptanceUncertain = input => {
    assert.match(input.reason, /claude_bound_process_missing:.*successful registry observation/u);
    owner = { ...owner, status: "stalled", stalled_reason: input.reason }; return owner;
  };
  ports.state.persistDetectorDiagnostic = () => { throw new Error("a confirmed missing process must not be treated as a transient reader outage"); };
  await runTerminalMonitor({ initialConversation: owner, expectedTerminalMessageId: "message-1",
    configuration: () => CONFIGURATION, lifecycle: { startedRecorded: true }, ports });
  assert.equal(owner.status, "stalled");
  assert.ok(trace.includes("present:submission_uncertain"));
});
