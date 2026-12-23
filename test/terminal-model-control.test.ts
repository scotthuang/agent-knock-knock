import assert from "node:assert/strict";
import test from "node:test";
import { exactDispatchKeys } from "../src/terminal-model-control-input.js";

import {
  classifyTerminalModelControlSurface,
  discoverTerminalModelOptions,
  inspectTerminalModelControlResidual,
  observeTerminalModelControl,
  parseCodexNativeModelCatalog,
  planTerminalModelControl,
  probeTerminalModelControl,
  repairTerminalModelControlResidual,
  switchTerminalModel,
  type TerminalModelControlPorts,
  type TerminalModelReasoningEffort,
  terminalModelCatalogFingerprint
} from "../src/terminal-model-control.js";

import { modelControlSelectModelKeys, observeCodexIdleModel } from "../src/terminal-model-control-surface.js";

const CODEX_PLAN = planTerminalModelControl(
  probeTerminalModelControl("codex", "0.154.0")
);
const CODEX_01551_PLAN = planTerminalModelControl(
  probeTerminalModelControl("codex", "0.155.1")
);
const CODEX_01580_PLAN = planTerminalModelControl(
  probeTerminalModelControl("codex", "0.158.0")
);
const CLAUDE_PLAN = planTerminalModelControl(
  probeTerminalModelControl("claude", "2.1.266")
);

test("model control retains Codex profiles and permits structurally verified Claude compatibility", () => {
  assert.deepEqual(
    {
      status: probeTerminalModelControl("codex", "0.155.1").status,
      scope: probeTerminalModelControl("codex", "0.155.1").scope
    },
    { status: "supported", scope: "current_and_new_sessions" }
  );
  assert.notEqual(
    CODEX_01551_PLAN.behaviorProfile,
    CODEX_PLAN.behaviorProfile,
    "each verified Codex version keeps an exact behavior profile"
  );
  assert.deepEqual(
    {
      status: probeTerminalModelControl("codex", "0.154.0").status,
      scope: probeTerminalModelControl("codex", "0.154.0").scope
    },
    { status: "supported", scope: "current_and_new_sessions" }
  );
  assert.deepEqual(
    {
      status: probeTerminalModelControl("claude", "2.1.266").status,
      scope: probeTerminalModelControl("claude", "2.1.266").scope
    },
    { status: "supported", scope: "current_session" }
  );
  assert.equal(probeTerminalModelControl("codex", "0.154.1").status, "unsupported");
  assert.equal(probeTerminalModelControl("codex", "0.155.0").status, "unsupported");
  assert.equal(probeTerminalModelControl("codex", "0.155.2").status, "unsupported");
  assert.equal(probeTerminalModelControl("codex", "0.159.1").status, "unsupported");
  assert.equal(probeTerminalModelControl("codex", "0.160.1").status, "unsupported");
  assert.equal(probeTerminalModelControl("claude", "2.1.267").status, "supported");
  assert.throws(
    () => planTerminalModelControl(
      probeTerminalModelControl("codex", undefined)
    ),
    /could not be verified/u
  );
});

test("Codex 0.155.1 model options and set-model use its exact profile", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high"
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex",
    agentVersion: "0.155.1",
    plan: CODEX_01551_PLAN,
    terminalControl: "control",
    ports: native.ports
  });

  assert.equal(offer.catalog.agentVersion, "0.155.1");
  assert.equal(
    offer.catalog.behaviorProfile,
    CODEX_01551_PLAN.behaviorProfile
  );
  assert.equal(offer.catalog.current.model, "gpt-5.2");

  const result = await switchTerminalModel({
    agent: "codex",
    agentVersion: "0.155.1",
    plan: CODEX_01551_PLAN,
    terminalControl: "control",
    ports: native.ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "high" }
  });
  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.effective, {
    model: "gpt-6-astra",
    reasoningEffort: "high"
  });
  assert.deepEqual(result.newSessionDefaults, result.effective);
  assert.equal(result.defaultsChanged, true);
  assert.equal(native.phase, "idle");
});

test("Codex 0.159.2 official model catalog keeps GPT-6.1 Sol and the shifted native selection indices", () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", "0.159.2"));
  const observed = observeTerminalModelControl(plan, [
    "  Select Model and Effort", "", "",
    "  1. GPT-6.1-Sol (default)  Latest workhorse model for coding and everyday work.",
    "  2. GPT-6-Astra            Frontier intelligence for the most demanding work.",
    "  3. GPT-6-Sol              Previous generation workhorse model.",
    "  4. GPT-6-Luna             Fast and affordable model for easier tasks.",
    "  5. GPT-5.6-Sol            Older generation workhorse model.",
    "  6. GPT-5.6-Terra          Older balanced model for straightforward work.",
    "  7. GPT-5.6-Luna           Older fast and efficient model.",
    "› 8. GPT-5.5 (current)      Legacy coding model.", "", "  enter select · esc back"
  ].join("\n"));
  assert.equal(observed.state, "codex_model_picker");
  if (observed.state !== "codex_model_picker") return;
  assert.equal(observed.rows[0]?.id, "gpt-6.1-sol");
  assert.equal(observed.rows[0]?.presetDefault, true);
  assert.equal(observed.rows[2]?.id, "gpt-6-sol");
  assert.equal(observed.rows[7]?.id, "gpt-5.5");
  assert.equal(observed.selectedIndex, 7);
});

test("0.177.3 identifies Astra in the new catalog without guessing hidden rows or the current model", () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", "0.177.3"));
  const screen = [
    "  Select Model and Effort", "",
    "  1. GPT-6.3-Astra          New model.",
    "  2. GPT-6.2-Sol            Fast model.",
    "  3. GPT-6.2-Astra          Previous model.",
    "  4. GPT-6.1 Terra          Vision model.",
    "› 5. GPT-6.1-Sol (current)  Current session.",
    "  6. GPT-6-Astra            Previous model.",
    "  7. GPT-6-Sol              Legacy model.",
    "  8. GPT-6-Luna             Smaller model.",
    "↓", "  enter select · esc back"
  ].join("\n");
  const picker = observeTerminalModelControl(plan, screen);
  assert.equal(picker.state, "codex_model_picker");
  if (picker.state !== "codex_model_picker") return;
  assert.equal(picker.currentModel, "gpt-6.1-sol");
  assert.deepEqual(modelControlSelectModelKeys(picker, "gpt-6.3-astra"), ["Up", "Up", "Up", "Up", "C-m"]);
  assert.throws(() => modelControlSelectModelKeys(picker, "gpt-5.5"), /absent/);
  const rule = "─".repeat(80);
  const ready = [rule, "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m", rule,
    "  GPT-6.3-Astra low · /repo", "  ← for agents · ? for shortcuts"].join("\n");
  assert.deepEqual(observeCodexIdleModel(ready, plan), {
    model: "gpt-6.3-astra", reasoningEffort: "low", planMode: false
  });
});

test("0.180.0 maps spaced TUI labels to native slugs only in a verified frame", () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", "0.180.0"));
  const screen = [
    "  Select Model and Effort", "",
    "› 1. GPT-6.3 Astra (current)  Current session.",
    "  2. GPT-6.2 Sol              Fast model.",
    "  3. GPT-6.2 Astra            Previous model.",
    "  4. GPT-6.1 Terra            Vision model.",
    "  5. GPT-6.1 Sol              Previous model.",
    "  6. GPT-6 Astra              Older model.",
    "  7. GPT-6 Sol                Legacy model.",
    "  8. GPT-6 Luna               Smaller model.",
    "↓", "  enter select · esc back"
  ].join("\n");
  const picker = observeTerminalModelControl(plan, screen);
  assert.equal(picker.state, "codex_model_picker");
  if (picker.state !== "codex_model_picker") return;
  assert.equal(picker.currentModel, "gpt-6.3-astra");
  assert.deepEqual(modelControlSelectModelKeys(picker, "gpt-6.2-sol"), ["Down", "C-m"]);
  assert.throws(() => modelControlSelectModelKeys(picker, "gpt-5.6-terra"), /absent/);
  for (const other of ["GPT-6.2 Sol Preview", "GPT-6.2 Other", "GPT-6.3-Astra"]) {
    assert.equal(observeTerminalModelControl(plan, screen.replace("GPT-6.2 Sol", other)).state, "ambiguous");
  }
  const older = planTerminalModelControl(probeTerminalModelControl("codex", "0.177.3"));
  assert.equal(observeTerminalModelControl(older, screen).state, "ambiguous");
  const effort = ["  Select Reasoning Level for GPT-6.3 Astra", "",
    "› 1. Low (default) (current)  Fast", "  2. Medium                   Balanced",
    "  3. High                     Complex", "  4. Extra high               Deep",
    "  5. Persistent               Long tasks", "  6. More reasoning…          More",
    "  enter default · s session · esc back"].join("\n");
  const observed = observeTerminalModelControl(plan, effort);
  assert.equal(observed.state, "codex_reasoning_picker");
  if (observed.state === "codex_reasoning_picker") assert.equal(observed.model, "gpt-6.3-astra");
  const rule = "─".repeat(80);
  const ready = [rule, "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m", rule,
    "  GPT-6.1 Sol low · /repo", "  ← for agents · ? for shortcuts"].join("\n");
  assert.deepEqual(observeCodexIdleModel(ready, plan), {
    model: "gpt-6.1-sol", reasoningEffort: "low", planMode: false
  });
  assert.equal(observeCodexIdleModel(ready.replace("GPT-6.1 Sol", "GPT-6.1 Other"), plan), undefined);
});

test("0.165 native Terra display label keeps exact slug and dynamic model positions", () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", "0.165.0"));
  for (const labels of [
    ["GPT-6.1-Sol", "GPT-6-Astra", "GPT-6.1 Terra"],
    ["GPT-6.1-Sol", "GPT-6.1 Terra", "GPT-6-Astra"]
  ]) {
    const screen = ["  Select Model and Effort", "",
      ...labels.map((label, index) => `${index === 0 ? "›" : " "} ${index + 1}. ${label}${index === 0 ? " (current)" : ""}  Model description.`),
      "", "  enter select · esc back"].join("\n");
    const observed = observeTerminalModelControl(plan, screen);
    assert.equal(observed.state, "codex_model_picker");
    if (observed.state !== "codex_model_picker") return;
    const index = labels.indexOf("GPT-6.1 Terra");
    assert.equal(observed.rows[index]?.id, "gpt-6.1-terra");
    assert.deepEqual(modelControlSelectModelKeys(observed, "gpt-6.1-terra"),
      [...Array.from({ length: index }, () => "Down"), "C-m"]);
    for (const changed of [
      screen.replace("GPT-6.1 Terra", "GPT-6.1 Terra Preview"),
      screen.replace("GPT-6.1 Terra", "GPT-6.1 Sol"),
      screen.replace("GPT-6.1 Terra", "GPT-6.1-Sol")
    ]) assert.equal(observeTerminalModelControl(plan, changed).state, "ambiguous");
  }
  const effort = ["  Select Reasoning Level for GPT-6.1 Terra", "",
    "› 1. Low (default)    Fast responses with lighter reasoning",
    "  2. Medium           Balances speed and reasoning depth for everyday tasks",
    "  3. High             Greater reasoning depth for complex problems",
    "  4. Extra high       Extra high reasoning depth for complex problems",
    "  5. More reasoning…  Max and Ultra consume usage limits faster", "",
    "  enter default · s session · esc back"].join("\n");
  const observed = observeTerminalModelControl(plan, effort);
  assert.equal(observed.state, "codex_reasoning_picker");
  if (observed.state === "codex_reasoning_picker") assert.equal(observed.model, "gpt-6.1-terra");
  const ready = "\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m\n\n" +
    "  GPT-6.1 Terra low · /repo\n  ← for agents · ? for shortcuts";
  assert.deepEqual(observeCodexIdleModel(ready, plan), {
    model: "gpt-6.1-terra", reasoningEffort: "low", planMode: false
  });
  assert.equal(observeCodexIdleModel(ready.replace("GPT-6.1 Terra", "GPT-6.1 Sol"), plan), undefined);
});

for (const version of ["0.162.1", "0.164.0", "0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.173.0", "0.175.0", "0.177.3", "0.180.0"]) test(`${version} model catalog without default badges retains current model and exact footer`, () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", version));
  const screen = [
    "  Select Model and Effort", "",
    "  1. GPT-6.1-Sol        Workhorse model.",
    "› 2. GPT-6-Astra (current)  Advanced model.", "",
    "  enter select · esc back"
  ].join("\n");
  const observed = observeTerminalModelControl(plan, screen);
  assert.equal(observed.state, "codex_model_picker");
  if (observed.state !== "codex_model_picker") return;
  assert.equal(observed.currentModel, "gpt-6-astra");
  assert.equal(observed.rows.some((row) => row.presetDefault), false,
    "absent default badges cannot manufacture a persisted default");
  for (const changed of [
    screen.replace("(current)", ""),
    screen.replace("GPT-6.1-Sol", "GPT-6.1-Sol (current)"),
    screen.replace("enter select · esc back", "enter apply everywhere · esc back")
  ]) assert.equal(observeTerminalModelControl(plan, changed).state, "ambiguous");
});

for (const version of ["0.158.0", "0.159.0", "0.159.2", "0.159.3", "0.160.0", "0.162.1", "0.164.0", "0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.173.0", "0.175.0", "0.177.3", "0.180.0"]) {
  test(`Codex ${version} native display names and compact scope footers retain canonical model ids`, async () => {
    const native = new FakeModelTerminal("codex", {
      currentModel: "gpt-5.2", currentEffort: "high",
      defaultModel: "gpt-5.2", defaultEffort: "high", codexFullscreen: true
    });
    const offer = await discoverTerminalModelOptions({
      agent: "codex", agentVersion: version, plan: planTerminalModelControl(probeTerminalModelControl("codex", version)),
      terminalControl: "control", ports: native.ports
    });
    assert.equal(offer.catalog.current.model, "gpt-5.2");
    assert.equal(offer.catalog.models[0]?.id, "gpt-6-astra");
    const switched = await switchTerminalModel({
      agent: "codex", agentVersion: version, plan: planTerminalModelControl(probeTerminalModelControl("codex", version)),
      terminalControl: "control", ports: native.ports,
      expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
      request: { model: "gpt-6-astra", reasoningEffort: "ultra" }
    });
    assert.equal(switched.outcome, "changed");
    assert.deepEqual(switched.effective, { model: "gpt-6-astra", reasoningEffort: "ultra" });
    assert.equal(native.defaultEffort, "high", "Ultra remains conversation-only reasoning");
    assert.equal(native.phase, "idle");
    assert.ok(native.sentKeys.every((keys) => keys.length === 1));
  });
}

for (const version of ["0.158.0", "0.159.0", "0.159.2", "0.159.3", "0.160.0", "0.162.1", "0.164.0", "0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.173.0", "0.175.0", "0.177.3", "0.180.0"]) {
  test(`Codex ${version} picker parser refuses changed or contradictory footer scope`, () => {
    const advanced = [
      "  Advanced Reasoning", "  ⚠ Consumes usage limits faster", "",
      "  1. Max  For difficult problems when quality matters more than speed · higher usage",
      "› 2. Ultra (current)  For demanding work using multiple agents · highest usage", "",
      "  enter apply · s session · esc back"
    ].join("\n");
    assert.equal(observeTerminalModelControl(planTerminalModelControl(probeTerminalModelControl("codex", version)), advanced).state,
      "codex_advanced_reasoning_picker");
    assert.equal(observeTerminalModelControl(CODEX_PLAN, advanced).state, "ambiguous");
    assert.equal(observeTerminalModelControl(planTerminalModelControl(probeTerminalModelControl("codex", version)),
      advanced.replace("enter apply", "enter default")).state, "ambiguous");
    assert.equal(observeTerminalModelControl(planTerminalModelControl(probeTerminalModelControl("codex", version)),
      advanced.replace("s session", "s new sessions")).state, "ambiguous");
  });
}

test("model-control capture facts reduce to one mutually exclusive surface", () => {
  const capture = (overrides: Partial<{
    screen: string;
    activityState: "awaiting_approval" | "working" | "idle" | "unknown";
    approvalBlocked: boolean;
    exactEmptyComposer: boolean;
    exactCommandReady: boolean;
    exactCommandComposer: boolean;
    exactBareCommand: boolean;
    exactCommandFingerprint: string;
    inputBlocked: boolean;
  }> = {}) => ({
    terminalControl: "control",
    screen: "> Ask Codex to do anything",
    activityState: "idle" as const,
    approvalBlocked: false,
    exactEmptyComposer: false,
    exactCommandReady: false,
    exactCommandComposer: false,
    exactBareCommand: false,
    ...overrides
  });

  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, capture({
      exactEmptyComposer: true
    })),
    { state: "idle_empty" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, capture({
      exactCommandComposer: true,
      exactCommandReady: true,
      exactCommandFingerprint: "popup"
    })),
    { state: "command_popup", fingerprint: "popup" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, capture({
      exactCommandComposer: true,
      exactBareCommand: true,
      exactCommandFingerprint: "bare"
    })),
    { state: "bare_command", fingerprint: "bare" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, capture({
      exactCommandComposer: true,
      exactCommandFingerprint: "draft"
    })),
    { state: "command_draft", fingerprint: "draft" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, capture({
      exactCommandComposer: true,
      exactCommandReady: true,
      exactBareCommand: true,
      exactCommandFingerprint: "conflict"
    })),
    { state: "unknown", reason: "model-control Composer proofs conflict" }
  );
});

test("only an exact picker outranks generic busy while hard input owners remain blocked", () => {
  const picker = [
    "Select Model and Effort",
    "  1. gpt-6-astra (default)",
    "› 2. gpt-5.6-sol (current)",
    "  3. gpt-5.6-terra",
    "Press enter to confirm or esc to go back"
  ].join("\n");
  const capture = {
    terminalControl: "control",
    screen: picker,
    activityState: "working" as const,
    approvalBlocked: false,
    exactEmptyComposer: false,
    exactCommandReady: false,
    exactCommandComposer: false,
    exactBareCommand: false
  };

  const exactPicker = classifyTerminalModelControlSurface(CODEX_PLAN, capture);
  assert.equal(exactPicker.state, "picker");
  if (exactPicker.state === "picker") {
    assert.equal(exactPicker.pickerKind, "model");
    assert.equal(exactPicker.observation.state, "codex_model_picker");
  }
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, {
      ...capture,
      approvalBlocked: true
    }),
    { state: "blocked", owner: "approval" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, {
      ...capture,
      inputBlocked: true
    }),
    { state: "blocked", owner: "input" }
  );
  assert.deepEqual(
    classifyTerminalModelControlSurface(CODEX_PLAN, {
      ...capture,
      screen: "› /model",
      exactCommandComposer: true,
      exactCommandReady: true,
      exactCommandFingerprint: "popup"
    }),
    { state: "blocked", owner: "agent" }
  );
});

test("narrow More reasoning picker stays exact while truncated picker is unknown", () => {
  const narrow = [
    "Select Reasoning Level for gpt-6-astra",
    "  1. Low (default)",
    "     Fast responses",
    "  2. Medium",
    "  3. High",
    "  4. Extra high",
    "  5. Persistent",
    "› 6. More reasoning… (current)",
    "     Max and Ultra choices",
    "Press enter to confirm or esc to go back"
  ].join("\n");
  const base = {
    terminalControl: "control",
    activityState: "working" as const,
    approvalBlocked: false,
    exactEmptyComposer: false,
    exactCommandReady: false,
    exactCommandComposer: false,
    exactBareCommand: false
  };
  const exact = classifyTerminalModelControlSurface(CODEX_PLAN, {
    ...base,
    screen: narrow
  });
  assert.equal(exact.state, "picker");
  if (exact.state === "picker") {
    assert.equal(exact.pickerKind, "effort");
    assert.equal(exact.observation.state, "codex_reasoning_picker");
    if (exact.observation.state === "codex_reasoning_picker") {
      assert.equal(exact.observation.currentEffort, undefined);
      assert.equal(exact.observation.rows.at(-1)?.kind, "advanced");
    }
  }

  const truncated = classifyTerminalModelControlSurface(CODEX_PLAN, {
    ...base,
    activityState: "unknown",
    screen: narrow.replace("Press enter to confirm or esc to go back", "")
  });
  assert.equal(truncated.state, "unknown");
  if (truncated.state === "unknown") {
    assert.match(truncated.reason, /incomplete|trailing|exact/u);
  }
});

test("Codex 0.154 parser preserves live positions and catalog preset markers", () => {
  const observed = observeTerminalModelControl(CODEX_PLAN, [
    "earlier transcript",
    "Select Model and Effort",
    "  1. gpt-6-astra (default)  Frontier coding model",
    "  2. future-unprofiled-model  Must remain a native navigation row",
    "› 3. gpt-5.2 (current)  Previous generation",
    "Press enter to confirm or esc to go back"
  ].join("\n"));

  assert.equal(observed.state, "codex_model_picker");
  if (observed.state !== "codex_model_picker") return;
  assert.equal(observed.currentModel, "gpt-5.2");
  assert.equal(observed.selectedIndex, 2);
  assert.deepEqual(
    observed.rows.map((row) => ({
      id: row.id,
      nativeIndex: row.nativeIndex,
      current: row.current,
      default: row.presetDefault
    })),
    [
      { id: "gpt-6-astra", nativeIndex: 0, current: false, default: true },
      { id: "future-unprofiled-model", nativeIndex: 1, current: false, default: false },
      { id: "gpt-5.2", nativeIndex: 2, current: true, default: false }
    ]
  );
});

test("Codex reasoning parser keeps unsupported Persistent as a native row", () => {
  const observed = observeTerminalModelControl(CODEX_PLAN, [
    "Select Reasoning Level for gpt-6-astra",
    "  1. Low (default)  Fast",
    "  2. Medium",
    "› 3. High (current)",
    "  4. Extra high",
    "  5. Persistent",
    "  6. More reasoning…",
    "Press enter to confirm or esc to go back"
  ].join("\n"));

  assert.equal(observed.state, "codex_reasoning_picker");
  if (observed.state !== "codex_reasoning_picker") return;
  assert.equal(observed.currentEffort, "high");
  assert.equal(observed.presetDefaultEffort, "low");
  assert.equal(observed.rows.length, 6);
  assert.equal(observed.rows[4].kind, "unsupported");
  assert.equal(observed.rows[5].kind, "advanced");
  assert.equal(observed.selectedIndex, 2);
});

test("Codex 0.154 parser recognizes the exact quick-auto entry menu", () => {
  const observed = observeTerminalModelControl(CODEX_PLAN, [
    "Select Model",
    "Pick a quick auto mode or browse all models.",
    "  1. codex-auto-fast       Fast automatic routing",
    "› 2. All models (current)  Choose a specific model and reasoning level",
    "                          (current: gpt-5.2)",
    "Press enter to confirm or esc to go back"
  ].join("\n"));
  assert.equal(observed.state, "codex_entry_model_picker");
  if (observed.state !== "codex_entry_model_picker") return;
  assert.equal(observed.kind, "quick_auto");
  assert.equal(observed.selectedIndex, 1);
  assert.equal(observed.currentNativeIndex, 1);
  assert.equal(observed.allModelsNativeIndex, 1);
});

test("model-control parsers reject skipped or duplicate native numbering", () => {
  assert.equal(observeTerminalModelControl(CODEX_PLAN, [
    "Select Model and Effort",
    "› 1. gpt-6-astra (current)",
    "  3. future/model",
    "Press enter to confirm or esc to go back"
  ].join("\n")).state, "ambiguous");
  assert.equal(observeTerminalModelControl(CLAUDE_PLAN, [
    "▔".repeat(80),
    "   Select model",
    "   ❯ 1. Claude Opus 4.6 ✔  Claude Opus 4.6 model",
    "     1. Claude Sonnet 4.6  Claude Sonnet 4.6 model",
    "   ● High effort ←/→ to adjust",
    "   Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n")).state, "ambiguous");
});

test("best-effort Claude model control refuses changed scope, rows or trailing content before a key", async () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("claude", "2.1.295"));
  const exact = ["▔".repeat(80), "   Select model",
    "   ❯ 1. Claude Opus 4.6 ✔  Claude Opus 4.6 model",
    "     2. Claude Sonnet 4.6  Claude Sonnet 4.6 model", "   ● High effort ←/→ to adjust",
    "   Enter to set as default · s to use this session only · Esc to cancel"].join("\n");
  const observed = observeTerminalModelControl(plan, exact);
  assert.equal(observed.state, "claude_model_picker");
  for (const screen of [exact.replace("s to use this session only", "s to set all sessions"),
    exact.replace("2. Claude Sonnet", "1. Claude Sonnet"), `${exact}\nUnrecognized active input`]) {
    let writes = 0;
    const ports: TerminalModelControlPorts = {
      beforeInput: async () => {},
      capture: async () => ({ terminalControl: "control", screen, activityState: "idle", approvalBlocked: false,
        exactEmptyComposer: false, exactCommandReady: false, exactCommandComposer: false }),
      sendText: async () => { writes++; }, sendKeys: async () => { writes++; }, sleep: async () => {}
    };
    await assert.rejects(exactDispatchKeys({ plan, ports }, "control", observed, ["s"]), /frame changed before key dispatch/u);
    assert.equal(writes, 0);
  }
});

test("Codex catalog parser keeps live visible namespaced models and closed efforts", () => {
  assert.deepEqual(parseCodexNativeModelCatalog({ models: [
    {
      slug: "openai/gpt-5.3-codex-spark",
      display_name: "GPT-5.3-Codex-Spark",
      visibility: "list",
      supported_reasoning_levels: [
        { effort: "low" }, { effort: "high" }, { effort: "persistent" }
      ]
    },
    {
      slug: "hidden-model",
      display_name: "Hidden",
      visibility: "hide",
      supported_reasoning_levels: [{ effort: "high" }]
    }
  ] }), {
    models: [{
      id: "openai/gpt-5.3-codex-spark",
      label: "GPT-5.3-Codex-Spark",
      reasoningEfforts: ["low", "high"]
    }]
  });
});

test("Claude 2.1.266 parser exposes semantic families despite duplicate provider labels", () => {
  const observed = observeTerminalModelControl(CLAUDE_PLAN, [
    "▔".repeat(80),
    "   Select model",
    "   Switch between Claude models. Your pick becomes the default for new sessions.",
    "",
    "     1. Default (recommended)  Use the default model (currently deepseek-flash[1m])",
    "   ❯ 2. deepseek-flash ✔       Custom Opus model",
    "     3. deepseek-flash         Custom Sonnet model",
    "     4. deepseek-flash         Custom Haiku model",
    "",
    "   ◈ Max effort ←/→ to adjust",
    "",
    "   Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n"));

  assert.equal(observed.state, "claude_model_picker");
  if (observed.state !== "claude_model_picker") return;
  assert.equal(observed.currentModel, "opus");
  assert.equal(observed.currentEffort, "max");
  assert.equal(observed.displayedEffort, "max");
  assert.deepEqual(observed.rows.map((row) => row.id), ["opus", "sonnet", "haiku"]);
  assert.deepEqual(observed.rows.map((row) => row.nativeIndex), [1, 2, 3]);
});

test("Claude 2.1.285 observed picker keeps Fable outside the supported semantic families", () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("claude", "2.1.285"));
  const observed = observeTerminalModelControl(plan, [
    "─".repeat(140),
    "  Select model",
    "  Switch between Claude models. Your pick becomes the default for new sessions. For other/previous model names, specify with --model.",
    "",
    "    1. Default (recommended)  Use the default model (currently deepseek-flash[1m])",
    "  ❯ 2. deepseek-flash ✔       Custom Opus model",
    "    3. Fable                  Fable 5.1 · Most capable for your hardest and longest-running tasks · $10/$50 per Mtok",
    "    4. deepseek-flash         Custom Sonnet model",
    "    5. deepseek-flash         Custom Haiku model",
    "",
    "  ● High effort (default) ←/→ to adjust",
    "",
    "  Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n"));
  assert.equal(plan.scope, "current_session");
  assert.equal(plan.behaviorProfile, "claude-model-control-2.1.285");
  assert.equal(observed.state, "claude_model_picker");
  if (observed.state !== "claude_model_picker") return;
  assert.equal(observed.currentModel, "opus");
  assert.equal(observed.currentEffort, "high");
  assert.deepEqual(observed.rows.map((row) => row.id), ["opus", "sonnet", "haiku"]);
  assert.deepEqual(observed.rows.map((row) => row.nativeIndex), [1, 3, 4]);
});

test("Claude Default-current is accepted only when its description proves a family", () => {
  const fixture = (description: string) => [
    "▔".repeat(80),
    "   Select model",
    "   Switch between Claude models.",
    `   ❯ 1. Default (recommended) ✔  ${description}`,
    "     2. Claude Opus 4.6           Claude Opus 4.6 model",
    "     3. Claude Sonnet 4.6         Claude Sonnet 4.6 model",
    "     4. Claude Haiku 4.5          Claude Haiku 4.5 model",
    "   ● High effort (default) ←/→ to adjust",
    "   Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n");
  const exact = observeTerminalModelControl(
    CLAUDE_PLAN,
    fixture("Use the default model (currently Claude Sonnet 4.6)")
  );
  assert.equal(exact.state, "claude_model_picker");
  if (exact.state === "claude_model_picker") {
    assert.equal(exact.currentModel, "sonnet-4.6");
    assert.equal(exact.selectedIndex, 0);
  }
  assert.equal(
    observeTerminalModelControl(
      CLAUDE_PLAN,
      fixture("Use the default model (currently provider-model-123)")
    ).state,
    "ambiguous"
  );
});

test("Claude Ultracode is observed but never projected as an allowed effort", () => {
  const observed = observeTerminalModelControl(CLAUDE_PLAN, [
    "▔".repeat(80),
    "   Select model",
    "   Switch between Claude models.",
    "   ❯ 1. Claude Sonnet ✔  Claude Sonnet model",
    "   ✦ Ultracode effort ←/→ to adjust",
    "   Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n"));
  assert.equal(observed.state, "claude_model_picker");
  if (observed.state !== "claude_model_picker") return;
  assert.equal(observed.displayedEffort, "ultracode");
  assert.equal(observed.currentEffort, undefined);
});

test("Claude semantic ids distinguish versions and long context while excluding Fable", () => {
  const observed = observeTerminalModelControl(CLAUDE_PLAN, [
    "▔".repeat(100),
    "   Select model",
    "   Switch between Claude models.",
    "   ❯ 1. Claude Opus 4.6 ✔       Claude Opus 4.6 model",
    "     2. Claude Opus 4.5         Claude Opus 4.5 model",
    "     3. Claude Sonnet 4.6 [1M]  Claude Sonnet 4.6 with 1M context",
    "     4. Fable                    Experimental Fable model",
    "   ● High effort ←/→ to adjust",
    "   Enter to set as default · s to use this session only · Esc to cancel"
  ].join("\n"));
  assert.equal(observed.state, "claude_model_picker");
  if (observed.state !== "claude_model_picker") return;
  assert.deepEqual(observed.rows.map((row) => row.id), [
    "opus-4.6", "opus-4.5", "sonnet-4.6-1m"
  ]);
});

test("catalog fingerprint covers the live effort catalog independently of current tuple", () => {
  const base = {
    agent: "codex" as const,
    agentVersion: "0.154.0",
    behaviorProfile: CODEX_PLAN.behaviorProfile,
    scope: CODEX_PLAN.scope,
    current: { model: "gpt-6-astra", reasoningEffort: "ultra" as const },
    models: [{
      id: "gpt-6-astra",
      label: "gpt-6-astra",
      reasoningEfforts: ["low", "ultra"] as const
    }]
  };
  const lowCatalog = terminalModelCatalogFingerprint({
    ...base,
    models: [{
      ...base.models[0],
      reasoningEfforts: ["low"]
    }]
  });
  const highCatalog = terminalModelCatalogFingerprint({
    ...base,
    models: [{
      ...base.models[0],
      reasoningEfforts: ["high"]
    }]
  });
  assert.match(lowCatalog, /^[0-9a-f]{64}$/u);
  assert.notEqual(lowCatalog, highCatalog);
});

test("Codex discovery intersects its picker with debug models without entering a model", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high"
  });
  const result = await discoverTerminalModelOptions({
    agent: "codex",
    agentVersion: "0.154.0",
    plan: CODEX_PLAN,
    terminalControl: "control",
    ports: native.ports
  });

  assert.equal(result.catalog.current.model, "gpt-5.2");
  assert.equal(result.catalog.current.reasoningEffort, "high");
  assert.deepEqual(result.catalog.models.map((model) => model.id), [
    "gpt-6-astra", "gpt-5.2"
  ]);
  assert.deepEqual(result.catalog.models[0].reasoningEfforts, [
    "low", "medium", "high", "xhigh", "max", "ultra"
  ]);
  assert.equal(native.phase, "idle");
  assert.equal(native.sentKeys.filter((keys) => keys[0] === "C-m").length, 1);
  assert.ok(native.sentKeys.every((keys) => keys.length === 1));
  assert.equal(native.authorityChecks, native.transportCalls);
});

test("Codex discovery accepts an exact bare /model materialization without the historical timeout", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    materializeBareCommand: true
  });

  const result = await discoverTerminalModelOptions({
    agent: "codex",
    agentVersion: "0.154.0",
    plan: CODEX_PLAN,
    terminalControl: "control",
    ports: native.ports
  });

  assert.equal(result.catalog.current.model, "gpt-5.2");
  assert.equal(native.sentText.length, 1);
  assert.equal(native.sentKeys[0]?.[0], "C-m");
  assert.equal(native.phase, "idle");
});

test("Codex discovery continues one exact residual /model without retyping it", async () => {
  for (const initialResidual of [
    "profiled_command_popup",
    "bare_command"
  ] as const) {
    const native = new FakeModelTerminal("codex", {
      currentModel: "gpt-5.2",
      currentEffort: "high",
      defaultModel: "gpt-5.2",
      defaultEffort: "high",
      initialResidual
    });
    const residual = await inspectTerminalModelControlResidual({
      plan: CODEX_PLAN,
      terminalControl: "control",
      ports: native.ports
    });
    assert.equal(residual.state, "recoverable");
    if (residual.state !== "recoverable") continue;
    assert.equal(residual.kind, initialResidual);

    const result = await discoverTerminalModelOptions({
      agent: "codex",
      agentVersion: "0.154.0",
      plan: CODEX_PLAN,
      terminalControl: "control",
      ports: native.ports,
      initialResidual: residual
    });

    assert.equal(result.catalog.current.model, "gpt-5.2");
    assert.equal(result.catalog.current.reasoningEffort, "high");
    assert.deepEqual(native.sentText, []);
    assert.equal(native.sentKeys[0]?.[0], "C-m");
    assert.equal(native.phase, "idle");
  }
});

test("an exact Codex model picker is a repairable input-owner surface", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high"
  });
  native.phase = "codex_model";
  native.selectedModelIndex = 1;

  const residual = await inspectTerminalModelControlResidual({
    plan: CODEX_PLAN,
    terminalControl: "control",
    ports: native.ports
  });
  assert.equal(residual.state, "recoverable");
  if (residual.state !== "recoverable") return;
  assert.equal(residual.kind, "model_surface");

  const repaired = await repairTerminalModelControlResidual({
    plan: CODEX_PLAN,
    terminalControl: residual.terminalControl,
    expectedResidualFingerprint: residual.fingerprint,
    ports: native.ports
  });
  assert.equal(repaired.outcome, "repaired");
  assert.equal(repaired.composerPostcondition, "empty");
  assert.equal(native.phase, "idle");
  assert.deepEqual(native.sentKeys, [["Escape"]]);
});

test("exact picker repair ignores only its generic busy misclassification", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high"
  });
  native.phase = "codex_model";
  native.selectedModelIndex = 1;
  const ports: TerminalModelControlPorts = {
    ...native.ports,
    capture: async (input) => {
      const captured = await native.ports.capture(input);
      return {
        ...captured,
        activityState: native.phase === "codex_model"
          ? "working" as const
          : captured.activityState
      };
    }
  };

  const residual = await inspectTerminalModelControlResidual({
    plan: CODEX_PLAN,
    terminalControl: "control",
    ports
  });
  assert.equal(residual.state, "recoverable");
  if (residual.state !== "recoverable") return;

  const repaired = await repairTerminalModelControlResidual({
    plan: CODEX_PLAN,
    terminalControl: residual.terminalControl,
    expectedResidualFingerprint: residual.fingerprint,
    ports
  });
  assert.equal(repaired.outcome, "repaired");
  assert.equal(native.phase, "idle");
  assert.deepEqual(native.sentKeys, [["Escape"]]);
});

test("Codex discovery uses the final authority-revalidated idle tuple", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    mutateEffortBeforeFirstInput: "low"
  });
  const result = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  assert.equal(result.catalog.current.reasoningEffort, "low");
});

test("Codex discovery safely enters All models from its quick-auto menu", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    codexEntryMode: "quick_auto_regular"
  });
  const result = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  assert.equal(result.catalog.current.model, "gpt-5.2");
  assert.equal(native.phase, "idle");
  assert.equal(native.sentKeys.filter((keys) => keys[0] === "C-m").length, 2);
});

test("Codex quick-auto and Luna Reserve failures unwind their exact entry menu", async () => {
  for (const codexEntryMode of ["quick_auto_current", "luna_reserve"] as const) {
    const native = new FakeModelTerminal("codex", {
      currentModel: "gpt-5.2",
      currentEffort: "high",
      defaultModel: "gpt-5.2",
      defaultEffort: "high",
      codexEntryMode
    });
    await assert.rejects(discoverTerminalModelOptions({
      agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
      terminalControl: "control", ports: native.ports
    }), /quick-auto|Luna Reserve/u);
    assert.equal(native.phase, "idle");
    assert.equal(native.sentKeys.at(-1)?.[0], "Escape");
  }
});

test("Codex cross-model Plan switch reconciles current and future Max in a second pass", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "low",
    defaultModel: "gpt-5.2",
    defaultEffort: "low",
    planMode: true
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  const result = await switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "max" }
  });

  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.effective, {
    model: "gpt-6-astra", reasoningEffort: "max"
  });
  assert.deepEqual(result.newSessionDefaults, {
    model: "gpt-6-astra", reasoningEffort: "max"
  });
  assert.equal(result.defaultsChanged, true);
  assert.equal(native.scopeCommits, 1);
  assert.equal(native.phase, "idle");
  assert.ok(native.sentKeys.every((keys) => keys.length === 1));
});

test("Codex Plan reconciliation fails closed when its override persistence fails", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "low",
    defaultModel: "gpt-5.2",
    defaultEffort: "low",
    planMode: true,
    planPersistenceFailure: true
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  const result = await switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "max" }
  });
  assert.equal(result.outcome, "uncertain");
  assert.equal(result.defaultsChanged, null);
  assert.match(result.reason ?? "", /Plan mode|persisted/u);
});

test("Codex Ultra reports an exact current tuple without inventing native fallback effort", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "low",
    defaultModel: "gpt-5.2",
    defaultEffort: "low",
    planMode: true
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  const result = await switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "ultra" }
  });

  assert.equal(result.outcome, "changed");
  assert.deepEqual(result.effective, {
    model: "gpt-6-astra", reasoningEffort: "ultra"
  });
  assert.deepEqual(result.newSessionDefaults, { model: "gpt-6-astra" });
  assert.equal(native.defaultEffort, "low");
  assert.equal(native.scopeCommits, 0);
});

test("an irreversible Codex persistence failure reports unknown default mutation", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "low",
    defaultModel: "gpt-5.2",
    defaultEffort: "low",
    persistenceFailure: true
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  const result = await switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "high" }
  });
  assert.equal(result.outcome, "uncertain");
  assert.equal(result.defaultsChanged, null);
  assert.equal(result.doNotRetry, true);
});

test("Codex commit receipt uncertainty is never retried after the native commit", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "low",
    defaultModel: "gpt-5.2",
    defaultEffort: "low"
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  let commitAttempts = 0;
  let commitReceiptRejected = false;
  let postCommitCleanupCaptures = 0;
  const ports: TerminalModelControlPorts = {
    ...native.ports,
    capture: async (input) => {
      if (commitReceiptRejected) postCommitCleanupCaptures += 1;
      return native.ports.capture(input);
    },
    sendKeys: async (control, keys) => {
      const commit = native.phase === "codex_reasoning" && keys[0] === "C-m";
      await native.ports.sendKeys(control, keys);
      if (commit) {
        commitAttempts += 1;
        commitReceiptRejected = true;
        throw new Error("synthetic commit receipt uncertainty");
      }
    }
  };
  const result = await switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "high" }
  });

  assert.equal(result.outcome, "uncertain");
  assert.equal(result.doNotRetry, true);
  assert.equal(result.defaultsChanged, null);
  assert.equal(result.reason, "synthetic commit receipt uncertainty");
  assert.equal(commitAttempts, 1);
  assert.ok(postCommitCleanupCaptures > 0);
  assert.equal(native.phase, "idle");
});

for (const version of ["2.1.266", "2.1.285", "2.1.331", "2.1.295", "3.0.1"] as const) {
  test(`Claude ${version} switch uses literal session-only s and never mutates defaults`, async () => {
    const plan = planTerminalModelControl(probeTerminalModelControl("claude", version));
    const native = new FakeModelTerminal("claude", {
      claude331: version === "2.1.331",
      currentModel: "opus",
      currentEffort: "high",
      defaultModel: "opus",
      defaultEffort: "high"
    });
    const offer = await discoverTerminalModelOptions({
      agent: "claude", agentVersion: version, plan,
      terminalControl: "control", ports: native.ports
    });
    const result = await switchTerminalModel({
      agent: "claude", agentVersion: version, plan,
      terminalControl: "control", ports: native.ports,
      expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
      request: { model: "sonnet", reasoningEffort: "low" }
    });

    assert.equal(result.outcome, "changed");
    assert.equal(result.scope, "current_session");
    assert.equal(result.defaultsChanged, false);
    assert.deepEqual(result.effective, { model: "sonnet", reasoningEffort: "low" });
    assert.equal(native.defaultModel, "opus");
    assert.ok(native.sentKeys.some((keys) => keys[0] === "s"));
    assert.ok(native.sentKeys.every((keys) => keys.length === 1));
  });
}

test("Claude discovery projects each model's live effort ring and excludes no-effort rows", async () => {
  const native = new FakeModelTerminal("claude", {
    currentModel: "opus",
    currentEffort: "high",
    defaultModel: "opus",
    defaultEffort: "high",
    claudeEffortsByModel: {
      opus: ["low", "high", "max"],
      sonnet: ["low", "medium", "high", "xhigh"],
      haiku: []
    }
  });
  const result = await discoverTerminalModelOptions({
    agent: "claude", agentVersion: "2.1.266", plan: CLAUDE_PLAN,
    terminalControl: "control", ports: native.ports
  });
  assert.deepEqual(result.catalog.models.map((model) => ({
    id: model.id,
    efforts: model.reasoningEfforts
  })), [
    { id: "opus", efforts: ["low", "high", "max"] },
    { id: "sonnet", efforts: ["low", "medium", "high", "xhigh"] }
  ]);
  assert.equal(native.phase, "idle");
});

test("reversible discovery failure unwinds only exact frames back to idle", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    throwOnceInPhase: "codex_model"
  });
  await assert.rejects(discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  }), (error: unknown) => {
    assert.equal(
      error instanceof Error ? error.message : String(error),
      "synthetic capture failure"
    );
    return true;
  });
  assert.equal(native.phase, "idle");
  assert.ok(native.sentKeys.some((keys) => keys[0] === "Escape"));
  assert.ok(native.sentKeys.every((keys) => keys.length === 1));
});

test("reversible switch failure exits exactly and preserves the original error", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high"
  });
  const offer = await discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports: native.ports
  });
  let failedNavigation = false;
  const ports: TerminalModelControlPorts = {
    ...native.ports,
    sendKeys: async (control, keys) => {
      if (!failedNavigation && native.phase === "codex_model" &&
          keys[0] === "Up") {
        failedNavigation = true;
        await native.ports.sendKeys(control, keys);
        throw new Error("synthetic reversible navigation failure");
      }
      await native.ports.sendKeys(control, keys);
    }
  };
  await assert.rejects(switchTerminalModel({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "gpt-6-astra", reasoningEffort: "high" }
  }), (error: unknown) => {
    assert.equal(
      error instanceof Error ? error.message : String(error),
      "synthetic reversible navigation failure"
    );
    return true;
  });
  assert.equal(failedNavigation, true);
  assert.equal(native.phase, "idle");
});

test("Claude switch cleanup follows the latest proven control after effort navigation fails", async () => {
  const native = new FakeModelTerminal("claude", {
    currentModel: "opus", currentEffort: "high",
    defaultModel: "opus", defaultEffort: "high"
  });
  const offer = await discoverTerminalModelOptions({
    agent: "claude", agentVersion: "2.1.266", plan: CLAUDE_PLAN,
    terminalControl: "control", ports: native.ports
  });
  let openedPickers = 0;
  let selectionAdvanced = false;
  let failedEffort = false;
  const cleanupControls: unknown[] = [];
  const ports: TerminalModelControlPorts = {
    ...native.ports,
    capture: async (request) => {
      if (failedEffort) {
        cleanupControls.push(request.terminalControl);
        assert.equal(request.terminalControl, "refreshed-control");
      }
      const captured = await native.ports.capture(request);
      return selectionAdvanced
        ? { ...captured, terminalControl: "refreshed-control" }
        : captured;
    },
    sendKeys: async (control, keys) => {
      if (native.phase === "composer" && keys[0] === "C-m") openedPickers += 1;
      // The first picker belongs to rediscovery; fail only during selection.
      if (!failedEffort && openedPickers === 2 && keys[0] === "Right") {
        // Preserve the fake transport's one-authorization-per-key bookkeeping
        // so cleanup tests control freshness, not an unrelated authority gap.
        await native.ports.sendKeys(control, keys);
        failedEffort = true;
        throw new Error("synthetic Claude effort navigation failure");
      }
      await native.ports.sendKeys(control, keys);
      // Opening the second picker keeps the old control. Refresh only after
      // the selection helper has moved to Sonnet, before its effort failure.
      if (openedPickers === 2 && keys[0] === "Down") selectionAdvanced = true;
    }
  };
  await assert.rejects(switchTerminalModel({
    agent: "claude", agentVersion: "2.1.266", plan: CLAUDE_PLAN,
    terminalControl: "control", ports,
    expectedCatalogFingerprint: offer.catalog.catalogFingerprint,
    request: { model: "sonnet", reasoningEffort: "max" }
  }), /^Error: synthetic Claude effort navigation failure$/u);
  assert.equal(selectionAdvanced, true);
  assert.equal(failedEffort, true);
  assert.ok(cleanupControls.length > 0);
  assert.equal(native.phase, "idle");
  assert.equal(native.sentKeys.some((keys) => keys.includes("s")), false);
});

test("cleanup failure keeps its exact error and requires a fresh residual scan", async () => {
  const native = new FakeModelTerminal("codex", {
    currentModel: "gpt-5.2",
    currentEffort: "high",
    defaultModel: "gpt-5.2",
    defaultEffort: "high",
    throwOnceInPhase: "codex_model"
  });
  let failedCleanup = false;
  const ports: TerminalModelControlPorts = {
    ...native.ports,
    sendKeys: async (control, keys) => {
      if (!failedCleanup && native.phase === "codex_model" &&
          keys[0] === "Escape") {
        failedCleanup = true;
        throw new Error("synthetic cleanup transport failure");
      }
      await native.ports.sendKeys(control, keys);
    }
  };
  await assert.rejects(discoverTerminalModelOptions({
    agent: "codex", agentVersion: "0.154.0", plan: CODEX_PLAN,
    terminalControl: "control", ports
  }), (error: unknown) => {
    assert.equal(
      error instanceof Error ? error.message : String(error),
      "synthetic capture failure; exact native model-control cleanup failed: " +
      "synthetic cleanup transport failure"
    );
    return true;
  });
  assert.equal(failedCleanup, true);
  const residual = await inspectTerminalModelControlResidual({
    plan: CODEX_PLAN,
    terminalControl: "control",
    ports: native.ports
  });
  assert.equal(residual.state, "recoverable");
  if (residual.state === "recoverable") {
    assert.equal(residual.kind, "model_surface");
  }
});

type FakePhase = "idle" | "composer" | "codex_entry" | "codex_model" |
  "codex_reasoning" | "codex_advanced" | "codex_scope" | "claude_model";

class FakeModelTerminal {
  readonly sentKeys: string[][] = [];
  readonly sentText: string[] = [];
  readonly history: string[] = [];
  readonly planMode: boolean;
  readonly persistenceFailure: boolean;
  readonly planPersistenceFailure: boolean;
  readonly codexEntryMode?:
    "quick_auto_regular" | "quick_auto_current" | "luna_reserve";
  readonly mutateEffortBeforeFirstInput?: TerminalModelReasoningEffort;
  readonly initialResidual?: "profiled_command_popup" | "bare_command";
  readonly materializeBareCommand: boolean;
  readonly codexFullscreen: boolean;
  readonly claude331: boolean;
  readonly claudeEffortsByModel: Readonly<Record<
    string, readonly TerminalModelReasoningEffort[]
  >>;
  phase: FakePhase = "idle";
  currentModel: string;
  currentEffort: TerminalModelReasoningEffort;
  defaultModel: string;
  defaultEffort: TerminalModelReasoningEffort;
  selectedModelIndex = 0;
  selectedEffortIndex = 0;
  selectedAdvancedIndex = 0;
  selectedScopeIndex = 0;
  selectedModel = "";
  authorityChecks = 0;
  transportCalls = 0;
  lastCaptureAuthority = 0;
  scopeCommits = 0;
  throwOnceInPhase?: FakePhase;
  private threw = false;

  constructor(
    readonly agent: "codex" | "claude",
    options: {
      currentModel: string;
      currentEffort: TerminalModelReasoningEffort;
      defaultModel: string;
      defaultEffort: TerminalModelReasoningEffort;
      planMode?: boolean;
      throwOnceInPhase?: FakePhase;
      persistenceFailure?: boolean;
      planPersistenceFailure?: boolean;
      codexEntryMode?:
        "quick_auto_regular" | "quick_auto_current" | "luna_reserve";
      mutateEffortBeforeFirstInput?: TerminalModelReasoningEffort;
      initialResidual?: "profiled_command_popup" | "bare_command";
      materializeBareCommand?: boolean;
      codexFullscreen?: boolean;
      claude331?: boolean;
      claudeEffortsByModel?: Readonly<Record<
        string, readonly TerminalModelReasoningEffort[]
      >>;
    }
  ) {
    this.currentModel = options.currentModel;
    this.currentEffort = options.currentEffort;
    this.defaultModel = options.defaultModel;
    this.defaultEffort = options.defaultEffort;
    this.planMode = options.planMode ?? false;
    this.persistenceFailure = options.persistenceFailure ?? false;
    this.planPersistenceFailure = options.planPersistenceFailure ?? false;
    this.codexEntryMode = options.codexEntryMode;
    this.mutateEffortBeforeFirstInput = options.mutateEffortBeforeFirstInput;
    this.initialResidual = options.initialResidual;
    this.materializeBareCommand = options.materializeBareCommand ?? false;
    this.codexFullscreen = options.codexFullscreen ?? false;
    this.claude331 = options.claude331 ?? false;
    this.claudeEffortsByModel = options.claudeEffortsByModel ?? {
      opus: ["low", "medium", "high", "xhigh", "max"],
      sonnet: ["low", "medium", "high", "xhigh", "max"],
      haiku: ["low", "medium", "high", "xhigh", "max"]
    };
    this.throwOnceInPhase = options.throwOnceInPhase;
    if (this.initialResidual) {
      this.phase = "composer";
      this.composerReady = this.initialResidual === "profiled_command_popup";
    }
  }

  private composerReady = true;

  readonly ports: TerminalModelControlPorts = {
    beforeInput: async () => {
      if (this.authorityChecks === 0 && this.phase === "idle" &&
          this.mutateEffortBeforeFirstInput) {
        this.currentEffort = this.mutateEffortBeforeFirstInput;
      }
      this.authorityChecks += 1;
    },
    loadCodexCatalog: async () => ({
      models: this.models().map((model) => ({
        id: model,
        label: model,
        reasoningEfforts: this.agent === "codex"
          ? model === "gpt-6-astra"
            ? ["low", "medium", "high", "xhigh", "max", "ultra"]
            : ["low", "medium", "high", "xhigh"]
          : ["low", "medium", "high", "xhigh", "max"]
      }))
    }),
    capture: async ({ expectedComposer }) => {
      this.lastCaptureAuthority = this.authorityChecks;
      if (!this.threw && this.throwOnceInPhase === this.phase) {
        this.threw = true;
        throw new Error("synthetic capture failure");
      }
      return {
        terminalControl: "control",
        screen: this.codexFullscreen ? this.fullscreenScreen() : this.screen(),
        activityState: "idle" as const,
        approvalBlocked: false,
        exactEmptyComposer: this.phase === "idle",
        exactCommandReady:
          this.phase === "composer" && expectedComposer === "/model" &&
          this.composerReady,
        exactCommandComposer:
          this.phase === "composer" && expectedComposer === "/model",
        exactBareCommand:
          this.phase === "composer" && expectedComposer === "/model" &&
          !this.composerReady,
        ...(this.phase === "composer" && expectedComposer === "/model"
          ? { exactCommandFingerprint: `model:${this.composerReady}` }
          : {})
      };
    },
    sendText: async (_control, text) => {
      this.assertAuthorizedTransport();
      assert.equal(this.phase, "idle");
      this.sentText.push(text);
      this.phase = "composer";
      this.composerReady = !this.materializeBareCommand;
    },
    sendKeys: async (_control, keys) => {
      this.assertAuthorizedTransport();
      assert.equal(keys.length, 1);
      this.sentKeys.push([...keys]);
      this.key(keys[0]);
    },
    sleep: async () => {}
  };

  private assertAuthorizedTransport(): void {
    assert.equal(this.authorityChecks, this.transportCalls + 1);
    assert.equal(this.lastCaptureAuthority, this.authorityChecks);
    this.transportCalls += 1;
  }

  private key(key: string): void {
    if (this.phase === "composer") {
      if (key === "Escape") {
        if (this.composerReady) this.composerReady = false;
        else this.phase = "idle";
      } else if (key === "C-u" && !this.composerReady) {
        this.phase = "idle";
      }
      else {
        assert.equal(key, "C-m");
        this.phase = this.agent === "codex"
          ? this.codexEntryMode ? "codex_entry" : "codex_model"
          : "claude_model";
        this.selectedModelIndex = this.models().indexOf(this.currentModel);
        this.selectedModel = this.currentModel;
      }
      return;
    }
    if (key === "Escape") {
      this.escape();
      return;
    }
    if (this.phase === "codex_entry") {
      assert.equal(key, "C-m");
      assert.equal(this.codexEntryMode, "quick_auto_regular");
      this.phase = "codex_model";
      return;
    }
    if (this.phase === "codex_model") {
      if (this.move(key, "selectedModelIndex", this.models().length)) return;
      assert.equal(key, "C-m");
      this.selectedModel = this.models()[this.selectedModelIndex];
      this.phase = "codex_reasoning";
      this.selectedEffortIndex = this.codexReasoningIndex(this.selectedModel);
      return;
    }
    if (this.phase === "codex_reasoning") {
      if (this.move(key, "selectedEffortIndex", 6)) return;
      assert.equal(key, "C-m");
      if (this.selectedEffortIndex === 5) {
        this.phase = "codex_advanced";
        this.selectedAdvancedIndex = this.currentEffort === "ultra" ? 1 : 0;
        return;
      }
      this.commitCodex(["low", "medium", "high", "xhigh"][
        this.selectedEffortIndex
      ] as TerminalModelReasoningEffort);
      return;
    }
    if (this.phase === "codex_advanced") {
      if (this.move(key, "selectedAdvancedIndex", 2)) return;
      assert.equal(key, "C-m");
      this.commitCodex(this.selectedAdvancedIndex === 0 ? "max" : "ultra");
      return;
    }
    if (this.phase === "codex_scope") {
      if (this.move(key, "selectedScopeIndex", 2)) return;
      assert.equal(key, "C-m");
      assert.equal(this.selectedScopeIndex, 1);
      this.scopeCommits += 1;
      this.currentModel = this.selectedModel;
      this.currentEffort = this.pendingEffort;
      this.defaultModel = this.selectedModel;
      this.defaultEffort = this.pendingEffort;
      if (this.planPersistenceFailure) {
        this.history.push(
          "• Failed to save Plan mode reasoning effort: synthetic failure"
        );
      }
      this.history.push(
        `• Model changed to ${this.currentModel} ${this.currentEffort}`
      );
      this.phase = "idle";
      return;
    }
    if (this.phase === "claude_model") {
      if (key === "Up" || key === "Down") {
        this.move(key, "selectedModelIndex", this.models().length);
        const efforts = this.claudeEffortsByModel[
          this.models()[this.selectedModelIndex]
        ] ?? [];
        if (!efforts.includes(this.currentEffort) && efforts[0]) {
          this.currentEffort = efforts[0];
        }
        return;
      }
      if (key === "Right" || key === "Left") {
        const efforts = this.claudeEffortsByModel[
          this.models()[this.selectedModelIndex]
        ] ?? [];
        assert.ok(efforts.length > 0);
        const delta = key === "Right" ? 1 : -1;
        const next = efforts.indexOf(this.currentEffort) + delta;
        if (this.claude331) assert.ok(efforts[next], "2.1.331 cannot wrap past an effort endpoint");
        this.currentEffort = efforts[(next + efforts.length) % efforts.length];
        return;
      }
      assert.equal(key, "s");
      this.currentModel = this.models()[this.selectedModelIndex];
      this.phase = "idle";
      return;
    }
    assert.fail(`unexpected ${key} in ${this.phase}`);
  }

  private pendingEffort: TerminalModelReasoningEffort = "low";

  private commitCodex(effort: TerminalModelReasoningEffort): void {
    const modelChanged = this.selectedModel !== this.currentModel;
    if (this.planMode && !modelChanged && effort !== this.currentEffort) {
      this.pendingEffort = effort;
      this.selectedScopeIndex = 0;
      this.phase = "codex_scope";
      return;
    }
    const oldPlanEffort = this.currentEffort;
    this.currentModel = this.selectedModel;
    if (!(this.planMode && modelChanged && effort !== "ultra")) {
      this.currentEffort = effort;
    } else {
      this.currentEffort = oldPlanEffort;
    }
    this.defaultModel = this.selectedModel;
    if (effort !== "ultra") this.defaultEffort = effort;
    this.history.push(this.persistenceFailure
      ? "• Failed to save default model: synthetic failure"
      : `• Model changed to ${this.selectedModel} ${effort}` +
        (effort === "ultra" ? " for this conversation" : ""));
    this.phase = "idle";
  }

  private move(
    key: string,
    field: "selectedModelIndex" | "selectedEffortIndex" |
      "selectedAdvancedIndex" | "selectedScopeIndex",
    length: number
  ): boolean {
    if (key !== "Up" && key !== "Down") return false;
    const delta = key === "Down" ? 1 : -1;
    this[field] = Math.max(0, Math.min(length - 1, this[field] + delta));
    return true;
  }

  private escape(): void {
    if (this.phase === "codex_advanced") this.phase = "codex_reasoning";
    else if (this.phase === "codex_reasoning") this.phase = "codex_model";
    else this.phase = "idle";
  }

  private models(): string[] {
    return this.agent === "codex"
      ? ["gpt-6-astra", "gpt-5.2"]
      : ["opus", "sonnet", "haiku"];
  }

  private codexReasoningIndex(model: string): number {
    if (model !== this.currentModel) return 0;
    return ({ low: 0, medium: 1, high: 2, xhigh: 3, max: 5, ultra: 5 } as const)[
      this.currentEffort
    ] ?? 0;
  }

  private screen(): string {
    const prefix = [...this.history];
    if (this.phase === "idle") return this.agent === "codex"
      ? [...prefix, "> Ask Codex to do anything",
          `  ${this.currentModel} ${this.currentEffort}${this.planMode ? " · Plan mode" : ""}`].join("\n")
      : [...prefix, "> Ask Claude"].join("\n");
    if (this.phase === "composer") return [
      ...prefix,
      "› /model",
      ...(this.composerReady ? [] : [
        `  ${this.currentModel} ${this.currentEffort}`
      ])
    ].join("\n");
    if (this.phase === "codex_entry") {
      if (this.codexEntryMode === "luna_reserve") {
        return [...prefix, "Select Model",
          "Other models return when ordinary usage is available again.",
          "› 1. Luna (current)  Temporary reserve model",
          "Press enter to confirm or esc to go back"].join("\n");
      }
      const autoCurrent = this.codexEntryMode === "quick_auto_current";
      return [...prefix, "Select Model",
        "Pick a quick auto mode or browse all models.",
        `${autoCurrent ? "›" : " "} 1. codex-auto-fast${autoCurrent ? " (current)" : ""}  Fast automatic routing`,
        `${autoCurrent ? " " : "›"} 2. All models${autoCurrent ? "" : " (current)"}  Choose a specific model and reasoning level`,
        "Press enter to confirm or esc to go back"].join("\n");
    }
    if (this.phase === "codex_model") {
      return [...prefix, "Select Model and Effort", ...this.models().map(
        (model, index) =>
          `${index === this.selectedModelIndex ? "›" : " "} ${index + 1}. ${model}` +
          `${model === this.defaultModel ? " (default)" : ""}` +
          `${model === this.currentModel ? " (current)" : ""}  Model description`
      ), "Press enter to confirm or esc to go back"].join("\n");
    }
    if (this.phase === "codex_reasoning") {
      const labels = ["Low", "Medium", "High", "Extra high", "Persistent", "More reasoning…"];
      return [...prefix, `Select Reasoning Level for ${this.selectedModel}`,
        ...labels.map((label, index) => {
          const effort = ["low", "medium", "high", "xhigh", undefined, undefined][index];
          const current = this.selectedModel === this.currentModel &&
            (effort === this.currentEffort ||
             index === 5 && ["max", "ultra"].includes(this.currentEffort));
          return `${index === this.selectedEffortIndex ? "›" : " "} ${index + 1}. ${label}` +
            `${index === 0 ? " (default)" : ""}${current ? " (current)" : ""}`;
        }), "Press enter to confirm or esc to go back"].join("\n");
    }
    if (this.phase === "codex_advanced") {
      return [...prefix, "Advanced Reasoning",
        `${this.selectedAdvancedIndex === 0 ? "›" : " "} 1. Max${this.currentEffort === "max" ? " (current)" : ""}`,
        `${this.selectedAdvancedIndex === 1 ? "›" : " "} 2. Ultra${this.currentEffort === "ultra" ? " (current)" : ""}`,
        "Press enter to confirm or esc to go back"].join("\n");
    }
    if (this.phase === "codex_scope") {
      return [...prefix, "Apply reasoning change",
        `${this.selectedScopeIndex === 0 ? "›" : " "} 1. Apply to Plan mode override`,
        `${this.selectedScopeIndex === 1 ? "›" : " "} 2. Apply to global default and Plan mode override`,
        "Press enter to confirm or esc to go back"].join("\n");
    }
    const effortLabels = { low: "○ Low", medium: "◐ Medium", high: "● High", xhigh: "◉ xHigh", max: "◈ Max" };
    const efforts = this.claudeEffortsByModel[
      this.models()[this.selectedModelIndex]
    ] ?? [];
    return [...prefix, "▔".repeat(80), "   Select model",
      this.claude331 ? "  Your pick is the default for new sessions. For other models, use --model."
        : "   Switch between Claude models.",
      "     1. Default (recommended)  Use the default model (currently Claude Opus)",
      ...this.models().map((model, index) =>
        `${index === this.selectedModelIndex ? "   ❯" : "    "} ${index + 2}. provider-model${model === this.currentModel ? " ✔" : ""}  Custom ${model[0].toUpperCase()}${model.slice(1)} model`
      ),
      ...(efforts.length > 0 ? [
        `   ${effortLabels[this.currentEffort as keyof typeof effortLabels]} effort${this.currentEffort === "high" ? " (default)" : ""} ←/→ to adjust`
      ] : []),
      this.claude331 ? "  s to use this session only · Enter to save · Esc to cancel"
        : "   Enter to set as default · s to use this session only · Esc to cancel"
    ].join("\n");
  }

  private fullscreenScreen(): string {
    const display = (model: string) => model.replace(/^gpt-/u, "GPT-")
      .replace(/-(astra|sol|luna|terra)$/u, (_, name: string) =>
        `-${name[0]!.toUpperCase()}${name.slice(1)}`);
    if (this.phase === "idle") {
      return [...this.history, "› Ask Codex to do anything", "",
        `  ${display(this.currentModel)} ${this.currentEffort} · /repo${this.planMode ? " · Plan mode" : ""}`,
        "  ← for agents · ? for shortcuts"].join("\n");
    }
    const footer = this.phase === "codex_reasoning"
      ? this.selectedEffortIndex >= 4 ? "enter select · esc back" : "enter default · s session · esc back"
      : this.phase === "codex_advanced"
        ? this.selectedAdvancedIndex === 1 ? "enter apply · s session · esc back" : "enter default · s session · esc back"
        : "enter select · esc back";
    return this.screen().split("\n").map((line) =>
      line === "Press enter to confirm or esc to go back" ? `  ${footer}` :
        line.replace(/(Select Reasoning Level for |\d+\. )(gpt-[\w.-]+)/u,
          (_, prefix: string, model: string) => `${prefix}${display(model)}`)
    ).join("\n");
  }
}


for (const version of ["0.164.0", "0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.173.0", "0.175.0", "0.177.3", "0.180.0"]) test(`${version} single-line footer reads explicit effort but never treats default as low`, () => {
  const plan = planTerminalModelControl(probeTerminalModelControl("codex", version));
  const ready = "› Ask Codex to do anything\n\n  GPT-6.1-Sol high · /repo";
  assert.deepEqual(observeCodexIdleModel(ready, plan), {
    model: "gpt-6.1-sol", reasoningEffort: "high", planMode: false
  });
  for (const [model, effort] of [["GPT-6.1-Sol", "xhigh"], ["GPT-6-Astra", "ultra"], ["GPT-6-Astra", "max"]]) {
    const fast = ready.replace("GPT-6.1-Sol high", `${model} ${effort} fast`);
    assert.deepEqual(observeCodexIdleModel(fast, plan), {
      model: model!.toLowerCase(), reasoningEffort: effort, planMode: false
    });
  }
  assert.equal(observeCodexIdleModel(ready.replace(" high ", " default "), plan), undefined);
  assert.equal(observeCodexIdleModel(ready.replace("Ask Codex to do anything", "draft"), plan), undefined);
});

test("2.1.331 inline /model and tclaude custom model require the native session-only footer", async () => {
  const { exactClaudeModelControlComposerCapture } = await import("../src/terminal-composer-classifier.js");
  const plan = planTerminalModelControl(probeTerminalModelControl("claude", "2.1.331"));
  const popup = [
    "─".repeat(100), "❯ /model", "─".repeat(100),
    "  ❯ /model                      Switch model (currently claude-glm-5.4[1m])",
    "    /effort                     Set the model's effort level"
  ].join("\n");
  assert.ok(exactClaudeModelControlComposerCapture(popup, plan, "/model"));
  assert.equal(exactClaudeModelControlComposerCapture(popup.replace("❯ /model", "/model"), plan, "/model"), undefined);
  assert.equal(exactClaudeModelControlComposerCapture(popup.replace("❯ /model", "  /model"), plan, "/model"), undefined);
  assert.equal(exactClaudeModelControlComposerCapture(popup, CLAUDE_PLAN, "/model"), undefined);
  const screen = [
    "─".repeat(120),
    "  Select model",
    "  Your pick is the default for new sessions. For other models, use --model.",
    "",
    "    1. Default (recommended)  Use the default model (currently Opus 5.5) · $4/$20 per Mtok",
    "    2. Opus 5.5               Custom Opus model (claude-opus-5-5[1m])",
    "    3. Fable                  Fable 5.2 · Most capable for your hardest and longest-running tasks · $8/$40 per Mtok",
    "    4. Sonnet 5.5             Custom Sonnet model (claude-sonnet-5-5[1m])",
    "    5. Haiku 5.5              Custom Haiku model (claude-haiku-5-5)",
    "  ❯ 6. claude-glm-5.4[1m] ✔   Custom model",
    "  ● High effort (default) ←/→ to adjust",
    "  s to use this session only · Enter to save · Esc to cancel"
  ].join("\n");
  const picker = observeTerminalModelControl(plan, screen);
  assert.equal(picker.state, "claude_model_picker");
  if (picker.state !== "claude_model_picker") return;
  assert.equal(picker.currentModel, "claude-glm-5.4-1m");
  assert.deepEqual(picker.rows.map(row => row.id),
    ["opus-5.5-1m", "sonnet-5.5-1m", "haiku-5.5", "claude-glm-5.4-1m"]);
  assert.deepEqual(modelControlSelectModelKeys(picker, "opus-5.5-1m"), Array(4).fill("Up"));
  assert.equal(observeTerminalModelControl(CLAUDE_PLAN, screen).state, "ambiguous");
  for (const altered of [
    screen.replace("s to use this session only", "s to save"),
    screen.replace("Custom model", "Unknown"),
    screen.replace("←/→ to adjust", "Enter to adjust"),
    screen.replace("  ● High", "  ↓ 1 more\n  ● High"),
    screen.replace("    3. Fable", "    4. Fable")
  ]) assert.equal(observeTerminalModelControl(plan, altered).state, "ambiguous");
});
