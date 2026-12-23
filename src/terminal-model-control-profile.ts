import type {
  ExecutorKind
} from "./executors.js";
import { captureCodexFullscreenComposerFrame } from "./codex-fullscreen-composer-proof.js";
import { isValidClaudeSemanticVersion } from "./claude-lifecycle-compatibility.js";

/**
 * Native model-control behavior profiles with exact tested versions and a
 * structurally verified, best-effort Claude fallback.
 *
 * Keep every version/profile pairing here. Callers must consume this registry
 * instead of independently deciding that a running TUI is compatible.
 */
export const TERMINAL_MODEL_CONTROL_PROFILE_IDS = Object.freeze({
  codex: "codex-model-control-0.154.0",
  codex01551: "codex-model-control-0.155.1",
  codex01580: "codex-model-control-0.158.0",
  codex01590: "codex-model-control-0.159.0",
  codex01592: "codex-model-control-0.159.2",
  codex01593: "codex-model-control-0.159.3",
  codex01600: "codex-model-control-0.160.0",
  codex01621: "codex-model-control-0.162.1",
  codex01640: "codex-model-control-0.164.0",
  codex01650: "codex-model-control-0.165.0",
  codex01660: "codex-model-control-0.166.0",
  codex01670: "codex-model-control-0.167.0",
  codex01690: "codex-model-control-0.169.0",
  codex01700: "codex-model-control-0.170.0",
  codex01710: "codex-model-control-0.171.0",
  codex01730: "codex-model-control-0.173.0",
  codex01750: "codex-model-control-0.175.0",
  codex01773: "codex-model-control-0.177.3",
  codex01800: "codex-model-control-0.180.0",
  claude: "claude-model-control-2.1.266",
  claude21285: "claude-model-control-2.1.285"
} as const);

export type TerminalModelControlBehaviorProfile =
  typeof TERMINAL_MODEL_CONTROL_PROFILE_IDS[keyof
    typeof TERMINAL_MODEL_CONTROL_PROFILE_IDS] | `claude-model-control-best-effort-${string}`;

export type TerminalModelControlScope =
  | "current_session"
  | "current_and_new_sessions";

export interface TerminalModelControlCapabilities {
  readonly status: "supported" | "unsupported" | "unknown";
  readonly agentVersion?: string;
  readonly behaviorProfile?: string;
  readonly scope?: TerminalModelControlScope;
  readonly modelSelection: boolean;
  readonly reasoningEffortSelection: boolean;
  readonly reason: string;
}

export interface TerminalModelControlPlan {
  readonly behaviorProfile: TerminalModelControlBehaviorProfile;
  readonly command: "/model";
  readonly scope: TerminalModelControlScope;
  readonly requiresIdle: true;
  readonly requiresExactEmptyComposer: true;
}

export interface TerminalModelControlProfile {
  readonly agent: ExecutorKind;
  readonly agentVersion: string;
  readonly behaviorProfile: TerminalModelControlBehaviorProfile;
  readonly plan: TerminalModelControlPlan;
  readonly supportsZeroRolloutPhysicalAuthority: boolean;
  readonly supportsResidualContinuation: boolean;
  readonly supportsResidualRepair: boolean;
  /** Exact native slash-completion rows accepted before dispatching Enter. */
  readonly slashCompletionRows: readonly string[];
  /**
   * Whether an exact styled Composer/popup may prove the slash surface without
   * the legacy viewport-wide background paint. Keep this version-profiled:
   * identical visible completion text does not imply identical TUI authority.
   */
  readonly allowsStyledSlashPopupWithoutViewportPaint: boolean;
  readonly reason: string;
}

export const CODEX_MODEL_CONTROL_AGENT_VERSION = "0.154.0";
export const CODEX_MODEL_CONTROL_AGENT_VERSIONS = Object.freeze([
  CODEX_MODEL_CONTROL_AGENT_VERSION,
  "0.155.1",
  "0.158.0",
  "0.159.0",
  "0.159.2",
  "0.159.3",
  "0.160.0",
  "0.162.1",
  "0.164.0",
  "0.165.0",
  "0.166.0",
  "0.167.0",
  "0.169.0",
  "0.170.0",
  "0.171.0",
  "0.173.0",
  "0.175.0",
  "0.177.3",
  "0.180.0"
] as const);
export type CodexModelControlAgentVersion =
  typeof CODEX_MODEL_CONTROL_AGENT_VERSIONS[number];
export const CLAUDE_MODEL_CONTROL_AGENT_VERSION = "2.1.266";

export function isCodexModelControlAgentVersion(
  value: string
): value is CodexModelControlAgentVersion {
  return (CODEX_MODEL_CONTROL_AGENT_VERSIONS as readonly string[]).includes(value);
}

const MODEL_CONTROL_PROFILES: readonly TerminalModelControlProfile[] =
  Object.freeze([
    Object.freeze({
      agent: "codex",
      agentVersion: CODEX_MODEL_CONTROL_AGENT_VERSION,
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex,
        command: "/model",
        scope: "current_and_new_sessions",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: true,
      supportsResidualContinuation: true,
      supportsResidualRepair: true,
      slashCompletionRows: Object.freeze([
        "  /model  choose what model and reasoning effort to use"
      ]),
      allowsStyledSlashPopupWithoutViewportPaint: false,
      reason:
        `Codex ${CODEX_MODEL_CONTROL_AGENT_VERSION} /model control changes the ` +
        "current session and persisted defaults"
    }),
    Object.freeze({
      agent: "codex",
      agentVersion: CODEX_MODEL_CONTROL_AGENT_VERSIONS[1],
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01551,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01551,
        command: "/model",
        scope: "current_and_new_sessions",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: true,
      supportsResidualContinuation: true,
      supportsResidualRepair: true,
      slashCompletionRows: Object.freeze([
        "  /model  choose what model and reasoning effort to use"
      ]),
      allowsStyledSlashPopupWithoutViewportPaint: true,
      reason:
        `Codex ${CODEX_MODEL_CONTROL_AGENT_VERSIONS[1]} /model control changes the ` +
        "current session and persisted defaults"
    }),
    Object.freeze({
      agent: "codex",
      agentVersion: "0.158.0",
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01580,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01580,
        command: "/model",
        scope: "current_and_new_sessions",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: true,
      supportsResidualContinuation: true,
      supportsResidualRepair: true,
      slashCompletionRows: Object.freeze([
        "› /model  choose what model and reasoning effort to use"
      ]),
      allowsStyledSlashPopupWithoutViewportPaint: true,
      reason:
        "Codex 0.158.0 fullscreen /model uses display labels and an explicit " +
        "default/session scope footer; the typed path selects persisted defaults"
    }),
    Object.freeze({
      agent: "codex",
      agentVersion: "0.159.0",
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01590,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01590,
        command: "/model",
        scope: "current_and_new_sessions",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: true,
      supportsResidualContinuation: true,
      supportsResidualRepair: true,
      slashCompletionRows: Object.freeze([
        "› /model  choose what model and reasoning effort to use"
      ]),
      allowsStyledSlashPopupWithoutViewportPaint: true,
      reason:
        "Codex 0.159.0 fullscreen /model uses display labels and an explicit " +
        "default/session scope footer; the typed path selects persisted defaults"
    }),
    ...([
      ["0.159.2", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01592],
      ["0.159.3", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01593],
      ["0.160.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01600],
      ["0.162.1", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01621],
      ["0.164.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01640],
      ["0.165.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01650],
      ["0.166.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01660],
      ["0.167.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01670],
      ["0.169.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01690],
      ["0.170.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01700],
      ["0.171.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01710],
      ["0.173.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01730],
      ["0.175.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01750],
      ["0.177.3", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01773],
      ["0.180.0", TERMINAL_MODEL_CONTROL_PROFILE_IDS.codex01800]
    ] as const).map(([agentVersion, behaviorProfile]) => Object.freeze({
      agent: "codex" as const,
      agentVersion,
      behaviorProfile,
      plan: Object.freeze({
        behaviorProfile,
        command: "/model" as const,
        scope: "current_and_new_sessions" as const,
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: true,
      supportsResidualContinuation: true,
      supportsResidualRepair: true,
      slashCompletionRows: Object.freeze(agentVersion === "0.180.0" ? [] : [
        "› /model  choose what model and reasoning effort to use"
      ]),
      allowsStyledSlashPopupWithoutViewportPaint: true,
      reason:
        `Codex ${agentVersion} fullscreen /model uses display labels and an explicit ` +
        "default/session scope footer; the typed path selects persisted defaults"
    })),
    Object.freeze({
      agent: "claude",
      agentVersion: CLAUDE_MODEL_CONTROL_AGENT_VERSION,
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.claude,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.claude,
        command: "/model",
        scope: "current_session",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: false,
      supportsResidualContinuation: false,
      supportsResidualRepair: false,
      slashCompletionRows: Object.freeze([]),
      allowsStyledSlashPopupWithoutViewportPaint: false,
      reason:
        `Claude Code ${CLAUDE_MODEL_CONTROL_AGENT_VERSION} /model supports the ` +
        "explicit session-only selection path"
    }),
    Object.freeze({
      agent: "claude",
      agentVersion: "2.1.285",
      behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.claude21285,
      plan: Object.freeze({
        behaviorProfile: TERMINAL_MODEL_CONTROL_PROFILE_IDS.claude21285,
        command: "/model",
        scope: "current_session",
        requiresIdle: true,
        requiresExactEmptyComposer: true
      }),
      supportsZeroRolloutPhysicalAuthority: false,
      supportsResidualContinuation: false,
      supportsResidualRepair: false,
      slashCompletionRows: Object.freeze([]),
      allowsStyledSlashPopupWithoutViewportPaint: false,
      reason:
        `Claude Code 2.1.285 /model supports the ` +
        "explicit session-only selection path"
    })
  ] satisfies readonly TerminalModelControlProfile[]);

export function terminalModelControlProfiles():
readonly TerminalModelControlProfile[] {
  return MODEL_CONTROL_PROFILES;
}

export function terminalModelControlProfileFor(
  agent: ExecutorKind,
  agentVersion: string | undefined
): TerminalModelControlProfile | undefined {
  const version = nonBlank(agentVersion);
  if (!version) return undefined;
  const verified = MODEL_CONTROL_PROFILES.find((profile) =>
    profile.agent === agent && profile.agentVersion === version
  );
  return verified ?? (agent === "claude" ? claudeBestEffortModelControlProfile(version) : undefined);
}

/** A version does not prove the UI. Every input still requires the live, exact
 * Claude picker/footer and empty-composer evidence enforced by the transaction. */
function claudeBestEffortModelControlProfile(version: string): TerminalModelControlProfile | undefined {
  if (!isValidClaudeSemanticVersion(version)) return undefined;
  const tested = MODEL_CONTROL_PROFILES.find(profile => profile.behaviorProfile === TERMINAL_MODEL_CONTROL_PROFILE_IDS.claude21285)!;
  const behaviorProfile = `claude-model-control-best-effort-${version}` as const;
  return { ...tested, agentVersion: version, behaviorProfile,
    plan: { ...tested.plan, behaviorProfile },
    reason: `Claude Code ${version} has not been regression-tested for model control; ` +
      "use the session-only path only when the live picker, choices and scope footer are verified" };
}

function profileForBehavior(behaviorProfile: string): TerminalModelControlProfile | undefined {
  const verified = MODEL_CONTROL_PROFILES.find(profile => profile.behaviorProfile === behaviorProfile);
  if (verified) return verified;
  const prefix = "claude-model-control-best-effort-";
  if (!behaviorProfile.startsWith(prefix)) return undefined;
  const profile = terminalModelControlProfileFor("claude", behaviorProfile.slice(prefix.length));
  return profile?.behaviorProfile === behaviorProfile ? profile : undefined;
}

export function terminalModelControlProfileForPlan(
  plan: TerminalModelControlPlan
): TerminalModelControlProfile | undefined {
  const profile = profileForBehavior(plan.behaviorProfile);
  return profile && samePlan(profile.plan, plan) ? profile : undefined;
}

export function terminalModelControlPlanConforms(input: {
  readonly agent: ExecutorKind;
  readonly agentVersion: string | undefined;
  readonly plan: TerminalModelControlPlan;
}): boolean {
  const profile = terminalModelControlProfileFor(
    input.agent,
    input.agentVersion
  );
  return profile !== undefined && samePlan(profile.plan, input.plan);
}

export function isTerminalModelControlPlanForAgent(
  plan: TerminalModelControlPlan,
  agent: ExecutorKind
): boolean {
  return terminalModelControlProfileForPlan(plan)?.agent === agent;
}

export function terminalModelControlSlashCompletionRows(
  plan: TerminalModelControlPlan,
  screen?: string
): readonly string[] {
  const profile = terminalModelControlProfileForPlan(plan);
  if (profile?.agentVersion !== "0.180.0" || !screen) return profile?.slashCompletionRows ?? [];
  // Bind the dynamic description to this frame's validated footer. The caller
  // still verifies the exact styled selection, composer and capture digest.
  const frame = captureCodexFullscreenComposerFrame(screen, profile.agentVersion);
  const footer = frame?.plainLines[frame.footerIndex];
  const label = footer && /^  ([^·]+) (?:default|low|medium|high|xhigh|max|ultra)(?: fast)? · /u.exec(footer)?.[1];
  return label ? [`› /model  ${label} · choose model and reasoning effort`] : [];
}

export function terminalModelControlAllowsStyledSlashPopupWithoutViewportPaint(
  plan: TerminalModelControlPlan
): boolean {
  return terminalModelControlProfileForPlan(plan)
    ?.allowsStyledSlashPopupWithoutViewportPaint === true;
}

export function probeTerminalModelControlProfile(
  agent: ExecutorKind,
  agentVersion: string | undefined
): TerminalModelControlCapabilities {
  const version = nonBlank(agentVersion);
  if (!version) {
    return {
      status: "unknown",
      modelSelection: false,
      reasoningEffortSelection: false,
      reason:
        `the running ${agent === "codex" ? "Codex" : "Claude Code"} ` +
        "version could not be verified"
    };
  }
  const profile = terminalModelControlProfileFor(agent, version);
  if (!profile) {
    return {
      status: "unsupported",
      agentVersion: version,
      modelSelection: false,
      reasoningEffortSelection: false,
      reason:
        `${agent === "codex" ? "Codex" : "Claude Code"} ${version} ` +
        "has no verified model-control profile"
    };
  }
  return {
    status: "supported",
    agentVersion: profile.agentVersion,
    behaviorProfile: profile.behaviorProfile,
    scope: profile.plan.scope,
    modelSelection: true,
    reasoningEffortSelection: true,
    reason: profile.reason
  };
}

export function planTerminalModelControlProfile(
  capabilities: TerminalModelControlCapabilities
): TerminalModelControlPlan {
  if (
    capabilities.status !== "supported" ||
    capabilities.modelSelection !== true ||
    capabilities.reasoningEffortSelection !== true ||
    !capabilities.behaviorProfile ||
    !capabilities.scope
  ) {
    throw new Error(capabilities.reason);
  }
  const profile = profileForBehavior(capabilities.behaviorProfile);
  if (!profile || capabilities.agentVersion && profile.agentVersion !== capabilities.agentVersion.trim()
    || profile.plan.scope !== capabilities.scope) {
    throw new Error("refusing an unprofiled terminal model-control plan");
  }
  return profile.plan;
}

function samePlan(
  left: TerminalModelControlPlan,
  right: TerminalModelControlPlan
): boolean {
  return left.behaviorProfile === right.behaviorProfile &&
    left.command === right.command &&
    left.scope === right.scope &&
    left.requiresIdle === right.requiresIdle &&
    left.requiresExactEmptyComposer === right.requiresExactEmptyComposer;
}

function nonBlank(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : undefined;
}

export function probeTerminalModelControl(
  agent: ExecutorKind,
  agentVersion: string | undefined
): TerminalModelControlCapabilities {
  return probeTerminalModelControlProfile(agent, agentVersion);
}

export function planTerminalModelControl(
  capabilities: TerminalModelControlCapabilities
): TerminalModelControlPlan {
  return planTerminalModelControlProfile(capabilities);
}
