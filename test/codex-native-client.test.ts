import assert from "node:assert/strict";
import test from "node:test";
import { CodexNativeClient } from "../src/codex-native-client.js";
import { nativeTurnProjection } from "../src/codex-native-public-projection.js";
import { CodexNativeError } from "../src/codex-native-types.js";
import type { CodexAppServerReadTransport } from "../src/codex-app-server-transport.js";

const HOME = "/tmp/akk-native-fixture", THREAD = "thread-one", TURN = "turn-one";
type Message = Record<string, any>;
class Fixture implements CodexAppServerReadTransport {
  sent: Message[] = [];
  loaded = [THREAD];
  serverVersion = "0.999.0";
  closed = false;
  handler: (m: Message) => unknown = () => ({});
  private listeners = new Set<(message: string) => void>();
  private disconnects = new Set<(error: Error) => void>();
  send(text: string): void {
    const m = JSON.parse(text); this.sent.push(m);
    if (!m.method || m.id === undefined) return;
    queueMicrotask(() => {
      if (m.method === "initialize") return this.emit({ id: m.id, result: { codexHome: HOME,
        userAgent: `codex-tui/${this.serverVersion} (Mac OS)`, platformFamily: "unix", platformOs: "macos" } });
      if (m.method === "thread/loaded/list") return this.emit({ id: m.id, result: page(this.loaded) });
      const result = this.handler(m);
      if (result !== undefined) this.emit({ id: m.id, result });
    });
  }
  emit(m: Message): void { for (const listener of this.listeners) listener(JSON.stringify(m)); }
  onMessage(listener: (message: string) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  onDisconnect(listener: (error: Error) => void): () => void { this.disconnects.add(listener); return () => this.disconnects.delete(listener); }
  close(): void { this.closed = true; }
  disconnect(): void { for (const listener of this.disconnects) listener(new Error("closed")); }
}
const page = (data: unknown[], nextCursor: string | null = null) => ({ data, nextCursor });
const thread = (type = "idle", extra: Message = {}) => ({ id: THREAD, sessionId: THREAD, cwd: "/tmp/work",
  cliVersion: "0.155.1", originator: "codex-tui", source: "cli", historyMode: "paginated", turns: [],
  status: type === "active" ? { type, activeFlags: ["waitingOnApproval"] } : { type }, ...extra });
const turn = (id = TURN, status = "completed") => ({ id, status, items: [], itemsView: "notLoaded", error: null });
const entry = (id: string, item: Message) => ({ turnId: id, item });
async function connect(f: Fixture, timeoutMs = 1000) {
  return CodexNativeClient.connect({ codexHome: HOME, timeoutMs, transportFactory: async () => f });
}
function baseHandler(m: Message): unknown {
  if (m.method === "thread/read") return { thread: thread() };
  if (m.method === "thread/turns/list") return page([turn()]);
  if (m.method === "thread/items/list") return page([]);
  throw new Error(`Unexpected ${m.method}`);
}

test("native RPC failures expose only safe request context and distinguish unknown dispatch from read rejection", async () => {
  for (const [method, code, state] of [["thread/read", -32602, "not_sent"], ["turn/start", -32000, "unknown"]] as const) {
    const f = new Fixture();
    f.handler = m => {
      if (m.method !== method) return baseHandler(m);
      f.emit({ id: m.id, error: { code, message: "SECRET_PROMPT /private/customer/file", data: { token: "SECRET_TOKEN" } } });
      return undefined;
    };
    const c = await connect(f);
    try {
      await assert.rejects(method === "thread/read" ? c.readSnapshot(THREAD)
        : c.start(THREAD, { text: "SECRET_TASK", clientUserMessageId: "submission" }), (error: CodexNativeError) => {
        assert.deepEqual(error.diagnostics, {
          stage: method === "thread/read" ? "backend_precheck" : "rpc_dispatch", target_thread_id: THREAD,
          dispatch_state: state, fallback: "not_checked", reason: "rpc_error", rpc_method: method, rpc_code: code
        });
        assert.match(error.message, state === "unknown" ? /Check the existing task receipt\/Watch.*do not resend blindly/ : /Refresh AKK List/);
        assert.doesNotMatch(JSON.stringify(error) + error.message, /SECRET|\/private\/customer/);
        return true;
      });
    } finally { c.close(); }
  }
});

test("native discovery is read-only, accepts contract-valid newer backends, and never resumes history", async () => {
  const f = new Fixture(); f.loaded.push("child", "desktop");
  f.handler = m => ({ thread: thread("idle", { id: m.params.threadId, sessionId: m.params.threadId,
    ...(m.params.threadId === "child" ? { source: { subAgent: {} } } : {}),
    ...(m.params.threadId === "desktop" ? { originator: "codex-desktop", source: "vscode" } : {}) }) });
  const c = await connect(f);
  try {
    assert.equal(c.metadata.serverVersion, "0.999.0");
    assert.deepEqual((await c.discover()).map(t => t.id), [THREAD]);
    assert.equal(f.sent.some(m => m.method === "thread/resume"), false);
    f.loaded = [];
    await assert.rejects(c.subscribe(THREAD), (e: CodexNativeError) => e.code === "thread_not_loaded");
    assert.equal(f.sent.some(m => m.method === "thread/resume"), false);
  } finally { c.close(); }
});

test("exact native task lookup paginates turn and item history without substituting the latest task", async () => {
  const f = new Fixture();
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread() };
    if (m.method === "thread/turns/list") return m.params.cursor ? page([turn("older")]) : page([turn()], "older-page");
    if (m.method === "thread/items/list") {
      if (m.params.turnId === TURN) return page([]);
      return m.params.cursor ? page([entry("older", { id: "final", type: "agentMessage", text: "Done" })])
        : page([entry("older", { id: "user", type: "userMessage", clientId: "submission", content: [{ type: "text", text: "Task" }] })], "item-page");
    }
    throw new Error("Unexpected call");
  };
  const c = await connect(f);
  try {
    const snapshot = await c.readSnapshot(THREAD, "older");
    assert.equal(snapshot.latestTurnId, TURN);
    assert.equal(snapshot.selectedTurn?.id, "older");
    assert.deepEqual(snapshot.selectedTurn?.items.map(i => i.id), ["user", "final"]);
    assert.equal(snapshot.selectedTurn?.itemsComplete, true);
    f.handler = m => m.method === "thread/items/list" ? page([entry("wrong-turn", { id: "x", type: "agentMessage", text: "Wrong" })]) : baseHandler(m);
    await assert.rejects(c.readSnapshot(THREAD), /crossed the exact turn/u);
  } finally { c.close(); }
});

test("0.177.3 turn metadata and caller IDs cannot select or complete another task", async () => {
  const f = new Fixture();
  f.serverVersion = "0.177.3";
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread("active", { cliVersion: f.serverVersion }) };
    if (m.method === "thread/turns/list") return m.params.cursor
      ? page([{ ...turn(TURN, "inProgress"), clientTurnId: null, metadata: null }])
      : page([{ ...turn("newer"), clientTurnId: TURN, itemsView: "summary",
          metadata: page([{ turnId: "newer", sourceItemId: "attachment", firstSeenOrdinal: 1,
            record: { type: "attachment", path: "/private/fixture-only" } }], "metadata-cursor") }], "turn-cursor");
    if (m.method === "thread/items/list") return m.params.turnId === TURN ? page([]) :
      page([entry("newer", { id: "other-final", type: "agentMessage", phase: "final_answer", text: "Other result" })]);
    throw new Error(`Unexpected ${m.method}`);
  };
  const c = await connect(f);
  try {
    const snapshot = await c.readSnapshot(THREAD, TURN);
    assert.equal(snapshot.latestTurnId, "newer");
    assert.equal(snapshot.selectedTurn?.id, TURN);
    assert.equal(snapshot.selectedTurn?.status, "inProgress");
    assert.deepEqual(snapshot.selectedTurn?.items, []);
    assert.doesNotMatch(JSON.stringify(snapshot), /fixture-only/);
    assert.deepEqual(f.sent.filter(m => m.method === "thread/turns/list").map(m => m.params.cursor), [undefined, "turn-cursor"]);
  } finally { c.close(); }
});

test("0.180.0 revisions, metadata and file environments cannot retarget or enter a public answer", async () => {
  const f = new Fixture(); f.serverVersion = "0.180.0";
  f.handler = m => {
    if (m.method === "thread/turns/list") return m.params.cursor
      ? { ...page([{ ...turn(), metadata: page([{ turnId: TURN, sourceItemId: "file", firstSeenOrdinal: 1,
          record: { type: "attachment", path: "/private/attachment" } }], "metadata-next") }]), itemsRevision: "newer" }
      : { ...page([{ ...turn("newer"), clientTurnId: TURN }], "turn-next"), itemsRevision: TURN };
    if (m.method === "thread/items/list") return page([entry(m.params.turnId, {
      id: "answer", type: "agentMessage", phase: "final_answer", text: m.params.turnId === TURN ? "Exact answer" : "Other answer",
      fileEnvironment: { environmentId: "other", cwd: "/private/other", workspaceRoots: ["/private"] }
    })]);
    return baseHandler(m);
  };
  const c = await connect(f);
  try {
    const snapshot = await c.readSnapshot(THREAD, TURN);
    assert.equal(snapshot.latestTurnId, "newer");
    assert.equal(snapshot.thread.cwd, "/tmp/work");
    assert.deepEqual(nativeTurnProjection(snapshot.selectedTurn), {
      id: TURN, status: "completed", items_complete: true, final_text: "Exact answer"
    });
    assert.deepEqual(f.sent.filter(m => m.method === "thread/turns/list").map(m => m.params.cursor), [undefined, "turn-next"]);
  } finally { c.close(); }
});

test("native item reads preserve actual per-item timestamps without replacing missing timestamps", async () => {
  const f = new Fixture();
  f.handler = m => m.method === "thread/items/list" ? page([
    { ...entry(TURN, { id: "comment", type: "agentMessage", phase: "commentary", text: "Build started" }),
      startedAtMs: 1791630000000, completedAtMs: null },
    { ...entry(TURN, { id: "tool", type: "commandExecution", status: "completed" }),
      startedAtMs: 1791630001000, completedAtMs: 1791630002000 },
    entry(TURN, { id: "old-protocol", type: "agentMessage", phase: "commentary", text: "No timestamp" })
  ]) : baseHandler(m);
  const c = await connect(f);
  try {
    const items = (await c.readSnapshot(THREAD)).selectedTurn!.items;
    assert.equal(items[0].startedAtMs, 1791630000000);
    assert.equal(items[0].completedAtMs, undefined);
    assert.equal(items[1].completedAtMs, 1791630002000);
    assert.equal(items[2].startedAtMs, undefined);
    assert.equal(items[2].completedAtMs, undefined);
  } finally { c.close(); }
});

test("turn lineage and 0.164.0 read receipts never replace exact task identity or completion", async () => {
  for (const fixture of [
    { version: "0.162.1", extra: {} },
    { version: "0.164.0", extra: { readState: null } },
    { version: "0.164.0", extra: { readState: { firstUnread: null, revision: "all-read" } } },
    { version: "0.164.0", extra: { readState: { firstUnread: { type: "turn", turnId: "unrelated-unread" }, revision: "unread" } } }
  ]) {
    const f = new Fixture(); f.serverVersion = fixture.version;
    const rootTurnId = "lineage-root";
    f.handler = m => {
      if (m.method === "thread/read") return { thread: thread("active", { cliVersion: fixture.version }), ...fixture.extra };
      if (m.method === "thread/turns/list") return page([
        { ...turn("sibling", "completed"), rootTurnId },
        { ...turn(TURN, "inProgress"), rootTurnId }
      ]);
      if (m.method === "thread/items/list") return page([entry(m.params.turnId, {
        id: `answer-${m.params.turnId}`, type: "agentMessage", phase: "partial_answer",
        text: m.params.turnId === TURN ? "Public answer so far" : "Another task's answer"
      })]);
      throw new Error(`Unexpected ${m.method}`);
    };
    const c = await connect(f);
    try {
      const result = await c.readSnapshot(THREAD, TURN);
      assert.equal(c.metadata.serverVersion, fixture.version);
      assert.equal(result.latestTurnId, "sibling");
      assert.equal(result.selectedTurn?.id, TURN);
      assert.equal(result.selectedTurn?.status, "inProgress");
      assert.equal(result.selectedTurn?.itemsComplete, true);
      assert.deepEqual(result.selectedTurn?.items.map(item => [item.phase, item.text]),
        [["partial_answer", "Public answer so far"]]);
      assert.equal(result.canSend, false);
      assert.deepEqual(f.sent.filter(m => m.method === "thread/items/list").map(m => m.params.turnId), ["sibling", TURN]);
      assert.equal(f.sent.some(m => m.method && ![
        "initialize", "initialized", "thread/loaded/list", "thread/read", "thread/turns/list", "thread/items/list"
      ].includes(m.method)), false);
    } finally { c.close(); }
  }
});

test("an exact idle unmaterialized CLI can start its first task while permission control still requires history", async () => {
  for (const serverVersion of ["0.160.0", "0.162.1"]) {
    const f = new Fixture(); f.serverVersion = serverVersion;
    let resumeCode = -32600, resumeMessage = `no rollout found for thread id ${THREAD}`;
    let wrongReadError = false;
    f.handler = m => {
      if (m.method === "thread/read") return { thread: thread() };
      if (m.method === "turn/start") return { turn: turn(TURN, "inProgress") };
      if (m.method === "thread/turns/list" || m.method === "thread/resume") {
        f.emit({ id: m.id, error: m.method === "thread/resume" ? { code: resumeCode, message: resumeMessage }
          : { code: -32600, message: wrongReadError ? `no rollout found for thread id ${THREAD}`
            : `thread ${THREAD} is not materialized yet; thread/turns/list is unavailable before first user message` } });
        return undefined;
      }
      throw new Error(`Unexpected ${m.method}`);
    };
    const c = await connect(f);
    try {
      const empty = await c.readSnapshot(THREAD);
      assert.equal(empty.loaded, true); assert.equal(empty.thread.status.type, "idle");
      assert.equal(empty.historyMaterialized, false); assert.equal(empty.canSend, true);
      assert.deepEqual(empty.turns, []);
      await assert.rejects(c.subscribe(THREAD), (error: CodexNativeError) => error.code === "unmaterialized_subscription");
      await assert.rejects(c.readPermissions(THREAD), (error: CodexNativeError) => error.code === "unmaterialized_subscription");
      await assert.rejects(c.updatePermissions(THREAD, "default"), (error: CodexNativeError) => error.code === "unmaterialized_subscription");
      const receipt = await c.start(THREAD, { text: "First task", clientUserMessageId: "first" });
      assert.deepEqual(receipt, { turnId: TURN, clientUserMessageId: "first" });
      const submitted = f.sent.filter(m => m.method === "turn/start");
      assert.equal(submitted.length, 1); assert.equal(submitted[0].params.threadId, THREAD);
      assert.equal(f.sent.some(m => m.method === "thread/settings/update"), false);
      resumeMessage = "no rollout found for thread id a-different-thread";
      await assert.rejects(c.subscribe(THREAD), (error: CodexNativeError) => error.code === "rpc_error");
      resumeMessage = `no rollout found for thread id ${THREAD}`; resumeCode = -32602;
      await assert.rejects(c.subscribe(THREAD), (error: CodexNativeError) => error.code === "rpc_error");
      wrongReadError = true;
      await assert.rejects(c.readSnapshot(THREAD), (error: CodexNativeError) => error.code === "rpc_error");
    } finally { c.close(); }
  }
});

test("first-turn subscription recovery replays only its exact native approval after history materializes", async () => {
  const f = new Fixture(); let materialized = false;
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread(materialized ? "active" : "idle") };
    if (m.method === "thread/turns/list") {
      if (materialized) return page([turn(TURN, "inProgress")]);
      f.emit({ id: m.id, error: { code: -32600,
        message: `thread ${THREAD} is not materialized yet; thread/turns/list is unavailable before first user message` } });
      return undefined;
    }
    if (m.method === "thread/resume") {
      if (!materialized) {
        f.emit({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${THREAD}` } }); return undefined;
      }
      f.emit({ id: 71, method: "item/commandExecution/requestApproval", params: { threadId: THREAD, turnId: TURN,
        itemId: "first-command", command: "printf fixture", availableDecisions: ["accept", "decline", "cancel"] } });
      return { thread: thread("active") };
    }
    if (m.method === "turn/start") { materialized = true; return { turn: turn(TURN, "inProgress") }; }
    return baseHandler(m);
  };
  const c = await connect(f);
  try {
    await assert.rejects(c.subscribe(THREAD), { code: "unmaterialized_subscription" });
    const receipt = await c.start(THREAD, { text: "First task", clientUserMessageId: "first-approval" });
    await c.subscribe(THREAD);
    const snapshot = await c.readSnapshot(THREAD, receipt.turnId);
    assert.equal(snapshot.historyMaterialized, true); assert.equal(snapshot.canSend, false);
    assert.equal(snapshot.pendingInteractions.length, 1);
    const approval = snapshot.pendingInteractions[0];
    assert.equal(approval.threadId, THREAD); assert.equal(approval.turnId, receipt.turnId);
    await c.respond(approval, { decision: "decline" });
    assert.equal(f.sent.filter(m => m.method === "turn/start").length, 1);
    assert.deepEqual(f.sent.filter(m => m.id === 71 && !m.method).map(m => m.result), [{ decision: "decline" }]);
  } finally { c.close(); }
});

test("native send checks idle state and preserves uncertain dispatch instead of retrying", async () => {
  const f = new Fixture(); let active = true;
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread(active ? "active" : "idle") };
    if (m.method === "turn/start") { f.disconnect(); return undefined; }
    return baseHandler(m);
  };
  const c = await connect(f);
  try {
    await assert.rejects(c.start(THREAD, { text: "Task", clientUserMessageId: "unique" }), (e: CodexNativeError) => e.code === "thread_not_idle");
    assert.equal(f.sent.some(m => m.method === "turn/start"), false);
    active = false;
    let persisted = false;
    await assert.rejects(c.start(THREAD, { text: "Task", clientUserMessageId: "unique", beforeDispatch: async () => { persisted = true; } }),
      (e: CodexNativeError) => e.dispatchState === "unknown");
    assert.equal(persisted, true);
    assert.equal(f.sent.filter(m => m.method === "turn/start").length, 1);
  } finally { c.close(); }
});

test("replayed approvals are scoped, exactly answered, and stale or duplicate responses are rejected", async () => {
  const f = new Fixture();
  f.handler = m => {
    if (m.method === "thread/resume") {
      for (const target of ["other-thread", THREAD]) f.emit({ id: target === THREAD ? 7 : 8,
        method: "item/commandExecution/requestApproval", params: { threadId: target, turnId: TURN, itemId: "command",
          command: "printf marker", availableDecisions: ["accept", "cancel"] } });
      return { thread: thread("active") };
    }
    if (m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    return baseHandler(m);
  };
  const c = await connect(f);
  try {
    await c.subscribe(THREAD); const interaction = c.getInteractions(THREAD)[0];
    assert.equal(c.getInteractions("other-thread").length, 0);
    await assert.rejects(c.respond(interaction, { decision: "decline" }), /not offered/u);
    assert.deepEqual(await c.respond(interaction, { decision: "accept" }), { dispatchState: "sent" });
    assert.deepEqual(f.sent.filter(m => m.result), [{ id: 7, result: { decision: "accept" } }]);
    await assert.rejects(c.respond(interaction, { decision: "accept" }), /no longer pending/u);
    f.emit({ method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 7 } });
    assert.deepEqual(c.getInteractions(THREAD), []);
  } finally { c.close(); }
});

test("0.180.0 sandbox retry keeps the command item but requires its own approval exactly once", async () => {
  const f = new Fixture(); f.serverVersion = "0.180.0";
  f.handler = m => {
    if (m.method === "thread/resume" || m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    return baseHandler(m);
  };
  const request = (id: number, approvalId: string | null) => f.emit({ id, method: "item/commandExecution/requestApproval",
    params: { threadId: THREAD, turnId: TURN, itemId: "command", kind: "command", approvalId,
      command: "printf fixture", availableDecisions: ["accept", "decline"] } });
  const c = await connect(f);
  try {
    await c.subscribe(THREAD);
    request(81, null);
    const [initial] = c.getInteractions(THREAD);
    f.emit({ method: "serverRequest/resolved", params: { threadId: THREAD, requestId: 81 } });
    request(82, "sandbox-retry");
    const [retry] = c.getInteractions(THREAD);
    assert.notEqual(initial.id, retry.id);
    assert.equal(retry.approvalId, "sandbox-retry");
    await assert.rejects(c.respond(initial, { decision: "accept" }), { code: "stale_interaction" });
    await c.respond(retry, { decision: "decline" });
    await assert.rejects(c.respond(retry, { decision: "decline" }), { code: "stale_interaction" });
    assert.deepEqual(f.sent.filter(m => m.result), [{ id: 82, result: { decision: "decline" } }]);
  } finally { c.close(); }
});

test("blocking answers require exact question identity and native option labels", async () => {
  const f = new Fixture();
  f.handler = m => {
    if (m.method === "thread/resume") {
      f.emit({ id: 9, method: "item/tool/requestUserInput", params: { threadId: THREAD, turnId: TURN, itemId: "question",
        questions: [{ id: "color", question: "Color?", isOther: false, options: [{ label: "Blue" }, { label: "Green" }] }] } });
      return { thread: thread("active") };
    }
    if (m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    return baseHandler(m);
  };
  const c = await connect(f);
  try {
    await c.subscribe(THREAD); const interaction = c.getInteractions(THREAD)[0];
    await assert.rejects(c.respond(interaction, { answers: { wrong: ["Green"] } }), /identify every/u);
    await assert.rejects(c.respond(interaction, { answers: { color: ["Red"] } }), /Invalid answer/u);
    await c.respond(interaction, { answers: { color: ["Green"] } });
    assert.deepEqual(f.sent.find(m => m.result)?.result, { answers: { color: { answers: ["Green"] } } });
  } finally { c.close(); }
});

test("permissions use standalone settings and require effective confirmation without creating a task", async () => {
  const f = new Fixture(); let full = false;
  const settings = () => ({ sandbox: { type: full ? "dangerFullAccess" : "readOnly" },
    activePermissionProfile: { id: full ? ":danger-full-access" : ":read-only" },
    approvalPolicy: full ? "never" : "on-request", approvalsReviewer: "user" });
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread() };
    if (m.method === "thread/resume") return { thread: thread(), ...settings() };
    if (m.method === "thread/settings/update") {
      assert.deepEqual(m.params, { threadId: THREAD, permissions: ":danger-full-access", approvalPolicy: "never", approvalsReviewer: "user" });
      full = true; f.emit({ method: "thread/settings/updated", params: { threadId: THREAD, threadSettings: settings() } }); return {};
    }
    throw new Error("Unexpected call");
  };
  const c = await connect(f);
  try {
    assert.equal((await c.readPermissions(THREAD)).preset, "read-only");
    assert.equal((await c.updatePermissions(THREAD, "full-access")).preset, "full-access");
    assert.equal(f.sent.some(m => m.method === "turn/start"), false);
    assert.equal(f.sent.filter(m => m.method === "thread/resume").every(m => Object.keys(m.params).sort().join() === "excludeTurns,threadId"), true);
  } finally { c.close(); }
});

test("0.162.1 multiline async questions retain their complete title, URL and exact answer identity", async () => {
  const f = new Fixture(); f.serverVersion = "0.162.1"; let answered = false;
  const title = "Choose a color\n参考 https://example.test/options?first=blue&second=green";
  const answer = "Green\n保持绿色";
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    if (m.method === "thread/items/list") return page([entry(TURN, { id: "question", type: "agentMessage", text: title,
      delivery: "async", questions: [{ title, options: ["Blue", answer] }] }),
    ...(answered ? [entry(TURN, { id: "answer", type: "userMessage", clientId: "answer-client", content: [{ type: "text",
      text: f.sent.find(m => m.method === "turn/steer")!.params.input[0].text }] })] : [])]);
    if (m.method === "turn/steer") { assert.equal(m.params.expectedTurnId, TURN); answered = true; return { turnId: TURN }; }
    throw new Error("Unexpected call");
  };
  const c = await connect(f);
  try {
    const interaction = (await c.readSnapshot(THREAD)).pendingInteractions[0];
    assert.equal(interaction.questions[0].title, title);
    assert.equal(interaction.questions[0].id, JSON.stringify(["request_user_input_async", "question", 0]));
    assert.deepEqual(interaction.questions[0].options, ["Blue", answer]);
    assert.deepEqual(await c.answerAsync(interaction, { answer, clientUserMessageId: "answer-client" }),
      { turnId: TURN, clientUserMessageId: "answer-client" });
    const dispatched = f.sent.find(m => m.method === "turn/steer")!;
    const reply = /^<send_user_message_question_reply>\n([\s\S]+)\n<\/send_user_message_question_reply>$/u.exec(dispatched.params.input[0].text);
    assert.ok(reply);
    assert.deepEqual(JSON.parse(reply[1]), [{ questionItemId: interaction.questions[0].id, question: title, answer }]);
    assert.deepEqual((await c.readSnapshot(THREAD)).pendingInteractions, []);
    await assert.rejects(c.answerAsync(interaction, { answer: "Blue", clientUserMessageId: "other-client" }), /no longer pending/u);
    assert.equal(f.sent.filter(m => m.method === "turn/steer").length, 1);
  } finally { c.close(); }
});

test("file approval preview is hydrated from the exact item and marks truncated diffs", async () => {
  const f = new Fixture(); const diff = "x".repeat(20_000);
  f.handler = m => {
    if (m.method === "thread/resume") {
      f.emit({ id: 3, method: "item/fileChange/requestApproval", params: { threadId: THREAD, turnId: TURN, itemId: "file" } });
      return { thread: thread("active") };
    }
    if (m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    if (m.method === "thread/items/list") return page([entry(TURN, { id: "file", type: "fileChange", status: "inProgress",
      changes: [{ path: "/tmp/work/test.txt", kind: { type: "add" }, diff }] })]);
    throw new Error("Unexpected call");
  };
  const c = await connect(f);
  try {
    await c.subscribe(THREAD); const interaction = (await c.readSnapshot(THREAD)).pendingInteractions[0];
    assert.equal(interaction.changes?.[0].path, "/tmp/work/test.txt");
    assert.equal(interaction.changes?.[0].diff?.length, 16_384);
    assert.equal(interaction.changes?.[0].diffTruncated, true);
    await assert.rejects(c.respond({ ...interaction, changes: [{ path: "/tmp/wrong.txt" }] }, { decision: "accept" }), /no longer match/u);
    await c.respond(interaction, { decision: "accept" });
    assert.deepEqual(f.sent.filter(m => m.result), [{ id: 3, result: { decision: "accept" } }]);
  } finally { c.close(); }
});

test("pending file approvals remain answerable before canonical file items materialize, including replay", async () => {
  for (const withLivePreview of [false, true]) {
    const f = new Fixture();
    f.handler = m => {
      if (m.method === "thread/resume") {
        if (withLivePreview) f.emit({ method: "item/started", params: { threadId: THREAD, turnId: TURN,
          item: { id: "file", type: "fileChange", status: "inProgress", changes: [{ path: "/tmp/test.txt", diff: "add marker", kind: { type: "add" } }] } } });
        f.emit({ id: 4, method: "item/fileChange/requestApproval", params: { threadId: THREAD, turnId: TURN, itemId: "file" } });
        return { thread: thread("active") };
      }
      if (m.method === "thread/read") return { thread: thread("active") };
      if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
      if (m.method === "thread/items/list") return page([]);
      throw new Error("Unexpected call");
    };
    const c = await connect(f);
    try {
      await c.subscribe(THREAD); const snapshot = await c.readSnapshot(THREAD);
      assert.equal(snapshot.selectedTurn?.items.length, 0);
      const interaction = snapshot.pendingInteractions[0];
      assert.equal(interaction.changes?.[0].path, withLivePreview ? "/tmp/test.txt" : undefined);
      assert.deepEqual(await c.respond(interaction, { decision: "accept" }), { dispatchState: "sent" });
      assert.deepEqual(f.sent.filter(m => m.result), [{ id: 4, result: { decision: "accept" } }]);
    } finally { c.close(); }
  }
});

test("0.166 flat item lifecycle times preserve exact paginated task identity", async () => {
  const f = new Fixture(); f.serverVersion = "0.166.0";
  f.handler = m => {
    if (m.method === "thread/read") return { thread: thread("active") };
    if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
    if (m.method === "thread/items/list") return page([entry(TURN, {
      id: "public-timestamped", type: "agentMessage", phase: "commentary", text: "Checking compatibility",
      startedAtMs: 1793570400000, completedAtMs: null
    })]);
    throw new Error(`Unexpected ${m.method}`);
  };
  const c = await connect(f);
  try {
    const snapshot = await c.readSnapshot(THREAD, TURN);
    assert.equal(snapshot.selectedTurn?.id, TURN);
    assert.equal(snapshot.selectedTurn?.status, "inProgress");
    assert.equal(snapshot.selectedTurn?.items[0]?.startedAtMs, 1793570400000);
    assert.equal(snapshot.selectedTurn?.items[0]?.completedAtMs, null);
    assert.equal(snapshot.canSend, false);
    f.handler = m => m.method === "thread/items/list" ? page([entry("other-turn", {
      id: "foreign", type: "agentMessage", text: "wrong task", startedAtMs: 1793570400000
    })]) : m.method === "thread/read" ? { thread: thread("active") } : page([turn(TURN, "inProgress")]);
    await assert.rejects(c.readSnapshot(THREAD, TURN), (e: CodexNativeError) => e.code === "invalid_response");
  } finally { c.close(); }
});


test("0.167 person-only and unknown command approvals remain pending without claiming human authority", async () => {
  for (const kind of ["humanCommand", "futureHumanKind"]) {
    const f = new Fixture(); f.serverVersion = "0.167.0";
    f.handler = m => {
      if (m.method === "thread/resume") {
        f.emit({ id: 167, method: "item/commandExecution/requestApproval", params: {
          threadId: THREAD, turnId: TURN, itemId: "human-command", kind,
          command: "printf fixture", availableDecisions: ["accept", "decline", "cancel"]
        } });
        return { thread: thread("active") };
      }
      if (m.method === "thread/read") return { thread: thread("active") };
      if (m.method === "thread/turns/list") return page([turn(TURN, "inProgress")]);
      return baseHandler(m);
    };
    const c = await connect(f);
    try {
      const initialize = f.sent.find(m => m.method === "initialize")!;
      assert.equal(initialize.params.capabilities.experimentalApi, true);
      assert.notEqual(initialize.params.capabilities.requiredHumanApproval, true);
      await c.subscribe(THREAD);
      const interaction = c.getInteractions(THREAD)[0]!;
      assert.equal(interaction.nativeApprovalKind, kind);
      assert.equal(interaction.turnId, TURN);
      for (const decision of ["accept", "decline", "cancel"] as const) {
        await assert.rejects(c.respond(interaction, { decision }), (e: CodexNativeError) =>
          e.code === "unsupported_capability" && e.dispatchState === "not_sent");
      }
      assert.equal(f.sent.some(m => m.id === 167 && !m.method), false);
      assert.equal(c.getInteractions(THREAD)[0]?.id, interaction.id);
    } finally { c.close(); }
  }
});
