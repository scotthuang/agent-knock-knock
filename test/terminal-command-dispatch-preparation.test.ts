import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  prepareTerminalControlSend,
  type PreparedTerminalControlSend,
  type TerminalDispatchPreparationPorts
} from "../src/terminal-command-dispatch-preparation.js";
import type { TerminalAgentBridge } from
  "../src/terminal-agent-bridge.js";
import type { ClaudeAgentRow } from "../src/claude-terminal-agent-adapter.js";
import type { TerminalControlRef } from
  "../src/terminal-agent-adapter.js";
import {
  terminalDispatchStateResourceForStore
} from "../src/terminal-dispatch-capability.js";
import type { TerminalControlSendRequest } from
  "../src/terminal-dispatch-composition.js";
import { TerminalDispatchExecutionService, type TerminalDispatchExecutionPorts } from
  "../src/terminal-dispatch-execution.js";
import { runTerminalControlSend, type TerminalDispatchTransportDependencies } from "../src/terminal-command-dispatch-transport.js";
import { applyTerminalBridgeSubmission, terminalBridgeSubmission } from "../src/terminal-dispatch-receipt.js";
import { claudeTerminalObservationError } from "../src/claude-terminal-agent-observation.js";
import { terminalRuntimeResourceKey } from
  "../src/terminal-control-ref.js";
import {
  canonicalMutationResource,
  withCanonicalMutationLocks
} from "../src/mutation-transaction.js";
import {
  createConversation,
  createMessage,
  type Conversation
} from "../src/protocol.js";

const CONTROL: TerminalControlRef = {
  kind: "tmux",
  target: "demo:0.0",
  session: "demo",
  window: 0,
  pane: 0,
  panePid: 42,
  currentPath: "/private/tmp",
  capabilities: ["screen_status", "send_keys"]
};

async function runFixture(input: {
  assertSafe?: () => void;
  bridgeEnabled?: boolean;
  agentVersion?: string;
  trace?: string[];
  claude?: { cwd: string; home: string; sessionId: string; startedAt: number; rows(): ClaudeAgentRow[] };
  afterPrepare?(request: TerminalControlSendRequest, prepared: PreparedTerminalControlSend, ports: TerminalDispatchPreparationPorts): Promise<void>;
} = {}): Promise<{ result?: PreparedTerminalControlSend; trace: string[] }> {
  const trace = input.trace ?? [];
  const storeDir = path.resolve("/private/tmp/akk-dispatch-preparation-store");
  const conversation = {
    ...createConversation({
      userRequest: "hello",
      sessionId: "session-1",
      turnId: "turn-1",
      executorKind: input.claude ? "claude" : "codex",
      executorSession: input.claude?.sessionId ?? "codex",
      workspace: input.claude?.cwd ?? "/private/tmp",
      now: new Date("2026-09-15T00:00:00.000Z")
    }),
    native_session_takeover: {
      terminal_agent_pid: 42
    }
  };
  const message = createMessage({
    conversation,
    id: "message-1",
    from: "openclaw",
    to: conversation.executor.actor,
    type: "task",
    body: "hello"
  });
  const bridge = {
    status: async () => {
      trace.push("status");
      return {
        reachable: true,
        activity_state: "idle",
        activity_reason: "fixture idle",
        approval_state: { scanned: true, blocked: false, approvable: false },
        screen: { excerpt: "idle", digest: "screen-1" }
      };
    }
  } as unknown as TerminalAgentBridge;
  const execution = {
    preflightRequiresOwner: () => {
      trace.push("preflight-owner");
      return false;
    },
    evaluatePreflight: () => {
      trace.push("preflight-decision");
      return { action: "proceed" };
    },
    resolveCurrentNativeIdentity: async () => {
      trace.push("native-identity");
      return input.claude ? { sessionId: input.claude.sessionId, processStartedAt: input.claude.startedAt,
        evidence: "claude_agents_exact_pid" } : undefined;
    },
    assertTurnIdentity: () => trace.push("turn-identity"),
    captureCodexAcceptanceAnchor: () => {
      trace.push("acceptance-anchor");
      return undefined;
    }
  } as unknown as TerminalDispatchExecutionService;
  const ports: TerminalDispatchPreparationPorts = {
    assertCodexComposerReadyForAutomatedInput: async () => {
      trace.push("composer");
    },
    assertNoUnresolvedTerminalBridgeSubmission: () => {
      trace.push("unresolved-dispatch");
    },
    assertSafeTerminalSend: () => {
      trace.push("safe-terminal");
      input.assertSafe?.();
    },
    createRegistry: () => {
      throw new Error("registry must remain lazy");
    },
    createTerminalBridge: () => {
      trace.push("bridge");
      return bridge;
    },
    execution: () => {
      trace.push("execution");
      return execution;
    },
    foregroundProofs: {
      clear: () => undefined,
      current: () => undefined,
      remember: () => undefined,
      assertCurrent: () => trace.push("foreground-proof")
    },
    loadClaudeAgentRows: () => input.claude?.rows() ?? [],
    loadDispatchLedger: () => {
      trace.push("load-ledger");
      return undefined;
    },
    loadDispatchOwner: () => undefined,
    now: () => new Date("2026-09-15T00:00:01.000Z"),
    positiveMinutes: (value) => Number(value),
    reconcilePreparedLedger: (_control, ledger) => {
      trace.push("reconcile-ledger");
      return ledger;
    },
    requestFingerprint: () => "request-hash",
    required: (value, label) => {
      if (value === undefined || value === null) throw new Error(label);
      return value;
    },
    resolveLedgerPaneIncarnation: (_control, ledger) => ledger,
    terminalBridgeEnabled: () => input.bridgeEnabled ?? false,
    terminalRuntimeForLiveIdentity: () => {
      throw new Error("physical runtime must remain lazy");
    },
    terminalRuntimeIdentityForConversation: () => {
      trace.push("runtime");
      return {
        pid: 42,
        cwd: input.claude?.cwd ?? "/private/tmp",
        ...(input.claude ? { sessionId: input.claude.sessionId, nativeProcessStartedAt: input.claude.startedAt } : {}),
        ...(input.agentVersion ? { agentVersion: input.agentVersion } : {})
      };
    },
    presentation: {
      write: () => undefined,
      budget: () => undefined,
      nextAction: () => undefined,
      summarize: () => undefined
    }
  };
  const state = terminalDispatchStateResourceForStore(
    storeDir,
    path.join(storeDir, "conversations", "turn-1", "state.json"),
    path.join(storeDir, "conversations", "turn-1", "events.ndjson")
  );
  const resources = Object.freeze({
    terminal: canonicalMutationResource(
      terminalRuntimeResourceKey(CONTROL),
      CONTROL
    ),
    storeWriter: canonicalMutationResource(storeDir, storeDir),
    state
  });
  let result: PreparedTerminalControlSend | undefined;
  await withCanonicalMutationLocks({
    resources,
    acquireTerminal: () => () => undefined,
    withStoreWriter: (operation) => operation(),
    acquireState: () => () => undefined
  }, async (scopes, lockedResources) => {
    const request: TerminalControlSendRequest = {
      transaction: { scopes, resources: lockedResources },
      options: input.claude ? { claudeHome: input.claude.home } : {},
      conversation,
      nextConversation: conversation,
      executor: conversation.executor,
      message
    };
    result = await prepareTerminalControlSend(request, ports, {
      agentTimeoutMinutes: 60,
      agentHardTimeoutMinutes: 720,
      ordinaryScrollbackLines: 120,
      foregroundScrollbackLines: 240
    });
    if (result && input.afterPrepare) await input.afterPrepare(request, result, ports);
  });
  return { result, trace };
}

test("dispatch preparation observes one route and performs no terminal input", async () => {
  const { result, trace } = await runFixture();
  assert.equal(result?.terminalControl, CONTROL);
  assert.equal(result?.terminalRequestHash, "request-hash");
  assert.equal(result?.bridgeStartedAt, "2026-09-15T00:00:01.000Z");
  assert.deepEqual(trace, [
    "bridge",
    "execution",
    "load-ledger",
    "reconcile-ledger",
    "preflight-owner",
    "preflight-decision",
    "native-identity",
    "turn-identity",
    "runtime",
    "status",
    "foreground-proof",
    "safe-terminal"
  ]);
});

test("dispatch preparation preserves the verified-idle error boundary", async () => {
  await assert.rejects(
    runFixture({ assertSafe: () => { throw new Error("fixture blocked"); } }),
    /refusing to send to Codex without a verified idle terminal: fixture blocked/u
  );
});

test("Claude dispatch rechecks current reader and transcript admission with actionable failures", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-dispatch-admission-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const cwd = path.join(root, "workspace"), home = path.join(root, ".claude");
  fs.mkdirSync(cwd);
  const sessionId = "11111111-1111-4111-8111-111111111111";
  const directory = path.join(home, "projects", cwd.replace(/[^A-Za-z0-9]/gu, "-"));
  fs.mkdirSync(directory, { recursive: true });
  const transcript = path.join(directory, `${sessionId}.jsonl`);
  const history = JSON.stringify({ type: "user", sessionId, cwd, uuid: "old-input", parentUuid: null }) + "\n";
  fs.writeFileSync(transcript, history, { mode: 0o600 });
  const startedAt = Date.parse("2026-09-15T00:00:00Z");
  let rows: ClaudeAgentRow[] = [{ pid: 42, kind: "interactive", sessionId, cwd, configDir: home, startedAt, status: "idle" }];
  const claude = { cwd, home, sessionId, startedAt, rows: () => rows };
  const initial = await runFixture({ claude, bridgeEnabled: true });
  assert.equal(initial.result?.claudeTranscriptAnchor?.offset_bytes, Buffer.byteLength(history));
  rows = [{ ...rows[0], status: "working" }];
  await assert.rejects(runFixture({ claude, bridgeEnabled: true }), /wait.*refresh|refresh.*retry/iu,
    "reader state must be checked again instead of trusting the earlier idle observation");
  rows = [{ ...rows[0], status: "idle" }];
  fs.writeFileSync(transcript, history.trimEnd());
  await assert.rejects(runFixture({ claude, bridgeEnabled: true }), /transcript.*(?:wait|refresh|retry)/iu,
    "an unsafe file boundary must identify a recovery action before input");
  fs.writeFileSync(transcript, history + JSON.stringify({ type: "system", sessionId }) + "\n");
  const recovered = await runFixture({ claude, bridgeEnabled: true });
  assert.equal(recovered.result?.claudeTranscriptAnchor?.offset_bytes, fs.statSync(transcript).size,
    "execution captures a fresh boundary rather than retaining the earlier observation");

  await t.test("reader outage after Enter hands the same pending Turn to its monitor", async () => {
    await runFixture({ claude, bridgeEnabled: true, async afterPrepare(request, prepared, preparationPorts) {
      const responses: Record<string, unknown>[] = [];
      const handoffs: { turn: string; message: unknown; persisted?: Conversation }[] = [];
      const stages: string[] = [];
      let stored: Conversation | undefined, reads = 0, now = Date.parse(prepared.bridgeStartedAt);
      const clock = { now: () => new Date(now), nowMs: () => now,
        sleep: async (ms: number) => { now += ms; } };
      const execution = new TerminalDispatchExecutionService(undefined, {
        clock, authority: { assertTurnCurrent() {} }, acceptance: {
          detectClaude() {
            reads++;
            throw claudeTerminalObservationError({ errors: ["claude_reader_failed"], rows: [], rejectedPids: [] });
          }
        }
      } as unknown as TerminalDispatchExecutionPorts);
      const ports: Partial<TerminalDispatchTransportDependencies["ports"]> = {
        withTerminalBridgeSubmission: mutation => applyTerminalBridgeSubmission(mutation, {
          dispatcherPid: 123, terminalControl: CONTROL, storeDir: prepared.lockedStoreDir
        }),
        terminalControlFromTakeover: () => CONTROL,
        terminalBindingLedgerFields: () => ({}),
        terminalDispatchCapabilityRepositories: () => ({
          state: { save(_scopes, _resources, conversation) { stored = conversation; } },
          ledger: { save() {}, restore() {} }, audit: { append() {}, appendPreparedMessage() {} },
          rollbackBeforeInput: () => true
        }),
        startTerminalBridgeMonitorForConversation({ conversation }) {
          handoffs.push({ turn: conversation.conversation_id, message: terminalBridgeSubmission(conversation)?.message_id, persisted: stored });
          return { pid: 4172 };
        }
      };
      request.nextConversation = { ...request.nextConversation, status: "waiting_for_agent", gateway_method: "agent-knock-knock.callback" };
      await runTerminalControlSend(request, {
        prepare: async () => ({
          ...prepared, execution,
          terminalBridge: { async send(agent, terminalControl, _text, options) {
            const context = { agent, terminalControl, multiline: false };
            for (const stage of ["text_injected", "enter_dispatched"] as const) {
              stages.push(stage);
              await options?.onTransportStage?.({ ...context, stage });
            }
            return { ...context, stage: "enter_dispatched" as const };
          } } as TerminalAgentBridge,
          presentationPorts: { ...prepared.presentationPorts, write: value => responses.push(value) }
        }),
        ports: ports as TerminalDispatchTransportDependencies["ports"], preparationPorts, foregroundProofs: preparationPorts.foregroundProofs,
        defaults: { acceptanceTimeoutMs: 10, acceptancePollIntervalMs: 10, agentTimeoutMinutes: 60, agentHardTimeoutMinutes: 720,
          ordinaryScrollbackLines: 120, foregroundScrollbackLines: 240 },
        runtime: { now: clock.now, pid: () => 123, env: () => ({}), appendEvent() {}, log() {}, exit: code => assert.fail(`unexpected exit ${code}`) }
      });
      assert.ok(reads > 0);
      assert.deepEqual(stages, ["text_injected", "enter_dispatched"]);
      assert.equal(handoffs.length, 1);
      const [handoff] = handoffs, [receipt] = responses;
      assert.equal(handoff.turn, request.conversation.turn_id);
      assert.equal(handoff.message, request.message.id);
      assert.equal(handoff.persisted?.status, "waiting_for_agent");
      assert.equal(terminalBridgeSubmission(handoff.persisted!)?.status, "enter_dispatched");
      assert.equal(terminalBridgeSubmission(handoff.persisted!)?.message_id, request.message.id);
      assert.equal(receipt.turn_id, handoff.turn);
      assert.equal(receipt.status, "submission_pending_acceptance");
      assert.equal(receipt.monitor_pid, 4172);
      assert.equal(receipt.callback_expected, true);
      assert.equal(receipt.do_not_retry, true);
    } });
  });
});

test("managed Send rejects known paginated Codex history before UI preparation", async () => {
  for (const agentVersion of ["0.157.0", "0.157.1"]) {
    const trace: string[] = [];
    await assert.rejects(
      runFixture({ bridgeEnabled: true, agentVersion, trace }),
      /refusing managed Codex Send before terminal input: Codex 0\.157\.[01].*paginated/u
    );
    assert.equal(trace.at(-1), "runtime");
    for (const step of ["status", "composer", "acceptance-anchor"]) {
      assert.equal(trace.includes(step), false, step);
    }
  }
});

test("known paginated Codex versions still allow preparation without a completion bridge", async () => {
  const { result, trace } = await runFixture({ agentVersion: "0.157.1" });
  assert.equal(result?.bridge, false);
  assert.equal(result?.preSendRuntime.agentVersion, "0.157.1");
  assert.equal(trace.includes("safe-terminal"), true);
});

test("other complete unverified Codex versions keep optimistic managed preparation", async () => {
  const { result, trace } = await runFixture({
    bridgeEnabled: true,
    agentVersion: "0.156.1"
  });
  assert.equal(result?.bridge, true);
  assert.equal(result?.preSendRuntime.agentVersion, "0.156.1");
  assert.equal(trace.at(-1), "acceptance-anchor");
});
