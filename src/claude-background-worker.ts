import fs from "node:fs";
import path from "node:path";
import { isClaudeJobId } from "./claude-background-view.js";
import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { assertCurrentProcess, readOwnedClaudeArtifact, readRegistry } from "./claude-terminal-registry-observation.js";
import { isRecord } from "./value-guards.js";

interface VerifiedBackgroundWorker {
  pid: number;
  sessionId: string;
  startedAt: number;
  processStart: string;
  version: string;
  jobCreatedAt: string;
  firstTerminalAt?: string;
}

type DisplayedJob = { jobId: string; cwd: string };

function readDaemonJob(configDir: string, target: DisplayedJob, expectedSessionId?: string) {
  const file = readOwnedClaudeArtifact(configDir, ["jobs", target.jobId, "state.json"], 1024 * 1024);
  const job: unknown = JSON.parse(file.text);
  if (!isRecord(job) || job.backend !== "daemon" || job.interactiveLineage !== true || job.cwd !== target.cwd) return undefined;
  if (!isClaudeNativeUuid(job.sessionId) || job.resumeSessionId !== job.sessionId ||
      expectedSessionId !== undefined && job.sessionId !== expectedSessionId) return undefined;
  if (typeof job.createdAt !== "string" || !Number.isFinite(Date.parse(job.createdAt)) || typeof job.cliVersion !== "string") return undefined;
  return { sessionId: job.sessionId, version: job.cliVersion, jobCreatedAt: job.createdAt,
    ...(typeof job.firstTerminalAt === "string" ? { firstTerminalAt: job.firstTerminalAt } : {}) };
}

function verifyWorkerProcess(pid: number, row: Record<string, unknown>): { pid: number; processStart: string; startedAt: number } | undefined {
  if (row.pid !== pid || row.pidDomain !== process.platform || typeof row.procStart !== "string" ||
      !Number.isSafeInteger(row.startedAt) || Number(row.startedAt) <= 0) return undefined;
  const processStart = row.procStart.trim().replace(/\s+/gu, " "), startedAt = Number(row.startedAt);
  if (!(Date.parse(processStart + " UTC") <= startedAt)) return undefined;
  assertCurrentProcess({ pid, processStart });
  return { pid, processStart, startedAt };
}

/** Passive evidence about a daemon job. The short job id is never a session or input target. */
export function verifiedClaudeBackgroundWorker(configDir: string, target: DisplayedJob,
  expectedSessionId?: string): VerifiedBackgroundWorker | undefined {
  if (!isClaudeJobId(target.jobId)) return undefined;
  try {
    const job = readDaemonJob(configDir, target, expectedSessionId);
    if (!job) return undefined;
    const rows = fs.readdirSync(path.join(configDir, "sessions")).filter(name => /^\d+\.json$/u.test(name));
    if (rows.length > 4096) return undefined;
    let worker: VerifiedBackgroundWorker | undefined;
    for (const name of rows) {
      const pid = Number.parseInt(name, 10), row = readRegistry(configDir, pid);
      if (row.jobId !== target.jobId && row.sessionId !== job.sessionId) continue;
      if (worker || row.kind !== "bg" || row.jobId !== target.jobId || row.sessionId !== job.sessionId ||
          row.cwd !== target.cwd || row.version !== job.version) return undefined;
      const process = verifyWorkerProcess(pid, row);
      if (!process) return undefined;
      worker = { ...job, ...process };
    }
    return worker;
  } catch { return undefined; }
}
