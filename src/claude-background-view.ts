import { isRecord } from "./value-guards.js";

/** Diagnostic evidence about a display window. These fields never identify a writable target. */
export interface ClaudeBackgroundView {
  window_role: "background_view";
  foreground_pid: number;
  job_id?: string;
  worker_pid?: number;
  job_state?: "stopped" | "failed" | "done";
}

export function isClaudeJobId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}$/u.test(value);
}

function pid(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export function isClaudeBackgroundView(value: unknown): value is ClaudeBackgroundView {
  return isRecord(value) && value.window_role === "background_view" && pid(value.foreground_pid) &&
    (value.job_id === undefined || isClaudeJobId(value.job_id)) &&
    (value.worker_pid === undefined || isClaudeJobId(value.job_id) && pid(value.worker_pid) &&
      value.worker_pid !== value.foreground_pid) &&
    (value.job_state === undefined || isClaudeJobId(value.job_id) &&
      (value.job_state === "stopped" || value.job_state === "failed" || value.job_state === "done")) &&
    Object.keys(value).every(key => ["window_role", "foreground_pid", "job_id", "worker_pid", "job_state"].includes(key));
}

export function claudeBackgroundViewMessage(view: ClaudeBackgroundView): string {
  if (view.job_state) return `Claude reports background job ${view.job_id} as ${view.job_state}. AKK cannot yet attribute a final result to this Turn.`;
  const job = view.job_id ? ` job ${view.job_id}` : " conversation";
  const worker = view.worker_pid ? ` (worker PID ${view.worker_pid})` : "";
  return `AKK observed Claude window PID ${view.foreground_pid} displaying a background${job}${worker}. Managed input requires an ordinary foreground session.`;
}

/** A verified background job indicates the foreground handed off work. Its result still needs attribution. */
export function claudeBackgroundContinuationMessage(view: ClaudeBackgroundView): string {
  if (view.job_state) return claudeBackgroundViewMessage(view);
  const job = view.job_id ? ` job ${view.job_id}` : "";
  const worker = view.worker_pid ? ` (worker PID ${view.worker_pid})` : "";
  return `Claude moved work from foreground PID ${view.foreground_pid} to a background${job || " session"}${worker}. AKK is checking the result for this Turn.`;
}

export class ClaudeBackgroundViewError extends Error {
  constructor(readonly background_view: ClaudeBackgroundView) {
    super(claudeBackgroundViewMessage(background_view));
  }
}
