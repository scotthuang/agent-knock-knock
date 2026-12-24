#!/usr/bin/env node
// Local, post-publication only. Never invoke a publisher or remove a checkout.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const parentDir = (home) => path.join(home, ".local/share/agent-knock-knock/research");
const marker = ".akk-release-workspace.json";
const receipt = "release-cleanup.json";
const core = "@scotthuang/agent-knock-knock";
const kinds = { core, pi: core + "-pi", dsh: core + "-deepseek-harness" };
const smokeDir = /^public-(core|pi|dsh)-[a-z0-9_]{8}$/u;

function requireCheck(ok, detail) {
  if (!ok) throw new Error(detail);
}

function identity(dir) {
  const stat = fs.lstatSync(dir, { bigint: true });
  requireCheck(stat.isDirectory() && dir === fs.realpathSync(dir), "Expected a physical release directory");
  return { schema: 1, dir, dev: String(stat.dev), ino: String(stat.ino) };
}

export function createWorkspace(home = os.homedir()) {
  const parent = parentDir(home);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(parent), "akk-release-"));
  fs.writeFileSync(path.join(dir, marker), JSON.stringify(identity(dir)), { flag: "wx", mode: 0o600 });
  return dir;
}

// Never take deletion targets from receipts or caller-provided globs.
function physical(root, relative) {
  let current = root;
  for (const name of relative.split("/")) {
    requireCheck(name && name !== "." && name !== ".." && !name.includes("\\"), "Invalid path segment");
    current = path.join(current, name);
    const st = fs.lstatSync(current, { throwIfNoEntry: false });
    if (!st) return undefined;
    requireCheck(!st.isSymbolicLink(), "Refusing symlink at " + relative);
  }
  return current;
}

function read(root, relative) {
  const file = physical(root, relative);
  requireCheck(file && fs.statSync(file).isFile(), "Missing " + relative);
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function verifiedVersions(root, names) {
  const proof = read(root, "artifacts/verification.json");
  const github = read(root, "public/github-release-verification.json");
  const frozenCore = proof.artifacts.find((entry) => entry.name === core);
  requireCheck(frozenCore && /^[a-f0-9]{40}$/u.test(proof.merge_commit), "Missing release commit or core");
  const versions = {};
  for (const [kind, name] of Object.entries(kinds)) {
    const meta = read(root, "public/" + kind + "-verification.json");
    const { version, filename, sha256 } = meta;
    const distTag = version.includes("-") ? "next" : "latest";
    const tag = { core: "v", pi: "pi-v", dsh: "deepseek-harness-v" }[kind] + version;
    const frozen = proof.artifacts.find((entry) => entry.name === name);
    requireCheck(meta.name === name && meta.passed === true && meta.frozen_artifact_match === true &&
      meta.dist_tags?.[distTag] === version && (kind === "core" || meta.core_pin === frozenCore.version) &&
      /^\d+\.\d+\.\d+(?:-[\w.-]+)?$/u.test(version) &&
      filename === name.slice(1).replace("/", "-") + "-" + version + ".tgz" &&
      frozen?.version === version && frozen.filename === filename && frozen.sha256 === sha256 &&
      frozen.files > 0 && github[tag]?.commit === proof.merge_commit &&
      github[tag]?.verified_downloads?.[filename]?.sha256 === sha256,
      "Incomplete or mismatched publication evidence for " + kind);
    for (const dir of ["artifacts", "public"]) {
      const file = physical(root, dir + "/" + filename);
      requireCheck(file && fs.statSync(file).isFile() &&
        createHash("sha256").update(fs.readFileSync(file)).digest("hex") === sha256,
        "Archive mismatch in " + dir + "/" + filename);
    }
    // A failed first install can coexist with a later successful clean install.
    const registered = names.some((dir) => {
      if (smokeDir.exec(dir)?.[1] !== kind || !physical(root, dir + "/result.json")) return false;
      const check = read(root, dir + "/result.json");
      const installed = check.artifacts?.[kind];
      return check.kind === kind && check.success === true && check.registration?.ok === true &&
        installed?.sha256 === sha256 && installed.matching_installed_package_files === frozen.files &&
        check.artifacts?.core?.sha256 === frozenCore.sha256 &&
        check.artifacts.core.matching_installed_package_files === frozenCore.files;
    });
    requireCheck(registered, "No matching clean install and registration for " + kind);
    versions[kind] = version;
  }
  const hub = read(root, "clawhub-live-receipt/receipt.json");
  requireCheck(hub.version === versions.core && hub.sha256 === frozenCore.sha256 &&
    ["accepted_pending", "published_verified"].includes(hub.phase), "Missing ClawHub submission receipt");
  const market = read(root, "market-public-verification.json");
  requireCheck(market.status === 200 && market.identity === kinds.dsh && market.version === versions.dsh &&
    market.installSpec === kinds.dsh + "@" + versions.dsh && market.compatible === true &&
    market.entryDefault === versions.dsh && market.realMarketSearch === true && market.parser === "official",
    "Missing public DSH market verification");
  return versions;
}

function targets(root, names) {
  const planned = [];
  function add(relative, expectedPackage) {
    const dir = physical(root, relative);
    if (!dir) return;
    const stat = fs.lstatSync(dir);
    requireCheck(stat.isDirectory(), "Unexpected file at " + relative);
    if (expectedPackage) {
      const manifest = read(root, path.posix.dirname(relative) + "/package.json");
      requireCheck(manifest.name === expectedPackage, "Unexpected package at " + relative);
    }
    planned.push({ relative, dev: stat.dev, ino: stat.ino });
  }
  for (const name of names) {
    if (smokeDir.test(name)) add(name + "/prefix/node_modules", "private-release-smoke");
    if (/^public-smoke-npm-cache(?:-(core|pi|dsh))?$/u.test(name)) add(name + "/_cacache");
    if (/^isolated-host-(core|pi|dsh)$/u.test(name)) add(name + "/node_modules", "release-host-dependency-cache");
    if (/^unpack-verified-[a-z0-9_]{8}$/u.test(name)) {
      for (const kind of Object.keys(kinds)) add(name + "/" + kind + "/node_modules", "isolated-archive-load-probe");
    }
    if (!["source", "publish-main", "gate-source", "final-review", "review", "oc-contract"].includes(name)) continue;
    const checkout = physical(root, name);
    if (!physical(root, name + "/.git") || read(root, name + "/package.json").name !== core) continue;
    const git = (...args) => execFileSync("git", ["-C", checkout, ...args], {
      encoding: "utf8", env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" }
    }).trim();
    requireCheck(git("rev-parse", "--show-toplevel") === checkout &&
      !git("status", "--porcelain", "--untracked-files=normal"), "Keep dirty checkout " + name);
    const outputs = ["node_modules", "dist"];
    for (const connector of ["pi", "deepseek-harness"]) {
      for (const entry of ["node_modules", "lib", ".test-dist"]) {
        outputs.push("connectors/" + connector + "/" + entry);
      }
    }
    requireCheck(!git("ls-files", "--", ...outputs), "Tracked files under build output in " + name);
    for (const output of outputs) add(name + "/" + output);
  }
  return planned;
}

export function finishWorkspace(root, { preview = false, home = os.homedir() } = {}) {
  const parent = parentDir(home);
  const id = identity(root);
  requireCheck(path.dirname(root) === fs.realpathSync(parent) && /^akk-release-[a-zA-Z0-9]{6}$/u.test(path.basename(root)) &&
    JSON.stringify(read(root, marker)) === JSON.stringify(id), "Not an original AKK release workspace");
  for (const cwd of [process.cwd(), process.env.INIT_CWD, import.meta.dirname].filter(Boolean)) {
    const dir = fs.realpathSync(cwd);
    requireCheck(dir !== root && !dir.startsWith(root + path.sep), "Run finish outside the release workspace");
  }
  if (physical(root, receipt)) {
    const previous = read(root, receipt);
    requireCheck(previous.workspace === root && previous.finishedAt && Array.isArray(previous.directories),
      "Invalid cleanup receipt");
    return { alreadyCleaned: true, receipt: path.join(root, receipt) };
  }
  const names = fs.readdirSync(root);
  const versions = verifiedVersions(root, names);
  const planned = targets(root, names);
  const directories = planned.map((item) => item.relative);
  if (preview) return { preview, versions, directories };
  const lock = path.join(root, ".cleanup-in-progress");
  fs.mkdirSync(lock, { mode: 0o700 });
  try {
    requireCheck(!physical(root, receipt), "Another finish completed first");
    for (const item of planned) {
      const dir = physical(root, item.relative);
      const st = dir && fs.lstatSync(dir);
      requireCheck(st?.dev === item.dev && st.ino === item.ino, "Directory changed at " + item.relative);
      fs.rmSync(dir, { recursive: true, maxRetries: 2 });
    }
    const report = { workspace: root, versions, directories, finishedAt: new Date().toISOString() };
    const temporary = path.join(lock, receipt);
    fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, path.join(root, receipt));
    return { ...report, receipt: path.join(root, receipt) };
  } finally {
    fs.rmdirSync(lock);
  }
}

if (import.meta.main) {
  try {
    const [command, root, flag, ...extra] = process.argv.slice(2);
    if (command === "create" && root === undefined) console.log(createWorkspace());
    else if (command === "finish" && root && !extra.length && (flag === undefined || flag === "--dry-run")) {
      console.log(JSON.stringify(finishWorkspace(root, { preview: flag === "--dry-run" }), null, 2));
    } else throw new Error("Expected create or finish <release-directory> [--dry-run]");
  } catch (error) {
    console.error("AKK release workspace: " + error.message);
    process.exitCode = 1;
  }
}
