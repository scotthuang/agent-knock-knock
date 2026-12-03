import { readFreshClaudeAgentList } from "./claude-agent-discovery-cache.js";
import { acceptedClaudeTurnEvidence, observeClaudeBackgroundContinuationWithReader,
  prepareClaudeBackgroundContinuation } from "./claude-background-continuation.js";
import { claudeReaderConfiguration } from "./claude-reader-configuration.js";
import { expandHome } from "./cli-command-runtime.js";
import type { TerminalDurableCompletionRequest } from "./terminal-agent-adapter.js";
import { recordValue } from "./value-guards.js";

function managedOptions(request: TerminalDurableCompletionRequest, options: Readonly<Record<string, unknown>>,
  foregroundVerifiedDead: boolean) {
  const acceptanceEvidence = acceptedClaudeTurnEvidence(request);
  return acceptanceEvidence ? { claudeHome: expandHome(options.claudeHome as string | undefined),
    acceptanceEvidence, foregroundVerifiedDead } : undefined;
}

/** The writer-locked poll and verified-death check may inspect local evidence only. */
export function prepareManagedClaudeHandoff(request: TerminalDurableCompletionRequest,
  options: Readonly<Record<string, unknown>>, foregroundVerifiedDead = false) {
  const accepted = managedOptions(request, options, foregroundVerifiedDead);
  return accepted && prepareClaudeBackgroundContinuation(request, accepted);
}

/** The 2.1.331 managed monitor must not fall back to an all-agents reader while holding a writer lease. */
export function requiresPublicClaudeHandoffReader(request: TerminalDurableCompletionRequest): boolean {
  const receipt = recordValue(acceptedClaudeTurnEvidence(request));
  return recordValue(receipt?.metadata)?.claude_version === "2.1.331";
}

/** Each public job observation, including its final recheck, runs after the monitor has released its locks. */
export async function observeManagedClaudeHandoff(request: TerminalDurableCompletionRequest,
  options: Readonly<Record<string, unknown>>, foregroundVerifiedDead: boolean) {
  if (!requiresPublicClaudeHandoffReader(request)) return undefined;
  const accepted = managedOptions(request, options, foregroundVerifiedDead)!;
  return observeClaudeBackgroundContinuationWithReader(request, accepted,
    root => readFreshClaudeAgentList(root, claudeReaderConfiguration(options).reader));
}
