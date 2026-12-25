import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  CONNECTOR_PACKAGE,
  CONNECTOR_VERSION,
  SUPPORTED_DSH_VERSIONS,
} from "../src/constants.js";
import {
  Config,
  apply,
  assertSupportedDeepSeekHarness,
  createDeepSeekHarnessManifestResolver,
  type DeepSeekHarnessManifestResolver,
  inject,
  loadSupportedDeepSeekHarnessRuntime,
  name,
} from "../src/index.js";

const packageDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

test("exports the DSH plugin contract", () => {
  assert.equal(name, "agent-knock-knock-deepseek-harness");
  assert.deepEqual(inject, ["agents", "commands", "tools", "skills"]);
  assert.equal(typeof Config, "function");
  assert.equal(typeof apply, "function");
});

test("declares a standalone bundle and the reviewed DSH compatibility set", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(packageDirectory, "package.json"), "utf8"),
  );
  const lock = JSON.parse(
    fs.readFileSync(path.join(packageDirectory, "package-lock.json"), "utf8"),
  );
  const supportedRange = SUPPORTED_DSH_VERSIONS.join(" || ");
  assert.equal(manifest.name, CONNECTOR_PACKAGE);
  assert.equal(manifest.version, CONNECTOR_VERSION);
  assert.equal(lock.version, CONNECTOR_VERSION);
  assert.equal(lock.packages[""].version, CONNECTOR_VERSION);
  assert.deepEqual(lock.packages[""].peerDependencies, manifest.peerDependencies);
  assert.deepEqual(lock.packages[""].dependencies, manifest.dependencies);
  assert.equal(manifest.dsh.bundle.patch, "./cordis.patch.yml");
  assert.equal(manifest.peerDependencies["@deepseek-ai/cordis"], "4.0.1 || 4.0.2 || 4.0.4 || 4.0.5-alpha.1 || 4.0.5 || 4.1.0 || 4.2.1");
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-agent"], supportedRange);
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-commands"], supportedRange);
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-llm"], supportedRange);
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-skill"], supportedRange);
  assert.equal(manifest.peerDependencies["@deepseek-ai/dsh-tools"], supportedRange);
  const coreManifest = JSON.parse(fs.readFileSync(
    path.resolve(packageDirectory, "../..", "package.json"), "utf8",
  ));
  assert.equal(manifest.dependencies["@scotthuang/agent-knock-knock"], coreManifest.version);
  assert.equal(lock.packages["node_modules/@scotthuang/agent-knock-knock"].version, coreManifest.version);
  assert.equal(manifest.dependencies["@deepseek-ai/schemastery"], "3.19.0");
  for (const packageName of [
    "@deepseek-ai/dsh-agent",
    "@deepseek-ai/dsh-commands",
    "@deepseek-ai/dsh-llm",
    "@deepseek-ai/dsh-skill",
    "@deepseek-ai/dsh-tools",
    "@deepseek-ai/dsh-system-prompt",
    "@deepseek-ai/dsh-tool-registry-native",
  ]) {
    assert.equal(manifest.devDependencies[packageName], "0.3.0-rc.5");
  }
  assert.equal(manifest.devDependencies["@deepseek-ai/cordis"], "4.2.1");
  assert.ok(manifest.files.includes("skills/**/*.md"));

  const bundledSkill = fs.readFileSync(
    path.join(packageDirectory, "skills", "agent-knock-knock", "SKILL.md"),
    "utf8",
  );
  const canonicalSkill = fs.readFileSync(
    path.resolve(
      packageDirectory,
      "..",
      "..",
      "templates",
      "openclaw-skills",
      "agent-knock-knock",
      "SKILL.md",
    ),
    "utf8",
  );
  assert.equal(bundledSkill, canonicalSkill);
  assert.match(bundledSkill, /^---\nname: agent-knock-knock\n/u);
  assert.equal(
    manifest.scripts["skill:sync"],
    "node ../../scripts/sync-connector-skills.js --connector deepseek-harness",
  );
  assert.equal(
    manifest.scripts["skill:check"],
    "node ../../scripts/sync-connector-skills.js --check --connector deepseek-harness",
  );
  assert.equal(manifest.scripts["release:check"], "node scripts/release-check.mjs");

  const packed = spawnSync(
    process.execPath,
    [
      path.resolve(packageDirectory, "..", "..", "scripts", "verify-connector-skill-pack.js"),
      "--connector",
      "deepseek-harness",
    ],
    { cwd: packageDirectory, encoding: "utf8" },
  );
  assert.equal(packed.status, 0, packed.stderr || packed.stdout);
  assert.match(
    packed.stdout,
    /Verified deepseek-harness packaged Skill: sha256=[0-9a-f]{64}/u,
  );

  const patch = fs.readFileSync(path.join(packageDirectory, "cordis.patch.yml"), "utf8");
  assert.match(patch, /@scotthuang\/agent-knock-knock-deepseek-harness/u);
  assert.doesNotMatch(patch, /akk-bind/u);
});

for (const version of SUPPORTED_DSH_VERSIONS) {
  test(`accepts one exact launcher-owned DeepSeek Harness ${version} package set`, () => {
    assert.equal(
      assertSupportedDeepSeekHarness(fakeHarnessResolver({ launcherVersion: version })),
      version,
    );
  });
}

for (const launcherVersion of ["0.1.2-alpha.0", "0.3.0-rc.4", "0.3.0"]) {
  test(`rejects unreviewed DSH ${launcherVersion} before inspecting runtime packages`, () => {
    let runtimeReads = 0;
    const resolver = fakeHarnessResolver({
      launcherVersion,
      onRuntimeRead: () => { runtimeReads += 1; },
    });
    assert.throws(() => assertSupportedDeepSeekHarness(resolver), (error: Error) =>
      error.message.endsWith(`@deepseek-ai/dsh is ${launcherVersion}`));
    assert.equal(runtimeReads, 0);
  });
}

test("rejects a split launcher-owned DeepSeek Harness runtime package set", () => {
  const resolver = fakeHarnessResolver({
    launcherVersion: "0.2.2-rc.5",
    versions: { "@deepseek-ai/dsh-tools": "0.2.2-rc.3" },
  });
  assert.throws(
    () => assertSupportedDeepSeekHarness(resolver),
    /coherent DeepSeek Harness 0\.2\.2-rc\.5 package set; @deepseek-ai\/dsh-tools is 0\.2\.2-rc\.3/u,
  );
});

test("rejects a split launcher-owned DeepSeek Harness runtime anchor", () => {
  const resolver = fakeHarnessResolver({
    launcherVersion: "0.1.2-alpha.1",
    runtimeAnchorVersion: "0.1.1-rc.2",
  });
  assert.throws(
    () => assertSupportedDeepSeekHarness(resolver),
    /coherent DeepSeek Harness 0\.1\.2-alpha\.1 package set; @deepseek-ai\/dsh-base is 0\.1\.1-rc\.2/u,
  );
});

test("rejects a launcher-owned DeepSeek Harness runtime package that is missing", () => {
  const resolver = fakeHarnessResolver({
    missing: "@deepseek-ai/dsh-commands",
  });
  assert.throws(
    () => assertSupportedDeepSeekHarness(resolver),
    /could not verify @deepseek-ai\/dsh-commands: package missing/u,
  );
});

test("launcher resolution is not masked by connector checkout devDependencies", () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-version-test-"));
  try {
    const launcherDirectory = path.join(temporary, "launcher");
    const connectorDirectory = path.join(temporary, "connector");
    const launcherEntry = path.join(launcherDirectory, "lib", "bin.js");
    writePackage(launcherDirectory, "@deepseek-ai/dsh", "0.1.2-alpha.1");
    writePackage(connectorDirectory, "test-connector", "1.0.0");
    fs.mkdirSync(path.dirname(launcherEntry), { recursive: true });
    fs.writeFileSync(launcherEntry, "", "utf8");
    const runtimeAnchorDirectory = path.join(
      launcherDirectory,
      "node_modules",
      "@deepseek-ai",
      "dsh-base",
    );
    writePackage(
      runtimeAnchorDirectory,
      "@deepseek-ai/dsh-base",
      "0.1.2-alpha.1",
    );

    for (const packageName of [
      "@deepseek-ai/dsh-agent",
      "@deepseek-ai/dsh-commands",
      "@deepseek-ai/dsh-llm",
      "@deepseek-ai/dsh-skill",
      "@deepseek-ai/dsh-tools",
    ]) {
      const hostVersion = packageName === "@deepseek-ai/dsh-llm"
        ? "0.1.1-rc.2"
        : "0.1.2-alpha.1";
      writePackage(
        path.join(runtimeAnchorDirectory, "node_modules", packageName),
        packageName,
        hostVersion,
      );
      writePackage(
        path.join(connectorDirectory, "node_modules", packageName),
        packageName,
        "0.1.1-rc.2",
      );
    }

    const requireFromConnector = createRequire(
      path.join(connectorDirectory, "package.json"),
    );
    const connectorLlm = JSON.parse(fs.readFileSync(
      requireFromConnector.resolve("@deepseek-ai/dsh-llm/package.json"),
      "utf8",
    ));
    assert.equal(connectorLlm.version, "0.1.1-rc.2");

    const resolver = createDeepSeekHarnessManifestResolver(launcherEntry);
    assert.throws(
      () => assertSupportedDeepSeekHarness(resolver),
      /@deepseek-ai\/dsh-llm is 0\.1\.1-rc\.2/u,
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

test("loads runtime helpers from the launcher-owned set instead of connector devDependencies", async () => {
  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-runtime-test-"));
  try {
    const launcherDirectory = path.join(temporary, "launcher");
    const launcherEntry = path.join(launcherDirectory, "lib", "bin.js");
    writePackage(launcherDirectory, "@deepseek-ai/dsh", "0.1.2-alpha.1");
    fs.mkdirSync(path.dirname(launcherEntry), { recursive: true });
    fs.writeFileSync(launcherEntry, "", "utf8");
    const runtimeAnchorDirectory = path.join(
      launcherDirectory,
      "node_modules",
      "@deepseek-ai",
      "dsh-base",
    );
    writePackage(
      runtimeAnchorDirectory,
      "@deepseek-ai/dsh-base",
      "0.1.2-alpha.1",
    );

    for (const packageName of [
      "@deepseek-ai/dsh-agent",
      "@deepseek-ai/dsh-commands",
      "@deepseek-ai/dsh-llm",
      "@deepseek-ai/dsh-skill",
      "@deepseek-ai/dsh-tools",
    ]) {
      const hostBody = packageName === "@deepseek-ai/dsh-llm"
        ? "export function createUserMessage() { return 'host-alpha-llm'; }\n"
        : packageName === "@deepseek-ai/dsh-tools"
          ? "export function assertSupportedJsonSchema() { return 'host-alpha-tools'; }\n"
          : "";
      writePackage(
        path.join(runtimeAnchorDirectory, "node_modules", packageName),
        packageName,
        "0.1.2-alpha.1",
        hostBody,
      );
    }

    const requireFromConnector = createRequire(
      path.join(packageDirectory, "package.json"),
    );
    const connectorLlm = JSON.parse(fs.readFileSync(
      requireFromConnector.resolve("@deepseek-ai/dsh-llm/package.json"),
      "utf8",
    ));
    assert.ok((SUPPORTED_DSH_VERSIONS as readonly string[]).includes(connectorLlm.version));

    const runtime = await loadSupportedDeepSeekHarnessRuntime(
      createDeepSeekHarnessManifestResolver(launcherEntry),
    );
    assert.equal(runtime.version, "0.1.2-alpha.1");
    assert.equal(
      (runtime.createUserMessage as unknown as () => string)(),
      "host-alpha-llm",
    );
    assert.equal(
      (runtime.assertSupportedJsonSchema as unknown as () => string)(),
      "host-alpha-tools",
    );
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
});

for (const [version, storePackage] of [
  ["0.1.2-alpha.1", "@deepseek-ai/dsh-session"],
  ["0.2.2-rc.5", "@deepseek-ai/dsh-session"],
  ["0.3.0-rc.5", "@deepseek-ai/dsh-session-store"],
] as const) {
  test(`detects recovery through the launcher-owned ${storePackage} on ${version}`, async () => {
    for (const flushMethod of ["flush() {}", ""]) {
      const fixture = recoveryRuntimeFixture(version, storePackage, flushMethod);
      try {
        const runtime = await loadSupportedDeepSeekHarnessRuntime(fixture.resolver);
        assert.equal(runtime.version, version);
        assert.equal(runtime.supportsCallbackRecovery, flushMethod.length > 0);
      } finally { fixture.remove(); }
    }
  });

  test(`rejects a split ${storePackage} before importing it on ${version}`, async () => {
    const fixture = recoveryRuntimeFixture(version, storePackage, "flush() {}", "0.1.1-rc.2");
    try {
      await assert.rejects(loadSupportedDeepSeekHarnessRuntime(fixture.resolver), (error: Error) =>
        error.message.includes(`coherent DeepSeek Harness ${version} package set; ${storePackage} is 0.1.1-rc.2`));
    } finally { fixture.remove(); }
  });
}

test("DSH 0.3 cannot recover from the session model when the store package is missing", async () => {
  const fixture = recoveryRuntimeFixture("0.3.0-rc.5", "@deepseek-ai/dsh-session-store");
  try {
    const runtime = await loadSupportedDeepSeekHarnessRuntime(fixture.resolver);
    assert.equal(runtime.supportsCallbackRecovery, false);
  } finally { fixture.remove(); }
});

function recoveryRuntimeFixture(version: string, storePackage: string, flushMethod?: string, storeVersion = version) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-recovery-capability-"));
  const entry = path.join(directory, "bin.js");
  writePackage(directory, "@deepseek-ai/dsh", version);
  fs.writeFileSync(entry, "", "utf8");
  const anchor = path.join(directory, "node_modules", "@deepseek-ai", "dsh-base");
  writePackage(anchor, "@deepseek-ai/dsh-base", version);
  const modules = {
    "@deepseek-ai/dsh-agent": "", "@deepseek-ai/dsh-commands": "", "@deepseek-ai/dsh-skill": "",
    "@deepseek-ai/dsh-llm": "export function createUserMessage() {}",
    "@deepseek-ai/dsh-tools": "export function assertSupportedJsonSchema() {}",
    "@deepseek-ai/dsh-api-session-controller": "export class SessionController { resolveAgent() {} }",
    "@deepseek-ai/dsh-session-query": "export class SessionQueryEngine { observeSession() {} }",
    // In 0.3 the session model is still installed, but does not own the store.
    ...(storePackage === "@deepseek-ai/dsh-session-store"
      ? { "@deepseek-ai/dsh-session": "throw new Error('unexpected legacy recovery import');" } : {}),
  };
  if (flushMethod !== undefined) {
    const body = storeVersion !== version
      ? "throw new Error('split recovery module must not execute');"
      : `export class SessionStore { get() {} ${flushMethod} }`;
    writePackage(path.join(anchor, "node_modules", storePackage), storePackage, storeVersion, body);
  }
  for (const [packageName, body] of Object.entries(modules)) {
    writePackage(path.join(anchor, "node_modules", packageName), packageName, version, body);
  }
  return { resolver: createDeepSeekHarnessManifestResolver(entry),
    remove: () => fs.rmSync(directory, { recursive: true, force: true }) };
}

function fakeHarnessResolver(options: {
  launcherVersion?: string;
  runtimeAnchorVersion?: string;
  versions?: Readonly<Record<string, string>>;
  missing?: string;
  onRuntimeRead?: () => void;
} = {}): DeepSeekHarnessManifestResolver {
  return {
    launcherManifest: () => ({
      name: "@deepseek-ai/dsh",
      version: options.launcherVersion ?? "0.1.2-alpha.1",
    }),
    runtimeAnchorManifest: () => ({
      name: "@deepseek-ai/dsh-base",
      version: options.runtimeAnchorVersion ??
        options.launcherVersion ??
        "0.1.2-alpha.1",
    }),
    runtimePackageManifest(packageName: string): unknown {
      options.onRuntimeRead?.();
      if (packageName === options.missing) throw new Error("package missing");
      return {
        name: packageName,
        version: options.versions?.[packageName] ??
          options.launcherVersion ??
          "0.1.2-alpha.1",
      };
    },
    runtimePackageEntry(): string {
      throw new Error("runtime entry is not used by manifest-only tests");
    },
  };
}

function writePackage(
  directory: string,
  name: string,
  version: string,
  moduleBody = "",
): void {
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(
    path.join(directory, "package.json"),
    `${JSON.stringify({ name, version, type: "module", main: "index.js" })}\n`,
    "utf8",
  );
  fs.writeFileSync(path.join(directory, "index.js"), moduleBody, "utf8");
}
