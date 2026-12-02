import type { ClaudeBackgroundView } from "./claude-background-view.js";
import type { ActiveTerminalProcess } from "./terminal-agent-adapter.js";
import type { TerminalNativeIdentityObservation } from "./terminal-binding-authority.js";
import type { ClaudeIdentityRow } from "./terminal-dispatch-execution.js";
import type { ClaudeAgentRow } from "./claude-terminal-agent-adapter.js";
import type { TerminalListInventoryOptions, TerminalListInventoryPorts } from "./terminal-list-inventory.js";
import { observeClaudeTerminalAdmission, type ClaudeTerminalAdmission } from "./claude-terminal-admission.js";
import { expandHome } from "./cli-command-runtime.js";

export interface TerminalListIdentityRecheck {
  attempted: true;
  status: "resolved" | "unresolved" | "failed";
}

export interface TerminalListNativeIdentitySnapshot {
  observation: TerminalNativeIdentityObservation;
  recheck?: TerminalListIdentityRecheck;
  windowRole?: ClaudeBackgroundView;
  admission?: ClaudeTerminalAdmission;
  activityState?: "idle" | "working" | "waiting";
  agentVersion?: string;
}

/** Scope reader snapshots to one List invocation, including exact-terminal List. */
export function withClaudeListIdentityRecheck<Options extends TerminalListInventoryOptions>(input: {
  loadRows?(options: Options, observation: { required: true }): readonly ClaudeIdentityRow[] | Promise<readonly ClaudeIdentityRow[]>;
  loadTargetRows?(options: Options, pid: number): readonly ClaudeIdentityRow[] | Promise<readonly ClaudeIdentityRow[]>;
  observeWindowRole?(options: Options, pid: number, cwd?: string): ClaudeBackgroundView | undefined;
  observe(request: { options: Options; agent: "claude"; pid: number; cwd?: string;
    claudeAgentRows: readonly ClaudeIdentityRow[] }): Promise<TerminalNativeIdentityObservation>;
  project(request: Parameters<TerminalListInventoryPorts<Options>["projectTerminal"]>[0],
    snapshot?: TerminalListNativeIdentitySnapshot): ReturnType<TerminalListInventoryPorts<Options>["projectTerminal"]>;
}): TerminalListInventoryPorts<Options>["projectTerminal"] {
  let pending: Promise<Map<number, TerminalListNativeIdentitySnapshot>> | undefined;
  const loadRows = input.loadRows;
  return async request => {
    const configuredHome = (request.options as { claudeHome?: unknown }).claudeHome;
    const snapshots = request.session.agent === "claude" && loadRows
      ? await (pending ??= observeClaudeListIdentitySnapshots({
          sessions: request.selectedSessions,
          discoveryOnly: request.options.listDiscoveryOnly,
          claudeHome: typeof configuredHome === "string" ? expandHome(configuredHome) : undefined,
          loadRows: () => loadRows(request.options, { required: true }),
          ...(input.loadTargetRows ? { loadTargetRows: (pid: number) => input.loadTargetRows!(request.options, pid) } : {}),
          observeWindowRole: session => input.observeWindowRole?.(request.options, session.pid,
            session.cwd ?? session.terminalControl?.currentPath),
          observe: (session, claudeAgentRows) => input.observe({ options: request.options,
            agent: "claude", pid: session.pid,
            cwd: session.cwd ?? session.terminalControl?.currentPath, claudeAgentRows })
        }))
      : undefined;
    return input.project(request, snapshots?.get(request.session.pid));
  };
}

/** One fresh retry is shared by all unresolved Claude PIDs in this physical scan. */
export async function observeClaudeListIdentitySnapshots(input: {
  sessions: readonly ActiveTerminalProcess[];
  claudeHome?: string;
  discoveryOnly?: boolean;
  loadRows(): readonly ClaudeIdentityRow[] | Promise<readonly ClaudeIdentityRow[]>;
  loadTargetRows?(pid: number): readonly ClaudeIdentityRow[] | Promise<readonly ClaudeIdentityRow[]>;
  observeWindowRole?(session: ActiveTerminalProcess): ClaudeBackgroundView | undefined;
  observe(session: ActiveTerminalProcess, rows: readonly ClaudeIdentityRow[]):
    Promise<TerminalNativeIdentityObservation>;
}): Promise<Map<number, TerminalListNativeIdentitySnapshot>> {
  const sessions = input.sessions.filter(session => session.agent === "claude");
  const result = new Map<number, TerminalListNativeIdentitySnapshot>();
  if (sessions.length === 0) return result;
  // Discovery aggregates background shells as busy. Input admission must use
  // the same exact-PID observation as Send, including its failure fences.
  const loadCurrentRows = (pid: number, discovered: readonly ClaudeIdentityRow[]) =>
    !input.discoveryOnly && input.loadTargetRows ? input.loadTargetRows(pid) : discovered;
  const observeBatch = async (selected: readonly ActiveTerminalProcess[], retry: boolean) => {
    let rows: readonly ClaudeIdentityRow[];
    try {
      rows = await input.loadRows();
    } catch (error) {
      for (const session of selected) result.set(session.pid, {
        observation: unavailable(error),
        ...(retry ? { recheck: { attempted: true, status: "failed" } as const } : {})
      });
      return;
    }
    for (const session of selected) {
      try {
        const currentRows = await loadCurrentRows(session.pid, rows);
        const observation = await input.observe(session, currentRows);
        const row = (observation.status === "resolved" ? currentRows.find(row =>
          row.pid === session.pid && row.sessionId === observation.identity.sessionId) : undefined) as ClaudeAgentRow | undefined;
        const activity = row?.status === "busy" ? "working" : row?.status;
        result.set(session.pid, { observation,
          ...(["idle", "working", "waiting"].includes(String(activity))
            ? { activityState: activity as "idle" | "working" | "waiting" } : {}),
          ...(row && typeof row.version === "string" ? { agentVersion: row.version } : {}),
          ...(!input.discoveryOnly ? { admission: observeClaudeTerminalAdmission({ pid: session.pid,
            cwd: session.cwd ?? session.terminalControl?.currentPath,
            sessionId: observation.status === "resolved" ? observation.identity.sessionId : undefined,
            processStartedAt: observation.status === "resolved" ? observation.identity.processStartedAt : undefined,
            agentRows: currentRows, claudeHome: input.claudeHome }) } : {}),
          ...(retry ? { recheck: { attempted: true,
            status: observation.status === "resolved" ? "resolved" : "unresolved"
          } as const } : {}) });
      } catch (error) {
        result.set(session.pid, { observation: unavailable(error),
          ...(retry ? { recheck: { attempted: true, status: "failed" } as const } : {}) });
      }
    }
  };
  await observeBatch(sessions, false);
  const unresolved = sessions.filter(session =>
    result.get(session.pid)?.observation.status !== "resolved");
  if (unresolved.length > 0 && !input.discoveryOnly) await observeBatch(unresolved, true);
  annotateWindowRoles(unresolved, result, input.observeWindowRole);
  return result;
}

/** Display enrichment stays separate from the identity-retry transaction. */
function annotateWindowRoles(sessions: readonly ActiveTerminalProcess[],
  snapshots: Map<number, TerminalListNativeIdentitySnapshot>,
  observe?: (session: ActiveTerminalProcess) => ClaudeBackgroundView | undefined): void {
  for (const session of sessions) {
    const snapshot = snapshots.get(session.pid)!;
    if (snapshot.observation.status === "resolved") continue;
    try {
      const role = observe?.(session);
      if (role) snapshot.windowRole = role;
    } catch { /* Diagnostics failure never changes identity, actions or fallback guidance. */ }
  }
}

function unavailable(error: unknown): TerminalNativeIdentityObservation {
  return { status: "unavailable", reason: error instanceof Error ? error.message : String(error) };
}
