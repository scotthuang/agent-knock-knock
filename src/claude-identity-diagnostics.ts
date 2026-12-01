import { ClaudeNativeError, type ClaudeNativeIdentity } from "./claude-native-identity.js";

export interface ClaudeIdentityDifference {
  field: "procStart" | "uid" | "pid" | "sessionId" | "identityState" | "processIdentity";
  supplied: string | number;
  actual: string | number;
}

/** Only identity fields, never raw registry, command output, paths, or task content. */
export function claudeIdentityMismatchDiagnostic(differences: ClaudeIdentityDifference[]): string {
  const value = (input: string | number) => JSON.stringify(String(input).slice(0, 128));
  const details = differences.map(diff => `${diff.field} mismatch${diff.field === "procStart" ? " (UTC)" : ""}: supplied=${value(diff.supplied)} != actual=${value(diff.actual)}`).join("; ");
  return `${details}. Refresh List and use the returned conversation_id verbatim; do not reconstruct or edit it. No target was replaced.`;
}

/** The original exact UID + normalized ps string fence, shared by runtime and discovery. */
export function assertClaudeProcessIdentity(identity: ClaudeNativeIdentity, info: string,
  uid: number | undefined, message = "Original Claude process identity changed"): void {
  const normalized = info.trim().replace(/\s+/gu, " ");
  if (normalized === `${uid} ${identity.processStart}`) return;
  const observed = /^(\d+) ([A-Za-z]{3} [A-Za-z]{3} \d{1,2} \d{2}:\d{2}:\d{2} \d{4})$/u.exec(normalized);
  const differences: ClaudeIdentityDifference[] = [];
  if (!observed) differences.push({ field: "processIdentity", supplied: "exact UID and procStart", actual: "unavailable or malformed" });
  else {
    if (observed[1] !== String(uid)) differences.push({ field: "uid", supplied: String(uid), actual: observed[1] });
    if (observed[2] !== identity.processStart) differences.push({ field: "procStart", supplied: identity.processStart, actual: observed[2] });
  }
  throw new ClaudeNativeError("process_changed", `${message}. ${claudeIdentityMismatchDiagnostic(differences)}`);
}
