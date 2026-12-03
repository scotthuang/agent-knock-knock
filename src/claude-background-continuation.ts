import fs from "node:fs";
import path from "node:path";
import { isClaudeJobId, type ClaudeBackgroundView } from "./claude-background-view.js";
import { findClaudeContinuationJobId, observeClaudeBackgroundJob, observePublicClaudeBackgroundJob } from "./claude-background-worker.js";
import { completionFromRecords, isClaudeRootHumanPrompt, readAcceptedClaudeContinuationSource, transcriptAnchorFromContext } from "./claude-local-transcript-provider.js";
import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { assertCurrentProcess, readOwnedClaudeArtifact, readRegistry } from "./claude-terminal-registry-observation.js";
import { claudeTranscriptFileId, ClaudeTranscriptSampleChanged, resolveClaudeTranscriptHome, type ClaudeTranscriptAnchor } from "./claude-transcript-config.js";
import { orderClaudePrewrittenAttachments } from "./claude-transcript-record-order.js";
import { inheritedManagedPaste } from "./claude-managed-paste.js";
import type { TerminalCompletionEvidence, TerminalDurableCompletionRequest } from "./terminal-agent-adapter.js";
import { isRecord, nonBlankString, recordValue } from "./value-guards.js";

type AcceptedSource = NonNullable<ReturnType<typeof readAcceptedClaudeContinuationSource>>;
type BackgroundJob = NonNullable<ReturnType<typeof observeClaudeBackgroundJob>>;
type PublicJob = NonNullable<ReturnType<typeof observePublicClaudeBackgroundJob>>;

function recordsFromJsonl(text: string): Record<string, unknown>[] {
  if (!text.endsWith("\n")) throw new Error("incomplete Claude continuation artifact");
  return text.trimEnd().split("\n").filter(line => line.trim()).map(line => {
    const record: unknown = JSON.parse(line);
    if (!isRecord(record)) throw new Error("invalid Claude continuation record");
    return record;
  });
}

function parkedJobId(anchor: ClaudeTranscriptAnchor, root: string, version?: string, phase: "prepare" | "verify" = "verify"): string | undefined {
  const row = readRegistry(root, anchor.pid);
  if (row.pid !== anchor.pid || row.sessionId !== anchor.session_id || row.startedAt !== anchor.agent_started_at_ms ||
      row.kind !== "interactive" || row.pidDomain !== process.platform || row.cwd !== anchor.cwd ||
      version !== undefined && row.version !== version ||
      typeof row.procStart !== "string" || Date.parse(row.procStart + " UTC") > anchor.agent_started_at_ms ||
      !isClaudeJobId(row.parkedJobId)) return undefined;
  if (phase === "verify") assertCurrentProcess({ pid: anchor.pid, processStart: row.procStart.trim().replace(/\s+/gu, " ") });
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

function uniqueWorkerTranscriptPath(root: string, source: AcceptedSource, sessionId: string) {
  const project = path.dirname(source.anchor.relative_path);
  const filename = sessionId + ".jsonl", projectRoot = path.join(root, "projects");
  // Session-directory moves or two plausible transcript files cannot establish a unique handoff.
  const candidates = fs.readdirSync(projectRoot, { withFileTypes: true }).filter(entry =>
    entry.isDirectory() && fs.existsSync(path.join(projectRoot, entry.name, filename)));
  if (candidates.length !== 1 || candidates[0].name !== project) return undefined;
  return path.join(projectRoot, project, filename);
}

function readWorkerTranscript(root: string, source: AcceptedSource, sessionId: string, requiredPath?: string) {
  const absoluteFile = uniqueWorkerTranscriptPath(root, source, sessionId);
  if (!absoluteFile || requiredPath !== undefined && requiredPath !== absoluteFile) return undefined;
  const artifact = readOwnedClaudeArtifact(root, ["projects", path.dirname(source.anchor.relative_path), sessionId + ".jsonl"],
    64 * 1024 * 1024, true);
  const records = orderClaudePrewrittenAttachments(recordsFromJsonl(artifact.text));
  return { records: orderWorkerStartupNotice(records, source, sessionId), filename: absoluteFile, stat: artifact.stat };
}

type CompletionWindow =
  | { kind: "first_done"; at: number; earliestFinal: number; requiredPath?: string; requireLaterInput?: boolean }
  | { kind: "latest_done"; at: number; earliestFinal: number };

function inheritedWorkerInput(records: WorkerRecord[], source: AcceptedSource, version: string) {
  const prompts = records.filter(row => row.uuid === source.receipt.acceptanceId);
  const prompt = prompts[0];
  if (prompts.length !== 1 || prompt.timestamp !== source.receipt.acceptedAt || prompt.version !== version) return undefined;
  const managedPaste = source.managedPaste && inheritedManagedPaste(source.managedPaste, prompt);
  if (source.managedPaste && !managedPaste) return undefined;
  return { prompt, managedPaste };
}

function isLinkedWorkerInput(next: WorkerRecord, turn: WorkerRecord[], records: WorkerRecord[], sessionId: string, version: string) {
  if (next.sessionId !== sessionId || next.sessionKind !== "bg" || next.version !== version) return false;
  if (uniqueWorkerRecordIndex(records, next.uuid) !== records.indexOf(next)) return false;
  return isClaudeNativeUuid(next.parentUuid) && turn.some(record => record.uuid === next.parentUuid);
}

function acceptedWorkerTurnRecords(records: WorkerRecord[], prompt: WorkerRecord, sessionId: string, version: string, window: CompletionWindow) {
  const start = records.indexOf(prompt);
  const next = records.slice(start + 1).find(isClaudeRootHumanPrompt);
  if (next && (window.kind === "latest_done" || !(Date.parse(String(next.timestamp)) > window.at))) return undefined;
  const turn = records.slice(start, next ? records.indexOf(next) : undefined);
  // The first later input bounds this Turn even when the worker subsequently accepts more tasks.
  if (window.kind === "first_done" && window.requireLaterInput &&
      (!next || !isLinkedWorkerInput(next, turn, records, sessionId, version))) return undefined;
  if (turn.some(row => row.type === "continued-in")) return undefined;
  return turn;
}

function readWorkerTurn(root: string, source: AcceptedSource, sessionId: string, version: string, window: CompletionWindow) {
  const { receipt, anchor, marker } = source;
  const transcript = readWorkerTranscript(root, source, sessionId, window.kind === "first_done" ? window.requiredPath : undefined);
  if (!transcript) return undefined;
  const { records, filename, stat } = transcript;
  const inherited = inheritedWorkerInput(records, source, version);
  if (!inherited) return undefined;
  const { prompt, managedPaste } = inherited;
  const turn = acceptedWorkerTurnRecords(records, prompt, sessionId, version, window);
  if (!turn) return undefined;
  const completion = completionFromRecords({
    records, managedPaste, sessionId, cwd: anchor.cwd, expectedRequestHash: receipt.requestHash,
    expectedPromptUuid: receipt.acceptanceId, transcriptFileId: claudeTranscriptFileId(sessionId, `${stat.dev}:${stat.ino}`)
  }, { allowClosedToolBatches: true, requireVerifiableCompletionSignal: true });
  if (completion?.outcome !== "success") return undefined;
  const messageId = completion.metadata?.assistant_message_id;
  const endings = turn.filter(row => row.type === "assistant" && isRecord(row.message) && row.message.stop_reason === "end_turn");
  if (endings.some(row => !isRecord(row.message) || row.message.id !== messageId)) return undefined;
  const final = endings.at(-1);
  const finalTime = Date.parse(String(final?.timestamp)), handoff = Date.parse(String(marker.timestamp));
  if (version === "2.1.331" && final?.sessionKind !== "bg") return undefined;
  if (!(finalTime >= handoff && finalTime <= window.at && finalTime >= window.earliestFinal &&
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

function readHandoff(request: TerminalDurableCompletionRequest, options: ObserveContinuationOptions, phase: "prepare" | "verify" = "verify") {
  const anchor = transcriptAnchorFromContext(request.context);
  if (!anchor?.config_dir || anchor.session_id !== request.sessionId || anchor.cwd !== request.cwd) return undefined;
  const root = resolveClaudeTranscriptHome({ claudeHome: options.claudeHome, anchoredConfigDir: anchor.config_dir });
  const parked = options.foregroundVerifiedDead ? undefined : parkedJobId(anchor, root, undefined, phase);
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

function eligibleDaemonJob(handoff: VerifiedHandoff, job: BackgroundJob | undefined): job is BackgroundJob {
  return !!job && job.version === handoff.source.receipt.metadata?.claude_version && job.worker?.pid !== handoff.source.anchor.pid &&
    handoff.accepted <= Date.parse(job.jobCreatedAt) && Date.parse(job.jobCreatedAt) <= handoff.continued;
}

function handoffJobId(handoff: VerifiedHandoff, version?: string, publicJobId?: string) {
  if (handoff.parked) return parkedJobId(handoff.source.anchor, handoff.root, version);
  return publicJobId ?? findClaudeContinuationJobId(handoff.root, handoff.successor);
}

function confirmedJobResult(handoff: VerifiedHandoff, target: { jobId: string; cwd: string }, job: BackgroundJob,
  publicJob?: PublicJob) {
  const { root, source, successor, continued } = handoff;
  const jobDone = firstJobCompletion(root, target.jobId, job);
  if (jobDone === undefined || !(continued <= jobDone)) return undefined;
  if (!job.worker && !job.done) return undefined;
  const originalWorker = job.worker && job.worker.startedAt <= jobDone ? job.worker : undefined;
  const needsManifest = !originalWorker || (job.done && job.manifestTranscript !== undefined);
  if (needsManifest && !job.manifestTranscript) return undefined;
  const turn = readWorkerTurn(root, source, successor, job.version, {
    kind: "first_done", at: jobDone, earliestFinal: originalWorker?.startedAt ?? Date.parse(job.jobCreatedAt),
    requiredPath: needsManifest ? job.manifestTranscript : undefined, requireLaterInput: !!publicJob && publicJob.state !== "done"
  });
  if (!turn) return undefined;

  // Re-sample both ends after parsing. An atomic replacement during observation invalidates the result.
  const currentId = handoffJobId(handoff, job.version, publicJob?.id);
  if (target.jobId !== currentId || !sameJob(job, observeClaudeBackgroundJob(root, target, successor)) ||
      firstJobCompletion(root, target.jobId, job) !== jobDone || !sourceUnchanged(root, source)) return undefined;
  return settledTurn(handoff, turn, target.jobId, job.worker?.pid);
}

function settledTurn(handoff: VerifiedHandoff, turn: NonNullable<ReturnType<typeof readWorkerTurn>>, jobId: string, workerPid?: number) {
  const after = fs.lstatSync(turn.filename);
  if (uniqueWorkerTranscriptPath(handoff.root, handoff.source, handoff.successor) !== turn.filename) return undefined;
  if (after.dev !== turn.stat.dev || after.ino !== turn.stat.ino || after.ctimeMs !== turn.stat.ctimeMs) return undefined;
  return { ...turn.completion, metadata: { ...turn.completion.metadata,
    match: "claude_background_continuation", completion_scope: "accepted_background_continuation",
    session_id: handoff.source.anchor.session_id, background_session_id: handoff.successor, background_job_id: jobId,
    ...(workerPid === undefined ? {} : { background_worker_pid: workerPid }) } };
}

/** A proved handoff outlives the foreground PID. Neither the job nor the worker is an input target. */
export function observeClaudeBackgroundContinuation(request: TerminalDurableCompletionRequest,
  options: ObserveContinuationOptions): ClaudeContinuationObservation | undefined {
  let pending: Extract<ClaudeContinuationObservation, { status: "pending" }> | undefined;
  try {
    const handoff = readHandoff(request, options);
    if (!handoff) return undefined;
    const { root, source, successor } = handoff;
    const view: ClaudeBackgroundView = { window_role: "background_view", foreground_pid: source.anchor.pid };
    pending = { status: "pending", background_view: view };

    const jobId = handoffJobId(handoff);
    if (!jobId) return pending;
    const target = { jobId, cwd: source.anchor.cwd };
    const job = observeClaudeBackgroundJob(root, target, successor);
    if (!eligibleDaemonJob(handoff, job)) return pending;
    view.job_id = jobId;
    if (job.worker) view.worker_pid = job.worker.pid;
    const completion = confirmedJobResult(handoff, target, job);
    return completion ? { status: "completed", completion } : pending;
  } catch (error) {
    if (!pending && error instanceof ClaudeTranscriptSampleChanged) return { status: "retryable" };
    return pending;
  }
}

function historicalDaemonJob(handoff: VerifiedHandoff, target: { jobId: string; cwd: string }, job: PublicJob) {
  if (job.state !== "done" && !job.worker) return undefined;
  const daemon = observeClaudeBackgroundJob(handoff.root, target, handoff.successor);
  if (!eligibleDaemonJob(handoff, daemon) || !daemon.firstTerminalAt || daemon.worker?.pid !== job.worker?.pid) return undefined;
  return daemon;
}

function samePublicJob(job: PublicJob, observed: PublicJob | undefined): observed is PublicJob {
  return !!observed && observed.id === job.id && observed.state === job.state && observed.startedAt === job.startedAt &&
    observed.worker?.pid === job.worker?.pid && observed.worker?.processStart === job.worker?.processStart;
}

async function confirmedPublicResult(handoff: VerifiedHandoff, job: PublicJob, observeJob: () => Promise<PublicJob | undefined>) {
  const { root, source, successor, parked } = handoff;
  const turn = job.state === "done" && readWorkerTurn(root, source, successor, job.version, {
    kind: "latest_done", at: Date.now(), earliestFinal: job.startedAt
  });
  // Only rich daemon history records the original task's first done while a later task owns the public state.
  const target = { jobId: job.id, cwd: source.anchor.cwd };
  const daemonJob = turn ? undefined : historicalDaemonJob(handoff, target, job);
  if (!turn && !daemonJob) return undefined;
  const confirmed = await observeJob();
  if (!samePublicJob(job, confirmed) ||
      parked && parkedJobId(source.anchor, root, job.version) !== parked || !sourceUnchanged(root, source)) return undefined;
  if (turn) {
    const completion = settledTurn(handoff, turn, job.id, job.worker?.pid);
    return completion && { ...completion, metadata: { ...completion.metadata, background_state_source: "claude_agents_json" } };
  }
  const completion = daemonJob && confirmedJobResult(handoff, target, daemonJob, confirmed);
  return completion && { ...completion, metadata: { ...completion.metadata, background_state_source: "claude_job_timeline" } };
}

function acceptanceClaudeVersion(options: ObserveContinuationOptions) {
  return recordValue(recordValue(options.acceptanceEvidence)?.metadata)?.claude_version;
}

/** The writer-lock phase only recognizes the accepted handoff. The unlocked verifier rechecks process generations and the reader. */
export function prepareClaudeBackgroundContinuation(request: TerminalDurableCompletionRequest,
  options: ObserveContinuationOptions): ClaudeContinuationObservation | undefined {
  if (acceptanceClaudeVersion(options) !== "2.1.331") return observeClaudeBackgroundContinuation(request, options);
  try {
    const handoff = readHandoff(request, options, "prepare");
    if (!handoff) return undefined;
    return { status: "pending", background_view: { window_role: "background_view", foreground_pid: handoff.source.anchor.pid,
      ...(handoff.parked ? { job_id: handoff.parked } : {}) } };
  } catch (error) {
    if (error instanceof ClaudeTranscriptSampleChanged) return { status: "retryable" };
    return undefined;
  }
}

/** The public state is the latest turn's state; corroborate its exact input and final answer before settling. */
export async function observeClaudeBackgroundContinuationWithReader(request: TerminalDurableCompletionRequest,
  options: ObserveContinuationOptions, readRows: (configDir: string) => Promise<readonly unknown[]>): Promise<ClaudeContinuationObservation | undefined> {
  const version = acceptanceClaudeVersion(options);
  if (version !== "2.1.331") return observeClaudeBackgroundContinuation(request, options);
  let pending: Extract<ClaudeContinuationObservation, { status: "pending" }> | undefined;
  try {
    const handoff = readHandoff(request, options);
    if (!handoff) return undefined;
    const { root, source, successor, parked } = handoff;
    const view: ClaudeBackgroundView = { window_role: "background_view", foreground_pid: source.anchor.pid };
    pending = { status: "pending", background_view: view };
    const observeJob = async () => observePublicClaudeBackgroundJob(root, await readRows(root), successor,
      source.anchor.cwd, version, parked);
    const job = await observeJob();
    if (!job || job.worker?.pid === source.anchor.pid) return pending;
    view.job_id = job.id;
    if (job.worker) view.worker_pid = job.worker.pid;
    if (job.state === "stopped" || job.state === "failed" || job.state === "done") view.job_state = job.state;
    if (job.state !== "done" && job.state !== "working" && job.state !== "blocked") return pending;
    const completion = await confirmedPublicResult(handoff, job, observeJob);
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
