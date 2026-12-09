import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { claude331CachedHistory, claude331CachedPaste, claude331PastedRoot } from "../fixtures/claude-331-managed-paste.js";
import type { TestContext } from "node:test";
import { detectClaudeTranscriptAcceptance, detectClaudeTranscriptCompletion } from "../../src/claude-local-transcript-provider.js";
import { claudeMonitorIncident } from "./claude-monitor-incident.js";

export function claudeAgentPhases(t: TestContext, children = 1, options: {
  interleaved?: boolean; wrongResultOwner?: boolean; omitPendingCount?: boolean; cachedInput?: boolean;
} = {}) {
  const f = claudeMonitorIncident(t);
  f.write(false, false);
  f.row.status = "idle";
  const { sessionId, cwd } = f.request;
  const requestText = options.cachedInput ? claude331CachedPaste.text : f.request.requestText;
  const requestHash = createHash("sha256").update(requestText).digest("hex");
  const sent = { ...f.request, requestText, requestHash };
  const opts = { claudeHome: f.home, agentRows: [f.row] };
  const append = (row: Record<string, unknown>) => fs.appendFileSync(f.file, JSON.stringify(row) + "\n");
  let n = 0;
  const uuid = (n: number) => "dc000000-0000-4000-8000-" + String(n).padStart(12, "0");
  const row = (type: string) => ({
    type, sessionId, cwd, version: "2.1.331", entrypoint: "cli", isSidechain: false,
    parentUuid: uuid(n), uuid: uuid(++n), timestamp: new Date(Date.parse("2026-11-10T09:18:43Z") + n * 1000).toISOString()
  });
  const nativeInput = options.cachedInput
    ? claude331PastedRoot(claude331CachedPaste)
    : { message: { role: "user", content: requestText } };
  const root = { ...nativeInput, ...row("user"), promptId: uuid(100) };
  if (options.cachedInput) {
    const history = claude331CachedHistory(cwd, sessionId, root.timestamp);
    fs.writeFileSync(path.join(f.home, "history.jsonl"), JSON.stringify(history) + "\n", { mode: 0o600 });
    const cache = path.join(f.home, "paste-cache");
    fs.mkdirSync(cache);
    const hash = history.pastedContents[claude331CachedPaste.slot].contentHash;
    fs.writeFileSync(path.join(cache, hash + ".txt"), requestText, { mode: 0o600 });
  }
  append(root);
  const proof = detectClaudeTranscriptAcceptance(sent, opts);
  assert.equal(proof?.acceptanceId, root.uuid);
  if (options.cachedInput) fs.rmSync(path.join(f.home, "paste-cache"), { recursive: true });
  const submission = { ...f.takeover.terminal_bridge_submission, acceptance_evidence: proof,
    turn_id: "turn-a", native_thread_id: sessionId, executor_kind: "claude", request_hash: requestHash };
  const takeover = { ...f.takeover, terminal_bridge_submission: submission };
  const conversation = { turn_id: "turn-a", native_thread_id: sessionId, status: "waiting_for_agent", native_session_takeover: takeover };
  const request = { ...sent, context: { ...f.request.context, conversation, nativeTakeover: takeover } };
  const assistant = (text: string) => {
    const r = row("assistant");
    return { ...r, message: { id: r.uuid, role: "assistant", stop_reason: "end_turn", content: [{ type: "text", text }] } };
  };
  const owners: string[] = [];
  function appendResult(i: number) {
    append({ ...row("user"), sourceToolAssistantUUID: options.wrongResultOwner ? owners[0] : owners[i - 1],
      toolUseResult: { status: "async_launched", isAsync: true, agentId: "agent-" + i },
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "tool-" + i, content: "Launched" }] } });
  }
  for (let i = 1; i <= children; i++) {
    const owner = row("assistant");
    owners.push(owner.uuid);
    append({ ...owner, message: { role: "assistant", id: options.interleaved ? owners[0] : owner.uuid, stop_reason: "tool_use",
      content: [{ type: "tool_use", id: "tool-" + i, name: "Agent", input: { run_in_background: true } }] } });
    if (!options.interleaved) appendResult(i);
  }
  if (options.interleaved) owners.forEach((_, i) => appendResult(i + 1));
  append(assistant("Waiting for child results"));
  append({ ...row("system"), subtype: "turn_duration", durationMs: 432000,
    ...(options.omitPendingCount ? {} : { pendingBackgroundAgentCount: children }) });
  const notification = (i = 1, status = "completed") => ({
    ...row("user"), rowSource: "recorded", turnOrigin: "task_notification", promptSource: "system",
    origin: { kind: "task-notification", producer: "session-task", runId: "native-run" },
    message: { role: "user", content: `<task-notification>\n<task-id>agent-${i}</task-id>\n<tool-use-id>tool-${i}</tool-use-id>\n<status>${status}</status>\n<summary>Child finished</summary>\n</task-notification>` }
  });
  const finish = () => {
    append(assistant("Final research result"));
    append({ ...row("system"), subtype: "turn_duration", durationMs: 2054740 });
  };
  return { observe: () => detectClaudeTranscriptCompletion(request, opts), append, notification, finish, root, conversation, submission, request, opts };
}
