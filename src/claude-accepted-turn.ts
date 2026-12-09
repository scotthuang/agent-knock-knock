import type { TerminalDurableCompletionRequest } from "./terminal-agent-adapter.js";
import type { TerminalSubmissionAcceptanceEvidence } from "./terminal-submission-facts.js";
import type { ClaudeTranscriptAnchor } from "./claude-transcript-config.js";
import { isRecord, nonBlankString, recordValue } from "./value-guards.js";

/** Only an existing, generation-bound managed receipt may transfer completion observation. */
export function acceptedClaudeTurnEvidence(request: TerminalDurableCompletionRequest): unknown {
  const context = recordValue(request.context);
  const conversation = recordValue(context?.conversation);
  const takeover = recordValue(conversation?.native_session_takeover);
  const receipt = recordValue(takeover?.terminal_bridge_submission);
  if (!conversation || !["waiting_for_agent", "stalled"].includes(String(conversation.status)) ||
      takeover?.terminal_bridge !== true || !receipt || receipt.status !== "agent_accepted" ||
      !nonBlankString(takeover.terminal_bridge_message_id) || receipt.message_id !== takeover.terminal_bridge_message_id ||
      receipt.turn_id !== conversation.turn_id || !nonBlankString(receipt.turn_id) ||
      receipt.native_thread_id !== conversation.native_thread_id || !nonBlankString(receipt.native_thread_id) ||
      receipt.executor_kind !== "claude" || receipt.request_hash !== request.requestHash) return undefined;
  return receipt.acceptance_evidence;
}

export function assertSameClaudeTranscriptAcceptance(
  persisted: TerminalSubmissionAcceptanceEvidence,
  observed: TerminalSubmissionAcceptanceEvidence,
  snapshot: { anchor: ClaudeTranscriptAnchor; observedEndOffsetBytes: number }
): void {
  const persistedMetadata = isRecord(persisted.metadata)
    ? persisted.metadata
    : undefined;
  const observedMetadata = isRecord(observed.metadata)
    ? observed.metadata
    : undefined;
  const persistedEndOffset = Number(persistedMetadata?.observed_end_offset_bytes);
  if (
    persisted.source !== "claude_transcript" ||
    persisted.kind !== "native_user_turn" ||
    persisted.acceptanceId !== observed.acceptanceId ||
    persisted.acceptedAt !== observed.acceptedAt ||
    persisted.anchorFingerprint !== observed.anchorFingerprint ||
    !persistedMetadata ||
    !observedMetadata ||
    persistedMetadata.prompt_uuid !== observedMetadata.prompt_uuid ||
    persistedMetadata.claude_version !== observedMetadata.claude_version ||
    persistedMetadata.transcript_file_id !==
      observedMetadata.transcript_file_id ||
    persistedMetadata.anchor_offset_bytes !==
      observedMetadata.anchor_offset_bytes ||
    persistedMetadata.agent_started_at_ms !==
      observedMetadata.agent_started_at_ms ||
    !Number.isSafeInteger(persistedEndOffset) ||
    persistedEndOffset <= snapshot.anchor.offset_bytes ||
    persistedEndOffset > snapshot.observedEndOffsetBytes
  ) {
    throw new Error(
      "persisted Claude acceptance evidence does not match the exact anchored prompt"
    );
  }
}
