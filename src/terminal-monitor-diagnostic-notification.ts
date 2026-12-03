import { terminalMonitorActivityFingerprint } from "./terminal-monitor-decision-policy.js";
import { createMessage, executorForConversation, isWaitingForAgentStatus,
  turnIdForConversation, type Conversation } from "./protocol.js";
import { callbackExpectedForConversation } from "./callback-route-authority.js";
import type { CallbackCliFacade } from "./callback-cli-adapter.js";
import type { PreparedCallback, CallbackExecutionResult } from "./callback-outbox-service.js";
import { redactString } from "./runtime-log.js";
import { recordValue, nonBlankString } from "./value-guards.js";
import type { TerminalMonitorPoll } from "./terminal-agent-bridge.js";
import type { TerminalCompletionEvidence } from "./terminal-agent-adapter.js";
import { claudeBackgroundContinuationMessage, claudeBackgroundViewMessage, isClaudeBackgroundView, type ClaudeBackgroundView } from "./claude-background-view.js";

/** Called under the Store/state transaction. A diagnostic never ends the Turn. */
export function prepareDetectorNotification(input: {
  conversation: Conversation;
  diagnostic: Record<string, unknown>;
  statePath: string;
  logPath: string;
  prepare: CallbackCliFacade["prepareStallNotification"];
}): { conversation: Conversation; diagnostic: Record<string, unknown>; prepared?: PreparedCallback } {
  const { conversation, diagnostic } = input;
  const delivery = recordValue(conversation.callback_notification_delivery);
  if (diagnostic.status !== "limited" || diagnostic.notification_message_id ||
      diagnostic.notification_duplicate === true ||
      !isWaitingForAgentStatus(conversation.status) || !callbackExpectedForConversation(conversation) ||
      ["pending", "failed"].includes(String(delivery?.status))) return { conversation, diagnostic };
  const message = detectorMessage(conversation, diagnostic);
  const notified = { ...diagnostic, notification_message_id: message.id };
  const next = { ...conversation, native_session_takeover: {
    ...recordValue(conversation.native_session_takeover), terminal_bridge_detector_diagnostic: notified
  } };
  const result = input.prepare({
    options: { statePath: input.statePath, callbackDeliveryKind: "completion_uncertain_notification" },
    statePath: input.statePath, logPath: input.logPath, conversation: next, message
  });
  if (result.prepared?.outcome === "duplicate") {
    // Semantic outbox deduplication does not save the proposed Conversation.
    // Retain this episode's diagnostic without claiming a new sent message ID.
    const duplicateDiagnostic = { ...diagnostic, notification_duplicate: true };
    return { conversation: { ...conversation, native_session_takeover: {
      ...recordValue(conversation.native_session_takeover),
      terminal_bridge_detector_diagnostic: duplicateDiagnostic
    } }, diagnostic: duplicateDiagnostic };
  }
  return result.prepared
    ? { conversation: result.prepared.conversation, diagnostic: notified, prepared: result.prepared }
    : { conversation, diagnostic };
}

function detectorMessage(conversation: Conversation, diagnostic: Record<string, unknown>) {
  const observationUnavailable = nonBlankString(diagnostic.detail)?.startsWith("claude_acceptance_observation_unavailable:") === true;
  const acceptancePending = observationUnavailable || nonBlankString(diagnostic.detail)?.startsWith("claude_acceptance_confirmation_pending:") === true;
  const view = isClaudeBackgroundView(diagnostic.background_view) ? diagnostic.background_view : undefined;
  return createMessage({
    conversation, from: executorForConversation(conversation).actor, to: "openclaw",
    type: "error", requiresResponse: false,
    body: (acceptancePending
      ? `AKK dispatched the task text and Enter for Turn ${turnIdForConversation(conversation)}, but cannot yet confirm Claude accepted it. `
      : `AKK cannot currently confirm the result of Turn ${turnIdForConversation(conversation)}. `) +
      (view ? claudeBackgroundViewMessage(view) + " " : "") +
      (observationUnavailable ? "Claude observation is temporarily unavailable; this is not evidence that the process exited. " : "") +
      (view?.job_state ? "" : "The task may still be running or may already have finished. ") + "Monitoring continues; " +
      "AKK will send the final result when it can verify it. Do not resend the task just because this notice arrived.",
    metadata: { source: "terminal_bridge", reason: observationUnavailable ? "acceptance_observation_unavailable" : acceptancePending
      ? "acceptance_confirmation_pending" : view ? "claude_background_view" : "completion_detection_unavailable",
      ...(view ? { background_view: view } : {}) }
  });
}

export function detectorDiagnostic(
  input: { limitation?: string; fingerprint?: string; backgroundView?: ClaudeBackgroundView },
  existing: Record<string, unknown> | undefined,
  now: string
): Record<string, unknown> | undefined {
  if (input.limitation && input.fingerprint) {
    // A previously reported reader outage cannot stand in for the first observed background view.
    const previousView = isClaudeBackgroundView(existing?.background_view) ? existing.background_view : undefined;
    const newEvidence = input.backgroundView && (!previousView ||
      input.backgroundView.job_state && input.backgroundView.job_state !== previousView.job_state);
    const retainNotice = existing?.status === "limited" && !newEvidence;
    return {
      ...(retainNotice && existing.notification_message_id
        ? { notification_message_id: existing.notification_message_id } : {}),
      ...(retainNotice && existing.notification_duplicate === true
        ? { notification_duplicate: true } : {}),
      status: "limited",
      source: "terminal_completion_detector",
      fingerprint: input.fingerprint,
      detail: redactString(input.limitation).replace(/\s+/g, " ").trim().slice(0, 1000),
      ...(input.backgroundView ? { background_view: input.backgroundView } : {}),
      observed_at: now
    };
  }
  return existing && nonBlankString(existing.status) === "limited"
    ? { ...existing, status: "recovered", recovered_at: now }
    : undefined;
}

export function sameDetectorDiagnostic(
  existing: Record<string, unknown> | undefined,
  next: Record<string, unknown>
): boolean {
  return nonBlankString(existing?.status) === nonBlankString(next.status) &&
    nonBlankString(existing?.fingerprint) === nonBlankString(next.fingerprint);
}


/** Transport work runs after releasing the diagnostic Store transaction. */
export function deliverDetectorNotification(prepared: PreparedCallback, ports: {
  callbacks: { run(prepared: PreparedCallback, options: { emit: boolean }): CallbackExecutionResult };
  state: { load(): Conversation };
  runtime: { log(level: "warn", event: string, fields: Record<string, unknown>): void };
}, failure: { event: string; terminalTarget?: string } = {
  event: "completion_uncertain_notification_delivery_deferred"
}): Conversation {
  try {
    ports.callbacks.run(prepared, { emit: false });
  } catch {
    // The durable outbox owns retries; keep detecting the task's final result.
    ports.runtime.log("warn", failure.event, {
      ...(failure.terminalTarget ? { terminal_target: failure.terminalTarget } : {}),
      conversation_id: prepared.conversation.conversation_id
    });
  }
  return ports.state.load();
}


export function persistDetectorDiagnostic(input: {
  state: { conversation: Conversation; persistedDetectorDiagnosticFingerprint?: string; persistedDetectorDiagnosticStatus?: string };
  configuration: { pollIntervalMs: number };
  terminalControl: { target: string };
  currentMessageId?: string;
  takeover?: Record<string, unknown>;
  limitation?: string;
  backgroundView?: ClaudeBackgroundView;
  ports: Parameters<typeof deliverDetectorNotification>[1] & {
    state: { persistDetectorDiagnostic(input: {
      expectedConversationId: string; expectedMessageId?: string; limitation?: string; fingerprint?: string;
      backgroundView?: ClaudeBackgroundView;
    }): { conversation: Conversation; diagnostic?: Record<string, unknown>; prepared?: PreparedCallback } };
    authority: { storeLeaseTimeout(error: unknown): { code: string; lockKind: string } | undefined };
    runtime: { sleep(ms: number): void };
  };
}): {
  proceed: boolean;
  takeover?: Record<string, unknown>;
} {
  const {
    state,
    configuration,
    ports,
    terminalControl,
    currentMessageId,
    limitation
  } = input;
  const fingerprint = limitation
    ? terminalMonitorActivityFingerprint(limitation)
    : undefined;
  const changed = limitation
    ? fingerprint !== state.persistedDetectorDiagnosticFingerprint ||
      state.persistedDetectorDiagnosticStatus !== "limited" ||
      (!recordValue(input.takeover?.terminal_bridge_detector_diagnostic)?.notification_message_id &&
       recordValue(input.takeover?.terminal_bridge_detector_diagnostic)?.notification_duplicate !== true)
    : state.persistedDetectorDiagnosticStatus === "limited";
  if (!changed) {
    return { proceed: true, takeover: input.takeover };
  }
  try {
    const persisted = ports.state.persistDetectorDiagnostic({
      expectedConversationId: state.conversation.conversation_id,
      expectedMessageId: currentMessageId,
      limitation,
      backgroundView: input.backgroundView,
      fingerprint
    });
    if (persisted.diagnostic) {
      state.conversation = persisted.conversation;
      if (persisted.prepared) {
        state.conversation = deliverDetectorNotification(persisted.prepared, ports);
      }
      const takeover = recordValue(state.conversation.native_session_takeover);
      state.persistedDetectorDiagnosticFingerprint = nonBlankString(
        persisted.diagnostic.fingerprint
      );
      state.persistedDetectorDiagnosticStatus = nonBlankString(
        persisted.diagnostic.status
      );
      return { proceed: true, takeover };
    }
    return { proceed: true, takeover: input.takeover };
  } catch (error) {
    const lockTimeout = ports.authority.storeLeaseTimeout(error);
    if (!lockTimeout) {
      throw error;
    }
    ports.runtime.log("warn", "terminal_bridge_detector_diagnostic_deferred", {
      conversation_id: state.conversation.conversation_id,
      terminal_target: terminalControl.target,
      error_code: lockTimeout.code,
      lock_kind: lockTimeout.lockKind
    });
    ports.runtime.sleep(Math.max(250, configuration.pollIntervalMs));
    return { proceed: false, takeover: input.takeover };
  }
}


/** Checked background evidence supersedes the foreground-only limitation for this diagnostic and claim. */
export function withBackgroundObservation(poll: TerminalMonitorPoll, completion?: TerminalCompletionEvidence,
  view?: ClaudeBackgroundView): TerminalMonitorPoll {
  if (completion) return { ...poll, completion, durableCompletion: completion };
  if (view) return { ...poll, status: { ...poll.status, background_view: view,
    capability_limitation: claudeBackgroundContinuationMessage(view) } };
  return poll;
}
