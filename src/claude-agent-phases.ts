import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { hasClosedClaudeToolBatches } from "./claude-native-transcript-chain.js";
import { hasBlockingCompletionWork } from "./claude-transcript-background-policy.js";
import { isRecord, nonBlankString, recordValue } from "./value-guards.js";

type Row = Record<string, unknown>;
type Ledger = {
  calls: Map<string, Row>;
  tasks: Map<string, { call: string; completed: boolean }>;
  pending: number;
};

function isClaudeSessionTaskNotification(row: Row): boolean {
  return row.version === "2.1.331" && row.type === "user" && recordValue(row.origin)?.kind === "task-notification";
}

/** A later user's notification cannot select the completion policy for an earlier input. */
export function hasClaudeAgentPhaseForInput(records: readonly Row[], input: unknown,
  isHuman: (row: Row) => boolean): boolean {
  if (!isClaudeNativeUuid(input)) return false;
  const start = records.findIndex(row => row.uuid === input && isHuman(row));
  if (start < 0) return false;
  for (let i = start + 1; i < records.length; i++) {
    if (isHuman(records[i])) return false;
    const row = records[i], result = recordValue(row.toolUseResult);
    if (isClaudeSessionTaskNotification(row) || (row.type === "user" && row.version === "2.1.331" &&
        result?.status === "async_launched" && result.isAsync === true && nonBlankString(result.agentId))) return true;
  }
  return false;
}

function consumeNotification(row: Row, ledger: Ledger): boolean {
  const origin = recordValue(row.origin), message = recordValue(row.message);
  if (origin?.producer !== "session-task" || !nonBlankString(origin.runId) ||
      row.rowSource !== "recorded" || row.promptSource !== "system" || row.turnOrigin !== "task_notification" ||
      message?.role !== "user" || typeof message.content !== "string") return false;
  // Read only the native header. Subagent output may contain quoted notifications.
  const header = /^<task-notification>\n<task-id>([\w-]+)<\/task-id>\n<tool-use-id>([\w-]+)<\/tool-use-id>\n(?:<output-file>[^<>\r\n]+<\/output-file>\n)?<status>completed<\/status>\n<summary>/u.exec(message.content);
  if (!header || !message.content.trimEnd().endsWith("</task-notification>")) return false;
  const task = ledger.tasks.get(header[1]);
  if (!task || task.completed || task.call !== header[2]) return false;
  task.completed = true;
  ledger.pending--;
  return true;
}

function recordCall(block: Row, ledger: Ledger): boolean {
  const id = nonBlankString(block.id);
  if (!id || ledger.calls.has(id)) return false;
  if (block.name === "SendMessage") {
    const input = recordValue(block.input), target = nonBlankString(input?.to);
    if (!target || input?.type !== "message" || input.recipient !== target || input.recipient_kind !== "agent" ||
        ledger.tasks.get(target)?.completed !== false) return false;
  }
  ledger.calls.set(id, block);
  return true;
}

function recordResult(id: string, call: Row, row: Row, ledger: Ledger): boolean {
  const result = recordValue(row.toolUseResult);
  if (call.name === "SendMessage") {
    return result?.success === true && recordValue(result.pin)?.id === recordValue(call.input)?.to;
  }
  const agent = nonBlankString(result?.agentId);
  if (!agent || result?.status !== "async_launched" || result.isAsync !== true || ledger.tasks.has(agent)) return false;
  ledger.tasks.set(agent, { call: id, completed: false });
  ledger.pending++;
  return true;
}

// The phase graph and the ordinary tool-result checks also verify every owner edge.
function observeWork(row: Row, rows: Row[], ledger: Ledger): boolean {
  if (isClaudeSessionTaskNotification(row)) {
    return consumeNotification(row, ledger) && !hasBlockingCompletionWork(row, rows);
  }
  const message = recordValue(row.message);
  const blocks: Row[] = Array.isArray(message?.content) ? message.content.filter(isRecord) : [];
  if (row.type === "assistant") {
    const managed = blocks.filter(b => b.type === "tool_use" && (b.name === "Agent" || b.name === "SendMessage"));
    return managed.every(block => recordCall(block, ledger)) && !hasBlockingCompletionWork({
      ...row, message: { ...message, content: blocks.filter(b => !managed.includes(b)) }
    }, rows);
  }
  if (row.type === "user") {
    if (message?.role !== "user" || !blocks.length || blocks.some(b => b.type !== "tool_result")) return false;
    for (const b of blocks) {
      const id = nonBlankString(b.tool_use_id), call = id && ledger.calls.get(id);
      if (id && call) {
        if (blocks.length !== 1 || b.is_error === true || !recordResult(id, call, row, ledger)) return false;
        if (call.name === "Agent") {
          const result = recordValue(row.toolUseResult);
          return !hasBlockingCompletionWork({ ...row, toolUseResult: { ...result, isAsync: false, status: undefined } }, rows);
        }
      }
    }
  }
  return !hasBlockingCompletionWork(row, rows);
}

function closesWithAssistant(phase: Row[]): boolean {
  let i = phase.length - 2;
  if (phase[i]?.subtype === "stop_hook_summary" && phase[i].type === "system") i--;
  const row = phase[i], message = recordValue(row?.message);
  return row?.type === "assistant" && message?.role === "assistant" && message.stop_reason === "end_turn" &&
    Array.isArray(message.content) && message.content.some(b => isRecord(b) && b.type === "text" && nonBlankString(b.text));
}

function verifyPhase(phase: Row[], previous: Row | undefined, ledger: Ledger,
  sessionId: string, isInput: (row: Row) => boolean): boolean {
  const first = phase[0], end = phase[phase.length - 1];
  if (!Number.isSafeInteger(end.durationMs) || Number(end.durationMs) < 0 ||
      !Number.isFinite(Date.parse(String(end.timestamp)))) return false;
  if (previous && (first.parentUuid !== previous.uuid || !isClaudeSessionTaskNotification(first))) return false;
  if (!closesWithAssistant(phase) || !hasClosedClaudeToolBatches(first, phase, sessionId, isInput)) return false;
  // A resumed phase begins with the native notification; the submitted prompt itself is already verified.
  for (const row of phase.slice(previous ? 0 : 1, -1)) {
    if (!observeWork(row, phase, ledger)) return false;
  }
  const count = end.pendingBackgroundAgentCount;
  // A missing optional count neither adds a child nor discharges one.
  return (count === undefined || count === ledger.pending) &&
    !hasBlockingCompletionWork({ ...end, pendingBackgroundAgentCount: 0 }, phase);
}

/** Prove every intermediate duration and every native child terminal before selecting the final duration. */
export function observeClaudeAgentPhase(prompt: Row, turn: Row[], descendants: Row[],
  isInput: (row: Row) => boolean): Row | "pending" | undefined {
  if (prompt.version !== "2.1.331" || typeof prompt.sessionId !== "string" || descendants[0] !== prompt ||
      hasBlockingCompletionWork(prompt, descendants) || turn.some(r => ["assistant", "user", "system"].includes(String(r.type)) && !isClaudeNativeUuid(r.uuid))) return undefined;
  const ledger: Ledger = { calls: new Map(), tasks: new Map(), pending: 0 };
  let start = 0, previous: Row | undefined;
  for (const [index, row] of descendants.entries()) {
    if (row.type !== "system" || row.subtype !== "turn_duration") continue;
    const phase = descendants.slice(start, index + 1);
    if (!verifyPhase(phase, previous, ledger, prompt.sessionId, isInput)) return undefined;
    if (ledger.pending === 0) {
      if (!previous || !ledger.tasks.size || index !== descendants.length - 1) return undefined;
      const lastAssistant = [...phase].reverse().find(r => r.type === "assistant");
      const finalId = recordValue(lastAssistant?.message)?.id;
      const firstFragment = descendants.findIndex(r => r.type === "assistant" && recordValue(r.message)?.id === finalId);
      if (firstFragment < start || descendants.slice(firstFragment).some(isClaudeSessionTaskNotification)) return undefined;
      return row;
    }
    previous = row;
    start = index + 1;
  }
  // An intermediate duration closes this phase while linked children still owe a terminal notification.
  return previous && ledger.pending > 0 ? "pending" : undefined;
}
