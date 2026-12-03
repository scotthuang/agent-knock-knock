import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cliEnv, cliExecutionMemo } from "./cli-runtime-context.js";
import { resolveOptionalExecutable } from "./cli-command-runtime.js";
import { isRecord } from "./value-guards.js";

type Reader = (file: string, args: string[], env?: NodeJS.ProcessEnv) => Promise<string>;
interface Snapshot { result?: string | ClaudeAgentReaderError; request?: Promise<string>; }

export const CLAUDE_AGENT_READER_TIMEOUT_MS = 10_000;
export class ClaudeAgentReaderError extends Error {
  constructor(readonly code: string, readonly elapsedMs?: number) { super(code); }
}

/** Publish only failure categories, never argv, stdout, stderr or a private executable path. */
export function claudeAgentReaderFailure(error: unknown, elapsedMs?: number): ClaudeAgentReaderError {
  if (error instanceof ClaudeAgentReaderError) return error;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "ETIMEDOUT") return new ClaudeAgentReaderError("claude_reader_timeout", elapsedMs);
  if (code === "ENOENT" || code === "EACCES" || code === "ENOEXEC" || code === "ENOTDIR") {
    return new ClaudeAgentReaderError("claude_reader_unavailable", elapsedMs);
  }
  if (typeof code === "number") return new ClaudeAgentReaderError("claude_reader_nonzero_exit", elapsedMs);
  if (code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || code === "ENOBUFS") {
    return new ClaudeAgentReaderError("claude_reader_output_limit", elapsedMs);
  }
  return new ClaudeAgentReaderError("claude_reader_failed", elapsedMs);
}

const runReader: Reader = (file, args, env) => new Promise((resolve, reject) => {
  const signal = AbortSignal.timeout(CLAUDE_AGENT_READER_TIMEOUT_MS);
  execFile(file, args, { env, signal, killSignal: "SIGKILL", maxBuffer: 10 * 1024 * 1024, encoding: "utf8" },
    (error, stdout) => {
      if (!error) return resolve(stdout);
      // execFile's ordinary timeout can report only killed=true, also possible for an unrelated kill.
      reject(signal.aborted && error.code === "ABORT_ERR" ? { code: "ETIMEDOUT" } : error);
    });
});

function canonical(value: string): string {
  try { return fs.realpathSync(value); } catch { return path.resolve(value); }
}

function snapshot(configDir: string, reader: string, run: Reader): Snapshot {
  const readers = cliExecutionMemo("claude-agent-discovery", run, () => new Map<string, Snapshot>());
  const key = JSON.stringify([canonical(configDir), reader]);
  let entry = readers.get(key);
  if (!entry) readers.set(key, entry = {});
  return entry;
}

async function readOutput(configDir: string, executable: string, run: Reader): Promise<string> {
  const started = performance.now();
  try { return await run(executable, ["agents", "--json", "--all"], { ...cliEnv(), CLAUDE_CONFIG_DIR: configDir }); }
  catch (error) { throw claudeAgentReaderFailure(error, Math.round(performance.now() - started)); }
}

/** Share either outcome only for this discovery invocation. Execution fences still read fresh identities. */
export function readClaudeAgentDiscovery(configDir: string, reader: string, run: Reader = runReader): Promise<string> {
  const executable = run === runReader ? resolveOptionalExecutable(reader) : reader;
  const entry = snapshot(configDir, executable, run);
  return entry.request ??= readOutput(configDir, executable, run).then(output => {
    entry.result = output;
    return output;
  }, (error: ClaudeAgentReaderError) => {
    entry.result = error;
    throw error;
  });
}

/** Only the legacy terminal reader also accepts {agents: [...]}. The public native contract is an array. */
export function parseClaudeAgentList(output: string, allowAgentsEnvelope = false): unknown[] {
  let raw: unknown;
  try { raw = JSON.parse(output); }
  catch { throw new ClaudeAgentReaderError("claude_reader_invalid_json"); }
  const rows = allowAgentsEnvelope && isRecord(raw) ? raw.agents : raw;
  if (!Array.isArray(rows) || rows.length > 4096) throw new ClaudeAgentReaderError("claude_reader_invalid_shape");
  return rows;
}

/** A monitor poll samples the current public job inventory, including completed jobs, independently of List. */
export async function readFreshClaudeAgentList(configDir: string, reader: string): Promise<readonly unknown[]> {
  return parseClaudeAgentList(await readOutput(configDir, resolveOptionalExecutable(reader), runReader));
}

/** Read-only List enrichment may consume its completed discovery; execution preflights never use this. */
export function completedClaudeAgentDiscovery(configDir: string, reader: string): string | ClaudeAgentReaderError | undefined {
  return snapshot(configDir, resolveOptionalExecutable(reader), runReader).result;
}
