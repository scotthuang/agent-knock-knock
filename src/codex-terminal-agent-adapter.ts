import { codexCenteredFullAccessVisible } from "./codex-permission-surface.js";
import { createHash } from "node:crypto";
import { codexFolderTrustPromptVisible } from "./codex-folder-trust-surface.js";
import { captureCodexFullscreenComposerFrame, CODEX_FULLSCREEN_MODEL_FOOTER } from
  "./codex-fullscreen-composer-proof.js";
import {
  classifyCodexProcess,
  type CodexProcessKind,
  type ForkContextPackage
} from "./codex-session-provider.js";
import {
  codexStatusPresentation,
  isCodexPaginatedReadCandidate,
  codexNativeInspectionCompatibilityProfile,
  codexRuntimeCompatibilityProfile,
  codexThreadLifecycleHistoryWarning,
  codexUnsupportedDurableHistoryWarning
} from "./codex-lifecycle-compatibility.js";
import { redactString } from "./runtime-log.js";
import type {
  TerminalAgentAdapter,
  TerminalApprovalAction,
  TerminalApprovalInspection,
  TerminalApprovalPromptEvidence,
  TerminalCompletionEvidence,
  TerminalDurableCompletionRequest,
  TerminalNativeInspectionCapabilities,
  TerminalNativeInspectionEvidenceInventoryEntry,
  TerminalNativeInspectionField,
  TerminalNativeInspectionObservation,
  TerminalNativeInspectionObservationRequest,
  TerminalNativeInspectionOperation,
  TerminalNativeInspectionPlan,
  TerminalScreenInspection,
  TerminalScreenInspectionOptions,
  TerminalThreadLifecycleCapabilities,
  TerminalThreadLifecycleObservation,
  TerminalThreadLifecycleObservationRequest,
  TerminalThreadLifecycleOperation,
  TerminalThreadLifecyclePlan
} from "./terminal-agent-adapter.js";
import {
  normalizeTerminalApprovalPromptRegion,
  terminalApprovalPromptEvidence
} from "./terminal-agent-adapter.js";
import { isExactNativeThreadId } from "./managed-session.js";
import {
  observeTerminalModelControl,
  planTerminalModelControl,
  probeTerminalModelControl
} from "./terminal-model-control-surface.js";

export type CodexApprovalPromptDetection =
  | {
      approvable: true;
      key: string;
      keys: readonly string[];
      label: string;
      choices: readonly TerminalApprovalAction[];
      promptKind: string;
      command?: string;
      promptEvidence: TerminalApprovalPromptEvidence;
    }
  | {
      approvable: false;
      reason: string;
      promptKind?: string;
      command?: string;
    };

export interface CreateCodexTerminalAgentAdapterOptions {
  detectDurableCompletion?: NonNullable<
    TerminalAgentAdapter<CodexProcessKind>["detectDurableCompletion"]
  >;
}

const CODEX_NUMBERED_OPTION = /^[\s›»]*\d+\.\s+/u;
const CODEX_EXACT_APPROVAL_OPTION =
  /^\s*(?:[›»]\s*)?(\d+)\.\s+(.+)\s+\(([^()\r\n]+)\)\s*$/u;
const CODEX_APPROVAL_FOOTER =
  /^\s*Press enter to confirm or esc to cancel(?: or o to open thread)?\s*$/iu;
const CODEX_APPROVAL_DECORATION = /^[─━═╌╍┄┅┈┉\s]+$/u;
const CODEX_USER_VERIFICATION_PROMPT_SUFFIX =
  /(?:^| )(?:[›»] )?1\. Verify and approve \(y\) (?:[›»] )?2\. Cancel this request \(c\) Press enter to confirm or esc to cancel$/u;
const CODEX_USER_VERIFICATION_WAITING_MARKER = "Waiting for verification…";
const CODEX_USER_VERIFICATION_WAITING_FOOTER =
  "Press esc to cancel this request";
const CODEX_PROMPT_ACTIVITY = /^[›»]\s+(?!\d+\.)\S/u;
const CODEX_COMPOSER_LINE = /^[›»](?:\s|$)/u;
const CODEX_TRANSCRIPT_PROMPT_LINE = /^[›»](?:\s|$).*$/gmu;
const CODEX_SKILLS_HINT = /^[›»]\s+Use \/skills\b/u;
const CODEX_FOOTER_LINE =
  /^(?:gpt-[\w.-]+(?:\s|$)|[-\w.]+ default ·)/u;
// Diagnostic activity only. These fullscreen rows do not prove a task identity,
// an empty styled Composer, or permission to use a version-bound native action.
function codexFullscreenActivityCandidate(version: string | undefined): boolean {
  return version === "0.157.0" || version === "0.157.1" ||
    isCodexPaginatedReadCandidate(version);
}
const CODEX_FULLSCREEN_SHORTCUT_FOOTER =
  /^ {2}← for agents · \? for shortcuts(?: {2,}⚠ [1-9]\d? warnings? · f2 to view)?$/u;
// Verified Codex releases can animate the otherwise empty Astra Composer by replacing
// blank cells with this closed glyph inventory. Keep this status-only grammar
// separate from CODEX_COMPOSER_LINE: diagnostic idle classification must not
// become exact Composer authority for native lifecycle or model control.
const CODEX_ASTRA_SPARKLE_AGENT_VERSIONS = new Set([
  "0.154.0",
  "0.155.1"
]);
const CODEX_ASTRA_SPARKLE_GLYPHS = "⠁⠂⠄⠈⠐⠠⡀⢀";
const CODEX_ASTRA_SPARKLE_GLYPH = new RegExp(
  `[${CODEX_ASTRA_SPARKLE_GLYPHS}]`,
  "u"
);
const CODEX_BRAILLE_CHARACTER = /[\u2800-\u28ff]/u;
const CODEX_ASTRA_SPARKLE_ONLY_LINE = new RegExp(
  `^[ \\t${CODEX_ASTRA_SPARKLE_GLYPHS}]+$`,
  "u"
);
const CODEX_ASTRA_SPARKLE_IDLE_COMPOSER = new RegExp(
  `^[›»][ \\t${CODEX_ASTRA_SPARKLE_GLYPHS}]+` +
    "Ask Codex to do anything" +
    `[ \\t${CODEX_ASTRA_SPARKLE_GLYPHS}]*$`,
  "u"
);
const CODEX_ASTRA_COMPLETE_FOOTER =
  /^gpt-6-astra\s+(?:low|medium|high|xhigh|max|ultra)\s+·\s+(?:~\/|\/)[^·\r\n]+(?:\s+·\s+[^·\r\n]+)+$/u;
const CODEX_SESSION_STATUS_PATTERN =
  /\bSession:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/giu;
const CODEX_STATUS_HEADER_PATTERN =
  /\bOpenAI Codex \(v([0-9]+\.[0-9]+\.[0-9]+(?:[-+][^)\s]+)?)\)/u;
const CODEX_STATUS_TOP_BORDER = /^\s*╭[─-]+╮\s*$/u;
const CODEX_STATUS_BOTTOM_BORDER = /^\s*╰[─-]+╯\s*$/u;
const CODEX_STATUS_FIELD = /^\s*│\s*([^:│]{1,64}):\s+(.+?)\s*│\s*$/u;
// Native status_indicator_widget.rs + motion.rs: the title is untrusted
// display text. Only the complete timed interrupt chrome delimits fields.
const CODEX_159_ACTIVITY_ROW =
  /^(?:[•◦] )?[^\s•◦][^\r\n]{0,255} \((?:[0-5]?\ds|[1-5]?\dm [0-5]\ds|[1-9]\d*h [0-5]\dm [0-5]\ds) • esc to interrupt\)(?: · \S[^\r\n]{0,255})?$/u;
const CODEX_STATUS_MAX_LINES = 64;
const CODEX_STATUS_MAX_REGION_LENGTH = 8_192;
const CODEX_STATUS_MAX_FIELDS = 24;
const CODEX_STATUS_MAX_FIELD_VALUE_LENGTH = 512;
const CODEX_STATUS_MAX_EXCERPT_LENGTH = 4_000;
// Exact informational rows shared by complete-card and clipped-history reads.
// Codex 0.162.1 moved the usage page out of /codex; neither URL is identity
// evidence, but an unknown prose row must still prevent accepting the card.
export const CODEX_STATUS_INFORMATION_ROWS: ReadonlySet<string> = new Set([
  "  Visit https://chatgpt.com/codex/settings/usage for up-to-date",
  "  Visit https://chatgpt.com/settings/usage for up-to-date",
  "  information on rate limits and credits"
]);
const CODEX_STATUS_EVIDENCE_INVENTORY_MAX_ENTRIES = 32;
const CODEX_STATUS_EVIDENCE_MAX_OCCURRENCES = 64;
const CODEX_STATUS_EVIDENCE_SCAN_MAX_LINES = 512;
const CODEX_STATUS_EVIDENCE_FINGERPRINT = /^sha256:[0-9a-f]{64}$/u;
export const CODEX_NATIVE_INSPECTION_COMPOSER_STABLE_MS = 121;
export const CODEX_NATIVE_INSPECTION_COMPOSER_SETTLE_TIMEOUT_MS = 2_000;

export function createCodexTerminalAgentAdapter(
  options: CreateCodexTerminalAgentAdapterOptions = {}
): TerminalAgentAdapter<CodexProcessKind> {
  return {
    agent: "codex",
    displayName: "Codex",
    capabilities: {
      processDiscovery: true,
      screenStatus: true,
      terminalApproval: true,
      screenCompletion: true,
      durableCompletion: true,
      cancellation: true
    },
    cancelKeys: ["C-c"],
    classifyProcess(snapshot) {
      const process = classifyCodexProcess(snapshot);
      return process?.kind === "codex_cli" ? process : undefined;
    },
    inspectScreen: inspectCodexScreen,
    probeThreadLifecycle: probeCodexThreadLifecycle,
    planThreadLifecycle: planCodexThreadLifecycle,
    observeThreadLifecycle: observeCodexThreadLifecycle,
    probeNativeInspection: probeCodexNativeInspection,
    planNativeInspection: planCodexNativeInspection,
    observeNativeInspection: observeCodexNativeInspection,
    probeModelControl: (agentVersion) =>
      probeTerminalModelControl("codex", agentVersion),
    planModelControl: planTerminalModelControl,
    observeModelControl: observeTerminalModelControl,
    detectDurableCompletion: options.detectDurableCompletion ?? (async (request) =>
      detectCodexDurableCompletion(request))
  };
}

export function probeCodexNativeInspection(
  agentVersion: string | undefined
): TerminalNativeInspectionCapabilities {
  if (!agentVersion) {
    return {
      status: "unknown",
      statusInspection: false,
      reason: "the running Codex version could not be verified"
    };
  }
  const runtimeProfile = codexNativeInspectionCompatibilityProfile(agentVersion);
  if (!runtimeProfile) {
    return {
      status: "unsupported",
      agentVersion,
      statusInspection: false,
      reason: "the running Codex version is not a complete x.y.z version"
    };
  }
  if (codexUnsupportedDurableHistoryWarning(agentVersion)) {
    return {
      status: "unsupported",
      agentVersion,
      ...runtimeProfile,
      statusInspection: false,
      reason: `Codex ${agentVersion} fullscreen command-menu dispatch is ` +
        "not supported; an already visible native status card can still be read"
    };
  }
  return {
    status: "supported",
    agentVersion,
    ...runtimeProfile,
    statusInspection: true,
    reason: runtimeProfile.versionCompatibility === "verified"
      ? "Codex /status native inspection is supported by the verified version"
      : isCodexPaginatedReadCandidate(agentVersion)
        ? "Codex /status may use the shared fullscreen grammar only after exact runtime UI proof"
        : "Codex /status native inspection will use the generic runtime profile for this unverified version"
  };
}

export function planCodexNativeInspection(
  operation: TerminalNativeInspectionOperation,
  capabilities: TerminalNativeInspectionCapabilities
): TerminalNativeInspectionPlan {
  const runtimeProfile = codexNativeInspectionCompatibilityProfile(
    capabilities.agentVersion
  );
  if (
    operation.kind !== "status" ||
    capabilities.status !== "supported" ||
    !capabilities.statusInspection ||
    !capabilities.agentVersion ||
    !runtimeProfile ||
    capabilities.behaviorProfile !== runtimeProfile.behaviorProfile ||
    capabilities.versionCompatibility !== runtimeProfile.versionCompatibility
  ) {
    throw new Error(capabilities.reason);
  }
  return {
    operation,
    behaviorProfile: runtimeProfile.behaviorProfile,
    command: "/status",
    effect: "read_only",
    requiresIdle: true,
    composer: {
      kind: "exact",
      minimumStableMs: CODEX_NATIVE_INSPECTION_COMPOSER_STABLE_MS,
      maximumSettleMs: CODEX_NATIVE_INSPECTION_COMPOSER_SETTLE_TIMEOUT_MS
    },
    expectedResult: {
      kind: "native_status",
      presentation: codexStatusPresentation(capabilities.agentVersion)
    }
  };
}

export function observeCodexNativeInspection(
  request: TerminalNativeInspectionObservationRequest
): TerminalNativeInspectionObservation {
  const screen = request.screen ?? "";
  const screenFingerprint = fingerprintCodexNativeInspection(screen);
  const evidenceInventory = codexStatusEvidenceInventory(screen);
  if (evidenceInventory.status === "ambiguous") {
    return {
      status: "ambiguous",
      screenFingerprint,
      reason: evidenceInventory.reason
    };
  }
  const baselineError = validateCodexStatusEvidenceInventory(
    request.preEnterEvidenceInventory
  );
  if (baselineError) {
    return {
      status: "ambiguous",
      screenFingerprint,
      evidenceInventory: evidenceInventory.entries,
      reason: baselineError
    };
  }
  if (
    request.previousScreenFingerprint !== undefined &&
    request.previousScreenFingerprint === screenFingerprint
  ) {
    return {
      status: "stale",
      screenFingerprint,
      evidenceInventory: evidenceInventory.entries,
      reason: "the Codex screen did not change after the native inspection command"
    };
  }

  const parsed = parseNewestCodexStatusCard(screen);
  if (parsed.status !== "observed") {
    return {
      status: parsed.status,
      screenFingerprint,
      evidenceInventory: evidenceInventory.entries,
      reason: parsed.reason
    };
  }

  const nativeThreadId = parsed.nativeThreadId;
  const observedAgentVersion = parsed.agentVersion;
  const evidenceFingerprint = fingerprintCodexNativeInspection(parsed.region);
  const result = {
    kind: "native_status" as const,
    nativeThreadId,
    agentVersion: observedAgentVersion,
    fields: parsed.fields,
    excerpt: codexNativeStatusExcerpt(observedAgentVersion, parsed.fields)
  };
  const observed = {
    status: "observed" as const,
    nativeThreadId,
    observedAgentVersion,
    evidence: "codex_status_card",
    evidenceFingerprint,
    screenFingerprint,
    evidenceInventory: evidenceInventory.entries,
    result
  };

  if (request.preEnterEvidenceInventory !== undefined) {
    const priorOccurrences = request.preEnterEvidenceInventory.find((entry) =>
      entry.evidenceFingerprint === evidenceFingerprint
    )?.occurrenceCount ?? 0;
    const currentOccurrences = evidenceInventory.entries.find((entry) =>
      entry.evidenceFingerprint === evidenceFingerprint
    )?.occurrenceCount ?? 0;
    if (currentOccurrences <= priorOccurrences) {
      return {
        ...observed,
        status: "stale",
        reason:
          "the newest Codex /status card did not add a fresh exact evidence occurrence after Enter"
      };
    }
  }

  if (!codexRuntimeCompatibilityProfile(observedAgentVersion)) {
    return {
      ...observed,
      status: "mismatch",
      reason: `Codex /status reported invalid version ${observedAgentVersion}`
    };
  }
  if (
    request.expectedAgentVersion !== undefined &&
    observedAgentVersion !== request.expectedAgentVersion
  ) {
    return {
      ...observed,
      status: "mismatch",
      reason: `Codex /status reported version ${observedAgentVersion}, not the verified running version ${request.expectedAgentVersion}`
    };
  }
  if (
    request.expectedNativeThreadId !== undefined &&
    !isExactNativeThreadId(request.expectedNativeThreadId)
  ) {
    return {
      ...observed,
      status: "mismatch",
      reason: "Codex native status inspection requires a complete expected Session UUID"
    };
  }
  if (
    request.expectedNativeThreadId !== undefined &&
    nativeThreadId !== request.expectedNativeThreadId.toLowerCase()
  ) {
    return {
      ...observed,
      status: "mismatch",
      reason: `Codex /status reported ${nativeThreadId}, not the expected native thread ${request.expectedNativeThreadId.toLowerCase()}`
    };
  }
  return observed;
}

export function probeCodexThreadLifecycle(
  agentVersion: string | undefined
): TerminalThreadLifecycleCapabilities {
  if (!agentVersion) {
    return {
      status: "unknown",
      newThread: false,
      resumeExact: false,
      reason: "the running Codex version could not be verified"
    };
  }
  const runtimeProfile = codexRuntimeCompatibilityProfile(agentVersion);
  const historyWarning = codexThreadLifecycleHistoryWarning(agentVersion);
  if (historyWarning) {
    return {
      status: "unsupported",
      agentVersion,
      ...runtimeProfile,
      newThread: false,
      resumeExact: false,
      candidateDiscovery: false,
      reason: historyWarning
    };
  }
  if (!runtimeProfile) {
    return {
      status: "unsupported",
      agentVersion,
      newThread: false,
      resumeExact: false,
      candidateDiscovery: false,
      reason: "the running Codex version is not a complete x.y.z version"
    };
  }
  return {
    status: "supported",
    agentVersion,
    ...runtimeProfile,
    newThread: true,
    resumeExact: true,
    candidateDiscovery: true,
    reason: runtimeProfile.versionCompatibility === "verified"
      ? "Codex /clear, /status identity proof, and exact inline /resume are supported by the verified version"
      : "Codex lifecycle control will use the generic runtime profile for this unverified version"
  };
}

export function planCodexThreadLifecycle(
  operation: TerminalThreadLifecycleOperation,
  capabilities: TerminalThreadLifecycleCapabilities
): TerminalThreadLifecyclePlan {
  const runtimeProfile = codexRuntimeCompatibilityProfile(
    capabilities.agentVersion
  );
  const historyWarning = codexThreadLifecycleHistoryWarning(
    capabilities.agentVersion
  );
  if (historyWarning) throw new Error(historyWarning);
  if (
    capabilities.status !== "supported" ||
    !capabilities.agentVersion ||
    !runtimeProfile ||
    capabilities.behaviorProfile !== runtimeProfile.behaviorProfile ||
    capabilities.versionCompatibility !== runtimeProfile.versionCompatibility
  ) {
    throw new Error(capabilities.reason);
  }
  if (operation.kind === "new_thread") {
    if (!capabilities.newThread) {
      throw new Error("this Codex version does not support verified new-thread control");
    }
    return {
      operation,
      behaviorProfile: runtimeProfile.behaviorProfile,
      steps: [
        {
          kind: "identity_probe_before",
          command: "/status",
          effect: "read_only",
          requiresIdle: true
        },
        {
          kind: "transition",
          command: "/clear",
          effect: "thread_transition",
          requiresIdle: true
        },
        {
          kind: "identity_probe_after",
          command: "/status",
          effect: "read_only",
          requiresIdle: true
        }
      ],
      command: "/clear",
      identityProbeCommand: "/status",
      expectedResult: { kind: "different_native_thread" }
    };
  }
  if (!capabilities.resumeExact) {
    throw new Error("this Codex version does not support verified exact resume control");
  }
  if (!isExactNativeThreadId(operation.nativeThreadId)) {
    throw new Error("Codex resume requires a complete native thread UUID");
  }
  return {
    operation,
    behaviorProfile: runtimeProfile.behaviorProfile,
    steps: [
      {
        kind: "transition",
        command: `/resume ${operation.nativeThreadId}`,
        effect: "thread_transition",
        requiresIdle: true
      },
      {
        kind: "identity_probe_after",
        command: "/status",
        effect: "read_only",
        requiresIdle: true
      }
    ],
    command: `/resume ${operation.nativeThreadId}`,
    identityProbeCommand: "/status",
    expectedResult: {
      kind: "exact_native_thread",
      nativeThreadId: operation.nativeThreadId
    }
  };
}

export function observeCodexThreadLifecycle(
  request: TerminalThreadLifecycleObservationRequest
): TerminalThreadLifecycleObservation;
/** @deprecated Pass a typed observation request. */
export function observeCodexThreadLifecycle(
  screen: string,
  operation: TerminalThreadLifecycleOperation
): TerminalThreadLifecycleObservation;
export function observeCodexThreadLifecycle(
  requestOrScreen: TerminalThreadLifecycleObservationRequest | string,
  legacyOperation?: TerminalThreadLifecycleOperation
): TerminalThreadLifecycleObservation {
  const request = typeof requestOrScreen === "string"
    ? {
        screen: requestOrScreen,
        operation: legacyOperation ?? { kind: "new_thread" as const },
        phase: "after" as const
      }
    : requestOrScreen;
  const screen = request.screen ?? "";
  const statusRegion = newestCodexStatusRegion(screen);
  if (statusRegion === undefined) {
    return {
      status: "missing",
      reason: "Codex /status marker is not visible in the observed screen region"
    };
  }
  const matches = [...statusRegion.matchAll(CODEX_SESSION_STATUS_PATTERN)];
  const ids = [...new Set(matches.map((match) => match[1].toLowerCase()))];
  if (ids.length === 0) {
    return {
      status: "missing",
      reason: "Codex /status did not expose a complete Session UUID"
    };
  }
  if (ids.length !== 1) {
    return {
      status: "ambiguous",
      reason: "the newest Codex /status region contains multiple Session UUIDs"
    };
  }
  const nativeThreadId = ids[0];
  const observed: TerminalThreadLifecycleObservation = {
    status: "observed",
    nativeThreadId,
    evidence: "codex_status_card"
  };
  if (request.phase === "before") {
    return observed;
  }
  if (request.operation.kind === "new_thread") {
    if (!isExactNativeThreadId(request.beforeNativeThreadId)) {
      return {
        ...observed,
        status: "mismatch",
        reason: "a verified before-thread UUID is required for Codex /clear"
      };
    }
    return nativeThreadId === request.beforeNativeThreadId.toLowerCase()
      ? {
          ...observed,
          status: "mismatch",
          reason: "Codex /clear did not change the Session UUID"
        }
      : { ...observed, status: "verified" };
  }
  const expected = (
    request.expectedNativeThreadId ?? request.operation.nativeThreadId
  ).toLowerCase();
  if (!isExactNativeThreadId(expected)) {
    return {
      ...observed,
      status: "mismatch",
      reason: "Codex resume postcondition requires an exact target UUID"
    };
  }
  return nativeThreadId === expected
    ? { ...observed, status: "verified" }
    : {
        ...observed,
        status: "mismatch",
        reason: `Codex resumed ${nativeThreadId}, not the requested native thread ${expected}`
    };
}

type ParsedCodexStatusCard =
  | {
      status: "observed";
      region: string;
      nativeThreadId: string;
      agentVersion: string;
      fields: readonly TerminalNativeInspectionField[];
    }
  | {
      status: "missing" | "ambiguous";
      reason: string;
    };

function parseNewestCodexStatusCard(screen: string): ParsedCodexStatusCard {
  const lines = screen.split(/\r?\n/u);
  let commandIndex = -1;
  let command: string | undefined;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const candidate = codexNativeCommandLine(lines[index]);
    if (candidate !== undefined) {
      commandIndex = index;
      command = candidate;
      break;
    }
  }
  if (commandIndex < 0 || command !== "/status") {
    return {
      status: "missing",
      reason: commandIndex < 0
        ? "Codex /status command is not visible in the observed screen"
        : "the newest Codex native command is not /status"
    };
  }

  return parseCodexStatusCardAfterCommand(lines, commandIndex);
}

function parseCodexStatusCardAfterCommand(
  lines: readonly string[],
  commandIndex: number
): ParsedCodexStatusCard {
  let topBorderIndex = commandIndex + 1;
  while (topBorderIndex < lines.length && !lines[topBorderIndex].trim()) {
    topBorderIndex += 1;
  }
  const borderlessVersion = /^>_ OpenAI Codex \(v(\d+\.\d+\.\d+)\)$/u
    .exec(lines[topBorderIndex]?.trim() ?? "")?.[1];
  if (isCodexPaginatedReadCandidate(borderlessVersion)) {
    return parseCodex159StatusCard(lines, topBorderIndex, borderlessVersion);
  }
  if (
    topBorderIndex >= lines.length ||
    !CODEX_STATUS_TOP_BORDER.test(lines[topBorderIndex])
  ) {
    return {
      status: "missing",
      reason: "the newest Codex /status command has no complete status-card opening border"
    };
  }

  const lineLimit = Math.min(
    lines.length,
    topBorderIndex + CODEX_STATUS_MAX_LINES
  );
  let bottomBorderIndex = -1;
  for (let index = topBorderIndex + 1; index < lineLimit; index += 1) {
    if (CODEX_STATUS_BOTTOM_BORDER.test(lines[index])) {
      bottomBorderIndex = index;
      break;
    }
  }
  if (bottomBorderIndex < 0) {
    return {
      status: "missing",
      reason: "the newest Codex /status card is incomplete or exceeds the bounded parser window"
    };
  }

  const region = lines.slice(topBorderIndex, bottomBorderIndex + 1).join("\n");
  if (region.length > CODEX_STATUS_MAX_REGION_LENGTH) {
    return {
      status: "ambiguous",
      reason: "the newest Codex /status card exceeds the bounded inspection size"
    };
  }

  const versionMatches = [...region.matchAll(new RegExp(CODEX_STATUS_HEADER_PATTERN, "gu"))];
  if (versionMatches.length === 0) {
    return {
      status: "missing",
      reason: "the newest Codex /status card has no exact version header"
    };
  }
  if (versionMatches.length !== 1) {
    return {
      status: "ambiguous",
      reason: "the newest Codex /status card contains multiple version headers"
    };
  }

  const sessionMatches = [...region.matchAll(CODEX_SESSION_STATUS_PATTERN)];
  if (sessionMatches.length === 0) {
    return {
      status: "missing",
      reason: "the newest Codex /status card did not expose a complete Session UUID"
    };
  }
  if (sessionMatches.length !== 1) {
    return {
      status: "ambiguous",
      reason: "the newest Codex /status card contains multiple Session UUID fields"
    };
  }

  const fields: TerminalNativeInspectionField[] = [];
  for (const line of lines.slice(topBorderIndex + 1, bottomBorderIndex)) {
    const match = CODEX_STATUS_FIELD.exec(line);
    if (!match) {
      continue;
    }
    if (fields.length >= CODEX_STATUS_MAX_FIELDS) {
      return {
        status: "ambiguous",
        reason: "the newest Codex /status card contains too many structured fields"
      };
    }
    const name = redactCodexNativeStatusText(match[1].trim()).slice(0, 64);
    const value = /^(?:account|ChatGPT workspace)$/iu.test(name)
      ? "[REDACTED]"
      : redactCodexNativeStatusText(match[2].trim())
        .slice(0, CODEX_STATUS_MAX_FIELD_VALUE_LENGTH);
    fields.push({ name, value });
  }

  return {
    status: "observed",
    region,
    nativeThreadId: sessionMatches[0][1].toLowerCase(),
    agentVersion: versionMatches[0][1],
    fields
  };
}

/** 0.159 removes borders. Close fields before the exact native live suffix. */
function parseCodex159StatusCard(
  lines: readonly string[],
  start: number,
  agentVersion: string
): ParsedCodexStatusCard {
  const uncertain = (reason: string): ParsedCodexStatusCard => ({ status: "ambiguous", reason });
  const limit = Math.min(lines.length, start + CODEX_STATUS_MAX_LINES);
  let end = start + 1;
  while (end < limit && !/^[›»](?:\s|$)/u.test(lines[end]!) &&
      codexNativeCommandLine(lines[end]!) === undefined) end += 1;
  if (end === limit) return { status: "missing", reason: "Codex 0.159 /status has no visible closing Composer or command" };
  // A live main Composer must have its complete footer; a following native
  // command may close an earlier card in the pre-Enter occurrence inventory.
  if (/^[›»](?:\s|$)/u.test(lines[end]!) &&
      codexNativeCommandLine(lines[end]!) === undefined &&
      captureCodexFullscreenComposerFrame(lines.slice(end).join("\n"), agentVersion)?.composerIndex !== 0) {
    return uncertain("Codex 0.159 /status closing Composer is incomplete");
  }
  const suffixStart = lines.findIndex((line, index) => index > start && index < end &&
    (isCodex159ActivityRow(line.trimEnd()) || line === "• Queued follow-up inputs"));
  const fieldEnd = suffixStart < 0 ? end : suffixStart;
  if (suffixStart >= 0 && !closedCodex159StatusSuffix(lines.slice(suffixStart, end))) {
    return uncertain("Codex 0.159 /status contains an unproven live activity suffix");
  }
  const region = lines.slice(start, fieldEnd).join("\n").trimEnd();
  if (region.length > CODEX_STATUS_MAX_REGION_LENGTH) {
    return uncertain("Codex 0.159 /status exceeds the bounded inspection size");
  }
  const fields: Array<{ name: string; value: string }> = [];
  const names = new Set<string>();
  let valueColumn: number | undefined;
  for (const line of lines.slice(start + 1, fieldEnd)) {
    if (!line.trim()) continue;
    if (fields.length === 0 && CODEX_STATUS_INFORMATION_ROWS.has(line.trimEnd())) continue;
    const match = /^ {2}([A-Za-z][^:│]{0,63}): {2,}(\S.*)$/u.exec(line.trimEnd());
    if (match) {
      const name = match[1]!.trim();
      const column = line.indexOf(":") + 1 + /^ +/u.exec(line.slice(line.indexOf(":") + 1))![0].length;
      if (names.has(name.toLowerCase()) || fields.length >= CODEX_STATUS_MAX_FIELDS ||
          valueColumn !== undefined && column !== valueColumn) {
        return uncertain("Codex 0.159 /status fields are duplicated, misaligned, or oversized");
      }
      names.add(name.toLowerCase());
      valueColumn = column;
      fields.push({ name, value: match[2]! });
    } else {
      const previous = fields.at(-1);
      if (!previous || valueColumn === undefined ||
          !line.startsWith(" ".repeat(valueColumn)) ||
          !line.slice(valueColumn).trim() || /^(?:Session|Server)$/u.test(previous.name)) {
        return uncertain("Codex 0.159 /status contains unproven or wrapped identity text");
      }
      previous.value += ` ${line.slice(valueColumn).trim()}`;
    }
    if (fields.at(-1)!.value.length > CODEX_STATUS_MAX_FIELD_VALUE_LENGTH) {
      return uncertain("Codex 0.159 /status field exceeds the bounded inspection size");
    }
  }
  const nativeThreadId = fields.find((field) => field.name === "Session")?.value;
  if (!nativeThreadId || !isExactNativeThreadId(nativeThreadId) ||
      !["Model", "Directory", "Permissions", "Agents.md"].every((name) =>
        fields.some((field) => field.name === name))) {
    return { status: "missing", reason: "Codex 0.159 /status lacks complete required fields or its exact Session UUID" };
  }
  return {
    status: "observed", region, nativeThreadId: nativeThreadId.toLowerCase(), agentVersion,
    fields: fields.map(({ name, value }) => ({
      name: redactCodexNativeStatusText(name),
      value: /^(?:account|ChatGPT workspace)$/iu.test(name) ? "[REDACTED]" : redactCodexNativeStatusText(value)
    }))
  };
}

/** A shape fence only; never independent identity or input authorization. */
function isCodex159ActivityRow(line: string): boolean {
  return CODEX_159_ACTIVITY_ROW.test(line) && safeCodex159StatusDisplayText(line);
}

function safeCodex159StatusDisplayText(line: string): boolean {
  return line.length <= 512 && !/[\x00-\x1f\x7f]/u.test(line) &&
    !/(?:\b(?:Session|Server):|OpenAI Codex|(?:^|\s)\/status(?:\s|$))/iu.test(line);
}

/** Native activity/details stay outside identity evidence, before the Composer. */
export function closedCodex159StatusSuffix(lines: readonly string[]): boolean {
  const rows = lines.filter((line) => line.trim()).map((line) => line.trimEnd());
  if (isCodex159ActivityRow(rows[0] ?? "")) {
    rows.shift();
    let details = 0;
    // A hook overflow plus up to three details rows. Continuations require a
    // preceding native branch prefix; arbitrary queued user prose is excluded.
    while (/^(?: {2}└ (?!Tip: )| {4}\S)/u.test(rows[0] ?? "")) {
      const row = rows.shift()!;
      if (details >= 4 || details === 0 && !row.startsWith("  └ ") ||
          !safeCodex159StatusDisplayText(row)) return false;
      details += 1;
    }
    if (/^ {2}└ Tip: \S.{0,255}$/u.test(rows[0] ?? "")) {
      // bottom_pane renders the working tip only without inline previews.
      return rows.length === 1 && safeCodex159StatusDisplayText(rows[0]!);
    }
  }
  if (rows.length === 0) return true;
  if (rows.length !== 3 || rows[0] !== "• Queued follow-up inputs") return false;
  const summary = /^ {2}\? ([1-9]\d{0,2}) (question|questions)(?: · (?:[1-9]|1\d|20)s)?$/u.exec(rows[1]!);
  return summary !== null && (Number(summary[1]) === 1) === (summary[2] === "question") &&
    // Both closed native display spellings are read-only chrome, never input
    // authority. Async navigation separately pins the versioned key grammar.
    /^ {4}(?:shift\+←|⇧←|⌥\+?↑) to answer$/u.test(rows[2]!);
}

type CodexStatusEvidenceInventory =
  | {
      status: "ok";
      entries: readonly TerminalNativeInspectionEvidenceInventoryEntry[];
    }
  | {
      status: "ambiguous";
      reason: string;
    };

function codexStatusEvidenceInventory(
  screen: string
): CodexStatusEvidenceInventory {
  const allLines = screen.split(/\r?\n/u);
  const lines = allLines.slice(-CODEX_STATUS_EVIDENCE_SCAN_MAX_LINES);
  const counts = new Map<string, number>();
  for (let index = 0; index < lines.length; index += 1) {
    if (codexNativeCommandLine(lines[index]) !== "/status") {
      continue;
    }
    const parsed = parseCodexStatusCardAfterCommand(lines, index);
    if (parsed.status !== "observed") {
      continue;
    }
    const evidenceFingerprint = fingerprintCodexNativeInspection(parsed.region);
    const occurrenceCount = (counts.get(evidenceFingerprint) ?? 0) + 1;
    if (occurrenceCount > CODEX_STATUS_EVIDENCE_MAX_OCCURRENCES) {
      return {
        status: "ambiguous",
        reason:
          "the Codex status evidence inventory exceeds its bounded occurrence count"
      };
    }
    counts.set(evidenceFingerprint, occurrenceCount);
    if (counts.size > CODEX_STATUS_EVIDENCE_INVENTORY_MAX_ENTRIES) {
      return {
        status: "ambiguous",
        reason:
          "the Codex status evidence inventory exceeds its bounded distinct-card count"
      };
    }
  }
  return {
    status: "ok",
    entries: [...counts.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([evidenceFingerprint, occurrenceCount]) => ({
        evidenceFingerprint,
        occurrenceCount
      }))
  };
}

function validateCodexStatusEvidenceInventory(
  inventory:
    readonly TerminalNativeInspectionEvidenceInventoryEntry[] | undefined
): string | undefined {
  if (inventory === undefined) {
    return undefined;
  }
  if (!Array.isArray(inventory)) {
    return "the pre-Enter Codex status evidence inventory must be an array";
  }
  if (inventory.length > CODEX_STATUS_EVIDENCE_INVENTORY_MAX_ENTRIES) {
    return "the pre-Enter Codex status evidence inventory has too many entries";
  }
  const fingerprints = new Set<string>();
  for (const entry of inventory) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      return "the pre-Enter Codex status evidence inventory is malformed or ambiguous";
    }
    if (
      typeof entry.evidenceFingerprint !== "string" ||
      !CODEX_STATUS_EVIDENCE_FINGERPRINT.test(entry.evidenceFingerprint) ||
      typeof entry.occurrenceCount !== "number" ||
      !Number.isSafeInteger(entry.occurrenceCount) ||
      entry.occurrenceCount <= 0 ||
      entry.occurrenceCount > CODEX_STATUS_EVIDENCE_MAX_OCCURRENCES ||
      fingerprints.has(entry.evidenceFingerprint)
    ) {
      return "the pre-Enter Codex status evidence inventory is malformed or ambiguous";
    }
    fingerprints.add(entry.evidenceFingerprint);
  }
  return undefined;
}

function codexNativeCommandLine(line: string): string | undefined {
  const normalized = line
    .trim()
    .replace(/^[›»]\s*/u, "")
    .trim();
  return /^\/[a-z][a-z0-9_-]*(?:\s|$)/iu.test(normalized)
    ? normalized
    : undefined;
}

function fingerprintCodexNativeInspection(value: string): string {
  return `sha256:${createHash("sha256").update(value).digest("hex")}`;
}

export function redactCodexNativeStatusText(value: string): string {
  return redactString(value).replace(
    /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu,
    "[REDACTED EMAIL]"
  );
}

export function codexNativeStatusExcerpt(
  agentVersion: string,
  fields: readonly TerminalNativeInspectionField[]
): string {
  return [
    `OpenAI Codex v${agentVersion}`,
    ...fields.map((field) => `${field.name}: ${field.value}`)
  ].join("\n").slice(0, CODEX_STATUS_MAX_EXCERPT_LENGTH);
}

function newestCodexStatusRegion(screen: string): string | undefined {
  const lines = screen.split(/\r?\n/u);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const command = codexLifecycleCommandLine(lines[index]);
    if (command !== undefined) {
      return command === "/status"
        ? lines.slice(index).join("\n")
        : undefined;
    }
  }
  return undefined;
}

function codexLifecycleCommandLine(line: string): string | undefined {
  const normalized = line
    .trim()
    .replace(/^[›»│]\s*/u, "")
    .replace(/\s*│$/u, "")
    .trim();
  return /^\/(?:status|clear|resume)(?:\s|$)/u.test(normalized)
    ? normalized
    : undefined;
}


export const codexTerminalAgentAdapter = createCodexTerminalAgentAdapter();

export function inspectCodexScreen(options: TerminalScreenInspectionOptions): TerminalScreenInspection {
  const detectedApproval = detectCodexApprovalPrompt(options.screen, options.runtime?.agentVersion);
  const blocked = isCodexApprovalPromptVisible(options.screen);
  const approval: TerminalApprovalInspection = detectedApproval.approvable
    ? {
        blocked: true,
        approvable: true,
        promptKind: detectedApproval.promptKind,
        command: detectedApproval.command,
        promptEvidence: detectedApproval.promptEvidence,
        choices: detectedApproval.choices,
        action: {
          decision: "approve_once",
          mode: "keys",
          keys: detectedApproval.keys,
          label: detectedApproval.label
        }
      }
    : {
        blocked,
        approvable: false,
        reason: detectedApproval.reason,
        promptKind: detectedApproval.promptKind,
        command: detectedApproval.command
      };
  const activity = detectCodexActivityState(
    options.screen,
    detectedApproval,
    options.runtime?.agentVersion
  );
  const screenExcerpt = codexScreenExcerpt(options.screen, options.maxExcerptLength ?? 4000);
  const completion = activity.state === "idle" &&
      !codexFullscreenActivityCandidate(options.runtime?.agentVersion)
    ? detectCodexScreenCompletion({
        screen: screenExcerpt,
        requestText: options.requestText,
        screenChangedSinceSend: options.screenChangedSinceSend
      })
    : undefined;

  return {
    activity,
    approval,
    screenExcerpt,
    completion
  };
}

function codexManualDecision(screen: string): CodexApprovalPromptDetection | undefined {
  if (codexFolderTrustPromptVisible(screen)) {
    return {
      approvable: false,
      reason: "Codex folder access requires a direct user decision in the original terminal; AKK cannot grant saved folder trust",
      promptKind: "folder_trust"
    };
  }
  if (codexCenteredFullAccessVisible(screen)) {
    return {
      approvable: false,
      reason: "Codex is confirming Full Access in the terminal",
      promptKind: "full_access_confirmation"
    };
  }
  const userVerification = codexUserVerificationSurface(screen);
  if (userVerification !== undefined) {
    return {
      approvable: false,
      reason: userVerification === "waiting"
        ? "Codex is waiting for native user verification"
        : "Codex native user verification requires direct user presence",
      promptKind: "user_verification"
    };
  }
}

export function detectCodexApprovalPrompt(screen: string, agentVersion?: string): CodexApprovalPromptDetection {
  const manual = codexManualDecision(screen);
  if (manual) return manual;
  const prompt = codexApprovalPromptRegion(screen);
  if (!prompt.visible) {
    return {
      approvable: false,
      reason: prompt.reason
    };
  }
  if (!("region" in prompt)) {
    return {
      approvable: false,
      reason: prompt.reason
    };
  }

  // 0.167 uses the same painted command dialog for normal and humanCommand
  // requests. Screen text cannot prove the native kind; use the structured
  // backend path or ask the person, never press a key through this ambiguity.
  const version = /^(\d+)\.(\d+)\.(\d+)$/u.exec(agentVersion ?? "");
  if (prompt.marker === "Would you like to run the following command?" && version &&
      (Number(version[1]) > 0 || Number(version[2]) >= 167)) {
    return { approvable: false, promptKind: "run_command", command: commandFromApprovalRegion(prompt.region),
      reason: "Codex command approval needs its exact native approval kind; use backend approval or handle it in the original CLI" };
  }

  const options = prompt.region.split("\n")
    .map(parseCodexApprovalOption)
    .filter((option): option is CodexApprovalOptionRow => Boolean(option));
  const primary = options.find((option) => option.number === 1);
  if (!primary) {
    return {
      approvable: false,
      reason: "no primary approve option with a shortcut was detected",
      ...approvalCandidateFromPrompt(prompt.marker, prompt.region)
    };
  }
  const key = primary.shortcut;
  if (key !== "y" || !isCodexOneTimeApprovalChoice(primary.label)) {
    return {
      approvable: false,
      reason: key !== "y"
        ? `primary approval shortcut is ${key}, not y`
        : "primary Codex approval label is not a proven one-time choice",
      ...approvalCandidateFromPrompt(prompt.marker, prompt.region)
    };
  }
  const rejectOptions = options.filter((option) =>
    isCodexRejectChoice(option.label) &&
    codexApprovalShortcutKeys(option.shortcut) !== undefined
  );
  const reject = rejectOptions.length === 1 ? rejectOptions[0] : undefined;
  const rejectKeys = reject
    ? codexApprovalShortcutKeys(reject.shortcut)
    : undefined;
  return {
    approvable: true,
    key,
    keys: [key],
    label: primary.label,
    choices: [{
      decision: "approve_once",
      mode: "keys",
      keys: [key],
      label: primary.label
    }, ...(reject && rejectKeys ? [{
      decision: "reject" as const,
      mode: "keys" as const,
      keys: rejectKeys,
      label: reject.label
    }] : [])],
    promptEvidence: terminalApprovalPromptEvidence(
      "codex-approval-prompt-v1",
      prompt.region
    ),
    ...approvalCandidateFromPrompt(prompt.marker, prompt.region)
  };
}

export function isCodexApprovalPromptVisible(screen: string): boolean {
  return codexManualDecision(screen) !== undefined ||
    codexApprovalPromptRegion(screen).visible;
}

export function detectCodexActivityState(
  screen: string,
  approval = detectCodexApprovalPrompt(screen),
  agentVersion?: string
): { state: "awaiting_approval" | "working" | "idle" | "unknown"; reason: string } {
  if (approval.approvable || isCodexApprovalPromptVisible(screen)) {
    return {
      state: "awaiting_approval",
      reason: approval.promptKind === "folder_trust"
        ? "current Codex folder access dialog requires a direct user decision"
        : "current Codex approval prompt is visible"
    };
  }

  const tailLines = screen.trimEnd().split(/\r?\n/).slice(-30);
  const workingLine = tailLines.find((line) => isCodexWorkingLine(line) ||
    isCodexPaginatedReadCandidate(agentVersion) && isCodex159ActivityRow(line.trimEnd()));
  if (workingLine) {
    return {
      state: "working",
      reason: `Codex working marker detected: ${redactString(workingLine.trim())}`
    };
  }

  const idleLine = codexIdlePromptLine(tailLines.slice(-6), agentVersion);
  if (idleLine) {
    return {
      state: "idle",
      reason: "Codex input prompt detected"
    };
  }

  return {
    state: "unknown",
    reason: "no current Codex working, idle, or approval marker was detected in the terminal screen"
  };
}

export function codexScreenExcerpt(screen: string, maxLength = 4000): string {
  const lines = screen.trimEnd().split(/\r?\n/);
  const excerpt = lines.slice(Math.max(0, lines.length - 80)).join("\n");
  return redactString(excerpt).slice(-maxLength);
}

export function detectCodexScreenCompletion({
  screen,
  requestText,
  screenChangedSinceSend
}: {
  screen: string;
  requestText?: string;
  screenChangedSinceSend?: boolean;
}): TerminalCompletionEvidence | undefined {
  const request = requestText?.trim() ?? "";
  const promptEnd = request ? whitespaceInsensitiveMatchEnd(screen, request) : undefined;
  const afterPrompt = promptEnd === undefined ? undefined : screen.slice(promptEnd);
  const completionBoundary = afterPrompt === undefined
    ? undefined
    : codexCompletionBoundary(afterPrompt);
  const completionText = afterPrompt === undefined
    ? screenChangedSinceSend
      ? latestCompletedCodexSegment(screen)
      : undefined
    : completionBoundary === undefined
      ? afterPrompt
      : afterPrompt.slice(0, completionBoundary);
  if (completionText === undefined) {
    return undefined;
  }
  const cleaned = cleanCodexTerminalScreenText(completionText);
  const hasCompletionEvidence = promptEnd === undefined || completionBoundary !== undefined || /[•└]/u.test(cleaned ?? "");
  if (!cleaned || cleaned.length < 40 || !hasCompletionEvidence) {
    return undefined;
  }

  return {
    source: "screen",
    text: truncateText(redactString(cleaned), 4000),
    confidence: "screen_only"
  };
}

export function detectCodexDurableCompletion(
  request: TerminalDurableCompletionRequest
): TerminalCompletionEvidence | undefined {
  const context = asForkContextPackage(request.context);
  const threshold = validTimestampMs(request.startedAt);
  const expectedRequestHash = request.requestHash ?? requestFingerprint(request.requestText);
  if (!context || threshold === undefined || !expectedRequestHash) {
    return undefined;
  }

  const turn = [...context.turns]
    .reverse()
    .find((candidate) => {
      const userTimestamp = validTimestampMs(candidate.userTimestamp);
      const completedAt = validTimestampMs(candidate.completedAt);
      return candidate.userTextHash === expectedRequestHash &&
        userTimestamp !== undefined &&
        completedAt !== undefined &&
        userTimestamp >= threshold &&
        completedAt >= userTimestamp &&
        Boolean(candidate.lastAssistantMessage);
    });
  if (!turn?.lastAssistantMessage) {
    return undefined;
  }
  return {
    source: "durable",
    text: turn.lastAssistantMessage,
    timestamp: turn.completedAt,
    id: turn.turnId,
    confidence: "high",
    metadata: {
      match: "rollout_task_complete",
      userTimestamp: turn.userTimestamp,
      session: context.source
    }
  };
}

function codexApprovalPromptRegion(screen: string):
  | { visible: true; region: string; marker: string }
  | { visible: true; reason: string; marker: string }
  | { visible: false; reason: string } {
  const approvalMarkers = [
    "Would you like to run the following command?",
    "Would you like to make the following edits?",
    "Would you like to grant these permissions?"
  ];
  const lines = normalizeTerminalApprovalPromptRegion(screen).split("\n");
  const markerRows = lines.flatMap((line, index) => {
    const trimmed = line.trim();
    const marker = approvalMarkers.find((candidate) => trimmed === candidate) ??
      (/^.+ needs your approval\.$/u.test(trimmed) ? trimmed : undefined);
    return marker ? [{ index, marker }] : [];
  });
  if (markerRows.length > 1) {
    return {
      visible: true,
      marker: markerRows.at(-1)?.marker ?? "",
      reason:
        "multiple Codex approval markers are ambiguous; resolve the dialog manually"
    };
  }
  const currentMarker = markerRows[0];
  const markerIndex = currentMarker?.index ?? -1;
  const matchedMarker = currentMarker?.marker ?? "";

  if (markerIndex < 0) {
    return {
      visible: false,
      reason: "no Codex approval prompt was detected in the terminal screen"
    };
  }

  const candidateLines = lines.slice(markerIndex);
  const staleLine = candidateLines.slice(1).find((line) => isPostApprovalActivityLine(line));
  if (staleLine) {
    return {
      visible: false,
      reason: "Codex approval prompt appears stale after later terminal activity"
    };
  }
  const parsed = parseCodexApprovalMenu(candidateLines);
  if (!parsed.ok) {
    return {
      visible: true,
      marker: matchedMarker,
      reason: parsed.reason
    };
  }

  return {
    visible: true,
    region: candidateLines.slice(0, parsed.evidenceEndIndex + 1).join("\n"),
    marker: matchedMarker
  };
}

/**
 * Codex 0.155 user verification is intentionally distinct from the ordinary
 * approval state machine. Recognize only its closed prompt/waiting shapes so
 * AKK can report the terminal as blocked without ever exposing approval keys.
 * Line wrapping is normalized because Ratatui wraps the fixed labels and
 * footer at narrow viewport widths. The exact option/footer or waiting/footer
 * suffix remains sufficient when a short viewport clips the title and Server
 * rows; arbitrary prompt content remains ignored.
 */
function codexUserVerificationSurface(
  screen: string
): "prompt" | "waiting" | undefined {
  const lines = normalizeTerminalApprovalPromptRegion(screen)
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) {
    return undefined;
  }

  const waitingIndex = lines.lastIndexOf(
    CODEX_USER_VERIFICATION_WAITING_MARKER
  );
  if (waitingIndex >= 0) {
    const waiting = lines.slice(waitingIndex).join(" ").replace(/\s+/gu, " ");
    if (waiting.endsWith(` ${CODEX_USER_VERIFICATION_WAITING_FOOTER}`)) {
      return "waiting";
    }
  }

  const normalized = lines.join(" ").replace(/\s+/gu, " ");
  if (CODEX_USER_VERIFICATION_PROMPT_SUFFIX.test(normalized)) {
    return "prompt";
  }
  return undefined;
}

interface CodexApprovalOptionRow {
  number: number;
  label: string;
  shortcut: string;
}

function isCodexOneTimeApprovalChoice(label: string): boolean {
  return /^(?:Yes|Yes, (?:proceed|allow|provide the requested info|grant these permissions for this turn))$/iu
    .test(label);
}

function isCodexRejectChoice(label: string): boolean {
  return /^(?:No|No, (?:and tell Codex what to do differently|but continue without it|continue without permissions))$/iu
    .test(label);
}

function codexApprovalShortcutKeys(
  shortcut: string
): readonly string[] | undefined {
  return /^[a-z]$/u.test(shortcut) && shortcut !== "y"
    ? [shortcut]
    : undefined;
}

function parseCodexApprovalOption(line: string): CodexApprovalOptionRow | undefined {
  const match = CODEX_EXACT_APPROVAL_OPTION.exec(line);
  if (!match) {
    return undefined;
  }
  const number = Number(match[1]);
  const label = match[2].trim();
  const shortcut = match[3].trim().toLowerCase();
  return Number.isSafeInteger(number) && number > 0 && label && shortcut
    ? { number, label, shortcut }
    : undefined;
}

function parseCodexApprovalMenu(
  candidateLines: readonly string[]
):
  | { ok: true; evidenceEndIndex: number }
  | { ok: false; reason: string } {
  const primaryIndexes = candidateLines.flatMap((line, index) => {
    const option = parseCodexApprovalOption(line);
    return option?.number === 1 &&
        /^Yes(?:\b|,)/iu.test(option.label) &&
        option.shortcut === "y"
      ? [index]
      : [];
  });
  if (primaryIndexes.length !== 1) {
    return {
      ok: false,
      reason: primaryIndexes.length === 0
        ? "no exact primary Codex approve option was detected"
        : "multiple primary Codex approve options are ambiguous"
    };
  }

  const primaryIndex = primaryIndexes[0];
  const options: Array<CodexApprovalOptionRow & { index: number }> = [];
  for (let index = primaryIndex; index < candidateLines.length; index += 1) {
    const option = parseCodexApprovalOption(candidateLines[index]);
    if (!option) {
      break;
    }
    if (option.number !== options.length + 1) {
      return {
        ok: false,
        reason: "Codex approval choices are duplicated or out of order"
      };
    }
    options.push({ ...option, index });
  }
  const finalOption = options.at(-1);
  if (
    options.length < 2 ||
    !finalOption ||
    !/^(?:No|Cancel)(?:\b|,)/iu.test(finalOption.label) ||
    finalOption.shortcut === "y"
  ) {
    return {
      ok: false,
      reason: "Codex approval prompt has no exact final reject or cancel choice"
    };
  }

  let evidenceEndIndex = finalOption.index;
  let trailingIndex = finalOption.index + 1;
  while (
    trailingIndex < candidateLines.length &&
    !candidateLines[trailingIndex].trim()
  ) {
    trailingIndex += 1;
  }
  if (
    trailingIndex < candidateLines.length &&
    CODEX_APPROVAL_FOOTER.test(candidateLines[trailingIndex])
  ) {
    evidenceEndIndex = trailingIndex;
    trailingIndex += 1;
  }
  if (
    candidateLines.slice(trailingIndex).some((line) =>
      line.trim() && !CODEX_APPROVAL_DECORATION.test(line)
    )
  ) {
    return {
      ok: false,
      reason:
        "text after the bounded Codex approval prompt is not safely attributable to the current dialog"
    };
  }
  return { ok: true, evidenceEndIndex };
}

function approvalCandidateFromPrompt(marker: string, region: string): { promptKind: string; command?: string } {
  const promptKind = marker === "Would you like to run the following command?"
    ? "run_command"
    : marker === "Would you like to make the following edits?"
      ? "file_edit"
      : marker === "Would you like to grant these permissions?"
        ? "grant_permissions"
        : "unknown";
  return {
    promptKind,
    command: promptKind === "run_command" ? commandFromApprovalRegion(region) : undefined
  };
}

function commandFromApprovalRegion(region: string): string | undefined {
  const lines = region.split(/\r?\n/);
  const commandStart = lines.findIndex((line) => /^\s*\$\s+/u.test(line));
  if (commandStart < 0) {
    return undefined;
  }

  const parts: string[] = [];
  for (let index = commandStart; index < lines.length; index += 1) {
    const line = lines[index];
    if (
      index > commandStart &&
      (
        !line.trim() ||
        CODEX_NUMBERED_OPTION.test(line) ||
        /Press enter to confirm/u.test(line)
      )
    ) {
      break;
    }
    parts.push(index === commandStart ? line.replace(/^\s*\$\s+/u, "").trim() : line.trim());
  }
  const command = parts.filter(Boolean).join(" ").trim();
  return command ? redactString(command) : undefined;
}

function isPostApprovalActivityLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) {
    return false;
  }
  if (/^✔\s+You approved\b/u.test(trimmed)) {
    return true;
  }
  if (CODEX_PROMPT_ACTIVITY.test(trimmed)) {
    return true;
  }
  if (/^•\s+(Working|Ran|Explored|Edited|Read|Called|Searching|Planning|Updated|Added|Deleted|Modified|Running|Thinking)\b/u.test(trimmed)) {
    return true;
  }
  return /^─\s*Worked for\b/u.test(trimmed);
}

function isCodexWorkingLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) {
    return false;
  }
  if (/^•\s+Working\b/u.test(trimmed) && (/\besc to interrupt\b/u.test(trimmed) || trimmed === "• Working")) {
    return true;
  }
  if (/^•\s+Waiting for background terminals?\b(?:\s*·|$)/u.test(trimmed)) {
    return true;
  }
  return /^\d+\s+background terminals? running\b/u.test(trimmed) && /\/(?:ps|stop)\b/u.test(trimmed);
}

function codexIdlePromptLine(
  lines: readonly string[],
  agentVersion?: string
): string | undefined {
  const fullscreenIdle = codexFullscreenIdlePromptLine(lines, agentVersion);
  if (fullscreenIdle !== undefined) return fullscreenIdle;
  // A changed fullscreen footer or unknown overlay must not fall through to
  // the legacy bare-prompt heuristic and become an apparent stable idle.
  if (isCodexPaginatedReadCandidate(agentVersion)) return undefined;
  if (
    agentVersion !== undefined &&
    CODEX_ASTRA_SPARKLE_AGENT_VERSIONS.has(agentVersion)
  ) {
    const sparkleIdle = codexAstraSparkleIdlePromptLine(lines);
    if (sparkleIdle !== undefined) {
      return sparkleIdle;
    }
  }

  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trimEnd();
    if (
      !CODEX_COMPOSER_LINE.test(line) ||
      CODEX_NUMBERED_OPTION.test(line)
    ) {
      continue;
    }

    const composerText = line.slice(1).trim();
    if (!composerText) {
      return line;
    }

    const trailingContent = lines
      .slice(index + 1)
      .map((candidate) => candidate.trim())
      .filter(Boolean);
    // The dedicated closed grammar above is the only Braille-bearing idle
    // frame we recognize. A draft, unknown glyph, or partial animation must
    // not fall through to the legacy broad prompt-plus-footer heuristic.
    if (
      CODEX_BRAILLE_CHARACTER.test(line) ||
      trailingContent.some((candidate) => CODEX_BRAILLE_CHARACTER.test(candidate))
    ) {
      continue;
    }
    if (
      trailingContent.length > 0 &&
      trailingContent.every((candidate) => CODEX_FOOTER_LINE.test(candidate))
    ) {
      return line;
    }
  }
  return undefined;
}

function codexFullscreenIdlePromptLine(
  lines: readonly string[],
  agentVersion?: string
): string | undefined {
  if (!agentVersion || !codexFullscreenActivityCandidate(agentVersion)) {
    return undefined;
  }
  if (isCodexPaginatedReadCandidate(agentVersion)) {
    const frame = captureCodexFullscreenComposerFrame(lines.join("\n"), agentVersion);
    return frame && (frame.hasShortcutFooter || frame.hasContextFooter) &&
      ["", "Ask Codex to do anything"].includes(frame.composerText)
      ? frame.plainLines[frame.composerIndex]
      : undefined;
  }
  const reversedIndex = [...lines].reverse().findIndex((line) =>
    /^[›»] Ask Codex to do anything\s*$/u.test(line)
  );
  if (reversedIndex < 0) return undefined;
  const composerIndex = lines.length - 1 - reversedIndex;
  const footer = lines.slice(composerIndex + 1)
    .filter((line) => line.trim()).map((line) => line.trimEnd());
  return footer.length === 2 &&
    CODEX_FULLSCREEN_MODEL_FOOTER.test(footer[0]!) &&
    CODEX_FULLSCREEN_SHORTCUT_FOOTER.test(footer[1]!)
    ? lines[composerIndex]
    : undefined;
}

function codexAstraSparkleIdlePromptLine(
  lines: readonly string[]
): string | undefined {
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trimEnd();
    if (!CODEX_ASTRA_SPARKLE_IDLE_COMPOSER.test(line)) {
      continue;
    }

    const trailingContent = lines
      .slice(index + 1)
      .map((candidate) => candidate.trim())
      .filter(Boolean);
    const footer = trailingContent.at(-1);
    const decoration = trailingContent.slice(0, -1);
    if (
      footer !== undefined &&
      !footer.includes("…") &&
      !footer.endsWith("...") &&
      CODEX_ASTRA_COMPLETE_FOOTER.test(footer) &&
      decoration.length <= 2 &&
      decoration.every((candidate) =>
        CODEX_ASTRA_SPARKLE_ONLY_LINE.test(candidate) &&
        CODEX_ASTRA_SPARKLE_GLYPH.test(candidate)
      ) &&
      (
        CODEX_ASTRA_SPARKLE_GLYPH.test(line) ||
        decoration.some((candidate) => CODEX_ASTRA_SPARKLE_GLYPH.test(candidate))
      )
    ) {
      return line;
    }
  }
  return undefined;
}

function whitespaceInsensitiveMatchEnd(text: string, expected: string): number | undefined {
  const normalizedExpected = expected.replace(/\s/gu, "");
  if (!normalizedExpected) {
    return undefined;
  }

  let normalizedText = "";
  const sourceEnds: number[] = [];
  for (let index = 0; index < text.length;) {
    const codePoint = text.codePointAt(index);
    if (codePoint === undefined) {
      break;
    }
    const character = String.fromCodePoint(codePoint);
    if (!/\s/u.test(character)) {
      normalizedText += character;
      for (let codeUnit = 0; codeUnit < character.length; codeUnit += 1) {
        sourceEnds.push(index + character.length);
      }
    }
    index += character.length;
  }

  const matchIndex = normalizedText.lastIndexOf(normalizedExpected);
  if (matchIndex < 0) {
    return undefined;
  }
  return sourceEnds[matchIndex + normalizedExpected.length - 1];
}

function latestCompletedCodexSegment(text: string): string | undefined {
  const matches = [...text.matchAll(/^[ \t]*[─━-]+\s+Worked for\b.*$/gmu)];
  const completion = matches.at(-1);
  if (completion?.index === undefined) {
    return undefined;
  }

  const previousCompletion = matches.at(-2);
  let start = previousCompletion?.index === undefined
    ? 0
    : previousCompletion.index + previousCompletion[0].length;
  const beforeCompletion = text.slice(0, completion.index);
  const turnPrompt = [...beforeCompletion.matchAll(CODEX_TRANSCRIPT_PROMPT_LINE)]
    .find((candidate) => candidate.index !== undefined && candidate.index >= start);
  if (turnPrompt?.index !== undefined) {
    start = turnPrompt.index + turnPrompt[0].length;
  }
  return text.slice(start, completion.index);
}

function codexCompletionBoundary(text: string): number | undefined {
  const matches = [...text.matchAll(/^[ \t]*[─━-]+\s+Worked for\b.*$/gmu)];
  return matches.at(-1)?.index;
}

function cleanCodexTerminalScreenText(text: string): string | undefined {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+$/u, ""))
    .filter((line) => {
      const trimmed = line.trim();
      return trimmed &&
        !CODEX_SKILLS_HINT.test(trimmed) &&
        !/^gpt-[\w.-]+/u.test(trimmed) &&
        !/^[-\w.]+ default ·/u.test(trimmed);
    });
  const cleaned = lines.join("\n").trim();
  return cleaned || undefined;
}

function asForkContextPackage(value: unknown): ForkContextPackage | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const context = value as Partial<ForkContextPackage>;
  return context.source && Array.isArray(context.turns)
    ? context as ForkContextPackage
    : undefined;
}

function validTimestampMs(value: string | undefined): number | undefined {
  const parsed = Date.parse(String(value ?? ""));
  return Number.isFinite(parsed) ? parsed : undefined;
}

function requestFingerprint(value: string | undefined): string | undefined {
  const text = String(value ?? "").replace(/\s+/gu, " ").trim();
  return text ? createHash("sha256").update(text).digest("hex") : undefined;
}

function truncateText(text: string, maxLength: number): string {
  if (text.length <= maxLength) {
    return text;
  }
  return `${text.slice(0, Math.max(0, maxLength - 15)).trimEnd()}... [truncated]`;
}
