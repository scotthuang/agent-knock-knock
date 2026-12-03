import assert from "node:assert/strict";
import { utcProcessStart } from "./process-start.js";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { captureClaudeTranscriptAnchor, detectClaudeTranscriptAcceptance } from "../../src/claude-local-transcript-provider.js";
import { claude331PastedRoot, claude331PasteHistory, type claude331Pastes } from "../fixtures/claude-331-managed-paste.js";

const uuid = (n: number) => `55ee7744-0000-4000-8000-${String(n).padStart(12, "0")}`;

export function createClaudeBackgroundContinuationFixture(t: TestContext, foreground: "parked" | "exited" = "parked",
  startup: "ordered" | "prewritten_notice" = "ordered", version = "2.1.303", paste?: typeof claude331Pastes[number]) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "akk-continued-in-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const claudeHome = path.join(root, ".claude"), cwd = path.join(root, "project");
  const pid = foreground === "exited" ? 2147483646 : process.pid, workerPid = process.ppid;
  const jobId = "55ee7744", successor = uuid(42), sessionId = "aabbccdd-0000-4000-8000-000000000001";
  const requestText = paste?.text ?? (startup === "prewritten_notice" ? "Wait twice and reply BG-CHECK-1202" : "Check build");
  const reply = startup === "prewritten_notice" ? "BG-CHECK-1202" : "Original build finished";
  const requestHash = createHash("sha256").update(requestText).digest("hex");
  const project = path.join(claudeHome, "projects", cwd.replace(/[^a-zA-Z0-9]/gu, "-"));
  const jobDirectory = path.join(claudeHome, "jobs", jobId), sessions = path.join(claudeHome, "sessions");
  for (const dir of [cwd, project, jobDirectory, sessions]) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const originTranscript = path.join(project, sessionId + ".jsonl"), successorTranscript = path.join(project, successor + ".jsonl");
  fs.writeFileSync(originTranscript, "", { mode: 0o600 });
  const now = Date.now(), at = (ms: number) => new Date(now + ms).toISOString();
  const agentRows = [{ pid, cwd, kind: "interactive", sessionId, status: "idle", startedAt: now, configDir: claudeHome, version }];
  const anchor = captureClaudeTranscriptAnchor({ claudeHome, cwd, pid, sessionId, agentRows, now: new Date(at(100)) });
  assert.ok(anchor);
  const context = { pid, sessionId, nativeTakeover: { claude_transcript_anchor: anchor } };
  const request = { sessionId, cwd, requestText, requestHash, startedAt: at(50), context };
  const base = { sessionId, version, cwd, entrypoint: "cli", isSidechain: false };
  const prompt = { ...base, type: "user", uuid: uuid(2), message: { role: "user", content: requestText },
    ...(paste && claude331PastedRoot(paste)), parentUuid: null, timestamp: at(200) };
  const jsonl = (rows: unknown[]) => rows.map(row => JSON.stringify(row) + "\n").join("");
  fs.appendFileSync(originTranscript, jsonl([prompt]));
  if (paste) fs.writeFileSync(path.join(claudeHome, "history.jsonl"),
    jsonl([claude331PasteHistory(paste, cwd, sessionId, prompt.timestamp)]), { mode: 0o600 });
  const acceptanceEvidence = detectClaudeTranscriptAcceptance(request, { claudeHome, agentRows });
  assert.ok(acceptanceEvidence);
  const handoff = { type: "continued-in", sessionId, continuedInSessionId: successor, timestamp: at(1050) };
  fs.appendFileSync(originTranscript, jsonl([handoff]));
  if (foreground === "exited") {
    // Claude 2.1.303 appends display/accounting metadata after the transfer marker.
    fs.appendFileSync(originTranscript, jsonl([{ type: "last-prompt", sessionId, lastPrompt: requestText }, { type: "cost-state", sessionId }]));
  }
  const fg = { ...agentRows[0], procStart: utcProcessStart(process.pid), pidDomain: process.platform, parkedJobId: jobId };
  const bg = { kind: "bg", pid: workerPid, pidDomain: process.platform, cwd, version, sessionId: successor,
    jobId, startedAt: now + 1100, status: "working", procStart: utcProcessStart(workerPid) };
  const job = { backend: "daemon", interactiveLineage: true, createdAt: at(1000), firstTerminalAt: at(3000),
    cwd, cliVersion: version, sessionId: successor, resumeSessionId: successor, state: "working",
    daemonShort: jobId, linkScanPath: successorTranscript };
  const originRegistry = path.join(sessions, pid + ".json"), workerRegistry = path.join(sessions, workerPid + ".json");
  const jobManifest = path.join(jobDirectory, "state.json"), timeline = path.join(jobDirectory, "timeline.jsonl");
  if (foreground === "parked") fs.writeFileSync(originRegistry, JSON.stringify(fg), { mode: 0o600 });
  for (const [file, value] of [[workerRegistry, bg], [jobManifest, job]] as const) {
    fs.writeFileSync(file, JSON.stringify(value), { mode: 0o600 });
  }
  fs.writeFileSync(timeline, jsonl([{ at: at(1100), state: "working" }, { at: at(3000), state: "done" },
    { at: at(4000), state: "working" }]), { mode: 0o600 });
  const target = { ...base, sessionId: successor, sessionKind: "bg" }, rootPrompt = { ...prompt, ...target };
  const message = { role: "assistant", stop_reason: "end_turn", id: uuid(5) };
  const targetRows: Record<string, unknown>[] = [rootPrompt,
    { ...target, type: "assistant", parentUuid: prompt.uuid, uuid: uuid(3), timestamp: at(2000),
      message: { ...message, content: [{ type: "thinking", thinking: "private" }] } },
    { ...target, type: "assistant", parentUuid: uuid(3), uuid: uuid(4), timestamp: at(2500),
      message: { ...message, content: [{ type: "text", text: reply }] } },
    { ...target, type: "system", subtype: "turn_duration", parentUuid: uuid(4), uuid: uuid(6), timestamp: at(3050) },
    { ...rootPrompt, parentUuid: uuid(6), uuid: uuid(7), timestamp: at(4000), message: { role: "user", content: "Start another build" } },
    { ...target, type: "assistant", parentUuid: uuid(7), uuid: uuid(8), timestamp: at(5000),
      message: { ...message, id: uuid(9), content: [{ type: "text", text: "Different task finished" }] } },
    { ...target, type: "system", subtype: "turn_duration", parentUuid: uuid(8), uuid: uuid(10), timestamp: at(5050) }
  ];
  if (foreground === "exited") {
    const tools = [1, 2].flatMap((step, i) => {
      const call = uuid(20 + i * 2), id = "tool-" + step;
      return [
        { ...target, type: "assistant", parentUuid: i === 0 ? prompt.uuid : uuid(21), uuid: call, timestamp: at(1200 + i * 400),
          message: { role: "assistant", id: uuid(30 + i), stop_reason: "tool_use", content: [{ type: "tool_use", id, name: "Bash", input: { command: "sleep 1" } }] } },
        { ...target, type: "user", parentUuid: call, sourceToolAssistantUUID: call, uuid: uuid(21 + i * 2), timestamp: at(1500 + i * 400),
          message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "OK" }] } }
      ];
    });
    targetRows[1].parentUuid = uuid(23);
    targetRows.splice(1, 0, ...tools);
  }
  if (startup === "prewritten_notice") {
    // The background writer flushed its startup notice before copying its parent and the accepted prompt.
    const instructions = { ...target, type: "attachment", attachment: { type: "instructions", files: [] },
      parentUuid: prompt.uuid, uuid: uuid(50), timestamp: at(1120) };
    const notice = { ...target, type: "system", subtype: "informational", level: "notice", isMeta: false,
      parentUuid: instructions.uuid, uuid: uuid(51), timestamp: at(1140), content: "tclaude: using the configured model" };
    targetRows[1].parentUuid = notice.uuid;
    targetRows.splice(1, 0, instructions);
    targetRows.unshift(notice);
  }
  fs.writeFileSync(successorTranscript, jsonl(targetRows), { mode: 0o600 });
  return { request, acceptanceEvidence, claudeHome, cwd, pid, workerPid, version, sessionId, successor, jobId, fg, bg, job,
    originTranscript, successorTranscript, originRegistry, workerRegistry, jobManifest, timeline, targetRows, handoff, jsonl, at };
}
