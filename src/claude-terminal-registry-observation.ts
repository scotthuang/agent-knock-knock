import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, type Stats } from "node:fs";
import path from "node:path";
import { validateClaudeNativeIdentity } from "./claude-native-identity.js";

export interface ClaudeTerminalRegistryRow {
  pid?: number;
  cwd?: string;
  kind?: string;
  sessionId?: string;
  startedAt?: number;
  status?: string;
}

export type ClaudeTerminalRegistryObservation =
  | { state: "verified"; configDir: string; pid: number; sessionId: string; cwd: string;
      startedAt: number; processStart: string; version: string }
  | { state: "absent" }
  | { state: "invalid"; reason: "invalid_identity" | "unsafe_metadata" | "invalid_registry"
      | "conflicting_rows" | "registry_mismatch" | "process_changed" | "registry_unavailable"
      | "sample_changed" | "process_observation_unavailable" };

export type ClaudeTerminalWindowObservation =
  | { state: "verified"; role: "background_view" | "ordinary" }
  | Exclude<ClaudeTerminalRegistryObservation, { state: "verified" }>;

export type ClaudeTerminalRegistryRowObservation =
  | { state: "verified"; row: ClaudeTerminalRegistryRow & {
      configDir: string; processStart: string; version: string; waitingFor?: string } }
  | { state: "legacy" }
  | Exclude<ClaudeTerminalRegistryObservation, { state: "verified" }>;

const MAX_REGISTRY_BYTES = 64 * 1024;
class RegistryError extends Error {
  constructor(readonly reason: Extract<ClaudeTerminalRegistryObservation, { state: "invalid" }>["reason"]) {
    super(reason);
  }
}
function absolute(value: unknown): value is string {
  return typeof value === "string" && path.isAbsolute(value) && value.length <= 4096
    && !/[\u0000-\u001f\u007f]/u.test(value);
}
function statusShape(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 128
    && !/[\u0000-\u001f\u007f]/u.test(value);
}
function owned(stat: Stats, kind: "file" | "directory"): void {
  if (typeof process.getuid !== "function" || stat.uid !== process.getuid() || (stat.mode & 0o022) !== 0
    || stat.isSymbolicLink() || !(kind === "file" ? stat.isFile() : stat.isDirectory())) {
    throw new RegistryError("unsafe_metadata");
  }
}
function readRegistry(configDir: string, pid: number): Record<string, unknown> {
  owned(lstatSync(configDir), "directory");
  owned(lstatSync(path.join(configDir, "sessions")), "directory");
  const file = path.join(configDir, "sessions", `${pid}.json`), before = lstatSync(file);
  owned(before, "file");
  if (before.size > MAX_REGISTRY_BYTES) throw new RegistryError("invalid_registry");
  let fd: number;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW); }
  catch { throw new RegistryError("registry_unavailable"); }
  try {
    const opened = fstatSync(fd); owned(opened, "file");
    if (opened.size > MAX_REGISTRY_BYTES) throw new RegistryError("invalid_registry");
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw new RegistryError("sample_changed");
    const bytes = Buffer.alloc(MAX_REGISTRY_BYTES + 1), count = readSync(fd, bytes, 0, bytes.length, 0);
    // Recheck the path as well as the bytes. Claude can atomically replace the file while our fd still reads the old one.
    let after: Stats;
    try { after = lstatSync(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new RegistryError("sample_changed");
      throw error;
    }
    owned(after, "file");
    if (count > MAX_REGISTRY_BYTES || after.size > MAX_REGISTRY_BYTES) throw new RegistryError("invalid_registry");
    if (after.dev !== opened.dev || after.ino !== opened.ino || count !== after.size ||
        before.size !== after.size || before.mtimeMs !== after.mtimeMs) throw new RegistryError("sample_changed");
    const parsed: unknown = JSON.parse(bytes.subarray(0, count).toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new RegistryError("invalid_registry");
    return parsed as Record<string, unknown>;
  } finally { closeSync(fd); }
}

type SelectedClaudeRow = ClaudeTerminalRegistryRow & { cwd: string; startedAt: number };
type VerifiedObservation = Extract<ClaudeTerminalRegistryObservation, { state: "verified" }>;

function selectExactRow(allRows: readonly ClaudeTerminalRegistryRow[], pid: number): SelectedClaudeRow {
  const rows = allRows.filter(row => row.pid === pid), row = rows[0];
  if (!row || row.kind !== "interactive" || !absolute(row.cwd)
    || !Number.isSafeInteger(row.startedAt) || (row.startedAt ?? 0) <= 0 || !statusShape(row.status)) {
    throw new RegistryError("invalid_identity");
  }
  if (rows.some(candidate => candidate.sessionId !== row.sessionId || candidate.cwd !== row.cwd
    || candidate.startedAt !== row.startedAt || candidate.kind !== "interactive" || !statusShape(candidate.status))) {
    throw new RegistryError("conflicting_rows");
  }
  return row as SelectedClaudeRow;
}

function bindRegistry(configDir: string, pid: number, registry: Record<string, unknown>, row: SelectedClaudeRow): VerifiedObservation {
  const processStart = typeof registry.procStart === "string" ? registry.procStart.trim().replace(/\s+/gu, " ") : "";
  let identity;
  try { identity = validateClaudeNativeIdentity({ configDir, pid,
    sessionId: String(registry.sessionId), processStart }); }
  catch { throw new RegistryError("invalid_identity"); }
  if (registry.pid !== pid || registry.sessionId !== row.sessionId || registry.cwd !== row.cwd
    || !Number.isSafeInteger(registry.startedAt) || registry.startedAt !== row.startedAt
    || !statusShape(registry.status) || typeof registry.version !== "string" || registry.version.length > 128
    || !/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/u.test(registry.version)) {
    throw new RegistryError("registry_mismatch");
  }
  return { state: "verified", ...identity, cwd: row.cwd, startedAt: row.startedAt, version: registry.version };
}

function assertCurrentProcess(identity: Pick<VerifiedObservation, "pid" | "processStart">): void {
  const result = spawnSync("/bin/ps", ["-p", String(identity.pid), "-o", "uid=", "-o", "lstart="], {
    encoding: "utf8", timeout: 2000, maxBuffer: 4096, env: { ...process.env, LC_ALL: "C", TZ: "UTC" }
  });
  const processInfo = result.stdout?.trim().replace(/\s+/gu, " ");
  if (!result.error && result.status === 1 && !processInfo && !result.stderr?.trim()) throw new RegistryError("process_changed");
  if (result.error || result.status !== 0 || !processInfo) throw new RegistryError("process_observation_unavailable");
  if (processInfo !== `${process.getuid?.()} ${identity.processStart}`) throw new RegistryError("process_changed");
}

function verifiedWindowRole(registry: Record<string, unknown>, pid: number, cwd: string): "background_view" | "ordinary" {
  if (registry.pid !== pid || registry.kind !== "interactive" || !absolute(registry.cwd)
    || realpathSync(registry.cwd) !== realpathSync(cwd)
    || (registry.pidDomain !== undefined && registry.pidDomain !== process.platform)) {
    throw new RegistryError("registry_mismatch");
  }
  const processStart = typeof registry.procStart === "string" ? registry.procStart.trim().replace(/\s+/gu, " ") : "";
  assertCurrentProcess({ pid, processStart });
  if (registry.parkedJobId !== undefined && (!statusShape(registry.parkedJobId)
    || !registry.parkedJobId.trim())) throw new RegistryError("invalid_registry");
  return registry.parkedJobId === undefined ? "ordinary" : "background_view";
}

/** Foreground display evidence only: never returns a session, job, socket or send authority. */
export function observeClaudeTerminalWindow(input: {
  configDir: string; pid: number; cwd?: string;
}): ClaudeTerminalWindowObservation {
  if (!absolute(input.configDir) || !Number.isSafeInteger(input.pid) || input.pid < 1 || !absolute(input.cwd)) {
    return { state: "invalid", reason: "invalid_identity" };
  }
  try {
    const registry = readRegistry(realpathSync(input.configDir), input.pid);
    return { state: "verified", role: verifiedWindowRole(registry, input.pid, input.cwd) };
  } catch (error) {
    if (error instanceof RegistryError) return { state: "invalid", reason: error.reason };
    if (error instanceof SyntaxError) return { state: "invalid", reason: "invalid_registry" };
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "absent" };
    return { state: "invalid", reason: "registry_unavailable" };
  }
}

/** Read-only version/root evidence; this does not verify a native socket or authorize sending. */
export function observeClaudeTerminalRegistry(input: {
  configDir: string;
  pid: number;
  rows: readonly ClaudeTerminalRegistryRow[];
}): ClaudeTerminalRegistryObservation {
  if (!absolute(input.configDir) || !Number.isSafeInteger(input.pid) || input.pid < 1) {
    return { state: "invalid", reason: "invalid_identity" };
  }
  try {
    const configDir = realpathSync(input.configDir), registry = readRegistry(configDir, input.pid);
    const row = selectExactRow(input.rows, input.pid);
    const bound = bindRegistry(configDir, input.pid, registry, row);
    assertCurrentProcess(bound);
    return bound;
  } catch (error) {
    if (error instanceof RegistryError) return { state: "invalid", reason: error.reason };
    if (error instanceof SyntaxError) return { state: "invalid", reason: "invalid_registry" };
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "absent" };
    return { state: "invalid", reason: "registry_unavailable" };
  }
}

/** Fresh one-PID metadata only; native socket authority and caller identity fences remain separate. */
export function observeClaudeTerminalRegistryRow(input: {
  configDir: string; pid: number;
}): ClaudeTerminalRegistryRowObservation {
  if (!absolute(input.configDir) || !Number.isSafeInteger(input.pid) || input.pid < 1) {
    return { state: "invalid", reason: "invalid_identity" };
  }
  try {
    const configDir = realpathSync(input.configDir), registry = readRegistry(configDir, input.pid);
    if (registry.kind !== undefined && registry.kind !== "interactive" || registry.parkedJobId !== undefined
      || registry.pidDomain !== undefined && registry.pidDomain !== process.platform) {
      throw new RegistryError("registry_mismatch");
    }
    // Older registries can omit kind. Verify their owner/process metadata before
    // allowing the legacy reader to supply interactive-kind evidence.
    const row = selectExactRow([{ ...registry, kind: "interactive" }], input.pid);
    const { state: _state, ...bound } = bindRegistry(configDir, input.pid, registry, row);
    assertCurrentProcess(bound);
    if (registry.kind === undefined) return { state: "legacy" };
    return { state: "verified", row: { ...bound, kind: "interactive", status: row.status,
      ...(statusShape(registry.waitingFor) ? { waitingFor: registry.waitingFor } : {}) } };
  } catch (error) {
    if (error instanceof RegistryError) return { state: "invalid", reason: error.reason };
    if (error instanceof SyntaxError) return { state: "invalid", reason: "invalid_registry" };
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { state: "absent" };
    return { state: "invalid", reason: "registry_unavailable" };
  }
}
