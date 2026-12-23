import { createHash } from "node:crypto";
import { isValidClaudeSemanticVersion } from "./claude-lifecycle-compatibility.js";

export const CLAUDE_NATIVE_QUESTIONNAIRE_PROFILES: Readonly<
  Record<string, string>
> = Object.freeze({
  "2.1.263": "claude-code/2.1.263/ask-user-question-v1",
  "2.1.266": "claude-code/2.1.266/ask-user-question-v1",
  "2.1.267": "claude-code/2.1.267/ask-user-question-v1",
  "2.1.285": "claude-code/2.1.285/ask-user-question-v1",
  "2.1.331": "claude-code/2.1.331/ask-user-question-v1"
});

export const CODEX_NATIVE_QUESTIONNAIRE_PROFILES: Readonly<
  Record<string, string>
> = Object.freeze({
  "0.153.4": "codex/0.153.4/request-user-input-v3",
  "0.154.0": "codex/0.154.0/request-user-input-v3",
  "0.155.1": "codex/0.155.1/request-user-input-v3",
  "0.158.0": "codex/0.158.0/request-user-input-v4",
  "0.159.0": "codex/0.159.0/request-user-input-v4",
  "0.159.2": "codex/0.159.2/request-user-input-v4",
  "0.159.3": "codex/0.159.3/request-user-input-v4",
  "0.160.0": "codex/0.160.0/request-user-input-v4",
  "0.162.1": "codex/0.162.1/request-user-input-v5",
  "0.164.0": "codex/0.164.0/request-user-input-v5",
  "0.165.0": "codex/0.165.0/request-user-input-v5",
  "0.166.0": "codex/0.166.0/request-user-input-v5",
  "0.167.0": "codex/0.167.0/request-user-input-v5",
  "0.169.0": "codex/0.169.0/request-user-input-v5",
  "0.170.0": "codex/0.170.0/request-user-input-v5",
  "0.171.0": "codex/0.171.0/request-user-input-v5",
  "0.173.0": "codex/0.173.0/request-user-input-v5",
  "0.175.0": "codex/0.175.0/request-user-input-v5",
  "0.177.3": "codex/0.177.3/request-user-input-v5",
  "0.180.0": "codex/0.180.0/request-user-input-v5"
});

export const NATIVE_QUESTIONNAIRE_PROFILES = Object.freeze({
  // Compatibility export for the original questionnaire profile. New Claude
  // versions resolve through claudeNativeQuestionnaireProfile so their
  // fingerprints and durable interaction ids stay version-bound.
  claude: CLAUDE_NATIVE_QUESTIONNAIRE_PROFILES["2.1.263"],
  codex: CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.153.4"]
} as const);

export function claudeNativeQuestionnaireProfile(
  version: string
): string | undefined {
  if (!isValidClaudeSemanticVersion(version)) return undefined;
  // A known UI shape authorizes its closed action plan. An untested version
  // still gets its own profile so fingerprints cannot cross client upgrades.
  return CLAUDE_NATIVE_QUESTIONNAIRE_PROFILES[version] ??
    `claude-code/${version}/ask-user-question-generic-v1`;
}

export function codexNativeQuestionnaireProfile(
  version: string
): string | undefined {
  return Object.hasOwn(CODEX_NATIVE_QUESTIONNAIRE_PROFILES, version)
    ? CODEX_NATIVE_QUESTIONNAIRE_PROFILES[version]
    : undefined;
}

export type NativeQuestionnaireAgent = "claude" | "codex";
export type NativeQuestionnaireResponseKind =
  | "single_select"
  | "multi_select"
  | "free_text"
  | "confirm";

export type NativeQuestionnaireManualReason =
  | "unsupported_version"
  | "changed_shape"
  | "ambiguous_surface"
  | "secret_input"
  | "unsupported_multi_select"
  | "unproven_custom_text_edit"
  | "unproven_final_confirmation";

export interface NativeQuestionnaireOption {
  readonly option_id: string;
  readonly label: string;
  readonly description?: string;
}

/** Internal-only normalized current question. It deliberately contains no keys. */
export interface NativeQuestionnaireQuestion {
  readonly question_id: string;
  readonly prompt: string;
  readonly response_kind: NativeQuestionnaireResponseKind;
  readonly required: boolean;
  readonly options?: readonly NativeQuestionnaireOption[];
}

export interface NativeQuestionnairePromptEvidence {
  readonly profile: string;
  readonly exact_region: string;
  readonly sha256: string;
  readonly footer?: string;
}

export type NativeQuestionnaireActionStage =
  | {
      readonly kind: "key";
      readonly key: string;
    }
  | {
      readonly kind: "answer_text";
      readonly single_line: true;
      readonly max_characters: number;
    };

export interface NativeQuestionnaireChoiceAction {
  readonly option_id: string;
  readonly outcome: "submit_or_advance" | "open_custom_text";
  readonly stages: readonly NativeQuestionnaireActionStage[];
}

/**
 * Owner-private transport plan. Callers choose semantic ids or booleans; this
 * object never crosses into a public TerminalInteractionProjection.
 */
export type NativeQuestionnaireActionPlan =
  | {
      readonly kind: "single_select";
      readonly choices: readonly NativeQuestionnaireChoiceAction[];
    }
  | {
      readonly kind: "free_text";
      readonly stages: readonly NativeQuestionnaireActionStage[];
    }
  | {
      readonly kind: "confirm";
      readonly confirm_stages: readonly NativeQuestionnaireActionStage[];
      readonly cancel_stages: readonly NativeQuestionnaireActionStage[];
    }
  | {
      readonly kind: "manual_only";
    };

interface NativeQuestionnaireInspectionBase {
  readonly agent: NativeQuestionnaireAgent;
  readonly profile: string;
  readonly current_step: number;
  readonly total_steps: number;
  readonly question: NativeQuestionnaireQuestion;
  readonly prompt_evidence: NativeQuestionnairePromptEvidence;
  readonly action_plan: NativeQuestionnaireActionPlan;
}

export type NativeQuestionnaireInspection =
  | {
      readonly status: "none";
      readonly agent: NativeQuestionnaireAgent;
      readonly reason: "no_questionnaire_surface";
    }
  | (NativeQuestionnaireInspectionBase & {
      readonly status: "actionable";
    })
  | (NativeQuestionnaireInspectionBase & {
      readonly status: "manual_required";
      readonly reason: NativeQuestionnaireManualReason;
    });

export interface InspectNativeQuestionnaireOptions {
  readonly agent: NativeQuestionnaireAgent;
  readonly version: string;
  readonly screen: string;
  /** Durable provider metadata must set this for password/secret questions. */
  readonly secret?: boolean;
}

interface ScreenLines {
  readonly lines: readonly string[];
  readonly hadUnsafeControl: boolean;
}

interface ParsedOptionRow {
  readonly number: number;
  readonly selected: boolean;
  readonly label: string;
  readonly description?: string;
}

interface ClaudeTab {
  readonly complete: boolean;
  readonly label: string;
}

interface ClaudeHeader {
  readonly tabs: readonly ClaudeTab[];
  readonly currentStep: number;
  readonly totalSteps: number;
  readonly finalReview: boolean;
}

interface ClaudeChoiceRegion {
  readonly start: number;
  readonly end: number;
  readonly footer: string;
  readonly header: ClaudeHeader;
  readonly prompt: string;
  readonly options: readonly ParsedOptionRow[];
}

interface CodexHeader {
  readonly currentStep: number;
  readonly totalSteps: number;
}

interface CodexQuestionRegion {
  readonly start: number;
  readonly end: number;
  readonly footer: string;
  readonly header: CodexHeader;
  readonly prompt: string;
  readonly options?: readonly ParsedOptionRow[];
  readonly mode: "options" | "free_text" | "custom_text";
  readonly customTextOption?: ParsedOptionRow;
}

interface CodexProjectedChoice {
  readonly option: NativeQuestionnaireOption;
  readonly action: NativeQuestionnaireChoiceAction;
}

const MAX_CAPTURE_CHARACTERS = 128 * 1024;
const MAX_CAPTURE_LINES = 240;
const MAX_TEXT_ANSWER_CHARACTERS = 4_096;
// Claude collapses bracketed-paste payloads at 800 characters. Until the
// custom-text editor has the same placeholder proof as managed Send, keep a
// semantic response strictly below that boundary.
const MAX_CLAUDE_TEXT_ANSWER_CHARACTERS = 799;
const ANSI_SEQUENCE_PATTERN =
  /[\u001B\u009B](?:(?:\[[0-?]*[ -/]*[@-~])|(?:\][^\u0007\u001B]*(?:\u0007|\u001B\\))|.)/gu;
const UNSAFE_CONTROL_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u;
const SECRET_INPUT_PATTERN = new RegExp([
  "password",
  "passphrase",
  "api[ _-]?key",
  "secret",
  "access[ _-]?token",
  "credential",
  "private[ _-]?key",
  "one[ _-]?time(?:[ _-](?:password|code))?",
  "verification[ _-]?code",
  "recovery[ _-]?code",
  "seed[ _-]?phrase",
  "mnemonic",
  "two[ _-]?factor",
  "auth(?:entication)?[ _-]?code",
  "(?:^|[^A-Za-z0-9])(?:pin|otp|2fa|mfa)(?:[^A-Za-z0-9]|$)",
  "密码",
  "口令",
  "密钥",
  "令牌",
  "验证码",
  "助记词",
  "恢复码"
].join("|"), "iu");
const CLAUDE_SELECTION_FOOTER =
  "Enter to select · Tab/Arrow keys to navigate · Esc to cancel";
const CLAUDE_SINGLE_SELECTION_FOOTER =
  "Enter to select · ↑/↓ to navigate · Esc to cancel";
const CLAUDE_CUSTOM_TEXT_FOOTER =
  "Enter to select · ↑/↓ to navigate · ctrl+g to edit in Vim · Esc to cancel";
const CODEX_ADD_NOTES_TIP = "tab to add notes";
const CODEX_CLEAR_NOTES_TIP = "tab or esc to clear notes";
const CODEX_SUBMIT_ANSWER_TIP = "enter to submit answer";
const CODEX_SUBMIT_ALL_TIP = "enter to submit all";
const CODEX_OPTION_NAVIGATION_TIP = "←/→ to navigate questions";
const CODEX_FREE_TEXT_NAVIGATION_TIP =
  "ctrl + p / ctrl + n change question";
const CODEX_INTERRUPT_TIP = "esc to interrupt";
const CODEX_UNANSWERED_FOOTER =
  "  Press enter to confirm or esc to go back";
const CODEX_NOTES_PLACEHOLDER = "  › Add notes";
const CODEX_CUSTOM_TEXT_LABEL = "Type something.";
const CODEX_OTHER_OPTION_LABEL = "None of the above";
const CODEX_OTHER_OPTION_DESCRIPTION =
  "Optionally, add details in notes (tab).";

export function inspectNativeQuestionnaire(
  options: InspectNativeQuestionnaireOptions
): NativeQuestionnaireInspection {
  const screen = normalizedScreenLines(options.screen);
  return options.agent === "claude"
    ? inspectClaudeQuestionnaire(options, claudeQuestionnaireContentScreen(screen))
    : inspectCodexQuestionnaire(options, screen);
}

function claudeQuestionnaireContentScreen(
  screen: ScreenLines
): ScreenLines {
  // Named Claude sessions append their main Composer border below
  // the questionnaire footer. The display name is decoration, not question
  // identity. Remove exactly that final row only after a complete known footer.
  const footer = screen.lines.at(-2) ?? "";
  if (!/^─{8,} [^\u0000-\u001F\u007F]{1,128} ─+$/u.test(screen.lines.at(-1) ?? "") ||
      ![
        CLAUDE_SELECTION_FOOTER,
        CLAUDE_SINGLE_SELECTION_FOOTER,
        CLAUDE_CUSTOM_TEXT_FOOTER,
        "  2. Cancel"
      ].includes(footer)) {
    return screen;
  }
  return { ...screen, lines: screen.lines.slice(0, -1) };
}

function normalizedScreenLines(screen: string): ScreenLines {
  const tail = screen.length > MAX_CAPTURE_CHARACTERS
    ? screen.slice(-MAX_CAPTURE_CHARACTERS)
    : screen;
  const withoutAnsi = tail
    .replace(ANSI_SEQUENCE_PATTERN, "")
    .replaceAll("\u00a0", " ")
    .replaceAll("\r", "");
  const hadUnsafeControl = UNSAFE_CONTROL_PATTERN.test(withoutAnsi);
  const allLines = withoutAnsi.split("\n").map((line) => line.trimEnd());
  while (allLines.at(-1) === "") {
    allLines.pop();
  }
  return {
    lines: allLines.slice(-MAX_CAPTURE_LINES),
    hadUnsafeControl
  };
}

function fingerprint(profile: string, region: string): string {
  return createHash("sha256")
    .update(`${profile}\0${region}`, "utf8")
    .digest("hex");
}

function promptEvidence(
  profile: string,
  lines: readonly string[],
  start: number,
  end: number,
  footer?: string
): NativeQuestionnairePromptEvidence {
  const exactRegion = lines.slice(start, end + 1).join("\n");
  return {
    profile,
    exact_region: exactRegion,
    sha256: fingerprint(profile, exactRegion),
    ...(footer === undefined ? {} : { footer })
  };
}

function semanticId(prefix: "question" | "option", ...parts: unknown[]): string {
  const digest = createHash("sha256")
    .update(JSON.stringify(parts), "utf8")
    .digest("hex")
    .slice(0, 20);
  return `${prefix}_${digest}`;
}

function hasClaudeQuestionnaireCandidate(lines: readonly string[]): boolean {
  const tail = lines.at(-1) ?? "";
  return tail.includes("Enter to select ·") || tail === "  2. Cancel";
}

function hasCodexQuestionnaireCandidate(lines: readonly string[]): boolean {
  const tail = lines.at(-1) ?? "";
  return tail.includes("esc to interrupt") ||
    lines.slice(-2).some((line) => line.includes(CODEX_CLEAR_NOTES_TIP)) ||
    /^  Press enter to confirm or esc to go back$/u.test(tail);
}

function candidateBounds(
  lines: readonly string[],
  marker: (line: string) => boolean
): { start: number; end: number } {
  let start = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (marker(lines[index] ?? "")) {
      start = index;
      break;
    }
  }
  return {
    start: Math.max(0, start),
    end: Math.max(0, lines.length - 1)
  };
}

function fallbackQuestion(
  agent: NativeQuestionnaireAgent,
  lines: readonly string[],
  bounds: { start: number; end: number }
): NativeQuestionnaireQuestion {
  const prompt = lines.slice(bounds.start, bounds.end + 1)
    .find((line) => line.trim().length > 0)
    ?.trim() ?? "Unrecognized native questionnaire";
  return {
    question_id: semanticId("question", agent, prompt, bounds.start),
    prompt,
    response_kind: "confirm",
    required: true
  };
}

function manualCandidate(
  agent: NativeQuestionnaireAgent,
  profile: string,
  lines: readonly string[],
  bounds: { start: number; end: number },
  reason: NativeQuestionnaireManualReason,
  question?: NativeQuestionnaireQuestion,
  currentStep = 1,
  totalSteps = 1
): NativeQuestionnaireInspection {
  return {
    status: "manual_required",
    reason,
    agent,
    profile,
    current_step: currentStep,
    total_steps: totalSteps,
    question: question ?? fallbackQuestion(agent, lines, bounds),
    prompt_evidence: promptEvidence(
      profile,
      lines,
      bounds.start,
      bounds.end
    ),
    action_plan: { kind: "manual_only" }
  };
}

export function isSecretQuestion(
  explicitSecret: boolean | undefined,
  question: NativeQuestionnaireQuestion
): boolean {
  return explicitSecret === true ||
    SECRET_INPUT_PATTERN.test(question.prompt) ||
    // A terminal wrap must not hide a sensitive word split across prompt rows.
    SECRET_INPUT_PATTERN.test(question.prompt.replaceAll("\n", "")) ||
    question.options?.some((option) =>
      SECRET_INPUT_PATTERN.test(option.label) ||
      (option.description !== undefined &&
        SECRET_INPUT_PATTERN.test(option.description))
    ) === true;
}

function inspectClaudeQuestionnaire(
  options: InspectNativeQuestionnaireOptions,
  screen: ScreenLines
): NativeQuestionnaireInspection {
  if (!hasClaudeQuestionnaireCandidate(screen.lines)) {
    return { status: "none", agent: "claude", reason: "no_questionnaire_surface" };
  }
  const bounds = candidateBounds(
    screen.lines,
    (line) => /^←  [☐☒]/u.test(line) || /^ [☐☒] \S/u.test(line)
  );
  const profile = claudeNativeQuestionnaireProfile(options.version);
  if (!profile) {
    return manualCandidate(
      "claude",
      `claude-code/${options.version}/unsupported-questionnaire`,
      screen.lines,
      bounds,
      "unsupported_version"
    );
  }
  if (screen.hadUnsafeControl) {
    return manualCandidate(
      "claude",
      profile,
      screen.lines,
      bounds,
      "changed_shape"
    );
  }
  const finalReview = parseClaudeFinalReview(screen.lines, profile);
  if (finalReview) {
    return options.secret === true ||
        SECRET_INPUT_PATTERN.test(finalReview.prompt_evidence.exact_region)
      ? {
          ...finalReview,
          status: "manual_required",
          reason: "secret_input",
          action_plan: { kind: "manual_only" }
        }
      : finalReview;
  }
  const customTextEdit = parseClaudeCustomTextEdit(screen.lines, profile);
  if (customTextEdit) {
    return isSecretQuestion(options.secret, customTextEdit.question)
      ? {
          ...customTextEdit,
          status: "manual_required",
          reason: "secret_input",
          action_plan: { kind: "manual_only" }
        }
      : customTextEdit;
  }
  const choiceRegion = parseClaudeChoiceRegion(screen.lines);
  if (!choiceRegion) {
    return manualCandidate(
      "claude",
      profile,
      screen.lines,
      bounds,
      "changed_shape"
    );
  }
  return claudeChoiceInspection(
    choiceRegion,
    screen.lines,
    options.secret,
    profile
  );
}

function parseClaudeHeader(line: string): ClaudeHeader | undefined {
  const single = /^ ☐ (\S.*)$/u.exec(line);
  if (single?.[1] && single[1].trim() === single[1]) {
    return {
      tabs: [{ complete: false, label: single[1] }],
      currentStep: 1,
      totalSteps: 1,
      finalReview: false
    };
  }
  const match = /^←  (.+)  ✔ Submit  →$/u.exec(line);
  if (!match?.[1]) {
    return undefined;
  }
  const inner = match[1];
  const tokenPattern = /([☐☒]) ([^☐☒]+?)(?=  [☐☒] |$)/gu;
  const tabs = [...inner.matchAll(tokenPattern)].map((token) => ({
    complete: token[1] === "☒",
    label: token[2]?.trim() ?? ""
  }));
  if (
    tabs.length < 1 ||
    tabs.some((tab) => tab.label.length === 0) ||
    tabs.map((tab) => `${tab.complete ? "☒" : "☐"} ${tab.label}`).join("  ") !== inner
  ) {
    return undefined;
  }
  const firstIncomplete = tabs.findIndex((tab) => !tab.complete);
  if (
    firstIncomplete >= 0 &&
    tabs.slice(firstIncomplete).some((tab) => tab.complete)
  ) {
    return undefined;
  }
  const totalSteps = tabs.length + 1;
  return {
    tabs,
    currentStep: firstIncomplete < 0 ? totalSteps : firstIncomplete + 1,
    totalSteps,
    finalReview: firstIncomplete < 0
  };
}

function parseClaudeOptionLines(
  lines: readonly string[],
  kind: "single_select" | "multi_select"
): ParsedOptionRow[] | undefined {
  const options: ParsedOptionRow[] = [];
  for (const line of lines) {
    if (line.length === 0) {
      continue;
    }
    const selected = /^❯ ([1-9]\d*)\. (.+)$/u.exec(line);
    const unselected = /^  ([1-9]\d*)\. (.+)$/u.exec(line);
    const row = selected ?? unselected;
    if (row?.[1] && row[2]) {
      options.push({
        number: Number(row[1]),
        selected: Boolean(selected),
        label: row[2]
      });
      continue;
    }
    const description = kind === "multi_select"
      ? /^ {2,5}(\S.*)$/u.exec(line)?.[1]
      : /^ {5}(\S.*)$/u.exec(line)?.[1];
    const previous = options.at(-1);
    if (!description || !previous || previous.description !== undefined) {
      return undefined;
    }
    options[options.length - 1] = { ...previous, description };
  }
  if (
    options.length === 0 ||
    options.some((option, index) => option.number !== index + 1) ||
    options.filter((option) => option.selected).length !== 1
  ) {
    return undefined;
  }
  return options;
}

function lastIndexMatching(
  lines: readonly string[],
  predicate: (line: string) => boolean,
  before = lines.length
): number {
  for (let index = Math.min(before, lines.length) - 1; index >= 0; index -= 1) {
    if (predicate(lines[index] ?? "")) {
      return index;
    }
  }
  return -1;
}

function parseClaudePrompt(
  lines: readonly string[],
  headerIndex: number,
  before: number
): { prompt: string; optionStart: number } | undefined {
  if (headerIndex < 0) return undefined;
  const start = headerIndex + (lines[headerIndex + 1] === "" ? 2 : 1);
  const first = lines[start] ?? "";
  if (!first || first !== first.trim() || start >= before) return undefined;
  if (!first.startsWith("│")) {
    return { prompt: first, optionStart: start + (lines[start + 1] === "" ? 2 : 1) };
  }
  // Observed Claude 2.1.295 multiline question: every row has the same rail,
  // followed by a blank boundary before numbered options. Never consume an
  // unframed continuation or let option text become part of the question.
  const rows: string[] = [];
  let end = start;
  while (end < before && lines[end]?.startsWith("│")) {
    const row = /^│ (\S.*)$/u.exec(lines[end] ?? "");
    if (!row?.[1]) return undefined;
    rows.push(row[1]);
    end += 1;
  }
  if (rows.length === 0 || lines[end] !== "" || end + 1 >= before) return undefined;
  return { prompt: rows.join("\n"), optionStart: end + 1 };
}

function parseClaudeChoiceRegion(
  lines: readonly string[]
): ClaudeChoiceRegion | undefined {
  const end = lines.length - 1;
  const footer = lines[end] ?? "";
  if (
    end < 0 ||
    (footer !== CLAUDE_SELECTION_FOOTER &&
      footer !== CLAUDE_SINGLE_SELECTION_FOOTER)
  ) {
    return undefined;
  }
  const footerGap = lines[end - 1] === "" ? 1 : 0;
  const chatIndex = end - 1 - footerGap;
  const chatMatch = /^  ([1-9]\d*)\. Chat about this$/u.exec(lines[chatIndex] ?? "");
  const separatorIndex = chatIndex - 1;
  if (!chatMatch?.[1] || !/^─{8,}$/u.test(lines[separatorIndex] ?? "")) {
    return undefined;
  }
  const start = lastIndexMatching(lines, (line) => parseClaudeHeader(line) !== undefined, separatorIndex);
  const parsedHeader = start >= 0
    ? parseClaudeHeader(lines[start] ?? "")
    : undefined;
  const parsedPrompt = parseClaudePrompt(lines, start, separatorIndex);
  if (
    !parsedHeader ||
    !parsedPrompt ||
    (parsedHeader.totalSteps === 1) !==
      (footer === CLAUDE_SINGLE_SELECTION_FOOTER)
  ) {
    return undefined;
  }
  const { prompt, optionStart } = parsedPrompt;
  const optionLines = lines.slice(optionStart, separatorIndex);
  const multiSelect = optionLines.some((line) =>
    /^(?:❯ |  )[1-9]\d*\. \[(?: |✔)\] /u.test(line)
  );
  const options = parseClaudeOptionLines(
    optionLines,
    multiSelect ? "multi_select" : "single_select"
  );
  const expectedCustomLabel = multiSelect
    ? "[ ] Type something"
    : "Type something.";
  if (
    !options ||
    Number(chatMatch[1]) !== options.length + 1 ||
    options.at(-1)?.label !== expectedCustomLabel ||
    options.length < 3 ||
    options.length > 5 ||
    options.at(-1)?.number !== options.length
  ) {
    return undefined;
  }
  const header = parsedHeader.finalReview
    ? {
        ...parsedHeader,
        currentStep: parsedHeader.tabs.length,
        finalReview: false
      }
    : parsedHeader;
  return { start, end, footer, header, prompt, options };
}

function normalizedOptions(
  profile: string,
  prompt: string,
  rows: readonly ParsedOptionRow[]
): NativeQuestionnaireOption[] {
  return rows.map((row) => ({
    option_id: semanticId("option", profile, prompt, row.number, row.label),
    label: row.label,
    ...(row.description === undefined ? {} : { description: row.description })
  }));
}

function claudeChoiceInspection(
  region: ClaudeChoiceRegion,
  lines: readonly string[],
  explicitSecret: boolean | undefined,
  profile: string
): NativeQuestionnaireInspection {
  const multiSelect = region.options.every((option) =>
    /^\[(?: |\u2714)\] /u.test(option.label)
  );
  const mixedKinds = !multiSelect && region.options.some((option) => /^\[[^\]]*\] /u.test(option.label));
  const options = normalizedOptions(
    profile,
    region.prompt,
    region.options
  );
  const question: NativeQuestionnaireQuestion = {
    question_id: semanticId(
      "question",
      profile,
      region.prompt,
      region.header.currentStep
    ),
    prompt: region.prompt,
    response_kind: multiSelect ? "multi_select" : "single_select",
    required: true,
    options
  };
  const evidence = promptEvidence(
    profile,
    lines,
    region.start,
    region.end,
    region.footer
  );
  const base = {
    agent: "claude" as const,
    profile,
    current_step: region.header.currentStep,
    total_steps: region.header.totalSteps,
    question,
    prompt_evidence: evidence
  };
  if (mixedKinds) {
    return { ...base, status: "manual_required", reason: "changed_shape", action_plan: { kind: "manual_only" } };
  }
  if (isSecretQuestion(explicitSecret, question)) {
    return { ...base, status: "manual_required", reason: "secret_input", action_plan: { kind: "manual_only" } };
  }
  if (multiSelect) {
    return { ...base, status: "manual_required", reason: "unsupported_multi_select", action_plan: { kind: "manual_only" } };
  }
  if (!region.options[0]?.selected) {
    return { ...base, status: "manual_required", reason: "ambiguous_surface", action_plan: { kind: "manual_only" } };
  }
  return {
    ...base,
    status: "actionable",
    action_plan: {
      kind: "single_select",
      choices: options.map((option, index) => ({
        option_id: option.option_id,
        outcome: index === options.length - 1
          ? "open_custom_text" as const
          : "submit_or_advance" as const,
        stages: [{ kind: "key" as const, key: String(index + 1) }]
      }))
    }
  };
}

function parseClaudeFinalReview(
  lines: readonly string[],
  profile: string
): Extract<NativeQuestionnaireInspection, { status: "actionable" }> | undefined {
  const readyIndex = lastIndexMatching(
    lines,
    (line) => line === "Ready to submit your answers?"
  );
  const afterReady = lines.slice(readyIndex + 1).filter((line) => line !== "");
  if (
    readyIndex < 2 ||
    afterReady.length !== 2 ||
    afterReady[0] !== "❯ 1. Submit answers" ||
    afterReady[1] !== "  2. Cancel"
  ) {
    return undefined;
  }
  const start = lastIndexMatching(lines, (line) => parseClaudeHeader(line) !== undefined, readyIndex);
  const header = start >= 0 ? parseClaudeHeader(lines[start] ?? "") : undefined;
  const reviewLines = lines.slice(start + 1, readyIndex)
    .filter((line) => line !== "");
  if (!header?.finalReview || reviewLines[0] !== "Review your answers") {
    return undefined;
  }
  const answerRows = reviewLines.slice(1);
  if (
    answerRows.length !== header.tabs.length * 2 ||
    answerRows.some((line, index) => index % 2 === 0
      ? !/^ ● \S.+\?$/u.test(line)
      : !/^   → \S.*$/u.test(line))
  ) {
    return undefined;
  }
  const end = lines.length - 1;
  const question: NativeQuestionnaireQuestion = {
    question_id: semanticId("question", profile, "final-review", header.totalSteps),
    prompt: "Ready to submit your answers?",
    response_kind: "confirm",
    required: true
  };
  return {
    status: "actionable",
    agent: "claude",
    profile,
    current_step: header.currentStep,
    total_steps: header.totalSteps,
    question,
    prompt_evidence: promptEvidence(
      profile,
      lines,
      start,
      end
    ),
    action_plan: {
      kind: "confirm",
      confirm_stages: [{ kind: "key", key: "1" }],
      cancel_stages: [{ kind: "key", key: "2" }]
    }
  };
}

function parseClaudeCustomTextEdit(
  lines: readonly string[],
  profile: string
): Extract<NativeQuestionnaireInspection, { status: "actionable" }> | undefined {
  const editIndex = lastIndexMatching(
    lines,
    (line) => line.includes("ctrl+g to edit in Vim")
  );
  if (
    editIndex < 0 ||
    editIndex !== lines.length - 1 ||
    lines[editIndex] !== CLAUDE_CUSTOM_TEXT_FOOTER
  ) {
    return undefined;
  }
  const start = lastIndexMatching(lines, (line) => parseClaudeHeader(line) !== undefined, editIndex);
  const header = start >= 0 ? parseClaudeHeader(lines[start] ?? "") : undefined;
  const footerGap = lines[editIndex - 1] === "" ? 1 : 0;
  const chatIndex = editIndex - 1 - footerGap;
  const chat = /^  ([1-9]\d*)\. Chat about this$/u.exec(lines[chatIndex] ?? "");
  const separatorIndex = chatIndex - 1;
  const parsedPrompt = parseClaudePrompt(lines, start, separatorIndex);
  if (!parsedPrompt) return undefined;
  const { prompt, optionStart } = parsedPrompt;
  const options = parseClaudeOptionLines(
    lines.slice(optionStart, separatorIndex),
    "single_select"
  );
  if (
    !header ||
    header.finalReview ||
    !chat?.[1] ||
    !/^\u2500{8,}$/u.test(lines[separatorIndex] ?? "") ||
    !options ||
    options.length < 3 ||
    options.length > 5 ||
    Number(chat[1]) !== options.length + 1 ||
    options.at(-1)?.number !== options.length ||
    options.at(-1)?.selected !== true ||
    options.at(-1)?.label !== "Type something."
  ) {
    return undefined;
  }
  const question: NativeQuestionnaireQuestion = {
    question_id: semanticId("question", profile, prompt, "custom-text"),
    prompt,
    response_kind: "free_text",
    required: true
  };
  return {
    status: "actionable",
    agent: "claude",
    profile,
    current_step: header.currentStep,
    total_steps: header.totalSteps,
    question,
    prompt_evidence: promptEvidence(
      profile,
      lines,
      start,
      editIndex
    ),
    action_plan: {
      kind: "free_text",
      stages: [
        {
          kind: "answer_text",
          single_line: true,
          max_characters: MAX_CLAUDE_TEXT_ANSWER_CHARACTERS
        },
        { kind: "key", key: "C-m" }
      ]
    }
  };
}

function inspectCodexQuestionnaire(
  options: InspectNativeQuestionnaireOptions,
  screen: ScreenLines
): NativeQuestionnaireInspection {
  if (!hasCodexQuestionnaireCandidate(screen.lines)) {
    return { status: "none", agent: "codex", reason: "no_questionnaire_surface" };
  }
  const bounds = candidateBounds(
    screen.lines,
    (line) => /^  Question \d+\/\d+ \(/u.test(line) ||
      line === "  Submit with unanswered questions?"
  );
  const profile = codexNativeQuestionnaireProfile(options.version);
  if (!profile) {
    return manualCandidate(
      "codex",
      `codex/${options.version}/unsupported-questionnaire`,
      screen.lines,
      bounds,
      "unsupported_version"
    );
  }
  if (screen.hadUnsafeControl) {
    return manualCandidate(
      "codex",
      profile,
      screen.lines,
      bounds,
      "changed_shape"
    );
  }
  const unanswered = parseCodexUnansweredConfirmation(screen.lines, profile);
  if (unanswered) {
    return options.secret
      ? { ...unanswered, status: "manual_required", reason: "secret_input", action_plan: { kind: "manual_only" } }
      : unanswered;
  }
  const region = parseCodexQuestionRegion(screen.lines, profile);
  if (!region) {
    return manualCandidate(
      "codex",
      profile,
      screen.lines,
      bounds,
      "changed_shape"
    );
  }
  return codexQuestionInspection(
    region,
    screen.lines,
    options.secret,
    profile
  );
}

function parseCodexHeader(line: string): CodexHeader | undefined {
  const match = /^  Question ([1-3])\/([1-3]) \(([0-3]+) unanswered\)$/u.exec(line);
  if (!match?.[1] || !match[2] || !match[3]) {
    return undefined;
  }
  const currentStep = Number(match[1]);
  const totalSteps = Number(match[2]);
  const unanswered = Number(match[3]);
  return currentStep <= totalSteps && unanswered <= totalSteps
    ? { currentStep, totalSteps }
    : undefined;
}

function parseCodexOptionLines(
  lines: readonly string[]
): ParsedOptionRow[] | undefined {
  const firstNonBlank = lines.findIndex((line) => line.length > 0);
  if (firstNonBlank < 0) {
    return undefined;
  }
  let lastNonBlank = lines.length - 1;
  while (lastNonBlank > firstNonBlank && lines[lastNonBlank]?.length === 0) {
    lastNonBlank -= 1;
  }
  const optionLines = lines.slice(firstNonBlank, lastNonBlank + 1);
  // A physical blank line is a native frame boundary, never a soft-wrap
  // continuation. Preserve that boundary so unrelated same-column text cannot
  // inherit the preceding option's description authority.
  if (optionLines.some((line) => line.length === 0)) {
    return undefined;
  }
  const options: ParsedOptionRow[] = [];
  const descriptionColumns: Array<number | undefined> = [];
  for (const line of optionLines) {
    const match = /^  (› |  )([1-4])\. (.+)$/u.exec(line);
    if (!match?.[2] || !match[3]) {
      const continuation = /^( +)(\S.*)$/u.exec(line);
      const previousIndex = options.length - 1;
      const previous = options[previousIndex];
      const descriptionColumn = descriptionColumns[previousIndex];
      if (
        !continuation?.[1] ||
        !continuation[2] ||
        !previous?.description ||
        descriptionColumn === undefined ||
        continuation[1].length !== descriptionColumn
      ) {
        return undefined;
      }
      options[previousIndex] = {
        ...previous,
        description: `${previous.description} ${continuation[2]}`
      };
      continue;
    }
    const contentParts = match[3].split(/ {2,}/u);
    if (contentParts.length > 2 || !contentParts[0]) {
      return undefined;
    }
    const separator = / {2,}/u.exec(match[3]);
    options.push({
      number: Number(match[2]),
      selected: match[1] === "› ",
      label: contentParts[0],
      ...(contentParts[1] ? { description: contentParts[1] } : {})
    });
    descriptionColumns.push(
      separator?.index !== undefined && separator[0] && contentParts[1]
        ? line.length - match[3].length + separator.index + separator[0].length
        : undefined
    );
  }
  if (
    options.length < 2 ||
    options.length > 4 ||
    descriptionColumns.length !== options.length
  ) {
    return undefined;
  }
  if (
    options.some((option, index) => option.number !== index + 1) ||
    options.filter((option) => option.selected).length !== 1
  ) {
    return undefined;
  }
  return options;
}

interface CodexFooterMatch {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
}

function codexSubmitTip(header: CodexHeader): string {
  return header.totalSteps > 1 && header.currentStep === header.totalSteps
    ? CODEX_SUBMIT_ALL_TIP
    : CODEX_SUBMIT_ANSWER_TIP;
}

function codexOptionFooterTips(header: CodexHeader): readonly string[] {
  return [
    CODEX_ADD_NOTES_TIP,
    codexSubmitTip(header),
    ...(header.totalSteps > 1 ? [CODEX_OPTION_NAVIGATION_TIP] : []),
    CODEX_INTERRUPT_TIP
  ];
}

function codexFreeTextFooterTips(header: CodexHeader, profile: string): readonly string[] {
  // 0.162.1 macOS renders Control as a symbol. This exact UI contract does
  // not authorize remapped submit keys or another platform's navigation.
  const navigation = [CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.162.1"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.164.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.165.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.166.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.167.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.169.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.170.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.171.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.173.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.175.0"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.177.3"],
    CODEX_NATIVE_QUESTIONNAIRE_PROFILES["0.180.0"]].includes(profile)
    ? "⌃p / ⌃n change question" : CODEX_FREE_TEXT_NAVIGATION_TIP;
  return [
    codexSubmitTip(header),
    ...(header.totalSteps > 1 ? [navigation] : []),
    CODEX_INTERRUPT_TIP
  ];
}

function codexCustomTextFooterTips(header: CodexHeader): readonly string[] {
  return [CODEX_CLEAR_NOTES_TIP, codexSubmitTip(header)];
}

function codexHasCanonicalOther(options: readonly ParsedOptionRow[], profile: string): boolean {
  const other = options.at(-1);
  return other?.label === CODEX_OTHER_OPTION_LABEL &&
    other.description === (["codex/0.158.0/request-user-input-v4", "codex/0.159.0/request-user-input-v4",
      "codex/0.159.2/request-user-input-v4", "codex/0.159.3/request-user-input-v4",
      "codex/0.160.0/request-user-input-v4", "codex/0.162.1/request-user-input-v5",
      "codex/0.164.0/request-user-input-v5", "codex/0.165.0/request-user-input-v5",
      "codex/0.166.0/request-user-input-v5",
      "codex/0.167.0/request-user-input-v5",
      "codex/0.169.0/request-user-input-v5",
      "codex/0.170.0/request-user-input-v5",
      "codex/0.171.0/request-user-input-v5",
      "codex/0.173.0/request-user-input-v5",
      "codex/0.175.0/request-user-input-v5",
      "codex/0.177.3/request-user-input-v5",
      "codex/0.180.0/request-user-input-v5"].includes(profile)
      ? "Optionally, add details in notes (tab)"
      : CODEX_OTHER_OPTION_DESCRIPTION);
}

function codexCustomTextSurfaceProven(
  options: readonly ParsedOptionRow[],
  profile: string
): boolean {
  return codexHasCanonicalOther(options, profile) &&
    options.filter((option) => option.label === CODEX_CUSTOM_TEXT_LABEL).length <= 1;
}

function codexHasUnprovenCustomTextCandidate(
  options: readonly ParsedOptionRow[],
  profile: string
): boolean {
  const candidateVisible = options.some((option) =>
    option.label === CODEX_CUSTOM_TEXT_LABEL ||
    option.label === CODEX_OTHER_OPTION_LABEL
  );
  return candidateVisible && !codexCustomTextSurfaceProven(options, profile);
}

/**
 * Some models emit the Claude-style label from the user request as a normal
 * option. Treat only that alias as a custom-text request when the same exact
 * client-generated Codex Other row proves the known request_user_input
 * surface. When the alias is absent, codexProjectedChoices adds an equivalent
 * semantic affordance without claiming that it was rendered by the terminal.
 */
function isCodexCustomTextOption(
  option: ParsedOptionRow,
  _index: number,
  options: readonly ParsedOptionRow[],
  profile: string
): boolean {
  return codexCustomTextSurfaceProven(options, profile) &&
    option.label === CODEX_CUSTOM_TEXT_LABEL;
}

function codexOpenCustomTextStages(
  options: readonly ParsedOptionRow[]
): readonly NativeQuestionnaireActionStage[] {
  const selectedIndex = options.findIndex((option) => option.selected);
  // Codex serializes Notes together with the selected option label. Always
  // enter the editor through its exact client-generated Other row so neither
  // a model-provided "Type something." compatibility alias nor a numeric
  // shortcut submits a literal label. Codex 0.153.4's native Accept action on
  // this row opens Notes; the subsequent capture becomes a free-text step.
  const targetIndex = options.length - 1;
  if (selectedIndex < 0 || targetIndex < 0 || targetIndex >= options.length) {
    return [];
  }
  const downCount = (targetIndex - selectedIndex + options.length) % options.length;
  return [
    ...Array.from(
      { length: downCount },
      () => ({ kind: "key" as const, key: "Down" })
    ),
    { kind: "key" as const, key: "C-m" }
  ];
}

function codexProjectedChoices(
  prompt: string,
  options: readonly ParsedOptionRow[],
  profile: string
): readonly CodexProjectedChoice[] {
  const normalized = normalizedOptions(profile, prompt, options);
  const nativeChoices = normalized.map((option, index): CodexProjectedChoice => {
    const customText = isCodexCustomTextOption(options[index]!, index, options, profile);
    return {
      option,
      action: {
        option_id: option.option_id,
        outcome: customText ? "open_custom_text" : "submit_or_advance",
        stages: customText
          ? codexOpenCustomTextStages(options)
          : [{ kind: "key", key: String(options[index]!.number) }]
      }
    };
  });
  if (
    !codexCustomTextSurfaceProven(options, profile) ||
    options.some((option) => option.label === CODEX_CUSTOM_TEXT_LABEL)
  ) {
    return nativeChoices;
  }
  const otherIndex = options.length - 1;
  const customOption: NativeQuestionnaireOption = {
    option_id: semanticId(
      "option",
      profile,
      prompt,
      "native-other-notes",
      options[otherIndex]?.number,
      options[otherIndex]?.label
    ),
    label: CODEX_CUSTOM_TEXT_LABEL,
    description: "Enter a free-form answer through Codex Notes."
  };
  const customChoice: CodexProjectedChoice = {
    option: customOption,
    action: {
      option_id: customOption.option_id,
      outcome: "open_custom_text",
      stages: codexOpenCustomTextStages(options)
    }
  };
  return [
    ...nativeChoices.slice(0, otherIndex),
    customChoice,
    ...nativeChoices.slice(otherIndex)
  ];
}

/**
 * Codex lays out footer tips again whenever the pane width changes. Accept only
 * exact known tips, in their exact order, split at tip boundaries. The raw
 * physical lines remain part of prompt evidence so a resize still rotates the
 * dispatch fingerprint.
 */
function matchExactCodexFooter(
  lines: readonly string[],
  expectedTips: readonly string[]
): CodexFooterMatch | undefined {
  const end = lines.length - 1;
  for (let lineCount = 1; lineCount <= expectedTips.length; lineCount += 1) {
    const start = end - lineCount + 1;
    if (start < 0) {
      break;
    }
    const footerLines = lines.slice(start, end + 1);
    if (!footerLines.every((line) => /^  \S/u.test(line))) {
      continue;
    }
    const actualTips = footerLines.flatMap((line) =>
      line.slice(2).split(" | ")
    );
    if (
      actualTips.length === expectedTips.length &&
      actualTips.every((tip, index) => tip === expectedTips[index])
    ) {
      return {
        start,
        end,
        raw: footerLines.join("\n")
      };
    }
  }
  return undefined;
}

function parseCodexQuestionRegion(
  lines: readonly string[],
  profile: string
): CodexQuestionRegion | undefined {
  const end = lines.length - 1;
  const headerIndex = lastIndexMatching(lines, (line) => parseCodexHeader(line) !== undefined, end);
  const header = headerIndex >= 0 ? parseCodexHeader(lines[headerIndex] ?? "") : undefined;
  const promptLine = lines[headerIndex + 1] ?? "";
  if (!header || !/^  \S/u.test(promptLine)) {
    return undefined;
  }
  const prompt = promptLine.slice(2);
  const freeTextFooter = matchExactCodexFooter(
    lines,
    codexFreeTextFooterTips(header, profile)
  );
  const freeTextLines = freeTextFooter
    ? lines.slice(headerIndex + 2, freeTextFooter.start)
      .filter((line) => line.length > 0)
    : [];
  if (
    freeTextFooter &&
    freeTextLines.length === 1 &&
    freeTextLines[0] === "  › Type your answer (optional)"
  ) {
    return {
      start: headerIndex,
      end,
      footer: freeTextFooter.raw,
      header,
      prompt,
      mode: "free_text"
    };
  }
  const customTextFooter = matchExactCodexFooter(
    lines,
    codexCustomTextFooterTips(header)
  );
  if (customTextFooter) {
    const body = lines.slice(headerIndex + 2, customTextFooter.start);
    const nonBlankIndexes = body.flatMap((line, index) =>
      line.length > 0 ? [index] : []
    );
    const placeholderIndex = nonBlankIndexes.at(-1);
    const options = placeholderIndex === undefined ||
        body[placeholderIndex] !== CODEX_NOTES_PLACEHOLDER
      ? undefined
      : parseCodexOptionLines(body.slice(0, placeholderIndex));
    const selectedIndex = options?.findIndex((option) => option.selected) ?? -1;
    const selected = options?.[selectedIndex];
    if (
      options &&
      selected &&
      codexHasCanonicalOther(options, profile) &&
      selectedIndex === options.length - 1
    ) {
      return {
        start: headerIndex,
        end,
        footer: customTextFooter.raw,
        header,
        prompt,
        options,
        mode: "custom_text",
        customTextOption: selected
      };
    }
    return undefined;
  }
  const optionFooter = matchExactCodexFooter(
    lines,
    codexOptionFooterTips(header)
  );
  if (!optionFooter) {
    return undefined;
  }
  const body = lines.slice(headerIndex + 2, optionFooter.start);
  const options = parseCodexOptionLines(body);
  return options
    ? {
        start: headerIndex,
        end,
        footer: optionFooter.raw,
        header,
        prompt,
        options,
        mode: "options"
      }
    : undefined;
}

function codexQuestionInspection(
  region: CodexQuestionRegion,
  lines: readonly string[],
  explicitSecret: boolean | undefined,
  profile: string
): NativeQuestionnaireInspection {
  const nativeNormalized = region.options
    ? normalizedOptions(
      profile,
      region.prompt,
      region.options
    )
    : undefined;
  const projectedChoices = region.mode === "options" && region.options
    ? codexProjectedChoices(region.prompt, region.options, profile)
    : undefined;
  const publicOptions = projectedChoices?.map((choice) => choice.option);
  const textMode = region.mode !== "options";
  const question: NativeQuestionnaireQuestion = {
    question_id: semanticId(
      "question",
      profile,
      region.prompt,
      region.header.currentStep,
      ...(region.mode === "custom_text"
        ? ["custom-text", region.customTextOption?.number, region.customTextOption?.label]
        : [])
    ),
    prompt: region.prompt,
    response_kind: textMode ? "free_text" : "single_select",
    required: region.mode !== "free_text",
    ...(region.mode !== "options" || publicOptions === undefined
      ? {}
      : { options: publicOptions })
  };
  const base = {
    agent: "codex" as const,
    profile,
    current_step: region.header.currentStep,
    total_steps: region.header.totalSteps,
    question,
    prompt_evidence: promptEvidence(
      profile,
      lines,
      region.start,
      region.end,
      region.footer
    )
  };
  const secretProbe = nativeNormalized === undefined
    ? question
    : { ...question, options: nativeNormalized };
  if (isSecretQuestion(explicitSecret, secretProbe)) {
    return { ...base, status: "manual_required", reason: "secret_input", action_plan: { kind: "manual_only" } };
  }
  if (
    region.mode === "options" &&
    region.options !== undefined &&
    codexHasUnprovenCustomTextCandidate(region.options, profile)
  ) {
    return { ...base, status: "manual_required", reason: "changed_shape", action_plan: { kind: "manual_only" } };
  }
  if (textMode) {
    return {
      ...base,
      status: "actionable",
      action_plan: {
        kind: "free_text",
        stages: [
          {
            kind: "answer_text",
            single_line: true,
            max_characters: MAX_TEXT_ANSWER_CHARACTERS
          },
          { kind: "key", key: "C-m" }
        ]
      }
    };
  }
  return {
    ...base,
    status: "actionable",
    action_plan: {
      kind: "single_select",
      choices: (projectedChoices ?? []).map((choice) => choice.action)
    }
  };
}

function parseCodexUnansweredConfirmation(
  lines: readonly string[],
  profile: string
): Extract<
  NativeQuestionnaireInspection,
  { status: "actionable" }
> | undefined {
  const end = lines.length - 1;
  if (lines[end] !== CODEX_UNANSWERED_FOOTER) {
    return undefined;
  }
  const start = lastIndexMatching(
    lines,
    (line) => line === "  Submit with unanswered questions?",
    end
  );
  if (start < 0) {
    return undefined;
  }
  const countMatch = /^  ([1-3]) unanswered questions?$/u.exec(lines[start + 1] ?? "");
  const body = lines.slice(start + 2, end).filter((line) => line.length > 0);
  if (
    !countMatch?.[1] ||
    body.length !== 2 ||
    body[0] !== `  › 1. Proceed  Submit with ${countMatch[1]} unanswered questions.` ||
    body[1] !== "    2. Go back  Return to the first unanswered question."
  ) {
    return undefined;
  }
  const prompt = "Submit with unanswered questions?";
  return {
    status: "actionable",
    agent: "codex",
    profile,
    current_step: 1,
    total_steps: 1,
    question: {
      question_id: semanticId("question", profile, prompt, countMatch[1]),
      prompt,
      response_kind: "confirm",
      required: true
    },
    prompt_evidence: promptEvidence(
      profile,
      lines,
      start,
      end,
      CODEX_UNANSWERED_FOOTER
    ),
    action_plan: {
      kind: "confirm",
      confirm_stages: [{ kind: "key", key: "C-m" }],
      cancel_stages: [{ kind: "key", key: "Escape" }]
    }
  };
}
