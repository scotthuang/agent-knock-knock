import assert from "node:assert/strict";
import { Context } from "@deepseek-ai/cordis";
import { AgentRegistry, type Agent } from "@deepseek-ai/dsh-agent";
import { CommandRuntime } from "@deepseek-ai/dsh-commands";
import type { ToolCallId } from "@deepseek-ai/dsh-llm";
import { SkillRegistry } from "@deepseek-ai/dsh-skill";
import SystemPrompt from "@deepseek-ai/dsh-system-prompt";
import { NativeToolRegistry } from "@deepseek-ai/dsh-tool-registry-native";
import { ToolRuntime } from "@deepseek-ai/dsh-tools";

/** Mount the published DSH 0.3 native registry and the services used by AKK. */
export function createNativeToolContext(): Context {
  const ctx = new Context();
  new SystemPrompt(ctx, SystemPrompt.Config({}));
  new ToolRuntime(ctx);
  ctx.tools.setRoot(new NativeToolRegistry());
  new AgentRegistry(ctx);
  new CommandRuntime(ctx);
  new SkillRegistry(ctx);
  return ctx;
}

/** Exercise the actual Host executor's raw JSON batch boundary, including parsing. */
export async function executeNativeTool(ctx: Context, input: {
  name: string; callId: ToolCallId; arguments: unknown; agent: Agent; signal: AbortSignal;
}) {
  const batch = await ctx.tools.execute({
    calls: [{ type: "tool-call", id: input.callId, name: input.name, arguments: JSON.stringify(input.arguments) }],
    agent: input.agent, signal: input.signal,
  });
  assert.equal(batch.results.length, 1);
  assert.equal(batch.results[0]?.callId, input.callId);
  return batch.results[0]!.result;
}
