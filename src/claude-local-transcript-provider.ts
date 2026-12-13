import { acceptedClaudeTurnEvidence, assertSameClaudeTranscriptAcceptance } from "./claude-accepted-turn.js";
import { claudeBashWaits, observeClaudeAgentPhase, hasClaudeAgentPhaseForInput } from "./claude-agent-phases.js";
import { hasBlockingCompletionWork, hasUnresolvedBackgroundWork } from "./claude-transcript-background-policy.js";
import { hasClosedClaudeToolBatches } from "./claude-native-transcript-chain.js";
import { captureClaudePasteHistoryBoundary, verifyManagedPaste, type VerifiedManagedPaste } from "./claude-managed-paste.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { defaultClaudeHome, claudeTranscriptAnchorFingerprint, ClaudeTranscriptSampleChanged,
  validatedClaudePasteHistoryBoundary, type ClaudeTranscriptAnchor,
  claudeTranscriptFileId as transcriptFileId,
  resolveClaudeTranscriptHome, validatedClaudeConfigDir } from
  "./claude-transcript-config.js";
export { defaultClaudeHome, claudeTranscriptAnchorFingerprint } from "./claude-transcript-config.js";
export type { ClaudeTranscriptAnchor } from "./claude-transcript-config.js";
import { isClaudeAgentIdleState } from "./claude-agent-state.js";
import type { ClaudeAgentRow } from "./claude-agent-state.js";
import {
  claudeLifecycleSourceVersionSupported,
  claudeRuntimeLifecycleCompatibilityProfile,
  DEFAULT_CLAUDE_LIFECYCLE_VERSION,
} from "./claude-lifecycle-compatibility.js";
import {
  assertParentsPrecedeChildren,
  earliestClaudeTranscriptRecordOffset,
  initialClaudeTranscriptCheckpointRecords,
  orderClaudePrewrittenAttachments
} from "./claude-transcript-record-order.js";
import { redactString } from "./runtime-log.js";
import { isRecord } from "./value-guards.js";
import type {
  TerminalCompletionEvidence,
  TerminalDurableCompletionRequest,
  TerminalThreadLifecycleCandidate,
  TerminalThreadLifecycleCandidateProvider,
  TerminalThreadLifecycleCandidateRequest,
  TerminalThreadLifecycleCandidateToken,
  TerminalThreadLifecycleCandidateValidation,
  TerminalThreadFileToken
} from "./terminal-agent-adapter.js";
import {
  validateTerminalSubmissionAcceptanceEvidence,
  type TerminalSubmissionAcceptanceEvidence
} from "./terminal-submission-facts.js";

const CLAUDE_TRANSCRIPT_ANCHOR_VERSION = 1;
const CLAUDE_TRANSCRIPT_MAX_TURN_BYTES = 64 * 1024 * 1024;
const PARTIAL_RECORD_WRITE_GRACE_MS = 30_000;
const CLAUDE_SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const CLAUDE_TRANSCRIPT_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const NO_FOLLOW_FLAG = typeof fs.constants.O_NOFOLLOW === "number"
  ? fs.constants.O_NOFOLLOW
  : 0;
const CLAUDE_HISTORICAL_METADATA_MAX_BYTES = 1024 * 1024;

export interface CaptureClaudeTranscriptAnchorOptions {
  capturePasteHistory?: boolean;
  sessionId?: string;
  cwd?: string;
  pid?: number;
  claudeHome?: string;
  agentRows: readonly ClaudeAgentRow[];
  now?: Date;
}

/**
 * Durable identity for one already-running root Claude task started by the
 * human in the TUI. The prompt is represented only by its exact SHA-256 digest
 * and native UUID; raw prompt content is never retained in this anchor.
 */
export interface ClaudeHumanStartedActiveTaskAnchor {
  schema: "agent-knock-knock/claude-human-started-active-task-anchor";
  version: 1;
  session_id: string;
  cwd: string;
  pid: number;
  agent_started_at_ms: number;
  captured_at: string;
  relative_path: string;
  device: string;
  inode: string;
  prompt_uuid: string;
  request_hash: string;
  claude_version: string;
  transcript_file_id: string;
  turn_start_offset_bytes: number;
  observed_end_offset_bytes: number;
  anchor_fingerprint: string;
  /** Verified reader root, included in the anchor fingerprint. */
  config_dir?: string;
}

export interface CaptureClaudeHumanStartedActiveTaskOptions
  extends CaptureClaudeTranscriptAnchorOptions {
  maxTurnBytes?: number;
}

export interface ObserveClaudeHumanStartedActiveTaskOptions
  extends DetectClaudeTranscriptCompletionOptions {
  anchor: ClaudeHumanStartedActiveTaskAnchor;
  /** Last complete, stable JSONL boundary returned by a prior observation. */
  resumeOffsetBytes?: number;
  checkpoint?: ClaudeHumanStartedActiveTaskCheckpoint;
}

export interface ClaudeHumanStartedActiveTaskCheckpointToolUse {
  tool_use_id: string;
  owner_uuid: string;
}

/**
 * Privacy-safe continuation state for streaming one anchored Claude turn.
 * It contains only opaque native IDs, hashes, and bounded redacted output.
 */
export interface ClaudeHumanStartedActiveTaskCheckpoint {
  schema: "agent-knock-knock/claude-human-started-active-task-checkpoint";
  version: 1;
  anchor_fingerprint: string;
  safe_resume_offset_bytes: number;
  last_record_uuid: string;
  record_count: number;
  chain_fingerprint: string;
  unresolved_tool_uses: ClaudeHumanStartedActiveTaskCheckpointToolUse[];
  assistant_message_id?: string;
  assistant_text?: string;
  end_turn_message_id?: string;
  end_turn_assistant_uuid?: string;
  checkpoint_fingerprint: string;
}

export type ClaudeHumanStartedActiveTaskObservation =
  | {
      status: "pending";
      observedEndOffsetBytes: number;
      safeResumeOffsetBytes: number;
      checkpoint: ClaudeHumanStartedActiveTaskCheckpoint;
    }
  | {
      status: "completed";
      completion: TerminalCompletionEvidence & {
        outcome: "success" | "failure";
      };
    }
  | {
      status: "invalidated";
      reason: string;
    }
  | {
      status: "unavailable";
      reason: string;
      retryable: true;
    };

export interface DetectClaudeTranscriptCompletionOptions {
  claudeHome?: string;
  agentRows: readonly ClaudeAgentRow[];
  maxTurnBytes?: number;
  acceptanceEvidence?: unknown;
}

export interface ObserveClaudeDeadProcessCompletionOptions
  extends DetectClaudeTranscriptCompletionOptions {
  acceptanceEvidence: unknown;
}

export type ClaudeDeadProcessCompletionObservation =
  | {
      status: "present";
      completion: TerminalCompletionEvidence;
    }
  | { status: "absent" }
  | {
      status: "unverifiable";
      reason: string;
    };

export type ClaudeUserExplicitFallbackTranscriptObservation =
  | {
      status: "pending";
      acceptance?: ClaudeTranscriptAcceptanceEvidence;
      observedEndOffsetBytes?: number;
    }
  | {
      status: "completed";
      acceptance: ClaudeTranscriptAcceptanceEvidence;
      completion: TerminalCompletionEvidence;
      observedEndOffsetBytes: number;
    }
  | {
      status: "unavailable";
      reason: string;
    };

export interface ObserveClaudeUserExplicitFallbackTranscriptOptions
  extends Omit<DetectClaudeTranscriptCompletionOptions, "agentRows"> {
  acceptanceEvidence?: unknown;
}

export interface ClaudeHistoricalSessionSummary {
  id: string;
  cwd: string;
  transcriptPath: string;
  updatedAtMs: number;
  claudeVersion: string;
  rootInteractive: true;
  fileToken: TerminalThreadFileToken;
  metadataFingerprint: string;
  candidateToken: TerminalThreadLifecycleCandidateToken;
}

/**
 * Process-local evidence for one pending, foreground Claude Bash permission.
 * `command` is intentionally raw so the caller can apply the exact command
 * policy, but callers must not persist this object or add it to callbacks.
 */
export interface ClaudeTranscriptPendingApprovalEvidence {
  source: "claude_transcript";
  kind: "run_command";
  command: string;
  cwd: string;
  toolName: "Bash";
  toolUseId: string;
  promptUuid: string;
  assistantUuid: string;
  claudeVersion: string;
  transcriptFileId: string;
  commandSha256: string;
  evidenceFingerprint: string;
  observedEndOffsetBytes: number;
}

/**
 * Durable, privacy-preserving proof that the exact managed request became a
 * native root Claude turn. The request text and transcript path are
 * intentionally omitted so this evidence is safe to persist in a receipt.
 */
export type ClaudeTranscriptAcceptanceEvidence =
  TerminalSubmissionAcceptanceEvidence & { source: "claude_transcript" };

interface TranscriptRecord {
  [key: string]: unknown;
}

interface TranscriptRecordAtOffset {
  record: TranscriptRecord;
  offsetBytes: number;
}

interface OpenTranscript {
  fd: number;
  stat: fs.Stats;
  relativePath: string;
}

interface ClaudeTranscriptTurnSnapshot {
  anchor: ClaudeTranscriptAnchor;
  managedPaste?: VerifiedManagedPaste;
  sessionId: string;
  cwd: string;
  expectedRequestHash: string;
  expectedPromptText?: string;
  expectedPromptUuid?: string;
  records: readonly TranscriptRecord[];
  transcriptFileId: string;
  observedEndOffsetBytes: number;
  observedChangeTimeMs: number;
}

/** List exact, root-interactive Claude sessions from owner-private transcripts. */
export function listClaudeHistoricalSessions(options: {
  cwd: string;
  claudeHome?: string;
  agentVersion?: string;
}): ClaudeHistoricalSessionSummary[] {
  if (!options.cwd || !path.isAbsolute(options.cwd)) {
    throw new Error("Claude lifecycle candidate discovery requires an absolute cwd");
  }
  const cwd = path.resolve(options.cwd);
  const claudeHome = path.resolve(options.claudeHome ?? defaultClaudeHome());
  const agentVersion = options.agentVersion ?? DEFAULT_CLAUDE_LIFECYCLE_VERSION;
  if (!claudeRuntimeLifecycleCompatibilityProfile(agentVersion)) {
    throw new Error(
      "Claude lifecycle candidates require a complete x.y.z Claude Code version"
    );
  }
  const projectsRoot = projectsRootPath(claudeHome);
  if (!isRealDirectory(projectsRoot)) {
    return [];
  }
  const projectRelative = path.dirname(
    expectedTranscriptRelativePath("00000000-0000-0000-0000-000000000000", cwd)
  );
  const projectDirectory = path.join(projectsRoot, projectRelative);
  if (!isRealDirectory(projectDirectory)) {
    return [];
  }
  return fs.readdirSync(projectDirectory, { withFileTypes: true })
    .flatMap((entry): ClaudeHistoricalSessionSummary[] => {
      if (!entry.isFile() || entry.isSymbolicLink()) {
        return [];
      }
      const match = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/iu.exec(
        entry.name
      );
      if (!match) {
        return [];
      }
      try {
        const summary = inspectClaudeHistoricalSession({
          projectsRoot,
          cwd,
          sessionId: match[1].toLowerCase(),
          agentVersion
        });
        return summary ? [summary] : [];
      } catch {
        // Unsafe, malformed, or unstable transcript files are not candidates.
        return [];
      }
    })
    .sort((left, right) => right.updatedAtMs - left.updatedAtMs);
}

export function listClaudeThreadLifecycleCandidates(options: {
  cwd: string;
  claudeHome?: string;
  agentVersion: string;
}): TerminalThreadLifecycleCandidate[] {
  return listClaudeHistoricalSessions(options).map((session) => ({
    agent: "claude",
    nativeThreadId: session.id,
    cwd: session.cwd,
    source: "claude_transcript",
    rootInteractive: true,
    fileToken: session.fileToken,
    agentVersion: options.agentVersion,
    sourceAgentVersion: session.claudeVersion,
    updatedAtMs: session.updatedAtMs,
    metadataFingerprint: session.metadataFingerprint,
    candidateToken: session.candidateToken
  }));
}

export function createClaudeThreadLifecycleCandidateProvider(options: {
  claudeHome?: string;
} = {}): TerminalThreadLifecycleCandidateProvider {
  return {
    async listThreadLifecycleCandidates(request) {
      return listClaudeThreadLifecycleCandidates({
        cwd: request.cwd,
        agentVersion: request.agentVersion,
        claudeHome: options.claudeHome
      });
    },
    async revalidateThreadLifecycleCandidate(candidate, request) {
      return revalidateClaudeThreadLifecycleCandidate(candidate, {
        ...request,
        claudeHome: options.claudeHome
      });
    }
  };
}

export function revalidateClaudeThreadLifecycleCandidate(
  candidate: TerminalThreadLifecycleCandidate | TerminalThreadLifecycleCandidateToken,
  options: TerminalThreadLifecycleCandidateRequest & { claudeHome?: string }
): TerminalThreadLifecycleCandidateValidation {
  try {
    const token = "candidateToken" in candidate
      ? candidate.candidateToken
      : candidate;
    if (
      token.schema !== "agent-knock-knock/thread-candidate-token" ||
      ![1, 2].includes(token.version) ||
      token.agent !== "claude" ||
      token.source !== "claude_transcript" ||
      token.agentVersion !== options.agentVersion ||
      !claudeLifecycleSourceVersionSupported(
        options.agentVersion,
        claudeCandidateSourceAgentVersion(token)
      ) ||
      !path.isAbsolute(options.cwd) ||
      !path.isAbsolute(token.cwd) ||
      path.resolve(token.cwd) !== path.resolve(options.cwd) ||
      !CLAUDE_SESSION_ID_PATTERN.test(token.nativeThreadId) ||
      !claudeRuntimeLifecycleCompatibilityProfile(options.agentVersion)
    ) {
      return {
        status: "unsafe",
        reason: "candidate is not an exact Claude root-interactive session"
      };
    }
    const claudeHome = path.resolve(options.claudeHome ?? defaultClaudeHome());
    const summary = inspectClaudeHistoricalSession({
      projectsRoot: projectsRootPath(claudeHome),
      cwd: path.resolve(options.cwd),
      sessionId: token.nativeThreadId.toLowerCase(),
      agentVersion: options.agentVersion
    });
    if (!summary) {
      return {
        status: "unavailable",
        reason: "the Claude transcript no longer exists"
      };
    }
    const current: TerminalThreadLifecycleCandidate = {
      agent: "claude",
      nativeThreadId: summary.id,
      cwd: summary.cwd,
      source: "claude_transcript",
      rootInteractive: true,
      fileToken: summary.fileToken,
      agentVersion: options.agentVersion,
      sourceAgentVersion: summary.claudeVersion,
      updatedAtMs: summary.updatedAtMs,
      metadataFingerprint: summary.metadataFingerprint,
      candidateToken: summary.candidateToken
    };
    if (
      !sameClaudeThreadFileToken(token.fileToken, current.fileToken) ||
      token.metadataFingerprint !== current.metadataFingerprint ||
      token.version !== current.candidateToken.version ||
      claudeCandidateSourceAgentVersion(token) !==
        claudeCandidateSourceAgentVersion(current.candidateToken)
    ) {
      return {
        status: "changed",
        candidate: current,
        reason: "the Claude transcript changed after candidate discovery"
      };
    }
    return { status: "valid", candidate: current };
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") {
      return {
        status: "unavailable",
        reason: "the Claude transcript no longer exists"
      };
    }
    return {
      status: "unsafe",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

function inspectClaudeHistoricalSession({
  projectsRoot,
  cwd,
  sessionId,
  agentVersion
}: {
  projectsRoot: string;
  cwd: string;
  sessionId: string;
  agentVersion: string;
}): ClaudeHistoricalSessionSummary | undefined {
  if (
    !isRealDirectory(projectsRoot) ||
    !CLAUDE_SESSION_ID_PATTERN.test(sessionId) ||
    !claudeRuntimeLifecycleCompatibilityProfile(agentVersion)
  ) {
    return undefined;
  }
  const relativePath = expectedTranscriptRelativePath(sessionId, cwd);
  const opened = openRelativeTranscript(projectsRoot, relativePath);
  if (!opened) {
    return undefined;
  }
  try {
    const transcriptPath = fs.realpathSync(
      path.join(projectsRoot, opened.relativePath)
    );
    const realProjectsRoot = fs.realpathSync(projectsRoot);
    const relative = path.relative(realProjectsRoot, transcriptPath);
    if (!relative || relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Claude transcript resolves outside the projects directory");
    }
    const metadata = readClaudeHistoricalMetadata(
      opened.fd,
      opened.stat.size
    );
    if (!metadata) {
      return undefined;
    }
    if (
      metadata.sessionId !== sessionId ||
      !path.isAbsolute(metadata.cwd) ||
      normalizePath(metadata.cwd) !== normalizePath(cwd) ||
      !claudeLifecycleSourceVersionSupported(
        agentVersion,
        metadata.version
      ) ||
      metadata.isSidechain !== false ||
      metadata.entrypoint !== "cli" ||
      metadata.agentId !== undefined ||
      metadata.teamName !== undefined ||
      metadata.loopSession ||
      ![undefined, "interactive", "main"].includes(metadata.sessionKind)
    ) {
      return undefined;
    }
    const stable = fs.fstatSync(opened.fd);
    if (
      stable.dev !== opened.stat.dev ||
      stable.ino !== opened.stat.ino ||
      stable.size !== opened.stat.size ||
      stable.mtimeMs !== opened.stat.mtimeMs ||
      fs.realpathSync(path.join(projectsRoot, opened.relativePath)) !==
        transcriptPath
    ) {
      throw new Error("Claude transcript changed while it was inspected");
    }
    const fileToken: TerminalThreadFileToken = {
      path: transcriptPath,
      device: String(stable.dev),
      inode: String(stable.ino),
      size: stable.size,
      mtimeMs: stable.mtimeMs
    };
    const metadataFingerprint = createHash("sha256")
      .update(JSON.stringify({
        sessionId,
        cwd: path.resolve(cwd),
        version: metadata.version,
        entrypoint: metadata.entrypoint,
        sessionKind: metadata.sessionKind ?? null,
        transcriptPath
      }))
      .digest("hex");
    const tokenFields = {
      agent: "claude",
      nativeThreadId: sessionId,
      cwd: path.resolve(cwd),
      source: "claude_transcript",
      agentVersion,
      fileToken,
      metadataFingerprint
    } as const;
    const candidateToken: TerminalThreadLifecycleCandidateToken =
      metadata.version === agentVersion
        ? {
            schema: "agent-knock-knock/thread-candidate-token",
            version: 1,
            ...tokenFields
          }
        : {
            schema: "agent-knock-knock/thread-candidate-token",
            version: 2,
            ...tokenFields,
            sourceAgentVersion: metadata.version
          };
    return {
      id: sessionId,
      cwd: path.resolve(cwd),
      transcriptPath,
      updatedAtMs: stable.mtimeMs,
      claudeVersion: metadata.version,
      rootInteractive: true,
      fileToken,
      metadataFingerprint,
      candidateToken
    };
  } finally {
    fs.closeSync(opened.fd);
  }
}

function claudeCandidateSourceAgentVersion(
  token: TerminalThreadLifecycleCandidateToken
): string {
  return token.version === 2 ? token.sourceAgentVersion : token.agentVersion;
}

function readClaudeHistoricalMetadata(
  fd: number,
  fileSize: number
): {
  sessionId: string;
  cwd: string;
  version: string;
  isSidechain: boolean;
  entrypoint: string;
  agentId?: string;
  teamName?: string;
  sessionKind?: string;
  loopSession: boolean;
} | undefined {
  if (fileSize <= 0 || !Number.isSafeInteger(fileSize)) {
    return undefined;
  }
  const bytesToRead = Math.min(
    fileSize,
    CLAUDE_HISTORICAL_METADATA_MAX_BYTES
  );
  const buffer = Buffer.allocUnsafe(bytesToRead);
  const bytesRead = fs.readSync(fd, buffer, 0, bytesToRead, 0);
  if (bytesRead !== bytesToRead) {
    throw new Error("Claude transcript changed while metadata was read");
  }
  const text = buffer.subarray(0, bytesRead).toString("utf8");
  const lastCompleteNewline = text.lastIndexOf("\n");
  if (lastCompleteNewline < 0) {
    if (fileSize > bytesRead) {
      throw new Error("Claude transcript metadata line exceeds the read limit");
    }
    return undefined;
  }
  const completeLines = text.slice(0, lastCompleteNewline).split("\n");
  for (const line of completeLines) {
    if (!line.trim()) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error("Claude transcript contains invalid root metadata JSONL");
    }
    if (!isRecord(parsed)) {
      throw new Error("Claude transcript root metadata must be an object");
    }
    const sessionId = nonEmptyString(parsed.sessionId);
    if (!sessionId) {
      continue;
    }
    const cwd = nonEmptyString(parsed.cwd);
    const version = nonEmptyString(parsed.version);
    const entrypoint = nonEmptyString(parsed.entrypoint);
    const hasIdentityMetadata =
      cwd !== undefined ||
      version !== undefined ||
      entrypoint !== undefined ||
      typeof parsed.isSidechain === "boolean" ||
      nonEmptyString(parsed.agentId) !== undefined ||
      nonEmptyString(parsed.teamName) !== undefined ||
      nonEmptyString(parsed.sessionKind) !== undefined;
    if (!hasIdentityMetadata) {
      // Verified Claude transcript profiles can prepend mode/permission-mode
      // records carrying only sessionId. Continue to the first full root row.
      continue;
    }
    if (!cwd || !version || !entrypoint || typeof parsed.isSidechain !== "boolean") {
      throw new Error("Claude transcript has incomplete root session metadata");
    }
    const sessionKind = nonEmptyString(parsed.sessionKind);
    return {
      sessionId: sessionId.toLowerCase(),
      cwd,
      version,
      isSidechain: parsed.isSidechain,
      entrypoint,
      agentId: nonEmptyString(parsed.agentId),
      teamName: nonEmptyString(parsed.teamName),
      sessionKind,
      loopSession:
        parsed.isLoop === true ||
        parsed.isLoopSession === true ||
        parsed.loopSession === true ||
        sessionKind === "loop"
    };
  }
  return undefined;
}

function sameClaudeThreadFileToken(
  left: TerminalThreadFileToken,
  right: TerminalThreadFileToken
): boolean {
  return left.path === right.path &&
    left.device === right.device &&
    left.inode === right.inode &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs;
}

/**
 * Records the immutable file boundary immediately before AKK submits a turn.
 * No transcript contents are retained in conversation state.
 */
export function captureClaudeTranscriptAnchor(
  options: CaptureClaudeTranscriptAnchorOptions
): ClaudeTranscriptAnchor | undefined {
  const sessionId = nonEmptyString(options.sessionId);
  const cwd = nonEmptyString(options.cwd);
  const pid = positiveInteger(options.pid);
  if (!sessionId || !cwd || pid === undefined || !CLAUDE_SESSION_ID_PATTERN.test(sessionId)) {
    return undefined;
  }

  const agent = exactInteractiveAgent(options.agentRows, pid);
  const agentStartedAtMs = positiveInteger(agent?.startedAt);
  if (
    !agent ||
    agentStartedAtMs === undefined ||
    agent.sessionId !== sessionId ||
    normalizePath(agent.cwd) !== normalizePath(cwd) ||
    (!isClaudeAgentIdleState(agent) && agent.status !== "shell")
  ) {
    return undefined;
  }

  const claudeHome = resolveClaudeTranscriptHome({
    claudeHome: options.claudeHome, configDir: agent.configDir
  });
  const history = options.capturePasteHistory ? captureClaudePasteHistoryBoundary(claudeHome) : undefined;
  const configDir = { ...(agent.configDir ? { config_dir: claudeHome } : {}), ...(history ? { paste_history_boundary: history } : {}) };
  const projectsRoot = projectsRootPath(claudeHome);
  if (!isRealDirectory(projectsRoot)) {
    if (agent.status === "shell") return undefined;
    if (
      lstatOrUndefined(projectsRoot) !== undefined ||
      !isRealDirectory(claudeHome)
    ) {
      return undefined;
    }
    return {
      schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
      ...configDir,
      session_id: sessionId,
      cwd: path.resolve(cwd),
      pid,
      agent_started_at_ms: agentStartedAtMs,
      captured_at: (options.now ?? new Date()).toISOString(),
      relative_path: expectedTranscriptRelativePath(sessionId, cwd),
      offset_bytes: 0,
      file_existed: false
    };
  }

  const located = locateTranscript(projectsRoot, sessionId);
  const relativePath = located?.relativePath ?? expectedTranscriptRelativePath(sessionId, cwd);
  if (!located) {
    if (agent.status === "shell") return undefined;
    return {
      schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
      ...configDir,
      session_id: sessionId,
      cwd: path.resolve(cwd),
      pid,
      agent_started_at_ms: agentStartedAtMs,
      captured_at: (options.now ?? new Date()).toISOString(),
      relative_path: relativePath,
      offset_bytes: 0,
      file_existed: false
    };
  }

  try {
    if (located.stat.size > 0 && !fileEndsWithNewline(located.fd, located.stat.size)) {
      throw new Error("Claude transcript did not end at a complete JSONL record before send");
    }
    if (agent.status === "shell" && !latestForegroundCompleted(located, sessionId, cwd)) {
      return undefined;
    }
    const stableStat = fs.fstatSync(located.fd);
    if (!sameStableTranscriptFile(located.stat, stableStat)) {
      throw new Error(
        "Claude transcript changed while its terminal submission anchor was captured"
      );
    }
    return {
      schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
      ...configDir,
      session_id: sessionId,
      cwd: path.resolve(cwd),
      pid,
      agent_started_at_ms: agentStartedAtMs,
      captured_at: (options.now ?? new Date()).toISOString(),
      relative_path: located.relativePath,
      offset_bytes: located.stat.size,
      file_existed: true,
      device: String(located.stat.dev),
      inode: String(located.stat.ino)
    };
  } finally {
    fs.closeSync(located.fd);
  }
}

/** A shell process is sendable only after its latest root prompt has ended. */
function latestForegroundCompleted(
  opened: { fd: number; stat: fs.Stats }, sessionId: string, cwd: string
): boolean {
  const entries = readBoundedCompleteJsonlTail(opened.fd, opened.stat.size,
    CLAUDE_TRANSCRIPT_MAX_TURN_BYTES);
  const prompt = latestClaudeRootHumanPromptEntry(entries)?.record;
  if (!prompt) return false;
  const hash = exactRequestFingerprint(userPromptText(prompt));
  const promptUuid = uuidValue(prompt.uuid);
  if (!hash || !promptUuid) return false;
  // completionFromRecords only uses the immutable snapshot's prompt/chain fields.
  return completionFromRecords({
    sessionId, cwd, expectedRequestHash: hash, expectedPromptUuid: promptUuid,
    records: orderClaudePrewrittenAttachments(entries.map(entry => entry.record)),
    transcriptFileId: transcriptFileId(sessionId, `${opened.stat.dev}:${opened.stat.ino}`)
  }, { allowClosedToolBatches: true, shellProbeRoot: promptUuid }) !== undefined;
}

/** Capture the latest exact, unfinished root prompt in a live Claude process. */
export function captureClaudeHumanStartedActiveTaskAnchor(
  options: CaptureClaudeHumanStartedActiveTaskOptions
): ClaudeHumanStartedActiveTaskAnchor | undefined {
  const sessionId = nonEmptyString(options.sessionId);
  const cwd = nonEmptyString(options.cwd);
  const pid = positiveInteger(options.pid);
  if (!sessionId || !cwd || pid === undefined || !CLAUDE_SESSION_ID_PATTERN.test(sessionId)) {
    return undefined;
  }
  const agent = exactInteractiveAgent(options.agentRows, pid);
  const agentStartedAtMs = positiveInteger(agent?.startedAt);
  if (
    !agent ||
    agentStartedAtMs === undefined ||
    agent.sessionId !== sessionId ||
    normalizePath(agent.cwd) !== normalizePath(cwd) ||
    !isActiveClaudeAgentState(agent)
  ) {
    return undefined;
  }

  const claudeHome = resolveClaudeTranscriptHome({
    claudeHome: options.claudeHome, configDir: agent.configDir
  });
  const configDir = agent.configDir ? { config_dir: claudeHome } : {};
  const projectsRoot = projectsRootPath(claudeHome);
  if (!isRealDirectory(projectsRoot)) {
    return undefined;
  }
  const opened = locateTranscript(projectsRoot, sessionId);
  if (!opened) {
    return undefined;
  }
  try {
    const before = opened.stat;
    const maxBytes = positiveClaudeByteLimit(options.maxTurnBytes);
    if (before.size === 0) {
      return undefined;
    }
    if (!fileEndsWithNewline(opened.fd, before.size)) {
      throw new Error(
        "Claude active-task transcript has an incomplete JSONL tail; retry"
      );
    }
    const recordEntries = readBoundedCompleteJsonlTail(
      opened.fd,
      before.size,
      maxBytes
    );
    const records = orderClaudePrewrittenAttachments(
      recordEntries.map((entry) => entry.record)
    );
    const after = fs.fstatSync(opened.fd);
    if (!sameStableTranscriptFile(before, after)) {
      throw new Error(
        "Claude active-task transcript changed while it was captured; retry"
      );
    }
    const promptEntry = latestClaudeRootHumanPromptEntry(recordEntries);
    if (!promptEntry) {
      if (before.size > maxBytes) {
        throw new Error("Claude active task exceeded the bounded local read limit");
      }
      return undefined;
    }
    const prompt = promptEntry.record;
    assertSupportedRecord(prompt, sessionId, cwd);
    const promptUuid = uuidValue(prompt.uuid);
    const promptText = userPromptText(prompt);
    const requestHash = exactRequestFingerprint(promptText);
    const claudeVersion = nonEmptyString(prompt.version);
    if (!promptUuid || !promptText || !requestHash || !claudeVersion) {
      throw new Error("Claude active root prompt has no exact supported identity");
    }
    const device = String(before.dev);
    const inode = String(before.ino);
    const fileId = transcriptFileId(sessionId, `${device}:${inode}`);
    const transcriptAnchor: ClaudeTranscriptAnchor = {
      schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
      ...configDir,
      session_id: sessionId,
      cwd: path.resolve(cwd),
      pid,
      agent_started_at_ms: agentStartedAtMs,
      captured_at: (options.now ?? new Date()).toISOString(),
      relative_path: opened.relativePath,
      offset_bytes: 0,
      file_existed: true,
      device,
      inode
    };
    const snapshot: ClaudeTranscriptTurnSnapshot = {
      anchor: transcriptAnchor,
      sessionId,
      cwd,
      expectedRequestHash: requestHash,
      expectedPromptUuid: promptUuid,
      records,
      transcriptFileId: fileId,
      observedEndOffsetBytes: before.size,
      observedChangeTimeMs: before.ctimeMs
    };
    if (completionFromRecords(snapshot, {
      requireVerifiableCompletionSignal: false
    })) {
      return undefined;
    }
    const activeTurn = pendingApprovalTurn(snapshot);
    if (!activeTurn) {
      throw new Error(
        "Claude active root prompt has no unique unfinished foreground chain"
      );
    }
    const base = {
      schema: "agent-knock-knock/claude-human-started-active-task-anchor" as const,
      version: 1 as const,
      ...configDir,
      session_id: sessionId,
      cwd: path.resolve(cwd),
      pid,
      agent_started_at_ms: agentStartedAtMs,
      captured_at: transcriptAnchor.captured_at,
      relative_path: opened.relativePath,
      device,
      inode,
      prompt_uuid: promptUuid,
      request_hash: requestHash,
      claude_version: claudeVersion,
      transcript_file_id: fileId,
      turn_start_offset_bytes: earliestClaudeTranscriptRecordOffset(
        recordEntries, activeTurn.descendants, promptEntry.offsetBytes
      ),
      observed_end_offset_bytes: before.size
    };
    return {
      ...base,
      anchor_fingerprint: sha256Hex(JSON.stringify(base))
    };
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** Observe only the exact root prompt named by a human-started task anchor. */
export function observeClaudeHumanStartedActiveTask(
  options: ObserveClaudeHumanStartedActiveTaskOptions
): ClaudeHumanStartedActiveTaskObservation {
  try {
    const anchor = validateClaudeHumanStartedActiveTaskAnchor(options.anchor);
    const checkpoint = claudeActiveTaskObservationCheckpoint(anchor, options);
    const resumeOffsetBytes = checkpoint.safe_resume_offset_bytes;
    const projectsRoot = projectsRootPath(resolveClaudeTranscriptHome({
      claudeHome: options.claudeHome,
      anchoredConfigDir: anchor.config_dir,
      configDir: exactInteractiveAgent(options.agentRows, anchor.pid)?.configDir
    }));
    if (!isRealDirectory(projectsRoot)) {
      return claudeActiveTaskUnavailable(
        "Claude transcript projects directory is unavailable"
      );
    }
    let opened: OpenTranscript | undefined;
    try {
      opened = openAnchoredTranscript(
        projectsRoot,
        claudeTranscriptAnchorForHumanStartedTask(anchor)
      );
    } catch (error) {
      if (
        isRetryableClaudeProviderIoError(error) ||
        (error instanceof Error &&
          error.message === "Claude transcript disappeared after the managed send")
      ) {
        return claudeActiveTaskUnavailable(
          error instanceof Error ? error.message : String(error)
        );
      }
      throw error;
    }
    if (!opened) {
      return claudeActiveTaskUnavailable(
        "the anchored Claude transcript is unavailable"
      );
    }
    try {
      const before = opened.stat;
      if (
        String(before.dev) !== anchor.device ||
        String(before.ino) !== anchor.inode
      ) {
        throw new Error("Claude active-task transcript identity changed after capture");
      }
      if (
        before.size < anchor.observed_end_offset_bytes ||
        before.size <= anchor.turn_start_offset_bytes
      ) {
        throw new Error("Claude active-task transcript was truncated after capture");
      }
      if (before.size < resumeOffsetBytes) {
        throw new Error("Claude active-task transcript was truncated after observation");
      }
      assertClaudeActiveTaskResumeBoundary(opened.fd, resumeOffsetBytes);
      const maxTurnBytes = positiveClaudeByteLimit(options.maxTurnBytes);
      const availableBytes = before.size - resumeOffsetBytes;
      const bytesToRead = Math.min(availableBytes, maxTurnBytes);
      if (bytesToRead === 0) {
        assertObservableClaudeActiveTaskAgent(options.agentRows, anchor);
        return {
          status: "pending",
          observedEndOffsetBytes: before.size,
          safeResumeOffsetBytes: resumeOffsetBytes,
          checkpoint
        };
      }
      const suffixBuffer = readExactTranscriptBytes(
        opened.fd,
        resumeOffsetBytes,
        bytesToRead
      );
      const completeLength = completeTranscriptJsonlPrefixLength(suffixBuffer);
      if (completeLength === 0 && availableBytes > maxTurnBytes) {
        throw new Error(
          "Claude active-task JSONL record exceeded the bounded local read limit"
        );
      }
      const safeResumeOffsetBytes = resumeOffsetBytes + completeLength;
      const suffixRecords = orderClaudePrewrittenAttachments(readCompleteJsonlRecordEntries(
        opened.fd,
        resumeOffsetBytes,
        completeLength,
        { preReadBuffer: suffixBuffer.subarray(0, completeLength) }
      ).map((entry) => entry.record));
      const after = fs.fstatSync(opened.fd);
      if (!sameStableTranscriptFile(before, after)) {
        assertObservableClaudeActiveTaskAgent(options.agentRows, anchor);
        return {
          status: "pending",
          observedEndOffsetBytes: after.size,
          safeResumeOffsetBytes: resumeOffsetBytes,
          checkpoint
        };
      }
      const advanced = advanceClaudeHumanStartedActiveTaskCheckpoint(
        anchor,
        checkpoint,
        checkpoint.record_count === 0
          ? initialClaudeTranscriptCheckpointRecords(
              suffixRecords, anchor.prompt_uuid, hasTurnCompletionSignal
            )
          : suffixRecords,
        safeResumeOffsetBytes
      );
      if (advanced.completion) {
        return { status: "completed", completion: advanced.completion };
      }
      assertObservableClaudeActiveTaskAgent(options.agentRows, anchor);
      return {
        status: "pending",
        observedEndOffsetBytes: before.size,
        safeResumeOffsetBytes,
        checkpoint: advanced.checkpoint
      };
    } finally {
      fs.closeSync(opened.fd);
    }
  } catch (error) {
    if (isRetryableClaudeProviderIoError(error)) {
      return claudeActiveTaskUnavailable(
        error instanceof Error ? error.message : String(error)
      );
    }
    return {
      status: "invalidated",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

export function validateClaudeHumanStartedActiveTaskAnchor(
  value: unknown
): ClaudeHumanStartedActiveTaskAnchor {
  if (
    !isRecord(value) ||
    value.schema !==
      "agent-knock-knock/claude-human-started-active-task-anchor" ||
    value.version !== 1
  ) {
    throw new Error("Claude human-started active-task anchor is invalid");
  }
  const allowedKeys = new Set([
    "schema", "version", "session_id", "cwd", "pid", "agent_started_at_ms",
    "captured_at", "relative_path", "device", "inode", "prompt_uuid",
    "request_hash", "claude_version", "transcript_file_id",
    "turn_start_offset_bytes", "observed_end_offset_bytes", "anchor_fingerprint",
    "config_dir"
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error("Claude human-started active-task anchor has unsupported fields");
  }
  const sessionId = uuidValue(value.session_id);
  validatedClaudeConfigDir(value.config_dir);
  const promptUuid = uuidValue(value.prompt_uuid);
  const cwd = nonEmptyString(value.cwd);
  const pid = positiveInteger(value.pid);
  const startedAt = positiveInteger(value.agent_started_at_ms);
  const relativePath = nonEmptyString(value.relative_path);
  const device = nonEmptyString(value.device);
  const inode = nonEmptyString(value.inode);
  const turnStartOffset = nonNegativeInteger(value.turn_start_offset_bytes);
  const observedEndOffset = positiveInteger(value.observed_end_offset_bytes);
  const capturedAt = typeof value.captured_at === "string"
    ? value.captured_at
    : undefined;
  if (
    !sessionId ||
    sessionId !== value.session_id ||
    !promptUuid ||
    promptUuid !== value.prompt_uuid ||
    !cwd ||
    !path.isAbsolute(cwd) ||
    path.resolve(cwd) !== cwd ||
    typeof value.pid !== "number" ||
    pid === undefined ||
    typeof value.agent_started_at_ms !== "number" ||
    startedAt === undefined ||
    !capturedAt ||
    validTimestampMs(capturedAt) === undefined ||
    new Date(capturedAt).toISOString() !== capturedAt ||
    !relativePath ||
    relativePath.includes("\0") ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    relativePath.split(/[\\/]/u).length !== 2 ||
    relativePath.split(/[\\/]/u).some((segment) =>
      !segment || segment === "." || segment === ".."
    ) ||
    path.basename(relativePath) !== `${sessionId}.jsonl` ||
    typeof value.turn_start_offset_bytes !== "number" ||
    turnStartOffset === undefined ||
    typeof value.observed_end_offset_bytes !== "number" ||
    observedEndOffset === undefined ||
    turnStartOffset >= observedEndOffset ||
    !decimalFileIdentity(device) ||
    !decimalFileIdentity(inode) ||
    !/^[0-9a-f]{64}$/u.test(String(value.request_hash)) ||
    !isCompatibleClaudeVersion(value.claude_version) ||
    !/^[0-9a-f]{24}$/u.test(String(value.transcript_file_id)) ||
    !/^[0-9a-f]{64}$/u.test(String(value.anchor_fingerprint))
  ) {
    throw new Error("Claude human-started active-task anchor identity is invalid");
  }
  const { anchor_fingerprint: _anchorFingerprint, ...base } = value;
  if (sha256Hex(JSON.stringify(base)) !== value.anchor_fingerprint) {
    throw new Error("Claude human-started active-task anchor fingerprint does not match");
  }
  const expectedFileId = transcriptFileId(
    sessionId,
    `${device}:${inode}`
  );
  if (expectedFileId !== value.transcript_file_id) {
    throw new Error("Claude human-started active-task transcript identity is invalid");
  }
  return value as unknown as ClaudeHumanStartedActiveTaskAnchor;
}

function claudeTranscriptAnchorForHumanStartedTask(
  anchor: ClaudeHumanStartedActiveTaskAnchor
): ClaudeTranscriptAnchor {
  return {
    schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
    ...(anchor.config_dir ? { config_dir: anchor.config_dir } : {}),
    session_id: anchor.session_id,
    cwd: anchor.cwd,
    pid: anchor.pid,
    agent_started_at_ms: anchor.agent_started_at_ms,
    captured_at: anchor.captured_at,
    relative_path: anchor.relative_path,
    offset_bytes: 0,
    file_existed: true,
    device: anchor.device,
    inode: anchor.inode
  };
}

function latestClaudeRootHumanPromptEntry(
  entries: readonly TranscriptRecordAtOffset[]
): TranscriptRecordAtOffset | undefined {
  return [...entries].reverse().find((entry) =>
    isClaudeRootHumanPrompt(entry.record)
  );
}

export function isClaudeRootHumanPrompt(record: TranscriptRecord): boolean {
  const origin = isRecord(record.origin) ? record.origin.kind : undefined;
  return record.type === "user" &&
    (record.isMeta !== true || origin === "peer") &&
    origin !== "task-notification" && record.isCompactSummary !== true &&
    record.isVisibleInTranscriptOnly !== true &&
    isRecord(record.message) &&
    record.message.role === "user" &&
    record.isSidechain !== true &&
    nonEmptyString(record.agentId) === undefined &&
    userPromptText(record) !== undefined;
}

function isActiveClaudeAgentState(agent: ClaudeAgentRow): boolean {
  return agent.status === "working" ||
    agent.status === "busy" ||
    (
      agent.status === "waiting" &&
      ["dialog open", "permission prompt", "input needed"].includes(agent.waitingFor ?? "")
    );
}

function isObservableClaudeAgentState(agent: ClaudeAgentRow): boolean {
  return isClaudeAgentIdleState(agent) || isActiveClaudeAgentState(agent);
}

function assertObservableClaudeActiveTaskAgent(
  rows: readonly ClaudeAgentRow[],
  anchor: ClaudeHumanStartedActiveTaskAnchor
): void {
  const agent = exactInteractiveAgent(rows, anchor.pid);
  if (
    !agent ||
    agent.startedAt !== anchor.agent_started_at_ms ||
    agent.sessionId !== anchor.session_id ||
    normalizePath(agent.cwd) !== normalizePath(anchor.cwd) ||
    !isObservableClaudeAgentState(agent)
  ) {
    throw new Error("Claude process identity changed after active-task capture");
  }
}

function positiveClaudeByteLimit(value: number | undefined): number {
  const result = value ?? CLAUDE_TRANSCRIPT_MAX_TURN_BYTES;
  if (!Number.isSafeInteger(result) || result <= 0) {
    throw new Error("Claude active-task byte limit is invalid");
  }
  return result;
}

const CLAUDE_ACTIVE_TASK_CHECKPOINT_SCHEMA =
  "agent-knock-knock/claude-human-started-active-task-checkpoint" as const;
const CLAUDE_ACTIVE_TASK_MAX_UNRESOLVED_TOOLS = 64;
const CLAUDE_ACTIVE_TASK_MAX_OPAQUE_ID_LENGTH = 256;

type ClaudeHumanStartedActiveTaskCheckpointBase = Omit<
  ClaudeHumanStartedActiveTaskCheckpoint,
  "checkpoint_fingerprint"
>;

export function initialClaudeHumanStartedActiveTaskCheckpoint(
  value: ClaudeHumanStartedActiveTaskAnchor
): ClaudeHumanStartedActiveTaskCheckpoint {
  const anchor = validateClaudeHumanStartedActiveTaskAnchor(value);
  return signedClaudeActiveTaskCheckpoint({
    schema: CLAUDE_ACTIVE_TASK_CHECKPOINT_SCHEMA,
    version: 1,
    anchor_fingerprint: anchor.anchor_fingerprint,
    safe_resume_offset_bytes: anchor.turn_start_offset_bytes,
    last_record_uuid: anchor.prompt_uuid,
    record_count: 0,
    chain_fingerprint: sha256Hex(
      `claude-active-task-checkpoint\0${anchor.anchor_fingerprint}`
    ),
    unresolved_tool_uses: []
  });
}

export function validateClaudeHumanStartedActiveTaskCheckpoint(
  value: unknown,
  anchorValue: ClaudeHumanStartedActiveTaskAnchor
): ClaudeHumanStartedActiveTaskCheckpoint {
  const anchor = validateClaudeHumanStartedActiveTaskAnchor(anchorValue);
  if (!isRecord(value)) {
    throw new Error("Claude active-task checkpoint is invalid");
  }
  const allowedKeys = new Set([
    "schema", "version", "anchor_fingerprint", "safe_resume_offset_bytes",
    "last_record_uuid", "record_count", "chain_fingerprint",
    "unresolved_tool_uses", "assistant_message_id", "assistant_text",
    "end_turn_message_id", "end_turn_assistant_uuid",
    "checkpoint_fingerprint"
  ]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error("Claude active-task checkpoint has unsupported fields");
  }
  const safeOffset = nonNegativeInteger(value.safe_resume_offset_bytes);
  const recordCount = nonNegativeInteger(value.record_count);
  const lastRecordUuid = uuidValue(value.last_record_uuid);
  const assistantMessageId = value.assistant_message_id === undefined
    ? undefined
    : uuidValue(value.assistant_message_id);
  const endTurnMessageId = value.end_turn_message_id === undefined
    ? undefined
    : uuidValue(value.end_turn_message_id);
  const endTurnAssistantUuid = value.end_turn_assistant_uuid === undefined
    ? undefined
    : uuidValue(value.end_turn_assistant_uuid);
  const assistantText = value.assistant_text;
  if (
    value.schema !== CLAUDE_ACTIVE_TASK_CHECKPOINT_SCHEMA ||
    value.version !== 1 ||
    value.anchor_fingerprint !== anchor.anchor_fingerprint ||
    typeof value.safe_resume_offset_bytes !== "number" ||
    safeOffset === undefined ||
    safeOffset < anchor.turn_start_offset_bytes ||
    typeof value.record_count !== "number" ||
    recordCount === undefined ||
    !lastRecordUuid ||
    lastRecordUuid !== value.last_record_uuid ||
    (recordCount === 0 && lastRecordUuid !== anchor.prompt_uuid) ||
    !sha256String(value.chain_fingerprint) ||
    !sha256String(value.checkpoint_fingerprint) ||
    (value.assistant_message_id !== undefined && !assistantMessageId) ||
    (value.end_turn_message_id !== undefined && !endTurnMessageId) ||
    (value.end_turn_assistant_uuid !== undefined && !endTurnAssistantUuid) ||
    (endTurnMessageId === undefined) !== (endTurnAssistantUuid === undefined) ||
    (endTurnMessageId !== undefined &&
      assistantMessageId !== endTurnMessageId) ||
    (assistantText !== undefined &&
      (
        typeof assistantText !== "string" ||
        !assistantText ||
        assistantText.length > 4000 ||
        boundedRedactedText(assistantText) !== assistantText ||
        assistantMessageId === undefined
      ))
  ) {
    throw new Error("Claude active-task checkpoint identity is invalid");
  }
  if (
    !Array.isArray(value.unresolved_tool_uses) ||
    value.unresolved_tool_uses.length >
      CLAUDE_ACTIVE_TASK_MAX_UNRESOLVED_TOOLS
  ) {
    throw new Error("Claude active-task checkpoint tool state is invalid");
  }
  const seenToolIds = new Set<string>();
  for (const entry of value.unresolved_tool_uses) {
    if (
      !isRecord(entry) ||
      Object.keys(entry).some((key) =>
        key !== "tool_use_id" && key !== "owner_uuid"
      ) ||
      !checkpointOpaqueId(entry.tool_use_id) ||
      !uuidValue(entry.owner_uuid) ||
      uuidValue(entry.owner_uuid) !== entry.owner_uuid ||
      seenToolIds.has(String(entry.tool_use_id))
    ) {
      throw new Error("Claude active-task checkpoint tool state is invalid");
    }
    seenToolIds.add(String(entry.tool_use_id));
  }
  const candidate = value as unknown as ClaudeHumanStartedActiveTaskCheckpoint;
  if (
    claudeActiveTaskCheckpointFingerprint(candidate) !==
      candidate.checkpoint_fingerprint
  ) {
    throw new Error("Claude active-task checkpoint fingerprint does not match");
  }
  return candidate;
}

function claudeActiveTaskObservationCheckpoint(
  anchor: ClaudeHumanStartedActiveTaskAnchor,
  options: ObserveClaudeHumanStartedActiveTaskOptions
): ClaudeHumanStartedActiveTaskCheckpoint {
  const checkpoint = options.checkpoint === undefined
    ? initialClaudeHumanStartedActiveTaskCheckpoint(anchor)
    : validateClaudeHumanStartedActiveTaskCheckpoint(options.checkpoint, anchor);
  if (
    options.resumeOffsetBytes !== undefined &&
    (
      !Number.isSafeInteger(options.resumeOffsetBytes) ||
      options.resumeOffsetBytes !== checkpoint.safe_resume_offset_bytes
    )
  ) {
    throw new Error(
      "Claude active-task resume offset does not match its continuation checkpoint"
    );
  }
  return checkpoint;
}

function signedClaudeActiveTaskCheckpoint(
  base: ClaudeHumanStartedActiveTaskCheckpointBase
): ClaudeHumanStartedActiveTaskCheckpoint {
  const checkpoint = {
    ...base,
    checkpoint_fingerprint: ""
  } satisfies ClaudeHumanStartedActiveTaskCheckpoint;
  return {
    ...checkpoint,
    checkpoint_fingerprint: claudeActiveTaskCheckpointFingerprint(checkpoint)
  };
}

function claudeActiveTaskCheckpointFingerprint(
  value: Omit<ClaudeHumanStartedActiveTaskCheckpoint, "checkpoint_fingerprint"> |
    ClaudeHumanStartedActiveTaskCheckpoint
): string {
  return sha256Hex(JSON.stringify({
    schema: value.schema,
    version: value.version,
    anchor_fingerprint: value.anchor_fingerprint,
    safe_resume_offset_bytes: value.safe_resume_offset_bytes,
    last_record_uuid: value.last_record_uuid,
    record_count: value.record_count,
    chain_fingerprint: value.chain_fingerprint,
    unresolved_tool_uses: value.unresolved_tool_uses,
    ...(value.assistant_message_id === undefined
      ? {}
      : { assistant_message_id: value.assistant_message_id }),
    ...(value.assistant_text === undefined
      ? {}
      : { assistant_text: value.assistant_text }),
    ...(value.end_turn_message_id === undefined
      ? {}
      : { end_turn_message_id: value.end_turn_message_id }),
    ...(value.end_turn_assistant_uuid === undefined
      ? {}
      : { end_turn_assistant_uuid: value.end_turn_assistant_uuid })
  }));
}

function sha256String(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/u.test(value);
}

function checkpointOpaqueId(value: unknown): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= CLAUDE_ACTIVE_TASK_MAX_OPAQUE_ID_LENGTH &&
    /^[A-Za-z0-9_.:-]+$/u.test(value);
}

interface ClaudeActiveTaskCheckpointAdvance {
  checkpoint: ClaudeHumanStartedActiveTaskCheckpoint;
  completion?: TerminalCompletionEvidence & {
    outcome: "success" | "failure";
  };
}

function advanceClaudeHumanStartedActiveTaskCheckpoint(
  anchor: ClaudeHumanStartedActiveTaskAnchor,
  checkpoint: ClaudeHumanStartedActiveTaskCheckpoint,
  records: readonly TranscriptRecord[],
  safeResumeOffsetBytes: number
): ClaudeActiveTaskCheckpointAdvance {
  let lastRecordUuid = checkpoint.last_record_uuid;
  let recordCount = checkpoint.record_count;
  let chainFingerprint = checkpoint.chain_fingerprint;
  const unresolvedToolUses = new Map(
    checkpoint.unresolved_tool_uses.map((entry) => [entry.tool_use_id, {
      tool_use_id: entry.tool_use_id,
      owner_uuid: entry.owner_uuid
    }])
  );
  let assistantMessageId = checkpoint.assistant_message_id;
  let assistantText = checkpoint.assistant_text;
  let endTurnMessageId = checkpoint.end_turn_message_id;
  let endTurnAssistantUuid = checkpoint.end_turn_assistant_uuid;
  let completion: ClaudeActiveTaskCheckpointAdvance["completion"];
  let durationSeen = false;

  for (const record of records) {
    if (recordCount === 0) {
      assertClaudeActiveTaskCheckpointPrompt(record, anchor);
      lastRecordUuid = anchor.prompt_uuid;
      ({ recordCount, chainFingerprint } = advanceClaudeCheckpointDigest(
        recordCount,
        chainFingerprint,
        record
      ));
      continue;
    }
    if (isClaudeRootHumanPrompt(record)) {
      if (completion) {
        break;
      }
      throw new Error(
        "a later Claude human prompt appeared before the anchored task completed"
      );
    }
    const recordUuid = claudeCheckpointRecordUuid(
      record,
      anchor,
      lastRecordUuid
    );
    if (recordUuid) {
      lastRecordUuid = recordUuid;
    }
    if (
      hasUnresolvedBackgroundWork(record) ||
      hasBlockingStopSummary(record)
    ) {
      throw new Error(
        "Claude anchored task acquired unsupported background or stop-hook work"
      );
    }

    advanceClaudeCheckpointToolState(
      record,
      recordUuid,
      unresolvedToolUses
    );

    if (record.type === "assistant") {
      const message = isRecord(record.message) ? record.message : undefined;
      if (message?.role !== "assistant") {
        throw new Error("Claude assistant record has an unsupported message role");
      }
      const rawMessageId = nonEmptyString(message.id);
      const messageId = rawMessageId === undefined
        ? undefined
        : uuidValue(rawMessageId);
      if (rawMessageId !== undefined && !messageId) {
        throw new Error("Claude assistant message has no stable UUID");
      }
      if (messageId && messageId !== assistantMessageId) {
        if (endTurnMessageId !== undefined) {
          throw new Error(
            "Claude assistant message changed after an end-turn signal"
          );
        }
        assistantMessageId = messageId;
        assistantText = undefined;
      }
      const recordText = textFromAssistantRecord(record);
      if (recordText) {
        if (!messageId || messageId !== assistantMessageId) {
          throw new Error("Claude assistant text has no stable message identity");
        }
        assistantText = appendBoundedRedactedClaudeText(
          assistantText,
          recordText
        );
      }
      if (record.isApiErrorMessage === true) {
        if (!recordUuid || validTimestampMs(record.timestamp) === undefined) {
          throw new Error("Claude API-error completion identity is invalid");
        }
        if (unresolvedToolUses.size > 0) {
          throw new Error("Claude API error left unresolved tool use state");
        }
        const error = safeErrorCode(record.error);
        completion = {
          source: "durable",
          outcome: "failure",
          text: assistantText || `Claude Code stopped with ${error}.`,
          timestamp: nonEmptyString(record.timestamp),
          id: recordUuid,
          confidence: "high",
          metadata: {
            match: "claude_transcript_api_error",
            session_id: anchor.session_id,
            prompt_uuid: anchor.prompt_uuid,
            error,
            transcript_schema: "claude_code_jsonl_v2",
            transcript_file_id: anchor.transcript_file_id
          }
        };
      } else {
        const stopReason = nonEmptyString(message.stop_reason);
        if (stopReason === "end_turn") {
          if (!recordUuid || !messageId) {
            throw new Error("Claude end-turn signal has no stable identity");
          }
          if (
            endTurnMessageId !== undefined &&
            endTurnMessageId !== messageId
          ) {
            throw new Error(
              "Claude active task contains multiple end-turn message identities"
            );
          }
          endTurnMessageId = messageId;
          endTurnAssistantUuid = recordUuid;
        } else if (stopReason !== undefined && stopReason !== "tool_use") {
          throw new Error(
            "Claude active task contains an unsupported terminal stop reason"
          );
        }
      }
    }

    if (record.type === "system" && record.subtype === "turn_duration") {
      if (durationSeen) {
        throw new Error("Claude transcript turn contains multiple turn_duration records");
      }
      durationSeen = true;
      if (
        !recordUuid ||
        validTimestampMs(record.timestamp) === undefined ||
        !endTurnMessageId ||
        !endTurnAssistantUuid ||
        assistantMessageId !== endTurnMessageId ||
        !assistantText ||
        unresolvedToolUses.size > 0
      ) {
        throw new Error(
          "Claude turn_duration has no complete incremental completion chain"
        );
      }
      completion = {
        source: "durable",
        outcome: "success",
        text: assistantText,
        timestamp: nonEmptyString(record.timestamp),
        id: recordUuid,
        confidence: "high",
        metadata: {
          match: "claude_transcript_turn_duration",
          session_id: anchor.session_id,
          prompt_uuid: anchor.prompt_uuid,
          assistant_message_id: endTurnMessageId,
          claude_version: anchor.claude_version,
          transcript_schema: "claude_code_jsonl_v2",
          transcript_file_id: anchor.transcript_file_id
        }
      };
    }

    ({ recordCount, chainFingerprint } = advanceClaudeCheckpointDigest(
      recordCount,
      chainFingerprint,
      record
    ));
  }

  const nextCheckpoint = signedClaudeActiveTaskCheckpoint({
    schema: CLAUDE_ACTIVE_TASK_CHECKPOINT_SCHEMA,
    version: 1,
    anchor_fingerprint: anchor.anchor_fingerprint,
    safe_resume_offset_bytes: safeResumeOffsetBytes,
    last_record_uuid: lastRecordUuid,
    record_count: recordCount,
    chain_fingerprint: chainFingerprint,
    unresolved_tool_uses: [...unresolvedToolUses.values()],
    ...(assistantMessageId === undefined
      ? {}
      : { assistant_message_id: assistantMessageId }),
    ...(assistantText === undefined ? {} : { assistant_text: assistantText }),
    ...(endTurnMessageId === undefined
      ? {}
      : { end_turn_message_id: endTurnMessageId }),
    ...(endTurnAssistantUuid === undefined
      ? {}
      : { end_turn_assistant_uuid: endTurnAssistantUuid })
  });
  return { checkpoint: nextCheckpoint, ...(completion ? { completion } : {}) };
}

function assertClaudeActiveTaskCheckpointPrompt(
  record: TranscriptRecord,
  anchor: ClaudeHumanStartedActiveTaskAnchor
): void {
  assertSupportedRecord(record, anchor.session_id, anchor.cwd);
  const promptText = userPromptText(record);
  if (
    !isClaudeRootHumanPrompt(record) ||
    uuidValue(record.uuid) !== anchor.prompt_uuid ||
    exactRequestFingerprint(promptText) !== anchor.request_hash ||
    nonEmptyString(record.version) !== anchor.claude_version
  ) {
    throw new Error("Claude anchored root prompt identity changed");
  }
}

function claudeCheckpointRecordUuid(
  record: TranscriptRecord,
  anchor: ClaudeHumanStartedActiveTaskAnchor,
  expectedParentUuid: string
): string | undefined {
  assertSupportedRecord(record, anchor.session_id, anchor.cwd);
  const recordUuid = uuidValue(record.uuid);
  const requiresIdentity = record.type === "user" ||
    record.type === "assistant" ||
    record.type === "system" ||
    record.type === "attachment" ||
    hasTurnCompletionSignal(record);
  if (!recordUuid) {
    if (requiresIdentity) {
      throw new Error(
        "Claude active-task record has no stable UUID"
      );
    }
    return undefined;
  }
  if (nonEmptyString(record.version) !== anchor.claude_version) {
    throw new Error(
      "Claude transcript turn changed schema versions while it was running"
    );
  }
  if (uuidValue(record.parentUuid) !== expectedParentUuid) {
    throw new Error(
      "Claude active-task record is not the next exact descendant"
    );
  }
  return recordUuid;
}

function advanceClaudeCheckpointToolState(
  record: TranscriptRecord,
  recordUuid: string | undefined,
  unresolved: Map<string, ClaudeHumanStartedActiveTaskCheckpointToolUse>
): void {
  const message = isRecord(record.message) ? record.message : undefined;
  const content = Array.isArray(message?.content) ? message.content : [];
  for (const block of content) {
    if (!isRecord(block)) {
      continue;
    }
    if (block.type === "tool_use") {
      const id = checkpointOpaqueId(block.id) ? block.id : undefined;
      if (!id || !recordUuid || unresolved.has(id)) {
        throw new Error("Claude active task contains invalid tool-use identity");
      }
      if (unresolved.size >= CLAUDE_ACTIVE_TASK_MAX_UNRESOLVED_TOOLS) {
        throw new Error("Claude active task has too many unresolved tool uses");
      }
      unresolved.set(id, { tool_use_id: id, owner_uuid: recordUuid });
    }
    if (block.type === "tool_result") {
      const id = checkpointOpaqueId(block.tool_use_id)
        ? block.tool_use_id
        : undefined;
      const pending = id ? unresolved.get(id) : undefined;
      if (
        !id ||
        !pending ||
        uuidValue(record.parentUuid) !== pending.owner_uuid ||
        uuidValue(record.sourceToolAssistantUUID) !== pending.owner_uuid
      ) {
        throw new Error("Claude active task contains invalid tool-result identity");
      }
      unresolved.delete(id);
    }
  }
}

function advanceClaudeCheckpointDigest(
  recordCount: number,
  chainFingerprint: string,
  record: TranscriptRecord
): { recordCount: number; chainFingerprint: string } {
  if (recordCount >= Number.MAX_SAFE_INTEGER) {
    throw new Error("Claude active-task checkpoint record count overflowed");
  }
  return {
    recordCount: recordCount + 1,
    chainFingerprint: sha256Hex(
      `${chainFingerprint}\0${sha256Hex(JSON.stringify(record))}`
    )
  };
}

function appendBoundedRedactedClaudeText(
  current: string | undefined,
  value: string
): string | undefined {
  const redacted = boundedRedactedText(value);
  if (!redacted) {
    return current;
  }
  return boundedRedactedText(current ? `${current}\n${redacted}` : redacted);
}

function assertClaudeActiveTaskResumeBoundary(fd: number, offset: number): void {
  if (offset > 0 && byteAt(fd, offset - 1) !== 0x0a) {
    throw new Error("Claude active-task resume offset is not a JSONL boundary");
  }
}

function readExactTranscriptBytes(
  fd: number,
  offset: number,
  length: number
): Buffer {
  const buffer = Buffer.allocUnsafe(length);
  let readTotal = 0;
  while (readTotal < length) {
    const bytesRead = fs.readSync(
      fd,
      buffer,
      readTotal,
      length - readTotal,
      offset + readTotal
    );
    if (bytesRead === 0) {
      break;
    }
    readTotal += bytesRead;
  }
  if (readTotal !== length) {
    throw new Error("Claude transcript changed while it was being read");
  }
  return buffer;
}

function completeTranscriptJsonlPrefixLength(buffer: Buffer): number {
  if (buffer.length === 0) {
    return 0;
  }
  const newline = buffer.lastIndexOf(0x0a);
  return newline < 0 ? 0 : newline + 1;
}

function claudeActiveTaskUnavailable(
  reason: string
): ClaudeHumanStartedActiveTaskObservation {
  return { status: "unavailable", reason, retryable: true };
}

function isRetryableClaudeProviderIoError(error: unknown): boolean {
  if (!isRecord(error) || typeof error.code !== "string") {
    return false;
  }
  return new Set([
    "EACCES", "EAGAIN", "EBUSY", "EIO", "EMFILE", "ENFILE", "ENOENT",
    "EPERM", "ESTALE", "ETIMEDOUT"
  ]).has(error.code);
}

/**
 * Detects one completed Claude Code turn from the append-only local transcript.
 * The detector intentionally fails closed on identity, schema, rotation, prompt,
 * background-work, and chain ambiguity.
 */
export function detectClaudeTranscriptCompletion(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions
): TerminalCompletionEvidence | undefined {
  const snapshot = readClaudeTranscriptTurnSnapshot(request, options, "foreground_complete");
  if (!snapshot) {
    return undefined;
  }
  const receipt = acceptedClaudeTurnEvidence(request);
  let acceptedAgentRoot: string | undefined;
  if (isRecord(receipt) && hasClaudeAgentPhaseForInput(snapshot.records, receipt.acceptanceId, isClaudeRootHumanPrompt)) {
    const saved = validateTerminalSubmissionAcceptanceEvidence(receipt, {
      source: "claude_transcript", nativeThreadId: snapshot.sessionId, requestHash: snapshot.expectedRequestHash
    });
    snapshot.expectedPromptUuid = saved.acceptanceId;
    const observed = acceptanceEvidenceFromSnapshot(snapshot);
    if (!observed) return undefined;
    assertSameClaudeTranscriptAcceptance(saved, observed, snapshot);
    acceptedAgentRoot = saved.acceptanceId;
  }
  const completion = completionFromRecords(snapshot, { acceptedAgentRoot });
  const agent = exactInteractiveAgent(options.agentRows, runtimePidFromContext(request.context)!);
  if (agent && !isClaudeAgentIdleState(agent) && agent.status !== "shell") {
    if (completion) {
      throw new Error("claude_completion_observation_conflict: bound process reports active but the managed foreground transcript is complete");
    }
    return undefined;
  }
  return completion;
}

/**
 * Observes completion after the exact bound Claude process is independently
 * proven dead. Unlike the ordinary live monitor detector, this API separates
 * a stable, fully inspected transcript with no completion from a transcript
 * that cannot be inspected or tied back to the durable native-acceptance
 * receipt. Callers may treat only `absent` as authority for orphan cleanup.
 */
export function observeClaudeDeadProcessTranscriptCompletion(
  request: TerminalDurableCompletionRequest,
  options: ObserveClaudeDeadProcessCompletionOptions
): ClaudeDeadProcessCompletionObservation {
  try {
    const snapshot = readClaudeTranscriptTurnSnapshot(
      request,
      options,
      "idle",
      "verified_dead_process"
    );
    if (!snapshot) {
      return {
        status: "unverifiable",
        reason: "Claude transcript could not be read with exact dead-process authority"
      };
    }
    const observedAcceptance = acceptanceEvidenceFromSnapshot(snapshot);
    if (!observedAcceptance) {
      throw new Error(
        "the exact accepted Claude prompt is absent from the anchored transcript"
      );
    }
    const persistedAcceptance = validateTerminalSubmissionAcceptanceEvidence(
      options.acceptanceEvidence,
      {
        source: "claude_transcript",
        nativeThreadId: snapshot.sessionId,
        requestHash: snapshot.expectedRequestHash
      }
    );
    assertSameClaudeTranscriptAcceptance(
      persistedAcceptance,
      observedAcceptance,
      snapshot
    );
    const completion = completionFromRecords(snapshot, {
      requireVerifiableCompletionSignal: true,
      acceptedAgentRoot: persistedAcceptance.acceptanceId
    });
    return completion
      ? { status: "present", completion }
      : { status: "absent" };
  } catch (error) {
    return {
      status: "unverifiable",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

/**
 * Detects native acceptance as soon as Claude appends the unique root user
 * row matching the managed request after the immutable pre-send byte anchor.
 * Unlike completion detection, acceptance does not require the agent to be
 * idle because the row is normally written while Claude is working.
 */
export function detectClaudeTranscriptAcceptance(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions
): ClaudeTranscriptAcceptanceEvidence | undefined {
  const snapshot = readClaudeTranscriptTurnSnapshot(request, options);
  if (!snapshot) {
    return undefined;
  }
  return acceptanceEvidenceFromSnapshot(snapshot);
}

/** Re-read the exact accepted prompt and original pre-send file before following a continuation. */
export function readAcceptedClaudeContinuationSource(request: TerminalDurableCompletionRequest,
  options: { claudeHome?: string; acceptanceEvidence: unknown }) {
  const receipt = validateTerminalSubmissionAcceptanceEvidence(options.acceptanceEvidence, {
    source: "claude_transcript", nativeThreadId: request.sessionId ?? "", requestHash: request.requestHash ?? ""
  });
  const snapshot = readClaudeTranscriptTurnSnapshot(request, { ...options, agentRows: [] },
    undefined, "durable_fallback", "text_and_hash", receipt.acceptanceId);
  if (!snapshot) return undefined;
  const observed = acceptanceEvidenceFromSnapshot(snapshot);
  if (!observed) return undefined;
  assertSameClaudeTranscriptAcceptance(receipt, observed, snapshot);
  const prompt = matchingManagedPrompt(snapshot)!;
  const tail = snapshot.records.slice(snapshot.records.indexOf(prompt) + 1);
  const markers = tail.filter(record => record.type === "continued-in");
  const marker = markers[0];
  if (markers.length !== 1 || marker.sessionId !== snapshot.sessionId ||
      tail.some(record => isClaudeRootHumanPrompt(record) || record.subtype === "turn_duration" ||
        record.type === "assistant" && isRecord(record.message) && record.message.stop_reason === "end_turn") ||
      tail.slice(tail.indexOf(marker) + 1).some(record => record.sessionId !== snapshot.sessionId ||
        !["last-prompt", "cost-state"].includes(String(record.type)) ||
        record.uuid !== undefined || record.parentUuid !== undefined || record.message !== undefined)) return undefined;
  return { anchor: snapshot.anchor, marker, receipt, managedPaste: snapshot.managedPaste, sourceBytes: snapshot.observedEndOffsetBytes,
    sourceChangeTimeMs: snapshot.observedChangeTimeMs };
}

/**
 * Observe one user-explicit fallback request without persisting its raw text.
 * The immutable pre-send transcript byte anchor plus the SHA-256 request hash
 * must identify exactly one post-anchor root prompt.
 */
export function detectClaudeTranscriptAcceptanceByHash(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions
): ClaudeTranscriptAcceptanceEvidence | undefined {
  const snapshot = readClaudeTranscriptTurnSnapshot(
    request,
    options,
    undefined,
    "live_monitor",
    "hash_only"
  );
  return snapshot ? acceptanceEvidenceFromSnapshot(snapshot) : undefined;
}

export function detectClaudeTranscriptCompletionByHash(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions
): TerminalCompletionEvidence | undefined {
  const snapshot = readClaudeTranscriptTurnSnapshot(
    request,
    options,
    "idle",
    "live_monitor",
    "hash_only"
  );
  return snapshot ? completionFromRecords(snapshot) : undefined;
}

/**
 * Observe a fallback Watch from its immutable pre-send transcript anchor.
 * Once acceptance has been persisted, the native prompt UUID becomes the
 * sole prompt selector so a later identical request cannot redirect the
 * Watch. This path intentionally requires only the durable transcript: a
 * completed callback remains recoverable after the pane or agent row exits.
 */
export function observeClaudeUserExplicitFallbackTranscript(
  request: TerminalDurableCompletionRequest,
  options: ObserveClaudeUserExplicitFallbackTranscriptOptions
): ClaudeUserExplicitFallbackTranscriptObservation {
  try {
    const sessionId = nonEmptyString(request.sessionId);
    const requestHash = nonEmptyString(request.requestHash);
    if (!sessionId || !requestHash) {
      throw new Error("Claude fallback transcript request identity is unavailable");
    }
    const persistedAcceptance = options.acceptanceEvidence === undefined
      ? undefined
      : validateTerminalSubmissionAcceptanceEvidence(
          options.acceptanceEvidence,
          {
            source: "claude_transcript",
            nativeThreadId: sessionId,
            requestHash
          }
        ) as ClaudeTranscriptAcceptanceEvidence;
    const acceptedPromptUuid = persistedAcceptance
      ? uuidValue(persistedAcceptance.acceptanceId)
      : undefined;
    if (persistedAcceptance && !acceptedPromptUuid) {
      throw new Error(
        "persisted Claude fallback acceptance has no exact prompt UUID"
      );
    }
    const snapshot = readClaudeTranscriptTurnSnapshot(
      request,
      { ...options, agentRows: [] },
      undefined,
      "durable_fallback",
      "hash_only",
      acceptedPromptUuid
    );
    if (!snapshot) {
      return { status: "pending" };
    }
    const observedAcceptance = acceptanceEvidenceFromSnapshot(snapshot);
    if (!observedAcceptance) {
      if (persistedAcceptance) {
        throw new Error(
          "the exact accepted Claude fallback prompt is absent from its transcript"
        );
      }
      return {
        status: "pending",
        observedEndOffsetBytes: snapshot.observedEndOffsetBytes
      };
    }
    if (persistedAcceptance) {
      assertSameClaudeTranscriptAcceptance(
        persistedAcceptance,
        observedAcceptance,
        snapshot
      );
    }
    if (!persistedAcceptance && hasClaudeAgentPhaseForInput(snapshot.records, observedAcceptance.acceptanceId, isClaudeRootHumanPrompt)) {
      return { status: "pending", acceptance: observedAcceptance, observedEndOffsetBytes: snapshot.observedEndOffsetBytes };
    }
    const completion = completionFromRecords(snapshot, {
      requireVerifiableCompletionSignal: true,
      acceptedAgentRoot: persistedAcceptance?.acceptanceId, allowPendingAgentPhase: true
    });
    if (!completion) {
      return {
        status: "pending",
        acceptance: persistedAcceptance ?? observedAcceptance,
        observedEndOffsetBytes: snapshot.observedEndOffsetBytes
      };
    }
    return {
      status: "completed",
      acceptance: persistedAcceptance ?? observedAcceptance,
      completion,
      observedEndOffsetBytes: snapshot.observedEndOffsetBytes
    };
  } catch (error) {
    return {
      status: "unavailable",
      reason: error instanceof Error ? error.message : String(error)
    };
  }
}

function acceptanceEvidenceFromSnapshot(
  snapshot: ClaudeTranscriptTurnSnapshot
): ClaudeTranscriptAcceptanceEvidence | undefined {
  const prompt = matchingManagedPrompt(snapshot);
  if (!prompt) {
    return undefined;
  }
  const promptUuid = uuidValue(prompt.uuid);
  const claudeVersion = nonEmptyString(prompt.version);
  if (!promptUuid || !claudeVersion) {
    throw new Error("matched Claude transcript prompt has no stable native identity");
  }
  const acceptedAt = String(prompt.timestamp);
  const evidenceBase = {
    source: "claude_transcript" as const,
    kind: "native_user_turn" as const,
    nativeThreadId: snapshot.sessionId,
    requestHash: snapshot.expectedRequestHash,
    acceptanceId: promptUuid,
    acceptedAt,
    anchorFingerprint: claudeTranscriptAnchorFingerprint(snapshot.anchor),
    metadata: {
      prompt_uuid: promptUuid,
      claude_version: claudeVersion,
      transcript_file_id: snapshot.transcriptFileId,
      anchor_offset_bytes: snapshot.anchor.offset_bytes,
      observed_end_offset_bytes: snapshot.observedEndOffsetBytes,
      agent_started_at_ms: snapshot.anchor.agent_started_at_ms
    }
  };
  return {
    ...evidenceBase,
    evidenceFingerprint: sha256Hex(JSON.stringify(evidenceBase))
  };
}

/**
 * Detects exactly one unresolved foreground Bash tool use for the current
 * AKK-managed Claude turn. It uses the same anchored, owner-private,
 * no-follow, bounded, stable transcript read as durable completion and fails
 * closed on identity changes, completed turns, background work, or ambiguity.
 */
export function detectClaudeTranscriptPendingApproval(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions
): ClaudeTranscriptPendingApprovalEvidence | undefined {
  const snapshot = readClaudeTranscriptTurnSnapshot(request, options);
  if (!snapshot) {
    return undefined;
  }
  return pendingApprovalFromRecords(snapshot);
}

function readClaudeTranscriptTurnSnapshot(
  request: TerminalDurableCompletionRequest,
  options: DetectClaudeTranscriptCompletionOptions,
  requiredAgentStatus?: "idle" | "foreground_complete",
  readMode:
    | "live_monitor"
    | "verified_dead_process"
    | "durable_fallback" = "live_monitor",
  requestIdentity: "text_and_hash" | "hash_only" = "text_and_hash",
  acceptedPromptUuid?: string
): ClaudeTranscriptTurnSnapshot | undefined {
  const unavailable = (reason: string): undefined => {
    if (readMode !== "live_monitor" || requiredAgentStatus === "foreground_complete") {
      throw new Error(reason);
    }
    return undefined;
  };
  const anchor = transcriptAnchorFromContext(request.context);
  if (!anchor) {
    return unavailable("Claude transcript anchor is unavailable");
  }

  const sessionId = nonEmptyString(request.sessionId);
  const cwd = nonEmptyString(request.cwd);
  const expectedRequestHash = nonEmptyString(request.requestHash);
  const requestTextHash = exactRequestFingerprint(request.requestText);
  const expectedPromptText = exactPromptText(request.requestText);
  const startedAtMs = validTimestampMs(request.startedAt);
  const capturedAtMs = validTimestampMs(anchor.captured_at);
  if (
    !sessionId ||
    !cwd ||
    !expectedRequestHash ||
    (
      requestIdentity === "text_and_hash" &&
      (
        !requestTextHash ||
        !expectedPromptText ||
        expectedRequestHash !== requestTextHash
      )
    ) ||
    startedAtMs === undefined ||
    capturedAtMs === undefined
  ) {
    return unavailable(
      "Claude transcript request metadata cannot be verified"
    );
  }
  if (
    anchor.schema_version !== CLAUDE_TRANSCRIPT_ANCHOR_VERSION ||
    anchor.session_id !== sessionId ||
    normalizePath(anchor.cwd) !== normalizePath(cwd) ||
    !CLAUDE_SESSION_ID_PATTERN.test(sessionId)
  ) {
    throw new Error("Claude transcript anchor does not match the managed terminal turn");
  }

  const runtimePid = runtimePidFromContext(request.context);
  if (runtimePid === undefined || runtimePid !== anchor.pid) {
    throw new Error("Claude transcript anchor PID does not match the active terminal runtime");
  }
  if (readMode !== "durable_fallback") {
    const agent = exactInteractiveAgent(options.agentRows, anchor.pid);
    if (!agent) {
      const missing = !options.agentRows.some(row => row.pid === anchor.pid);
      const code = missing ? "claude_bound_process_missing" : "claude_bound_process_ambiguous";
      throw Object.assign(new Error(`${code}: bound Claude PID ${anchor.pid} ${missing
        ? "has no matching entry after a successful registry observation; this does not prove the OS process exited"
        : "has no unique verified interactive registry entry"}`), { code });
    }
    if (
      agent.startedAt !== anchor.agent_started_at_ms ||
      agent.sessionId !== sessionId ||
      normalizePath(agent.cwd) !== normalizePath(cwd)
    ) {
      throw new Error("the Claude process session identity changed after the managed send");
    }
    if (requiredAgentStatus && requiredAgentStatus !== "foreground_complete" &&
      agent.status !== requiredAgentStatus) {
      return unavailable(
        `the exact Claude process is ${agent.status}, not ${requiredAgentStatus}`
      );
    }
  }

  const projectsRoot = projectsRootPath(resolveClaudeTranscriptHome({
    claudeHome: options.claudeHome,
    anchoredConfigDir: anchor.config_dir,
    configDir: readMode === "durable_fallback" ? undefined
      : exactInteractiveAgent(options.agentRows, anchor.pid)?.configDir
  }));
  if (!isRealDirectory(projectsRoot)) {
    return unavailable("Claude transcript projects directory is unavailable");
  }
  const opened = openAnchoredTranscript(projectsRoot, anchor);
  if (!opened) {
    return unavailable("the anchored Claude transcript is unavailable");
  }

  try {
    if (
      anchor.file_existed &&
      (String(opened.stat.dev) !== anchor.device || String(opened.stat.ino) !== anchor.inode)
    ) {
      throw new Error("Claude transcript was replaced or rotated after the managed send");
    }
    if (opened.stat.size < anchor.offset_bytes) {
      throw new Error("Claude transcript was truncated after the managed send");
    }

    const bytesToRead = opened.stat.size - anchor.offset_bytes;
    if (bytesToRead === 0) {
      // A verified file with no post-send bytes is ordinary pending work.
      if (readMode === "live_monitor") return undefined;
      return unavailable(
        "the anchored Claude transcript contains no post-send records"
      );
    }
    const maxTurnBytes = positiveInteger(options.maxTurnBytes) ??
      CLAUDE_TRANSCRIPT_MAX_TURN_BYTES;
    if (bytesToRead > maxTurnBytes) {
      throw new Error("Claude transcript turn exceeded the bounded local read limit");
    }
    if (
      readMode !== "live_monitor" &&
      !fileEndsWithNewline(opened.fd, opened.stat.size)
    ) {
      const message = "Claude transcript ends with an incomplete JSONL record";
      // A writer may finish a line on the next poll. A long-abandoned partial file is still invalid.
      const age = Date.now() - Math.trunc(opened.stat.mtimeMs);
      if (age >= 0 && age < PARTIAL_RECORD_WRITE_GRACE_MS) throw new ClaudeTranscriptSampleChanged(message);
      throw new Error(message);
    }

    const records = readCompleteJsonlRecords(
      opened.fd,
      anchor.offset_bytes,
      bytesToRead
    );
    const stableStat = fs.fstatSync(opened.fd);
    if (!sameStableTranscriptFile(opened.stat, stableStat)) {
      const message = "Claude transcript changed while dead-process completion was inspected";
      if (readMode !== "live_monitor") throw new ClaudeTranscriptSampleChanged(message);
      return unavailable(message);
    }
    if (records.length === 0) {
      if (readMode === "live_monitor") return undefined;
      return unavailable(
        "Claude transcript contains no complete post-send records"
      );
    }
    const fileId = transcriptFileId(sessionId, `${opened.stat.dev}:${opened.stat.ino}`);
    const pasteObservation = requestIdentity === "text_and_hash" ? verifyManagedPaste({
      records, anchor, configDir: path.dirname(projectsRoot), requestHash: expectedRequestHash, fileId,
      endOffset: opened.stat.size, receipt: options.acceptanceEvidence, expectedUuid: acceptedPromptUuid,
      conversation: isRecord(request.context) ? request.context.conversation : undefined
    }, request.requestText) : undefined;
    return {
      anchor,
      records,
      ...pasteObservation,
      sessionId,
      cwd,
      expectedRequestHash,
      expectedPromptText,
      ...(acceptedPromptUuid ? { expectedPromptUuid: acceptedPromptUuid } : {}),
      transcriptFileId: fileId,
      observedEndOffsetBytes: opened.stat.size,
      observedChangeTimeMs: opened.stat.ctimeMs
    };
  } finally {
    fs.closeSync(opened.fd);
  }
}

/** The anchor/registry cwd binds the process; a task may execute below it after cd. */
function managedExecutionDirectoryMatches(value: unknown, sessionCwd: string): boolean {
  const cwd = nonEmptyString(value);
  if (!cwd || !path.isAbsolute(cwd)) return false;
  const relative = path.relative(path.resolve(sessionCwd), path.resolve(cwd));
  return relative === "" ||
    (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

function matchingManagedPrompt(
  snapshot: Pick<ClaudeTranscriptTurnSnapshot, "records" | "sessionId" | "cwd" | "expectedRequestHash" | "expectedPromptText" | "expectedPromptUuid" | "managedPaste">
): TranscriptRecord | undefined {
  const promptCandidates = snapshot.records.filter((record) => {
    const promptText = snapshot.managedPaste?.record === record ? snapshot.managedPaste.text : userPromptText(record);
    const exactPromptIdentity = snapshot.expectedPromptUuid
      ? uuidValue(record.uuid) === snapshot.expectedPromptUuid
      : snapshot.expectedPromptText !== undefined
        ? exactPromptText(promptText) === snapshot.expectedPromptText
        : exactRequestFingerprint(promptText) === snapshot.expectedRequestHash;
    return isClaudeRootHumanPrompt(record) &&
      record.sessionId === snapshot.sessionId &&
      managedExecutionDirectoryMatches(record.cwd, snapshot.cwd) &&
      validTimestampMs(record.timestamp) !== undefined &&
      promptText !== undefined &&
      exactPromptIdentity &&
      exactRequestFingerprint(promptText) === snapshot.expectedRequestHash;
  });
  if (promptCandidates.length === 0) {
    return undefined;
  }
  if (promptCandidates.length !== 1) {
    throw new Error("multiple Claude transcript prompts matched the managed request");
  }

  const prompt = promptCandidates[0];
  const promptUuid = uuidValue(prompt.uuid);
  if (!promptUuid) {
    throw new Error("matched Claude transcript prompt has no stable UUID");
  }
  assertSupportedRecord(prompt, snapshot.sessionId);
  return prompt;
}

export function completionFromRecords(
  snapshot: Pick<ClaudeTranscriptTurnSnapshot, "records" | "sessionId" | "cwd" | "expectedRequestHash" | "expectedPromptText" | "expectedPromptUuid" | "transcriptFileId" | "managedPaste">,
  options: { requireVerifiableCompletionSignal?: boolean; allowClosedToolBatches?: boolean;
    shellProbeRoot?: string; acceptedAgentRoot?: string; allowPendingAgentPhase?: boolean } = {}
): TerminalCompletionEvidence | undefined {
  const {
    records,
    sessionId,
    transcriptFileId: fileId
  } = snapshot;
  const prompt = matchingManagedPrompt(snapshot);
  if (!prompt) {
    return undefined;
  }
  const promptUuid = uuidValue(prompt.uuid);
  if (!promptUuid) {
    throw new Error("matched Claude transcript prompt has no stable UUID");
  }

  const promptIndex = records.indexOf(prompt);
  const nextHumanPromptIndex = records.findIndex((record, index) =>
    index > promptIndex &&
    isClaudeRootHumanPrompt(record)
  );
  if (
    options.requireVerifiableCompletionSignal === true &&
    nextHumanPromptIndex >= 0
  ) {
    const nextHumanPrompt = records[nextHumanPromptIndex];
    if (!nextHumanPrompt || uuidValue(nextHumanPrompt.uuid) === undefined) {
      throw new Error(
        "Claude transcript next human prompt has no stable UUID"
      );
    }
    assertSupportedRecord(nextHumanPrompt, sessionId);
    if (!managedExecutionDirectoryMatches(nextHumanPrompt.cwd, snapshot.cwd)) {
      throw new Error("Claude next prompt execution directory is outside the bound session directory");
    }
  }
  const turnRecords = records.slice(
    promptIndex,
    nextHumanPromptIndex < 0 ? records.length : nextHumanPromptIndex
  );
  if (
    options.requireVerifiableCompletionSignal === true &&
    turnRecords.some((record) =>
      (
        ["user", "assistant", "system"].includes(String(record.type)) ||
        hasTurnCompletionSignal(record)
      ) && uuidValue(record.uuid) === undefined
    )
  ) {
    throw new Error(
      "Claude transcript turn contains a completion-relevant record without a stable UUID"
    );
  }
  const recordsByUuid = new Map<string, TranscriptRecord>();
  for (const record of turnRecords) {
    const uuid = uuidValue(record.uuid);
    if (!uuid) {
      continue;
    }
    if (recordsByUuid.has(uuid)) {
      throw new Error("Claude transcript contains a duplicate record UUID");
    }
    recordsByUuid.set(uuid, record);
  }
  assertParentsPrecedeChildren(turnRecords, recordsByUuid);
  const descendants = turnRecords.filter((record) =>
    uuidValue(record.uuid) !== undefined &&
    descendantChain(recordsByUuid, promptUuid, record) !== undefined
  );
  if (descendants.length !== recordsByUuid.size) {
    throw new Error("Claude transcript turn contains an unlinked UUID branch");
  }
  for (const record of descendants) {
    assertSupportedRecord(record, sessionId);
  }
  assertSameClaudeVersion(...descendants);
  const absentOrUnverifiable = (): undefined => {
    if (
      options.requireVerifiableCompletionSignal === true &&
      descendants.some(hasTurnCompletionSignal)
    ) {
      throw new Error(
        "Claude transcript contains a completion signal without one complete verifiable completion chain"
      );
    }
    return undefined;
  };
  const wakeups = claudeBashWaits(turnRecords);
  // A shell admission probe can prove the latest foreground ended. It cannot
  // supply a managed acceptance receipt to a monitor or a hash-only reader.
  const verifyPhases = options.acceptedAgentRoot === promptUuid ||
    (wakeups.size > 0 && options.shellProbeRoot === promptUuid);
  const phaseEnd = verifyPhases &&
    descendants.every(row => managedExecutionDirectoryMatches(row.cwd, snapshot.cwd))
    ? observeClaudeAgentPhase(prompt, turnRecords, descendants, isClaudeRootHumanPrompt, wakeups) : undefined;
  if (phaseEnd === "pending") return options.allowPendingAgentPhase ? undefined : absentOrUnverifiable();
  if (descendants.some((record) =>
    record.isSidechain === true ||
    nonEmptyString(record.agentId) !== undefined ||
    (!phaseEnd && hasBlockingCompletionWork(record, descendants))
  )) {
    return absentOrUnverifiable();
  }
  if (hasUnresolvedToolUse(descendants, !!phaseEnd) && (!options.allowClosedToolBatches ||
    !hasClosedClaudeToolBatches(prompt, descendants, sessionId, isClaudeRootHumanPrompt))) {
    return absentOrUnverifiable();
  }
  if (descendants.some(hasBlockingStopSummary)) {
    return absentOrUnverifiable();
  }

  const durations = phaseEnd ? [phaseEnd] : descendantRecords(
    turnRecords,
    recordsByUuid,
    promptUuid,
    (record) => record.type === "system" && record.subtype === "turn_duration"
  );
  // A linked wait cannot settle on a foreground duration. Preserve explicit
  // API failures before the first duration on a verified managed request.
  if (!phaseEnd && wakeups.size && (durations.length || options.acceptedAgentRoot !== promptUuid)) {
    return absentOrUnverifiable();
  }
  if (durations.length > 1) {
    throw new Error("Claude transcript turn contains multiple turn_duration records");
  }
  const duration = durations[0];
  if (!duration) {
    const failures = descendantRecords(
      turnRecords,
      recordsByUuid,
      promptUuid,
      (record) =>
        record.type === "assistant" &&
        record.isApiErrorMessage === true &&
        nonEmptyString(record.error) !== undefined
    );
    const failure = failures.at(-1);
    const lastDescendant = [...turnRecords].reverse().find((record) =>
      uuidValue(record.uuid) !== undefined &&
      descendantChain(recordsByUuid, promptUuid, record) !== undefined
    );
    if (!failure || failure !== lastDescendant) {
      return absentOrUnverifiable();
    }

    assertSupportedRecord(failure, sessionId);
    assertSameClaudeVersion(prompt, failure);
    const error = safeErrorCode(failure.error);
    const assistantText = assistantTextForMessage(
      turnRecords,
      recordsByUuid,
      promptUuid,
      failure
    );
    return {
      source: "durable",
      outcome: "failure",
      text: boundedRedactedText(
        assistantText || `Claude Code stopped with ${error}.`
      ),
      timestamp: nonEmptyString(failure.timestamp),
      id: uuidValue(failure.uuid),
      confidence: "high",
      metadata: {
        match: "claude_transcript_api_error",
        session_id: sessionId,
        prompt_uuid: promptUuid,
        error,
        transcript_schema: "claude_code_jsonl_v2",
        transcript_file_id: fileId
      }
    };
  }
  if (turnRecords.slice(turnRecords.indexOf(duration) + 1).some(record =>
    record.type === "assistant" || record.type === "user")) return absentOrUnverifiable();
  assertSupportedRecord(duration, sessionId);
  if (validTimestampMs(duration.timestamp) === undefined) {
    throw new Error("Claude turn_duration has no valid timestamp");
  }

  const chain = descendantChain(recordsByUuid, promptUuid, duration);
  if (!chain) {
    return absentOrUnverifiable();
  }
  const finalAssistant = [...chain].reverse().find((record) =>
    record.type === "assistant" &&
    isRecord(record.message) &&
    record.message.role === "assistant" &&
    record.message.stop_reason === "end_turn"
  );
  if (!finalAssistant) {
    throw new Error("Claude turn_duration was not linked to an end_turn assistant record");
  }
  assertSupportedRecord(finalAssistant, sessionId);
  assertSameClaudeVersion(prompt, finalAssistant, duration);

  const finalMessage = isRecord(finalAssistant.message)
    ? finalAssistant.message
    : undefined;
  const messageId = uuidValue(finalMessage?.id);
  if (!messageId) {
    throw new Error("Claude final assistant message has no stable UUID");
  }
  const assistantText = assistantTextForMessage(
    turnRecords,
    recordsByUuid,
    promptUuid,
    finalAssistant
  );
  if (!assistantText) {
    if (options.requireVerifiableCompletionSignal === true) {
      throw new Error(
        "Claude completion signal has no verifiable assistant text"
      );
    }
    return undefined;
  }
  const promptId = nonEmptyString(prompt.promptId);
  return {
    source: "durable",
    outcome: "success",
    text: boundedRedactedText(assistantText),
    timestamp: nonEmptyString(duration.timestamp),
    id: uuidValue(duration.uuid),
    confidence: "high",
    metadata: {
      match: "claude_transcript_turn_duration",
      completion_scope: "foreground_turn",
      session_id: sessionId,
      prompt_uuid: promptUuid,
      ...(promptId ? { prompt_id: promptId } : {}),
      assistant_message_id: messageId,
      claude_version: nonEmptyString(finalAssistant.version),
      transcript_schema: "claude_code_jsonl_v2",
      transcript_file_id: fileId
    }
  };
}

interface PendingApprovalTurn {
  promptUuid: string;
  descendants: TranscriptRecord[];
  lastDescendant: TranscriptRecord;
}

interface PendingApprovalToolUse {
  id: string;
  name: string;
  input: Record<string, unknown>;
  owner: TranscriptRecord;
  ownerUuid: string;
  ownerToolUseCount: number;
}

interface PendingApprovalToolResult {
  parentUuid?: string;
  sourceAssistantUuid?: string;
}

function pendingApprovalFromRecords(
  snapshot: ClaudeTranscriptTurnSnapshot
): ClaudeTranscriptPendingApprovalEvidence | undefined {
  const turn = pendingApprovalTurn(snapshot);
  if (!turn) {
    return undefined;
  }
  const pending = pendingApprovalToolUse(turn.descendants);
  if (!pending) {
    return undefined;
  }
  return pendingApprovalEvidence(
    snapshot,
    turn.promptUuid,
    turn.lastDescendant,
    pending
  );
}

function pendingApprovalTurn(
  snapshot: ClaudeTranscriptTurnSnapshot
): PendingApprovalTurn | undefined {
  const prompt = matchingManagedPrompt(snapshot);
  if (!prompt) {
    return undefined;
  }
  const promptUuid = uuidValue(prompt.uuid);
  if (!promptUuid) {
    throw new Error("matched Claude transcript prompt has no stable UUID");
  }

  const promptIndex = snapshot.records.indexOf(prompt);
  const nextHumanPrompt = snapshot.records.find((record, index) =>
    index > promptIndex &&
    record.type === "user" &&
    isRecord(record.message) &&
    record.message.role === "user" &&
    record.isSidechain !== true &&
    nonEmptyString(record.agentId) === undefined &&
    userPromptText(record) !== undefined
  );
  if (nextHumanPrompt) {
    return undefined;
  }

  const turnRecords = snapshot.records.slice(promptIndex);
  if (
    turnRecords.some(hasUnresolvedBackgroundWork) ||
    turnRecords.some((record) =>
      uuidValue(record.uuid) === undefined &&
      (record.type === "assistant" || record.type === "user" || record.type === "system")
    )
  ) {
    return undefined;
  }
  const recordsByUuid = new Map<string, TranscriptRecord>();
  for (const record of turnRecords) {
    const recordUuid = uuidValue(record.uuid);
    if (!recordUuid) {
      continue;
    }
    if (recordsByUuid.has(recordUuid)) {
      throw new Error("Claude transcript contains a duplicate record UUID");
    }
    recordsByUuid.set(recordUuid, record);
  }
  assertParentsPrecedeChildren(turnRecords, recordsByUuid);

  const descendants = turnRecords.filter((record) =>
    uuidValue(record.uuid) !== undefined &&
    descendantChain(recordsByUuid, promptUuid, record) !== undefined
  );
  if (descendants.length !== recordsByUuid.size) {
    throw new Error("Claude transcript turn contains an unlinked UUID branch");
  }
  for (const record of descendants) {
    assertSupportedRecord(record, snapshot.sessionId);
  }
  assertSameClaudeVersion(...descendants);
  if (descendants.some((record) =>
    record.type !== "user" &&
    record.type !== "assistant" &&
    record.type !== "attachment"
  )) {
    return undefined;
  }
  if (descendants.some((record) =>
    record.isSidechain === true ||
    nonEmptyString(record.agentId) !== undefined ||
    hasUnresolvedBackgroundWork(record)
  )) {
    return undefined;
  }
  if (descendants.some((record) => record.subtype === "stop_hook_summary")) {
    return undefined;
  }
  const completionSignals = descendants.filter(hasTurnCompletionSignal);
  if (
    completionSignals.length > 0 &&
    !isPendingClaudeTurnDurationAppend(descendants, completionSignals)
  ) {
    return undefined;
  }

  const lastDescendant = descendants.at(-1);
  if (!lastDescendant) {
    return undefined;
  }
  const linearChain = descendantChain(recordsByUuid, promptUuid, lastDescendant);
  if (!linearChain || linearChain.length !== descendants.length) {
    return undefined;
  }
  return { promptUuid, descendants, lastDescendant };
}

function isPendingClaudeTurnDurationAppend(
  descendants: readonly TranscriptRecord[],
  completionSignals: readonly TranscriptRecord[]
): boolean {
  if (completionSignals.length === 0 || hasUnresolvedToolUse(descendants)) {
    return false;
  }
  const messageIds = new Set<string>();
  for (const candidate of completionSignals) {
    const message = isRecord(candidate.message) ? candidate.message : undefined;
    const messageId = uuidValue(message?.id);
    if (
      candidate.type !== "assistant" ||
      candidate.isApiErrorMessage === true ||
      message?.role !== "assistant" ||
      message.stop_reason !== "end_turn" ||
      uuidValue(candidate.uuid) === undefined ||
      !messageId
    ) {
      return false;
    }
    messageIds.add(messageId);
  }
  const finalSignal = completionSignals.at(-1);
  return messageIds.size === 1 &&
    finalSignal === descendants.at(-1) &&
    finalSignal !== undefined;
}

function pendingApprovalToolUse(
  descendants: readonly TranscriptRecord[]
): PendingApprovalToolUse | undefined {
  const toolUses = new Map<string, PendingApprovalToolUse>();
  const toolResults = new Map<string, PendingApprovalToolResult>();
  for (const record of descendants) {
    const message = isRecord(record.message) ? record.message : undefined;
    const content = Array.isArray(message?.content) ? message.content : [];
    const ownerToolUseCount = content.filter((block) =>
      isRecord(block) && block.type === "tool_use"
    ).length;
    for (const block of content) {
      if (!isRecord(block)) {
        continue;
      }
      if (block.type === "tool_use") {
        const id = nonEmptyString(block.id);
        const name = nonEmptyString(block.name);
        const input = isRecord(block.input) ? block.input : undefined;
        const ownerUuid = uuidValue(record.uuid);
        if (!id || !name || !input || !ownerUuid) {
          throw new Error("Claude transcript contains a malformed tool_use record");
        }
        if (toolUses.has(id)) {
          throw new Error("Claude transcript contains a duplicate tool_use id");
        }
        toolUses.set(id, {
          id,
          name,
          input,
          owner: record,
          ownerUuid,
          ownerToolUseCount
        });
      } else if (block.type === "tool_result") {
        const id = nonEmptyString(block.tool_use_id);
        if (!id) {
          throw new Error("Claude transcript contains a malformed tool_result record");
        }
        if (toolResults.has(id)) {
          throw new Error("Claude transcript contains a duplicate tool_result id");
        }
        toolResults.set(id, {
          parentUuid: uuidValue(record.parentUuid),
          sourceAssistantUuid: uuidValue(record.sourceToolAssistantUUID)
        });
      }
    }
  }

  for (const [id, result] of toolResults) {
    const toolUse = toolUses.get(id);
    if (
      !toolUse ||
      result.parentUuid !== toolUse.ownerUuid ||
      result.sourceAssistantUuid !== toolUse.ownerUuid
    ) {
      throw new Error("Claude transcript contains an ambiguously linked tool_result");
    }
  }
  if ([...toolUses.values()].some((toolUse) => toolUse.ownerToolUseCount !== 1)) {
    return undefined;
  }
  const unresolved = [...toolUses.values()].filter((toolUse) =>
    !toolResults.has(toolUse.id)
  );
  if (unresolved.length !== 1) {
    return undefined;
  }
  return unresolved[0];
}

function pendingApprovalEvidence(
  snapshot: ClaudeTranscriptTurnSnapshot,
  promptUuid: string,
  lastDescendant: TranscriptRecord,
  pending: PendingApprovalToolUse
): ClaudeTranscriptPendingApprovalEvidence | undefined {
  const pendingMessage = isRecord(pending.owner.message)
    ? pending.owner.message
    : undefined;
  if (
    pending.name !== "Bash" ||
    pending.owner !== lastDescendant ||
    pendingMessage?.role !== "assistant" ||
    pendingMessage.stop_reason !== "tool_use"
  ) {
    return undefined;
  }

  const command = pending.input.command;
  if (
    typeof command !== "string" ||
    command.trim().length === 0 ||
    /[\u0000-\u001f\u007f\u2028\u2029]/u.test(command)
  ) {
    return undefined;
  }
  const commandCwd = normalizePath(pending.owner.cwd);
  if (!commandCwd || commandCwd !== normalizePath(snapshot.cwd)) {
    return undefined;
  }
  const claudeVersion = nonEmptyString(pending.owner.version);
  if (!claudeVersion) {
    throw new Error("Claude pending Bash tool use has no compatible version");
  }
  if (!isCompatibleClaudeVersion(claudeVersion)) {
    return undefined;
  }

  const commandSha256 = sha256Hex(command);
  const evidenceFingerprint = sha256Hex(JSON.stringify({
    schema_version: 1,
    source: "claude_transcript",
    kind: "run_command",
    session_id: snapshot.sessionId,
    cwd: commandCwd,
    pid: snapshot.anchor.pid,
    agent_started_at_ms: snapshot.anchor.agent_started_at_ms,
    anchor_offset_bytes: snapshot.anchor.offset_bytes,
    observed_end_offset_bytes: snapshot.observedEndOffsetBytes,
    prompt_uuid: promptUuid,
    assistant_uuid: pending.ownerUuid,
    tool_use_id: pending.id,
    claude_version: claudeVersion,
    transcript_file_id: snapshot.transcriptFileId,
    request_sha256: snapshot.expectedRequestHash,
    command_sha256: commandSha256
  }));
  return {
    source: "claude_transcript",
    kind: "run_command",
    command,
    cwd: commandCwd,
    toolName: "Bash",
    toolUseId: pending.id,
    promptUuid,
    assistantUuid: pending.ownerUuid,
    claudeVersion,
    transcriptFileId: snapshot.transcriptFileId,
    commandSha256,
    evidenceFingerprint,
    observedEndOffsetBytes: snapshot.observedEndOffsetBytes
  };
}

export function transcriptAnchorFromContext(context: unknown): ClaudeTranscriptAnchor | undefined {
  if (!isRecord(context)) {
    return undefined;
  }
  const nativeTakeover = isRecord(context.nativeTakeover)
    ? context.nativeTakeover
    : undefined;
  const value = nativeTakeover?.claude_transcript_anchor ?? context.claudeTranscriptAnchor;
  if (!isRecord(value)) {
    return undefined;
  }
  const schemaVersion = Number(value.schema_version);
  const sessionId = nonEmptyString(value.session_id);
  const cwd = nonEmptyString(value.cwd);
  const pid = positiveInteger(value.pid);
  const agentStartedAtMs = positiveInteger(value.agent_started_at_ms);
  const capturedAt = nonEmptyString(value.captured_at);
  const relativePath = nonEmptyString(value.relative_path);
  const offsetBytes = nonNegativeInteger(value.offset_bytes);
  const device = nonEmptyString(value.device);
  const inode = nonEmptyString(value.inode);
  const fileExisted = value.file_existed;
  const configDir = validatedClaudeConfigDir(value.config_dir);
  const history = validatedClaudePasteHistoryBoundary(value.paste_history_boundary);
  if (
    schemaVersion !== CLAUDE_TRANSCRIPT_ANCHOR_VERSION ||
    !sessionId ||
    !cwd ||
    pid === undefined ||
    agentStartedAtMs === undefined ||
    !capturedAt ||
    validTimestampMs(capturedAt) === undefined ||
    !relativePath ||
    offsetBytes === undefined ||
    typeof fileExisted !== "boolean" ||
    (
      fileExisted
        ? !decimalFileIdentity(device) || !decimalFileIdentity(inode)
        : offsetBytes !== 0 || device !== undefined || inode !== undefined
    )
  ) {
    throw new Error("Claude transcript anchor is invalid");
  }
  return {
    schema_version: CLAUDE_TRANSCRIPT_ANCHOR_VERSION,
    ...(configDir ? { config_dir: configDir } : {}),
    ...(history ? { paste_history_boundary: history } : {}),
    session_id: sessionId,
    cwd,
    pid,
    agent_started_at_ms: agentStartedAtMs,
    captured_at: capturedAt,
    relative_path: relativePath,
    offset_bytes: offsetBytes,
    file_existed: fileExisted,
    ...(device ? { device } : {}),
    ...(inode ? { inode } : {})
  };
}

function openAnchoredTranscript(
  projectsRoot: string,
  anchor: ClaudeTranscriptAnchor
): OpenTranscript | undefined {
  if (path.basename(anchor.relative_path) !== `${anchor.session_id}.jsonl`) {
    throw new Error("Claude transcript anchor filename does not match its session");
  }
  const candidates = locateTranscriptCandidates(projectsRoot, anchor.session_id);
  if (candidates.length > 1) {
    for (const candidate of candidates) {
      fs.closeSync(candidate.fd);
    }
    throw new Error("multiple local Claude transcripts matched the active session");
  }
  const candidate = candidates[0];
  if (candidate) {
    if (anchor.file_existed && candidate.relativePath !== anchor.relative_path) {
      fs.closeSync(candidate.fd);
      throw new Error("Claude transcript moved after the managed send");
    }
    return candidate;
  }
  if (anchor.file_existed) {
    throw new Error("Claude transcript disappeared after the managed send");
  }
  return undefined;
}

function locateTranscript(
  projectsRoot: string,
  sessionId: string
): OpenTranscript | undefined {
  const candidates = locateTranscriptCandidates(projectsRoot, sessionId);
  if (candidates.length > 1) {
    for (const candidate of candidates) {
      fs.closeSync(candidate.fd);
    }
    throw new Error("multiple local Claude transcripts matched the active session");
  }
  return candidates[0];
}

function locateTranscriptCandidates(
  projectsRoot: string,
  sessionId: string
): OpenTranscript[] {
  const candidates: OpenTranscript[] = [];
  for (const entry of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) {
      continue;
    }
    const relativePath = path.join(entry.name, `${sessionId}.jsonl`);
    const candidate = openRelativeTranscript(projectsRoot, relativePath);
    if (candidate) {
      candidates.push(candidate);
    }
  }
  return candidates;
}

function openRelativeTranscript(
  projectsRoot: string,
  relativePath: string
): OpenTranscript | undefined {
  const segments = relativePath.split(/[\\/]/u);
  if (
    segments.length !== 2 ||
    !segments[0] ||
    segments[0] === "." ||
    segments[0] === ".." ||
    !CLAUDE_SESSION_ID_PATTERN.test(path.basename(segments[1], ".jsonl")) ||
    segments[1] !== `${path.basename(segments[1], ".jsonl")}.jsonl`
  ) {
    throw new Error("Claude transcript anchor contains an invalid relative path");
  }
  const projectDirectory = path.join(projectsRoot, segments[0]);
  const directoryStat = lstatOrUndefined(projectDirectory);
  if (!directoryStat || !directoryStat.isDirectory() || directoryStat.isSymbolicLink()) {
    return undefined;
  }
  const transcriptPath = path.join(projectDirectory, segments[1]);
  const fileStat = lstatOrUndefined(transcriptPath);
  if (!fileStat) {
    return undefined;
  }
  if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
    throw new Error("Claude transcript must be a non-symlink regular file");
  }

  const fd = fs.openSync(
    transcriptPath,
    fs.constants.O_RDONLY | NO_FOLLOW_FLAG
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) {
      throw new Error("Claude transcript must be a regular file");
    }
    assertPrivateTranscriptFile(stat);
    return {
      fd,
      stat,
      relativePath: path.join(segments[0], segments[1])
    };
  } catch (error) {
    fs.closeSync(fd);
    throw error;
  }
}

function readCompleteJsonlRecords(
  fd: number,
  offset: number,
  length: number
): TranscriptRecord[] {
  return orderClaudePrewrittenAttachments(
    readCompleteJsonlRecordEntries(fd, offset, length)
      .map((entry) => entry.record)
  );
}

function readBoundedCompleteJsonlTail(
  fd: number,
  endOffset: number,
  maxBytes: number
): TranscriptRecordAtOffset[] {
  const offset = Math.max(0, endOffset - maxBytes);
  return readCompleteJsonlRecordEntries(fd, offset, endOffset - offset, {
    allowLeadingPartial: offset > 0
  });
}

function readCompleteJsonlRecordEntries(
  fd: number,
  offset: number,
  length: number,
  options: {
    allowLeadingPartial?: boolean;
    allowTrailingPartial?: boolean;
    preReadBuffer?: Buffer;
  } = {}
): TranscriptRecordAtOffset[] {
  const buffer = options.preReadBuffer ??
    readExactTranscriptBytes(fd, offset, length);
  if (buffer.length !== length) {
    throw new Error("Claude transcript pre-read boundary is invalid");
  }
  if (buffer.length === 0) {
    return [];
  }
  let start = 0;
  if (
    options.allowLeadingPartial === true &&
    offset > 0 &&
    byteAt(fd, offset - 1) !== 0x0a
  ) {
    const firstNewline = buffer.indexOf(0x0a);
    if (firstNewline < 0) {
      return [];
    }
    start = firstNewline + 1;
  }
  let end = buffer.length;
  if (buffer[end - 1] !== 0x0a) {
    if (options.allowTrailingPartial !== true) {
      return [];
    }
    const lastNewline = buffer.lastIndexOf(0x0a);
    if (lastNewline < start) {
      return [];
    }
    end = lastNewline + 1;
  }

  const records: TranscriptRecordAtOffset[] = [];
  let lineStart = start;
  while (lineStart < end) {
    const newline = buffer.indexOf(0x0a, lineStart);
    if (newline < 0 || newline >= end) {
      break;
    }
    let lineBuffer = buffer.subarray(lineStart, newline);
    const recordOffset = offset + lineStart;
    lineStart = newline + 1;
    if (lineBuffer.at(-1) === 0x0d) {
      lineBuffer = lineBuffer.subarray(0, lineBuffer.length - 1);
    }
    const line = lineBuffer.toString("utf8");
    if (!line.trim()) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      throw new Error("Claude transcript contains an invalid complete JSONL record");
    }
    if (!isRecord(parsed)) {
      throw new Error("Claude transcript contains a non-object JSONL record");
    }
    records.push({ record: parsed, offsetBytes: recordOffset });
  }
  return records;
}

function byteAt(fd: number, offset: number): number | undefined {
  const buffer = Buffer.allocUnsafe(1);
  return fs.readSync(fd, buffer, 0, 1, offset) === 1
    ? buffer[0]
    : undefined;
}

function descendantRecords(
  records: readonly TranscriptRecord[],
  recordsByUuid: ReadonlyMap<string, TranscriptRecord>,
  ancestorUuid: string,
  predicate: (record: TranscriptRecord) => boolean
): TranscriptRecord[] {
  return records.filter((record) =>
    predicate(record) &&
    descendantChain(recordsByUuid, ancestorUuid, record) !== undefined
  );
}

function descendantChain(
  recordsByUuid: ReadonlyMap<string, TranscriptRecord>,
  ancestorUuid: string,
  descendant: TranscriptRecord
): TranscriptRecord[] | undefined {
  const reversed: TranscriptRecord[] = [];
  let current: TranscriptRecord | undefined = descendant;
  const visited = new Set<string>();
  while (current) {
    const currentUuid = uuidValue(current.uuid);
    if (!currentUuid || visited.has(currentUuid)) {
      return undefined;
    }
    visited.add(currentUuid);
    reversed.push(current);
    if (currentUuid === ancestorUuid) {
      return reversed.reverse();
    }
    const parentUuid = uuidValue(current.parentUuid);
    current = parentUuid ? recordsByUuid.get(parentUuid) : undefined;
  }
  return undefined;
}

function assistantTextForMessage(
  records: readonly TranscriptRecord[],
  recordsByUuid: ReadonlyMap<string, TranscriptRecord>,
  promptUuid: string,
  finalAssistant: TranscriptRecord
): string | undefined {
  const message = isRecord(finalAssistant.message) ? finalAssistant.message : undefined;
  const messageId = nonEmptyString(message?.id);
  if (!messageId) {
    return textFromAssistantRecord(finalAssistant);
  }
  const parts = records.flatMap((record): string[] => {
    const candidateMessage = isRecord(record.message) ? record.message : undefined;
    if (
      record.type !== "assistant" ||
      candidateMessage?.role !== "assistant" ||
      candidateMessage.id !== messageId ||
      descendantChain(recordsByUuid, promptUuid, record) === undefined
    ) {
      return [];
    }
    const text = textFromAssistantRecord(record);
    return text ? [text] : [];
  });
  const joined = parts.join("\n").trim();
  return joined || undefined;
}

function textFromAssistantRecord(record: TranscriptRecord): string | undefined {
  const message = isRecord(record.message) ? record.message : undefined;
  const content = message?.content;
  if (typeof content === "string") {
    return content.trim() || undefined;
  }
  if (!Array.isArray(content)) {
    return undefined;
  }
  const text = content.flatMap((block): string[] =>
    isRecord(block) && block.type === "text" && typeof block.text === "string"
      ? [block.text]
      : []
  ).join("\n").trim();
  return text || undefined;
}

function userPromptText(record: TranscriptRecord): string | undefined {
  const message = isRecord(record.message) ? record.message : undefined;
  const content = message?.content;
  return typeof content === "string" ? content : undefined;
}

function hasUnresolvedToolUse(records: readonly TranscriptRecord[], closedAgentPhases = false): boolean {
  const toolUses = new Map<string, { count: number; ownerUuid?: string }>();
  const toolResults = new Map<string, {
    count: number;
    parentUuid?: string;
    sourceAssistantUuid?: string;
  }>();
  let malformed = false;
  for (const record of records) {
    const message = isRecord(record.message) ? record.message : undefined;
    const content = Array.isArray(message?.content) ? message.content : [];
    for (const block of content) {
      if (!isRecord(block)) {
        continue;
      }
      if (block.type === "tool_use") {
        const id = nonEmptyString(block.id);
        if (id) {
          const existing = toolUses.get(id);
          toolUses.set(id, {
            count: (existing?.count ?? 0) + 1,
            ownerUuid: uuidValue(record.uuid)
          });
        } else {
          malformed = true;
        }
      }
      if (block.type === "tool_result") {
        const id = nonEmptyString(block.tool_use_id);
        if (id) {
          const existing = toolResults.get(id);
          toolResults.set(id, {
            count: (existing?.count ?? 0) + 1,
            parentUuid: uuidValue(record.parentUuid),
            sourceAssistantUuid: uuidValue(record.sourceToolAssistantUUID)
          });
        } else {
          malformed = true;
        }
      }
    }
  }
  return malformed ||
    [...toolUses].some(([id, toolUse]) => {
      const result = toolResults.get(id);
      return toolUse.count !== 1 ||
        result?.count !== 1 ||
        !toolUse.ownerUuid ||
        (!closedAgentPhases && result.parentUuid !== toolUse.ownerUuid) ||
        result.sourceAssistantUuid !== toolUse.ownerUuid;
    }) ||
    [...toolResults].some(([id, result]) =>
      result.count !== 1 || toolUses.get(id)?.count !== 1
    );
}

function hasBlockingStopSummary(record: TranscriptRecord): boolean {
  return record.type === "system" &&
    record.subtype === "stop_hook_summary" &&
    (
      record.preventedContinuation === true ||
      (Array.isArray(record.hookErrors) && record.hookErrors.length > 0)
    );
}

function hasTurnCompletionSignal(record: TranscriptRecord): boolean {
  if (
    record.type === "system" &&
    record.subtype === "turn_duration"
  ) {
    return true;
  }
  if (record.type !== "assistant" || !isRecord(record.message)) {
    return false;
  }
  return record.isApiErrorMessage === true ||
    (
      nonEmptyString(record.message.stop_reason) !== undefined &&
      record.message.stop_reason !== "tool_use"
    );
}

function assertSupportedRecord(
  record: TranscriptRecord,
  sessionId: string,
  cwd?: string
): void {
  if (
    record.sessionId !== sessionId ||
    nonEmptyString(record.cwd) === undefined ||
    (cwd !== undefined && normalizePath(record.cwd) !== normalizePath(cwd)) ||
    record.isSidechain !== false ||
    record.entrypoint !== "cli" ||
    !isCompatibleClaudeVersion(record.version)
  ) {
    throw new Error("Claude transcript completion record uses an unsupported schema or identity");
  }
}

function isCompatibleClaudeVersion(value: unknown): boolean {
  const version = nonEmptyString(value);
  const match = version === undefined
    ? undefined
    : CLAUDE_TRANSCRIPT_VERSION_PATTERN.exec(version);
  if (!match) {
    return false;
  }
  // The version binds evidence; the actual record shape and task chain prove
  // compatibility. A release number alone must not reject an otherwise valid turn.
  return match.slice(1).map(Number).every(Number.isSafeInteger);
}

function assertSameClaudeVersion(...records: readonly TranscriptRecord[]): void {
  const versions = new Set(records.map((record) => nonEmptyString(record.version)));
  if (versions.size !== 1 || versions.has(undefined)) {
    throw new Error("Claude transcript turn changed schema versions while it was running");
  }
}

function exactInteractiveAgent(
  rows: readonly ClaudeAgentRow[],
  pid: number
): ClaudeAgentRow | undefined {
  const matches = rows.filter((row) =>
    row.pid === pid && (row.kind === undefined || row.kind === "interactive")
  );
  return matches.length === 1 ? matches[0] : undefined;
}

function runtimePidFromContext(context: unknown): number | undefined {
  if (!isRecord(context)) {
    return undefined;
  }
  return positiveInteger(context.pid);
}

function expectedTranscriptRelativePath(sessionId: string, cwd: string): string {
  return path.join(
    cwd.replace(/[^A-Za-z0-9]/gu, "-"),
    `${sessionId}.jsonl`
  );
}

function projectsRootPath(claudeHome: string): string {
  return path.join(claudeHome, "projects");
}

function fileEndsWithNewline(fd: number, size: number): boolean {
  const buffer = Buffer.allocUnsafe(1);
  return fs.readSync(fd, buffer, 0, 1, size - 1) === 1 && buffer[0] === 0x0a;
}

function sameStableTranscriptFile(left: fs.Stats, right: fs.Stats): boolean {
  return left.dev === right.dev &&
    left.ino === right.ino &&
    left.size === right.size &&
    left.mtimeMs === right.mtimeMs &&
    left.ctimeMs === right.ctimeMs;
}

function isRealDirectory(value: string): boolean {
  const stat = lstatOrUndefined(value);
  return Boolean(stat?.isDirectory() && !stat.isSymbolicLink());
}

function lstatOrUndefined(value: string): fs.Stats | undefined {
  try {
    return fs.lstatSync(value);
  } catch (error) {
    if (isRecord(error) && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function assertPrivateTranscriptFile(stat: fs.Stats): void {
  if (process.platform === "win32") {
    return;
  }
  const getuid = process.getuid;
  if (typeof getuid === "function" && stat.uid !== getuid.call(process)) {
    throw new Error("Claude transcript is not owned by the current user");
  }
  if ((stat.mode & 0o077) !== 0) {
    throw new Error("Claude transcript permissions are broader than owner-only");
  }
}

function safeErrorCode(value: unknown): string {
  const error = nonEmptyString(value);
  return error && /^[A-Za-z0-9_.:-]{1,80}$/u.test(error)
    ? error
    : "claude_api_error";
}

function exactRequestFingerprint(value: unknown): string | undefined {
  const text = String(value ?? "");
  return text ? createHash("sha256").update(text).digest("hex") : undefined;
}

function exactPromptText(value: unknown): string | undefined {
  const text = String(value ?? "")
    .replace(/\r\n/gu, "\n")
    .replace(/[\r\n]+$/u, "");
  return text.length > 0 ? text : undefined;
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function boundedRedactedText(value: string): string {
  return redactString(value).trim().slice(0, 4000);
}

function normalizePath(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text ? path.resolve(text) : undefined;
}

function validTimestampMs(value: unknown): number | undefined {
  const timestamp = nonEmptyString(value);
  if (!timestamp) {
    return undefined;
  }
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : undefined;
}

function nonNegativeInteger(value: unknown): number | undefined {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function decimalFileIdentity(value: string | undefined): value is string {
  return value !== undefined && /^(?:0|[1-9]\d*)$/u.test(value);
}

function uuidValue(value: unknown): string | undefined {
  const text = nonEmptyString(value);
  return text && CLAUDE_SESSION_ID_PATTERN.test(text) ? text : undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value : undefined;
}
