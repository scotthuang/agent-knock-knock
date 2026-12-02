import fs from "node:fs";
import path from "node:path";
import { isClaudeJobId } from "./claude-background-view.js";
import { verifiedClaudeBackgroundWorker } from "./claude-background-worker.js";
import { completionFromRecords, isClaudeRootHumanPrompt, readAcceptedClaudeContinuationSource, transcriptAnchorFromContext } from "./claude-local-transcript-provider.js";
import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { assertCurrentProcess, readOwnedClaudeArtifact, readRegistry } from "./claude-terminal-registry-observation.js";
import { claudeTranscriptFileId, resolveClaudeTranscriptHome, type ClaudeTranscriptAnchor } from "./claude-transcript-config.js";
import { orderClaudePrewrittenAttachments } from "./claude-transcript-record-order.js";
import type { TerminalCompletionEvidence, TerminalDurableCompletionRequest } from "./terminal-agent-adapter.js";
import { isRecord } from "./value-guards.js";

type AcceptedSource = NonNullable<ReturnType<typeof readAcceptedClaudeContinuationSource>>;
type Worker = NonNullable<ReturnType<typeof verifiedClaudeBackgroundWorker>>;

function recordsFromJsonl(text: string): Record<string, unknown>[] {
  if (!text.endsWith("\n")) throw new Error("incomplete Claude continuation artifact");
  return text.trimEnd().split("\n").filter(line => line.trim()).map(line => {
    const record: unknown = JSON.parse(line);
    if (!isRecord(record)) throw new Error("invalid Claude continuation record");
    return record;
  });
}

function parkedJobId(anchor: ClaudeTranscriptAnchor, root: string, version?: string): string | undefined {
  const row = readRegistry(root, anchor.pid);
  if (row.pid !== anchor.pid || row.sessionId !== anchor.session_id || row.startedAt !== anchor.agent_started_at_ms ||
      row.kind !== "interactive" || row.pidDomain !== process.platform || row.cwd !== anchor.cwd ||
      version !== undefined && row.version !== version ||
      typeof row.procStart !== "string" || Date.parse(row.procStart + " UTC") > anchor.agent_started_at_ms ||
      !isClaudeJobId(row.parkedJobId)) return undefined;
  assertCurrentProcess({ pid: anchor.pid, processStart: row.procStart.trim().replace(/\s+/gu, " ") });
  return row.parkedJobId;
}

function firstJobCompletion(root: string, jobId: string, worker: Worker): number | undefined {
  if (!worker.firstTerminalAt) return undefined;
  const timeline = recordsFromJsonl(readOwnedClaudeArtifact(root, ["jobs", jobId, "timeline.jsonl"], 4 * 1024 * 1024).text);
  const first = timeline.find(row => row.state !== "working" && row.state !== "waiting");
  return first?.state === "done" && first.at === worker.firstTerminalAt ? Date.parse(worker.firstTerminalAt) : undefined;
}

function sourceStamp(root: string, source: AcceptedSource): string | undefined {
  const parts = source.anchor.relative_path.split(path.sep);
  if (parts.length !== 2 || !parts[0] || parts[0] === ".." || parts[0] === "." ||
      parts[1] !== source.anchor.session_id + ".jsonl") return undefined;
  const dir = path.join(root, "projects", parts[0]);
  for (const directory of [root, path.dirname(dir), dir]) {
    const info = fs.lstatSync(directory);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) return undefined;
  }
  const stat = fs.lstatSync(path.join(dir, parts[1])), id = `${stat.dev}:${stat.ino}`;
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || stat.size !== source.sourceBytes ||
      claudeTranscriptFileId(source.anchor.session_id, id) !== source.receipt.metadata?.transcript_file_id) return undefined;
  return `${id}:${stat.size}:${stat.ctimeMs}`;
}

function readWorkerTurn(root: string, source: AcceptedSource, worker: Worker, jobDone: number) {
  const { receipt, anchor, marker } = source, project = path.dirname(anchor.relative_path);
  const filename = worker.sessionId + ".jsonl", projectRoot = path.join(root, "projects");
  // Session-directory moves or two plausible transcript files cannot establish a unique handoff.
  const candidates = fs.readdirSync(projectRoot, { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && fs.existsSync(path.join(projectRoot, entry.name, filename)));
  if (candidates.length !== 1 || candidates[0].name !== project) return undefined;
  const artifact = readOwnedClaudeArtifact(root, ["projects", project, filename], 64 * 1024 * 1024, true);
  const records = orderClaudePrewrittenAttachments(recordsFromJsonl(artifact.text));
  const prompts = records.filter(row => row.uuid === receipt.acceptanceId), prompt = prompts[0];
  if (prompts.length !== 1 || prompt.timestamp !== receipt.acceptedAt || prompt.version !== worker.version ||
      records.some(row => row.type === "continued-in")) return undefined;
  const start = records.indexOf(prompt), next = records.slice(start + 1).find(isClaudeRootHumanPrompt);
  if (next && !(Date.parse(String(next.timestamp)) > jobDone)) return undefined;
  const completion = completionFromRecords({
    records, sessionId: worker.sessionId, cwd: anchor.cwd, expectedRequestHash: receipt.requestHash,
    expectedPromptUuid: receipt.acceptanceId, transcriptFileId: claudeTranscriptFileId(worker.sessionId, `${artifact.stat.dev}:${artifact.stat.ino}`)
  }, { allowClosedToolBatches: true, requireVerifiableCompletionSignal: true });
  if (completion?.outcome !== "success") return undefined;
  const messageId = completion.metadata?.assistant_message_id;
  const turn = records.slice(start, next ? records.indexOf(next) : undefined);
  const endings = turn.filter(row => row.type === "assistant" && isRecord(row.message) && row.message.stop_reason === "end_turn");
  if (endings.some(row => !isRecord(row.message) || row.message.id !== messageId)) return undefined;
  const final = endings.at(-1);
  const finalTime = Date.parse(String(final?.timestamp)), handoff = Date.parse(String(marker.timestamp));
  if (!(finalTime >= handoff && finalTime <= jobDone && finalTime >= worker.startedAt &&
      Date.parse(String(completion.timestamp)) >= finalTime)) return undefined;
  return { completion, filename: path.join(projectRoot, project, filename), stat: artifact.stat };
}

interface BackgroundJob {
  root: string;
  anchor: ClaudeTranscriptAnchor;
  target: { jobId: string; cwd: string };
  worker: Worker;
}

function locateParkedWorker(request: TerminalDurableCompletionRequest, claudeHome?: string): BackgroundJob | undefined {
  const anchor = transcriptAnchorFromContext(request.context);
  if (!anchor?.config_dir || anchor.session_id !== request.sessionId || anchor.cwd !== request.cwd) return undefined;
  const root = resolveClaudeTranscriptHome({ claudeHome, anchoredConfigDir: anchor.config_dir });
  const jobId = parkedJobId(anchor, root);
  if (!jobId) return undefined;
  const target = { jobId, cwd: anchor.cwd }, worker = verifiedClaudeBackgroundWorker(root, target);
  // Avoid reading two large transcripts on every poll of a still-working job.
  return worker?.firstTerminalAt && worker.pid !== anchor.pid ? { root, anchor, target, worker } : undefined;
}

function confirmedJobEnd(job: BackgroundJob, source: AcceptedSource): number | undefined {
  const { worker, root, target, anchor } = job, successor = source.marker.continuedInSessionId;
  if (!isClaudeNativeUuid(successor) || successor !== worker.sessionId || successor === anchor.session_id ||
      worker.version !== source.receipt.metadata?.claude_version) return undefined;
  const jobDone = firstJobCompletion(root, target.jobId, worker);
  const accepted = Date.parse(String(source.receipt.acceptedAt)), started = Date.parse(worker.jobCreatedAt);
  const continued = Date.parse(String(source.marker.timestamp));
  return jobDone !== undefined && accepted <= started && started <= continued && continued <= jobDone ? jobDone : undefined;
}

function sameWorker(job: BackgroundJob): boolean {
  const { root, target, worker, anchor } = job;
  if (parkedJobId(anchor, root, worker.version) !== target.jobId) return false;
  const other = verifiedClaudeBackgroundWorker(root, target, worker.sessionId);
  return !!other && other.pid === worker.pid && other.processStart === worker.processStart &&
    other.startedAt === worker.startedAt && other.jobCreatedAt === worker.jobCreatedAt &&
    other.firstTerminalAt === worker.firstTerminalAt && other.version === worker.version;
}

/** Completion only. No daemon/socket access and no background input authority. */
export function detectClaudeBackgroundContinuationCompletion(request: TerminalDurableCompletionRequest, options: {
  claudeHome?: string; acceptanceEvidence: unknown;
}): TerminalCompletionEvidence | undefined {
  try {
    const job = locateParkedWorker(request, options.claudeHome);
    if (!job) return undefined;
    const source = readAcceptedClaudeContinuationSource(request, options);
    if (!source) return undefined;
    const jobDone = confirmedJobEnd(job, source), original = sourceStamp(job.root, source);
    if (!original || jobDone === undefined) return undefined;
    const turn = readWorkerTurn(job.root, source, job.worker, jobDone);
    if (!turn || sourceStamp(job.root, source) !== original || !sameWorker(job)) return undefined;
    const after = fs.lstatSync(turn.filename);
    if (after.dev !== turn.stat.dev || after.ino !== turn.stat.ino || after.ctimeMs !== turn.stat.ctimeMs) return undefined;
    return { ...turn.completion, metadata: { ...turn.completion.metadata, match: "claude_background_continuation",
      completion_scope: "accepted_background_continuation", session_id: job.anchor.session_id,
      background_session_id: job.worker.sessionId, background_job_id: job.target.jobId, background_worker_pid: job.worker.pid } };
  } catch { return undefined; }
}
