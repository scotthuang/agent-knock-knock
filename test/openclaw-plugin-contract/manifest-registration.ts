import {
  test,
  assert,
  createHash,
  fs,
  path,
  plugin,
  assertNoModelOpaqueAuthority,
  packageRoot,
  readManifest,
  requiredName,
  requiredStringArray,
  sorted,
  type ContractTestApi,
  type Manifest,
  type ToolDefinition
} from "../support/openclaw-plugin-contract-support.js";

test("OpenClaw branding uses the portable fixed icon asset", () => {
  const manifest = readManifest();
  assert.equal(Object.hasOwn(manifest, "icon"), false);

  const icon = fs.readFileSync(path.join(packageRoot, "assets", "icon.png"));
  const documentationIcon = fs.readFileSync(
    path.join(packageRoot, "docs", "assets", "agent-knock-knock-icon.png")
  );
  assert.deepEqual(icon, documentationIcon);
  assert.deepEqual(
    [...icon.subarray(0, 8)],
    [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  );
  assert.equal(icon.readUInt32BE(16), 512);
  assert.equal(icon.readUInt32BE(20), 512);

  const packageJson = JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8")
  ) as { files?: string[] };
  assert.ok(packageJson.files?.includes("assets/icon.png"));
});

test("OpenClaw runtime registrations match the published manifest", () => {
  const manifest = readManifest();
  const registeredCommands: string[] = [];
  const registeredTools: string[] = [];
  const toolDefinitions = new Map<string, ToolDefinition>();

  const api: ContractTestApi = {
    pluginConfig: {},
    logger: {
      info() {},
      warn() {}
    },
    registerGatewayMethod() {},
    registerService() {},
    registerCommand(command) {
      registeredCommands.push(requiredName(command.name, "runtime command"));
    },
    registerTool(tool, options) {
      const definition = typeof tool === "function" ? tool({}) : tool;
      const runtimeName = requiredName(definition.name, "runtime tool");
      const metadataName = requiredName(options?.name, "tool registration metadata");
      assert.equal(metadataName, runtimeName);
      registeredTools.push(runtimeName);
      toolDefinitions.set(runtimeName, definition);
    }
  };

  (
    plugin as unknown as {
      register(api: ContractTestApi): void;
    }
  ).register(api);

  for (const [name, definition] of toolDefinitions) {
    assertNoModelOpaqueAuthority(
      definition.parameters,
      `$.registeredTools.${name}.parameters`
    );
  }

  const contractedTools = requiredStringArray(
    manifest.contracts?.tools,
    "contracts.tools"
  );
  const activatedCommands = requiredStringArray(
    manifest.activation?.onCommands,
    "activation.onCommands"
  );
  const commandAliases = (manifest.commandAliases ?? []).map((alias) =>
    requiredName(alias.name, "command alias")
  );
  const metadataTools = Object.keys(manifest.toolMetadata ?? {});

  assert.deepEqual(sorted(registeredTools), sorted(contractedTools));
  assert.deepEqual(registeredTools, [
    "agent_knock_knock_list",
    "agent_knock_knock_watches",
    "agent_knock_knock_watch",
    "agent_knock_knock_unwatch",
    "agent_knock_knock_list_resumable_threads",
    "agent_knock_knock_native_inspect",
    "agent_knock_knock_model_options",
    "agent_knock_knock_repair_model_control",
    "agent_knock_knock_set_model",
    "agent_knock_knock_permission_options",
    "agent_knock_knock_set_permissions",
    "agent_knock_knock_identify_foreground",
    "agent_knock_knock_identify_and_send",
    "agent_knock_knock_new_thread",
    "agent_knock_knock_desktop_create",
    "agent_knock_knock_reconcile_binding",
    "agent_knock_knock_resume_thread",
    "agent_knock_knock_status",
    "agent_knock_knock_send",
    "agent_knock_knock_respond",
    "agent_knock_knock_respond_interaction",
    "agent_knock_knock_approve",
    "agent_knock_knock_renew",
    "agent_knock_knock_recover",
    "agent_knock_knock_retry_callback",
    "agent_knock_knock_cancel",
    "agent_knock_knock_close"
  ]);
  // Core 0.16.34 adds Claude Code 2.1.331 to native_inspect's description.
  const schemaBytes = JSON.stringify(
    registeredTools.map((name) => [name, toolDefinitions.get(name)?.parameters])
  );
  assert.equal(
    createHash("sha256").update(schemaBytes).digest("hex"),
    "cb12d1b16b3322657f38fb231463fc30e7a1d7f5c48422f2d64bd9276375dc04"
  );
  assert.deepEqual(sorted(metadataTools), sorted(contractedTools));
  assert.match(
    manifest.description ?? "",
    /native inspection, model and thread lifecycle operations/u
  );
  assert.match(
    manifest.description ?? "",
    /Availability follows exact identity, runtime evidence and current action authority/u
  );
  assert.deepEqual(
    sorted(registeredCommands),
    sorted(activatedCommands)
  );

  const listTool = toolDefinitions.get("agent_knock_knock_list");
  assert.ok(listTool);
  assert.match(listTool.description ?? "", /List currently discoverable CLI\/Desktop conversations only/u);
  assert.match(listTool.description ?? "", /No Watch or managed history is included/u);
  assert.match(listTool.description ?? "", /agent_knock_knock_watches/u);
  assert.match(listTool.description ?? "", /Keep unconnected Desktop rows and limitations/u);
  assert.match(listTool.description ?? "", /available_actions/u);
  assert.match(listTool.description ?? "", /action_inputs/u);
  assert.match(listTool.description ?? "", /mutations revalidate privately/u);
  assert.ok(
    (listTool.description ?? "").length < 500,
    "static List semantics belong in the bundled skill"
  );
  assert.doesNotMatch(listTool.description ?? "", /follow_up/u);
  assert.doesNotMatch(
    listTool.description ?? "",
    /delegated|terminal_controlled|tasks\[\]/u
  );
  assert.equal(
    Object.hasOwn(listTool.parameters?.properties ?? {}, "managedOnly"),
    false
  );
  assert.deepEqual(
    sorted(commandAliases),
    sorted(registeredCommands)
  );
  const configProperties = (
    readManifest() as Manifest & {
      configSchema?: { properties?: Record<string, unknown> };
    }
  ).configSchema?.properties ?? {};
  assert.equal("defaultAgent" in configProperties, false);
  assert.equal("workspace" in configProperties, false);
});
