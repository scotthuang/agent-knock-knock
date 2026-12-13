import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import type { TestContext } from "node:test";
import { detectClaudeTranscriptAcceptance, detectClaudeTranscriptCompletion } from "../../src/claude-local-transcript-provider.js";
import { claudeMonitorIncident } from "../support/claude-monitor-incident.js";

/** A real acceptance receipt over a synthetic 2.1.331 transcript, paused at the first duration. */
export function claudeAwaitedBash(t: TestContext, count = 1, options: {
  prompt?: string; noop?: boolean; skipWakeup?: boolean; agent?: boolean; skipInterim?: boolean; reschedule?: boolean;
} = {}) {
  const f = claudeMonitorIncident(t);
  f.write(false, false);
  f.row.status = "idle";
  const { sessionId, cwd } = f.request;
  const opts = { claudeHome: f.home, agentRows: [f.row] };
  const at = (time: string) => new Date(`2026-12-13T${time}+08:00`).toISOString();
  const append = (r: Record<string, unknown>) => fs.appendFileSync(f.file, JSON.stringify(r) + "\n");
  let n = 0;
  const uuid = (id: number) => "db000000-0000-4000-8000-" + String(id).padStart(12, "0");
  const row = (type: string, time: string) => ({
    type, cwd, sessionId, entrypoint: "cli", version: "2.1.331", isSidechain: false,
    timestamp: at(time), parentUuid: uuid(n), uuid: uuid(++n)
  });

  const requestText = "Generate a report and verify the output.";
  const requestHash = createHash("sha256").update(requestText).digest("hex");
  const root = { ...row("user", "11:15:40"), promptId: uuid(100), message: { role: "user", content: requestText } };
  append(root);
  f.takeover.terminal_bridge_started_at = at("11:15:29");
  f.takeover.claude_transcript_anchor.captured_at = at("11:15:30");
  const sent = { ...f.request, requestText, requestHash, startedAt: f.takeover.terminal_bridge_started_at };
  const proof = detectClaudeTranscriptAcceptance(sent, opts);
  assert.equal(proof?.acceptanceId, root.uuid);
  const submission = { ...f.takeover.terminal_bridge_submission, acceptance_evidence: proof,
    turn_id: "turn-a", native_thread_id: sessionId, executor_kind: "claude", request_hash: requestHash };
  const takeover = { ...f.takeover, terminal_bridge_submission: submission };
  const conversation = { turn_id: "turn-a", native_thread_id: sessionId, status: "waiting_for_agent", native_session_takeover: takeover };
  const request = { ...sent, context: { ...sent.context, conversation, nativeTakeover: takeover } };

  function tool(time: string, name: string, id: string, input: Record<string, unknown>, toolUseResult: Record<string, unknown>) {
    const owner = row("assistant", time);
    append({ ...owner, message: { id: owner.uuid, role: "assistant", stop_reason: "tool_use",
      content: [{ type: "tool_use", id, name, input }] } });
    append({ ...row("user", time), sourceToolAssistantUUID: owner.uuid, toolUseResult,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "OK", is_error: false }] } });
  }
  function end(time: string, text: string, durationMs: number) {
    const answer = row("assistant", time);
    append({ ...answer, message: { id: answer.uuid, role: "assistant", stop_reason: "end_turn",
      content: [{ type: "text", text }] } });
    append({ ...row("system", time), subtype: "turn_duration", durationMs,
      ...(options.agent ? { pendingBackgroundAgentCount: time === "11:25:40" ? 1 : 0 } : {}) });
  }
  const ids = Array.from({ length: count }, (_, i) => `bash-${i + 1}`);
  ids.forEach((backgroundTaskId, i) => tool("11:25:17", "Bash", `call-${i + 1}`,
    { command: "generate-report", run_in_background: true }, { backgroundTaskId, interrupted: false }));
  if (options.agent) tool("11:25:19", "Agent", "child-call", { run_in_background: true },
    { agentId: "child", status: "async_launched", isAsync: true });
  if (!options.skipWakeup) {
    for (const id of options.reschedule ? ["wake", "wake-again"] : ["wake"]) {
      tool("11:25:27", "ScheduleWakeup", id, {
        delaySeconds: 1500, noop: options.noop ?? false, prompt: options.prompt ?? `检查（${ids.join("、")}）`
      }, { scheduledFor: Date.parse(at("11:51:00")), clampedDelaySeconds: 1500, wasClamped: false });
    }
  }
  if (!options.skipInterim) end("11:25:40", "Interim update", 600000);

  const notification = (i = 1, status = "completed") => ({
    ...row("user", "11:36:17"), rowSource: "recorded", promptSource: "system", turnOrigin: "task_notification",
    origin: { kind: "task-notification", producer: "session-task", runId: `run-${n}` },
    message: { role: "user", content: [
      "<task-notification>", `<task-id>bash-${i}</task-id>`, `<tool-use-id>call-${i}</tool-use-id>`,
      `<output-file>/tmp/tasks/bash-${i}.output</output-file>`, `<status>${status}</status>`,
      "<summary>Background command exited</summary>", "</task-notification>"
    ].join("\n") }
  });
  const finish = () => {
    tool("11:36:44", "ScheduleWakeup", "stop", { stop: true },
      { scheduledFor: 0, clampedDelaySeconds: 0, wasClamped: false, stopped: true, cancelledWakeups: 1 });
    end("11:38:00", "Verified final report", 103393);
  };
  const fail = () => append({ ...row("assistant", "11:25:30"), isApiErrorMessage: true, error: "server_error",
    message: { id: uuid(200), role: "assistant", stop_reason: "stop_sequence", content: [{ type: "text", text: "Unavailable" }] } });
  const nextInput = () => append({ ...row("user", "11:39:00"), promptId: uuid(101),
    message: { role: "user", content: "New work" } });
  return { fail, nextInput, observe: () => detectClaudeTranscriptCompletion(request, opts), append, notification, finish, root,
    conversation, submission, request, opts, file: f.file };
}
