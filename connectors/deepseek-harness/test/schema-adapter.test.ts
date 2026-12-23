import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import {
  assertSupportedJsonSchema,
  validateJsonSchemaValue,
} from "@deepseek-ai/dsh-tools";
import { createHostAdapter } from "@scotthuang/agent-knock-knock/host-adapter";

import { loadBundledAkkSkillBundle } from "../src/bundled-skill.js";

import {
  adaptHostToolInputSchema,
  compileAuthoritativeInputValidator,
} from "../src/schema-adapter.js";

test("all pinned AKK schemas pass the shared supported DSH validator", async () => {
  const adapter = createHostAdapter({
    listProjectionVersion: 5,
    environmentForContext: () => ({}),
    lifecycleEnvironment: {},
    logger: { info() {}, warn() {} },
  });
  try {
    const document = loadBundledAkkSkillBundle().document;
    const registeredNames = adapter.tools.map((tool) => tool.name);
    const handshake = adapter.verifyCapabilityHandshake(document, registeredNames);
    assert.equal(handshake.toolCount, registeredNames.length);
    assert.deepEqual(handshake.toolNames, registeredNames);
    assert.throws(
      () => adapter.verifyCapabilityHandshake(document, registeredNames.slice(1)),
      /registered tool names/u,
    );
    assert.throws(
      () => adapter.verifyCapabilityHandshake(`${document}drift`, registeredNames),
      /capability handshake/u,
    );
    // Since 0.16.33 only native_inspect's inspection description changed.
    // It now lists Claude Code 2.1.331. All 27 input contracts are unchanged.
    assert.equal(adapter.tools.length, 27);
    assert.equal(
      catalogDigest(adapter),
      "274f3f277aa2a2b560e7bf4bf54ce5463e8e3402fc8bf5302bf507b41cb93af6"
    );
    for (const tool of adapter.tools) {
      const discovery = adaptHostToolInputSchema(
        tool.inputSchema,
        assertSupportedJsonSchema,
      );
      assert.doesNotThrow(() => assertSupportedJsonSchema(discovery), tool.name);
      assert.doesNotThrow(
        () => compileAuthoritativeInputValidator(tool.inputSchema),
        tool.name,
      );
    }
  } finally {
    await adapter.lifecycle.stop();
  }
});

function catalogDigest(adapter: ReturnType<typeof createHostAdapter>): string {
  return createHash("sha256").update(JSON.stringify({
    command: [
      adapter.command.name,
      adapter.command.description,
      adapter.command.acceptsArgs
    ],
    tools: adapter.tools.map((tool) => [
      tool.name,
      tool.description,
      tool.inputSchema
    ])
  })).digest("hex");
}

test("discovery projection may omit unsupported conditions but execution does not", async () => {
  const adapter = createHostAdapter({
    environmentForContext: () => ({}),
    lifecycleEnvironment: {},
    logger: { info() {}, warn() {} },
  });
  try {
    const send = adapter.tools.find((tool) =>
      tool.name === "agent_knock_knock_send"
    );
    assert.ok(send);
    const discovery = adaptHostToolInputSchema(
      send.inputSchema,
      assertSupportedJsonSchema,
    );
    assertSupportedJsonSchema(discovery);
    const validateAuthoritative = compileAuthoritativeInputValidator(
      send.inputSchema,
    );

    assert.deepEqual(validateJsonSchemaValue(discovery, { request: "work" }), []);
    assert.doesNotThrow(() => validateAuthoritative({ request: "work" }));

    const conditionallyInvalid = { request: "", turn_id: "turn:fake" };
    assert.deepEqual(
      validateJsonSchemaValue(discovery, conditionallyInvalid),
      [],
      "the discovery subset intentionally cannot encode minLength + oneOf/not",
    );
    assert.throws(
      () => validateAuthoritative(conditionallyInvalid),
      /authoritative AKK tool schema/u,
    );

    assert.notDeepEqual(
      validateJsonSchemaValue(discovery, { request: "work", injected: true }),
      [],
      "closed object shape remains enforced by DSH discovery",
    );
    assert.throws(
      () => validateAuthoritative({ request: "work", injected: true }),
      /authoritative AKK tool schema/u,
    );
  } finally {
    await adapter.lifecycle.stop();
  }
});
