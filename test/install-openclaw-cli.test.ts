import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInProcessCli } from "./in-process-cli-fixtures.js";

const binPath = new URL("../src/cli.js", import.meta.url).pathname;
const packageRoot = path.resolve(path.dirname(binPath), "../..");
const skillSource = path.join(
  packageRoot,
  "templates",
  "openclaw-skills",
  "agent-knock-knock",
  "SKILL.md"
);

test("install-openclaw replaces an existing plugin and installs its skill", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-openclaw-"));
  const callsPath = path.join(tempDir, "calls.ndjson");
  const fakeOpenClaw = path.join(tempDir, "openclaw");
  const skillDest = path.join(tempDir, "skills", "agent-knock-knock", "SKILL.md");

  try {
    writeFakeOpenClaw(fakeOpenClaw, callsPath);
    const result = await runCli([
      "install-openclaw",
      "--openclaw-bin",
      fakeOpenClaw,
      "--skill-path",
      skillDest
    ]);

    assert.equal(result.mode, "full");
    assert.equal(result.ready, false);
    assert.equal(result.next_actions[0].action, "verify");
    assert.equal(result.steps[0].mode, "replaced");
    assert.equal(result.steps[0].capability_consent, "not_supported");
    assert.deepEqual(readCalls(callsPath), [
      ["plugins", "install", "--help"],
      ["plugins", "install", "--link", packageRoot],
      ["plugins", "install", "--force", packageRoot],
      [
        "config",
        "set",
        "--batch-json",
        JSON.stringify([
          {
            path: "plugins.entries.agent-knock-knock.enabled",
            value: true
          }
        ])
      ],
      ["gateway", "restart"]
    ]);
    assert.equal(fs.readFileSync(skillDest, "utf8"), fs.readFileSync(skillSource, "utf8"));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("install-openclaw confirms the trusted local source when OpenClaw requires force", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-openclaw-trust-"));
  const callsPath = path.join(tempDir, "calls.ndjson");
  const fakeOpenClaw = path.join(tempDir, "openclaw");
  const skillDest = path.join(tempDir, "skills", "agent-knock-knock", "SKILL.md");

  try {
    writeFakeOpenClaw(fakeOpenClaw, callsPath, "trust_required");
    const result = await runCli([
      "install-openclaw",
      "--openclaw-bin",
      fakeOpenClaw,
      "--skill-path",
      skillDest
    ]);

    assert.equal(result.steps[0].mode, "replaced");
    assert.deepEqual(readCalls(callsPath), [
      ["plugins", "install", "--help"],
      ["plugins", "install", "--link", packageRoot],
      ["plugins", "install", "--force", packageRoot],
      [
        "config",
        "set",
        "--batch-json",
        JSON.stringify([
          {
            path: "plugins.entries.agent-knock-knock.enabled",
            value: true
          }
        ])
      ],
      ["gateway", "restart"]
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("install-openclaw accepts declared capabilities on supported OpenClaw versions", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-openclaw-consent-"));
  const callsPath = path.join(tempDir, "calls.ndjson");
  const fakeOpenClaw = path.join(tempDir, "openclaw");
  const skillDest = path.join(tempDir, "skills", "agent-knock-knock", "SKILL.md");

  try {
    writeFakeOpenClaw(fakeOpenClaw, callsPath, "already_exists", true);
    const result = await runCli([
      "install-openclaw",
      "--openclaw-bin",
      fakeOpenClaw,
      "--skill-path",
      skillDest
    ]);

    assert.equal(result.steps[0].mode, "replaced");
    assert.equal(result.steps[0].capability_consent, "accepted");
    assert.deepEqual(readCalls(callsPath), [
      ["plugins", "install", "--help"],
      ["plugins", "install", "--link", "--accept-capabilities", packageRoot],
      ["plugins", "install", "--force", "--accept-capabilities", packageRoot],
      [
        "config",
        "set",
        "--batch-json",
        JSON.stringify([
          {
            path: "plugins.entries.agent-knock-knock.enabled",
            value: true
          }
        ])
      ],
      ["gateway", "restart"]
    ]);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("install-openclaw without a top-level workspace preserves approval rules and is ready", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-openclaw-verify-"));
  const callsPath = path.join(tempDir, "calls.ndjson");
  const configPath = path.join(tempDir, "plugin-config.json");
  const fakeOpenClaw = path.join(tempDir, "openclaw");
  const fakeTmux = path.join(tempDir, "tmux");
  const fakeClaude = path.join(tempDir, "claude");
  const skillDest = path.join(tempDir, "skills", "agent-knock-knock", "SKILL.md");
  const workspace = fs.realpathSync(tempDir);
  const secondWorkspace = path.join(tempDir, "second-workspace");
  const approvalPolicy = {
    enabled: true,
    rules: [{
      id: "trusted-tests",
      agents: ["codex"],
      workspaces: [workspace, secondWorkspace],
      commands: [["npm", "test"]]
    }]
  };

  try {
    fs.writeFileSync(
      configPath,
      JSON.stringify({
        enabled: false,
        config: {
          autoApprove: approvalPolicy,
          idleTimeoutMinutes: 8
        }
      }),
      "utf8"
    );
    writeReadyFakeOpenClaw({
      filePath: fakeOpenClaw,
      callsPath,
      configPath
    });
    writeVersionExecutable(fakeTmux, "tmux 3.5a");
    writeVersionExecutable(fakeClaude, "2.1.218 (Claude Code)");

    const result = await runCli([
      "install-openclaw",
      "--openclaw-bin",
      fakeOpenClaw,
      "--skill-path",
      skillDest,
      "--verify",
      "--tmux-bin",
      fakeTmux,
      "--codex-bin",
      path.join(tempDir, "missing-codex"),
      "--claude-bin",
      fakeClaude
    ]);

    assert.equal(result.installed, true);
    assert.equal(result.ready, true);
    assert.equal("workspace" in result, false);
    assert.equal(result.pending_restart, false);
    assert.equal(result.verification.ok, true);
    assert.equal(result.verification.capabilities.tmux.status, "ready");
    assert.deepEqual(result.verification.capabilities.tmux.agents, ["claude"]);
    assert.equal(result.verification.live_terminal.checked, false);
    assert.equal(
      result.verification.live_terminal.required_for_install_readiness,
      false
    );
    assert.equal("selected_agent" in result.verification, false);
    assert.equal(result.verification.openclaw.package_ready, true);
    assert.equal(result.verification.openclaw.gateway_ready, true);
    const saved = JSON.parse(fs.readFileSync(configPath, "utf8"));
    assert.deepEqual(saved.config.autoApprove, approvalPolicy);
    assert.deepEqual(
      saved.config.autoApprove.rules[0].workspaces,
      [workspace, secondWorkspace]
    );
    assert.equal(saved.config.idleTimeoutMinutes, 8);
    assert.equal("workspace" in saved.config, false);
    assert.equal("defaultAgent" in saved.config, false);
    assert.equal(saved.enabled, true);
    assert.equal(
      readCalls(callsPath)
        .filter((args) => args[0] === "gateway" && args[1] === "restart")
        .length,
      1
    );
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("install-openclaw never claims readiness while a restart is pending", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-openclaw-pending-"));
  const callsPath = path.join(tempDir, "calls.ndjson");
  const configPath = path.join(tempDir, "plugin-config.json");
  const fakeOpenClaw = path.join(tempDir, "openclaw");
  const skillDest = path.join(tempDir, "skills", "agent-knock-knock", "SKILL.md");

  try {
    fs.writeFileSync(configPath, JSON.stringify({ config: {} }), "utf8");
    writeReadyFakeOpenClaw({
      filePath: fakeOpenClaw,
      callsPath,
      configPath
    });
    const result = await runCli([
      "install-openclaw",
      "--openclaw-bin",
      fakeOpenClaw,
      "--skill-path",
      skillDest,
      "--no-restart"
    ]);

    assert.equal(result.installed, true);
    assert.equal(result.ready, false);
    assert.equal(result.pending_restart, true);
    assert.equal(
      readCalls(callsPath)
        .some((args) => args[0] === "gateway" && args[1] === "restart"),
      false
    );
    assert.equal(result.next_actions[0].command, "openclaw gateway restart");
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("skill-only installs and repairs linked references beside a custom entry without OpenClaw", async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-skill-"));
  const directory = path.join(tempDir, "custom");
  const skillDest = path.join(directory, "custom.md");
  const env = { HOME: tempDir, PATH: tempDir };
  const args = ["install-openclaw", "--skill-only", "--no-restart", "--skill-path", "~/custom/custom.md"];

  try {
    fs.mkdirSync(directory);
    fs.writeFileSync(skillDest, "legacy single-file Skill");
    const result = await runCli(args, env);
    assert.equal(result.mode, "skill_only");
    assert.equal(result.openclaw_bin, null);
    assert.deepEqual(result.steps.map((step) => step.name), ["skill_installed"]);
    assert.equal(fs.readFileSync(skillDest, "utf8"), fs.readFileSync(skillSource, "utf8"));
    assert.equal(fs.existsSync(path.join(directory, "SKILL.md")), false);
    const references = path.join(directory, "references");
    const expected = ["controls.md", "hosts.md", "interactions.md", "recovery.md", "terminal.md"];
    assert.deepEqual(fs.readdirSync(references).sort(), expected);
    fs.writeFileSync(path.join(references, "local.md"), "keep this");
    fs.writeFileSync(path.join(references, "recovery.md"), "stale");
    fs.unlinkSync(path.join(references, "hosts.md"));
    await runCli(args, env);
    assert.equal(fs.readFileSync(path.join(references, "local.md"), "utf8"), "keep this");
    for (const name of expected) {
      assert.deepEqual(fs.readFileSync(path.join(references, name)),
        fs.readFileSync(path.join(path.dirname(skillSource), "references", name)));
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test("skill-only rejects unsafe reference destinations before replacing the previous Skill", async (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "akk-install-skill-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const directory = path.join(home, ".openclaw/skills/agent-knock-knock");
  const skillDest = path.join(directory, "SKILL.md");
  const references = path.join(directory, "references");
  const target = path.join(references, "hosts.md");
  const outside = path.join(home, "outside");
  fs.mkdirSync(directory, { recursive: true });
  fs.mkdirSync(outside);
  fs.writeFileSync(skillDest, "prior");
  const attempt = () => runInProcessCli(["install-openclaw", "--skill-only", "--no-restart"], {
    env: { HOME: home, PATH: home }, runtimeLog: () => undefined
  });
  fs.symlinkSync(outside, references, "dir");
  assert.match((await attempt()).stderr, /real Skill directory/u);
  fs.unlinkSync(references);
  fs.mkdirSync(references);
  fs.symlinkSync(path.join(outside, "missing"), target);
  assert.match((await attempt()).stderr, /regular Skill file/u);
  fs.unlinkSync(target);
  fs.mkdirSync(target);
  assert.match((await attempt()).stderr, /regular Skill file/u);
  fs.rmdirSync(target);
  fs.writeFileSync(target, "personal notes");
  assert.match((await attempt()).stderr, /Unmanaged Skill reference already exists/u);
  assert.equal(fs.readFileSync(target, "utf8"), "personal notes");
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.deepEqual(fs.readdirSync(references), ["hosts.md"]);
  assert.equal(fs.readFileSync(skillDest, "utf8"), "prior");
});

function writeFakeOpenClaw(
  filePath: string,
  callsPath: string,
  linkFailure: "already_exists" | "trust_required" = "already_exists",
  supportsCapabilityConsent = false
) {
  const failure = linkFailure === "trust_required"
    ? "Install cancelled; rerun with --force after reviewing the source.\n"
    : "plugin already exists: /tmp/agent-knock-knock (delete it first)\n";
  fs.writeFileSync(
    filePath,
    `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n", "utf8");
if (args[0] === "plugins" && args[1] === "install" && args.includes("--help")) {
  if (${JSON.stringify(supportsCapabilityConsent)}) {
    process.stdout.write("  --accept-capabilities  Accept declared capabilities\\n");
  }
  process.exit(0);
}
if (${JSON.stringify(supportsCapabilityConsent)} && args[0] === "plugins" && args[1] === "install" && !args.includes("--accept-capabilities")) {
  process.stderr.write("Plugin requires capability consent\\n");
  process.exit(2);
}
if (args[0] === "plugins" && args[1] === "install" && args.includes("--link")) {
  process.stderr.write(${JSON.stringify(failure)});
  process.exit(1);
}
if (args.includes("--link") && args.includes("--force")) {
  process.stderr.write("--force is not supported with --link\\n");
  process.exit(1);
}
`,
    "utf8"
  );
  fs.chmodSync(filePath, 0o755);
}

function writeReadyFakeOpenClaw({
  filePath,
  callsPath,
  configPath
}: {
  filePath: string;
  callsPath: string;
  configPath: string;
}): void {
  fs.writeFileSync(
    filePath,
    `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(callsPath)}, JSON.stringify(args) + "\\n", "utf8");
const readConfig = () => JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}, "utf8"));
const writeConfig = (value) => fs.writeFileSync(${JSON.stringify(configPath)}, JSON.stringify(value), "utf8");
const emit = (value) => process.stdout.write(JSON.stringify(value));
if (args[0] === "--version") {
  process.stdout.write("OpenClaw 2026.7.1-2");
} else if (args[0] === "config" && args[1] === "set") {
  const config = readConfig();
  const operations = JSON.parse(args[args.indexOf("--batch-json") + 1]);
  for (const operation of operations) {
    const parts = operation.path.replace(/^plugins\\.entries\\.agent-knock-knock\\./, "").split(".");
    let target = config;
    for (const part of parts.slice(0, -1)) target = target[part] ??= {};
    target[parts.at(-1)] = operation.value;
  }
  writeConfig(config);
} else if (args[0] === "config" && args[1] === "validate") {
  emit({ valid: true, warnings: [] });
} else if (args[0] === "config" && args[1] === "get") {
  emit(readConfig());
} else if (args[0] === "plugins" && args[1] === "inspect") {
  emit({
    plugin: {
      id: "agent-knock-knock",
      source: "/plugin/dist/src/openclaw-plugin.js",
      enabled: true,
      status: "loaded"
    },
    diagnostics: []
  });
} else if (args[0] === "skills" && args[1] === "info") {
  emit({
    name: "agent-knock-knock",
    eligible: true,
    disabled: false,
    blockedByAllowlist: false,
    blockedByAgentFilter: false
  });
} else if (args[0] === "health") {
  emit({ ok: true });
}
`,
    "utf8"
  );
  fs.chmodSync(filePath, 0o755);
}

function writeVersionExecutable(filePath: string, version: string): void {
  fs.writeFileSync(
    filePath,
    `#!${process.execPath}
process.stdout.write(${JSON.stringify(version)});
`,
    "utf8"
  );
  fs.chmodSync(filePath, 0o755);
}

function readCalls(filePath: string): string[][] {
  return fs.readFileSync(filePath, "utf8")
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
}

async function runCli(args: string[], env: NodeJS.ProcessEnv = {}) {
  const result = await runInProcessCli(args, {
    env: { ...process.env, ...env },
    runtimeLog: () => undefined
  });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}
