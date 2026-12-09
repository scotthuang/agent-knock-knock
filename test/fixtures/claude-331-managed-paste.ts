import { createHash } from "node:crypto";

// Modeled on Claude 2.1.331 records. UUIDs, prompt text and absolute times are synthetic.
export const claude331Pastes = [
  { pasteId: "5563", slot: 1, additionalLines: 9, historyDelayMs: 46, uuid: "ce000000-0000-4000-8000-000000000001", promptId: "ce000000-0000-4000-8000-000000000002",
    parentUuid: "ce000000-0000-4000-8000-000000000003", timestamp: "2026-08-01T00:01:00.000Z",
    text: "第一次多行输入\n\n请回复唯一标识。\n\n保留  空格\n保留\t制表符\n\n无需工具。\n\nPASTE-FIRST" },
  { pasteId: "5563", slot: 2, additionalLines: 9, historyDelayMs: 63, uuid: "ce000000-0000-4000-8000-000000000004", promptId: "ce000000-0000-4000-8000-000000000005",
    parentUuid: "ce000000-0000-4000-8000-000000000006", timestamp: "2026-08-01T00:02:00.000Z",
    text: "第二次多行输入\n\n请回复新的唯一标识。\n\n保留  空格\n保留\t制表符\n\n无需工具。\n\nPASTE-SECOND" },
  { pasteId: "cd69", slot: 1, additionalLines: 4, historyDelayMs: 64, uuid: "ce000000-0000-4000-8000-000000000007", promptId: "ce000000-0000-4000-8000-000000000008",
    parentUuid: "ce000000-0000-4000-8000-000000000009", timestamp: "2026-08-01T00:03:00.000Z",
    text: "第三次多行输入\n执行测试。\n保留  空格\n完成后回复唯一标识。\nPASTE-THIRD" }
];

export function claude331PasteHistory(sample: typeof claude331Pastes[number], project: string, sessionId: string,
  promptTime = sample.timestamp) {
  return { display: `[Pasted text #${sample.slot} +${sample.additionalLines} lines]`, project, sessionId,
    timestamp: Date.parse(promptTime) + sample.historyDelayMs,
    pastedContents: { [sample.slot]: { id: sample.slot, type: "text", content: sample.text } } };
}

export function claude331PastedRoot(sample: typeof claude331Pastes[number]) {
  return {
    type: "user", uuid: sample.uuid, promptId: sample.promptId, parentUuid: sample.parentUuid, timestamp: sample.timestamp,
    version: "2.1.331", entrypoint: "cli", isSidechain: false, origin: { kind: "human" }, promptSource: "typed",
    turnOrigin: "human", userType: "external",
    message: { role: "user", content: `\n\n<pasted_content id="${sample.pasteId}">\n${sample.text}\n</pasted_content id="${sample.pasteId}">\n` }
  };
}

/** Sanitized twelve-line request in Claude's contentHash-only history format. */
export const claude331CachedPaste = {
  ...claude331Pastes[2],
  additionalLines: 11,
  text: [
    "【现场】请检查本地文件", "/tmp/demo/README.md", "", "```text",
    "tab\tand  two spaces", "```", "甲".repeat(400), "乙".repeat(400),
    "one", "two", "", "仅返回本单结果"
  ].join("\n")
};

export function claude331CachedHistory(project: string, sessionId: string, timestamp = claude331CachedPaste.timestamp) {
  const sample = claude331CachedPaste;
  const history = claude331PasteHistory(sample, project, sessionId, timestamp);
  const contentHash = createHash("sha256").update(sample.text).digest("hex").slice(0, 16);
  return { ...history, pastedContents: { [sample.slot]: { id: sample.slot, type: "text", contentHash } } };
}
