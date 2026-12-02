import fs from "node:fs";
import path from "node:path";
import { isClaudeJobId, type ClaudeBackgroundView } from "./claude-background-view.js";
import { findClaudeContinuationJobId, observeClaudeBackgroundJob } from "./claude-background-worker.js";
import { completionFromRecords, isClaudeRootHumanPrompt, readAcceptedClaudeContinuationSource, transcriptAnchorFromContext } from "./claude-local-transcript-provider.js";
import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { assertCurrentProcess, readOwnedClaudeArtifact, readRegistry } from "./claude-terminal-registry-observation.js";
import { claudeTranscriptFileId, ClaudeTranscriptSampleChanged, resolveClaudeTranscriptHome, type ClaudeTranscriptAnchor } from "./claude-transcript-config.js";
import { orderClaudePrewrittenAttachments } from "./claude-transcript-record-order.js";
import type { TerminalCompletionEvidence, TerminalDurableCompletionRequest } from "./terminal-agent-adapter.js";
import { isRecord, nonBlankString, recordValue } from "./value-guards.js";

type AcceptedSource = NonNullable<ReturnType<typeof readAcceptedClaudeContinuationSource>>;
type BackgroundJob = NonNullable<ReturnType<typeof observeClaudeBackgroundJob>>;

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

function firstJobCompletion(root: string, jobId: string, job: BackgroundJob): number | undefined {
  if (!job.firstTerminalAt) return undefined;
  const timeline = recordsFromJsonl(readOwnedClaudeArtifact(root, ["jobs", jobId, "timeline.jsonl"], 4 * 1024 * 1024).text);
  const first = timeline.find(row => row.state !== "working" && row.state !== "waiting");
  return first?.state === "done" && first.at === job.firstTerminalAt ? Date.parse(job.firstTerminalAt) : undefined;
}

function sourceUnchanged(root: string, source: AcceptedSource): boolean {
  const parts = source.anchor.relative_path.split(path.sep);
  if (parts.length !== 2 || !parts[0] || parts[0] === ".." || parts[0] === "." ||
      parts[1] !== source.anchor.session_id + ".jsonl") return false;
  const dir = path.join(root, "projects", parts[0]);
  for (const directory of [root, path.dirname(dir), dir]) {
    const info = fs.lstatSync(directory);
    if (!info.isDirectory() || info.uid !== process.getuid?.() || (info.mode & 0o022)) return false;
  }
  const stat = fs.lstatSync(path.join(dir, parts[1])), id = `${stat.dev}:${stat.ino}`;
  if (!stat.isFile() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) ||
      claudeTranscriptFileId(source.anchor.session_id, id) !== source.receipt.metadata?.transcript_file_id) return false;
  if (stat.ctimeMs !== source.sourceChangeTimeMs || stat.size !== source.sourceBytes)
    throw new ClaudeTranscriptSampleChanged("Claude continuation source changed during observation");
  return true;
}

type WorkerRecord = Record<string, unknown>;

function uniqueWorkerRecordIndex(records: WorkerRecord[], uuid: unknown): number {
  if (!isClaudeNativeUuid(uuid)) return -1;
  const first = records.findIndex(record => record.uuid === uuid);
  if (first >= 0 && records.some((record, index) => index > first && record.uuid === uuid)) {
    throw new Error("ambiguous Claude background transcript UUID");
  }
  return first;
}

function isWorkerStartupNotice(record: WorkerRecord, sessionId: string): boolean {
  return record.type === "system" && record.subtype === "informational" && record.level === "notice" &&
    record.sessionKind === "bg" && record.sessionId === sessionId && record.entrypoint === "cli" &&
    record.isSidechain === false && record.isMeta === false && record.agentId === undefined &&
    record.message === undefined && typeof record.content === "string";
}

/** A daemon can write its startup notice before copying the accepted prompt and its attachments. */
function orderWorkerStartupNotice(records: WorkerRecord[], source: AcceptedSource, sessionId: string): WorkerRecord[] {
  const start = records.findIndex(record => record.uuid === source.receipt.acceptanceId);
  if (start <= 0) return records;
  const first = records.slice(start + 1).find(record => record.type === "assistant" || isClaudeRootHumanPrompt(record));
  if (first?.type !== "assistant" || first.sessionId !== sessionId) return records;
  const index = records.findIndex(record => record.uuid === first.parentUuid);
  if (index < 0 || index >= start) return records;
  const notice = records[index];
  if (!isWorkerStartupNotice(notice, sessionId) || uniqueWorkerRecordIndex(records, notice.uuid) !== index) return records;
  const parentIndex = uniqueWorkerRecordIndex(records, notice.parentUuid);
  if (parentIndex <= start || parentIndex >= records.indexOf(first)) return records;
  const parent = records[parentIndex], emittedAt = Date.parse(String(notice.timestamp));
  if (parent.type !== "attachment" || parent.sessionId !== sessionId ||
      !(Date.parse(String(parent.timestamp)) <= emittedAt && Date.parse(String(source.marker.timestamp)) <= emittedAt &&
        emittedAt <= Date.parse(String(first.timestamp)))) return records;
  // Retain the notice in the chain. All other records keep their order and go through the usual turn verifier.
  return [...records.slice(0, index), ...records.slice(index + 1, parentIndex + 1), notice, ...records.slice(parentIndex + 1)];
}

function readWorkerTranscript(root: string, source: AcceptedSource, job: BackgroundJob, jobDone: number) {
  const { anchor } = source;
  const project = path.dirname(anchor.relative_path);
  const filename = job.sessionId + ".jsonl", projectRoot = path.join(root, "projects");
  // Session-directory moves or two plausible transcript files cannot establish a unique handoff.
  const candidates = fs.readdirSync(projectRoot, { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && fs.existsSync(path.join(projectRoot, entry.name, filename)));
  if (candidates.length !== 1 || candidates[0].name !== project) return undefined;
  const absoluteFile = path.join(projectRoot, project, filename);
  if (!job.worker && !job.done) return undefined;
  // A worker which started after the first completion cannot vouch for the earlier writer.
  const needsManifestPath = !job.worker || job.worker.startedAt > jobDone || (job.done && job.manifestTranscript !== undefined);
  if (needsManifestPath && job.manifestTranscript !== absoluteFile) return undefined;
  const artifact = readOwnedClaudeArtifact(root, ["projects", project, filename], 64 * 1024 * 1024, true);
  const records = orderClaudePrewrittenAttachments(recordsFromJsonl(artifact.text));
  return { records: orderWorkerStartupNotice(records, source, job.sessionId), filename: absoluteFile, stat: artifact.stat };
}

function readWorkerTurn(root: string, source: AcceptedSource, job: BackgroundJob, jobDone: number) {
  const { receipt, anchor, marker } = source;
  const transcript = readWorkerTranscript(root, source, job, jobDone);
  if (!transcript) return undefined;
  const { records, filename, stat } = transcript;
  const prompts = records.filter(row => row.uuid === receipt.acceptanceId), prompt = prompts[0];
  if (prompts.length !== 1 || prompt.timestamp !== receipt.acceptedAt || prompt.version !== job.version) return undefined;
  const start = records.indexOf(prompt), next = records.slice(start + 1).find(isClaudeRootHumanPrompt);
  if (next && !(Date.parse(String(next.timestamp)) > jobDone)) return undefined;
  const turn = records.slice(start, next ? records.indexOf(next) : undefined);
  if (turn.some(row => row.type === "continued-in")) return undefined;
  const completion = completionFromRecords({
    records, sessionId: job.sessionId, cwd: anchor.cwd, expectedRequestHash: receipt.requestHash,
    expectedPromptUuid: receipt.acceptanceId, transcriptFileId: claudeTranscriptFileId(job.sessionId, `${stat.dev}:${stat.ino}`)
  }, { allowClosedToolBatches: true, requireVerifiableCompletionSignal: true });
  if (completion?.outcome !== "success") return undefined;
  const messageId = completion.metadata?.assistant_message_id;
  const endings = turn.filter(row => row.type === "assistant" && isRecord(row.message) && row.message.stop_reason === "end_turn");
  if (endings.some(row => !isRecord(row.message) || row.message.id !== messageId)) return undefined;
  const final = endings.at(-1);
  const finalTime = Date.parse(String(final?.timestamp)), handoff = Date.parse(String(marker.timestamp));
  const originalWorkerStart = job.worker && job.worker.startedAt <= jobDone ? job.worker.startedAt : Date.parse(job.jobCreatedAt);
  if (!(finalTime >= handoff && finalTime <= jobDone && finalTime >= originalWorkerStart &&
      Date.parse(String(completion.timestamp)) >= finalTime)) return undefined;
  return { completion, filename, stat };
}

export type ClaudeContinuationObservation =
  | { status: "retryable" }
  | { status: "pending"; background_view: ClaudeBackgroundView }
  | { status: "completed"; completion: TerminalCompletionEvidence };

interface ObserveContinuationOptions {
  claudeHome?: string;
  acceptanceEvidence: unknown;
  /** Set only by the exact bound-process death recovery path, before orphan settlement. */
  foregroundVerifiedDead?: boolean;
}

/** Only an existing, generation-bound managed receipt may transfer completion observation. */
export function acceptedClaudeTurnEvidence(request: TerminalDurableCompletionRequest): unknown {
  const context = recordValue(request.context);
  const conversation = recordValue(context?.conversation);
  const takeover = recordValue(conversation?.native_session_takeover);
  const receipt = recordValue(takeover?.terminal_bridge_submission);
  if (!conversation || !["waiting_for_agent", "stalled"].includes(String(conversation.status)) ||
      takeover?.terminal_bridge !== true || !receipt || receipt.status !== "agent_accepted" ||
      !nonBlankString(takeover.terminal_bridge_message_id) || receipt.message_id !== takeover.terminal_bridge_message_id ||
      receipt.turn_id !== conversation.turn_id || !nonBlankString(receipt.turn_id) ||
      receipt.native_thread_id !== conversation.native_thread_id || !nonBlankString(receipt.native_thread_id) ||
      receipt.executor_kind !== "claude" || receipt.request_hash !== request.requestHash) return undefined;
  return receipt.acceptance_evidence;
}

function sameJob(expected: BackgroundJob, other: BackgroundJob | undefined): boolean {
  return !!other && other.sessionId === expected.sessionId && other.version === expected.version &&
    other.jobCreatedAt === expected.jobCreatedAt && other.firstTerminalAt === expected.firstTerminalAt &&
    other.done === expected.done && other.manifestTranscript === expected.manifestTranscript &&
    other.worker?.pid === expected.worker?.pid &&
    other.worker?.startedAt === expected.worker?.startedAt && other.worker?.processStart === expected.worker?.processStart;
}

function readHandoff(request: TerminalDurableCompletionRequest, options: ObserveContinuationOptions) {
  const anchor = transcriptAnchorFromContext(request.context);
  if (!anchor?.config_dir || anchor.session_id !== request.sessionId || anchor.cwd !== request.cwd) return undefined;
  const root = resolveClaudeTranscriptHome({ claudeHome: options.claudeHome, anchoredConfigDir: anchor.config_dir });
  const parked = options.foregroundVerifiedDead ? undefined : parkedJobId(anchor, root);
  if (!options.foregroundVerifiedDead && !parked) return undefined;
  const source = readAcceptedClaudeContinuationSource(request, options);
  if (!source) return undefined;
  const successor = source.marker.continuedInSessionId;
  const accepted = Date.parse(String(source.receipt.acceptedAt)), continued = Date.parse(String(source.marker.timestamp));
  if (!isClaudeNativeUuid(successor) || successor === anchor.session_id || !(accepted <= continued) ||
      !sourceUnchanged(root, source)) return undefined;
  return { root, source, successor, accepted, continued, parked };
}

type VerifiedHandoff = NonNullable<ReturnType<typeof readHandoff>>;

function confirmedJobResult(handoff: VerifiedHandoff, target: { jobId: string; cwd: string }, job: BackgroundJob) {
  const { root, source, successor, continued, parked } = handoff;
  const jobDone = firstJobCompletion(root, target.jobId, job);
  if (jobDone === undefined || !(continued <= jobDone)) return undefined;
  const turn = readWorkerTurn(root, source, job, jobDone);
  if (!turn) return undefined;

  // Re-sample both ends after parsing. An atomic replacement during observation invalidates the result.
  const currentId = parked ? parkedJobId(source.anchor, root, job.version) : findClaudeContinuationJobId(root, successor);
  if (target.jobId !== currentId || !sameJob(job, observeClaudeBackgroundJob(root, target, successor)) ||
      firstJobCompletion(root, target.jobId, job) !== jobDone || !sourceUnchanged(root, source)) return undefined;
  const after = fs.lstatSync(turn.filename);
  if (after.dev !== turn.stat.dev || after.ino !== turn.stat.ino || after.ctimeMs !== turn.stat.ctimeMs) return undefined;
  return { ...turn.completion, metadata: { ...turn.completion.metadata,
    match: "claude_background_continuation", completion_scope: "accepted_background_continuation",
    session_id: source.anchor.session_id, background_session_id: successor, background_job_id: target.jobId,
    ...(job.worker ? { background_worker_pid: job.worker.pid } : {}) } };
}

/** A proved handoff outlives the foreground PID. Neither the job nor the worker is an input target. */
export function observeClaudeBackgroundContinuation(request: TerminalDurableCompletionRequest,
  options: ObserveContinuationOptions): ClaudeContinuationObservation | undefined {
  let pending: Extract<ClaudeContinuationObservation, { status: "pending" }> | undefined;
  try {
    const handoff = readHandoff(request, options);
    if (!handoff) return undefined;
    const { root, source, successor, accepted, continued, parked } = handoff;
    const view: ClaudeBackgroundView = { window_role: "background_view", foreground_pid: source.anchor.pid };
    pending = { status: "pending", background_view: view };

    const jobId = parked ?? findClaudeContinuationJobId(root, successor);
    if (!jobId) return pending;
    const target = { jobId, cwd: source.anchor.cwd };
    const job = observeClaudeBackgroundJob(root, target, successor);
    if (!job || job.version !== source.receipt.metadata?.claude_version || job.worker?.pid === source.anchor.pid ||
        !(accepted <= Date.parse(job.jobCreatedAt) && Date.parse(job.jobCreatedAt) <= continued)) return pending;
    view.job_id = jobId;
    if (job.worker) view.worker_pid = job.worker.pid;
    const completion = confirmedJobResult(handoff, target, job);
    return completion ? { status: "completed", completion } : pending;
  } catch (error) {
    if (!pending && error instanceof ClaudeTranscriptSampleChanged) return { status: "retryable" };
    return pending;
  }
}

export function detectClaudeBackgroundContinuationCompletion(request: TerminalDurableCompletionRequest,
  options: ObserveContinuationOptions): TerminalCompletionEvidence | undefined {
  const observed = observeClaudeBackgroundContinuation(request, options);
  return observed?.status === "completed" ? observed.completion : undefined;
}
