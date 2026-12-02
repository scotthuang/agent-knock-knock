import type { ClaudeBackgroundView } from "../src/claude-background-view.js";
import { createClaudeTerminalAgentAdapter, type ClaudeAgentRow } from "../src/claude-terminal-agent-adapter.js";
import { createClaudeNativeConversationId } from "../src/claude-native-identity.js";
import { exactClaudeTerminal } from "../src/claude-conversation-routing-identity.js";
import { withClaudeSendRouteProjection } from "../src/conversation-list.js";
import { withClaudeManagedSendAuthority } from "../src/claude-managed-send-route.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { runCliCommandExecution } from "../src/cli-runtime-context.js";
import { conversationRoutedOptions, prepareConversationTerminalOptions, withConversationSendAuthority } from
  "../src/conversation-routing-commands.js";
import { createCodexTerminalAgentAdapter } from
  "../src/codex-terminal-agent-adapter.js";
import { createConversation, type Conversation } from "../src/protocol.js";
import { readNdjsonLog } from "../src/transcript.js";
import { terminalBindingFrom } from "../src/managed-session.js";
import {
  loadManagedSession,
  saveManagedSession
} from "../src/session-store.js";
import {
  ensureStoreWritable,
  loadState,
  pathsForConversation,
  saveState
} from "../src/store.js";
import type {
  ResolvedTerminalConversation,
  TerminalAgentBridge
} from "../src/terminal-agent-bridge.js";
import {
  TerminalAgentAdapterRegistry,
  type TerminalControlRef
} from
  "../src/terminal-agent-adapter.js";
import {
  createTerminalEndpointRef,
  hasCanonicalTerminalEndpoint,
  terminalControlEvidence,
  terminalEndpointFromControlRef,
  tmuxTerminalRouteKey
} from "../src/terminal-control-ref.js";
import type { TerminalDispatchLedgerDocument } from
  "../src/terminal-dispatch-ledger-codec.js";
import * as terminalCommandCliAdapter from
  "../src/terminal-command-cli-adapter.js";
import { terminalSubmissionPayload, TerminalDispatchExecutionService,
  type ClaudeIdentityRow, type NativeIdentityResolutionRequest,
  type TerminalDispatchExecutionPorts } from
  "../src/terminal-dispatch-execution.js";
import { createTerminalUserSendIntentRepository } from
  "../src/terminal-user-send-intent.js";
import type { TerminalCommandCliDependencies } from
  "../src/terminal-command-cli-adapter.js";
import * as terminalListCliAdapter from "../src/terminal-list-cli-adapter.js";
import { summarizeConversation as summarizeTerminalConversation } from
  "../src/terminal-status-facts.js";
import { createTerminalWatchCliAdapter } from
  "../src/terminal-watch-cli-adapter.js";
import type { PreparedUserExplicitFallbackWatch } from
  "../src/terminal-watch-cli-adapter.js";
import {
  terminalUserExplicitFallbackWatchId,
  terminalWatchesDir
} from "../src/terminal-watch-store.js";
import type {
  TerminalListAuthorityPorts,
  TerminalListCliDependencies,
  TerminalListDiscoveryPorts,
  TerminalListStoreObservationPorts
} from "../src/terminal-list-cli-adapter.js";
import { TERMINAL_UI_GOLDENS } from
  "./support/terminal-ui-golden-frames.js";

interface DeferredGate {
  promise: Promise<void>;
  release(): void;
}

type TerminalCommandPorts = TerminalCommandCliDependencies["ports"];

function deferredGate(): DeferredGate {
  let release: (() => void) | undefined;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return {
    promise,
    release: () => release?.()
  };
}

function facadeDependencies(
  marker: "A" | "B",
  events: string[],
  monitorGate: DeferredGate,
  diagnosticsGate: DeferredGate
): TerminalListCliDependencies {
  const discovery = {
    createRuntimeTerminalAgentRegistry: () => ({
      get: () => undefined,
      list: () => []
    }),
    createTerminalControlProvider: () => ({
      diagnostics: async () => {
        events.push(`${marker}:diagnostics:before`);
        await diagnosticsGate.promise;
        events.push(`${marker}:diagnostics:after`);
        return {};
      }
    }),
    createTerminalAgentBridge: () => ({
      listProcesses: async () => []
    }),
    createTerminalProcessSource: () => {
      events.push(`${marker}:process-source`);
      return {
        listProcessSnapshots: async () => []
      };
    }
  } as unknown as TerminalListDiscoveryPorts;

  return {
    reconciliation: {
      reconcileMonitors: async options => {
        assert.equal(options.listDiscoveryOnly, undefined, "monitor reconciliation cannot inherit deferred List checks");
        assert.equal(options.listDiscoverySnapshot, undefined, "monitor reconciliation must use fresh execution evidence");
        events.push(`${marker}:monitor:before`);
        await monitorGate.promise;
        events.push(`${marker}:monitor:after`);
        return {
          checked: 0,
          launched: 0,
          repaired: 0,
          collateral_stalls_checked: 0,
          collateral_stalls_skipped: 0,
          already_running: 0,
          skipped: 0,
          errors: 0,
          items: []
        };
      },
      reconcileIdleConversations: (_storeDir, options) => {
        assert.equal(options.listDiscoveryOnly, undefined, "idle reconciliation cannot inherit deferred List checks");
        assert.equal(options.listDiscoverySnapshot, undefined, "idle reconciliation must use fresh execution evidence");
        events.push(`${marker}:idle`);
        return {
          checked: 0,
          closed: 0,
          skipped: 0,
          idle_timeout_minutes: 60
        };
      }
    },
    discovery,
    store: {
      isDiscoverableTmuxConversation: () => true,
      storeDirFromOptions: (options: { storeDir?: string }) =>
        String(options.storeDir)
    } as unknown as TerminalListStoreObservationPorts,
    authority: {} as TerminalListAuthorityPorts,
    policy: {
      approvalTtlMs: 60_000,
      selectorCommands: new Set(["status", "send"]),
      rememberOriginalExpectedTerminalSelector: () => {
        events.push(`${marker}:selector`);
      }
    }
  };
}

test("terminal list facade isolates concurrent async runtimes and exports only its factory", async (t) => {
  assert.deepEqual(
    Object.keys(terminalListCliAdapter).sort(),
    ["createTerminalListCliFacade"]
  );

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-facade-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const storeA = path.join(tempDir, "store-a");
  const storeB = path.join(tempDir, "store-b");
  const events: string[] = [];
  const monitorA = deferredGate();
  const monitorB = deferredGate();
  const diagnosticsA = deferredGate();
  const diagnosticsB = deferredGate();
  t.after(() => {
    monitorA.release();
    monitorB.release();
    diagnosticsA.release();
    diagnosticsB.release();
  });
  diagnosticsA.release();
  monitorB.release();

  const dependenciesA = facadeDependencies("A", events, monitorA, diagnosticsA);
  const discoveryModes: unknown[] = [];
  dependenciesA.discovery.localCodexList = async options => {
    discoveryModes.push([options.listDiscoveryOnly, options.listDiscoverySnapshot]);
    return {};
  };
  const facadeA = terminalListCliAdapter.createTerminalListCliFacade(dependenciesA);
  const facadeB = terminalListCliAdapter.createTerminalListCliFacade(
    facadeDependencies("B", events, monitorB, diagnosticsB)
  );

  const listPromise = runCliCommandExecution(
    "list",
    {},
    { runtimeLog: () => undefined },
    () => facadeA.runList({
      storeDir: storeA,
      reconcile: true,
      managedOnly: true
    })
  );
  const selectorPromise = runCliCommandExecution(
    "status",
    {},
    { runtimeLog: () => undefined },
    async () => {
      await assert.rejects(
        facadeB.resolveConversationSelectorOption("status", {
          storeDir: storeB,
          turn: "only",
          terminalDebug: true
        }),
        /no actionable/iu
      );
    }
  );

  for (let attempt = 0; attempt < 10 && events.length < 2; attempt += 1) {
    await Promise.resolve();
  }
  assert.deepEqual(events, ["A:monitor:before", "B:diagnostics:before"]);
  diagnosticsB.release();
  await selectorPromise;
  monitorA.release();
  await listPromise;
  assert.deepEqual(discoveryModes, [[true, true]], "read-only discovery reuse starts only after reconciliation");

  assert.deepEqual(events, [
    "A:monitor:before",
    "B:diagnostics:before",
    "B:diagnostics:after",
    "B:process-source",
    "A:monitor:after",
    "A:idle"
  ]);

  await facadeA.resolveConversationSelectorOption("status", {
    state: "already-resolved",
    expectedTerminalToken: "token-a"
  });
  await facadeB.resolveConversationSelectorOption("status", {
    state: "already-resolved",
    expectedTerminalToken: "token-b"
  });
  assert.deepEqual(events.slice(-2), ["A:selector", "B:selector"]);

  const retryOptions = { turn: "turn-exact-retry" };
  const beforeRetry = [...events];
  await facadeA.resolveConversationSelectorOption("send", retryOptions);
  assert.deepEqual(retryOptions, { turn: "turn-exact-retry" });
  assert.deepEqual(
    events,
    beforeRetry,
    "send --turn must bypass ordinary-send selector discovery"
  );

  const managedOnlyTerminalId =
    "terminal:v2:tmux:codex:managed-only:0.0:4242";
  const managedOnlyOptions = {
    conversation: managedOnlyTerminalId,
    managedOnly: true
  };
  await facadeA.resolveConversationSelectorOption(
    "send",
    managedOnlyOptions
  );
  assert.deepEqual(managedOnlyOptions, {
    conversation: managedOnlyTerminalId,
    managedOnly: true,
    session: managedOnlyTerminalId
  });
  assert.deepEqual(
    events,
    beforeRetry,
    "managed-only exact sends must bypass physical authority discovery"
  );
});

test("list promotes an exact unfinished Codex rollout over an idle-looking screen", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-durable-activity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const pending = await listCodexRolloutState(root, "pending");
  assert.equal(pending.screen_state, "idle");
  assert.equal(pending.screen_reason, "idle-looking fixture screen");
  assert.equal(pending.native_identity_state, "resolved");
  assert.equal(pending.durable_activity_state, "working");
  assert.equal(pending.activity_state, "working");
  assert.match(
    String(pending.activity_reason),
    /exact unfinished human-started task/u
  );
  assert.ok(pending.available_actions.watch);
  for (const idleInputAction of ["send", "new_thread", "native_inspect"]) {
    assert.equal(
      pending.available_actions[idleInputAction],
      undefined,
      idleInputAction
    );
  }

  for (const settled of ["completed", "aborted"] as const) {
    const listed = await listCodexRolloutState(root, settled);
    assert.equal(listed.screen_state, "idle", settled);
    assert.equal(listed.native_identity_state, "resolved", settled);
    assert.equal(listed.durable_activity_state, "idle", settled);
    assert.equal(listed.activity_state, "idle", settled);
    assert.ok(
      listed.available_actions.watch,
      `${settled}: read-only Watch remains available and may arm a terminal-activity fallback`
    );
    assert.ok(listed.available_actions.send, settled);
  }

  const unavailable = await listCodexRolloutState(root, "malformed");
  assert.equal(unavailable.screen_state, "idle");
  assert.equal(unavailable.native_identity_state, "resolved");
  assert.equal(unavailable.durable_activity_state, "unknown");
  assert.equal(unavailable.activity_state, "unknown");
  assert.match(
    String(unavailable.activity_reason),
    /durable Codex activity evidence is unavailable/iu
  );
  for (const unsafeAction of ["send", "new_thread", "native_inspect"]) {
    assert.equal(
      unavailable.available_actions[unsafeAction],
      undefined,
      unsafeAction
    );
  }
  assert.ok(unavailable.available_actions.watch);
  const partial = await listCodexRolloutState(root, "partial");
  assert.equal(partial.screen_state, "idle");
  assert.equal(partial.native_identity_state, "resolved");
  assert.equal(partial.durable_activity_state, "unknown");
  assert.equal(partial.activity_state, "unknown");
  assert.equal(partial.available_actions.send, undefined);
  assert.ok(partial.available_actions.watch);

  const afterBrokenSibling = await listCodexRolloutState(
    root,
    "pending",
    true
  );
  assert.equal(afterBrokenSibling.id, "terminal:v2:tmux:codex:durable:0.0:4242");
  assert.equal(afterBrokenSibling.activity_state, "working");
});

test("list separates an idle Codex screen from ambiguous native identity", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-ambiguous-native-identity-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    "› ",
    { ambiguousOpenRoots: true, agentVersion: "0.154.0" }
  );
  const [terminal] = fixture.scan.terminalControlled;

  assert.equal(terminal.screen_state, "idle");
  assert.equal(terminal.screen_reason, "idle-looking fixture screen");
  assert.equal(terminal.native_identity_state, "ambiguous");
  assert.equal(terminal.durable_activity_state, "unknown");
  assert.match(
    String(terminal.durable_activity_reason),
    /foreground native session is ambiguous|open root rollout/iu
  );
  assert.equal(
    terminal.activity_state,
    "unknown",
    "the legacy safety projection remains conservative"
  );
  const actions = terminal.available_actions as Record<string, any>;
  assert.equal(
    actions.identify_foreground?.tool,
    "agent_knock_knock_identify_foreground"
  );
  assert.equal(
    actions.identify_and_send?.tool,
    "agent_knock_knock_identify_and_send"
  );
  assert.equal(actions.identify_and_send?.missing_required?.[0], "request");
  assert.equal(
    actions.identify_foreground?.arguments?.terminal_id,
    terminal.id
  );
  assert.equal(
    typeof actions.identify_foreground?.arguments?.expected_terminal_token,
    "string"
  );
  assert.equal(
    actions.identify_foreground?.arguments?.expected_terminal_token,
    actions.identify_and_send?.arguments?.expected_terminal_token
  );
  assert.equal(
    actions.model_options,
    undefined,
    "ambiguous live rollouts must not be upgraded to model-control authority"
  );

  const workingFixture = await createCodexRolloutListFixture(
    path.join(root, "working"),
    "completed",
    false,
    {},
    "human-only",
    false,
    true,
    "Working",
    {
      ambiguousOpenRoots: true,
      screenActivityState: "working"
    }
  );
  const [working] = workingFixture.scan.terminalControlled;
  assert.equal(working.screen_state, "working");
  assert.equal(working.native_identity_state, "ambiguous");
  assert.equal(working.durable_activity_state, "unknown");
  assert.equal(
    working.activity_state,
    "working",
    "a live working screen still wins in the legacy projection"
  );
  assert.equal(
    (working.available_actions as Record<string, unknown>)
      .identify_foreground,
    undefined,
    "a working screen must never advertise a /status probe"
  );
});

test("Codex 0.154 zero-rollout list advertises domain-separated physical model control", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-zero-rollout-model-control-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    "› ",
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent"
    }
  );
  const [terminal] = fixture.scan.terminalControlled;
  assert.equal(terminal.native_identity_state, "verified_absent");
  assert.equal(terminal.screen_state, "idle");
  const actions = terminal.available_actions as Record<string, any>;
  assert.equal(
    actions.model_options?.tool,
    "agent_knock_knock_model_options"
  );
  assert.equal(
    actions.model_options?.authority_scope,
    "terminal_user_explicit_model_control"
  );
  assert.equal(
    actions.model_options?.mutation_scope,
    "current_and_new_sessions"
  );
  assert.equal(actions.model_options?.requires_user_intent, true);
  assert.equal(typeof actions.model_options?.arguments?.expected_binding_token, "string");
  assert.notEqual(
    actions.model_options?.arguments?.expected_binding_token,
    actions.identify_foreground?.arguments?.expected_terminal_token,
    "model control and foreground diagnostics must not share authority bytes"
  );

  const exactFixture = await createCodexRolloutListFixture(
    path.join(root, "exact"),
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    "› ",
    { agentVersion: "0.154.0" }
  );
  const [exact] = exactFixture.scan.terminalControlled;
  const exactAction = (exact.available_actions as Record<string, any>)
    .model_options;
  assert.equal(exact.native_identity_state, "resolved");
  assert.equal(exactAction?.tool, "agent_knock_knock_model_options");
  assert.equal(exactAction?.authority_scope, undefined);
});

test("Codex 0.154 exact /model residual advertises typed continuation and repair", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-model-control-repair-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    "› /model\n\n/model  choose what model and reasoning effort to use",
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent",
      modelControlResidual: "popup"
    }
  );
  const [terminal] = fixture.scan.terminalControlled;
  const actions = terminal.available_actions as Record<string, any>;
  assert.equal(
    actions.repair_model_control?.tool,
    "agent_knock_knock_repair_model_control"
  );
  assert.equal(
    actions.repair_model_control?.authority_scope,
    "terminal_user_explicit_model_control_repair"
  );
  assert.equal(
    actions.repair_model_control?.mutation_scope,
    "exact_model_control_residual_only"
  );
  assert.deepEqual(
    Object.keys(actions.repair_model_control?.arguments ?? {}).sort(),
    ["expected_binding_token", "terminal_id"]
  );
  assert.equal(
    actions.model_options?.tool,
    "agent_knock_knock_model_options"
  );
  assert.equal(
    actions.model_options?.authority_scope,
    "terminal_user_explicit_model_control_residual_entry"
  );
  assert.notEqual(
    actions.model_options?.arguments?.expected_binding_token,
    actions.repair_model_control?.arguments?.expected_binding_token,
    "continuation and cleanup-only authority must be domain-separated"
  );

  const bareFixture = await createCodexRolloutListFixture(
    path.join(root, "bare"),
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    "› /model\n  gpt-5.6-sol high · /repo",
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent",
      modelControlResidual: "bare"
    }
  );
  const bareActions = bareFixture.scan.terminalControlled[0]
    .available_actions as Record<string, any>;
  assert.equal(
    bareActions.model_options?.authority_scope,
    "terminal_user_explicit_model_control_residual_entry"
  );
  assert.equal(
    bareActions.repair_model_control?.authority_scope,
    "terminal_user_explicit_model_control_repair"
  );
  assert.notEqual(
    bareActions.model_options?.arguments?.expected_binding_token,
    bareActions.repair_model_control?.arguments?.expected_binding_token
  );

  const pickerFixture = await createCodexRolloutListFixture(
    path.join(root, "picker"),
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    [
      "  Select Model and Effort",
      "  1. gpt-6-astra (default)",
      "› 2. gpt-5.6-sol (current)",
      "  3. gpt-5.6-terra",
      "  4. gpt-5.6-luna",
      "  5. gpt-5.5",
      "  6. gpt-5.3-codex-spark",
      "  Press enter to confirm or esc to go back"
    ].join("\n"),
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent",
      modelControlResidual: "surface"
    }
  );
  const [picker] = pickerFixture.scan.terminalControlled;
  const pickerActions = picker.available_actions as Record<string, any>;
  assert.equal(picker.activity_state, "unknown");
  assert.equal(picker.screen_state, "unknown");
  assert.match(String(picker.activity_reason), /model-control surface is open/u);
  assert.equal(
    pickerActions.model_options,
    undefined,
    "an open picker must not advertise an action that would dispatch Enter"
  );
  assert.equal(
    pickerActions.send,
    undefined,
    "an open picker must not advertise a user Send action"
  );
  assert.equal(
    pickerActions.repair_model_control?.authority_scope,
    "terminal_user_explicit_model_control_repair"
  );

  const unsafeFixture = await createCodexRolloutListFixture(
    path.join(root, "unsafe"),
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    "› user draft",
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent",
      modelControlResidual: "unsafe"
    }
  );
  const [unsafe] = unsafeFixture.scan.terminalControlled;
  const unsafeActions = unsafe.available_actions as Record<string, unknown>;
  assert.equal(unsafeActions.repair_model_control, undefined);
  assert.equal(unsafeActions.model_options, undefined);
});

test("a proven input-owning viewer suppresses every terminal Send action", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-input-owner-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    [
      "  Settings  Status   Config   Usage   Stats",
      "  Version: 0.154.0",
      "  Esc to cancel"
    ].join("\n"),
    { agentVersion: "0.154.0" }
  );
  const [terminal] = fixture.scan.terminalControlled;
  const actions = terminal.available_actions as Record<string, unknown>;
  assert.equal(actions.send, undefined);
  assert.equal(terminal._terminal_user_explicit_send_action, undefined);
});

test("one terminal row samples each observation source once", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-single-observation-facts-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    false,
    "› /model\n\n/model  choose what model and reasoning effort to use",
    {
      agentVersion: "0.154.0",
      nativeIdentityObservation: "verified_absent",
      modelControlResidual: "popup"
    }
  );

  assert.deepEqual(fixture.observationCounts, {
    status: 1,
    nativeIdentity: 1,
    openRootInventory: 1,
    agentVersion: 1,
    lifecycleCapability: 1,
    nativeInspectionCapability: 1,
    modelControlCapability: 1,
    styledComposer: 1,
    physicalProcessIncarnation: 1,
    modelControlResidual: 1
  });
});

test("list reports the unique physical Codex root when a stale managed preference rejects it", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-stale-managed-codex-preference-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const staleNativeThreadId = "019f0000-0000-7000-8000-000000000111";
  const fixture = await createCodexRolloutListFixture(
    root,
    "pending",
    false,
    {},
    "human-only",
    false,
    true,
    "Working",
    { rejectedPreferredSessionId: staleNativeThreadId }
  );
  const [terminal] = fixture.scan.terminalControlled;

  assert.equal(terminal.native_agent_session_id, fixture.nativeThreadId);
  assert.equal(
    (terminal.native_agent_identity_observation as Record<string, unknown>)
      .status,
    "resolved"
  );
  assert.equal(terminal.screen_state, "idle");
  assert.equal(
    terminal.native_identity_state,
    "unavailable",
    "a unique open root remains an artifact candidate, not foreground proof"
  );
  assert.equal(terminal.durable_activity_state, "unknown");
  assert.equal(terminal.activity_state, "working");
  assert.equal(
    terminal.native_agent_identity_evidence,
    "codex_open_root_rollout_inventory"
  );
});

test("list keeps a Codex task working and watchable beside a same-turn synthetic context row", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-durable-synthetic-context-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  for (const rootUserRowOrder of [
    "synthetic-first",
    "human-first"
  ] as const) {
    const listed = await listCodexRolloutState(
      root,
      "pending",
      false,
      rootUserRowOrder
    );
    assert.equal(listed.activity_state, "working", rootUserRowOrder);
    assert.match(
      String(listed.activity_reason),
      /exact unfinished human-started task/u,
      rootUserRowOrder
    );
    assert.ok(listed.available_actions.watch, rootUserRowOrder);
    for (const idleInputAction of ["send", "new_thread", "native_inspect"]) {
      assert.equal(
        listed.available_actions[idleInputAction],
        undefined,
        `${rootUserRowOrder}:${idleInputAction}`
      );
    }
  }
});

test("list token falls back to one unmanaged send and replays by message id", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-user-send-fallback-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  let dispatchLedger: TerminalDispatchLedgerDocument | undefined;
  let dispatchOwner: Conversation | undefined;
  const listFixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {
      loadTerminalBridgeDispatchLedger: () => dispatchLedger,
      loadTerminalDispatchLedgerOwner: () => dispatchOwner,
      orphanedTerminalDispatchForRecovery: () =>
        dispatchLedger &&
          dispatchLedger.status !== "resolved" &&
          dispatchLedger.kind !== "lifecycle"
          ? dispatchLedger
          : undefined,
      terminalDispatchRecordMatchesControl: (ledger) =>
        ledger === dispatchLedger
    },
    "human-only",
    true
  );
  const { terminalControl, workspace, storeDir } = listFixture;
  const advertisedProcessBirth = listFixture.processBirth;
  let liveProcessBirth = advertisedProcessBirth;
  let replaceProcessAfterNextTerminalLock = false;
  let processIncarnationProbeUnavailable = false;
  ensureStoreWritable(storeDir);
  const runtimeDir = path.join(root, "runtime");
  const stalledAt = "2026-08-25T01:00:00.000Z";
  const stalledPaths = pathsForConversation(
    "turn-user-send-fallback-stalled",
    storeDir
  );
  const stalled: Conversation = {
    ...createConversation({
      userRequest: "This stale AKK Turn must not veto explicit Send.",
      sessionId: "session-user-send-fallback-stalled",
      turnId: "turn-user-send-fallback-stalled",
      executorKind: "codex",
      now: new Date(stalledAt)
    }),
    status: "stalled",
    stalled_at: stalledAt,
    stalled_reason: "test-only managed preparation blocker",
    store_dir: stalledPaths.storeDir,
    conversation_dir: stalledPaths.conversationDir,
    event_log_path: stalledPaths.logPath,
    state_path: stalledPaths.statePath,
    native_session_takeover: {
      terminal_bridge: true,
      terminal_bridge_message_id: "message-stalled-owner",
      terminal_bridge_submission: { message_id: "message-stalled-owner", status: "enter_dispatched" },
      terminal_control: terminalControl
    },
    updated_at: stalledAt
  };
  saveState(stalledPaths.statePath, stalled);

  const observed = await listFixture.facade.observeExactTerminal({
    options: { storeDir },
    terminalId: listFixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const listed = observed.terminal;
  assert.equal(
    hasCanonicalTerminalEndpoint(
      listed.terminal_control as unknown as TerminalControlRef
    ),
    true,
    "the list fixture must retain its provider-issued endpoint identity"
  );
  const listedActions = listed.available_actions as Record<string, any>;
  const sendAction = listedActions.send as Record<string, any> | undefined;
  assert.ok(sendAction, JSON.stringify(listed, null, 2));
  assert.equal(
    sendAction.scope,
    "terminal_user_explicit",
    JSON.stringify(listed, null, 2)
  );
  const sendArguments = sendAction.arguments as Record<string, unknown>;
  assert.equal(sendArguments.selector, listed.id);
  assert.equal(typeof sendArguments.expected_terminal_token, "string");
  const phantomSessionId = String(stalled.session_id);
  const transitioningSessionId =
    "session-user-send-fallback-transitioning";
  const quarantinedSessionId =
    "session-user-send-fallback-quarantined";
  const lifecycleOwnedSessionId =
    "session-user-send-fallback-live-lifecycle";
  const lifecycleTransitionId =
    "transition-user-send-live-lifecycle";
  const protectedSessionId = "session-user-send-fallback-protected";
  const sessionNow = new Date(stalledAt);
  const staleTerminalAlias =
    "terminal:v2:tmux:codex:durable-old-route:9.9:4242";
  dispatchLedger = {
    kind: "lifecycle",
    status: "uncertain",
    transition_id: lifecycleTransitionId,
    generation_id: lifecycleTransitionId,
    source_session_id: lifecycleOwnedSessionId
  };
  const releasableSessions = [
    {
      sessionId: phantomSessionId,
      status: "bound" as const
    },
    {
      sessionId: transitioningSessionId,
      status: "transitioning" as const,
      last_transition_id: "transition-user-send-phantom"
    },
    {
      sessionId: quarantinedSessionId,
      status: "quarantined" as const,
      quarantine_reason: "test-only failed managed preflight",
      last_transition_id: "transition-user-send-quarantine"
    }
  ];
  for (const session of releasableSessions) {
    saveManagedSession(storeDir, {
      schema: "agent-knock-knock/session",
      version: 1,
      session_id: session.sessionId,
      agent: "codex",
      workspace,
      status: session.status,
      binding: terminalBindingFrom({
        // A provider route refresh may change the public terminal id while
        // retaining the exact canonical endpoint and process incarnation.
        terminalId: staleTerminalAlias,
        terminalControl,
        pid: 4242,
        evidence: "static_exact_fixture",
        generation: 1,
        now: sessionNow
      }),
      lineage: { created_by: "attach" },
      created_at: stalledAt,
      updated_at: stalledAt,
      ...(session.last_transition_id
        ? { last_transition_id: session.last_transition_id }
        : {}),
      ...(session.quarantine_reason
        ? { quarantine_reason: session.quarantine_reason }
        : {})
    }, { expectedRevision: null });
  }
  saveManagedSession(storeDir, {
    schema: "agent-knock-knock/session",
    version: 1,
    session_id: lifecycleOwnedSessionId,
    agent: "codex",
    workspace,
    status: "transitioning",
    binding: terminalBindingFrom({
      terminalId: staleTerminalAlias,
      terminalControl,
      pid: 4242,
      evidence: "static_exact_fixture",
      generation: 1,
      now: sessionNow
    }),
    lineage: { created_by: "attach" },
    created_at: stalledAt,
    updated_at: stalledAt,
    last_transition_id: lifecycleTransitionId
  }, { expectedRevision: null });
  saveManagedSession(storeDir, {
    schema: "agent-knock-knock/session",
    version: 1,
    session_id: protectedSessionId,
    agent: "codex",
    workspace,
    status: "bound",
    binding: terminalBindingFrom({
      terminalId: listFixture.terminalId,
      terminalControl,
      pid: 4242,
      evidence: "static_exact_fixture",
      generation: 1,
      now: sessionNow
    }),
    lineage: { created_by: "attach" },
    created_at: stalledAt,
    updated_at: stalledAt
  }, { expectedRevision: null });
  const protectedPaths = pathsForConversation(
    "turn-user-send-fallback-protected",
    storeDir
  );
  const protectedTurn: Conversation = {
    ...createConversation({
      userRequest: "A failed cleanup must preserve this Session claim.",
      workspace,
      sessionId: protectedSessionId,
      turnId: "turn-user-send-fallback-protected",
      executorKind: "codex",
      now: sessionNow
    }),
    status: "stalled",
    stalled_at: stalledAt,
    stalled_reason: "test-only state lock failure",
    store_dir: protectedPaths.storeDir,
    conversation_dir: protectedPaths.conversationDir,
    event_log_path: protectedPaths.logPath,
    state_path: protectedPaths.statePath,
    native_session_takeover: {
      terminal_bridge: true,
      terminal_bridge_message_id: "message-protected-owner",
      terminal_control: terminalControl
    },
    updated_at: stalledAt
  };
  saveState(protectedPaths.statePath, protectedTurn);
  const protectedStateLockPath = `${protectedPaths.statePath}.lock`;
  const terminal = {
    conversationId: String(listed.id),
    agent: "codex",
    pid: Number(listed.pid),
    legacy: false,
    adapter: {} as ResolvedTerminalConversation["adapter"],
    terminalControl
  } satisfies ResolvedTerminalConversation;

  const transportCalls: string[][] = [];
  const fallbackOperations: string[] = [];
  const callbackWatchReceipts = new Map<string, {
    callback_expected: true;
    callback_mode: "terminal_watch";
    watch_id: string;
  }>();
  let failNextCallbackWatchAttach = false;
  let fallbackPreflightAvailable = false;
  let terminalLockAcquisitions = 0;
  let terminalLockMode: "normal" | "storage_error" | "release_error" =
    "normal";
  const bridge = {
    async resolveConversationId(conversationId) {
      return fallbackPreflightAvailable &&
        conversationId === terminal.conversationId
        ? terminal
        : undefined;
    },
    async status() {
      return {
        provider: "tmux",
        target: terminalControl.target,
        agent: "codex",
        reachable: true,
        capabilities: {},
        activity_state: "idle",
        activity_reason: "exact empty composer",
        approval_state: {
          scanned: true,
          blocked: false,
          approvable: false
        },
        screen: { excerpt: "› " }
      } as Awaited<ReturnType<TerminalAgentBridge["status"]>>;
    },
    async send(agent, control, text, options = {}) {
      const multiline = false;
      await options.beforeText?.({
        agent,
        terminalControl: control,
        multiline,
        text
      });
      transportCalls.push(["text", text]);
      await options.onTransportStage?.({
        stage: "text_injected",
        agent,
        terminalControl: control,
        multiline
      });
      await options.beforeEnter?.({
        agent,
        terminalControl: control,
        multiline,
        text
      });
      transportCalls.push(["enter", "C-m"]);
      await options.onTransportStage?.({
        stage: "enter_dispatched",
        agent,
        terminalControl: control,
        multiline
      });
      return {
        stage: "enter_dispatched" as const,
        agent,
        terminalControl: control,
        multiline
      };
    },
    async sendUserExplicit(agent, control, text, options) {
      await options.beforeMutationReservation({
        terminalControl: control,
        text
      });
      const clearKey = agent === "claude" ? "C-s" : "C-u";
      transportCalls.push(["clear", clearKey]);
      fallbackOperations.push(`clear:${clearKey}`);
      await options.onComposerClearDispatched?.({
        terminalControl: control,
        text
      });
      transportCalls.push(["text", text]);
      fallbackOperations.push("text");
      await options.onTransportStage?.({
        stage: "text_injected",
        agent,
        terminalControl: control,
        multiline: false
      });
      transportCalls.push(["enter", "C-m"]);
      fallbackOperations.push("enter:C-m");
      await options.onTransportStage?.({
        stage: "enter_dispatched",
        agent,
        terminalControl: control,
        multiline: false
      });
      return {
        stage: "enter_dispatched" as const,
        terminalControl: control,
        disposition: "replaced_current_composer" as const,
        clearCount: 1 as const,
        textInjectionCount: 1 as const,
        enterCount: 1 as const
      };
    }
  } satisfies Partial<TerminalAgentBridge>;

  let managedPreparationAttempts = 0;
  const managedLockOptions: unknown[] = [];
  const implemented = {
    required<Value>(
      value: Value | null | undefined,
      label: string
    ): Value {
      if (value === undefined || value === null) throw new Error(label);
      return value;
    },
    async resolveTerminalConversationFromOptions() {
      return terminal;
    },
    assertExpectedHandoffTokenUsesExactTerminalSelector() {},
    terminalWriterMutationLocks(_storeDir, _terminalControl, options) {
      managedPreparationAttempts += 1;
      managedLockOptions.push(options);
      throw new Error("managed preparation blocked by the stalled AKK Turn");
    },
    storeDirFromOptions() {
      return storeDir;
    },
    acquireTerminalBridgeSendLock() {
      terminalLockAcquisitions += 1;
      if (terminalLockAcquisitions === 1) {
        throw Object.assign(
          new Error("test-only fallback terminal lock unavailable"),
          { code: "LOCK_TIMEOUT" }
        );
      }
      if (terminalLockMode === "storage_error") {
        throw new Error("test-only terminal lock runtime is read-only");
      }
      if (replaceProcessAfterNextTerminalLock) {
        replaceProcessAfterNextTerminalLock = false;
        liveProcessBirth = "replacement-process-birth-same-pid";
      }
      return terminalLockMode === "release_error"
        ? () => { throw new Error("test-only terminal lock unlink failed"); }
        : () => {};
    },
    acquireFileLock(lockPath: string) {
      if (lockPath === protectedStateLockPath) {
        throw new Error("test-only protected Turn state lock unavailable");
      }
      return () => {};
    },
    createTerminalAgentBridge() {
      return bridge as unknown as TerminalAgentBridge;
    },
    processIncarnationForPid(pid: number) {
      if (processIncarnationProbeUnavailable) {
        throw new Error("test-only process birth probe unavailable");
      }
      return {
        processUuid: `process-pid:${pid}:birth:${liveProcessBirth}`,
        processBirth: liveProcessBirth,
        evidence: "process_birth" as const
      };
    },
    terminalRuntimeForLiveIdentity() {
      return {};
    },
    terminalBridgeRuntimeKey() {
      return "tmux:durable:0.0:9000";
    },
    terminalBridgeRequestFingerprint() {
      return undefined;
    },
    async prepareUserExplicitFallbackWatch(input: {
      messageId: string;
      physicalToken: string;
      requestHash: string;
    }) {
      fallbackOperations.push("watch:prepare");
      return {
        watchId: terminalUserExplicitFallbackWatchId(input)
      } as unknown as PreparedUserExplicitFallbackWatch;
    },
    async attachUserExplicitFallbackWatch({ prepared }: {
      prepared: PreparedUserExplicitFallbackWatch;
    }) {
      fallbackOperations.push("watch:attach");
      if (failNextCallbackWatchAttach) {
        failNextCallbackWatchAttach = false;
        throw new Error("test-only callback Watch storage unavailable");
      }
      const receipt = {
        callback_expected: true as const,
        callback_mode: "terminal_watch" as const,
        watch_id: prepared.watchId
      };
      callbackWatchReceipts.set(prepared.watchId, receipt);
      return receipt;
    },
    userExplicitFallbackWatchReceipt({ watchId }: { watchId: string }) {
      fallbackOperations.push("watch:receipt");
      return callbackWatchReceipts.get(watchId);
    },
    loadTerminalBridgeDispatchLedger() {
      return dispatchLedger;
    },
    loadTerminalDispatchLedgerOwner() {
      return dispatchOwner;
    },
    terminalDispatchRecordMatchesControl(
      ledger: TerminalDispatchLedgerDocument | undefined,
      control: TerminalControlRef
    ) {
      return ledger === dispatchLedger && control === terminalControl;
    },
    resolveTerminalBridgeDispatchLedger(
      control: TerminalControlRef,
      request: {
        conversation: Readonly<{ conversation_id: string }>;
        expectedMessageId?: string;
        reason: string;
      }
    ) {
      if (
        control !== terminalControl ||
        !dispatchLedger ||
        dispatchLedger.conversation_id !==
          request.conversation.conversation_id ||
        dispatchLedger.message_id !== request.expectedMessageId
      ) {
        return false;
      }
      dispatchLedger = {
        ...dispatchLedger,
        status: "resolved",
        resolved_at: "2026-08-25T01:01:00.000Z",
        reason: request.reason
      };
      return true;
    },
    assertSafeTerminalSend() {},
    async assertCodexComposerReadyForAutomatedInput() {},
    terminalControlFromTakeover(value: unknown) {
      if (typeof value !== "object" || value === null) return undefined;
      return (value as { terminal_control?: TerminalControlRef })
        .terminal_control;
    },
    textSummary(value: unknown) {
      const text = String(value);
      return { length: text.length, preview: text };
    }
  } satisfies Partial<TerminalCommandPorts>;
  const ports = new Proxy(implemented, {
    get(target, property, receiver) {
      if (Reflect.has(target, property)) {
        return Reflect.get(target, property, receiver);
      }
      throw new Error(`unexpected explicit Send port ${String(property)}`);
    }
  }) as unknown as TerminalCommandPorts;
  const facade = terminalCommandCliAdapter.createTerminalCommandCliFacade({
    ports
  });
  const message = "Continue even though the old AKK Turn is stalled.";
  const messageId = "message-user-send-fallback-once";
  const options = {
    conversation: terminal.conversationId,
    message,
    messageId,
    background: true,
    storeDir,
    expectedTerminalToken: String(
      sendArguments.expected_terminal_token
    )
  };
  const dependencies = {
    cwd: workspace,
    env: {
      ...process.env,
      AKK_RUNTIME_DIR: runtimeDir
    },
    now: () => new Date("2026-08-25T01:01:00.000Z"),
    runtimeLog: () => {}
  };

  processIncarnationProbeUnavailable = true;
  const managedOnlyOptions = {
    ...options,
    managedOnly: true,
    expectedTerminalToken: "managed-token-fixture"
  };
  await assert.rejects(
    runCliCommandExecution(
      "send",
      managedOnlyOptions,
      dependencies,
      () => facade.runSend(managedOnlyOptions)
    ),
    /managed preparation blocked by the stalled AKK Turn/u
  );
  processIncarnationProbeUnavailable = false;
  assert.deepEqual(
    transportCalls,
    [],
    "managed-only Send must not depend on the physical process-birth probe"
  );

  await assert.rejects(
    runCliCommandExecution(
      "send",
      options,
      dependencies,
      () => facade.runSend(options)
    ),
    /fallback terminal lock unavailable/u
  );
  assert.deepEqual(
    transportCalls,
    [],
    "a failed fallback lock must not inject terminal input"
  );

  await assert.rejects(
    runCliCommandExecution(
      "send",
      options,
      dependencies,
      () => facade.runSend(options)
    ),
    /no longer the same live process/u
  );
  assert.deepEqual(
    transportCalls,
    [],
    "a failed fallback preflight must not inject terminal input"
  );
  fallbackPreflightAvailable = true;

  replaceProcessAfterNextTerminalLock = true;
  const staleIncarnationOptions = {
    ...options,
    message: "Do not send this to a replacement process with the same PID.",
    messageId: "message-user-send-stale-process-incarnation"
  };
  await assert.rejects(
    runCliCommandExecution(
      "send",
      staleIncarnationOptions,
      dependencies,
      () => facade.runSend(staleIncarnationOptions)
    ),
    /explicit terminal send token is stale/u
  );
  assert.deepEqual(
    transportCalls,
    [],
    "same PID with a changed process birth must inject zero terminal input"
  );
  liveProcessBirth = advertisedProcessBirth;

  const first = await runCliCommandExecution(
    "send",
    options,
    dependencies,
    () => facade.runSend(options)
  );
  const firstOutput = JSON.parse(first.stdout);
  assert.equal(firstOutput.delivered, true);
  assert.equal(firstOutput.delivered_unmanaged, true);
  assert.notEqual(firstOutput.replayed, true);
  assert.equal(firstOutput.management_mode, "unmanaged");
  assert.equal(firstOutput.legacy_management_mode, "unmanaged_fallback");
  assert.equal(firstOutput.composer_disposition, "replaced_current_composer");
  assert.equal(firstOutput.composer_cleared_before_send, true);
  assert.equal(firstOutput.replaced_existing_draft, true);
  assert.equal(firstOutput.message_id, messageId);
  assert.equal(firstOutput.callback_expected, true);
  assert.equal(firstOutput.callback_mode, "terminal_watch");
  assert.equal(typeof firstOutput.watch_id, "string");
  assert.deepEqual(fallbackOperations.slice(-5), [
    "watch:prepare",
    "clear:C-u",
    "text",
    "enter:C-m",
    "watch:attach"
  ]);
  assert.deepEqual(transportCalls, [
    ["clear", "C-u"],
    ["text", message],
    ["enter", "C-m"]
  ], "unchanged process birth must retain physical Send authority");
  const released = loadState(stalledPaths.statePath);
  assert.equal(released.status, "closed");
  assert.equal(released.disposition, "user_abandoned_management");
  const closeEvents = readNdjsonLog(stalledPaths.logPath).filter(event => event.event === "conversation_closed");
  assert.equal(closeEvents.length, 1);
  const [closeEvent] = closeEvents;
  assert.equal(closeEvent.conversation_id, stalled.conversation_id);
  assert.equal(closeEvent.terminal_input_sent, false);
  assert.equal(closeEvent.terminal_input_dispatched, false);
  assert.equal(closeEvent.historical_terminal_input_dispatched, true);
  for (const expected of releasableSessions) {
    const detached = loadManagedSession(storeDir, expected.sessionId);
    assert.equal(detached.status, "detached", expected.sessionId);
    assert.equal(detached.revision, 2, expected.sessionId);
    assert.equal(
      detached.detached_at,
      "2026-08-25T01:01:00.000Z",
      expected.sessionId
    );
    assert.equal(
      detached.binding?.terminal_id,
      staleTerminalAlias,
      "cleanup must match a refreshed canonical terminal alias without rewriting history"
    );
    assert.equal(detached.quarantine_reason, undefined, expected.sessionId);
    assert.equal(
      detached.last_transition_id,
      expected.last_transition_id,
      "physical Send must release the Session claim without inventing a native transition outcome"
    );
  }
  assert.equal(
    loadManagedSession(storeDir, protectedSessionId).status,
    "bound",
    "a failed Turn cleanup must preserve its live Session claim"
  );
  const lifecycleOwned = loadManagedSession(
    storeDir,
    lifecycleOwnedSessionId
  );
  assert.equal(lifecycleOwned.status, "transitioning");
  assert.equal(
    lifecycleOwned.revision,
    1,
    "an unresolved lifecycle ledger must preserve its recoverable Session CAS"
  );
  assert.equal(dispatchLedger?.status, "uncertain");
  assert.equal(dispatchLedger?.transition_id, lifecycleTransitionId);
  assert.match(
    JSON.stringify(firstOutput.cleanup_warnings),
    /protected Turn state lock unavailable/u
  );
  assert.match(
    JSON.stringify(firstOutput.cleanup_warnings),
    /unresolved transition transition-user-send-live-lifecycle still names it/u
  );

  // Remove the deliberately protected sibling used above, then make the
  // rollout working. The claims released by physical fallback must no longer
  // turn the terminal into a management conflict or suppress Watch.
  const watchAt = "2026-08-25T01:02:00.000Z";
  const protectedCurrent = loadManagedSession(storeDir, protectedSessionId);
  saveManagedSession(storeDir, {
    ...protectedCurrent,
    status: "detached",
    detached_at: watchAt,
    updated_at: watchAt
  }, { expectedRevision: protectedCurrent.revision as number });
  saveManagedSession(storeDir, {
    ...lifecycleOwned,
    status: "detached",
    detached_at: watchAt,
    updated_at: watchAt
  }, { expectedRevision: lifecycleOwned.revision as number });
  const protectedTurnCurrent = loadState(protectedPaths.statePath);
  saveState(protectedPaths.statePath, {
    ...protectedTurnCurrent,
    status: "closed",
    closed_at: watchAt,
    close_reason: "test-only protected cleanup completed",
    callback_expected: false,
    updated_at: watchAt
  });
  dispatchLedger = undefined;
  const watchedTurnId = "019f0000-0000-7000-8000-000000000779";
  fs.appendFileSync(listFixture.rolloutPath, [
    {
      timestamp: "2026-08-25T01:02:00.000Z",
      type: "event_msg",
      payload: { type: "task_started", turn_id: watchedTurnId }
    },
    {
      timestamp: "2026-08-25T01:02:00.010Z",
      type: "response_item",
      payload: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: message }],
        internal_chat_message_metadata_passthrough: {
          turn_id: watchedTurnId
        }
      }
    },
    {
      timestamp: "2026-08-25T01:02:00.011Z",
      type: "event_msg",
      payload: { type: "user_message", message }
    }
  ].map((record) => JSON.stringify(record)).join("\n") + "\n");
  const watchable = await listFixture.facade.observeExactTerminal({
    options: { storeDir },
    terminalId: listFixture.terminalId
  });
  assert.equal(watchable.state, "available");
  if (watchable.state === "available") {
    assert.equal(watchable.terminal.management_state, "unmanaged");
    assert.equal(watchable.terminal.management_conflict, undefined);
    assert.ok(
      (watchable.terminal.available_actions as Record<string, unknown>).watch,
      JSON.stringify(watchable.terminal, null, 2)
    );
  }

  const replay = await runCliCommandExecution(
    "send",
    options,
    dependencies,
    () => facade.runSend(options)
  );
  const replayOutput = JSON.parse(replay.stdout);
  assert.equal(replayOutput.delivered, true);
  assert.equal(replayOutput.delivered_unmanaged, true);
  assert.equal(replayOutput.replayed, true);
  assert.equal(replayOutput.message_id, messageId);
  assert.equal(replayOutput.callback_expected, true);
  assert.equal(replayOutput.callback_mode, "terminal_watch");
  assert.equal(replayOutput.watch_id, firstOutput.watch_id);
  assert.equal(fallbackOperations.at(-1), "watch:receipt");
  assert.deepEqual(
    transportCalls,
    [["clear", "C-u"], ["text", message], ["enter", "C-m"]],
    "a replayed explicit Send must not inject terminal input again"
  );
  assert.equal(
    managedPreparationAttempts,
    5,
    "a completed fallback intent must replay before managed preparation"
  );
  assert.deepEqual(
    managedLockOptions,
    [
      undefined,
      { terminalTimeoutMs: 0, storeWriterTimeoutMs: 1_000 },
      { terminalTimeoutMs: 0, storeWriterTimeoutMs: 1_000 },
      { terminalTimeoutMs: 0, storeWriterTimeoutMs: 1_000 },
      { terminalTimeoutMs: 0, storeWriterTimeoutMs: 1_000 }
    ],
    "managed-only keeps its legacy lock policy while user-priority Send " +
      "never waits for the terminal and grants transient Store contention " +
      "a one-second grace period"
  );

  const intentRoot = path.join(runtimeDir, "terminal-user-send-intents");
  const intentFiles = fs.readdirSync(intentRoot)
    .filter((file) => file.endsWith(".json"))
    .map((file) => path.join(intentRoot, file));
  assert.equal(intentFiles.length, 2);
  const completedIntentFile = intentFiles.find((file) =>
    JSON.parse(fs.readFileSync(file, "utf8")).message_id === messageId
  );
  assert.ok(completedIntentFile);
  fs.writeFileSync(completedIntentFile, "{damaged-same-id-receipt\n");
  await assert.rejects(
    runCliCommandExecution(
      "send",
      options,
      dependencies,
      () => facade.runSend(options)
    ),
    /existing same-id terminal user-Send intent cannot be verified/u
  );
  assert.deepEqual(
    transportCalls,
    [["clear", "C-u"], ["text", message], ["enter", "C-m"]],
    "an unverifiable existing same-id receipt must never duplicate input"
  );
  assert.equal(managedPreparationAttempts, 5);

  const managedReplayMessage = "Managed Enter was already dispatched.";
  const managedReplayMessageId = "message-user-send-managed-replay";
  const managedIntent = createTerminalUserSendIntentRepository({ runtimeDir });
  const managedBoundary = {
    terminalRuntimeKey: "tmux:durable:0.0:9000",
    physicalToken: String(sendArguments.expected_terminal_token),
    messageId: managedReplayMessageId,
    requestHash: createHash("sha256")
      .update(terminalSubmissionPayload(managedReplayMessage))
      .digest("hex")
  };
  managedIntent.reserve(managedBoundary);
  managedIntent.complete(managedBoundary, "managed");
  const managedReplayOptions = {
    ...options,
    message: managedReplayMessage,
    messageId: managedReplayMessageId
  };
  const managedReplay = await runCliCommandExecution(
    "send",
    managedReplayOptions,
    dependencies,
    () => facade.runSend(managedReplayOptions)
  );
  const managedReplayOutput = JSON.parse(managedReplay.stdout);
  assert.equal(managedReplayOutput.delivered, true);
  assert.equal(managedReplayOutput.replayed, true);
  assert.equal(
    managedReplayOutput.submission_outcome,
    "pending_acceptance"
  );
  assert.equal(managedReplayOutput.delivery_receipt, "enter_dispatched");
  assert.equal(managedReplayOutput.do_not_retry, true);
  assert.equal(managedPreparationAttempts, 5);

  failNextCallbackWatchAttach = true;
  const callbackFailureMessage =
    "Send even if automatic callback Watch attachment fails.";
  const callbackFailureOptions = {
    ...options,
    message: callbackFailureMessage,
    messageId: "message-user-send-watch-attachment-failure"
  };
  const callbackFailure = await runCliCommandExecution(
    "send",
    callbackFailureOptions,
    dependencies,
    () => facade.runSend(callbackFailureOptions)
  );
  const callbackFailureOutput = JSON.parse(callbackFailure.stdout);
  assert.equal(callbackFailureOutput.delivered, true);
  assert.equal(callbackFailureOutput.callback_expected, false);
  assert.match(
    JSON.stringify(callbackFailureOutput.callback_warnings),
    /callback Watch attachment failed.*storage unavailable/u
  );
  const callsAfterCallbackFailure = transportCalls.length;
  const callbackFailureReplay = await runCliCommandExecution(
    "send",
    callbackFailureOptions,
    dependencies,
    () => facade.runSend(callbackFailureOptions)
  );
  assert.equal(JSON.parse(callbackFailureReplay.stdout).callback_expected, false);
  assert.equal(
    transportCalls.length,
    callsAfterCallbackFailure,
    "callback Watch failure must not permit same-ID physical replay"
  );

  terminalLockMode = "release_error";
  const releaseFailureMessage = "Send even if physical lock cleanup fails.";
  const releaseFailureOptions = {
    ...options,
    message: releaseFailureMessage,
    messageId: "message-user-send-lock-release-failure"
  };
  const releaseFailure = await runCliCommandExecution(
    "send",
    releaseFailureOptions,
    dependencies,
    () => facade.runSend(releaseFailureOptions)
  );
  const releaseFailureOutput = JSON.parse(releaseFailure.stdout);
  assert.equal(releaseFailureOutput.delivered, true);
  assert.match(
    JSON.stringify(releaseFailureOutput.intent_warnings),
    /terminal serialization cleanup failed.*unlink failed/u
  );

  terminalLockMode = "storage_error";
  const storageFailureMessage = "Send even if primary lock storage is broken.";
  const storageFailureOptions = {
    ...options,
    message: storageFailureMessage,
    messageId: "message-user-send-lock-storage-failure"
  };
  const storageFailure = await runCliCommandExecution(
    "send",
    storageFailureOptions,
    dependencies,
    () => facade.runSend(storageFailureOptions)
  );
  const storageFailureOutput = JSON.parse(storageFailure.stdout);
  assert.equal(storageFailureOutput.delivered, true);
  assert.match(
    JSON.stringify(storageFailureOutput.intent_warnings),
    /primary terminal serialization was unavailable.*read-only/u
  );
  assert.deepEqual(transportCalls, [
    ["clear", "C-u"],
    ["text", message],
    ["enter", "C-m"],
    ["clear", "C-u"],
    ["text", callbackFailureMessage],
    ["enter", "C-m"],
    ["clear", "C-u"],
    ["text", releaseFailureMessage],
    ["enter", "C-m"],
    ["clear", "C-u"],
    ["text", storageFailureMessage],
    ["enter", "C-m"]
  ]);

  terminalLockMode = "normal";
  const brokenRuntimePath = path.join(root, "runtime-is-a-file");
  fs.writeFileSync(brokenRuntimePath, "not a runtime directory\n");
  const intentStorageFailureMessage =
    "Send even if fresh intent storage is broken.";
  const intentStorageFailureOptions = {
    ...options,
    message: intentStorageFailureMessage,
    messageId: "message-user-send-intent-storage-failure"
  };
  const intentStorageFailure = await runCliCommandExecution(
    "send",
    intentStorageFailureOptions,
    {
      ...dependencies,
      env: {
        ...dependencies.env,
        AKK_RUNTIME_DIR: brokenRuntimePath
      }
    },
    () => facade.runSend(intentStorageFailureOptions)
  );
  const intentStorageFailureOutput = JSON.parse(intentStorageFailure.stdout);
  assert.equal(intentStorageFailureOutput.delivered, true);
  assert.match(
    JSON.stringify(intentStorageFailureOutput.intent_warnings),
    /durable user-Send intent unavailable/u
  );
  assert.deepEqual(transportCalls.slice(-3), [
    ["clear", "C-u"],
    ["text", intentStorageFailureMessage],
    ["enter", "C-m"]
  ]);

  const orphanedDispatchMessageId = "message-user-send-orphaned-dispatch";
  dispatchLedger = {
    status: "uncertain",
    conversation_id: "turn-user-send-owner-was-deleted",
    session_id: "session-user-send-owner-was-deleted",
    turn_id: "turn-user-send-owner-was-deleted",
    message_id: "message-user-send-owner-was-deleted",
    terminal_endpoint: terminalControlEvidence(terminalControl)
  };
  dispatchOwner = undefined;
  const orphanedOptions = {
    ...options,
    message: "Continue after retiring the orphaned ordinary dispatch.",
    messageId: orphanedDispatchMessageId
  };
  const transportCountBeforeOrphanedSend = transportCalls.length;
  const orphanedSend = await runCliCommandExecution(
    "send",
    orphanedOptions,
    dependencies,
    () => facade.runSend(orphanedOptions)
  );
  const orphanedOutput = JSON.parse(orphanedSend.stdout);
  assert.equal(orphanedOutput.delivered, true);
  assert.equal(orphanedOutput.delivered_unmanaged, true);
  assert.deepEqual(
    transportCalls.slice(transportCountBeforeOrphanedSend),
    [
      ["clear", "C-u"],
      ["text", orphanedOptions.message],
      ["enter", "C-m"]
    ],
    "orphan cleanup must follow exactly one physical delivery"
  );
  assert.equal(dispatchLedger?.status, "resolved");
  assert.equal(
    dispatchLedger?.reason,
    "orphaned management superseded by explicit user Send"
  );
  const watchableAfterOrphanCleanup =
    await listFixture.facade.observeExactTerminal({
      options: { storeDir },
      terminalId: listFixture.terminalId
    });
  assert.equal(watchableAfterOrphanCleanup.state, "available");
  if (watchableAfterOrphanCleanup.state === "available") {
    assert.ok(
      (watchableAfterOrphanCleanup.terminal.available_actions as
        Record<string, unknown>).watch,
      JSON.stringify(watchableAfterOrphanCleanup.terminal, null, 2)
    );
  }
});

test("healthy managed terminal keeps physical Send separate from its fast path", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-managed-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    false
  );
  ensureStoreWritable(fixture.storeDir);
  const now = new Date("2026-08-25T02:00:00.000Z");
  saveManagedSession(fixture.storeDir, {
    schema: "agent-knock-knock/session",
    version: 1,
    session_id: "session-managed-user-send",
    agent: "codex",
    workspace: fixture.workspace,
    status: "bound",
    binding: terminalBindingFrom({
      terminalId: fixture.terminalId,
      terminalControl: fixture.terminalControl,
      pid: 4242,
      nativeThreadId: fixture.nativeThreadId,
      processUuid: fixture.processUuid,
      processBirth: fixture.processBirth,
      evidence: "codex_process_birth",
      generation: 1,
      now
    }),
    lineage: { created_by: "attach" },
    created_at: now.toISOString(),
    updated_at: now.toISOString()
  }, { expectedRevision: null });

  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  assert.equal(
    (observed.rawTerminal._codex_open_root_rollout_inventory as
      Record<string, unknown>).status,
    "verified_absent"
  );
  assert.equal(
    Object.hasOwn(
      observed.terminal,
      "_codex_open_root_rollout_inventory"
    ),
    false,
    "the zero-rollout boundary remains private"
  );
  assert.equal(observed.terminal.screen_state, "idle");
  assert.equal(observed.terminal.native_identity_state, "resolved");
  assert.equal(observed.terminal.durable_activity_state, "unknown");
  assert.equal(
    observed.terminal.activity_state,
    "unknown",
    "legacy activity remains conservative without an exact rollout"
  );
  assert.equal(observed.terminal.management_state, "managed");
  assert.equal(
    Object.hasOwn(observed.terminal, "_terminal_user_explicit_send_action"),
    false
  );
  const send = (observed.terminal.available_actions as Record<string, any>)
    .send as Record<string, any>;
  assert.equal(send.scope, "terminal_user_explicit");
  assert.equal(send.arguments.selector, fixture.terminalId);
  assert.equal(typeof send.arguments.expected_terminal_token, "string");
  assert.equal(
    send.arguments.expected_managed_terminal_token,
    undefined,
    "physical Send authority must not be recycled as managed authority"
  );

  const selectorOptions: Record<string, unknown> = {
    conversation: fixture.terminalId,
    storeDir: fixture.storeDir,
    expectedTerminalToken: send.arguments.expected_terminal_token
  };
  await fixture.facade.resolveConversationSelectorOption(
    "send",
    selectorOptions
  );
  assert.equal(selectorOptions.expectedManagedTerminalToken, undefined);
});

test("stable nonempty Codex composer advertises only user-explicit replacement Send", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-nonempty-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    "› an older unrelated draft\ngpt-5.6-sol high · /repo"
  );
  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const actions = observed.terminal.available_actions as Record<string, any>;
  assert.equal(actions.send?.scope, "terminal_user_explicit");
  assert.equal(
    actions.send?.composer_policy,
    "replace_current_composer_and_submit"
  );
  assert.equal(actions.native_inspect, undefined);
  assert.equal(
    Object.hasOwn(observed.terminal, "_user_explicit_composer_ready"),
    false
  );
});

test("Astra sparkle diagnostic idle does not advertise exact-empty actions", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-astra-sparkle-idle-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    TERMINAL_UI_GOLDENS.codexAstraSparkleIdleAnsiPhaseA.screen,
    { agentVersion: "0.154.0" }
  );
  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const actions = observed.terminal.available_actions as Record<string, any>;
  assert.equal(observed.terminal.screen_state, "idle");
  assert.equal(actions.send?.scope, "terminal_user_explicit");
  assert.equal(
    actions.send?.composer_policy,
    "replace_current_composer_and_submit"
  );
  assert.ok(actions.status);
  assert.ok(actions.watch);
  for (const action of [
    "native_inspect",
    "new_thread",
    "model_options",
    "identify_foreground",
    "identify_and_send"
  ]) {
    assert.equal(actions[action], undefined, action);
  }
});

test("off-screen Codex composer still advertises user-explicit Send", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-offscreen-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true,
    true,
    "Assistant output fills the visible viewport; the composer is below it."
  );
  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const actions = observed.terminal.available_actions as Record<string, any>;
  assert.equal(actions.send?.scope, "terminal_user_explicit");
  assert.equal(actions.send?.arguments?.selector, fixture.terminalId);
  assert.equal(
    typeof actions.send?.arguments?.expected_terminal_token,
    "string"
  );

  const exactOptions: Record<string, unknown> = {
    conversation: fixture.terminalId,
    storeDir: fixture.storeDir
  };
  await fixture.facade.resolveConversationSelectorOption(
    "send",
    exactOptions
  );
  assert.equal(exactOptions.session, fixture.terminalId);
  assert.equal(typeof exactOptions.expectedTerminalToken, "string");

  const uniqueOptions: Record<string, unknown> = {
    storeDir: fixture.storeDir
  };
  await fixture.facade.resolveConversationSelectorOption(
    "send",
    uniqueOptions
  );
  assert.equal(uniqueOptions.session, fixture.terminalId);
  assert.equal(typeof uniqueOptions.expectedTerminalToken, "string");
});

test("corrupt managed inventory cannot hide exact terminal user Send", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-corrupt-management-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true
  );
  ensureStoreWritable(fixture.storeDir);
  const corrupt = pathsForConversation(
    "turn-corrupt-management-inventory",
    fixture.storeDir
  );
  fs.mkdirSync(corrupt.conversationDir, { recursive: true });
  fs.writeFileSync(corrupt.statePath, "{not-valid-managed-state\n");

  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const terminal = observed.terminal;
  assert.equal(terminal.management_state, "unavailable");
  assert.match(
    String((terminal.management_unavailable as Record<string, unknown>).reason),
    /managed Turn inventory is unavailable/iu
  );
  const actions = terminal.available_actions as Record<string, any>;
  assert.equal(actions.send?.scope, "terminal_user_explicit");
  assert.equal(actions.send?.arguments?.selector, fixture.terminalId);
  assert.equal(
    typeof actions.send?.arguments?.expected_terminal_token,
    "string"
  );
});

test("unified Send consumes List's fresh explicit authority without promoting unresolved native identity", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-routed-user-send-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(root, "completed", false, {}, "human-only", true, false,
    "Historical status output\nNew activity\nBack to bottom", {
      agentVersion: "0.162.1", nativeIdentityObservation: "verified_absent", screenActivityState: "unknown"
    });
  const options = { storeDir: fixture.storeDir, approvalScan: true };
  const listResult = await runCliCommandExecution("list", options, { runtimeLog: () => undefined }, () => fixture.facade.runList(options));
  assert.equal(listResult.exitCode, 0);
  const listed = JSON.parse(listResult.stdout).terminals.find((row: Record<string, unknown>) => row.id === fixture.terminalId);
  const observed = await fixture.facade.observeExactTerminal({ options, terminalId: fixture.terminalId });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const rawActions = observed.rawTerminal.available_actions as Record<string, any>;
  assert.equal(observed.rawTerminal.activity_state, "unknown");
  assert.equal(observed.rawTerminal.native_identity_state, "verified_absent");
  assert.equal(rawActions.send, undefined, "The original router consumed this unprojected row and rejected the advertised action");
  const send = listed.available_actions.send;
  assert.equal(send.scope, "terminal_user_explicit");
  assert.equal(typeof send.arguments.expected_terminal_token, "string");
  assert.throws(() => prepareConversationTerminalOptions("send", {}, observed.rawTerminal), /Exact terminal fallback cannot currently accept this task/u);
  const routed = withConversationSendAuthority(observed.rawTerminal, observed.terminal);
  assert.equal(routed.native_identity_state, "verified_absent");
  assert.equal(routed.native_agent_session_id, undefined);
  assert.equal(routed.native_agent_process_uuid, observed.rawTerminal.native_agent_process_uuid);
  assert.equal(routed.native_agent_process_birth, observed.rawTerminal.native_agent_process_birth);
  for (const target of [{ conversation: fixture.terminalId }, { conversationId: fixture.terminalId }, { terminal: fixture.terminalId }]) {
    const selected = conversationRoutedOptions("send", { ...options, ...target }, "terminal", fixture.terminalId);
    prepareConversationTerminalOptions("send", selected, routed);
    assert.equal(selected.conversation, fixture.terminalId);
    assert.equal(selected.expectedTerminalToken, send.arguments.expected_terminal_token);
    assert.equal(selected.expectedManagedTerminalToken, undefined, "Physical authority is not managed task authority");
  }
  assert.equal((observed.rawTerminal.available_actions as Record<string, any>).send, undefined, "Projection must not mutate the raw observation");
  const controls = await fixture.facade.buildTerminalListGroup({ options, terminalId: fixture.terminalId,
    includeManagedActions: true });
  assert.equal(controls.terminalControlled.length, 1);
  const control = controls.terminalControlled[0];
  assert.deepEqual(control.available_actions, observed.terminal.available_actions,
    "Native Status must consume the same authoritative action projection as List");
  assert.equal(control.native_identity_state, observed.rawTerminal.native_identity_state);
  assert.equal(control.native_agent_session_id, observed.rawTerminal.native_agent_session_id);
  assert.equal(control.native_agent_process_birth, observed.rawTerminal.native_agent_process_birth,
    "Managed actions must not replace the physical identity used for exact association");
});

test("routed Send does not recycle a raw offer when authoritative projection withdraws it or names another target", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-routed-withdrawn-send-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(root, "completed", false, {}, "human-only", true);
  const observed = await fixture.facade.observeExactTerminal({ options: { storeDir: fixture.storeDir }, terminalId: fixture.terminalId });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  for (const oldSend of [
    { tool: "agent_knock_knock_send", arguments: { selector: fixture.terminalId } },
    { tool: "agent_knock_knock_send", arguments: { selector: fixture.terminalId, expected_terminal_token: "stale-raw-token" } }
  ]) {
    const raw = { ...observed.rawTerminal, available_actions: { send: oldSend } };
    for (const available_actions of [undefined, {}, { send: null }]) {
      const routed = withConversationSendAuthority(raw, { ...observed.terminal, available_actions });
      assert.equal((routed.available_actions as Record<string, unknown>).send, undefined);
      assert.throws(() => prepareConversationTerminalOptions("send", {}, routed), /Exact terminal fallback cannot currently accept this task/u);
    }
  }
  assert.throws(() => withConversationSendAuthority(observed.rawTerminal, { ...observed.terminal, id: "terminal:v2:tmux:codex:other:0.0:4243" }),
    /Terminal Send authority does not match its physical observation/u);
  const projectedIdentity = { ...observed.terminal, native_agent_session_id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", native_identity_state: "resolved" };
  assert.equal(withConversationSendAuthority(observed.rawTerminal, projectedIdentity).native_agent_session_id,
    observed.rawTerminal.native_agent_session_id, "Managed projection cannot overwrite current physical identity evidence");
});

test("exact no-token Send discovery binds fresh physical user authority", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-exact-no-token-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true
  );
  const options: Record<string, unknown> = {
    conversation: fixture.terminalId,
    storeDir: fixture.storeDir
  };

  await fixture.facade.resolveConversationSelectorOption("send", options);

  assert.equal(options.session, fixture.terminalId);
  assert.equal(options.conversation, fixture.terminalId);
  assert.equal(typeof options.expectedTerminalToken, "string");
  assert.equal(options.managedOnly, undefined);
  assert.deepEqual(fixture.rememberedExpectedTerminalSelectors, [
    fixture.terminalId
  ]);
});

test("token-bearing Send discovery preserves the caller selector for the exact fence", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-token-selector-fence-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true
  );

  for (const callerSelector of ["codex", undefined] as const) {
    fixture.rememberedExpectedTerminalSelectors.length = 0;
    const options: Record<string, unknown> = {
      ...(callerSelector ? { conversation: callerSelector } : {}),
      storeDir: fixture.storeDir,
      expectedTerminalToken: "caller-copied-token"
    };

    await fixture.facade.resolveConversationSelectorOption("send", options);

    assert.equal(options.session, fixture.terminalId);
    assert.equal(options.conversation, fixture.terminalId);
    assert.notEqual(options.expectedTerminalToken, "caller-copied-token");
    assert.deepEqual(
      fixture.rememberedExpectedTerminalSelectors,
      [callerSelector],
      "unique discovery must not replace token-bearing caller authority"
    );
  }
});

test("corrupt Store metadata cannot hide exact terminal user Send", async (t) => {
  const root = fs.mkdtempSync(path.join(
    os.tmpdir(),
    "akk-list-corrupt-store-user-send-"
  ));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const fixture = await createCodexRolloutListFixture(
    root,
    "completed",
    false,
    {},
    "human-only",
    true
  );
  ensureStoreWritable(fixture.storeDir);
  fs.writeFileSync(
    path.join(fixture.storeDir, "manifest.json"),
    "{not-valid-store-metadata\n"
  );

  const observed = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observed.state, "available");
  if (observed.state !== "available") return;
  const terminal = observed.terminal;
  assert.equal(terminal.management_state, "unavailable");
  assert.match(
    String((terminal.management_unavailable as Record<string, unknown>).reason),
    /Store|managed Turn inventory/iu
  );
  const actions = terminal.available_actions as Record<string, any>;
  assert.equal(actions.send?.scope, "terminal_user_explicit");
  assert.equal(actions.send?.arguments?.selector, fixture.terminalId);
  assert.equal(
    typeof actions.send?.arguments?.expected_terminal_token,
    "string"
  );

  const selectorOptions: Record<string, unknown> = {
    conversation: "codex",
    storeDir: fixture.storeDir
  };
  await fixture.facade.resolveConversationSelectorOption(
    "send",
    selectorOptions
  );
  assert.equal(selectorOptions.session, fixture.terminalId);
  assert.equal(selectorOptions.conversation, fixture.terminalId);
  assert.equal(typeof selectorOptions.expectedTerminalToken, "string");
});

test("exact terminal observation keeps native facts when a Watch record is corrupt", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-watch-overlay-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let watchFacade: ReturnType<typeof createTerminalWatchCliAdapter>;
  const fixture = await createCodexRolloutListFixture(
    root,
    "pending",
    false,
    {
      listTerminalWatches: (selectedStoreDir, options) =>
        watchFacade.listPublicWatches(selectedStoreDir, options),
      scanTerminalWatchesForExactObservation: (selectedStoreDir, options) =>
        watchFacade.scanPublicWatchesForExactObservation(
          selectedStoreDir,
          options
        )
    }
  );
  const callbacks: string[] = [];
  const printed: Array<Record<string, any>> = [];
  let now = new Date("2026-08-21T01:00:01.500Z");
  watchFacade = createTerminalWatchCliAdapter({
    acquireFileLock: () => () => {},
    acquireTerminalLock: () => () => {},
    observeExactTerminal: (request) => fixture.facade.observeExactTerminal({
      options: request.options,
      terminalId: request.terminalId
    }),
    loadClaudeAgentRows: () => [],
    now: () => now,
    randomUUID: () => "00000000-0000-4000-8000-000000000777",
    storeDirFromOptions: () => fixture.storeDir,
    terminalDispatchOwnership: () => ({ state: "none" }),
    terminalIncarnationBlockingTurns: () => [],
    printJson: (value) => printed.push(value as Record<string, any>),
    callback: {
      deliver(input) {
        callbacks.push(input.event);
        return { runId: input.idempotencyKey, status: "started" };
      }
    }
  });
  await watchFacade.runWatch({
    terminal: fixture.terminalId,
    openclawSession: "agent:main:main",
    storeDir: fixture.storeDir
  });

  const watchesDir = terminalWatchesDir(fixture.storeDir);
  fs.writeFileSync(
    path.join(watchesDir, "terminal-watch-corrupt.json"),
    "{not-json}\n",
    { mode: 0o600 }
  );
  assert.throws(
    () => watchFacade.listPublicWatches(fixture.storeDir),
    SyntaxError,
    "the public AKK list path remains strict"
  );

  const observation = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observation.state, "available");
  if (observation.state !== "available") return;
  assert.equal(observation.rawTerminal.activity_state, "working");
  assert.equal(observation.terminal.activity_state, "working");
  assert.equal(
    observation.terminal.native_agent_session_id,
    "019f0000-0000-7000-8000-000000000777"
  );
  assert.ok(
    (observation.terminal.available_actions as Record<string, unknown>).watch,
    "a corrupt sibling or existing active Watch must not suppress the read-only Watch action"
  );

  fs.appendFileSync(
    fixture.rolloutPath,
    `${JSON.stringify({
      timestamp: "2026-08-21T01:00:02.000Z",
      type: "event_msg",
      payload: {
        type: "task_complete",
        turn_id: fixture.nativeTurnId,
        last_agent_message: "Healthy Watch survived corrupt sibling"
      }
    })}\n`
  );
  now = new Date("2026-08-21T01:00:03.000Z");
  await watchFacade.runReconcileWatches({ storeDir: fixture.storeDir });
  assert.deepEqual(callbacks, ["completed"]);
  const summary = printed.at(-1)!;
  assert.equal(summary.checked, 2);
  assert.equal(summary.errors, 1);
  assert.equal(
    summary.items.some((item: Record<string, unknown>) =>
      item.status === "completed"
    ),
    true
  );
});

test("exact terminal observation keeps its PID when a nested Codex process appears first", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-exact-nested-codex-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const fixture = await createCodexRolloutListFixture(
    root,
    "pending",
    false,
    {},
    "human-only",
    true,
    true,
    "Working",
    { nestedCodexDescendant: true }
  );

  assert.deepEqual(
    fixture.scan.terminalControlled.map((terminal) => terminal.pid),
    [4242],
    "generic List must retain the ancestor process identity"
  );
  const observation = await fixture.facade.observeExactTerminal({
    options: { storeDir: fixture.storeDir },
    terminalId: fixture.terminalId
  });
  assert.equal(observation.state, "available");
  if (observation.state !== "available") return;
  assert.equal(observation.rawTerminal.pid, 4242);
  assert.equal(observation.terminal.pid, 4242);
});

async function listCodexRolloutState(
  root: string,
  outcome: "pending" | "completed" | "aborted" | "malformed" | "partial",
  includeBrokenSibling = false,
  rootUserRowOrder: "human-only" | "synthetic-first" | "human-first" =
    "human-only"
): Promise<Record<string, any>> {
  const fixture = await createCodexRolloutListFixture(
    root,
    outcome,
    includeBrokenSibling,
    {},
    rootUserRowOrder
  );
  if (includeBrokenSibling) {
    assert.equal(fixture.scan.summary.error, undefined);
    const broken = fixture.scan.terminalControlled.find((terminal) =>
      terminal.pid === 4241
    );
    assert.equal(
      (broken?.native_agent_identity_observation as Record<string, unknown>)
        ?.status,
      "unavailable"
    );
    assert.match(
      String(
        (broken?.native_agent_identity_observation as Record<string, unknown>)
          ?.reason
      ),
      /broken sibling identity probe/u
    );
    const healthy = fixture.scan.terminalControlled.find((terminal) =>
      terminal.pid === 4242
    );
    assert.ok(healthy);
    return healthy as Record<string, any>;
  } else {
    assert.equal(
      fixture.scan.summary.error,
      undefined,
      String(fixture.scan.summary.error)
    );
  }
  assert.equal(fixture.scan.terminalControlled.length, 1);
  return fixture.scan.terminalControlled[0] as Record<string, any>;
}

test("Claude list exposes verified physical birth for native routing without inventing missing process evidence", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-list-birth-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const missing of [false, true]) {
    const f = await createCodexRolloutListFixture(path.join(root, String(missing)), "pending", false, {}, "human-only", false, false, "❯ ",
      { agent: "claude", agentVersion: "2.1.296", physicalIncarnationUnavailable: missing });
    assert.equal(f.scan.terminalControlled.length, 1);
    const row = f.scan.terminalControlled[0];
    assert.equal((row.native_agent_identity_observation as Record<string, unknown>).status, "resolved");
    assert.equal(row.native_agent_process_birth, undefined,
      "physical routing proof must not change native handoff token inputs");
    assert.equal(row._physical_agent_process_birth, missing ? undefined : f.processBirth);
    assert.equal(f.observationCounts.physicalProcessIncarnation, 1);
    const id = createClaudeNativeConversationId({ configDir: path.join(root, "config"), sessionId: f.nativeThreadId,
      pid: 4242, processStart: "Sun Oct 11 01:00:00 2026" });
    assert.equal(exactClaudeTerminal(id, row), !missing);
  }
});

test("Claude List rechecks one shared fresh reader snapshot before leaving exact terminal identities unresolved", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-list-recheck-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const rows = [4241, 4242].map(pid => ({ pid, kind: "interactive",
    sessionId: `019f0000-0000-7000-8000-${String(pid).padStart(12, "0")}`,
    startedAt: 1789000000000 }));
  const scenarios: Array<{ name: string; scans: Array<readonly ClaudeIdentityRow[] | Error>;
    result: "resolved" | "verified_absent" | "unavailable";
    recheck?: "resolved" | "unresolved" | "failed"; role?: "background_view"; roleFails?: boolean }> = [
    { name: "already resolved", scans: [rows], result: "resolved" },
    { name: "transient omission", scans: [[], rows], result: "resolved", recheck: "resolved" },
    { name: "persistent omission", scans: [[], []], result: "verified_absent", recheck: "unresolved" },
    { name: "parked frontend", scans: [[], []], result: "verified_absent", recheck: "unresolved", role: "background_view" },
    { name: "failed role diagnostic", scans: [[], []], result: "verified_absent", recheck: "unresolved", roleFails: true },
    { name: "wrong PID and background", scans: [[], [
      { ...rows[0], pid: 9999 }, ...rows.map(row => ({ ...row, kind: "background" }))
    ]], result: "verified_absent", recheck: "unresolved" },
    { name: "conflicting identities", scans: [[], rows.flatMap(row => [row,
      { ...row, sessionId: "019f0000-0000-7000-8000-000000999999" }])],
      result: "unavailable", recheck: "unresolved" },
    { name: "missing process incarnation", scans: [[], rows.map(row => ({ ...row, startedAt: undefined }))],
      result: "unavailable", recheck: "unresolved" },
    { name: "reader fails twice", scans: [new Error("reader unavailable"), new Error("reader timed out")],
      result: "unavailable", recheck: "failed" },
    { name: "reader rejects conflicting scope", scans: [new Error("reader scope conflict"), new Error("reader scope conflict")],
      result: "unavailable", recheck: "failed" }
  ];
  for (const scenario of scenarios) {
    let reads = 0, roleReads = 0;
    const f = await createCodexRolloutListFixture(path.join(root, scenario.name), "pending", true,
      {}, "human-only", false, false, "❯ ", { agent: "claude", agentVersion: "2.1.296", processConfidence: "medium",
        claudeReader: () => {
          const snapshot = scenario.scans[reads++];
          assert.ok(snapshot, `${scenario.name}: no unbounded additional reader calls`);
          if (snapshot instanceof Error) throw snapshot;
          return snapshot;
        }, claudeWindowRole: (_options, pid) => {
          roleReads += 1;
          assert.equal(reads, 2, "display evidence follows the fresh retry");
          if (scenario.roleFails) throw new Error("diagnostic unavailable");
          return scenario.role ? { window_role: scenario.role, foreground_pid: pid, job_id: "5ee7cc49", worker_pid: 86911 } : undefined;
        } });
    assert.equal(f.scan.summary.error, undefined, scenario.name);
    assert.equal(f.scan.terminalControlled.length, 2, scenario.name);
    assert.equal(reads, scenario.scans.length, `${scenario.name}: two panes share one retry`);
    assert.equal(roleReads, scenario.result === "resolved" ? 0 : 2, scenario.name);
    for (const terminal of f.scan.terminalControlled) {
      const observed = terminal.native_agent_identity_observation as Record<string, unknown>;
      assert.equal(observed.status, scenario.result, scenario.name);
      assert.equal(terminal.confidence, scenario.result === "resolved" ? "high" : "medium", scenario.name);
      assert.equal(terminal.reason, scenario.result === "resolved"
        ? "interactive Claude CLI matched a verified exact-PID reader snapshot" : "fixture", scenario.name);
      assert.deepEqual(observed.recheck, scenario.recheck
        ? { attempted: true, status: scenario.recheck } : undefined, scenario.name);
      assert.equal(observed.window_role, scenario.role, scenario.name);
      if (scenario.role) {
        assert.deepEqual(terminal.background_view, { window_role: scenario.role, foreground_pid: terminal.pid,
          job_id: "5ee7cc49", worker_pid: 86911 });
        assert.equal((terminal.managed_send_readiness as Record<string, unknown>).ready, false);
        assert.equal((terminal.thread_lifecycle_readiness as Record<string, unknown>).reason, "background_view");
      }
      assert.equal(terminal.native_agent_session_id,
        scenario.result === "resolved" ? rows.find(row => row.pid === terminal.pid)?.sessionId : undefined,
        `${scenario.name}: only the fresh exact interactive identity can restore controls`);
    }
  }
  let codexRoleReads = 0;
  await createCodexRolloutListFixture(path.join(root, "codex"), "pending", true,
    {}, "human-only", false, false, "❯ ", { claudeWindowRole: () => { codexRoleReads += 1; return undefined; } });
  assert.equal(codexRoleReads, 0, "Codex never probes Claude foreground metadata");
});

test("Claude managed Send eligibility uses the observed empty composer and remains private", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-managed-send-facts-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const modelControlResidual of [undefined, "bare"] as const) {
    const f = await createCodexRolloutListFixture(path.join(root, modelControlResidual ?? "empty"), "pending", false,
      {}, "human-only", false, false, "❯ ", { agent: "claude", agentVersion: "2.1.296", modelControlResidual });
    assert.equal(f.scan.terminalControlled.length, 1);
    const raw = f.scan.terminalControlled[0];
    assert.equal(raw._claude_managed_send_eligible, modelControlResidual === undefined);
    const observed = await f.facade.observeExactTerminal({ options: { storeDir: f.storeDir }, terminalId: f.terminalId });
    assert.equal(observed.state, "available");
    if (observed.state !== "available") continue;
    assert.equal(observed.rawTerminal._claude_managed_send_eligible, modelControlResidual === undefined);
    assert.equal(observed.terminal._claude_managed_send_eligible, undefined);
  }
});

test("standalone List defers detailed observations while explicit scans and exact Status retain them", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-deferred-observations-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const screen = ["─".repeat(80), "❯", "─".repeat(80),
    "⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents"].join("\n");
  let registryState = "idle";
  let discoveryReads = 0, freshReads = 0;
  const readerRows = () => [{
    pid: 4242, kind: "interactive", sessionId: "019f0000-0000-7000-8000-000000000777",
    startedAt: Date.parse("2026-10-11T01:00:00Z"), cwd: path.join(root, "completed"),
    configDir: fs.realpathSync(path.join(root, ".claude")), status: registryState
  }];
  const fixture = await createCodexRolloutListFixture(root, "completed", false, {}, "human-only", true,
    false, screen, { agent: "claude", agentVersion: "2.1.295",
      claudeReader: () => { freshReads++; return readerRows(); },
      claudeDiscoveryReader: async () => { discoveryReads++; return readerRows(); } });
  const before = { ...fixture.observationCounts };
  const options = { storeDir: fixture.storeDir };
  const listed = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
    () => fixture.facade.runList(options));
  const result = JSON.parse(listed.stdout);
  assert.equal(result.terminal_scan.approval_scan, "deferred");
  assert.equal(fixture.observationCounts.status, before.status);
  assert.equal(fixture.observationCounts.styledComposer, before.styledComposer);
  assert.equal(fixture.observationCounts.agentVersion, before.agentVersion);
  assert.equal(fixture.observationCounts.modelControlResidual, before.modelControlResidual);
  const terminal = result.terminals.find((row: Record<string, unknown>) => row.id === fixture.terminalId);
  assert.equal(terminal.detail_scan, "deferred");
  assert.equal(terminal.activity_state, "idle", "native registry supplies activity without reading the pane");
  assert.equal(terminal.approval_state.scanned, false);
  assert.equal(terminal.managed_send_readiness, undefined, "deferred transcript proof is not reported as a failed proof");
  assert.equal(terminal.available_actions.send, undefined, "inventory does not forge private physical-input authority");
  const disabled = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
    () => fixture.facade.runList({ ...options, noApprovalScan: true }));
  assert.equal(JSON.parse(disabled.stdout).terminal_scan.approval_scan, "disabled");
  assert.equal(fixture.observationCounts.status, before.status);
  assert.equal(fixture.observationCounts.agentVersion, before.agentVersion, "explicit no-scan does not restore per-session detail probes");
  for (const [state, expected] of [["busy", "working"], ["working", "working"], ["waiting", "awaiting_approval"]]) {
    registryState = state;
    const activity = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
      () => fixture.facade.runList(options));
    assert.equal(JSON.parse(activity.stdout).terminals[0].activity_state, expected);
    assert.equal(fixture.observationCounts.status, before.status, "registry state does not trigger screen scanning");
  }
  registryState = "idle";
  for (const scanOptions of [{ approvalScan: true }, { noApprovalScan: false }]) {
    const previousDiscovery = discoveryReads, previousFresh = freshReads;
    const output = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
      () => fixture.facade.runList({ ...options, ...scanOptions }));
    assert.equal(JSON.parse(output.stdout).terminal_scan.approval_scan, "enabled");
    assert.equal(discoveryReads, previousDiscovery + 1, "detailed List still uses its shared asynchronous discovery snapshot");
    assert.equal(freshReads, previousFresh, "read-only enrichment does not invoke another full enumeration");
  }
  assert.equal(fixture.observationCounts.status, before.status + 2);
  const previousFresh = freshReads;
  await fixture.facade.observeExactTerminal({ options, terminalId: fixture.terminalId });
  assert.ok(freshReads > previousFresh, "exact execution preflight does not reuse a List discovery snapshot");
  assert.equal(fixture.observationCounts.status, before.status + 3, "exact Status/Send preflight still captures fresh input evidence");
  const absent = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
    () => fixture.facade.runList({ ...options, approvalScan: true,
      terminal: fixture.terminalId.replace(/:4242$/u, ":9999") }));
  assert.deepEqual(JSON.parse(absent.stdout).terminals, [], "private exact List cannot select a different process");
  assert.equal(fixture.observationCounts.status, before.status + 3, "missing target does not inspect an unrelated pane");
});

test("default Codex List uses provider activity metadata without treating it as input authority", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-list-provider-activity-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const activity of ["working", "idle"] as const) {
    const fixture = await createCodexRolloutListFixture(path.join(root, activity), "completed", false,
      {}, "human-only", true, false, "› ", { providerActivity: activity });
    const before = { ...fixture.observationCounts }, options = { storeDir: fixture.storeDir };
    const output = await runCliCommandExecution("list", options, { runtimeLog: () => undefined },
      () => fixture.facade.runList(options));
    const row = JSON.parse(output.stdout).terminals[0];
    assert.equal(row.activity_state, activity);
    assert.equal(row.approval_state.scanned, false);
    assert.equal(row.screen_state, "unknown");
    assert.equal(row.available_actions.send, undefined);
    assert.equal(fixture.observationCounts.status, before.status);
    assert.equal(fixture.observationCounts.styledComposer, before.styledComposer);
  }
});

test("Claude List distinguishes missing screen observations from unsafe Composer frames and recovers on refresh", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-list-screen-evidence-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const completeScreen = [
    ...Array.from({ length: 90 }, (_, index) => `Historical output ${index}: ${"x".repeat(80)}`),
    "✻ Brewed for 7m 17s · done 13:15",
    "new task? /clear to save 208.8k tokens",
    "─".repeat(100),
    "❯",
    "─".repeat(100),
    "  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents"
  ].join("\n");
  assert.ok(completeScreen.length > 4000);
  const excerpt = createClaudeTerminalAgentAdapter().inspectScreen({ screen: completeScreen }).screenExcerpt;
  assert.ok(excerpt.length <= 4000 && excerpt.length < completeScreen.length);
  assert.ok(excerpt.includes("\n❯\n"), "real Claude excerpt retains the multiline main Composer at the tail");
  let screen: string | undefined = completeScreen;
  let statusError: Error | undefined;
  const fixture = await createCodexRolloutListFixture(root, "completed", false,
    {}, "human-only", true, false, completeScreen, {
      agent: "claude", agentVersion: "2.1.295", nativeIdentityObservation: "verified_absent",
      statusScreen: () => screen, statusError: () => statusError
    });
  const cases: Array<{ name: string; screen?: string; error?: Error; noApprovalScan?: boolean; reason?: string }> = [
    { name: "scan explicitly disabled", screen: completeScreen, noApprovalScan: true, reason: "screen_not_scanned" },
    { name: "capture fails", error: new Error("terminal capture unavailable"), reason: "screen_unavailable" },
    { name: "capture has no excerpt", reason: "screen_unavailable" },
    { name: "observed incomplete frame", screen: "❯\n", reason: "composer_unrecognized" },
    { name: "observed user draft", screen: completeScreen.replace("\n❯\n", "\n❯ preserve my draft\n"), reason: "composer_not_empty" },
    { name: "fresh complete screen", screen: completeScreen }
  ];
  for (const scenario of cases) {
    screen = scenario.screen;
    statusError = scenario.error;
    const previousStatusCalls = fixture.observationCounts.status;
    const observed = await fixture.facade.observeExactTerminal({
      options: { storeDir: fixture.storeDir, noApprovalScan: scenario.noApprovalScan },
      terminalId: fixture.terminalId
    });
    assert.equal(observed.state, "available", scenario.name);
    if (observed.state !== "available") continue;
    assert.equal(fixture.observationCounts.status - previousStatusCalls,
      scenario.noApprovalScan ? 0 : 1, `${scenario.name}: disabled scanning never captures the pane`);
    const readiness = observed.terminal.physical_send_readiness as Record<string, unknown>;
    const actions = observed.terminal.available_actions as Record<string, any>;
    assert.equal(readiness.ready, scenario.reason === undefined, scenario.name);
    assert.equal(readiness.reason, scenario.reason, scenario.name);
    if (scenario.reason) {
      assert.equal(actions.send, undefined, `${scenario.name}: absent or unsafe evidence cannot authorize physical Send`);
      if (scenario.reason === "screen_not_scanned") assert.match(String(readiness.message), /noApprovalScan|no-approval-scan/u);
      if (scenario.reason === "screen_unavailable") assert.match(String(readiness.message), /Status/u);
    } else {
      assert.equal(actions.send?.scope, "terminal_user_explicit", "refresh restores the same pane's physical Send entry");
      assert.equal(actions.send?.arguments?.selector, fixture.terminalId);
      assert.equal(typeof actions.send?.arguments?.expected_terminal_token, "string");
    }
  }
});

test("Claude List shares lifecycle and managed monitor admission while retaining explicit physical Send", async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "akk-claude-list-admission-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const workspace = path.join(root, "completed");
  const configDir = path.join(root, ".claude");
  const sessionId = "019f0000-0000-7000-8000-000000000777";
  const directory = path.join(configDir, "projects", workspace.replace(/[^A-Za-z0-9]/gu, "-"));
  fs.mkdirSync(directory, { recursive: true });
  const transcript = path.join(directory, `${sessionId}.jsonl`);
  const history = JSON.stringify({ type: "user", uuid: "historical-input", parentUuid: null,
    sessionId, cwd: workspace, message: { role: "user", content: "Historical task" } }) + "\n";
  fs.writeFileSync(transcript, history, { mode: 0o600 });
  const row: ClaudeAgentRow = { pid: 4242, kind: "interactive", sessionId, cwd: workspace,
    configDir, startedAt: Date.parse("2026-10-11T01:00:00Z"), status: "idle" };
  let rows: readonly ClaudeAgentRow[] = [row];
  const screen = ["✻ Brewed for 7m 17s · done 13:15", "─".repeat(80), "❯", "─".repeat(80),
    "⏵⏵ bypass permissions on (shift+tab to cycle) · ← for agents"].join("\n");
  const fixture = await createCodexRolloutListFixture(root, "completed", false, {}, "human-only", true,
    false, screen, { agent: "claude", agentVersion: "2.1.295", claudeReader: () => rows });
  const nativeId = createClaudeNativeConversationId({ configDir, sessionId, pid: 4242,
    processStart: "Sun Oct 11 01:00:00 2026" });
  const scenarios: Array<{ name: string; status?: string; missing?: boolean; partial?: boolean; legacyKind?: boolean;
    mode?: number; newThread: boolean; managedSend: boolean }> = [
    { name: "idle reader and private transcript", status: "idle", newThread: true, managedSend: true },
    { name: "reader busy despite idle-looking screen", status: "working", newThread: false, managedSend: false },
    { name: "reader row temporarily absent", missing: true, newThread: false, managedSend: false },
    { name: "legacy reader omits kind", legacyKind: true, status: "idle", newThread: false, managedSend: true },
    { name: "partial transcript boundary", partial: true, status: "idle", newThread: true, managedSend: false },
    ...(process.platform === "win32" ? [] : [{ name: "non-private transcript", mode: 0o644, status: "idle", newThread: true, managedSend: false }]),
    { name: "reader and transcript recovered", status: "idle", newThread: true, managedSend: true }
  ];
  for (const scenario of scenarios) {
    rows = scenario.missing ? [] : [{ ...row, status: scenario.status, ...(scenario.legacyKind ? { kind: undefined } : {}) }];
    fs.chmodSync(transcript, scenario.mode ?? 0o600);
    fs.writeFileSync(transcript, scenario.partial ? history.trimEnd() : history);
    const observed = await fixture.facade.observeExactTerminal({ options: { storeDir: fixture.storeDir }, terminalId: fixture.terminalId });
    assert.equal(observed.state, "available", scenario.name);
    if (observed.state !== "available") continue;
    assert.equal(Boolean((observed.terminal.available_actions as Record<string, unknown>).new_thread), scenario.newThread, scenario.name);
    const native = withClaudeSendRouteProjection({ source: "claude_cli", agent: "claude", id: nativeId,
      capabilities: { send: true }, available_actions: { send: true } },
      [withClaudeManagedSendAuthority(observed.rawTerminal, observed.terminal, true)]);
    assert.equal((native.capabilities as Record<string, unknown>).send, scenario.managedSend,
      `${scenario.name}: ${String(native.send_blocked_reason ?? "ready")}`);
    assert.equal(Boolean((native.available_actions as Record<string, unknown>).send), scenario.managedSend, scenario.name);
    const physical = (observed.terminal.available_actions as Record<string, any>).send;
    assert.equal(physical?.scope, "terminal_user_explicit", `${scenario.name}: user-selected physical input remains independent`);
    assert.equal(physical?.arguments?.selector, fixture.terminalId);
  }
});

async function createCodexRolloutListFixture(
  root: string,
  outcome: "pending" | "completed" | "aborted" | "malformed" | "partial",
  includeBrokenSibling = false,
  storeOverrides: Partial<TerminalListStoreObservationPorts> = {},
  rootUserRowOrder: "human-only" | "synthetic-first" | "human-first" =
    "human-only",
  canonicalTerminal = false,
  nativeIdentityHasRollout = true,
  composerScreen = "› ",
  fixtureOptions: {
    agent?: "codex" | "claude";
    physicalIncarnationUnavailable?: boolean;
    ambiguousOpenRoots?: boolean;
    nestedCodexDescendant?: boolean;
    rejectedPreferredSessionId?: string;
    screenActivityState?: "working" | "idle" | "unknown";
    agentVersion?: string;
    nativeIdentityObservation?: "resolved" | "verified_absent";
    modelControlResidual?: "popup" | "bare" | "surface" | "unsafe";
    claudeReader?: () => readonly ClaudeIdentityRow[];
    claudeDiscoveryReader?: () => Promise<readonly ClaudeIdentityRow[]>;
    claudeWindowRole?: (_options: unknown, pid: number) => ClaudeBackgroundView | undefined;
    statusScreen?: () => string | undefined;
    statusError?: () => Error | undefined;
    providerActivity?: "idle" | "working";
    processConfidence?: "low" | "medium" | "high";
  } = {}
) {
  const agent = fixtureOptions.agent ?? "codex";
  const nativeThreadId = "019f0000-0000-7000-8000-000000000777";
  const nativeTurnId = "019f0000-0000-7000-8000-000000000778";
  const workspace = path.join(
    root,
    rootUserRowOrder === "human-only"
      ? outcome
      : `${outcome}-${rootUserRowOrder}`
  );
  const rolloutPath = path.join(workspace, "rollout.jsonl");
  fs.mkdirSync(workspace, { recursive: true });
  const humanRootUserRow = {
    timestamp: "2026-08-21T01:00:01.010Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{ type: "input_text", text: "Human-started durable task" }],
      internal_chat_message_metadata_passthrough: {
        turn_id: nativeTurnId
      }
    }
  };
  const syntheticContextRow = {
    timestamp: rootUserRowOrder === "synthetic-first"
      ? "2026-08-21T01:00:01.009Z"
      : "2026-08-21T01:00:01.012Z",
    type: "response_item",
    payload: {
      type: "message",
      role: "user",
      content: [{
        type: "input_text",
        text: `<environment_context>\n  <cwd>${workspace}</cwd>\n</environment_context>`
      }],
      internal_chat_message_metadata_passthrough: {
        turn_id: nativeTurnId
      }
    }
  };
  const humanUserMessageEvent = {
    timestamp: "2026-08-21T01:00:01.011Z",
    type: "event_msg",
    payload: { type: "user_message", message: "Human-started durable task" }
  };
  const rootTaskRecords = rootUserRowOrder === "human-only"
    ? [humanRootUserRow, humanUserMessageEvent]
    : rootUserRowOrder === "synthetic-first"
      ? [syntheticContextRow, humanRootUserRow, humanUserMessageEvent]
      : [humanRootUserRow, humanUserMessageEvent, syntheticContextRow];
  const records: unknown[] = [
    {
      timestamp: "2026-08-21T01:00:00.000Z",
      type: "session_meta",
      payload: {
        id: nativeThreadId,
        timestamp: "2026-08-21T01:00:00.000Z",
        cwd: workspace,
        originator: "codex-tui",
        source: "cli",
        cli_version: fixtureOptions.agentVersion ?? "0.150.1"
      }
    },
    {
      timestamp: "2026-08-21T01:00:01.000Z",
      type: "event_msg",
      payload: { type: "task_started", turn_id: nativeTurnId }
    },
    ...rootTaskRecords
  ];
  if (outcome === "completed" || outcome === "aborted") {
    records.push({
      timestamp: "2026-08-21T01:00:02.000Z",
      type: "event_msg",
      payload: {
        type: outcome === "completed" ? "task_complete" : "turn_aborted",
        turn_id: nativeTurnId,
        ...(outcome === "completed"
          ? { last_agent_message: "Done" }
          : { reason: "Interrupted" })
      }
    });
  }
  fs.writeFileSync(
    rolloutPath,
    `${records.map((record) => JSON.stringify(record)).join("\n")}\n` +
      (outcome === "malformed"
        ? "{not-valid-json}\n"
        : outcome === "partial"
          ? "{\"timestamp\":"
          : ""),
    { mode: 0o600 }
  );
  const stat = fs.statSync(rolloutPath);
  const date = new Date("2026-10-11T01:00:00Z");
  const processBirth = agent === "claude" ? date.toString().replace(/^(\w+) (\w+) (\d+) (\d+) (\d+:\d+:\d+).*$/u, "$1 $2 $3 $5 $4") : "fixture-process-birth";
  const processUuid = `codex-pid:4242:birth:${processBirth}`;
  const rolloutIdentity = {
    fd: "12r",
    device: String(stat.dev),
    inode: String(stat.ino),
    path: rolloutPath
  };
  const openRootIdentities = nativeIdentityHasRollout
    ? [{
        sessionId: nativeThreadId,
        processUuid,
        processBirth,
        rollout: rolloutIdentity,
        evidence: "codex_open_root_rollout" as const
      },
      ...(fixtureOptions.ambiguousOpenRoots
        ? [{
            sessionId: "019f0000-0000-7000-8000-000000000779",
            processUuid,
            processBirth,
            rollout: {
              ...rolloutIdentity,
              fd: "13r",
              inode: `${stat.ino}-stale`,
              path: path.join(workspace, "stale-rollout.jsonl")
            },
            evidence: "codex_open_root_rollout" as const
          }]
        : [])]
    : [];
  const inventoryAuthority = {
    schema: "agent-knock-knock/codex-open-root-rollout-inventory" as const,
    version: 1 as const,
    pid: 4242,
    processUuid,
    processBirth,
    roots: openRootIdentities
  };
  const codexOpenRootRolloutInventory = {
    ...inventoryAuthority,
    status: fixtureOptions.ambiguousOpenRoots
      ? "unbound" as const
      : nativeIdentityHasRollout
        ? "resolved" as const
        : "verified_absent" as const,
    ...(fixtureOptions.ambiguousOpenRoots
      ? { reason: "multiple_open_root_rollouts" as const }
      : {}),
    inventoryFingerprint: createHash("sha256")
      .update(JSON.stringify(inventoryAuthority))
      .digest("hex")
  };
  const terminalControl = {
    kind: "tmux" as const,
    target: "durable:0.0",
    socketPath: path.join(workspace, "tmux.sock"),
    session: "durable",
    window: 0,
    pane: 0,
    panePid: 9000,
    currentCommand: agent,
    currentPath: workspace,
    capabilities: ["screen_status" as const, "send_keys" as const]
  };
  if (canonicalTerminal) {
    const endpointKey = `socket:${terminalControl.socketPath}`;
    createTerminalEndpointRef({
      identity: {
        providerKind: "tmux",
        endpointKey,
        resourceKey: "pane-id:%42"
      },
      route: {
        routeKey: tmuxTerminalRouteKey(
          endpointKey,
          terminalControl.target,
          terminalControl.socketPath
        ),
        label: terminalControl.target,
        currentCommand: terminalControl.currentCommand,
        currentPath: terminalControl.currentPath
      },
      processAnchorPid: terminalControl.panePid,
      capabilities: terminalControl.capabilities,
      providerRef: terminalControl
    });
  }
  const terminalId = `terminal:v2:tmux:${agent}:durable:0.0:4242`;
  const session = {
    pid: 4242,
    ppid: 9000,
    command: agent,
    cwd: workspace,
    elapsed: "00:30",
    agent,
    kind: agent === "claude" ? "claude_cli" : "codex_cli",
    confidence: fixtureOptions.processConfidence ?? "high" as const,
    reason: "fixture",
    terminalControl
  };
  const brokenSession = {
    ...session,
    pid: 4241,
    ppid: 9001,
    terminalControl: {
      ...terminalControl,
      target: "durable:0.1",
      pane: 1,
      panePid: 9001
    }
  };
  const nestedSession = {
    ...session,
    pid: 4243,
    ppid: 9100,
    command: "codex nested helper"
  };
  const processSnapshots = fixtureOptions.nestedCodexDescendant
    ? [
        session,
        { pid: 9100, ppid: session.pid, command: "nested tool shell" },
        nestedSession
      ]
    : [];
  const observationCounts = {
    status: 0,
    nativeIdentity: 0,
    openRootInventory: 0,
    agentVersion: 0,
    lifecycleCapability: 0,
    nativeInspectionCapability: 0,
    modelControlCapability: 0,
    styledComposer: 0,
    physicalProcessIncarnation: 0,
    modelControlResidual: 0
  };
  const codexAdapter = agent === "claude" ? createClaudeTerminalAgentAdapter() : createCodexTerminalAgentAdapter();
  const registry = new TerminalAgentAdapterRegistry([{
    ...codexAdapter,
    probeThreadLifecycle: (agentVersion) => {
      observationCounts.lifecycleCapability += 1;
      return codexAdapter.probeThreadLifecycle!(agentVersion);
    },
    probeNativeInspection: (agentVersion) => {
      observationCounts.nativeInspectionCapability += 1;
      return codexAdapter.probeNativeInspection!(agentVersion);
    },
    probeModelControl: (agentVersion) => {
      observationCounts.modelControlCapability += 1;
      return codexAdapter.probeModelControl!(agentVersion);
    }
  }]);
  const provider = {
    discoveryActivity: () => fixtureOptions.providerActivity,
    diagnostics: async () => ({}),
    endpoint: (value: unknown) =>
      terminalEndpointFromControlRef(value as TerminalControlRef),
    resolve: async (value: unknown) => value,
    capture: async () => {
      observationCounts.styledComposer += 1;
      return composerScreen;
    }
  };
  const bridge = {
    terminalProvider: provider,
    registry,
    listProcesses: async () => includeBrokenSibling
      ? [brokenSession, session]
      : fixtureOptions.nestedCodexDescendant
        ? [nestedSession, session]
        : [session],
    terminalConversationId: (value: { pid: number }) => value.pid === 4241
      ? `terminal:v2:tmux:${agent}:durable:0.1:4241`
      : `terminal:v2:tmux:${agent}:durable:0.0:${value.pid}`,
    status: async () => {
      observationCounts.status += 1;
      const statusError = fixtureOptions.statusError?.();
      if (statusError) throw statusError;
      const screen = fixtureOptions.statusScreen ? fixtureOptions.statusScreen() : composerScreen;
      return {
        approval_state: {
          scanned: true,
          blocked: false,
          approvable: false,
          reason: "no approval prompt"
        },
        activity_state: fixtureOptions.screenActivityState ?? "idle",
        activity_reason: fixtureOptions.screenActivityState === "working"
          ? "working fixture screen"
          : fixtureOptions.screenActivityState === "unknown"
            ? "historical viewport does not prove current terminal activity"
            : "idle-looking fixture screen",
        screen: { excerpt: screen === undefined ? undefined : fixtureOptions.statusScreen
          ? codexAdapter.inspectScreen({ screen }).screenExcerpt : screen }
      };
    },
    inspectModelControlResidual: async () => {
      observationCounts.modelControlResidual += 1;
      return fixtureOptions.modelControlResidual === "popup"
        ? {
            state: "recoverable" as const,
            kind: "profiled_command_popup" as const,
            fingerprint: "a".repeat(64),
            terminalControl
          }
        : fixtureOptions.modelControlResidual === "bare"
          ? {
              state: "recoverable" as const,
              kind: "bare_command" as const,
              fingerprint: "b".repeat(64),
              terminalControl
            }
          : fixtureOptions.modelControlResidual === "surface"
            ? {
                state: "recoverable" as const,
                kind: "model_surface" as const,
                fingerprint: "c".repeat(64),
                terminalControl
              }
          : {
              state: "unsafe" as const,
              reason: "not an exact model-control residual",
              terminalControl
            };
    }
  };
  const unusedGate = deferredGate();
  unusedGate.release();
  const base = facadeDependencies("A", [], unusedGate, unusedGate);
  const claudeHome = path.join(root, ".claude");
  if (agent === "claude") {
    const project = path.join(claudeHome, "projects", workspace.replace(/[^A-Za-z0-9]/gu, "-"));
    fs.mkdirSync(project, { recursive: true });
    const transcript = path.join(project, `${nativeThreadId}.jsonl`);
    if (!fs.existsSync(transcript)) fs.writeFileSync(transcript, "", { mode: 0o600 });
  }
  const claudeReader = fixtureOptions.claudeReader ?? (agent === "claude" ? () => [{
    pid: 4242, kind: "interactive", sessionId: nativeThreadId, startedAt: date.getTime(),
    status: "idle", cwd: workspace, configDir: fs.realpathSync(claudeHome)
  }] : undefined);
  const rememberedExpectedTerminalSelectors: Array<string | undefined> = [];
  const dependencies: TerminalListCliDependencies = {
    ...base,
    discovery: {
      ...(claudeReader ? { loadClaudeAgentRows: claudeReader } : {}),
      ...(fixtureOptions.claudeDiscoveryReader ? { loadClaudeAgentRowsForDiscovery: fixtureOptions.claudeDiscoveryReader } : {}),
      ...(fixtureOptions.claudeWindowRole ? { observeClaudeWindowRole: fixtureOptions.claudeWindowRole } : {}),
      createRuntimeTerminalAgentRegistry: () => registry,
      createTerminalControlProvider: () => provider,
      createTerminalAgentBridge: () => bridge,
      createTerminalProcessSource: () => ({
        listProcessSnapshots: async () => processSnapshots
      }),
      agentVersionForRunningProcess: () => {
        observationCounts.agentVersion += 1;
        return fixtureOptions.agentVersion ?? "0.150.1";
      },
      codexLatentClearResumeObservation: () => undefined,
      codexManagedIdentityResolutionContext: () => ({
        companions: { primary: undefined, additional: [] },
        preferredSessionId: fixtureOptions.rejectedPreferredSessionId
      }),
      codexProcessIncarnationForPid: () => ({
        processUuid,
        processBirth,
        evidence: "codex_process_birth"
      }),
      processIncarnationForPid: (pid: number) => {
        observationCounts.physicalProcessIncarnation += 1;
        if (fixtureOptions.physicalIncarnationUnavailable) throw new Error("Process birth probe unavailable");
        return {
          processUuid: `process-pid:${pid}:birth:${processBirth}`,
          processBirth,
          evidence: "process_birth"
        };
      },
      inspectCodexOpenRootRolloutInventory: async () => {
        observationCounts.openRootInventory += 1;
        return codexOpenRootRolloutInventory;
      },
      nativeInspectionComposerEmpty: () =>
        fixtureOptions.modelControlResidual === undefined,
      observeCurrentNativeAgentSessionIdentity: async (
        request: NativeIdentityResolutionRequest
      ) => {
        observationCounts.nativeIdentity += 1;
        if (fixtureOptions.claudeReader) {
          const identity = new TerminalDispatchExecutionService(undefined, {
            native: { claudeRows: () => { throw new Error("List must reuse its validated reader snapshot"); } }
          } as unknown as TerminalDispatchExecutionPorts);
          return identity.observeCurrentNativeIdentity(request);
        }
        if (request.pid === 4241) {
          throw new Error("broken sibling identity probe");
        }
        if (fixtureOptions.nativeIdentityObservation === "verified_absent") {
          return {
            status: "verified_absent" as const,
            evidence: "native_identity_resolver_verified_absent"
          };
        }
        if (fixtureOptions.ambiguousOpenRoots) {
          throw new Error(
            `Codex process ${request.pid} has 2 open root rollout files; ` +
            "the foreground native session is ambiguous"
          );
        }
        if (
          request.preferredSessionId &&
          request.preferredSessionId ===
            fixtureOptions.rejectedPreferredSessionId
        ) {
          throw new Error(
            `Codex process ${request.pid} has an unexpected open root ` +
            "rollout outside the preferred and exact companion identities"
          );
        }
        return {
          status: "resolved",
          identity: {
            sessionId: nativeThreadId,
            ...(agent === "claude" ? { processStartedAt: date.getTime() } : {}),
            processUuid,
            ...(agent === "claude" ? {} : { processBirth }),
            ...(nativeIdentityHasRollout
              ? {
                  rollout: rolloutIdentity
                }
              : {}),
            evidence: agent === "claude" ? "claude_agents_exact_pid" : "codex_rollout_fd+process_birth"
          }
        };
      }
    } as unknown as TerminalListDiscoveryPorts,
    store: {
      ...base.store,
      callbackRetryDisposition: () => ({ state: "not_retryable" }),
      codexLingeringBeforeIdentityMatchesSession: () => false,
      isActiveStatus: (status: string) =>
        ["waiting_for_agent", "idle", "stalled"].includes(status),
      isDiscoverableTmuxConversation: () => true,
      isVerifiedDeadTerminalAgentProcess: () => false,
      loadTerminalBridgeDispatchLedger: () => undefined,
      loadTerminalDispatchLedgerOwner: () => undefined,
      managedSessionStoreDirForConversation: () => undefined,
      managedTurnsForSession: () => [],
      matchesConfiguredWorkspace: () => true,
      orphanedTerminalDispatchForRecovery: () => undefined,
      storeDirFromOptions: () => path.join(workspace, "store"),
      summarizeConversation: (conversation: Conversation) =>
        summarizeTerminalConversation(conversation, {
          callbackRetryDisposition: () => ({ state: "not_retryable" }),
          textSummary: (value) => String(value)
        }),
      terminalBridgeEnabled: () => false,
      terminalBridgeSubmission: () => undefined,
      terminalControlFromTakeover: (value: unknown) =>
        typeof value === "object" && value !== null
          ? (value as { terminal_control?: TerminalControlRef })
              .terminal_control
          : undefined,
      terminalDispatchRecordMatchesControl: () => false,
      ...storeOverrides
    } as unknown as TerminalListStoreObservationPorts,
    authority: {
      activeTurnHandoffDecisionToken: () => "unused",
      assertManagedTerminalDispatchOwner: () => {},
      observeDeferredCodexAuthority: () => undefined,
      observedHandoffTargetResolution: () => ({
        status: "blocked",
        reason: "unused"
      })
    } as TerminalListAuthorityPorts,
    policy: {
      ...base.policy,
      rememberOriginalExpectedTerminalSelector: (_options, selector) => {
        rememberedExpectedTerminalSelectors.push(selector);
      }
    }
  };
  const facade = terminalListCliAdapter.createTerminalListCliFacade(dependencies);
  const storeDir = path.join(workspace, "store");
  const scan = await facade.buildTerminalListGroup({
    options: { storeDir }
  });
  return {
    facade,
    scan,
    storeDir,
    terminalId,
    terminalControl,
    workspace,
    nativeThreadId,
    processUuid,
    processBirth,
    rolloutPath,
    nativeTurnId,
    observationCounts,
    rememberedExpectedTerminalSelectors
  };
}
