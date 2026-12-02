import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { utcProcessStart } from "./support/process-start.js";
import { randomUUID } from "node:crypto";
import fs, { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { readClaudeTerminalAgent } from "../src/claude-terminal-agent-observation.js";
import { createTerminalRuntimeCliAdapter } from "../src/terminal-runtime-cli-adapter.js";
import { createClaudeNativeConversationId } from "../src/claude-native-identity.js";
import { runCliCommandExecution } from "../src/cli-runtime-context.js";
import { observeClaudeTerminalRegistry, observeClaudeTerminalRegistryRow, observeClaudeTerminalWindow, type ClaudeTerminalRegistryRow } from "../src/claude-terminal-registry-observation.js";

async function fixture() {
  const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), "akk-terminal-registry-")));
  const configDir = path.join(root, "vendor-config"), sessions = path.join(configDir, "sessions");
  mkdirSync(sessions, { recursive: true, mode: 0o700 });
  const pid = process.pid;
  const processStart = utcProcessStart(pid), startedAt = Date.now();
  const row: ClaudeTerminalRegistryRow = { pid, kind: "interactive", sessionId: randomUUID(),
    cwd: root, startedAt, status: "idle" };
  const registry: Record<string, unknown> = { ...row, procStart: processStart, version: "2.1.295" };
  const file = path.join(sessions, `${pid}.json`);
  const save = () => writeFileSync(file, JSON.stringify(registry), { mode: 0o600 }); save();
  const read = (rows: readonly ClaudeTerminalRegistryRow[] = [row]) => observeClaudeTerminalRegistry({ configDir, pid, rows });
  return { root, configDir, sessions, row, registry, file, pid, processStart, save, read,
    cleanup: async () => { rmSync(root, { recursive: true, force: true }); } };
}

test("owned registry binds a vendor version and config root to the actual process without claiming a peer", async () => {
  const f = await fixture();
  try {
    const result = f.read();
    assert.deepEqual(result, { state: "verified", configDir: f.configDir, pid: f.pid, sessionId: f.row.sessionId,
      cwd: f.root, startedAt: f.row.startedAt, processStart: f.processStart, version: "2.1.295" });
    // No socket, messaging protocol, executable installation path or agent-side plugin is needed for version evidence.
    f.registry.peerProtocol = 999; f.registry.messagingSocketPath = "/missing/socket"; f.save();
    assert.equal(f.read().state, "verified");
    f.registry.status = "busy"; f.save();
    assert.equal(f.read([{ ...f.row, status: "waiting" }]).state, "verified");
    assert.equal(f.read([f.row, { ...f.row }]).state, "verified");
  } finally { await f.cleanup(); }
});

test("only missing registry metadata permits the old executable-version fallback", async () => {
  const f = await fixture();
  try {
    unlinkSync(f.file);
    assert.deepEqual(f.read(), { state: "absent" });
    writeFileSync(f.file, "{broken", { mode: 0o600 });
    assert.deepEqual(f.read(), { state: "invalid", reason: "invalid_registry" });
    f.save(); delete f.registry.startedAt; f.save();
    assert.deepEqual(f.read(), { state: "invalid", reason: "registry_mismatch" });
    assert.deepEqual(observeClaudeTerminalRegistry({ configDir: "relative", pid: f.pid, rows: [f.row] }),
      { state: "invalid", reason: "invalid_identity" });
  } finally { await f.cleanup(); }
});

test("same PID rows cannot overwrite different native sessions, directories or incarnations", async () => {
  const f = await fixture();
  try {
    for (const change of [{ sessionId: randomUUID() }, { cwd: path.join(f.root, "other") },
      { startedAt: f.row.startedAt! + 1 }, { kind: "background" }, { status: "" }]) {
      assert.deepEqual(f.read([f.row, { ...f.row, ...change }]), { state: "invalid", reason: "conflicting_rows" });
    }
    assert.deepEqual(f.read([]), { state: "invalid", reason: "invalid_identity" });
    assert.deepEqual(f.read([{ ...f.row, startedAt: undefined }]), { state: "invalid", reason: "invalid_identity" });
    assert.equal(f.read([f.row, { ...f.row, pid: f.pid + 1, sessionId: randomUUID() }]).state, "verified");
  } finally { await f.cleanup(); }
});

test("registry identity and version must match the selected agent-list row", async () => {
  const f = await fixture();
  try {
    const original = { ...f.registry };
    for (const change of [{ pid: f.pid + 1 }, { sessionId: randomUUID() }, { cwd: path.join(f.root, "other") },
      { startedAt: f.row.startedAt! + 1 }, { startedAt: String(f.row.startedAt) }, { version: "latest" }, { status: null }]) {
      Object.assign(f.registry, original, change); f.save();
      assert.deepEqual(f.read(), { state: "invalid", reason: "registry_mismatch" });
    }
    Object.assign(f.registry, original, { procStart: "Mon Jan 1 00:00:00 2001" }); f.save();
    assert.deepEqual(f.read(), { state: "invalid", reason: "process_changed" });
  } finally { await f.cleanup(); }
});

test("unsafe, redirected and oversized records never become trusted registry versions", async () => {
  const f = await fixture();
  try {
    for (const item of [f.configDir, f.sessions, f.file]) {
      chmodSync(item, item === f.file ? 0o666 : 0o777);
      assert.deepEqual(f.read(), { state: "invalid", reason: "unsafe_metadata" });
      chmodSync(item, item === f.file ? 0o600 : 0o700);
    }
    unlinkSync(f.file);
    const target = path.join(f.root, "redirected.json");
    writeFileSync(target, JSON.stringify(f.registry), { mode: 0o600 }); symlinkSync(target, f.file);
    assert.deepEqual(f.read(), { state: "invalid", reason: "unsafe_metadata" });
    unlinkSync(f.file); writeFileSync(f.file, " ".repeat(64 * 1024 + 1), { mode: 0o600 });
    assert.deepEqual(f.read(), { state: "invalid", reason: "invalid_registry" });
  } finally { await f.cleanup(); }
});

test("background-view evidence belongs only to this owned live foreground process and grants no native identity", async () => {
  const f = await fixture();
  const read = () => observeClaudeTerminalWindow({ configDir: f.configDir, pid: f.pid, cwd: f.root });
  try {
    assert.deepEqual(read(), { state: "verified", role: "ordinary" });
    f.registry.parkedJobId = "private-background-job"; f.save();
    assert.deepEqual(read(), { state: "verified", role: "background_view" });
    f.registry.parkedJobId = "5ee7cc49"; f.save();
    assert.deepEqual(read(), { state: "verified", role: "background_view", jobId: "5ee7cc49" });
    assert.deepEqual(f.read(), { state: "invalid", reason: "registry_mismatch" },
      "an interactive discovery row cannot turn a parked registry into native input authority");
    const original = { ...f.registry };
    for (const change of [{ parkedJobId: "" }, { parkedJobId: " " }, { parkedJobId: null }, { parkedJobId: "bad\nvalue" },
      { parkedJobId: "x".repeat(129) }, { pid: f.pid + 1 }, { kind: "bg" }, { cwd: os.tmpdir() },
      { pidDomain: "other-platform" }, { procStart: "Mon Jan 1 00:00:00 2001" }]) {
      for (const key of Object.keys(f.registry)) delete f.registry[key];
      Object.assign(f.registry, original, change); f.save();
      const observed = read();
      assert.equal(observed.state, "invalid", JSON.stringify(change));
      if ("procStart" in change) assert.deepEqual(observed, { state: "invalid", reason: "process_changed" });
    }
    Object.assign(f.registry, original); delete f.registry.pidDomain; f.save();
    chmodSync(f.file, 0o666);
    assert.deepEqual(read(), { state: "invalid", reason: "unsafe_metadata" });
    chmodSync(f.file, 0o600); unlinkSync(f.file);
    assert.deepEqual(read(), { state: "absent" });
    writeFileSync(f.file, "{broken", { mode: 0o600 });
    assert.deepEqual(read(), { state: "invalid", reason: "invalid_registry" });
    unlinkSync(f.file); const target = path.join(f.root, "parked.json");
    writeFileSync(target, JSON.stringify(original), { mode: 0o600 }); symlinkSync(target, f.file);
    assert.deepEqual(read(), { state: "invalid", reason: "unsafe_metadata" });
    assert.deepEqual(observeClaudeTerminalWindow({ configDir: f.configDir, pid: f.pid }),
      { state: "invalid", reason: "invalid_identity" });
  } finally { await f.cleanup(); }
});

test("targeted registry metadata is fresh and preserves legacy absence separately from invalid identity", async () => {
  const f = await fixture(), read = () => observeClaudeTerminalRegistryRow({ configDir: f.configDir, pid: f.pid });
  try {
    let observed = read(); assert.equal(observed.state, "verified");
    if (observed.state !== "verified") assert.fail("fixture metadata should be verified");
    assert.equal(observed.row.status, "idle"); assert.equal(observed.row.version, "2.1.295");
    f.registry.status = "waiting"; f.registry.waitingFor = "dialog open"; f.save();
    observed = read(); assert.equal(observed.state, "verified");
    if (observed.state !== "verified") assert.fail("fresh waiting metadata should be verified");
    assert.equal(observed.row.status, "waiting"); assert.equal(observed.row.waitingFor, "dialog open");
    const original = { ...f.registry };
    for (const change of [{ parkedJobId: "background-job" }, { kind: "bg" }, { kind: null },
      { pidDomain: "other-platform" }, { pid: f.pid + 1 }, { startedAt: undefined }, { sessionId: "invalid" },
      { procStart: "Mon Jan 1 00:00:00 2001" }]) {
      for (const key of Object.keys(f.registry)) delete f.registry[key];
      Object.assign(f.registry, original, change); f.save();
      assert.equal(read().state, "invalid", JSON.stringify(change));
    }
    Object.assign(f.registry, original); delete f.registry.kind; f.save();
    assert.deepEqual(read(), { state: "legacy" });
    chmodSync(f.file, 0o666);
    assert.deepEqual(read(), { state: "invalid", reason: "unsafe_metadata" }, "legacy kind cannot bypass owner checks");
    chmodSync(f.file, 0o600); unlinkSync(f.file);
    assert.deepEqual(read(), { state: "absent" });
  } finally { await f.cleanup(); }
});

test("an in-place update or atomic replacement during the registry read requires a fresh sample", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const read = () => observeClaudeTerminalRegistryRow({ configDir: f.configDir, pid: f.pid });
  for (const mode of ["rewrite", "replace"]) {
    f.registry.status = "idle"; f.save();
    const originalRead = fs.readSync;
    const hook = t.mock.method(fs, "readSync", (fd, buffer, offset, length, position) => {
      const bytesRead = originalRead(fd, buffer, offset, length, position);
      f.registry.status = "working";
      if (mode === "rewrite") f.save();
      else {
        writeFileSync(f.file + ".next", JSON.stringify(f.registry), { mode: 0o600 });
        fs.renameSync(f.file + ".next", f.file);
      }
      return bytesRead;
    });
    syncBuiltinESMExports();
    try { assert.deepEqual(read(), { state: "invalid", reason: "sample_changed" }, mode); }
    finally { hook.mock.restore(); syncBuiltinESMExports(); }
    const fresh = read();
    assert.equal(fresh.state === "verified" && fresh.row.status, "working");
  }
});

test("a failed ps probe leaves identity unverified and a later observation can recover", async t => {
  const f = await fixture();
  t.after(f.cleanup);
  const read = () => observeClaudeTerminalRegistryRow({ configDir: f.configDir, pid: f.pid });
  const hook = t.mock.method(childProcess, "spawnSync", () => ({
    error: Object.assign(new Error("timed out"), { code: "ETIMEDOUT" }), status: null, signal: "SIGTERM", stdout: "", stderr: ""
  }));
  syncBuiltinESMExports();
  try { assert.deepEqual(read(), { state: "invalid", reason: "process_observation_unavailable" }); }
  finally { hook.mock.restore(); syncBuiltinESMExports(); }
  assert.equal(read().state, "verified");
});

test("exact Claude runtime rows and versions avoid enumeration but never fall back from an invalid present registry", async () => {
  const f = await fixture();
  const nativeId = createClaudeNativeConversationId({ configDir: f.configDir, pid: f.pid,
    sessionId: f.row.sessionId!, processStart: f.processStart });
  try {
    for (const conversation of [nativeId, `terminal:v2:tmux:claude:akk:0.0:${f.pid}`]) {
      const runtime = createTerminalRuntimeCliAdapter({ options: {
        conversation, claudeHome: f.configDir, claudeBin: path.join(f.root, "nonexistent-reader")
      }, dependencies: {}, completion: { detectExactBound: () => ({ handled: false }), loadCodexContexts: async () => [] },
      identity: { resolveCurrent: async () => undefined, assertRuntime() {} }, workspace: { assertConfigured() {} } });
      assert.equal(runtime.loadClaudeAgentRows({ required: true })[0].sessionId, f.row.sessionId);
      assert.equal(runtime.agentVersionForRunningProcess("claude", f.pid), "2.1.295");
      f.registry.status = "busy"; f.save();
      assert.equal(runtime.loadClaudeAgentRows({ required: true })[0].status, "busy");
      f.registry.procStart = "Mon Jan 1 00:00:00 2001"; f.save();
      assert.throws(() => runtime.loadClaudeAgentRows({ required: true }), /claude_registry_process_changed/u);
      assert.equal(runtime.agentVersionForRunningProcess("claude", f.pid), undefined);
      f.registry.procStart = f.processStart; f.registry.status = "idle"; f.save();
    }
  } finally { await f.cleanup(); }
});

test("targeted terminal metadata rejects duplicate configured roots without choosing one authority", async () => {
  const f = await fixture(), other = path.join(f.root, "other-config");
  try {
    mkdirSync(path.join(other, "sessions"), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(other, "sessions", `${f.pid}.json`), JSON.stringify(f.registry), { mode: 0o600 });
    await runCliCommandExecution("status", {}, { runtimeLog() {}, env: { ...process.env,
      AKK_NATIVE_CLAUDE_CONFIG_DIRS: JSON.stringify([f.configDir, other]) } }, async () => {
      const observed = readClaudeTerminalAgent({}, f.pid);
      assert.deepEqual(observed?.errors, ["claude_registry_conflicting_roots"]);
      assert.deepEqual(observed?.rejectedPids, [f.pid]); assert.deepEqual(observed?.rows, []);
    });
  } finally { await f.cleanup(); }
});
