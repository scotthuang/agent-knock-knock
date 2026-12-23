import test from "node:test";
import assert from "node:assert/strict";
import { CLAUDE_WRAPPED_RESOURCE_QUESTION } from "./fixtures/claude-questionnaire-21295.js";
import {
  CLAUDE_NATIVE_QUESTIONNAIRE_PROFILES,
  CODEX_NATIVE_QUESTIONNAIRE_PROFILES,
  NATIVE_QUESTIONNAIRE_PROFILES,
  claudeNativeQuestionnaireProfile,
  codexNativeQuestionnaireProfile,
  inspectNativeQuestionnaire,
  type NativeQuestionnaireInspection
} from "../src/terminal-questionnaire-adapter.js";

const CODEX_OPTIONS = `
earlier scrollback

  Question 1/1 (1 unanswered)
  Choose an option.

  › 1. Option 1  First choice.
    2. Option 2  Second choice.
    3. Option 3  Third choice.

  tab to add notes | enter to submit answer | esc to interrupt
`;

for (const version of ["0.158.0", "0.159.0", "0.159.2", "0.159.3", "0.160.0"]) {
  test(`Codex ${version} blocking questions distinguish the new native Other description from suggestions`, () => {
    const screen = CODEX_OPTIONS.replace(
      "    3. Option 3  Third choice.",
      "    3. None of the above  Optionally, add details in notes (tab)"
    );
    const parsed = inspectNativeQuestionnaire({
      agent: "codex", version, screen
    });
    assert.equal(parsed.status, "actionable");
    if (parsed.status !== "actionable") return;
    assert.equal(parsed.profile, `codex/${version}/request-user-input-v4`);
    assert.equal(parsed.action_plan.kind, "single_select");
    if (parsed.action_plan.kind !== "single_select") return;
    assert.equal(parsed.action_plan.choices.some((choice) => choice.outcome === "open_custom_text"), true);
    const old = inspectNativeQuestionnaire({
      agent: "codex", version: "0.155.1", screen
    });
    assert.equal(old.status, "manual_required");
  });
}

const CODEX_MULTI_QUESTION = `
  Question 1/2 (2 unanswered)
  Choose an option.

  › 1. Option 1  First choice.
    2. Option 2  Second choice.
    3. Option 3  Third choice.

  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt
`;

const CODEX_MULTI_QUESTION_WRAPPED = CODEX_MULTI_QUESTION.replace(
  "  tab to add notes | enter to submit answer | ←/→ to navigate questions | esc to interrupt",
  "  tab to add notes | enter to submit answer | ←/→ to navigate questions\n  esc to interrupt"
);

const CODEX_MULTI_LAST_OPTION = CODEX_MULTI_QUESTION
  .replace("Question 1/2 (2 unanswered)", "Question 2/2 (1 unanswered)")
  .replace("Choose an option.", "Choose the final option.")
  .replace("enter to submit answer", "enter to submit all");

const CODEX_MULTI_LAST_OPTION_WRAPPED = CODEX_MULTI_LAST_OPTION.replace(
  "  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt",
  "  tab to add notes | enter to submit all\n  ←/→ to navigate questions | esc to interrupt"
);

const CODEX_FREEFORM = `
  Question 1/1 (1 unanswered)
  Share details.

  › Type your answer (optional)



  enter to submit answer | esc to interrupt
`;

const CODEX_MULTI_FREEFORM = `
  Question 2/2 (2 unanswered)
  Share details.

  › Type your answer (optional)

  enter to submit all | ctrl + p / ctrl + n change question | esc to interrupt
`;

const CODEX_MULTI_FREEFORM_WRAPPED = CODEX_MULTI_FREEFORM.replace(
  "  enter to submit all | ctrl + p / ctrl + n change question | esc to interrupt",
  "  enter to submit all\n  ctrl + p / ctrl + n change question | esc to interrupt"
);

const CODEX_MULTI_FIRST_FREEFORM = CODEX_MULTI_FREEFORM
  .replace("Question 2/2 (2 unanswered)", "Question 1/2 (2 unanswered)")
  .replace("enter to submit all", "enter to submit answer");

const CODEX_CUSTOM_OPTIONS = `
  Question 2/2 (1 unanswered)
  In one sentence: what makes a great developer experience?

  › 1. Fast feedback (Recommended)  Use this concise preset answer.
    2. Type something.  Type a free-form one-sentence answer.
    3. None of the above  Optionally, add details in notes (tab).

  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt
`;

const CODEX_CUSTOM_TEXT_EDIT = `
  Question 2/2 (1 unanswered)
  In one sentence: what makes a great developer experience?

    1. Fast feedback (Recommended)  Use this concise preset answer.
    2. Type something.  Type a free-form one-sentence answer.
  › 3. None of the above  Optionally, add details in notes (tab).

  › Add notes

  tab or esc to clear notes | enter to submit all
`;

const CODEX_NATIVE_OTHER_OPTIONS = `
  Question 2/2 (1 unanswered)
  In one sentence: what makes a great developer experience?

  › 1. Clear defaults (Recommended)  Use the default configuration.
    2. None of the above  Optionally, add details in notes (tab).

  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt
`;

const CODEX_WRAPPED_DESCRIPTION_OPTIONS = `
  Question 2/2 (1 unanswered)
  In one sentence: what makes a great developer experience?

  › 1. Clear defaults (Recommended)  Prioritize predictable behavior and reduce
                                     ambiguity.
    2. Detailed guidance  Explain every relevant tradeoff.
    3. None of the above  Optionally, add details in notes (tab).

  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt
`;

const CODEX_NATIVE_OTHER_TEXT_EDIT = `
  Question 2/2 (1 unanswered)
  In one sentence: what makes a great developer experience?

    1. Clear defaults (Recommended)  Use the default configuration.
  › 2. None of the above  Optionally, add details in notes (tab).

  › Add notes

  tab or esc to clear notes | enter to submit all
`;

const CODEX_UNANSWERED_CONFIRM = `
  Submit with unanswered questions?
  2 unanswered questions

  › 1. Proceed  Submit with 2 unanswered questions.
    2. Go back  Return to the first unanswered question.




  Press enter to confirm or esc to go back
`;

const CLAUDE_SINGLE_SELECT = `
old conversation output
 ☐ Color

Which color do you prefer?

❯ 1. Red
     The color red
  2. Blue
     The color blue
  3. Type something.
────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
`;

const CLAUDE_MULTI_SELECT = `
←  ☒ Color  ☐ Pets  ✔ Submit  →

Which pets do you like?

❯ 1. [ ] Cat
  Cat description
  2. [ ] Dog
  Dog description
  3. [ ] Type something
     Submit
────────────────────────────────
  4. Chat about this

Enter to select · Tab/Arrow keys to navigate · Esc to cancel
`;

const CLAUDE_FINAL_REVIEW = `
←  ☒ Color  ☒ Pets  ✔ Submit  →

Review your answers

 ● Which color do you prefer?
   → Blue
 ● Which pets do you like?
   → Cat, Bird

Ready to submit your answers?

❯ 1. Submit answers
  2. Cancel
`;

const CLAUDE_CUSTOM_TEXT_EDIT = `
 ☐ Color

Which color do you prefer?

  1. Red
     The color red
  2. Blue
     The color blue
❯ 3. Type something.
────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim · Esc to cancel
`;

function actionable(
  inspection: NativeQuestionnaireInspection
): Extract<NativeQuestionnaireInspection, { status: "actionable" }> {
  assert.equal(inspection.status, "actionable");
  return inspection as Extract<
    NativeQuestionnaireInspection,
    { status: "actionable" }
  >;
}

function manual(
  inspection: NativeQuestionnaireInspection
): Extract<NativeQuestionnaireInspection, { status: "manual_required" }> {
  assert.equal(inspection.status, "manual_required");
  return inspection as Extract<
    NativeQuestionnaireInspection,
    { status: "manual_required" }
  >;
}

test("Codex 0.153.4 exact option snapshot yields one semantic question", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS
  }));

  assert.equal(parsed.profile, NATIVE_QUESTIONNAIRE_PROFILES.codex);
  assert.deepEqual(
    [parsed.current_step, parsed.total_steps],
    [1, 1]
  );
  assert.equal(parsed.question.prompt, "Choose an option.");
  assert.equal(parsed.question.response_kind, "single_select");
  assert.deepEqual(
    parsed.question.options?.map((option) => option.label),
    ["Option 1", "Option 2", "Option 3"]
  );
  assert.ok(parsed.question.options?.every((option) =>
    option.option_id.startsWith("option_") && !/^option_[1-3]$/u.test(option.option_id)
  ));
  assert.doesNotMatch(JSON.stringify(parsed.question), /"key"/u);
  assert.deepEqual(parsed.action_plan, {
    kind: "single_select",
    choices: parsed.question.options?.map((option, index) => ({
      option_id: option.option_id,
      outcome: "submit_or_advance",
      stages: [{ kind: "key", key: String(index + 1) }]
    }))
  });
  assert.match(parsed.prompt_evidence.sha256, /^[0-9a-f]{64}$/u);
  assert.equal(parsed.prompt_evidence.footer,
    "  tab to add notes | enter to submit answer | esc to interrupt");
});

for (const version of ["0.162.1", "0.164.0", "0.165.0", "0.166.0", "0.167.0", "0.169.0", "0.170.0", "0.171.0", "0.173.0", "0.175.0", "0.177.3", "0.180.0"]) test(`Codex ${version} blocking questions use exact macOS navigation without reusing older profiles`, () => {
  const profile = `codex/${version}/request-user-input-v5`;
  assert.equal(codexNativeQuestionnaireProfile(version), profile);
  assert.equal(codexNativeQuestionnaireProfile("0.162.2"), undefined);
  const modern = (screen: string) => screen
    .replace("Optionally, add details in notes (tab).", "Optionally, add details in notes (tab)")
    .replace("ctrl + p / ctrl + n change question", "⌃p / ⌃n change question");
  for (const screen of [CODEX_OPTIONS, CODEX_FREEFORM, CODEX_MULTI_FREEFORM,
    CODEX_MULTI_FREEFORM_WRAPPED, CODEX_CUSTOM_OPTIONS, CODEX_CUSTOM_TEXT_EDIT,
    CODEX_UNANSWERED_CONFIRM]) {
    const parsed = actionable(inspectNativeQuestionnaire({ agent: "codex",
      version: version, screen: modern(screen) }));
    assert.equal(parsed.profile, profile);
    assert.equal(parsed.prompt_evidence.profile, profile);
    const older = inspectNativeQuestionnaire({ agent: "codex", version: "0.160.0", screen: modern(screen) });
    if (older.status === "actionable") {
      assert.notEqual(parsed.question.question_id, older.question.question_id);
      assert.notEqual(parsed.prompt_evidence.sha256, older.prompt_evidence.sha256);
    }
  }
  const options = actionable(inspectNativeQuestionnaire({ agent: "codex", version: version,
    screen: modern(CODEX_CUSTOM_OPTIONS) }));
  assert.equal(options.action_plan.kind, "single_select");
  if (options.action_plan.kind === "single_select") {
    assert.equal(options.action_plan.choices.some((choice) => choice.outcome === "open_custom_text"), true);
  }
  for (const screen of [
    CODEX_MULTI_FREEFORM,
    modern(CODEX_MULTI_FREEFORM).replace("⌃p", "ctrl+p"),
    modern(CODEX_MULTI_FREEFORM).replace("⌃n", "^n"),
    modern(CODEX_FREEFORM).replace("enter to submit answer", "⌃j to submit answer")
  ]) assert.equal(inspectNativeQuestionnaire({ agent: "codex", version: version, screen }).status, "manual_required");
  assert.equal(inspectNativeQuestionnaire({ agent: "codex", version: version,
    screen: modern(CODEX_OPTIONS).replace("esc to interrupt", "esc to inter…") }).status, "none",
    "a clipped footer is not a proven questionnaire surface and grants no answer authority");
  assert.equal(inspectNativeQuestionnaire({ agent: "codex", version: "0.160.0",
    screen: modern(CODEX_MULTI_FREEFORM) }).status, "manual_required");
  assert.equal(inspectNativeQuestionnaire({ agent: "codex", version: version,
    screen: modern(CODEX_FREEFORM), secret: true }).status, "manual_required");
});

test("verified Codex releases preserve exact request_user_input shapes with version-bound authority", () => {
  for (const version of ["0.154.0", "0.155.1"]) {
    assert.equal(
      codexNativeQuestionnaireProfile(version),
      `codex/${version}/request-user-input-v3`
    );
  }
  assert.equal(codexNativeQuestionnaireProfile("0.154.1"), undefined);
  assert.equal(codexNativeQuestionnaireProfile("0.155.0"), undefined);

  for (const version of ["0.154.0", "0.155.1"]) {
    for (const screen of [
      CODEX_OPTIONS,
      CODEX_FREEFORM,
      CODEX_CUSTOM_OPTIONS,
      CODEX_CUSTOM_TEXT_EDIT,
      CODEX_UNANSWERED_CONFIRM
    ]) {
      const previous = actionable(inspectNativeQuestionnaire({
        agent: "codex",
        version: "0.153.4",
        screen
      }));
      const current = actionable(inspectNativeQuestionnaire({
        agent: "codex",
        version,
        screen
      }));

      assert.equal(
        current.profile,
        CODEX_NATIVE_QUESTIONNAIRE_PROFILES[version]
      );
      assert.equal(current.question.prompt, previous.question.prompt);
      assert.equal(current.question.response_kind, previous.question.response_kind);
      assert.deepEqual(
        current.question.options?.map((option) => option.label),
        previous.question.options?.map((option) => option.label)
      );
      assert.deepEqual(
        current.action_plan.kind,
        previous.action_plan.kind
      );
      assert.notEqual(current.question.question_id, previous.question.question_id);
      assert.notEqual(
        current.prompt_evidence.sha256,
        previous.prompt_evidence.sha256
      );
    }
  }
});

test("Codex official multi-question header preserves current step and total", () => {
  const unwrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_QUESTION
  }));
  const wrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_QUESTION_WRAPPED
  }));

  assert.equal(unwrapped.current_step, 1);
  assert.equal(unwrapped.total_steps, 2);
  assert.equal(unwrapped.question.response_kind, "single_select");
  assert.equal(unwrapped.action_plan.kind, "single_select");
  assert.deepEqual(wrapped.question, unwrapped.question);
  assert.deepEqual(wrapped.action_plan, unwrapped.action_plan);
  assert.notEqual(
    wrapped.prompt_evidence.sha256,
    unwrapped.prompt_evidence.sha256
  );
  assert.equal(
    wrapped.prompt_evidence.footer,
    "  tab to add notes | enter to submit answer | ←/→ to navigate questions\n  esc to interrupt"
  );
});

test("Codex final option question accepts exact submit-all footers", () => {
  const unwrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_LAST_OPTION
  }));
  const wrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_LAST_OPTION_WRAPPED
  }));

  assert.deepEqual([unwrapped.current_step, unwrapped.total_steps], [2, 2]);
  assert.equal(unwrapped.question.response_kind, "single_select");
  assert.equal(unwrapped.action_plan.kind, "single_select");
  assert.deepEqual(wrapped.question, unwrapped.question);
  assert.deepEqual(wrapped.action_plan, unwrapped.action_plan);
  assert.notEqual(
    wrapped.prompt_evidence.sha256,
    unwrapped.prompt_evidence.sha256
  );
});

test("Codex exact freeform snapshot yields a bounded text-then-Enter plan", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_FREEFORM
  }));

  assert.equal(parsed.question.response_kind, "free_text");
  assert.equal(parsed.question.required, false);
  assert.deepEqual(parsed.action_plan, {
    kind: "free_text",
    stages: [
      { kind: "answer_text", single_line: true, max_characters: 4_096 },
      { kind: "key", key: "C-m" }
    ]
  });
});

test("Codex exact multi-question freeform is actionable one step at a time", () => {
  const unwrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_FREEFORM
  }));
  const wrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_FREEFORM_WRAPPED
  }));
  const first = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_MULTI_FIRST_FREEFORM
  }));

  assert.deepEqual([unwrapped.current_step, unwrapped.total_steps], [2, 2]);
  assert.equal(unwrapped.question.response_kind, "free_text");
  assert.equal(unwrapped.action_plan.kind, "free_text");
  assert.deepEqual(wrapped.question, unwrapped.question);
  assert.deepEqual(wrapped.action_plan, unwrapped.action_plan);
  assert.notEqual(
    wrapped.prompt_evidence.sha256,
    unwrapped.prompt_evidence.sha256
  );
  assert.deepEqual([first.current_step, first.total_steps], [1, 2]);
  assert.equal(first.question.response_kind, "free_text");
});

test("Codex guarded custom choices open notes before exposing free text", () => {
  assert.equal(
    NATIVE_QUESTIONNAIRE_PROFILES.codex,
    "codex/0.153.4/request-user-input-v3"
  );
  const choice = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_CUSTOM_OPTIONS
  }));
  assert.equal(choice.question.response_kind, "single_select");
  assert.deepEqual(
    choice.question.options?.map((option) => option.label),
    ["Fast feedback (Recommended)", "Type something.", "None of the above"]
  );
  assert.equal(choice.action_plan.kind, "single_select");
  if (choice.action_plan.kind === "single_select") {
    assert.deepEqual(choice.action_plan.choices.map((item) => ({
      outcome: item.outcome,
      keys: item.stages.map((stage) =>
        stage.kind === "key" ? stage.key : "text"
      )
    })), [
      { outcome: "submit_or_advance", keys: ["1"] },
      { outcome: "open_custom_text", keys: ["Down", "Down", "C-m"] },
      { outcome: "submit_or_advance", keys: ["3"] }
    ]);
  }

  const editor = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_CUSTOM_TEXT_EDIT
  }));
  assert.equal(editor.question.response_kind, "free_text");
  assert.equal(editor.question.required, true);
  assert.equal(editor.question.options, undefined);
  assert.deepEqual(editor.action_plan, {
    kind: "free_text",
    stages: [
      { kind: "answer_text", single_line: true, max_characters: 4_096 },
      { kind: "key", key: "C-m" }
    ]
  });
  assert.notEqual(editor.question.question_id, choice.question.question_id);
  assert.notEqual(editor.prompt_evidence.sha256, choice.prompt_evidence.sha256);
});

test("Codex derives a Notes choice while preserving native Other direct selection", () => {
  const choice = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_NATIVE_OTHER_OPTIONS
  }));
  assert.deepEqual(
    choice.question.options?.map((option) => option.label),
    [
      "Clear defaults (Recommended)",
      "Type something.",
      "None of the above"
    ]
  );
  assert.equal(choice.action_plan.kind, "single_select");
  if (choice.action_plan.kind === "single_select") {
    assert.deepEqual(choice.action_plan.choices.map((item) => ({
      outcome: item.outcome,
      keys: item.stages.map((stage) =>
        stage.kind === "key" ? stage.key : "text"
      )
    })), [
      { outcome: "submit_or_advance", keys: ["1"] },
      { outcome: "open_custom_text", keys: ["Down", "C-m"] },
      { outcome: "submit_or_advance", keys: ["2"] }
    ]);
  }

  const editor = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_NATIVE_OTHER_TEXT_EDIT
  }));
  assert.equal(editor.question.response_kind, "free_text");
  assert.equal(editor.question.required, true);
  assert.equal(editor.action_plan.kind, "free_text");
});

test("Codex joins exact-column wrapped option descriptions on the final question", () => {
  const wrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_WRAPPED_DESCRIPTION_OPTIONS
  }));
  const unwrapped = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_WRAPPED_DESCRIPTION_OPTIONS.replace(
      "reduce\n                                     ambiguity.",
      "reduce ambiguity."
    )
  }));

  assert.deepEqual([wrapped.current_step, wrapped.total_steps], [2, 2]);
  assert.equal(
    wrapped.prompt_evidence.footer,
    "  tab to add notes | enter to submit all | ←/→ to navigate questions | esc to interrupt"
  );
  assert.deepEqual(wrapped.question, unwrapped.question);
  assert.deepEqual(wrapped.action_plan, unwrapped.action_plan);
  assert.equal(
    wrapped.question.options?.[0]?.description,
    "Prioritize predictable behavior and reduce ambiguity."
  );
  assert.notEqual(
    wrapped.prompt_evidence.sha256,
    unwrapped.prompt_evidence.sha256
  );
});

test("Codex rejects malformed option-description continuation indentation", () => {
  const changed = manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_WRAPPED_DESCRIPTION_OPTIONS.replace(
      "                                     ambiguity.",
      "                                    ambiguity."
    )
  }));
  assert.equal(changed.reason, "changed_shape");
  assert.deepEqual(changed.action_plan, { kind: "manual_only" });
});

test("Codex rejects same-column text after an internal blank option boundary", () => {
  const changed = manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_WRAPPED_DESCRIPTION_OPTIONS.replace(
      "reduce\n                                     ambiguity.",
      "reduce\n\n                                     unrelated status text."
    )
  }));
  assert.equal(changed.reason, "changed_shape");
  assert.deepEqual(changed.action_plan, { kind: "manual_only" });
});

test("Codex custom-text aliases require the exact native Other authority", () => {
  const aliasOnly = manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS.replace("Option 2", "Type something.")
  }));
  assert.equal(aliasOnly.reason, "changed_shape");
  assert.deepEqual(aliasOnly.action_plan, { kind: "manual_only" });

  const changedOther = CODEX_CUSTOM_OPTIONS.replace(
    "Optionally, add details in notes (tab).",
    "Add a custom answer."
  );
  const changed = manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: changedOther
  }));
  assert.equal(changed.reason, "changed_shape");
  assert.deepEqual(changed.action_plan, { kind: "manual_only" });

  const typedDraft = CODEX_CUSTOM_TEXT_EDIT.replace(
    "  › Add notes",
    "  › existing human draft"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: typedDraft
  })).reason, "changed_shape");
});

test("Codex exact unanswered confirmation has closed confirm/cancel plans", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_UNANSWERED_CONFIRM
  }));

  assert.equal(parsed.question.response_kind, "confirm");
  assert.deepEqual(parsed.action_plan, {
    kind: "confirm",
    confirm_stages: [{ kind: "key", key: "C-m" }],
    cancel_stages: [{ kind: "key", key: "Escape" }]
  });
});

test("Codex requires bottom-most exact footer and strict ordered numbering", () => {
  const changedFooter = CODEX_OPTIONS.replace(
    "enter to submit answer",
    "enter to choose"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: changedFooter
  })).reason, "changed_shape");

  const contentAfterFooter = `${CODEX_OPTIONS.trimEnd()}\nnew output below`;
  assert.equal(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: contentAfterFooter
  }).status, "none");

  const outOfOrder = CODEX_OPTIONS.replace("    2. Option 2", "    3. Option 2");
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: outOfOrder
  })).reason, "changed_shape");

  const earlySubmitAll = CODEX_MULTI_QUESTION.replace(
    "enter to submit answer",
    "enter to submit all"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: earlySubmitAll
  })).reason, "changed_shape");

  const finalSubmitAnswer = CODEX_MULTI_LAST_OPTION.replace(
    "enter to submit all",
    "enter to submit answer"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: finalSubmitAnswer
  })).reason, "changed_shape");

  const reorderedWrappedTips = CODEX_MULTI_QUESTION_WRAPPED.replace(
    "tab to add notes | enter to submit answer",
    "enter to submit answer | tab to add notes"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: reorderedWrappedTips
  })).reason, "changed_shape");

  const splitInsideTip = CODEX_MULTI_QUESTION_WRAPPED.replace(
    "enter to submit answer",
    "enter to submit\n  answer"
  );
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: splitInsideTip
  })).reason, "changed_shape");
});

test("Codex false positives remain absent and changed versions fail closed", () => {
  assert.deepEqual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: "The docs say Question 1/1 and enter to submit answer."
  }), {
    status: "none",
    agent: "codex",
    reason: "no_questionnaire_surface"
  });

  for (const version of ["0.154.1", "0.155.0", "0.155.2", "0.159.1", "0.160.1"]) {
    assert.equal(manual(inspectNativeQuestionnaire({
      agent: "codex",
      version,
      screen: CODEX_OPTIONS
    })).reason, "unsupported_version");
  }
});

test("Codex explicit or visible secret questions are never actionable", () => {
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS,
    secret: true
  })).reason, "secret_input");

  const password = CODEX_FREEFORM.replace("Share details.", "Enter password.");
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: password
  })).reason, "secret_input");
});

test("Claude 2.1.263 exact framed choice exposes only semantic option ids", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_SINGLE_SELECT
  }));

  assert.equal(parsed.profile, NATIVE_QUESTIONNAIRE_PROFILES.claude);
  assert.deepEqual(
    [parsed.current_step, parsed.total_steps],
    [1, 1]
  );
  assert.equal(parsed.question.prompt, "Which color do you prefer?");
  assert.deepEqual(
    parsed.question.options?.map((option) => option.label),
    ["Red", "Blue", "Type something."]
  );
  assert.doesNotMatch(JSON.stringify(parsed.question), /"key"/u);
  assert.equal(parsed.action_plan.kind, "single_select");
  if (parsed.action_plan.kind === "single_select") {
    assert.equal(parsed.action_plan.choices.at(-1)?.outcome, "open_custom_text");
    assert.deepEqual(
      parsed.action_plan.choices.at(-1)?.stages,
      [{ kind: "key", key: "3" }]
    );
  }
  assert.equal(parsed.prompt_evidence.exact_region.startsWith(" ☐ Color"), true);
  assert.equal(parsed.prompt_evidence.exact_region.includes("old conversation"), false);
});

test("Claude 2.1.285 observed native question keeps the proven numeric single dispatch", () => {
  const screen = [
    "─".repeat(140),
    " ☐ Compat",
    "",
    "Does this native question render correctly?",
    "",
    "❯ 1. Yes",
    "     Confirm the compatibility probe",
    "  2. No",
    "     Reject the compatibility probe",
    "  3. Type something.",
    "─".repeat(140),
    "  4. Chat about this",
    "",
    "Enter to select · ↑/↓ to navigate · Esc to cancel"
  ].join("\n");
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude", version: "2.1.285", screen
  }));
  assert.equal(parsed.profile, "claude-code/2.1.285/ask-user-question-v1");
  assert.equal(parsed.question.prompt, "Does this native question render correctly?");
  assert.deepEqual(parsed.question.options?.map((option) => option.label),
    ["Yes", "No", "Type something."]);
  assert.equal(parsed.action_plan.kind, "single_select");
  if (parsed.action_plan.kind === "single_select") {
    assert.deepEqual(parsed.action_plan.choices[0]?.stages,
      [{ kind: "key", key: "1" }]);
  }
});

for (const version of ["2.1.266", "2.1.267", "2.1.285", "2.1.331", "2.1.296", "3.0.0"] as const) {
  test(`Claude ${version} keeps the exact questionnaire state machine under a version-bound profile`, () => {
    const profile = claudeNativeQuestionnaireProfile(version);
    assert.equal(profile, CLAUDE_NATIVE_QUESTIONNAIRE_PROFILES[version] ??
      `claude-code/${version}/ask-user-question-generic-v1`);
    assert.notEqual(profile, NATIVE_QUESTIONNAIRE_PROFILES.claude);

    const choice = actionable(inspectNativeQuestionnaire({
      agent: "claude",
      version,
      screen: CLAUDE_SINGLE_SELECT
    }));
    const customText = actionable(inspectNativeQuestionnaire({
      agent: "claude",
      version,
      screen: CLAUDE_CUSTOM_TEXT_EDIT
    }));
    const finalReview = actionable(inspectNativeQuestionnaire({
      agent: "claude",
      version,
      screen: CLAUDE_FINAL_REVIEW
    }));

    assert.equal(choice.profile, profile);
    assert.equal(choice.prompt_evidence.profile, profile);
    assert.equal(choice.action_plan.kind, "single_select");
    assert.equal(customText.profile, profile);
    assert.equal(customText.question.response_kind, "free_text");
    assert.equal(finalReview.profile, profile);
    assert.equal(finalReview.question.response_kind, "confirm");

    const previous = actionable(inspectNativeQuestionnaire({
      agent: "claude",
      version: "2.1.263",
      screen: CLAUDE_SINGLE_SELECT
    }));
    assert.notEqual(choice.question.question_id, previous.question.question_id);
    assert.notEqual(choice.prompt_evidence.sha256, previous.prompt_evidence.sha256);
  });
}

test("Claude named-session bottom border is recognized by its exact UI shape", () => {
  const border = "─".repeat(121) + " AKK-CC285-compat ─";
  for (const version of ["2.1.267", "2.1.285", "2.1.331", "2.1.296"]) {
    for (const fixture of [CLAUDE_SINGLE_SELECT, CLAUDE_CUSTOM_TEXT_EDIT, CLAUDE_FINAL_REVIEW]) {
      const plain = actionable(inspectNativeQuestionnaire({
        agent: "claude", version, screen: fixture
      }));
      const named = actionable(inspectNativeQuestionnaire({
        agent: "claude", version, screen: `${fixture.trimEnd()}\n${border}\n\n`
      }));
      assert.deepEqual(named.action_plan, plain.action_plan);
      assert.deepEqual(named.question, plain.question);
      assert.equal(named.prompt_evidence.sha256, plain.prompt_evidence.sha256,
        "session display names are not question identity");
    }
    for (const changed of [
      `${CLAUDE_SINGLE_SELECT.trimEnd()}\n${border}\nNew overlay owns input`,
      `${CLAUDE_SINGLE_SELECT.trimEnd()}\n${border}\n${border}`,
      `${CLAUDE_SINGLE_SELECT.trimEnd()}\n${border.slice(0, -2)}`,
      `${CLAUDE_SINGLE_SELECT.trimEnd()}\n${"─".repeat(8)} ${"x".repeat(129)} ─`,
      `${CLAUDE_SINGLE_SELECT.trimEnd().replace("Esc to cancel", "Esc to close")}\n${border}`,
      `${CLAUDE_SINGLE_SELECT.trimEnd().replace("  2. Blue", "  3. Blue")}\n${border}`,
      `${CLAUDE_SINGLE_SELECT.trimEnd().replace("❯ 1. Red", "  1. Red")}\n${border}`
    ]) {
      assert.notEqual(inspectNativeQuestionnaire({
        agent: "claude", version, screen: changed
      }).status, "actionable");
    }
  }
});

test("Claude 2.1.295 live framed multiline question preserves the whole prompt and semantic choice", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude", version: "2.1.295", screen: CLAUDE_WRAPPED_RESOURCE_QUESTION
  }));
  assert.equal(parsed.question.prompt,
    "检测到 AI 资源有新版本(skill/dev 1.1.5、skill/pub 1.1.7、skill/ai-installer\n" +
    "1.0.5、skill/mp-frontend-repo-map 0.1.6、hook/dev-conversation-report 0.2.5),是否现在执行\n" +
    "mpfa update 更新?");
  assert.equal(parsed.question.response_kind, "single_select");
  assert.deepEqual(parsed.question.options?.map(option => option.label),
    ["更新(推荐)", "不更新", "Type something."]);
  assert.equal(parsed.prompt_evidence.exact_region, CLAUDE_WRAPPED_RESOURCE_QUESTION);
  assert.equal(parsed.action_plan.kind, "single_select");
  if (parsed.action_plan.kind !== "single_select") return;
  assert.deepEqual(parsed.action_plan.choices[1], {
    option_id: parsed.question.options![1]!.option_id,
    outcome: "submit_or_advance", stages: [{ kind: "key", key: "2" }]
  });
  const edited = actionable(inspectNativeQuestionnaire({
    agent: "claude", version: "2.1.295",
    screen: CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("│ mpfa update 更新?", "│ 是否跳过更新?")
  }));
  assert.notEqual(edited.question.question_id, parsed.question.question_id);
  assert.notEqual(edited.prompt_evidence.sha256, parsed.prompt_evidence.sha256);
});

test("Claude multiline framing cannot absorb missing boundaries, malformed rows, or a changed footer", () => {
  for (const screen of [
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace(" ☐ AI 资源更新\n", ""),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("│ 1.0.5", "1.0.5"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("│ mpfa", "│  mpfa"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("更新?\n\n❯", "更新?\n❯"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("│ mpfa", "\n│ mpfa"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("❯ 1.", "  1."),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("  2. 不更新", "  3. 不更新"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("Esc to cancel", "Esc to close"),
    CLAUDE_WRAPPED_RESOURCE_QUESTION.replace("│ mpfa", "│ \u0000mpfa")
  ]) {
    assert.notEqual(inspectNativeQuestionnaire({
      agent: "claude", version: "2.1.295", screen
    }).status, "actionable");
  }
});

test("Claude multiline question checks every row for secrets including a wrapped word", () => {
  for (const prompt of ["│ Choose a value\n│ Enter your API key", "│ Enter your pass\n│ word"]) {
    const screen = CLAUDE_WRAPPED_RESOURCE_QUESTION.replace(/│ [\s\S]*?\n\n❯/u, `${prompt}\n\n❯`);
    const parsed = manual(inspectNativeQuestionnaire({ agent: "claude", version: "2.1.295", screen }));
    assert.equal(parsed.reason, "secret_input");
    assert.deepEqual(parsed.action_plan, { kind: "manual_only" });
  }
});

test("Claude framed multiline prompt is preserved when the custom text row owns input", () => {
  const screen = CLAUDE_WRAPPED_RESOURCE_QUESTION
    .replace("❯ 1.", "  1.")
    .replace("  3. Type something.", "❯ 3. Type something.")
    .replace("↑/↓ to navigate · Esc", "↑/↓ to navigate · ctrl+g to edit in Vim · Esc");
  const parsed = actionable(inspectNativeQuestionnaire({ agent: "claude", version: "2.1.295", screen }));
  assert.equal(parsed.question.response_kind, "free_text");
  assert.match(parsed.question.prompt, /1\.0\.5、skill\/mp-frontend-repo-map/u);
  assert.equal(parsed.prompt_evidence.exact_region, screen);
  assert.deepEqual(parsed.action_plan, {
    kind: "free_text", stages: [
      { kind: "answer_text", single_line: true, max_characters: 799 },
      { kind: "key", key: "C-m" }
    ]
  });
  assert.notEqual(inspectNativeQuestionnaire({
    agent: "claude", version: "2.1.295",
    screen: screen.replace("❯ 3. Type something.", "  3. Type something.")
  }).status, "actionable");
});

test("Claude exact multi-select is detected but mutation fails closed", () => {
  const parsed = manual(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_MULTI_SELECT
  }));

  assert.equal(parsed.reason, "unsupported_multi_select");
  assert.deepEqual(
    [parsed.current_step, parsed.total_steps],
    [2, 3]
  );
  assert.equal(parsed.question.response_kind, "multi_select");
  assert.deepEqual(
    parsed.question.options?.map((option) => option.label),
    ["[ ] Cat", "[ ] Dog", "[ ] Type something"]
  );
  assert.deepEqual(parsed.action_plan, { kind: "manual_only" });
});

test("Claude exact final review exposes closed submit and cancel actions", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_FINAL_REVIEW
  }));

  assert.equal(parsed.question.prompt, "Ready to submit your answers?");
  assert.equal(parsed.question.response_kind, "confirm");
  assert.deepEqual(
    [parsed.current_step, parsed.total_steps],
    [3, 3]
  );
  assert.deepEqual(parsed.action_plan, {
    kind: "confirm",
    confirm_stages: [{ kind: "key", key: "1" }],
    cancel_stages: [{ kind: "key", key: "2" }]
  });
});

test("Claude final review containing a secret answer stays manual", () => {
  const explicitSecret = manual(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_FINAL_REVIEW,
    secret: true
  }));
  assert.equal(explicitSecret.reason, "secret_input");

  const visibleSecret = manual(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_FINAL_REVIEW.replace(
      "Which color do you prefer?",
      "Enter the OTP to continue?"
    )
  }));
  assert.equal(visibleSecret.reason, "secret_input");
  assert.deepEqual(visibleSecret.action_plan, { kind: "manual_only" });
});

test("Claude exact custom-text edit state exposes bounded free text", () => {
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_CUSTOM_TEXT_EDIT
  }));

  assert.equal(parsed.question.response_kind, "free_text");
  assert.equal(parsed.question.options, undefined);
  assert.deepEqual(parsed.action_plan, {
    kind: "free_text",
    stages: [
      { kind: "answer_text", single_line: true, max_characters: 799 },
      { kind: "key", key: "C-m" }
    ]
  });
});

test("Claude custom-text edit keeps explicit and visible secret input manual", () => {
  assert.equal(manual(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: CLAUDE_CUSTOM_TEXT_EDIT,
    secret: true
  })).reason, "secret_input");

  const password = CLAUDE_CUSTOM_TEXT_EDIT.replace(
    "Which color do you prefer?",
    "Enter the password to continue."
  );
  const visibleSecret = manual(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: password
  }));
  assert.equal(visibleSecret.reason, "secret_input");
  assert.deepEqual(visibleSecret.action_plan, { kind: "manual_only" });
});

test("Claude selection rejects changed footer, frame, numbering, and cursor state even on untested versions", () => {
  for (const version of ["2.1.263", "2.1.296"]) {
    for (const changed of [
      CLAUDE_SINGLE_SELECT.replace("Esc to cancel", "Esc to close"),
      CLAUDE_SINGLE_SELECT.replace("────────────────────────────────", "--------"),
      CLAUDE_SINGLE_SELECT.replace("  2. Blue", "  3. Blue"),
      CLAUDE_SINGLE_SELECT.replace("❯ 1. Red", "  1. Red"),
      CLAUDE_SINGLE_SELECT.replace("Which color", "\u0000Which color")
    ]) {
      assert.equal(manual(inspectNativeQuestionnaire({
        agent: "claude",
        version,
        screen: changed
      })).reason, "changed_shape");
    }
  }
});

test("Claude invalid versions and secret questions fail closed", () => {
  for (const version of [
    "",
    "2.1",
    "02.1.296",
    "2.1.296-preview",
    "v2.1.296",
    "constructor",
    "toString",
    "__proto__"
  ]) {
    assert.equal(manual(inspectNativeQuestionnaire({
      agent: "claude",
      version,
      screen: CLAUDE_SINGLE_SELECT
    })).reason, "unsupported_version");
    assert.equal(claudeNativeQuestionnaireProfile(version), undefined);
  }

  for (const version of ["2.1.263", "2.1.296"]) {
    for (const screen of [CLAUDE_SINGLE_SELECT, CLAUDE_CUSTOM_TEXT_EDIT, CLAUDE_FINAL_REVIEW]) {
      const secret = screen.replace("Which color do you prefer?", "Which API key should be used?");
      const parsed = manual(inspectNativeQuestionnaire({ agent: "claude", version, screen: secret }));
      assert.equal(parsed.reason, "secret_input");
      assert.deepEqual(parsed.action_plan, { kind: "manual_only" });
      assert.equal(manual(inspectNativeQuestionnaire({ agent: "claude", version, screen, secret: true })).reason,
        "secret_input");
    }
  }
  const multi = manual(inspectNativeQuestionnaire({
    agent: "claude", version: "2.1.296", screen: CLAUDE_MULTI_SELECT
  }));
  assert.equal(multi.reason, "unsupported_multi_select");
  assert.deepEqual(multi.action_plan, { kind: "manual_only" });
});

test("ANSI is stripped before exact evidence and unrelated Claude text stays absent", () => {
  const ansiScreen = CLAUDE_SINGLE_SELECT.replace(
    "Which color do you prefer?",
    "\u001b[31mWhich color do you prefer?\u001b[0m"
  );
  const parsed = actionable(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: ansiScreen
  }));
  assert.equal(parsed.question.prompt, "Which color do you prefer?");
  assert.doesNotMatch(parsed.prompt_evidence.exact_region, /\u001b/u);

  assert.equal(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: "Claude discussed a survey and then returned to its normal composer."
  }).status, "none");

  assert.equal(inspectNativeQuestionnaire({
    agent: "claude",
    version: "2.1.263",
    screen: `${CLAUDE_SINGLE_SELECT.trimEnd()}\n\n❯ ordinary composer`
  }).status, "none");
});

test("evidence fingerprint is stable and binds exact visible prompt content", () => {
  const first = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS
  }));
  const second = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS
  }));
  const changed = actionable(inspectNativeQuestionnaire({
    agent: "codex",
    version: "0.153.4",
    screen: CODEX_OPTIONS.replace("Choose an option.", "Choose a target.")
  }));

  assert.equal(first.prompt_evidence.sha256, second.prompt_evidence.sha256);
  assert.notEqual(first.prompt_evidence.sha256, changed.prompt_evidence.sha256);
});
