import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";

const { createWorkspace, finishWorkspace } = await import(
  new URL("../../scripts/release-workspace.js", import.meta.url).href
);
const core = "@scotthuang/agent-knock-knock";
const dsh = core + "-deepseek-harness";
const versions = { core: "1.0.1", pi: "0.1.0-poc.5", dsh: "0.1.0-rc.6" };
const cache = "public-smoke-npm-cache/_cacache";

function fixture(t: TestContext) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "akk-release-home-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const root = createWorkspace(home);
  const file = (rel: string) => path.join(root, rel);
  function write(rel: string, value: unknown) {
    fs.mkdirSync(path.dirname(file(rel)), { recursive: true });
    fs.writeFileSync(file(rel), JSON.stringify(value));
  }
  const read = (rel: string) => JSON.parse(fs.readFileSync(file(rel), "utf8"));
  const mkdir = (rel: string) => fs.mkdirSync(file(rel), { recursive: true });
  const exists = (rel: string) => fs.existsSync(file(rel));
  const finish = (preview = false) => finishWorkspace(root, { home, preview });

  const commit = "a".repeat(40);
  const github = {};
  const artifacts: Record<string, unknown>[] = [];
  const installed = {};
  for (const [kind, name, prefix] of [
    ["core", core, "v"], ["pi", core + "-pi", "pi-v"], ["dsh", dsh, "deepseek-harness-v"]
  ] as const) {
    const version = versions[kind];
    const filename = name.slice(1).replace("/", "-") + "-" + version + ".tgz";
    const sha256 = createHash("sha256").update(JSON.stringify(kind)).digest("hex");
    for (const dir of ["artifacts", "public"]) write(dir + "/" + filename, kind);
    const artifact = { name, version, filename, sha256, files: 3 };
    artifacts.push(artifact);
    github[prefix + version] = { commit, verified_downloads: { [filename]: { sha256 } } };
    write("public/" + kind + "-verification.json", {
      ...artifact, passed: true, frozen_artifact_match: true, core_pin: versions.core,
      dist_tags: { [kind === "core" ? "latest" : "next"]: version },
    });
    installed[kind] = { sha256, matching_installed_package_files: 3 };
    write("public-" + kind + "-a_b12345/result.json", {
      kind, success: true, registration: { ok: true }, artifacts: installed
    });
  }
  write("artifacts/verification.json", { merge_commit: commit, artifacts });
  write("public/github-release-verification.json", github);
  write("clawhub-live-receipt/receipt.json", {
    version: versions.core, phase: "accepted_pending", sha256: artifacts[0].sha256
  });
  write("market-public-verification.json", {
    status: 200, identity: dsh, version: versions.dsh, compatible: true, entryDefault: versions.dsh,
    installSpec: dsh + "@" + versions.dsh, realMarketSearch: true, parser: "official"
  });
  mkdir(cache);
  function checkout() {
    // A minimal empty repository lets the real Git checks see ignored vs. dirty files.
    for (const dir of ["objects", "refs", "info"]) mkdir("source/.git/" + dir);
    fs.writeFileSync(file("source/.git/HEAD"), "ref: refs/heads/main\n");
    fs.writeFileSync(file("source/.git/info/exclude"), "package.json\nnode_modules/\ndist/\nlib/\n");
    write("source/package.json", { name: core });
    mkdir("source/dist");
  }
  return { home, root, file, write, read, exists, mkdir, finish, checkout };
}

test("release finish previews and only cleans generated outputs once after all three installs", (t) => {
  const { file, read, write, exists, mkdir, finish, checkout } = fixture(t);
  checkout();
  write("public-dsh-a_b12345/prefix/package.json", { name: "private-release-smoke" });
  write("isolated-host-pi/package.json", { name: "release-host-dependency-cache" });
  write("unpack-verified-example1/core/package.json", { name: "isolated-archive-load-probe" });
  const temporary = [cache, "source/dist", "source/connectors/pi/lib", "source/node_modules",
    "public-dsh-a_b12345/prefix/node_modules", "isolated-host-pi/node_modules",
    "unpack-verified-example1/core/node_modules"];
  const keep = ["user/node_modules", "rollback/dist", "public-core-backup/prefix/node_modules",
    "public-smoke-npm-cache/_logs", "source/backup/dist"];
  for (const rel of [...temporary, ...keep]) mkdir(rel);
  const preview = finish(true);
  assert.deepEqual(preview.directories.sort(), temporary.sort());
  assert.ok(temporary.every(exists));
  assert.equal(exists("release-cleanup.json"), false);
  finish();
  assert.ok(temporary.every((rel) => !exists(rel)));
  assert.ok(keep.every(exists));
  assert.deepEqual(read("release-cleanup.json").versions, versions);
  assert.ok(exists("artifacts/scotthuang-agent-knock-knock-1.0.1.tgz"));
  assert.ok(exists("public-dsh-a_b12345/result.json"));
  assert.equal(fs.statSync(file("release-cleanup.json")).mode & 0o077, 0);
  mkdir(cache);
  assert.equal(finish().alreadyCleaned, true);
  assert.ok(exists(cache));
});

test("incomplete releases or changed public artifacts leave the workspace intact", (t) => {
  const { read, write, finish, exists, file } = fixture(t);
  for (const [rel, patch, reason] of [
    ["public/dsh-verification.json", { core_pin: "1.0.0" }, /publication evidence for dsh/],
    ["public-pi-a_b12345/result.json", { registration: { ok: false } }, /registration for pi/],
    ["clawhub-live-receipt/receipt.json", { phase: "unknown" }, /ClawHub/],
    ["market-public-verification.json", { entryDefault: "0.1.0-rc.2" }, /market/],
  ] as const) {
    const original = read(rel);
    write(rel, { ...original, ...patch });
    assert.throws(() => finish(), reason);
    assert.ok(exists(cache));
    write(rel, original);
  }
  write("public/scotthuang-agent-knock-knock-1.0.1.tgz", "unexpected");
  assert.throws(() => finish(), /Archive mismatch/);
  fs.unlinkSync(file("artifacts/verification.json"));
  assert.throws(() => finish(), /Missing artifacts/);
  assert.ok(exists(cache));
  assert.ok(!exists("release-cleanup.json"));
});

test("dirty checkouts, symlinks, invalid receipts and copied identities prevent deletion", (t) => {
  const { read, write, finish, file, exists, checkout, home, mkdir } = fixture(t);
  checkout();
  write("source/draft.txt", "keep");
  assert.throws(() => finish(), /dirty checkout/);
  assert.ok(exists("source/dist"));
  fs.unlinkSync(file("source/draft.txt"));
  fs.symlinkSync(home, file("isolated-host-pi"), "dir");
  assert.throws(() => finish(), /symlink/);
  fs.unlinkSync(file("isolated-host-pi"));
  mkdir("public-core-rollback/prefix/node_modules");
  write("public-core-rollback/prefix/package.json", { name: "unrelated" });
  assert.throws(() => finish(), /Unexpected package/);
  assert.ok(exists("public-core-rollback/prefix/node_modules"));
  write("release-cleanup.json", {});
  assert.throws(() => finish(), /Invalid cleanup receipt/);
  fs.unlinkSync(file("release-cleanup.json"));
  const marker = ".akk-release-workspace.json";
  write(marker, { ...read(marker), ino: "0" });
  assert.throws(() => finish(), /original AKK release workspace/);
  assert.ok(exists(cache));
  assert.ok(exists("source/dist"));
});
