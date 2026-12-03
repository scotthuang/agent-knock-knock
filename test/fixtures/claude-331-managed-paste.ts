// Modeled on Claude 2.1.331 records. UUIDs, prompt text and absolute times are synthetic.
export const claude331Pastes = [
  { slot: 1, historyDelayMs: 46, uuid: "ce000000-0000-4000-8000-000000000001", promptId: "ce000000-0000-4000-8000-000000000002",
    parentUuid: "ce000000-0000-4000-8000-000000000003", timestamp: "2026-08-01T00:01:00.000Z",
    text: "第一次多行输入\n\n请回复唯一标识。\n\n保留  空格\n保留\t制表符\n\n无需工具。\n\nPASTE-FIRST" },
  { slot: 2, historyDelayMs: 63, uuid: "ce000000-0000-4000-8000-000000000004", promptId: "ce000000-0000-4000-8000-000000000005",
    parentUuid: "ce000000-0000-4000-8000-000000000006", timestamp: "2026-08-01T00:02:00.000Z",
    text: "第二次多行输入\n\n请回复新的唯一标识。\n\n保留  空格\n保留\t制表符\n\n无需工具。\n\nPASTE-SECOND" }
];

export function claude331PasteHistory(sample: typeof claude331Pastes[number], project: string, sessionId: string,
  promptTime = sample.timestamp) {
  return { display: `[Pasted text #${sample.slot} +9 lines]`, project, sessionId,
    timestamp: Date.parse(promptTime) + sample.historyDelayMs,
    pastedContents: { [sample.slot]: { id: sample.slot, type: "text", content: sample.text } } };
}

export function claude331PastedRoot(sample: typeof claude331Pastes[number]) {
  return {
    type: "user", uuid: sample.uuid, promptId: sample.promptId, parentUuid: sample.parentUuid, timestamp: sample.timestamp,
    version: "2.1.331", entrypoint: "cli", isSidechain: false, origin: { kind: "human" }, promptSource: "typed",
    turnOrigin: "human", userType: "external",
    message: { role: "user", content: '\n\n<pasted_content id="5563">\n' + sample.text + '\n</pasted_content id="5563">\n' }
  };
}
