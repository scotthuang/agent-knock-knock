import { backendCallbackMaxAttempts, backendObservationStopped } from "./backend-task-recovery.js";
import { randomUUID } from "node:crypto";
import { callbackRouteDeliveryEligible, parseCallbackAttemptOutcome, type CallbackAttemptOutcome, type CallbackTransport, type CallbackTransportContextV1, type CallbackTransportDeliverInput } from "./callback-transport.js";
import { canSettleExpiredNotificationAttempt, createDurableNotificationLease, decideDurableNotificationRetry, reduceDurableNotificationSettlement } from "./durable-notification-kernel.js";
import type { CodexNativeNotification, CodexNativeStateRepository, CodexNativeTaskRecord } from "./codex-native-state-store.js";

export interface NativeOutboxDependencies {
  repository: CodexNativeStateRepository;
  deliver?(input: CallbackTransportDeliverInput): CallbackAttemptOutcome | Promise<CallbackAttemptOutcome>;
  canDeliver?: CallbackTransport["canDeliver"];
  resolveCallbackContext?(task: CodexNativeTaskRecord): CallbackTransportContextV1 | undefined;
  now?(): Date;
  randomUUID?(): string;
  deliveryLeaseMs?: number;
  retryDelayMs?: number;
  maxDeliveryAttempts?: number;
}

// A supervisor can expire the 30s lease during a final read-only lookup.
// Keep diagnostics for that exact attempt, never reopen delivery or change
// the lease-expired marker needed to recognize a late definitive receipt.
function retainLateCheck(note: CodexNativeNotification, attemptId: string, outcome: CallbackAttemptOutcome) {
  const evidence = outcome.evidence;
  if (note.status !== "uncertain" || note.outcome?.disposition !== "uncertain" ||
      note.outcome.error_code !== "codex_native_callback_lease_expired" ||
      outcome.disposition !== "uncertain" || evidence?.attempt_id !== attemptId ||
      evidence.delivery_id !== note.envelope.delivery_id || evidence.idempotency_key !== note.envelope.idempotency_key) return;
  if (evidence.acceptance_check !== "no_positive_evidence" && evidence.acceptance_check !== "unavailable") return;
  note.outcome.evidence = {
    acceptance_check: evidence.acceptance_check,
    ...(evidence.process_timeout === true ? { process_timeout: true } : {}),
    ...(evidence.request_dispatched === true ? { request_dispatched: true, request_phase: "submitted" } : { request_phase: "unknown" })
  };
}

/** Lease and durable checkpoint semantics are shared with the other AKK transports. */
export function createNativeNotificationOutbox(deps: NativeOutboxDependencies) {
  const now = deps.now ?? (() => new Date());
  const uuid = deps.randomUUID ?? randomUUID;
  const maxAttempts = deps.maxDeliveryAttempts ?? 4;
  function update(id: string, operation: (task: CodexNativeTaskRecord) => void) {
    return deps.repository.withLock(id, () => {
      const task = deps.repository.load(id); if (!task) throw new Error("Codex native Watch not found");
      operation(task); task.updated_at = now().toISOString(); return deps.repository.save(task, task.revision);
    });
  }
  function stale(task: CodexNativeTaskRecord, note: CodexNativeNotification): boolean {
    if (note.envelope.event.type === "codex_native_watch.timed_out") {
      const expected = `${task.id}:timed_out${task.renewal_count ? `:${task.renewal_count}` : ""}`;
      if (task.status !== "timed_out" || note.id !== expected) return true;
    }
    const interactionId = note.envelope.event.metadata?.interaction_id;
    return typeof interactionId === "string" && !task.pending_interactions.some(interaction => interaction.id === interactionId);
  }
  function settle(id: string, notificationId: string, attemptId: string, outcome: CallbackAttemptOutcome) {
    update(id, task => {
      const n = task.notifications.find(candidate => candidate.id === notificationId);
      if (!n || n.attempt_id !== attemptId) return;
      const definitiveLateOutcome = canSettleExpiredNotificationAttempt({ status: n.status, previousOutcome: n.outcome,
        leaseExpiredCode: "codex_native_callback_lease_expired", outcome, attemptId,
        deliveryId: n.envelope.delivery_id, idempotencyKey: n.envelope.idempotency_key });
      if (n.status !== "leased" && !definitiveLateOutcome) return retainLateCheck(n, attemptId, outcome);
      if (outcome.disposition === "retryable_failure" && stale(task, n)) {
        n.status = "failed"; n.outcome = { disposition: "permanent_failure", error_code: "codex_native_callback_stale" }; delete n.retry_at; return;
      }
      delete n.retry_at;
      const result = reduceDurableNotificationSettlement({ attempt: n.attempts, outcome, retryEnabled: !backendObservationStopped(task) && !stale(task, n),
        maxRetryAttempts: backendCallbackMaxAttempts(n, maxAttempts) - 1 });
      n.outcome = result.outcome;
      if (result.state === "accepted") n.status = "accepted";
      else if (result.state === "failed" && result.retryAuthorized) {
        n.status = "retry_wait"; n.retry_at = new Date(now().getTime() + (deps.retryDelayMs ?? 5000) * 2 ** (n.attempts - 1)).toISOString();
      } else n.status = outcome.disposition === "uncertain" ? "uncertain" : "failed";
    });
  }
  return {
    async deliverPending(id: string, notificationId?: string): Promise<void> {
      const previous = deps.repository.load(id);
      if (previous && !callbackRouteDeliveryEligible(deps, previous.callback_route)) return;
      let claimed: { task: CodexNativeTaskRecord; notification: CodexNativeNotification } | undefined;
      update(id, task => {
        if (!callbackRouteDeliveryEligible(deps, task.callback_route)) return;
        for (const n of task.notifications) {
          if (notificationId && n.id !== notificationId) continue;
          if (n.status === "leased" && Date.parse(n.lease_expires_at!) <= now().getTime()) {
            n.status = "uncertain"; n.outcome = { disposition: "uncertain", error_code: "codex_native_callback_lease_expired", observed_at: now().toISOString() }; continue;
          }
          if (backendObservationStopped(task) || !deps.deliver) continue;
          if (["ready", "retry_wait"].includes(n.status) && stale(task, n)) {
            n.status = "failed"; n.outcome = { disposition: "permanent_failure", error_code: "codex_native_callback_stale" }; delete n.retry_at; continue;
          }
          const decision = decideDurableNotificationRetry(n.status === "ready"
            ? { phase: "ready", attempt: n.attempts, maxAttempts: backendCallbackMaxAttempts(n, maxAttempts) - 1 }
            : n.status === "retry_wait"
              ? { phase: "retry_wait", attempt: n.attempts, maxAttempts: backendCallbackMaxAttempts(n, maxAttempts) - 1, nowMs: now().getTime(), retryAt: n.retry_at, retryAuthorized: true }
              : { phase: "settled", attempt: n.attempts });
          if (decision.state !== "retryable") continue;
          const lease = createDurableNotificationLease({ previousAttempts: n.attempts, attemptId: uuid(), attemptedAt: now().toISOString(),
            leaseBaseMs: now().getTime(), leaseMs: deps.deliveryLeaseMs ?? 30_000 });
          n.status = "leased"; n.attempts = lease.attempt; n.attempt_id = lease.attemptId; n.lease_expires_at = lease.leaseExpiresAt;
          claimed = { task: structuredClone(task), notification: structuredClone(n) }; break;
        }
      });
      if (!claimed) return;
      const { task, notification: n } = claimed;
      let outcome: CallbackAttemptOutcome;
      try {
        const context = deps.resolveCallbackContext?.(task);
        const current = deps.repository.load(id);
        if (!current || backendObservationStopped(current) || stale(current, n)) {
          settle(id, n.id, n.attempt_id!, { disposition: "permanent_failure", error_code: "codex_native_callback_stopped" }); return;
        }
        outcome = parseCallbackAttemptOutcome(await deps.deliver!({ route: task.callback_route!, envelope: n.envelope,
          attempt: { number: n.attempts, id: n.attempt_id! }, context,
          reportCheckpoint: checkpoint => {
            const parsed = parseCallbackAttemptOutcome(checkpoint);
            if (parsed.disposition === "accepted") settle(id, n.id, n.attempt_id!, parsed);
          } }));
      } catch { outcome = { disposition: "uncertain", error_code: "codex_native_callback_outcome_unknown", observed_at: now().toISOString() }; }
      settle(id, n.id, n.attempt_id!, outcome);
    }
  };
}
