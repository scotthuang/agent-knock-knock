import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { TerminalAcceptanceApplicationService } from "../src/terminal-acceptance-application-service.js";
import { claudeMonitorIncident } from "./support/claude-monitor-incident.js";
import { terminalMonitorReconciliationEligibility } from "../src/terminal-monitor-reconciliation-eligibility.js";
import { claudeAwaitedBash } from "./fixtures/claude-331-awaited-bash.js";
import { claude331CachedHistory, claude331CachedPaste, claude331PastedRoot } from "./fixtures/claude-331-managed-paste.js";
import { detectClaudeTranscriptAcceptance, detectClaudeTranscriptCompletion } from "../src/claude-local-transcript-provider.js";
import { detectorDiagnostic, prepareDetectorNotification } from "../src/terminal-monitor-diagnostic-notification.js";
import test from "node:test";
import assert from "node:assert/strict";
import {
  createCallbackOutboxService,
  resolveCallbackGatewayRoute,
  type CallbackOutboxServicePorts
} from "../src/callback-outbox-service.js";
import {
  createConversation,
  createMessage,
  type Conversation
} from "../src/protocol.js";
import type { TerminalControlRef } from "../src/terminal-agent-adapter.js";
import { callbackRouteFingerprint } from
  "../src/callback-route-authority.js";
import {
  CALLBACK_ENVELOPE_SCHEMA,
  CALLBACK_ROUTE_SCHEMA,
  createLegacyOpenClawCallbackRoute,
  type CallbackRouteV1
} from "../src/callback-transport.js";

const NOW = new Date("2026-08-14T12:00:00.000Z");
const STATE_PATH = "/store/turn-a/state.json";
const LOG_PATH = "/store/turn-a/events.ndjson";
const TERMINAL_CONTROL: TerminalControlRef = {
  kind: "tmux",
  target: "%11",
  session: "akk",
  window: 1,
  pane: 1,
  panePid: 5102,
  capabilities: ["screen_completion", "durable_completion"]
};
const GENERIC_ROUTE: CallbackRouteV1 = {
  schema: CALLBACK_ROUTE_SCHEMA,
  version: 1,
  transport: "local_ipc_v1",
  profile_id: "desktop-controller",
  profile_revision: "revision-a",
  controller_session_id: "controller-a",
  capabilities: { wake: true, respond: true }
};

test("callback route keeps its gateway URL independent of token rotation", () => {
  assert.deepEqual(resolveCallbackGatewayRoute({
    gatewayUrl: "ws://127.0.0.1:18789"
  }), {
    gatewayUrl: "ws://127.0.0.1:18789",
    token: undefined
  });
  assert.deepEqual(resolveCallbackGatewayRoute(
    { gatewayUrl: "ws://persisted.example" },
    { token: "rotated-private-token" }
  ), {
    gatewayUrl: "ws://persisted.example",
    token: "rotated-private-token"
  });
});

function createHarness(events: Array<Record<string, unknown>> = [], executorKind: "codex" | "claude" = "codex") {
  const conversation = {
    ...createConversation({
      userRequest: "exercise callback preparation",
      sessionId: "session-a",
      turnId: "turn-a",
      executorKind,
      now: NOW
    }),
    status: "waiting_for_agent" as const
  };
  let stored: Conversation = conversation;
  const order: string[] = [];
  const retryMonitors: Array<Record<string, unknown>> = [];
  let dispositionCalls = 0;
  const ports: CallbackOutboxServicePorts = {
    state: {
      load() {
        order.push("load");
        return stored;
      },
      save(_statePath, next) {
        order.push("save");
        stored = next;
      },
      readEvents() {
        order.push("read-events");
        return events;
      },
      append(_logPath, event) {
        order.push(`append:${String(event.event)}`);
      },
      appendMessage() {
        order.push("append:message");
      },
      assertWriterCompatible() {
        order.push("assert:writer-compatible");
      },
      withTransaction(_statePath, operation) {
        order.push("acquire");
        try {
          return operation();
        } finally {
          order.push("release");
        }
      },
      withWriter(storeDir, operation) {
        order.push(`writer:${storeDir}`);
        try {
          return operation();
        } finally {
          order.push("writer:release");
        }
      },
      storeDirForStatePath(statePath) {
        order.push("derive:store-dir");
        return statePath.startsWith("/other/") ? "/other" : "/store";
      },
      logPathForStatePath: () => LOG_PATH
    },
    authority: {
      assertNoDeferredTransfer() {
        order.push("assert:no-deferred");
      },
      assertBindingCurrent() {
        order.push("assert:binding");
      },
      resolveCompletionDispatch() {
        order.push("resolve:completion-dispatch");
        return true;
      }
    },
    retry: {
      isProcessAlive() {
        dispositionCalls += 1;
        return false;
      },
      startMonitor(input) {
        order.push("start:retry-monitor");
        retryMonitors.push({ ...input });
        return { pid: 4102 };
      },
      attemptLeaseMs: 120_000,
      delaysMs: [5_000, 15_000, 60_000, 60_000]
    },
    runtime: {
      now: () => NOW,
      nowMs: () => NOW.getTime(),
      pid: () => 3102,
      log(_level, event) {
        order.push(`log:${event}`);
      },
      textSummary: (value) => value,
      sleepSync() {},
      crashCheckpoint() {
        order.push("crash-checkpoint");
      }
    },
    delivery: {
      deliver() {
        throw new Error("delivery is not expected in preparation tests");
      },
      runTransaction() {
        throw new Error("nested transaction is not expected in preparation tests");
      }
    }
  };
  return {
    conversation,
    order,
    ports,
    service: createCallbackOutboxService(ports),
    stored: () => stored,
    replaceStored: (next: Conversation) => {
      stored = next;
    },
    retryMonitors,
    dispositionCalls: () => dispositionCalls
  };
}

function callbackMessage(conversation: Conversation) {
  return createMessage({
    conversation,
    id: "message-a",
    from: "codex",
    to: "openclaw",
    type: "done",
    body: "complete",
    now: NOW
  });
}

test("managed callbacks cannot claim or schedule another Host's route", () => {
  const h = createHarness();
  (h.conversation as Conversation).callback_route = GENERIC_ROUTE;
  h.ports.delivery.canDeliver = () => false;
  const options = { statePath: STATE_PATH, messageJson: JSON.stringify(callbackMessage(h.conversation)), preserveMessageId: true };
  assert.throws(() => h.service.prepare({ options, logPath: LOG_PATH }), /no delivery attempt was claimed/u);
  assert.equal(h.stored().callback_delivery, undefined);
  assert.equal(h.retryMonitors.length, 0);
  h.ports.delivery.canDeliver = () => true;
  assert.equal(h.service.prepare({ options, logPath: LOG_PATH }).outcome, "deliver");
  const delivery = h.stored().callback_delivery as Record<string, unknown>;
  h.replaceStored({ ...h.stored(), callback_delivery: { ...delivery,
    attempt_pid: undefined, attempt_lease_expires_at: undefined,
    retry_monitor_pid: undefined, next_attempt_at: undefined } });
  const before = structuredClone(h.stored());
  h.ports.delivery.canDeliver = () => false;
  assert.equal(h.service.reconcileDelivery({ statePath: STATE_PATH, logPath: LOG_PATH }).reason,
    "callback_route_runtime_unavailable");
  h.service.runRetryMonitor({ statePath: STATE_PATH, initialDelayMs: 0 });
  assert.deepEqual(h.stored(), before);
  assert.equal(h.retryMonitors.length, 1);
  h.ports.delivery.canDeliver = () => true;
  assert.equal(h.service.reconcileDelivery({ statePath: STATE_PATH, logPath: LOG_PATH }).status, "launched");
  assert.equal(h.retryMonitors.length, 2);
});

test("fresh callback preparation preserves watchdog, event, state, and log order", () => {
  const harness = createHarness();
  const message = callbackMessage(harness.conversation);
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(message),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });

  assert.equal(prepared.outcome, "deliver");
  assert.deepEqual(harness.order, [
    "load",
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding",
    "start:retry-monitor",
    "append:message",
    "append:callback_delivery_pending",
    "append:callback_retry_monitor_launched",
    "save",
    "log:callback_received"
  ]);
  const delivery = harness.stored().callback_delivery as Record<string, unknown>;
  assert.equal(delivery.status, "pending");
  assert.equal(delivery.attempt_pid, 3102);
  assert.equal(delivery.retry_monitor_pid, 4102);
  assert.equal(delivery.attempt_lease_expires_at, "2026-08-14T12:02:00.000Z");
});

test("duplicate callback logs without mutating its durable outbox", () => {
  const initial = createHarness();
  const message = callbackMessage(initial.conversation);
  const harness = createHarness([{
    event: "message",
    message
  }]);
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(message),
      preserveMessageId: true
    },
    logPath: LOG_PATH
  });

  assert.equal(prepared.outcome, "duplicate");
  assert.deepEqual(harness.order, [
    "load",
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding",
    "log:callback_duplicate"
  ]);
  assert.strictEqual(harness.stored(), harness.conversation);
});

test("released callback rejection follows binding and short-circuits persistence", () => {
  const harness = createHarness();
  (harness.conversation as Conversation).status = "idle";
  assert.throws(() => harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true
    },
    logPath: LOG_PATH
  }), /refusing late callback .* for released Turn .* \(idle\)/u);
  assert.deepEqual(harness.order, [
    "load",
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding"
  ]);
});

test("supersede recovery admits only the dedicated callback status policy", () => {
  const run = (status: Conversation["status"]) => {
    const harness = createHarness();
    (harness.conversation as Conversation).status = status;
    (harness.conversation as Conversation).native_session_takeover = {
      terminal_bridge_message_id: "terminal-message-a"
    };
    const result = harness.service.prepareTerminalCompletion({
      options: { statePath: STATE_PATH },
      statePath: STATE_PATH,
      logPath: LOG_PATH,
      conversationId: harness.conversation.conversation_id,
      actor: "codex",
      terminalControl: TERMINAL_CONTROL,
      terminalMessageId: "terminal-message-a",
      allowSupersedeRecovery: true,
      completion: {
        source: "screen",
        text: "Finished.",
        timestamp: NOW.toISOString()
      }
    });
    return { harness, result };
  };

  const superseded = run("waiting_for_openclaw");
  assert.equal(superseded.result.claimed, true);
  const legacyCallback = run("callback_pending");
  assert.deepEqual(legacyCallback.result, {
    claimed: false,
    conversation: legacyCallback.harness.conversation,
    reason: "conversation_no_longer_waiting"
  });
  assert.deepEqual(legacyCallback.harness.order, [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "release",
    "writer:release"
  ]);
});

test("callback preparation validates its message before state path derivation", () => {
  const harness = createHarness();

  assert.throws(() => harness.service.prepare({
    options: { statePath: STATE_PATH },
    logPath: LOG_PATH
  }), /--message-json is required/u);
  assert.deepEqual(harness.order, []);
});

test("prepared delivery derives writer authority from its current state path", () => {
  const harness = createHarness();
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });
  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") {
    return;
  }

  prepared.statePath = "/other/turn-a/state.json";
  let assertedStoreDir: string | undefined;
  harness.ports.state.withWriter = (storeDir) => {
    assertedStoreDir = storeDir;
    throw new Error("stop after writer authority check");
  };
  assert.throws(
    () => harness.service.runPrepared(prepared),
    /stop after writer authority check/u
  );
  assert.equal(assertedStoreDir, "/other");
});

test("Close committed after callback preparation prevents transport start", () => {
  const harness = createHarness();
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });
  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  const current = harness.stored();
  const delivery = current.callback_delivery as Record<string, unknown>;
  harness.replaceStored({
    ...current,
    status: "closed",
    closed_at: NOW.toISOString(),
    close_reason: "closed by request",
    disposition: "user_abandoned_management",
    callback_expected: false,
    callback_delivery: {
      ...delivery,
      status: "superseded",
      superseded_at: NOW.toISOString(),
      superseded_reason: "superseded_by_conversation_close"
    }
  });
  let deliveries = 0;
  harness.ports.delivery.deliver = () => {
    deliveries += 1;
    throw new Error("transport must not start");
  };

  const beforeRun = harness.order.length;
  const result = harness.service.runPrepared(prepared);

  assert.equal(result.delivered, false);
  assert.equal(result.duplicate, true);
  assert.equal(deliveries, 0);
  assert.equal(
    (harness.stored().callback_delivery as Record<string, unknown>)
      .transport_started_at,
    undefined
  );
  assert.deepEqual(harness.order.slice(beforeRun), [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "release",
    "writer:release",
    "load"
  ]);
});

test("completion-close preparation still starts its own callback transport", () => {
  const harness = createHarness();
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback",
      closeTerminalBridgeOnDone: true
    },
    logPath: LOG_PATH
  });
  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  assert.equal(harness.stored().status, "closed");
  let deliveries = 0;
  harness.ports.delivery.deliver = () => {
    deliveries += 1;
    return {
      kind: "test",
      injection: { status: "accepted" },
      wake: { status: "accepted" }
    };
  };

  const result = harness.service.runPrepared(prepared);

  assert.equal(result.delivered, true);
  assert.equal(deliveries, 1);
  assert.equal(result.conversation.status, "closed");
  assert.equal(
    (result.conversation.callback_delivery as Record<string, unknown>).status,
    "delivered"
  );
});

test("Close after callback transport start is not revived by settlement", () => {
  const harness = createHarness();
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });
  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  harness.ports.delivery.deliver = () => {
    const current = harness.stored();
    const delivery = current.callback_delivery as Record<string, unknown>;
    harness.replaceStored({
      ...current,
      status: "closed",
      closed_at: NOW.toISOString(),
      close_reason: "closed by request",
      disposition: "user_abandoned_management",
      callback_expected: false,
      callback_delivery: {
        ...delivery,
        status: "superseded",
        superseded_at: NOW.toISOString(),
        superseded_reason: "superseded_by_conversation_close"
      }
    });
    return {
      kind: "test",
      injection: { status: "accepted" },
      wake: { status: "accepted" }
    };
  };

  const result = harness.service.runPrepared(prepared);

  assert.equal(result.delivered, true);
  assert.equal(result.conversation.status, "closed");
  assert.equal(
    (result.conversation.callback_delivery as Record<string, unknown>).status,
    "superseded"
  );
  assert.deepEqual(harness.order.slice(-7), [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "append:callback_delivery_settle_skipped",
    "release",
    "writer:release"
  ]);
});

test("callback transport start is durable before the external delivery", () => {
  const harness = createHarness();
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });
  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  harness.ports.delivery.deliver = () => {
    const delivery = harness.stored().callback_delivery as
      Record<string, unknown>;
    assert.equal(delivery.transport_started_at, NOW.toISOString());
    return {
      kind: "test",
      injection: { status: "accepted" },
      wake: { status: "accepted" }
    };
  };

  const result = harness.service.runPrepared(prepared);

  assert.equal(result.delivered, true);
  assert.equal(
    (harness.stored().callback_delivery as Record<string, unknown>)
      .transport_started_at,
    NOW.toISOString()
  );
});

test("non-retryable requests preserve the two fresh disposition observations", () => {
  const harness = createHarness();
  const message = callbackMessage(harness.conversation);
  (harness.conversation as Conversation).callback_delivery = {
    status: "pending",
    message,
    attempts: 1,
    attempt_pid: 4102,
    attempt_lease_expires_at: "2026-08-14T12:02:00.000Z"
  };
  let dispositionCalls = 0;
  harness.ports.retry.isProcessAlive = () => {
    dispositionCalls += 1;
    return true;
  };

  assert.throws(() => harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(message),
      retryPending: true
    },
    logPath: LOG_PATH
  }), /callback attempt 1 is already in flight \(pid 4102\)/u);
  assert.equal(dispositionCalls, 2);
});

test("terminal completion holds the state claim through outbox preparation", () => {
  const harness = createHarness();
  harness.ports.delivery.canDeliver = () => false;
  (harness.conversation as Conversation).native_session_takeover = {
    terminal_bridge_message_id: "terminal-message-a"
  };

  const result = harness.service.prepareTerminalCompletion({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversationId: harness.conversation.conversation_id,
    actor: "codex",
    terminalControl: TERMINAL_CONTROL,
    terminalMessageId: "terminal-message-a",
    completion: {
      source: "durable",
      outcome: "success",
      id: "completion-a",
      text: "Finished exactly once.",
      timestamp: NOW.toISOString(),
      confidence: "high",
      metadata: { match: "exact_bound_rollout" }
    }
  });

  assert.equal(result.claimed, true);
  assert.equal(result.prepared.outcome, "record_only", "local completion needs no callback delivery authority");
  assert.deepEqual(harness.order, [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "save",
    "append:terminal_bridge_completion_claimed",
    "append:terminal_bridge_completion_detected",
    "load",
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding",
    "append:message",
    "save",
    "log:callback_received",
    "log:callback_recorded_only",
    "crash-checkpoint",
    "release",
    "writer:release",
    "resolve:completion-dispatch"
  ]);
});

test("a cache-backed Claude request delivers its own final exactly once across repeated completion polls", {
  skip: process.platform === "win32"
}, async t => {
  const f = claudeMonitorIncident(t);
  f.write(false, false); // Leave only the records from before the Send.
  f.row.status = "idle";
  const { sessionId, cwd } = f.request;
  const sample = { ...claude331CachedPaste, timestamp: "2026-11-10T09:18:43.170Z" };
  const h = createHarness([], "claude");
  const submission = { message_id: "message-1", status: "enter_dispatched", enter_dispatched_at: sample.timestamp };
  const takeover = { ...f.takeover, terminal_bridge_submission: submission };
  Object.assign(h.conversation, { gateway_method: "agent-knock-knock.callback", native_session_takeover: takeover });
  const request = { ...f.request, requestText: sample.text, requestHash: createHash("sha256").update(sample.text).digest("hex"),
    context: { ...f.request.context, nativeTakeover: takeover, conversation: h.conversation } };
  const opts = { claudeHome: f.home, agentRows: [f.row] };
  const root = { ...claude331PastedRoot(sample), sessionId, cwd };
  const append = (rows: Record<string, unknown>[]) => fs.appendFileSync(f.file, rows.map(row => JSON.stringify(row) + "\n").join(""));
  const history = claude331CachedHistory(cwd, sessionId, sample.timestamp);
  fs.writeFileSync(path.join(f.home, "history.jsonl"), JSON.stringify(history) + "\n", { mode: 0o600 });
  append([root]);
  const enteredAt = Date.parse(submission.enter_dispatched_at);
  const acceptance = new TerminalAcceptanceApplicationService<Conversation>({
    clock: { nowMs: () => enteredAt + 60_000 },
    binding: { recover: async turn => ({ turn, state: "not_applicable" }) },
    acceptance: { detect: async () => detectClaudeTranscriptAcceptance(request, opts) },
    terminal: { proveExactDraftStillPresent: async () => false },
    repository: { commit: async ({ turn, resolution }) => {
      assert.equal(resolution.outcome, "agent_accepted");
      assert.equal(resolution.evidence.acceptanceId, sample.uuid);
      assert.equal(resolution.evidence.requestHash, request.requestHash);
      Object.assign(submission, { status: resolution.outcome, acceptance_evidence: resolution.evidence });
      return turn;
    } }
  });
  const reconcile = () => acceptance.reconcile({ executor: "claude", turn: h.conversation,
    project: turn => ({ turnStatus: turn.status, messageId: submission.message_id, submissionStatus: submission.status,
      requestText: sample.text, enterDispatchedAtMs: enteredAt }) });
  assert.equal((await reconcile()).outcome, "pending");
  assert.equal(submission.status, "enter_dispatched");
  const cache = path.join(f.home, "paste-cache");
  fs.mkdirSync(cache, { mode: 0o755 });
  const file = path.join(cache, history.pastedContents[sample.slot].contentHash + ".txt");
  fs.writeFileSync(file, sample.text, { mode: 0o600 });
  assert.equal((await reconcile()).outcome, "accepted");
  assert.equal(submission.status, "agent_accepted");
  fs.unlinkSync(file); // A saved native receipt remains valid after cache eviction.
  const inspect = () => detectClaudeTranscriptCompletion(request, opts);
  const final = (id: string, parentUuid: string, text: string, timestamp: string) => ({
    type: "assistant", uuid: id, parentUuid, cwd, sessionId, version: "2.1.331", timestamp, isSidechain: false, entrypoint: "cli",
    message: { role: "assistant", id, stop_reason: "end_turn", content: [{ type: "text", text }] }
  });
  const duration = (uuid: string, parentUuid: string, timestamp: string) => ({
    type: "system", uuid, parentUuid, cwd, sessionId, version: "2.1.331", timestamp, isSidechain: false, entrypoint: "cli",
    subtype: "turn_duration", durationMs: 200
  });
  const at = (n: number) => new Date(Date.parse(sample.timestamp) + n * 1000).toISOString();
  const uuid = (n: number) => "dc000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const later = (parentUuid: string) => [
    { ...root, uuid: uuid(3), parentUuid, promptId: uuid(4), timestamp: at(3), message: { role: "user", content: "Another task" } },
    final(uuid(5), uuid(3), "Other task finished", at(4)), duration(uuid(6), uuid(5), at(5))
  ];
  const offset = fs.statSync(f.file).size;
  append(later(sample.uuid));
  assert.equal(inspect(), undefined, "another input's complete end-turn cannot settle the accepted paste");
  fs.truncateSync(f.file, offset);
  append([final(uuid(1), sample.uuid, "Original result", at(1)), duration(uuid(2), uuid(1), at(2)), ...later(uuid(2))]);

  const delivered: string[] = [];
  h.ports.delivery.deliver = () => {
    delivered.push("accepted");
    return { kind: "test", injection: { status: "accepted" }, wake: { status: "accepted" } };
  };
  for (let poll = 0; poll < 3; poll++) {
    const completion = inspect();
    assert.equal(completion?.metadata?.prompt_uuid, sample.uuid);
    assert.equal(completion.text, "Original result");
    const prepared = h.service.prepareTerminalCompletion({ options: { statePath: STATE_PATH },
      statePath: STATE_PATH, logPath: LOG_PATH, conversationId: h.conversation.conversation_id, actor: "claude-code",
      terminalControl: TERMINAL_CONTROL, terminalMessageId: "message-1", completion });
    if (prepared.claimed) {
      assert.equal(prepared.prepared.message.body, "Original result");
      h.service.runPrepared(prepared.prepared);
    }
  }
  assert.deepEqual(delivered, ["accepted"]);
  assert.equal(h.order.filter(event => event === "append:terminal_bridge_completion_claimed").length, 1);
  assert.equal(h.order.filter(event => event === "append:terminal_bridge_completion_detected").length, 1);
});

test("terminal completion claim conflict releases without preparing an outbox", () => {
  const harness = createHarness();
  (harness.conversation as Conversation).native_session_takeover = {
    terminal_bridge_message_id: "terminal-message-a",
    terminal_bridge_completion_claim: {
      terminal_bridge_message_id: "terminal-message-a",
      completion_fingerprint: "different",
      callback_message_id: "different",
      outcome: "success",
      claimed_at: NOW.toISOString()
    }
  };

  const result = harness.service.prepareTerminalCompletion({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversationId: harness.conversation.conversation_id,
    actor: "codex",
    terminalControl: TERMINAL_CONTROL,
    terminalMessageId: "terminal-message-a",
    completion: {
      source: "screen",
      text: "Finished.",
      timestamp: NOW.toISOString()
    }
  });

  assert.deepEqual(result, {
    claimed: false,
    conversation: harness.conversation,
    reason: "terminal_bridge_completion_claim_conflict"
  });
  assert.deepEqual(harness.order, [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "release",
    "writer:release"
  ]);
});

test("approval preparation reuses its persisted callback identity", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    gateway_method: "agent-knock-knock.callback",
    native_session_takeover: {
      terminal_bridge_approval: {
        callback_message_id: "approval-message-a",
        callback_message_ts: "2026-08-14T11:58:00.000Z"
      }
    }
  });

  const result = harness.service.prepareApprovalNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: harness.conversation,
    actor: "codex",
    type: "question",
    body: "Approve this request?",
    metadata: { source: "terminal_bridge" }
  });

  assert.equal(result.callbackMessage.id, "approval-message-a");
  assert.equal(result.callbackMessage.ts, "2026-08-14T11:58:00.000Z");
  assert.ok(result.prepared);
  assert.equal(result.prepared.outcome, "deliver");
  assert.deepEqual(harness.order, [
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding",
    "start:retry-monitor",
    "append:message",
    "append:callback_delivery_pending",
    "append:callback_retry_monitor_launched",
    "save",
    "log:callback_received"
  ]);
  const delivery = harness.stored().callback_delivery as Record<string, unknown>;
  assert.equal(delivery.kind, "approval_notification");
  assert.deepEqual(delivery.message, result.callbackMessage);
});

test("interaction preparation keeps its stable identity and exposes only safe questionnaire metadata", () => {
  const harness = createHarness();
  const privatePromptFingerprint = "a".repeat(64);
  const interactionState = {
    schema: "agent-knock-knock/terminal-interaction",
    version: 1,
    interaction_id: "ti_questionnaire_a",
    turn_id: harness.conversation.turn_id,
    agent: "codex",
    kind: "questionnaire",
    state: "pending",
    step: { index: 1, total: 1 },
    questions: [{
      question_id: "question_a",
      prompt: "Choose one option.",
      required: true,
      response_kind: "single_select",
      options: [
        { option_id: "option_a", label: "Option A" },
        { option_id: "option_b", label: "Option B" }
      ]
    }],
    expires_at: "2026-08-14T12:01:00.000Z",
    capabilities: {
      respond: true,
      batch_response: false,
      free_text: false,
      multi_select: false
    }
  } as const;
  const safeMetadata = {
    source: "terminal_bridge",
    reason: "interaction_required",
    terminal: { provider: "tmux", target: "%11", agent: "codex" },
    interaction_state: interactionState
  };
  Object.assign(harness.conversation as Conversation, {
    gateway_method: "agent-knock-knock.callback",
    native_session_takeover: {
      terminal_bridge_interaction_notification: {
        callback_message_id: "interaction-message-a",
        callback_message_ts: "2026-08-14T11:59:00.000Z",
        interaction_id: interactionState.interaction_id,
        prompt_fingerprint: privatePromptFingerprint
      }
    }
  });

  const result = harness.service.prepareInteractionNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: harness.conversation,
    actor: "codex",
    body: "A native questionnaire is waiting for one response.",
    metadata: safeMetadata
  });

  assert.equal(result.callbackMessage.id, "interaction-message-a");
  assert.equal(result.callbackMessage.ts, "2026-08-14T11:59:00.000Z");
  assert.equal(result.callbackMessage.type, "question");
  assert.equal(result.callbackMessage.requires_response, true);
  assert.deepEqual(
    result.callbackMessage.metadata.interaction_state,
    interactionState
  );
  assert.equal(
    Object.hasOwn(result.callbackMessage.metadata, "interaction_prompt_fingerprint"),
    false
  );
  assert.doesNotMatch(
    JSON.stringify(result.callbackMessage),
    new RegExp(privatePromptFingerprint, "u")
  );
  assert.ok(result.prepared);
  assert.equal(result.prepared.outcome, "deliver");
  assert.equal(result.prepared.conversation.status, "waiting_for_openclaw");
  assert.equal(result.prepared.conversation.response_rounds_used, 1);
  assert.equal(
    result.prepared.conversation.callback_notification_delivery,
    undefined
  );
  const delivery = harness.stored().callback_delivery as Record<string, unknown>;
  assert.equal(delivery.kind, "interaction_notification");
  assert.deepEqual(delivery.message, result.callbackMessage);
  assert.doesNotMatch(
    JSON.stringify(delivery.callback_envelope),
    new RegExp(privatePromptFingerprint, "u")
  );
});

test("manual interaction preparation wakes without transferring Turn ownership", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    gateway_method: "agent-knock-knock.callback",
    native_session_takeover: {
      terminal_bridge_interaction_notification: {
        callback_message_id: "interaction-manual-a",
        callback_message_ts: "2026-08-14T11:59:00.000Z",
        interaction_id: "ti_manual_a",
        prompt_fingerprint: "a".repeat(64)
      }
    }
  });

  const result = harness.service.prepareInteractionNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: harness.conversation,
    actor: "codex",
    body: "Manual terminal response is required.",
    metadata: {
      source: "terminal_bridge",
      reason: "interaction_manual_required"
    },
    requiresResponse: false
  });

  assert.equal(result.callbackMessage.type, "question");
  assert.equal(result.callbackMessage.requires_response, false);
  assert.ok(result.prepared);
  assert.equal(result.prepared.conversation.status, "waiting_for_agent");
  assert.equal(result.prepared.conversation.response_rounds_used, 0);
  const delivery = harness.stored().callback_delivery as Record<string, unknown>;
  assert.equal(delivery.kind, "interaction_notification");
  assert.equal(
    (delivery.message as Record<string, unknown>).requires_response,
    false
  );
});

test("async question uses the independent notification lane through failure and completion", () => {
  const harness = createHarness();
  const lifecycle = { status: "delivered", kind: "previous_lifecycle" };
  Object.assign(harness.conversation as Conversation, {
    gateway_method: "agent-knock-knock.callback",
    callback_delivery: lifecycle,
    native_session_takeover: {
      terminal_bridge_interaction_notification: {
        callback_message_id: "async-question-a",
        callback_message_ts: NOW.toISOString()
      }
    }
  });
  const preparation = harness.service.prepareInteractionNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: harness.conversation,
    actor: "codex",
    body: "Optional async question while work continues.",
    metadata: { interaction_state: { kind: "async_question" } },
    requiresResponse: false
  });
  assert.ok(preparation.prepared);
  if (preparation.prepared.outcome !== "deliver") assert.fail("expected outbox");
  assert.equal(preparation.prepared.callbackOutboxLane, "notification");
  assert.equal(preparation.callbackMessage.requires_response, false);
  assert.equal(harness.stored().status, "waiting_for_agent");
  assert.equal(harness.stored().response_rounds_used, 0);
  assert.strictEqual(harness.stored().callback_delivery, lifecycle);
  harness.ports.delivery.deliver = () => {
    throw new Error("notification unavailable");
  };
  assert.throws(
    () => harness.service.runPrepared(preparation.prepared!),
    /notification unavailable/u
  );
  assert.equal(harness.stored().status, "waiting_for_agent");
  assert.equal((harness.stored().callback_notification_delivery as
    Record<string, unknown>).status, "failed");
  const completed = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.stored())),
      preserveMessageId: true,
      gatewayMethod: "agent-knock-knock.callback"
    },
    logPath: LOG_PATH
  });
  assert.equal(completed.conversation.status, "idle");
  assert.equal((completed.conversation.callback_notification_delivery as
    Record<string, unknown>).status, "superseded");
});

test("approval without a gateway keeps the stable message out of the outbox", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    native_session_takeover: {
      terminal_bridge_approval: {
        callback_message_id: "approval-message-a",
        callback_message_ts: "2026-08-14T11:58:00.000Z"
      }
    }
  });

  const result = harness.service.prepareApprovalNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: harness.conversation,
    actor: "codex",
    type: "blocked",
    body: "Resolve this request in the terminal.",
    metadata: { source: "terminal_bridge" }
  });

  assert.equal(result.delivered, false);
  assert.equal(result.callbackMessage.id, "approval-message-a");
  assert.deepEqual(harness.order, []);
  assert.strictEqual(harness.stored(), harness.conversation);
});

test("stall notification preparation uses an independent advisory outbox", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    status: "stalled",
    callback_route: GENERIC_ROUTE,
    callback_delivery: {
      status: "pending",
      message: callbackMessage(harness.conversation),
      attempts: 1
    }
  });
  const lifecycleDelivery = (harness.conversation as Conversation)
    .callback_delivery;
  const message = createMessage({
    conversation: harness.conversation,
    id: "stall-message-a",
    from: "codex",
    to: "openclaw",
    type: "error",
    requiresResponse: false,
    body: "The managed terminal task stalled.",
    now: NOW
  });

  const result = harness.service.prepareStallNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: {
      ...harness.conversation,
      stalled_notification_message_id: message.id
    },
    message
  });

  assert.ok(result.prepared);
  assert.equal(result.prepared.outcome, "deliver");
  if (result.prepared.outcome !== "deliver") return;
  assert.equal(result.prepared.callbackOutboxLane, "notification");
  assert.equal(result.prepared.conversation.status, "stalled");
  assert.strictEqual(
    result.prepared.conversation.callback_delivery,
    lifecycleDelivery
  );
  assert.equal(
    result.prepared.conversation.stalled_notification_sent_at,
    undefined
  );
  const advisory = result.prepared.conversation
    .callback_notification_delivery as Record<string, unknown>;
  assert.equal(advisory.status, "pending");
  assert.equal(advisory.kind, "stall_notification");
  assert.deepEqual(advisory.message, message);
  assert.deepEqual(advisory.callback_route, GENERIC_ROUTE);
  assert.deepEqual(harness.order, [
    "derive:store-dir",
    "assert:no-deferred",
    "read-events",
    "assert:binding",
    "start:retry-monitor",
    "append:message",
    "append:callback_notification_delivery_pending",
    "append:callback_notification_retry_monitor_launched",
    "save",
    "log:callback_received"
  ]);
});

test("accepted stall notification settles sent evidence without changing Turn phase", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    status: "stalled",
    callback_route: GENERIC_ROUTE
  });
  const message = createMessage({
    conversation: harness.conversation,
    id: "stall-message-accepted",
    from: "codex",
    to: "openclaw",
    type: "error",
    requiresResponse: false,
    body: "The managed terminal task stalled.",
    now: NOW
  });
  const preparation = harness.service.prepareStallNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: {
      ...harness.conversation,
      stalled_notification_message_id: message.id
    },
    message
  });
  assert.ok(preparation.prepared);
  if (!preparation.prepared || preparation.prepared.outcome !== "deliver") {
    return;
  }
  harness.ports.delivery.deliver = () => ({
    kind: "local_ipc_v1",
    injection: { status: "accepted", accepted_at: NOW.toISOString() },
    wake: { status: "accepted", accepted_at: NOW.toISOString() },
    attempt_outcome: {
      disposition: "accepted",
      accepted_at: NOW.toISOString(),
      acceptance_id: "acceptance-stall-a"
    }
  });

  const result = harness.service.runPrepared(preparation.prepared);

  assert.equal(result.delivered, true);
  assert.equal(result.conversation.status, "stalled");
  assert.equal(
    result.conversation.stalled_notification_sent_at,
    NOW.toISOString()
  );
  assert.equal(
    result.conversation.stalled_notification_message_id,
    message.id
  );
  assert.equal(
    (result.conversation.callback_notification_delivery as
      Record<string, unknown>).status,
    "delivered"
  );
});

test("startup reconciliation restarts only the notification lane", () => {
  const harness = createHarness();
  const message = createMessage({
    conversation: harness.conversation,
    id: "stall-message-reconcile",
    from: "codex",
    to: "openclaw",
    type: "error",
    requiresResponse: false,
    body: "The managed terminal task stalled.",
    now: NOW
  });
  const lifecycleDelivery = {
    status: "delivered",
    attempts: 1,
    message: callbackMessage(harness.conversation)
  };
  Object.assign(harness.conversation as Conversation, {
    status: "stalled",
    callback_route: GENERIC_ROUTE,
    callback_delivery: lifecycleDelivery,
    callback_notification_delivery: {
      status: "failed",
      attempts: 1,
      message,
      attempt_outcome: {
        disposition: "retryable_failure",
        error_code: "temporarily_unavailable"
      }
    }
  });

  const result = harness.service.reconcileDelivery({
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    delayMs: 7_000,
    callbackOutboxLane: "notification"
  });

  assert.equal(result.handled, true);
  assert.equal(result.status, "launched");
  assert.equal(result.reason,
    "callback_notification_delivery_reconciliation");
  assert.deepEqual(harness.retryMonitors, [{
    statePath: STATE_PATH,
    delayMs: 7_000,
    callbackOutboxLane: "notification"
  }]);
  assert.strictEqual(harness.stored().callback_delivery, lifecycleDelivery);
  const advisory = harness.stored().callback_notification_delivery as
    Record<string, unknown>;
  assert.equal(advisory.retry_monitor_pid, 4102);
  assert.equal(advisory.next_attempt_at, "2026-08-14T12:00:07.000Z");
  assert.deepEqual(harness.order, [
    "derive:store-dir",
    "writer:/store",
    "acquire",
    "load",
    "derive:store-dir",
    "assert:no-deferred",
    "start:retry-monitor",
    "save",
    "append:callback_notification_retry_monitor_launched",
    "release",
    "writer:release"
  ]);
});

test("notification retry reuses its durable payload and settles acceptance", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    status: "stalled",
    callback_route: GENERIC_ROUTE,
    callback_delivery: {
      status: "delivered",
      attempts: 1,
      message: callbackMessage(harness.conversation)
    }
  });
  const message = createMessage({
    conversation: harness.conversation,
    id: "stall-message-retry",
    from: "codex",
    to: "openclaw",
    type: "error",
    requiresResponse: false,
    body: "The managed terminal task stalled.",
    now: NOW
  });
  const preparation = harness.service.prepareStallNotification({
    options: { statePath: STATE_PATH },
    statePath: STATE_PATH,
    logPath: LOG_PATH,
    conversation: {
      ...harness.conversation,
      stalled_notification_message_id: message.id
    },
    message
  });
  assert.ok(preparation.prepared);
  if (!preparation.prepared || preparation.prepared.outcome !== "deliver") {
    return;
  }
  harness.ports.delivery.deliver = () => ({
    kind: "local_ipc_v1",
    injection: { status: "failed" },
    wake: { status: "not_attempted" },
    attempt_outcome: {
      disposition: "retryable_failure",
      error_code: "temporarily_unavailable"
    }
  });
  assert.throws(
    () => harness.service.runPrepared(preparation.prepared),
    /temporarily_unavailable/u
  );
  assert.equal(
    (harness.stored().callback_notification_delivery as
      Record<string, unknown>).status,
    "failed"
  );
  assert.equal(harness.stored().stalled_notification_sent_at, undefined);

  let retriedMessageId: string | undefined;
  harness.ports.delivery.deliver = (input) => {
    retriedMessageId = input.message.id;
    assert.equal(input.attempt.number, 2);
    return {
      kind: "local_ipc_v1",
      injection: { status: "accepted", accepted_at: NOW.toISOString() },
      wake: { status: "accepted", accepted_at: NOW.toISOString() },
      attempt_outcome: {
        disposition: "accepted",
        accepted_at: NOW.toISOString(),
        acceptance_id: "notification-retry-accepted"
      }
    };
  };
  harness.ports.delivery.runTransaction = (options) => {
    const prepared = harness.service.prepare({ options, logPath: LOG_PATH });
    return harness.service.runPrepared(prepared);
  };

  harness.service.runRetryMonitor({
    statePath: STATE_PATH,
    initialDelayMs: 0,
    callbackOutboxLane: "notification"
  });

  assert.equal(retriedMessageId, message.id);
  assert.equal(harness.stored().status, "stalled");
  assert.equal(
    (harness.stored().callback_notification_delivery as
      Record<string, unknown>).status,
    "delivered"
  );
  assert.equal(
    harness.stored().stalled_notification_sent_at,
    NOW.toISOString()
  );
  assert.equal(
    (harness.stored().callback_delivery as Record<string, unknown>).status,
    "delivered"
  );
});

test("generic callback-only preparation persists an immutable route and envelope", () => {
  const harness = createHarness();
  const message = callbackMessage(harness.conversation);
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(message),
      preserveMessageId: true,
      callbackRoute: GENERIC_ROUTE
    },
    logPath: LOG_PATH
  });

  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  assert.deepEqual(prepared.callbackRoute, GENERIC_ROUTE);
  const delivery = harness.stored().callback_delivery as Record<string, unknown>;
  assert.deepEqual(delivery.callback_route, GENERIC_ROUTE);
  const envelope = delivery.callback_envelope as Record<string, unknown>;
  assert.equal(envelope.schema, CALLBACK_ENVELOPE_SCHEMA);
  assert.deepEqual(envelope.route, {
    transport: GENERIC_ROUTE.transport,
    profile_id: GENERIC_ROUTE.profile_id,
    profile_revision: GENERIC_ROUTE.profile_revision,
    controller_session_id: GENERIC_ROUTE.controller_session_id
  });
  assert.deepEqual(envelope.source, {
    kind: "managed_turn",
    session_id: "session-a",
    turn_id: "turn-a",
    conversation_id: "turn-a"
  });
  assert.equal(JSON.stringify(delivery).includes("token"), false);
});

test("fresh raw callback backfills trusted legacy options from its immutable Turn", () => {
  const harness = createHarness();
  const legacy = {
    gateway_method: "agent-knock-knock.callback",
    gateway_session: "agent:main:controller",
    openclaw_session: "agent:main:controller",
    openclaw_bin: "/trusted/bin/openclaw",
    gateway_url: "ws://127.0.0.1:18789"
  };
  Object.assign(harness.conversation as Conversation, {
    ...legacy,
    callback_route: createLegacyOpenClawCallbackRoute({
      controllerSessionId: legacy.gateway_session,
      gatewayMethod: legacy.gateway_method,
      openclawBin: legacy.openclaw_bin,
      gatewayUrl: legacy.gateway_url
    })
  });
  const prepared = harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true
    },
    logPath: LOG_PATH
  });

  assert.equal(prepared.outcome, "deliver");
  if (prepared.outcome !== "deliver") return;
  assert.equal(prepared.options.gatewayMethod, legacy.gateway_method);
  assert.equal(prepared.options.gatewaySession, legacy.gateway_session);
  assert.equal(prepared.options.openclawSession, legacy.openclaw_session);
  assert.equal(prepared.options.openclawBin, legacy.openclaw_bin);
  assert.equal(prepared.options.gatewayUrl, legacy.gateway_url);
  assert.deepEqual(
    prepared.options.callbackRoute,
    (harness.conversation as Conversation).callback_route
  );
});

test("legacy raw callback route uses the same Turn fallbacks as delivery options", () => {
  for (const supplied of [
    { gatewayMethod: "agent-knock-knock.callback" },
    {
      gatewayMethod: "agent-knock-knock.callback",
      gatewaySession: "agent:main:controller",
      openclawBin: "/trusted/bin/openclaw"
    }
  ]) {
    const harness = createHarness();
    const legacy = {
      gateway_method: "agent-knock-knock.callback",
      gateway_session: "agent:main:controller",
      openclaw_session: "agent:main:legacy-fallback",
      openclaw_bin: "/trusted/bin/openclaw",
      gateway_url: "ws://configured.example:18789"
    };
    Object.assign(harness.conversation as Conversation, legacy);
    assert.equal(
      Object.hasOwn(harness.conversation as Conversation, "callback_route"),
      false
    );
    const prepared = harness.service.prepare({
      options: {
        statePath: STATE_PATH,
        messageJson: JSON.stringify(callbackMessage(harness.conversation)),
        preserveMessageId: true,
        ...supplied
      },
      logPath: LOG_PATH
    });

    assert.equal(prepared.outcome, "deliver");
    if (prepared.outcome !== "deliver") continue;
    const expectedRoute = createLegacyOpenClawCallbackRoute({
      controllerSessionId: legacy.gateway_session,
      gatewayMethod: legacy.gateway_method,
      openclawBin: legacy.openclaw_bin,
      gatewayUrl: legacy.gateway_url
    });
    assert.deepEqual(prepared.callbackRoute, expectedRoute);
    assert.deepEqual(prepared.options.callbackRoute, expectedRoute);
    assert.equal(prepared.options.gatewaySession, legacy.gateway_session);
    assert.equal(prepared.options.gatewayUrl, legacy.gateway_url);
  }
});

test("first outbox prepare rejects dispatch route drift before persistence", () => {
  const changedRoute: CallbackRouteV1 = {
    ...GENERIC_ROUTE,
    profile_revision: "revision-b",
    controller_session_id: "controller-b"
  };
  for (const currentRoute of [changedRoute, GENERIC_ROUTE] as const) {
    const harness = createHarness();
    (harness.conversation as Conversation).callback_route = currentRoute;
    (harness.conversation as Conversation).native_session_takeover = {
      terminal_bridge_submission: {
        callback_route_fingerprint: currentRoute === GENERIC_ROUTE
          ? null
          : callbackRouteFingerprint(GENERIC_ROUTE)
      }
    };

    assert.throws(() => harness.service.prepare({
      options: {
        statePath: STATE_PATH,
        messageJson: JSON.stringify(callbackMessage(harness.conversation)),
        preserveMessageId: true
      },
      logPath: LOG_PATH
    }), /conflicts with immutable terminal dispatch authority/u);
    assert.equal(harness.order.includes("save"), false);
    assert.equal(harness.order.includes("append:message"), false);
    assert.equal(harness.order.includes("start:retry-monitor"), false);
  }
});

test("matching and legacy-missing dispatch route authority remain compatible", () => {
  for (const authority of [
    callbackRouteFingerprint(GENERIC_ROUTE),
    undefined
  ]) {
    const harness = createHarness();
    (harness.conversation as Conversation).callback_route = GENERIC_ROUTE;
    (harness.conversation as Conversation).native_session_takeover = {
      terminal_bridge_submission: {
        ...(authority !== undefined
          ? { callback_route_fingerprint: authority }
          : {})
      }
    };

    const prepared = harness.service.prepare({
      options: {
        statePath: STATE_PATH,
        messageJson: JSON.stringify(callbackMessage(harness.conversation)),
        preserveMessageId: true
      },
      logPath: LOG_PATH
    });
    assert.equal(prepared.outcome, "deliver");
  }
});

test("malformed generic route never falls back to legacy OpenClaw fields", () => {
  const harness = createHarness();
  Object.assign(harness.conversation as Conversation, {
    callback_route: { ...GENERIC_ROUTE, version: 99 },
    gateway_method: "agent-knock-knock.callback"
  });
  assert.throws(() => harness.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(callbackMessage(harness.conversation)),
      preserveMessageId: true
    },
    logPath: LOG_PATH
  }), /unsupported callback_route version 99/u);
});

test("persisted generic and legacy routes beat changed current routing", () => {
  const changedOptionsRoute: CallbackRouteV1 = {
    ...GENERIC_ROUTE,
    profile_revision: "changed-options",
    controller_session_id: "changed-options-controller"
  };
  const changedConversationRoute: CallbackRouteV1 = {
    ...GENERIC_ROUTE,
    profile_revision: "changed-conversation",
    controller_session_id: "changed-conversation-controller"
  };

  const generic = createHarness();
  const genericMessage = callbackMessage(generic.conversation);
  (generic.conversation as Conversation).callback_route =
    changedConversationRoute;
  (generic.conversation as Conversation).callback_delivery = {
    status: "failed",
    message: genericMessage,
    attempts: 1,
    callback_route: GENERIC_ROUTE
  };
  const genericPrepared = generic.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(genericMessage),
      preserveMessageId: true,
      retryPending: true,
      callbackRoute: changedOptionsRoute
    },
    logPath: LOG_PATH
  });
  assert.equal(genericPrepared.outcome, "deliver");
  if (genericPrepared.outcome !== "deliver") return;
  assert.deepEqual(genericPrepared.callbackRoute, GENERIC_ROUTE);
  assert.deepEqual(genericPrepared.options.callbackRoute, GENERIC_ROUTE);

  const legacy = createHarness();
  const legacyMessage = callbackMessage(legacy.conversation);
  (legacy.conversation as Conversation).callback_route =
    changedConversationRoute;
  (legacy.conversation as Conversation).callback_delivery = {
    status: "failed",
    message: legacyMessage,
    attempts: 1,
    gateway_method: "persisted.callback",
    gateway_session: "persisted-controller",
    openclaw_bin: "/persisted/openclaw",
    gateway_url: "ws://persisted.invalid"
  };
  const legacyPrepared = legacy.service.prepare({
    options: {
      statePath: STATE_PATH,
      messageJson: JSON.stringify(legacyMessage),
      preserveMessageId: true,
      retryPending: true,
      callbackRoute: changedOptionsRoute,
      gatewayMethod: "changed.callback",
      gatewaySession: "changed-controller",
      openclawBin: "/changed/openclaw",
      gatewayUrl: "ws://changed.invalid"
    },
    logPath: LOG_PATH
  });
  assert.equal(legacyPrepared.outcome, "deliver");
  if (legacyPrepared.outcome !== "deliver") return;
  assert.deepEqual(legacyPrepared.callbackRoute,
    createLegacyOpenClawCallbackRoute({
      controllerSessionId: "persisted-controller",
      gatewayMethod: "persisted.callback",
      openclawBin: "/persisted/openclaw",
      gatewayUrl: "ws://persisted.invalid"
    })
  );
  assert.equal(legacyPrepared.options.gatewayMethod, "persisted.callback");
  assert.equal(legacyPrepared.options.gatewaySession, "persisted-controller");
  assert.equal(legacyPrepared.options.openclawBin, "/persisted/openclaw");
  assert.equal(legacyPrepared.options.gatewayUrl, "ws://persisted.invalid");
});


for (const detail of ["reader unavailable", "claude_acceptance_confirmation_pending: text and Enter dispatched", "viewed job has no matching accepted handoff"]) {
test(`detector uncertainty is saved in the advisory outbox once without ending the task: ${detail}`, () => {
  const h = createHarness();
  Object.assign(h.conversation, { callback_route: GENERIC_ROUTE });
  const prepare = (conversation: Conversation, diagnostic: Record<string, unknown>) => prepareDetectorNotification({
    conversation, diagnostic, statePath: STATE_PATH, logPath: LOG_PATH,
    prepare: input => h.service.prepareStallNotification(input)
  });
  const view = { window_role: "background_view" as const, foreground_pid: 51275, job_id: "5ee7cc49", worker_pid: 86911 };
  const notice = prepare(h.conversation, { status: "limited", fingerprint: "reader-missing", detail,
    ...(detail === "viewed job has no matching accepted handoff" ? { background_view: view } : {}) });
  assert.ok(notice.prepared);
  assert.equal(h.stored().status, "waiting_for_agent");
  const delivery = h.stored().callback_notification_delivery as Record<string, unknown>;
  assert.equal(delivery.kind, "completion_uncertain_notification");
  assert.equal(delivery.status, "pending");
  assert.match(String((delivery.message as { body: string }).body), /Monitoring continues/u);
  if (detail === "viewed job has no matching accepted handoff") {
    const changed = detectorDiagnostic({ limitation: detail, fingerprint: "handoff",
      backgroundView: view },
      { status: "limited", detail: "reader unavailable", notification_message_id: "reader-outage-1" }, NOW.toISOString());
    assert.ok(changed);
    assert.equal(changed.notification_message_id, undefined, "a generic earlier advisory did not disclose the handoff");
    assert.deepEqual(notice.prepared.message.metadata?.background_view, view);
    assert.equal(notice.prepared.message.metadata?.reason, "claude_background_view");
    assert.match(notice.prepared.message.body, /observed Claude window PID 51275 displaying a background job 5ee7cc49 .*worker PID 86911/u);
    assert.doesNotMatch(notice.prepared.message.body, /moved work|handed off/u);
    const laterHandoff = detectorDiagnostic({ limitation: "accepted handoff verified", fingerprint: "proved",
      backgroundView: view }, notice.diagnostic, NOW.toISOString());
    assert.equal(laterHandoff?.notification_message_id, notice.diagnostic.notification_message_id,
      "stronger evidence for the same job does not require a second advisory");
    const stopped = { ...view, job_state: "stopped" as const };
    const stoppedInput = { limitation: "the observed job stopped", fingerprint: "stopped", backgroundView: stopped };
    const changedState = detectorDiagnostic(stoppedInput, notice.diagnostic, NOW.toISOString());
    assert.ok(changedState);
    assert.equal(changedState.notification_message_id, undefined);
    const stoppedHarness = createHarness();
    Object.assign(stoppedHarness.conversation, { callback_route: GENERIC_ROUTE });
    const advisory = prepareDetectorNotification({ conversation: stoppedHarness.conversation, diagnostic: changedState,
      statePath: STATE_PATH, logPath: LOG_PATH, prepare: input => stoppedHarness.service.prepareStallNotification(input) });
    assert.match(advisory.prepared?.message.body ?? "", /background job 5ee7cc49 as stopped/u);
    assert.equal(advisory.prepared?.message.type, "error");
    assert.equal(detectorDiagnostic(stoppedInput, advisory.diagnostic, NOW.toISOString())?.notification_message_id,
      advisory.prepared?.message.id);

  }
  if (detail.startsWith("claude_acceptance")) {
    assert.match(String((delivery.message as { body: string }).body), /dispatched the task text and Enter.*cannot yet confirm Claude accepted/u);
    assert.match(String((delivery.message as { body: string }).body), /Do not resend/u);
  }
  assert.equal(prepare(h.stored(), notice.diagnostic).prepared, undefined);
  assert.equal(prepare(h.stored(), { status: "limited", fingerprint: "other-error" }).prepared, undefined,
    "never overwrite a pending advisory outbox");
  const completed = h.service.prepare({ options: { statePath: STATE_PATH,
    preserveMessageId: true, messageJson: JSON.stringify(callbackMessage(h.stored())) }, logPath: LOG_PATH });
  assert.equal(completed.outcome, "deliver", "advisory failure does not block the eventual result");
  assert.equal((h.stored().callback_notification_delivery as Record<string, unknown>).status, "superseded");
});
}

for (const crash of [false, true]) {
  test(`durable callback survives prolonged offline and process recovery (crash=${crash})`, () => {
    const h = createHarness();
    Object.assign(h.conversation, { callback_route: {
      ...GENERIC_ROUTE, capabilities: { ...GENERIC_ROUTE.capabilities, idempotent_delivery: true }
    } });
    h.service.prepare({ options: { statePath: STATE_PATH, preserveMessageId: true,
      messageJson: JSON.stringify(callbackMessage(h.conversation)) }, logPath: LOG_PATH });
    const delivery = h.stored().callback_delivery as Record<string, unknown>;
    const envelope = delivery.callback_envelope;
    const restarted = createHarness([{ event: "message", message: delivery.message as Record<string, unknown> }]);
    restarted.replaceStored({ ...h.stored(), callback_delivery: { ...delivery,
      status: crash ? "pending" : "failed", attempts: 8,
      attempt_pid: undefined, attempt_lease_expires_at: undefined, retry_monitor_pid: undefined,
      ...(crash ? { transport_started_at: NOW.toISOString() }
        : { attempt_outcome: { disposition: "retryable_failure", error_code: "offline" } })
    } });
    assert.equal(restarted.service.reconcileDelivery({ statePath: STATE_PATH, logPath: LOG_PATH }).status, "launched");
    let attempts = 0;
    restarted.ports.delivery.deliver = input => {
      assert.deepEqual(input.envelope, envelope, "every attempt retains the exact durable idempotency key and payload");
      return { kind: "local_ipc", injection: {}, wake: {}, attempt_outcome: ++attempts < 6
        ? { disposition: "retryable_failure", error_code: "offline" }
        : { disposition: "accepted", acceptance_id: "durable-receipt", accepted_at: NOW.toISOString() } };
    };
    const preparationErrors: string[] = [];
    restarted.ports.delivery.runTransaction = options => {
      let prepared;
      try { prepared = restarted.service.prepare({ options, logPath: LOG_PATH }); }
      catch (error) { preparationErrors.push(String(error)); throw error; }
      return restarted.service.runPrepared(prepared);
    };
    restarted.service.runRetryMonitor({ statePath: STATE_PATH, initialDelayMs: 0 });
    assert.deepEqual(preparationErrors, []);
    assert.equal(attempts, 6);
    assert.equal((restarted.stored().callback_delivery as Record<string, unknown>).status, "delivered");
  });
}


test("accepted uncertainty notice does not suppress the later timeout notice", () => {
  const h = createHarness();
  Object.assign(h.conversation, { callback_route: GENERIC_ROUTE });
  const notice = prepareDetectorNotification({ conversation: h.conversation,
    diagnostic: { status: "limited", fingerprint: "reader-missing", detail: "claude_acceptance_observation_unavailable: reader failed" },
    statePath: STATE_PATH, logPath: LOG_PATH,
    prepare: input => h.service.prepareStallNotification(input) });
  assert.ok(notice.prepared);
  assert.match(notice.prepared.message.body, /observation is temporarily unavailable.*not evidence that the process exited/u);
  assert.equal(notice.prepared.message.metadata?.reason, "acceptance_observation_unavailable");
  h.ports.delivery.deliver = () => ({ kind: "local_ipc", injection: {}, wake: {},
    attempt_outcome: { disposition: "accepted", accepted_at: NOW.toISOString(), acceptance_id: "notice-received" } });
  h.service.runPrepared(notice.prepared);
  assert.equal((h.stored().callback_notification_delivery as Record<string, unknown>).status, "delivered");
  assert.equal(h.stored().stalled_notification_sent_at, undefined);
  assert.equal(h.stored().status, "waiting_for_agent");
});


test("deduplicated detector notice preserves the new diagnostic without claiming delivery", () => {
  const events: Array<Record<string, unknown>> = [];
  const h = createHarness(events);
  Object.assign(h.conversation, { callback_route: GENERIC_ROUTE });
  const prepare = (conversation: Conversation, diagnostic: Record<string, unknown>) =>
    prepareDetectorNotification({ conversation, diagnostic, statePath: STATE_PATH, logPath: LOG_PATH,
      prepare: input => h.service.prepareStallNotification(input) });
  const first = prepare(h.conversation, { status: "limited", fingerprint: "missing-anchor" });
  assert.ok(first.prepared);
  events.push({ event: "message", message: first.prepared.message });
  // A recovered/new detector episode, or recovery of a lagging state file,
  // retains the immutable notification ledger even without the first marker.
  const restored = { ...h.conversation, native_session_takeover: {} };
  h.replaceStored(restored);
  const diagnostic = { status: "limited", fingerprint: "unreadable-rollout", detail: "unreadable" };
  const duplicate = prepare(restored, diagnostic);
  assert.equal(duplicate.prepared, undefined, "no transport or new outbox attempt for a semantic duplicate");
  assert.equal(duplicate.diagnostic.fingerprint, diagnostic.fingerprint);
  assert.equal(duplicate.diagnostic.notification_duplicate, true);
  assert.equal(duplicate.diagnostic.notification_message_id, undefined, "do not invent an accepted message ID");
  assert.deepEqual((duplicate.conversation.native_session_takeover as Record<string, unknown>)
    .terminal_bridge_detector_diagnostic, duplicate.diagnostic,
    "the outer state transaction must be able to persist the changed diagnostic");
  const repeated = detectorDiagnostic({ limitation: "unreadable", fingerprint: diagnostic.fingerprint },
    duplicate.diagnostic, NOW.toISOString())!;
  const operations = h.order.length;
  assert.equal(prepare(duplicate.conversation, repeated).prepared, undefined);
  assert.equal(h.order.length, operations, "the same degraded episode does not prepare again per poll");
});

test("a cache-backed Claude async-agent turn delivers only its resumed main answer after cache eviction", {
  skip: process.platform === "win32"
}, async t => {
  const { claudeAgentPhases } = await import("./support/claude-agent-phases.js");
  const f = claudeAgentPhases(t, 1, { cachedInput: true }), h = createHarness();
  Object.assign(h.conversation, { ...f.conversation, gateway_method: "agent-knock-knock.callback",
    executor: { ...h.conversation.executor, kind: "claude" } });
  const delivered: string[] = [];
  h.ports.delivery.deliver = () => {
    delivered.push("done");
    return { kind: "test", injection: { status: "accepted" }, wake: { status: "accepted" } };
  };
  const poll = () => {
    const completion = f.observe();
    if (!completion) return;
    assert.equal(completion.metadata?.prompt_uuid, f.root.uuid);
    assert.equal(completion.text, "Final research result");
    const prepared = h.service.prepareTerminalCompletion({ options: { statePath: STATE_PATH }, statePath: STATE_PATH,
      logPath: LOG_PATH, conversationId: h.conversation.conversation_id, actor: "claude-code", terminalControl: TERMINAL_CONTROL,
      terminalMessageId: "message-1", completion });
    if (prepared.claimed) h.service.runPrepared(prepared.prepared);
  };
  poll();
  assert.equal(delivered.length, 0, "15:33 pending child");
  f.append(f.notification());
  poll();
  assert.equal(delivered.length, 0, "notification alone");
  f.finish();
  poll();
  poll();
  assert.deepEqual(delivered, ["done"], "16:00 and repeated observation");
  assert.equal(h.order.filter(event => event === "append:terminal_bridge_completion_claimed").length, 1);
});

test("an awaited Bash command delivers only the resumed report, even after the outbox is recreated", {
  skip: process.platform === "win32"
}, t => {
  const f = claudeAwaitedBash(t), h = createHarness([], "claude");
  Object.assign(h.conversation, f.conversation, { gateway_method: "agent-knock-knock.callback" });
  const delivered: string[] = [];
  h.ports.delivery.deliver = ({ message }) => {
    delivered.push(message.body);
    return { kind: "test", injection: { status: "accepted" }, wake: { status: "accepted" } };
  };
  const poll = (service = h.service) => {
    const completion = f.observe();
    if (!completion) return;
    assert.equal(completion.metadata?.prompt_uuid, f.root.uuid);
    assert.equal(completion.outcome, "success");
    assert.equal(completion.text, "Verified final report");
    const prepared = service.prepareTerminalCompletion({ options: { statePath: STATE_PATH }, statePath: STATE_PATH,
      logPath: LOG_PATH, conversationId: h.conversation.conversation_id, actor: "claude-code",
      terminalControl: TERMINAL_CONTROL, terminalMessageId: "message-1", completion });
    if (prepared.claimed) {
      assert.equal(prepared.prepared.message.turn_id, f.conversation.turn_id);
      assert.equal(prepared.prepared.message.type, "done");
      service.runPrepared(prepared.prepared);
    }
  };
  poll();
  assert.equal(delivered.length, 0, "11:25 intermediate answer");
  f.append(f.notification());
  poll();
  assert.equal(delivered.length, 0, "11:36 native completion without the main report");
  f.finish();
  poll();
  assert.deepEqual(delivered, ["Verified final report"], "11:38 resumed answer");
  assert.equal(h.stored().status, "idle");
  poll();
  const restarted = createCallbackOutboxService(h.ports);
  assert.equal(restarted.reconcileDelivery({ statePath: STATE_PATH, logPath: LOG_PATH }).handled, false);
  assert.deepEqual(terminalMonitorReconciliationEligibility(h.stored()).next(), {
    done: true, value: { eligible: false, reason: "conversation_status_idle" }
  });
  poll(restarted);
  assert.deepEqual(delivered, ["Verified final report"]);
  assert.equal(h.order.filter(event => event === "append:terminal_bridge_completion_claimed").length, 1);
  assert.equal(h.order.filter(event => event === "append:terminal_bridge_completion_detected").length, 1);
});
