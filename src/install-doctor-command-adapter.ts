import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  cleanProcessText,
  expandHome,
  packageRootDir,
  positiveMilliseconds,
  resolveExecutable,
  resolveOptionalExecutable,
  writeCliJson
} from "./cli-command-runtime.js";
import { setCliExitCode } from "./cli-runtime-context.js";
import { evaluateDoctorCapabilities, runDoctorCapabilityProbes } from "./doctor-capabilities.js";
import { HERDR_COMPATIBILITY_PROFILES } from "./herdr-compatibility.js";
import { runOpenClawChainDiagnostics } from "./openclaw-doctor.js";
import type { UnknownRecord } from "./value-guards.js";

const MINIMUM_NODE_VERSION = "22.19.0";
const INSTALL_COMMAND_MAX_BUFFER_BYTES = 1024 * 1024 * 10;

export interface InstallDoctorCommandOptions extends Record<string, unknown> {
  mode?: unknown;
  workspace?: unknown;
  defaultAgent?: unknown;
  skillOnly?: boolean;
  verify?: boolean;
  noRestart?: boolean;
  openclawBin?: string;
  skillPath?: string;
  timeoutMs?: string | number;
  tmuxBin?: string;
  herdrBin?: string;
  codexBin?: string;
  claudeBin?: string;
}

export function runInstallOpenClaw(options: InstallDoctorCommandOptions): void {
  const root = packageRootDir();
  const skillOnly = options.skillOnly === true;
  if (options.workspace !== undefined) {
    throw new Error(
      "--workspace was removed from install-openclaw; AKK now discovers verified terminal panes across workspaces. Configure autoApprove.rules[].workspaces only for trusted automatic approvals."
    );
  }
  if (options.defaultAgent !== undefined) {
    throw new Error(
      "--default-agent was removed; AKK now selects the only send-ready terminal pane"
    );
  }
  if (options.mode !== undefined) {
    throw new Error("--mode was removed; Agent Knock Knock discovers supported terminal providers automatically");
  }
  if (skillOnly && options.verify === true) {
    throw new Error("--skill-only cannot be combined with --verify");
  }

  const needsOpenClaw = !skillOnly || options.noRestart !== true || options.verify === true;
  const openclawBin = needsOpenClaw
    ? options.openclawBin ?? resolveExecutable("openclaw")
    : options.openclawBin;
  const skillDest = expandHome(
    options.skillPath ?? "~/.openclaw/skills/agent-knock-knock/SKILL.md"
  );
  const skill = prepareSkillInstall(root, skillDest);
  const steps: UnknownRecord[] = [];

  if (!skillOnly) {
    const pluginInstall = installOpenClawPlugin(openclawBin!, root);
    steps.push({
      name: "plugin_installed",
      path: root,
      mode: pluginInstall.mode,
      capability_consent: pluginInstall.capabilityConsent
    });
    const configOperations = [{
      path: "plugins.entries.agent-knock-knock.enabled",
      value: true
    }];
    runCheckedCommand(
      openclawBin!,
      ["config", "set", "--batch-json", JSON.stringify(configOperations)],
      "openclaw config set"
    );
    steps.push({
      name: "plugin_configured",
      plugin: "agent-knock-knock",
      updated: configOperations.map((operation) => operation.path)
    });
  }

  for (const file of skill) installSkillFile(file);
  steps.push({ name: "skill_installed", path: skillDest });
  if (options.noRestart !== true) {
    runCheckedCommand(
      openclawBin!,
      ["gateway", "restart"],
      "openclaw gateway restart"
    );
    steps.push({ name: "gateway_restarted" });
  }

  const pendingRestart = !skillOnly && options.noRestart === true;
  const verification = options.verify === true
    ? buildDoctorReport({ ...options, openclawBin })
    : undefined;
  const result = {
    installed: true,
    ready: verification ? verification.ok === true && !pendingRestart : false,
    pending_restart: pendingRestart,
    mode: skillOnly ? "skill_only" : "full",
    execution_mode: "terminal_provider",
    terminal_providers: ["tmux", "herdr"],
    package_root: root,
    openclaw_bin: openclawBin ?? null,
    steps,
    ...(verification ? { verification } : {}),
    next_actions: installNextActions({ pendingRestart, verification })
  };
  writeCliJson(result);
}

function skillFileStat(filePath: string) {
  const parent = path.dirname(path.resolve(filePath));
  let directory = path.parse(parent).root;
  for (const part of parent.slice(directory.length).split(path.sep)) {
    directory = path.join(directory, part);
    // macOS exposes its system temporary directories via these root aliases.
    if (process.platform === "darwin" && ["/tmp", "/var"].includes(directory)) continue;
    const stat = fs.lstatSync(directory, { throwIfNoEntry: false });
    if (!stat) return undefined;
    if (!stat.isDirectory()) throw new Error(`Expected a real Skill directory: ${directory}`);
  }
  const stat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new Error(`Expected a regular Skill file: ${filePath}`);
  return stat;
}

/** Read the same single-level Markdown links as scripts/sync-connector-skills.js. */
function packagedSkill(root: string) {
  const directory = path.join(root, "templates", "openclaw-skills", "agent-knock-knock");
  function read(name: string) {
    const filePath = path.join(directory, name);
    try {
      if (!skillFileStat(filePath)?.size) throw new Error(`Missing or empty Skill file: ${filePath}`);
      return { path: filePath, name, content: fs.readFileSync(filePath) };
    } catch (error) {
      return { path: filePath, name, error: String(error) };
    }
  }

  const main = read("SKILL.md");
  if (!main.content) return [main];
  const references = new Set<string>();
  for (const [, target] of main.content.toString("utf8").matchAll(/\]\(([^)\r\n]*)\)/gu)) {
    if (!/references[/\\]/iu.test(target) || /^https?:\/\//iu.test(target)) continue;
    if (!/^references\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/u.test(target)) {
      return [{ ...main, content: undefined, error: `Invalid Skill reference: ${target}` }];
    }
    references.add(target);
  }
  return [...Array.from(references, read), main];
}

// Validate every source and destination before touching the plugin or prior Skill.
function prepareSkillInstall(root: string, skillPath: string) {
  const entry = path.resolve(skillPath);
  const previous = skillFileStat(entry) ? fs.readFileSync(entry, "utf8") : "";
  const upgrading = previous.startsWith("---\nname: agent-knock-knock\n");
  return packagedSkill(root).map(({ name, content, error }) => {
    if (!content) throw new Error(error);
    const target = name === "SKILL.md" ? entry : path.join(path.dirname(entry), name);
    if (target !== entry && skillFileStat(target) &&
        !(upgrading && previous.includes(`](${name})`)) && !fs.readFileSync(target).equals(content)) {
      throw new Error(`Unmanaged Skill reference already exists: ${target}. Choose a dedicated Skill directory.`);
    }
    return { target, content };
  });
}

// Publish complete files, with the entry document last so its links already resolve.
function installSkillFile({ target, content }: { target: string; content: Buffer }): void {
  const prior = skillFileStat(target);
  if (prior?.size === content.length && fs.readFileSync(target).equals(content)) return;
  const directory = path.dirname(target);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(directory, `.akk-${randomUUID()}.tmp`);
  try {
    fs.writeFileSync(temporary, content, { flag: "wx", mode: prior ? prior.mode & 0o777 : 0o644 });
    skillFileStat(target);
    fs.renameSync(temporary, target);
    if (!fs.readFileSync(target).equals(content)) throw new Error(`Skill verification failed: ${target}`);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

export function runDoctor(options: InstallDoctorCommandOptions): void {
  const report = buildDoctorReport(options);
  writeCliJson(report);
  if (!report.ok) {
    setCliExitCode(1);
  }
}

function buildDoctorReport(options: InstallDoctorCommandOptions) {
  if (options.mode !== undefined) {
    throw new Error("--mode was removed; Agent Knock Knock checks supported terminal providers automatically");
  }
  if (options.workspace !== undefined) {
    throw new Error(
      "--workspace was removed from doctor; AKK now discovers verified terminal panes across workspaces"
    );
  }
  const timeoutMs = options.timeoutMs === undefined
    ? undefined
    : positiveMilliseconds(options.timeoutMs, "--timeout-ms");
  const openclawBin = String(
    options.openclawBin ?? resolveOptionalExecutable("openclaw")
  );
  const executables = {
    openclaw: openclawBin,
    ...(options.tmuxBin ? { tmux: String(options.tmuxBin) } : {}),
    herdr: String(options.herdrBin ?? resolveOptionalExecutable("herdr")),
    ...(options.codexBin ? { codex: String(options.codexBin) } : {}),
    ...(options.claudeBin ? { claude: String(options.claudeBin) } : {})
  };
  const checks = [{
    command: "node",
    status: "ok" as const,
    available: true,
    executable: process.execPath,
    version: process.versions.node,
    version_supported: versionAtLeast(process.versions.node, MINIMUM_NODE_VERSION),
    minimum_version: MINIMUM_NODE_VERSION
  }, ...runDoctorCapabilityProbes({
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    executables
  })];
  const root = packageRootDir();
  const packageFiles = [
    "dist/src/cli.js",
    "dist/src/cli-core.js",
    "dist/src/openclaw-plugin.js",
    "openclaw.plugin.json"
  ].map((relativePath) => {
    const filePath = path.join(root, relativePath);
    return { path: filePath, exists: fs.existsSync(filePath) };
  }).concat(packagedSkill(root).map(({ path, content, error }) => ({
    path, exists: !!content, error
  })));
  const capabilities = evaluateDoctorCapabilities(checks);
  const filesOk = packageFiles.every((check) => check.exists);
  const openclaw = runOpenClawChainDiagnostics({
    openclawBin,
    ...(timeoutMs === undefined ? {} : { timeoutMs })
  });
  const ok = capabilities.readiness === "ready" && filesOk && openclaw.ready;
  return {
    ok,
    readiness: ok
      ? "ready"
      : capabilities.readiness === "not_ready"
        ? "not_ready"
        : "partially_ready",
    selected_mode: capabilities.available_transports[0] ?? "terminal_provider",
    available_transports: capabilities.available_transports,
    live_terminal: {
      checked: false,
      required_for_install_readiness: false,
      detail:
        "Installation readiness checks tmux or a usable Herdr CLI and at least one supported coding-agent CLI. " +
        "AKK verifies a live eligible pane when delegation begins."
    },
    package_root: root,
    checks,
    package_files: packageFiles,
    capabilities: { tmux: capabilities.tmux, herdr: capabilities.herdr },
    openclaw,
    notes: [
      `Node.js ${MINIMUM_NODE_VERSION}+ and OpenClaw are required.`,
      "AKK supports Codex and Claude Code through shared tmux or local Herdr terminals.",
      "Coding-agent checks report exact native lifecycle/status profiles separately. A merely unprofiled complete version keeps native actions available through optimistic runtime validation with a compatibility warning; a known incompatible protocol reports native_actions_available=false while ordinary terminal Send and terminal-activity Watch remain available subject to native UI safety checks.",
      "Doctor does not require a live coding-agent pane; delegation discovers and verifies one at send time.",
      "Claude terminal completion is hook-free and fails closed unless the local transcript schema is verified.",
      `Herdr uses per-operation runtime capability checks; tested baselines are ${HERDR_COMPATIBILITY_PROFILES
        .map((profile) => `${profile.version}/protocol ${profile.protocol}`)
        .join(" and ")}. An untested version is not rejected by version number. This installation check does not verify live read/write capabilities; discovery and operations validate the current local Unix-socket endpoint.`
    ]
  };
}

type DoctorReport = ReturnType<typeof buildDoctorReport>;

function installNextActions({
  pendingRestart,
  verification
}: {
  pendingRestart: boolean;
  verification?: DoctorReport;
}): Array<{ action: string; command: string }> {
  if (pendingRestart) {
    return [
      { action: "apply_plugin_changes", command: "openclaw gateway restart" },
      { action: "verify", command: "agent-knock-knock doctor" }
    ];
  }
  if (verification && verification.ok !== true) {
    const remediation = verification.openclaw.checks.flatMap(
      (check) => check.remediation ?? []
    );
    return [...new Set(remediation)].map((command) => ({
      action: "repair",
      command
    }));
  }
  if (!verification) {
    return [{ action: "verify", command: "agent-knock-knock doctor" }];
  }
  return [{
    action: "start_shared_terminal",
    command: "tmux new -s akk-work -c \"$PWD\" codex # use claude instead when preferred"
  }];
}

function installOpenClawPlugin(
  openclawBin: string,
  root: string
): {
  mode: "linked" | "replaced";
  capabilityConsent: "accepted" | "not_supported";
} {
  const capabilityConsentArgs = openClawCapabilityConsentArgs(openclawBin);
  const capabilityConsent: "accepted" | "not_supported" =
    capabilityConsentArgs.length > 0 ? "accepted" : "not_supported";
  const linked = spawnSync(
    openclawBin,
    ["plugins", "install", "--link", ...capabilityConsentArgs, root],
    {
      encoding: "utf8",
      maxBuffer: INSTALL_COMMAND_MAX_BUFFER_BYTES
    }
  );
  if (linked.error) {
    throw new Error(`openclaw plugins install failed to start: ${linked.error.message}`);
  }
  if (linked.status === 0) {
    return {
      mode: "linked",
      capabilityConsent
    };
  }
  const failure = cleanProcessText(linked.stderr || linked.stdout)
    ?? `openclaw plugins install exited with status ${linked.status}`;
  if (!(/plugin already exists:/i.test(failure) ||
    /install cancelled;\s*rerun with --force\b/i.test(failure))) {
    throw new Error(failure);
  }
  runCheckedCommand(
    openclawBin,
    ["plugins", "install", "--force", ...capabilityConsentArgs, root],
    "openclaw plugins replace"
  );
  return {
    mode: "replaced",
    capabilityConsent
  };
}

function openClawCapabilityConsentArgs(openclawBin: string): string[] {
  const help = spawnSync(openclawBin, ["plugins", "install", "--help"], {
    encoding: "utf8",
    maxBuffer: INSTALL_COMMAND_MAX_BUFFER_BYTES
  });
  if (help.error || help.status !== 0) {
    return [];
  }
  return `${help.stdout ?? ""}\n${help.stderr ?? ""}`.includes("--accept-capabilities")
    ? ["--accept-capabilities"]
    : [];
}

function runCheckedCommand(
  command: string,
  args: string[],
  label: string
): void {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: INSTALL_COMMAND_MAX_BUFFER_BYTES
  });
  if (result.error) {
    throw new Error(`${label} failed to start: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(cleanProcessText(
      result.stderr || result.stdout || `${label} exited with status ${result.status}`
    ));
  }
}

function versionAtLeast(version: string, minimum: string): boolean {
  const parsed = version.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10));
  const required = minimum.split(".").slice(0, 3).map((part) => Number.parseInt(part, 10));
  if (parsed.length !== 3 || required.length !== 3 ||
    [...parsed, ...required].some((part) => !Number.isInteger(part) || part < 0)) {
    return false;
  }
  for (let index = 0; index < 3; index += 1) {
    if (parsed[index] !== required[index]) {
      return parsed[index] > required[index];
    }
  }
  return true;
}
