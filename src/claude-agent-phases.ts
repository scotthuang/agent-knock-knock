import { isClaudeNativeUuid } from "./claude-native-identity.js";
import { hasClosedClaudeToolBatches } from "./claude-native-transcript-chain.js";
import { hasBlockingCompletionWork } from "./claude-transcript-background-policy.js";
import { isRecord, nonBlankString, recordValue } from "./value-guards.js";

type Row = Record<string, unknown>;
type Ledger = {
  calls: Map<string, Row>;
  tasks: Map<string, { kind: "agent" | "bash"; call: string; completed: boolean }>;
  launches: Map<string, string>;
  wakeups: Map<Row, Set<string>>;
  pending: number;
};

function isClaudeSessionTaskNotification(row: Row): boolean {
  return row.version === "2.1.331" && row.type === "user" && recordValue(row.origin)?.kind === "task-notification";
}

/** A shell remains independent unless a later active wakeup names its exact native ID.
 * This selects the strict path even before a receipt is verified. Only the phase
 * verifier can turn the selection into evidence of a completed task.
 */
export function claudeBashWaits(records: readonly Row[]): Map<Row, Set<string>> {
  const launches = new Set<string>(), wakeups = new Map<Row, Set<string>>();
  for (const row of records) {
    if (row.version !== "2.1.331") continue;
    const task = nonBlankString(recordValue(row.toolUseResult)?.backgroundTaskId);
    if (row.type === "user" && task) launches.add(task);
    if (!launches.size || row.type !== "assistant") continue;
    const blocks = recordValue(row.message)?.content;
    if (!Array.isArray(blocks)) continue;
    for (const block of blocks) {
      if (!isRecord(block) || block.type !== "tool_use" || block.name !== "ScheduleWakeup") continue;
      const input = recordValue(block.input);
      if (input?.stop === true || input?.noop === true || typeof input?.prompt !== "string") continue;
      const ids = new Set<string>();
      for (const [id] of input.prompt.matchAll(/[\w-]+/gu)) if (launches.has(id)) ids.add(id);
      if (ids.size) wakeups.set(block, ids);
    }
  }
  return wakeups;
}

/** A later user's notification cannot select the completion policy for an earlier input. */
export function hasClaudeAgentPhaseForInput(records: readonly Row[], input: unknown,
  isHuman: (row: Row) => boolean): boolean {
  if (!isClaudeNativeUuid(input)) return false;
  const start = records.findIndex(row => row.uuid === input && isHuman(row));
  if (start < 0) return false;
  let i = start + 1;
  for (; i < records.length && !isHuman(records[i]); i++) {
    const row = records[i], result = recordValue(row.toolUseResult);
    if (isClaudeSessionTaskNotification(row) || (row.type === "user" && row.version === "2.1.331" &&
        result?.status === "async_launched" && result.isAsync === true && nonBlankString(result.agentId))) return true;
  }
  return claudeBashWaits(records.slice(start + 1, i)).size > 0;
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
    const recipient = target && ledger.tasks.get(target);
    if (!recipient || recipient.kind !== "agent" || recipient.completed || input?.type !== "message" ||
        input.recipient !== target || input.recipient_kind !== "agent") return false;
  }
  ledger.calls.set(id, block);
  return true;
}

function recordWakeup(call: Row, row: Row, ledger: Ledger): boolean {
  const ids = ledger.wakeups.get(call), result = recordValue(row.toolUseResult);
  if (!ids || !result || result.stopped === true || result.success === false || recordValue(call.input)?.noop !== false ||
      !Number.isSafeInteger(result.scheduledFor) || !(Number(result.scheduledFor) > Date.parse(String(row.timestamp)))) return false;
  for (const task of ids) {
    const launch = ledger.launches.get(task);
    if (!launch) return false;
    const existing = ledger.tasks.get(task);
    // A second timer for the same live command does not create another task.
    if (existing) {
      if (existing.kind !== "bash" || existing.call !== launch || existing.completed) return false;
      continue;
    }
    ledger.tasks.set(task, { kind: "bash", call: launch, completed: false });
    ledger.pending++;
  }
  return true;
}

function recordResult(id: string, call: Row, row: Row, ledger: Ledger): boolean {
  const result = recordValue(row.toolUseResult);
  if (call.name === "ScheduleWakeup") return recordWakeup(call, row, ledger);
  if (call.name === "Bash") {
    const task = nonBlankString(result?.backgroundTaskId);
    if (!task || result?.interrupted === true || result?.success === false || ledger.launches.has(task)) return false;
    ledger.launches.set(task, id);
    return true;
  }
  if (call.name === "SendMessage") {
    return result?.success === true && recordValue(result.pin)?.id === recordValue(call.input)?.to;
  }
  const agent = nonBlankString(result?.agentId);
  if (!agent || result?.status !== "async_launched" || result.isAsync !== true || ledger.tasks.has(agent)) return false;
  ledger.tasks.set(agent, { kind: "agent", call: id, completed: false });
  ledger.pending++;
  return true;
}

function observeCalls(row: Row, blocks: Row[], rows: Row[], ledger: Ledger): boolean {
  const ordinary: Row[] = [];
  for (const block of blocks) {
    const tool = block.type === "tool_use";
    const agent = tool && (block.name === "Agent" || block.name === "SendMessage");
    const shell = tool && ledger.wakeups.size > 0 && (block.name === "Bash" || ledger.wakeups.has(block));
    if ((agent || shell) && !recordCall(block, ledger)) return false;
    // Only the Agent tools replace the ordinary background checks.
    if (!agent) ordinary.push(block);
  }
  return !hasBlockingCompletionWork({ ...row, message: { ...recordValue(row.message), content: ordinary } }, rows);
}

function observeResults(row: Row, blocks: Row[], rows: Row[], ledger: Ledger): boolean {
  if (recordValue(row.message)?.role !== "user" || !blocks.length || blocks.some(b => b.type !== "tool_result")) return false;
  const result = recordValue(row.toolUseResult);
  for (const b of blocks) {
    const id = nonBlankString(b.tool_use_id), call = id && ledger.calls.get(id);
    if (!id || !call || (call.name === "Bash" && !nonBlankString(result?.backgroundTaskId))) continue;
    if (blocks.length !== 1 || b.is_error === true || !recordResult(id, call, row, ledger)) return false;
    if (call.name === "Agent") {
      return !hasBlockingCompletionWork({ ...row, toolUseResult: { ...result, isAsync: false, status: undefined } }, rows);
    }
  }
  return !hasBlockingCompletionWork(row, rows);
}

// The phase graph and the ordinary tool-result checks also verify every owner edge.
function observeWork(row: Row, rows: Row[], ledger: Ledger): boolean {
  if (isClaudeSessionTaskNotification(row)) {
    return consumeNotification(row, ledger) && !hasBlockingCompletionWork(row, rows);
  }
  const content = recordValue(row.message)?.content;
  const blocks = Array.isArray(content) ? content.filter(isRecord) : [];
  if (row.type === "assistant") return observeCalls(row, blocks, rows, ledger);
  if (row.type === "user") return observeResults(row, blocks, rows, ledger);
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
  // Claude counts agents only. A zero or missing count cannot discharge a scheduled command.
  const pendingAgents = [...ledger.tasks.values()].filter(task => task.kind === "agent" && !task.completed).length;
  return (count === undefined || count === pendingAgents) &&
    !hasBlockingCompletionWork({ ...end, pendingBackgroundAgentCount: 0 }, phase);
}

/** Prove every intermediate duration and every native child terminal before selecting the final duration. */
export function observeClaudeAgentPhase(prompt: Row, turn: Row[], descendants: Row[],
  isInput: (row: Row) => boolean, wakeups: Map<Row, Set<string>>): Row | "pending" | undefined {
  if (prompt.version !== "2.1.331" || typeof prompt.sessionId !== "string" || descendants[0] !== prompt ||
      hasBlockingCompletionWork(prompt, descendants) || turn.some(r => ["assistant", "user", "system"].includes(String(r.type)) && !isClaudeNativeUuid(r.uuid))) return undefined;
  const ledger: Ledger = { calls: new Map(), tasks: new Map(), pending: 0, launches: new Map(), wakeups };
  let start = 0, previous: Row | undefined;
  for (const [index, row] of descendants.entries()) {
    if (row.type !== "system" || row.subtype !== "turn_duration") continue;
    const phase = descendants.slice(start, index + 1);
    if (!verifyPhase(phase, previous, ledger, prompt.sessionId, isInput)) return undefined;
    if (ledger.pending === 0) {
      // A short command can report completion before the first duration.
      if ((!previous && !wakeups.size) || !ledger.tasks.size || index !== descendants.length - 1) return undefined;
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
