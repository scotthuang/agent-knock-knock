import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { verifiedClaudeBackgroundWorker } from "./claude-background-worker.js";
import type { ClaudeBackgroundView } from "./claude-background-view.js";
import type { ClaudeAgentRow } from "./claude-terminal-agent-adapter.js";
import { resolveExecutable } from "./cli-command-runtime.js";
import { cliEnv, cliRuntimeLog } from "./cli-runtime-context.js";
import { claudeReaderConfiguration, claudeReaderDiagnostic, claudeReaderNextAction,
  type ClaudeReaderDiagnostic } from "./claude-reader-configuration.js";
import { observeClaudeTerminalRegistry, observeClaudeTerminalRegistryRow, observeClaudeTerminalWindow } from "./claude-terminal-registry-observation.js";
import { isRecord, nonBlankString } from "./value-guards.js";
import { CLAUDE_OBSERVATION_TEMPORARILY_UNAVAILABLE } from "./terminal-submission-facts.js";
import { CLAUDE_AGENT_READER_TIMEOUT_MS, ClaudeAgentReaderError, claudeAgentReaderFailure,
  completedClaudeAgentDiscovery, parseClaudeAgentList, readClaudeAgentDiscovery } from "./claude-agent-discovery-cache.js";

export interface ClaudeTerminalAgentObservation {
  rows: ClaudeAgentRow[]; rejectedPids: number[]; errors: string[];
  reader?: ClaudeReaderDiagnostic;
  next_action?: string;
}

export function claudeTerminalObservationFailure(result: ClaudeTerminalAgentObservation): string {
  const reader = result.reader ? `; reader=${JSON.stringify(result.reader.executable)} source=${result.reader.source}` : "";
  const hint = result.next_action ? "; check AKK_NATIVE_CLAUDE_BIN in the environment that starts this Host (a separate shell export does not update a running Host)" : "";
  return `Claude agent session observation failed (${result.errors.join(", ")}${reader})${hint}; refusing to treat the process as a virgin session`;
}

/** Read failures are not negative process evidence. Identity conflicts remain non-retryable here. */
export function claudeTerminalObservationError(result: ClaudeTerminalAgentObservation): Error {
  const temporary = result.errors.length > 0 && result.errors.every(code =>
    ["claude_reader_failed", "claude_reader_unavailable", "claude_reader_timeout", "claude_reader_nonzero_exit",
      "claude_reader_output_limit", "claude_registry_registry_unavailable",
      "claude_registry_sample_changed", "claude_registry_process_observation_unavailable",
      "claude_discovery_snapshot_unavailable"].includes(code));
  return Object.assign(new Error(claudeTerminalObservationFailure(result)), {
    code: temporary ? CLAUDE_OBSERVATION_TEMPORARILY_UNAVAILABLE : "claude_observation_verification_failed"
  });
}
/** Static fixtures never gain registry authority from caller-supplied metadata. */
export function normalizeClaudeAgentRows(rows: readonly unknown[]): ClaudeAgentRow[] {
  return rows.flatMap((row): ClaudeAgentRow[] => {
    if (!isRecord(row) || !Number.isSafeInteger(Number(row.pid)) || Number(row.pid) < 1) return [];
    return [{ pid: Number(row.pid),
      ...(nonBlankString(row.cwd) ? { cwd: nonBlankString(row.cwd) } : {}),
      ...(nonBlankString(row.kind) ? { kind: nonBlankString(row.kind) } : {}),
      ...(nonBlankString(row.sessionId) ? { sessionId: nonBlankString(row.sessionId) } : {}),
      ...(Number.isSafeInteger(Number(row.startedAt)) && Number(row.startedAt) > 0
        ? { startedAt: Number(row.startedAt) } : {}),
      ...(nonBlankString(row.status) ? { status: nonBlankString(row.status) } : {}),
      ...(nonBlankString(row.waitingFor) ? { waitingFor: nonBlankString(row.waitingFor) } : {}) }];
  });
}
function canonicalRoot(root: string): string {
  try { return fs.realpathSync(root); } catch { return root; }
}
/** Unknown and conflicting roots keep generic guidance; this never bypasses reader authority. */
export function claudeTerminalWindowRole(options: Readonly<Record<string, unknown>>, pid: number,
  cwd?: string): ClaudeBackgroundView | undefined {
  if (!cwd || ["processesJson", "terminalsJson", "terminalScreensJson", "claudeAgentsJson"]
    .some(key => options[key] !== undefined)) return undefined;
  try {
    const roots = [...new Set(claudeReaderConfiguration(options).configDirs.map(canonicalRoot))];
    const observed = roots.map(root => ({ root, window: observeClaudeTerminalWindow({ configDir: root, pid, cwd }) }))
      .filter(entry => entry.window.state !== "absent");
    if (observed.length !== 1) return undefined;
    const { root, window } = observed[0];
    if (window.state !== "verified" || window.role !== "background_view") return undefined;
    const worker = window.jobId ? verifiedClaudeBackgroundWorker(root, { jobId: window.jobId, cwd }) : undefined;
    return { window_role: window.role, foreground_pid: pid, ...(window.jobId ? { job_id: window.jobId } : {}),
      ...(worker ? { worker_pid: worker.pid } : {}) };
  } catch { return undefined; }
}
function resolveReader(reader: string): string {
  try {
    const executable = resolveExecutable(reader);
    fs.accessSync(executable, fs.constants.X_OK);
    if (!fs.statSync(executable).isFile()) throw new Error("not executable file");
    return executable;
  } catch { throw new Error("claude_reader_unavailable"); }
}
function readerRows(reader: string, root: string, outputs?: ReadonlyMap<string, string | Error>, discoverySnapshot = false): ClaudeAgentRow[] {
  const cached = outputs?.get(root) ?? (discoverySnapshot ? completedClaudeAgentDiscovery(root, reader) : undefined);
  if (cached instanceof Error) throw cached;
  if (discoverySnapshot && cached === undefined) throw new Error("claude_discovery_snapshot_unavailable");
  let output = cached;
  if (output === undefined) {
    const started = performance.now();
    const command = spawnSync(reader, ["agents", "--json", "--all"], {
      encoding: "utf8", timeout: CLAUDE_AGENT_READER_TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: 10 * 1024 * 1024,
      env: { ...cliEnv(), CLAUDE_CONFIG_DIR: root }
    });
    if (command.error || command.status !== 0) {
      throw claudeAgentReaderFailure(command.error ?? { code: command.status }, Math.round(performance.now() - started));
    }
    output = command.stdout;
  }
  return normalizeClaudeAgentRows(parseClaudeAgentList(output, true)).filter(row => !row.kind || row.kind === "interactive");
}
function bindRegistryRows(root: string, legacyRoot: string, pid: number, rows: ClaudeAgentRow[]): ClaudeAgentRow[] {
  const registry = observeClaudeTerminalRegistry({ configDir: root, pid, rows });
  if (registry.state === "invalid") throw new Error(`claude_registry_${registry.reason}`);
  if (registry.state === "absent") {
    if (root !== legacyRoot) throw new Error("claude_registry_root_unverified");
    return rows;
  }
  return rows.map(row => ({ ...row, configDir: registry.configDir, version: registry.version,
    processStart: registry.processStart }));
}
/** Never infer a session directory from the reader's install layout. */
export function readClaudeTerminalAgents(options: Readonly<Record<string, unknown>>): ClaudeTerminalAgentObservation {
  return readTerminalAgents(options);
}

/** List shares reader output with the native catalog; every registry binding is still verified. */
export async function readClaudeTerminalAgentsForDiscovery(options: Readonly<Record<string, unknown>>): Promise<ClaudeTerminalAgentObservation> {
  let config: ReturnType<typeof claudeReaderConfiguration>, reader: string;
  try { config = claudeReaderConfiguration(options); reader = resolveReader(config.reader); }
  catch { return readTerminalAgents(options); }
  const outputs = new Map<string, string | Error>();
  await Promise.all([...new Set(config.configDirs.map(canonicalRoot))].map(async root => {
    try { outputs.set(root, await readClaudeAgentDiscovery(root, reader)); }
    catch (error) { outputs.set(root, claudeAgentReaderFailure(error)); }
  }));
  return readTerminalAgents(options, outputs);
}

function readTerminalAgents(options: Readonly<Record<string, unknown>>,
  outputs?: ReadonlyMap<string, string | Error>): ClaudeTerminalAgentObservation {
  const result: ClaudeTerminalAgentObservation = { rows: [], rejectedPids: [], errors: [] };
  const fail = (code: string, error?: unknown) => {
    if (result.errors.includes(code)) return;
    result.errors.push(code);
    result.next_action = claudeReaderNextAction(result.errors);
    cliRuntimeLog("warn", "claude_agents_list_failed", { code,
      ...(error instanceof ClaudeAgentReaderError && error.elapsedMs !== undefined
        ? { elapsed_ms: error.elapsedMs, timeout_ms: CLAUDE_AGENT_READER_TIMEOUT_MS } : {}),
      ...(result.reader ? { reader: result.reader } : {}),
      ...(result.next_action ? { next_action: result.next_action } : {}) });
  };
  let config: ReturnType<typeof claudeReaderConfiguration>;
  let legacyRoot: string;
  try {
    config = claudeReaderConfiguration(options);
    result.reader = claudeReaderDiagnostic(config);
    legacyRoot = canonicalRoot(claudeReaderConfiguration({ ...options,
      claudeHome: options.claudeHome ?? cliEnv().CLAUDE_CONFIG_DIR ??
        path.join(cliEnv().HOME ?? os.homedir(), ".claude") }).configDirs[0]);
  } catch { fail("claude_reader_invalid_configuration"); return result; }
  let reader: string;
  try { reader = resolveReader(config.reader); }
  catch { fail("claude_reader_unavailable"); return result; }
  const sources = new Map<number, Set<string>>();
  for (const root of new Set(config.configDirs.map(canonicalRoot))) {
    let rows: ClaudeAgentRow[];
    try { rows = readerRows(reader, root, outputs, options.listDiscoverySnapshot === true); }
    catch (error) { fail((error as Error).message, error); continue; }
    for (const pid of new Set(rows.map(row => row.pid!))) {
      const locations = sources.get(pid) ?? new Set<string>();
      locations.add(root); sources.set(pid, locations);
      try { result.rows.push(...bindRegistryRows(root, legacyRoot, pid, rows.filter(row => row.pid === pid))); }
      catch (error) { result.rejectedPids.push(pid); fail((error as Error).message); }
    }
  }
  for (const [pid, roots] of sources) {
    if (roots.size > 1) { result.rejectedPids.push(pid); fail("claude_registry_conflicting_roots"); }
  }
  result.rejectedPids = [...new Set(result.rejectedPids)];
  result.rows = result.rows.filter(row => !result.rejectedPids.includes(row.pid!));
  return result;
}

/** Exact-target metadata never enumerates agents, and invalid present records never fall back. */
export function readClaudeTerminalAgent(options: Readonly<Record<string, unknown>>,
  pid: number): ClaudeTerminalAgentObservation | undefined {
  let config: ReturnType<typeof claudeReaderConfiguration>;
  try { config = claudeReaderConfiguration(options); }
  catch { return { rows: [], rejectedPids: [pid], errors: ["claude_reader_invalid_configuration"] }; }
  const observations = [...new Set(config.configDirs.map(canonicalRoot))]
    .map(configDir => observeClaudeTerminalRegistryRow({ configDir, pid }));
  const invalid = observations.find(observation => observation.state === "invalid");
  const present = observations.filter(observation => observation.state !== "absent");
  const errors = invalid?.state === "invalid" ? [`claude_registry_${invalid.reason}`]
    : present.length > 1 ? ["claude_registry_conflicting_roots"] : [];
  if (errors.length) return { rows: [], rejectedPids: [pid], errors, reader: claudeReaderDiagnostic(config) };
  const selected = present[0];
  if (!selected || selected.state === "legacy") return undefined;
  return { rows: selected.state === "verified" ? [selected.row] : [], rejectedPids: [], errors: [],
    reader: claudeReaderDiagnostic(config) };
}
