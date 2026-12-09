import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isRecord } from "./value-guards.js";
import { claudeTranscriptAnchorFingerprint, type ClaudeTranscriptAnchor, type ClaudePasteHistoryBoundary } from "./claude-transcript-config.js";
import { terminalBridgeSubmission, validateTerminalSubmissionAcceptanceEvidence } from "./terminal-submission-facts.js";

const HISTORY_TAIL_BYTES = 4 * 1024 * 1024;
const HISTORY_WINDOW_MS = 1000;

/** Match the complete 2.1.331 root message. Its envelope ID can be reused across unrelated pastes. */
export function isRecordedManagedPaste(record: Record<string, unknown>, expectedText: string): boolean {
  if (record.version !== "2.1.331" || record.type !== "user" || record.isSidechain !== false ||
      record.entrypoint !== "cli" || record.userType !== "external" || record.promptSource !== "typed" ||
      record.turnOrigin !== "human" || !isRecord(record.origin) || record.origin.kind !== "human" ||
      !isRecord(record.message) || record.message.role !== "user" || typeof record.message.content !== "string") return false;
  if (!expectedText.includes("\n") || expectedText.includes("\r") || /<\/?\s*pasted[_-]content\b/iu.test(expectedText)) return false;
  const text = record.message.content;
  const id = /^\n\n<pasted_content id="([0-9a-f]{4})">\n/u.exec(text)?.[1];
  return id !== undefined && text === `\n\n<pasted_content id="${id}">\n${expectedText}\n</pasted_content id="${id}">\n`;
}

function sameInode(a: fs.Stats, b: fs.Stats): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

function isOwnedDirectory(entry: fs.Stats, uid: number): boolean {
  return entry.isDirectory() && entry.uid === uid && (entry.mode & 0o022) === 0;
}

/** Read a stable, owner-private file in an owned directory that disallows third-party writes. */
function withPrivateFile<T>(directory: string, name: string, read: (fd: number, stat: fs.Stats) => T): T | undefined {
  const uid = process.getuid?.();
  const parent = fs.lstatSync(directory);
  if (uid === undefined || !isOwnedDirectory(parent, uid)) return undefined;
  const file = path.join(directory, name);
  const before = fs.lstatSync(file);
  if (!before.isFile() || before.uid !== uid || (before.mode & 0o077)) return undefined;
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const opened = fs.fstatSync(fd);
    if (!sameInode(before, opened) || before.ctimeMs !== opened.ctimeMs || before.size !== opened.size) return undefined;
    const result = read(fd, opened);
    const after = fs.lstatSync(file);
    const dir = fs.lstatSync(directory);
    if (!sameInode(before, after) || before.ctimeMs !== after.ctimeMs || before.size !== after.size ||
        !sameInode(parent, dir) || !isOwnedDirectory(dir, uid)) return undefined;
    return result;
  } finally {
    fs.closeSync(fd);
  }
}

function isLineBoundary(fd: number, offset: number): boolean {
  const last = Buffer.alloc(1);
  return offset === 0 || (fs.readSync(fd, last, 0, 1, offset - 1) === 1 && last[0] === 10);
}

/** A verified pre-Send byte boundary makes a first paste provable even in a large shared history. */
export function captureClaudePasteHistoryBoundary(configDir: string): ClaudePasteHistoryBoundary | undefined {
  try {
    return withPrivateFile(configDir, "history.jsonl", (fd, stat) => isLineBoundary(fd, stat.size)
      ? { device: String(stat.dev), inode: String(stat.ino), offset_bytes: stat.size } : undefined);
  } catch {
    return undefined;
  }
}

function historyTail(fd: number, stat: fs.Stats, boundary?: ClaudePasteHistoryBoundary) {
  const start = boundary?.offset_bytes ?? Math.max(0, stat.size - HISTORY_TAIL_BYTES);
  if (boundary && (boundary.device !== String(stat.dev) || boundary.inode !== String(stat.ino) ||
      start > stat.size || stat.size - start > HISTORY_TAIL_BYTES || !isLineBoundary(fd, start))) return undefined;
  const buf = Buffer.alloc(stat.size - start);
  if (fs.readSync(fd, buf, 0, buf.length, start) !== buf.length || buf.at(-1) !== 10) return undefined;
  const truncated = !boundary && start > 0;
  const offset = truncated ? buf.indexOf(10) + 1 : 0;
  return { lines: buf.toString("utf8", offset, buf.length - 1).split("\n"), truncated };
}

function cachedPasteMatches(configDir: string, contentHash: unknown, text: string): boolean {
  const expected = Buffer.from(text, "utf8");
  const digest = createHash("sha256").update(expected).digest("hex");
  // The history key selects a cache file. Only its complete, stable contents witness this request.
  const key = digest.slice(0, 16);
  if (contentHash !== key) return false;
  return withPrivateFile(path.join(configDir, "paste-cache"), key + ".txt", (fd, stat) => {
    if (stat.size !== expected.length) return false;
    const bytes = Buffer.alloc(expected.length);
    return fs.readSync(fd, bytes, 0, bytes.length, 0) === bytes.length &&
      createHash("sha256").update(bytes).digest("hex") === digest && bytes.equals(expected);
  }) === true;
}

function isSingleHistoryPaste(entry: Record<string, unknown>, text: string, configDir: string): boolean {
  if (!isRecord(entry.pastedContents)) return false;
  const slots = Object.entries(entry.pastedContents);
  if (slots.length !== 1) return false;
  const [key, paste] = slots[0];
  if (!isRecord(paste) || typeof paste.id !== "number" || !Number.isSafeInteger(paste.id) ||
      paste.id <= 0 || String(paste.id) !== key || paste.type !== "text" ||
      entry.display !== `[Pasted text #${key} +${text.split("\n").length - 1} lines]`) return false;
  if ("content" in paste) return paste.content === text;
  return cachedPasteMatches(configDir, paste.contentHash, text);
}

/** A literal transcript envelope alone cannot prove Claude added it. Corroborate with native paste history. */
export function hasClaudePasteHistoryWitness(configDir: string, cwd: string, sessionId: string, capturedAt: string,
  prompt: Record<string, unknown>, expectedText: string, boundary?: ClaudePasteHistoryBoundary): boolean {
  const sent = Date.parse(capturedAt), at = Date.parse(String(prompt.timestamp));
  if (!Number.isFinite(sent) || !Number.isFinite(at) || at < sent) return false;
  const from = Math.max(sent, at - HISTORY_WINDOW_MS);
  try {
    return withPrivateFile(configDir, "history.jsonl", (fd, stat) => {
      const tail = historyTail(fd, stat, boundary);
      if (!tail) return false;
      let priorVisible = !tail.truncated;
      let candidate: Record<string, unknown> | undefined;
      for (const line of tail.lines) {
        const entry: unknown = JSON.parse(line);
        if (!isRecord(entry) || entry.sessionId !== sessionId || entry.project !== cwd) continue;
        const timestamp = entry.timestamp;
        if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp)) return false;
        if (timestamp < from) { priorVisible = true; continue; }
        if (timestamp > at + HISTORY_WINDOW_MS) continue;
        if (candidate) return false;
        candidate = entry;
      }
      return priorVisible && candidate !== undefined && isSingleHistoryPaste(candidate, expectedText, configDir);
    }) === true;
  } catch {
    // Missing, unsafe, racing or ambiguous samples convey no authority; the monitor can sample again.
    return false;
  }
}

type Row = Record<string, unknown>;
export interface VerifiedManagedPaste { record: Row; text: string }

interface ManagedPasteInput {
  records: readonly Row[];
  anchor: ClaudeTranscriptAnchor;
  configDir: string;
  requestHash: string;
  fileId: string;
  endOffset: number;
  conversation?: unknown;
  receipt?: unknown;
  expectedUuid?: string;
}

/** An already accepted UUID may be reread from the same anchored file after history rotation. */
function acceptedInputUuid(input: ManagedPasteInput): string | undefined {
  const submission = terminalBridgeSubmission(input.conversation);
  const saved = input.receipt ?? (submission?.status === "agent_accepted" ? submission.acceptance_evidence : undefined);
  if (!isRecord(saved) || !isRecord(saved.metadata) || saved.metadata.claude_version !== "2.1.331") return undefined;
  const { anchor } = input;
  const receipt = validateTerminalSubmissionAcceptanceEvidence(saved, {
    source: "claude_transcript", nativeThreadId: anchor.session_id, requestHash: input.requestHash
  });
  const meta = receipt.metadata;
  const matches = input.records.filter(row => row.uuid === receipt.acceptanceId);
  const row = matches[0];
  if (matches.length !== 1 || receipt.acceptedAt !== row.timestamp ||
      receipt.anchorFingerprint !== claudeTranscriptAnchorFingerprint(anchor) || meta?.prompt_uuid !== row.uuid ||
      meta?.claude_version !== row.version || meta?.transcript_file_id !== input.fileId ||
      meta?.agent_started_at_ms !== anchor.agent_started_at_ms || meta?.anchor_offset_bytes !== anchor.offset_bytes ||
      typeof meta?.observed_end_offset_bytes !== "number" || meta.observed_end_offset_bytes <= anchor.offset_bytes ||
      meta.observed_end_offset_bytes > input.endOffset) {
    throw new Error("persisted Claude acceptance evidence does not match the exact anchored prompt");
  }
  return receipt.acceptanceId;
}

/** Keep the captured records intact. Only the one witnessed row gets a second text representation. */
export function verifyManagedPaste(input: ManagedPasteInput, text: string | undefined): {
  managedPaste?: VerifiedManagedPaste; expectedPromptUuid?: string
} | undefined {
  if (!text?.includes("\n")) return undefined;
  const { anchor, records } = input;
  const accepted = acceptedInputUuid(input);
  const uuid = input.expectedUuid ?? accepted;
  const selection = uuid ? { expectedPromptUuid: uuid } : {};
  const candidates = records.filter(row => row.sessionId === anchor.session_id &&
    (!uuid || row.uuid === uuid) && isRecordedManagedPaste(row, text));
  if (candidates.length === 0) return selection;
  if (candidates.length > 1) throw new Error("multiple Claude transcript prompts matched the managed request");
  const record = candidates[0];
  if (typeof record.uuid !== "string" || records.filter(row => row.uuid === record.uuid).length !== 1) {
    throw new Error("Claude pasted prompt has no unique input UUID");
  }
  const proved = record.uuid === accepted ||
    hasClaudePasteHistoryWitness(input.configDir, anchor.cwd, anchor.session_id, anchor.captured_at, record, text, anchor.paste_history_boundary);
  return proved ? { ...selection, managedPaste: { record, text } } : selection;
}

/** The successor copies the accepted root, including the complete wire representation. */
export function inheritedManagedPaste(source: VerifiedManagedPaste, record: Row): VerifiedManagedPaste | undefined {
  if (!isRecordedManagedPaste(record, source.text) || !isRecord(record.message) || !isRecord(source.record.message) ||
      record.uuid !== source.record.uuid || record.message.content !== source.record.message.content) return undefined;
  return { record, text: source.text };
}
