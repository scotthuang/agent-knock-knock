import fs from "node:fs";
import path from "node:path";
import { isClaudeJobId } from "./claude-background-view.js";
import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { assertCurrentProcess, readOwnedClaudeArtifact, readRegistry } from "./claude-terminal-registry-observation.js";
import { isRecord } from "./value-guards.js";

type DisplayedJob = { jobId: string; cwd: string };

function readJobManifest(configDir: string, jobId: string): Record<string, unknown> {
  const file = readOwnedClaudeArtifact(configDir, ["jobs", jobId, "state.json"], 1024 * 1024);
  const job: unknown = JSON.parse(file.text);
  if (!isRecord(job)) throw new Error("invalid Claude daemon job");
  return job;
}

/** A handoff records a full session UUID, not a short job ID. Join on the full manifest field. */
export function findClaudeContinuationJobId(configDir: string, sessionId: string): string | undefined {
  const names = fs.readdirSync(path.join(configDir, "jobs")).filter(isClaudeJobId);
  if (names.length > 1024) return undefined;
  let match: string | undefined;
  for (const name of names) {
    let manifest: Record<string, unknown>;
    try { manifest = readJobManifest(configDir, name); }
    catch (error) {
      // A leftover empty job directory has no manifest claiming any session.
      if ((error as NodeJS.ErrnoException).code === "ENOENT" &&
          fs.readdirSync(path.join(configDir, "jobs", name)).length === 0) continue;
      throw error;
    }
    if (manifest.sessionId !== sessionId) continue;
    if (match) return undefined;
    match = name;
  }
  return match;
}

function readDaemonJob(configDir: string, target: DisplayedJob, expectedSessionId?: string) {
  const job = readJobManifest(configDir, target.jobId);
  if (job.backend !== "daemon" || job.interactiveLineage !== true || job.cwd !== target.cwd) return undefined;
  if (!isClaudeNativeUuid(job.sessionId) || job.resumeSessionId !== job.sessionId ||
      expectedSessionId !== undefined && job.sessionId !== expectedSessionId ||
      job.daemonShort !== undefined && job.daemonShort !== target.jobId) return undefined;
  if (typeof job.createdAt !== "string" || !Number.isFinite(Date.parse(job.createdAt)) || typeof job.cliVersion !== "string") return undefined;
  return { sessionId: job.sessionId, version: job.cliVersion, jobCreatedAt: job.createdAt,
    ...(typeof job.firstTerminalAt === "string" ? { firstTerminalAt: job.firstTerminalAt } : {}),
    done: job.state === "done",
    ...(job.daemonShort === target.jobId && typeof job.linkScanPath === "string"
      ? { manifestTranscript: job.linkScanPath } : {}) };
}

function verifyWorkerProcess(pid: number, row: Record<string, unknown>) {
  if (row.pid !== pid || row.pidDomain !== process.platform || typeof row.procStart !== "string" ||
      !Number.isSafeInteger(row.startedAt) || Number(row.startedAt) <= 0) return undefined;
  const processStart = row.procStart.trim().replace(/\s+/gu, " "), startedAt = Number(row.startedAt);
  if (!(Date.parse(processStart + " UTC") <= startedAt)) return undefined;
  assertCurrentProcess({ pid, processStart });
  return { pid, processStart, startedAt };
}

/** An absent worker row can leave a durable job. A conflicting or replaced worker cannot. */
export function observeClaudeBackgroundJob(configDir: string, target: DisplayedJob, expectedSessionId?: string) {
  if (!isClaudeJobId(target.jobId)) return undefined;
  try {
    const job = readDaemonJob(configDir, target, expectedSessionId);
    if (!job) return undefined;
    const rows = fs.readdirSync(path.join(configDir, "sessions")).filter(name => /^\d+\.json$/u.test(name));
    if (rows.length > 4096) return undefined;
    let worker: ReturnType<typeof verifyWorkerProcess>;
    for (const name of rows) {
      const pid = Number.parseInt(name, 10), row = readRegistry(configDir, pid);
      if (row.jobId !== target.jobId && row.sessionId !== job.sessionId) continue;
      if (worker || row.kind !== "bg" || row.jobId !== target.jobId || row.sessionId !== job.sessionId ||
          row.cwd !== target.cwd || row.version !== job.version) return undefined;
      worker = verifyWorkerProcess(pid, row);
      if (!worker) return undefined;
    }
    return { ...job, worker };
  } catch { return undefined; }
}

/** Passive evidence about a live daemon worker. The short job id is never a session or input target. */
export function verifiedClaudeBackgroundWorker(configDir: string, target: DisplayedJob, expectedSessionId?: string) {
  const job = observeClaudeBackgroundJob(configDir, target, expectedSessionId);
  if (!job?.worker) return undefined;
  return { ...job.worker, sessionId: job.sessionId, version: job.version, jobCreatedAt: job.jobCreatedAt,
    ...(job.firstTerminalAt === undefined ? {} : { firstTerminalAt: job.firstTerminalAt }) };
}
