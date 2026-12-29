import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  buildAkkCommandCliArgs,
  parseAkkCommand
} from "../src/openclaw-plugin-helpers.js";

const packageRoot = path.resolve(
  path.dirname(new URL("../src/cli.js", import.meta.url).pathname),
  "../.."
);

test("quickstarts install AKK 0.14 and distinguish backend from terminal requirements", () => {
  const tmux = read("docs/quickstart-tmux.md");
  const readme = read("README.md");
  const clawHubPreview = readme.split(/\r?\n/u).slice(0, 50).join("\n");

  for (const document of [tmux, clawHubPreview]) {
    assert.match(
      document,
      /openclaw plugins install clawhub:@scotthuang\/agent-knock-knock/u
    );
    assert.doesNotMatch(
      document,
      /openclaw config set plugins\.entries\.agent-knock-knock\.config\.workspace "\$\(pwd -P\)"/u
    );
    assert.match(document, /openclaw gateway restart/u);
  }
  assert.match(tmux, /tmux new-session -s akk-work -c "\$\(pwd -P\)" codex/u);
  assert.match(tmux, /\/akk doctor/u);
  assert.match(tmux, /\/akk inspect this repository and summarize it/u);
  assert.doesNotMatch(clawHubPreview, /tmux new-session/u);
  const readmeContract = readme.replace(/\s+/gu, " ");
  assert.match(readmeContract, /Codex CLI shared-backend connections and Codex Desktop work without tmux or Herdr/u);
  assert.match(readmeContract, /AKK 0\.14\.0 introduces Codex CLI shared-backend control, Codex Desktop support/u);
  assert.match(readmeContract, /Use ClawHub for the OpenClaw plugin, including the 0\.14 backend and Desktop features/u);
  assert.doesNotMatch(readmeContract, /unreleased 0\.14|published terminal release/u);
  assert.match(readme, /openclaw-operations\.md#local-development-build/u);
  assert.match(readme, /docs\/codex-cli-native-compatibility\.md/u);
  assert.match(readme, /docs\/codex-desktop-compatibility\.md/u);
  assert.match(readme, /docs\/backend-task-recovery\.md/u);
  for (const document of [tmux, readme]) {
    assert.doesNotMatch(
      document,
      /plugins\.entries\.agent-knock-knock\.config\.workspace|install-openclaw --workspace|doctor --workspace/u
    );
  }

  assert.doesNotMatch(tmux, /defaultAgent|--default-agent|ACPX/u);
  assert.match(tmux, /AKK reuses a coding agent that you start in tmux/u);
  assert.match(tmux, /exactly one send-ready coding-agent pane/u);
  assert.match(tmux, /\/akk <selector>: <message>/u);
  assert.match(tmux, /appears once in `terminals\[\]`/u);
  assert.match(tmux, /`managed\.current_turn`/u);
  assert.match(tmux, /`managed\.recent_turn`/u);
  assert.match(
    tmux,
    /refresh `\/akk list`[\s\S]*listed v31 `send` action[\s\S]*semantic IDs/u
  );
  assert.match(
    tmux,
    /`session_exact` action carries `session_id`[\s\S]*`terminal_follow_current`[\s\S]*actions carry `terminal_id`[\s\S]*never carries a selector[^.]*opaque token/u
  );
  assert.match(tmux, /`respond` action with its prefilled `turn_id`/u);
  assert.match(tmux, /\/akk threads <exact-terminal-id>/u);
  assert.match(tmux, /previous.*刚才那个/u);
  assert.match(tmux, /collision-safe `@short-id`/u);
  assert.match(
    tmux,
    /latest list shown in the same OpenClaw conversation incarnation/u
  );
  assert.match(tmux, /creates or activates an AKK Session but creates no Turn/u);
  assert.match(tmux, /multiple canonical roots/u);
  assert.match(tmux, /autoApprove\.rules\[\]\.workspaces/u);
  const openclawOperations = read("docs/openclaw-operations.md");
  assert.match(openclawOperations, /multiple canonical workspace roots/u);
  assert.match(openclawOperations, /autoApprove\.rules\[\]\.workspaces/u);
  assert.match(tmux, /Direct `\/akk \.\.\.` commands work without changing the OpenClaw tool policy/u);
  assert.match(readme, /send a separate message/u);
  assert.doesNotMatch(tmux, /\/akk send\b/u);
  assert.ok(
    tmux.indexOf("openclaw plugins install clawhub:") <
      tmux.indexOf("npm install -g"),
    "the canonical ClawHub path must appear before the npm alternative"
  );

  const targeted = parseAkkCommand("@a1b2c3d4: run the tests and explain any failures");
  assert.deepEqual(targeted, {
    action: "send",
    selector: "@a1b2c3d4",
    message: "run the tests and explain any failures"
  });
  assert.deepEqual(
    buildAkkCommandCliArgs(targeted, {
      workspace: "/legacy/project"
    }),
    [
      "send",
      "--session",
      "@a1b2c3d4",
      "--message",
      "run the tests and explain any failures",
      "--background",
      "--openclaw-session",
      "agent:main:main",
      "--gateway-method",
      "agent-knock-knock.callback",
      "--gateway-session",
      "agent:main:main"
    ]
  );
});

const skillDir = "templates/openclaw-skills/agent-knock-knock";

test("ordinary AKK calls need only the bounded Skill entry and keep safety guidance inline", () => {
  const entry = read(`${skillDir}/SKILL.md`);
  assert.ok(Buffer.byteLength(entry) <= 8 * 1024, "keep the mandatory read under 8 KiB");
  for (const tool of ["list", "status", "send"]) {
    assert.ok(entry.includes(`agent_knock_knock_${tool}({`));
  }
  assert.match(entry, /pagination\.next_args[\s\S]*several targets match[\s\S]*ask/u);
  assert.match(entry, /Approval[\s\S]*explicit choice and a matching action/u);
  assert.match(entry, /native_queue_accepted` means queued only/u);
  assert.match(entry, /submission is uncertain[\s\S]*Never automatically resend/u);
  const pages = [...entry.matchAll(/\]\((references\/[a-z-]+\.md)\)/gu)].map(match => match[1]);
  assert.deepEqual(pages.sort(), [
    "references/controls.md", "references/hosts.md", "references/interactions.md",
    "references/recovery.md", "references/terminal.md"
  ]);
  for (const page of ["SKILL.md", ...pages]) {
    const body = read(`${skillDir}/${page}`);
    assert.ok(Buffer.byteLength(body) <= 12 * 1024, `${page} exceeds one focused read`);
    // The DSH file reader can truncate *individual lines* before its byte limit.
    assert.ok(body.split("\n").every(line => line.length < 2000), `${page} has a clipped line`);
  }
  const recovery = read(`${skillDir}/references/recovery.md`);
  assert.match(recovery, /recover\(\{watch_id\}\)[\s\S]*does not resend/u);
  assert.match(recovery, /uncertain and obsolete callbacks are not replayed/u);
});

test("operator guide and bundled skill keep advanced commands in their workflows", () => {
  const readme = read("README.md");
  const operatorGuide = read("docs/operator-guide.md");
  const operatorContract = operatorGuide.replace(/\s+/gu, " ");
  const storage = read("docs/storage-and-logging.md");
  const storageContract = storage.replace(/\s+/gu, " ");
  const skill = read(`${skillDir}/SKILL.md`);
  const controls = read(`${skillDir}/references/controls.md`);
  const terminal = read(`${skillDir}/references/terminal.md`);
  const interactions = read(`${skillDir}/references/interactions.md`);
  const hosts = read(`${skillDir}/references/hosts.md`);
  const recovery = read(`${skillDir}/references/recovery.md`);
  const interactionDesign = read(
    "docs/architecture/interactive-terminal-response.md"
  );
  const protocol = read("docs/bidirectional-agent-protocol.md");
  const quickstart = read("docs/quickstart-tmux.md");
  const changelog = read("CHANGELOG.md");
  const usage = markdownSection(
    operatorGuide,
    "## Command reference",
    "## Reliable Send"
  );
  const routing = markdownSection(
    skill,
    "## Chat Routing",
    "## Sessions and Turns"
  );

  assert.match(readme, /docs\/quickstart-tmux\.md/u);
  assert.match(readme, /\/akk doctor/u);

  for (const coreCommand of [
    "/akk <task>",
    "/akk <selector>: <message>",
    "/akk list",
    "/akk threads",
    "/akk new-thread",
    "/akk clear-thread",
    "/akk resume-thread",
    "/akk status",
    "/akk respond",
    "/akk cancel"
  ]) {
    assert.match(usage, new RegExp(escapeRegex(coreCommand), "u"));
    assert.match(routing, new RegExp(escapeRegex(coreCommand), "u"));
  }

  for (const advancedCommand of [
    "/akk doctor",
    "/akk approve",
    "/akk renew",
    "/akk retry-callback",
    "/akk close"
  ]) {
    assert.doesNotMatch(usage, new RegExp(escapeRegex(advancedCommand), "u"));
    assert.doesNotMatch(routing, new RegExp(escapeRegex(advancedCommand), "u"));
  }

  for (const document of [operatorContract, skill, controls, terminal, interactions, hosts, recovery]) {
    assert.doesNotMatch(document, /defaultAgent|--default-agent/u);
    assert.doesNotMatch(document, /\/akk send\b|\/akk describe\b/u);
    assert.doesNotMatch(
      document,
      /`delegated\[\]`|`terminal_controlled\[\]`|`tasks\[\]`|akk_delegate/u
    );
  }
  for (const document of [operatorContract, terminal]) {
    assert.match(document, /`terminals\[\]`/u);
    assert.match(document, /`managed\.current_turn`/u);
    assert.match(document, /watches/u);
    assert.match(document, /`session_id`/u);
    assert.match(document, /`turn_id`/u);
    assert.match(document, /`respond`/u);
    assert.doesNotMatch(document, /`expected_binding_token`/u);
    assert.match(document, /`native_thread_id`/u);
    assert.doesNotMatch(document, /`candidate_token`/u);
    assert.match(
      document,
      /`session_exact`[\s\S]*`terminal_follow_current`/u
    );
    assert.match(
      document,
      /complete exact inventory domain[\s\S]{0,400}PID and process birth[\s\S]{0,300}pre-submit byte offset/u
    );
    assert.match(
      document,
      /`\/clear` resume hint is advisory only[\s\S]{0,100}(?:never routing or acceptance authority|Under the terminal lock)/u
    );
    assert.match(
      document,
      /rollout-backed Codex row[\s\S]{0,120}advertises `terminal_follow_current`[\s\S]{0,80}not `session_exact`[\s\S]{0,200}(?:cached or direct `session_exact` attempt|cached strict Session attempt)[\s\S]{0,180}rejects before task text[\s\S]{0,100}never downgrades/u
    );
    assert.match(
      document,
      /(?:released[- ]owner|dispatch owner is already released|released predecessor Turn history|frozen predecessor history)/iu
    );
    assert.match(document, /status-card-only/u);
    assert.match(document, /manual (?:Codex )?`\/clear`/u);
    assert.match(
      document,
      /(?:complete exact inventory domain|complete open-rollout candidate inventory|complete set of exact Codex rollout candidates)/u
    );
    assert.match(document, /zero-UUID provisional/u);
    assert.match(
      document,
      /freshly listed semantic-ID action/u
    );
    assert.match(document, /exact (?:request acceptance|native acceptance)/u);
    assert.match(document, /at least 80 columns/u);
    assert.match(
      document,
      /Legacy terminal-scoped (?:ordinary )?tasks[\s\S]{0,160}without running `\/status` or failing merely because the pane is narrow/u
    );
    assert.match(document, /Codex paginated read-contract candidates attempt[\s\S]{0,50}closed `\/status` binding before physical Send/u);
    assert.match(
      document,
      /Until (?:that )?promotion commits[\s\S]*strict `session_id` send[\s\S]*`respond`[\s\S]*(?:managed `approve`|`approve`)[\s\S]*`cancel`[\s\S]*native lifecycle[\s\S]*(?:callback delivery|callback authority)[\s\S]*`native_inspect`/u
    );
    assert.match(
      document,
      /If (?:clear or request input may have occurred and )?(?:terminal )?delivery or (?:native )?acceptance is uncertain[\s\S]{0,100}(?:does not retry|do not retry automatically)/u
    );
  }
  for (const document of [operatorContract, interactions]) {
    assert.match(
      document,
      /[Tt]erminal-scoped (?:manual )?(?:Codex )?approval/u
    );
    assert.match(
      document,
      /(?:private approval fence|confirmation offer private|prompt-scoped)/iu
    );
    assert.match(
      document,
      /exact unredacted (?:approval )?(?:region|prompt region)[\s\S]{0,400}(?:whole-screen digest|whole terminal capture digest)[\s\S]{0,160}diagnostic only/iu
    );
    assert.match(
      document,
      /output[\s\S]{0,80}outside (?:that region|the (?:approval )?(?:prompt )?region)[\s\S]{0,400}(?:without invalidating|may continue scrolling)/iu
    );
    assert.match(
      document,
      /change (?:inside|within) the (?:exact )?region[\s\S]{0,240}(?:secret|command)[\s\S]{0,300}(?:zero (?:approval )?keys|sends zero keys)/iu
    );
    assert.match(document, /never (?:available to|participates? in) auto-?approv/iu);
    assert.match(document, /(?:must not|mustn.t|do not) be retried blindly/u);
  }
  for (const document of [operatorContract, controls]) {
    assert.match(document, /creates no (?:AKK )?Turn/u);
    assert.match(document, /previous/u);
    assert.match(document, /snapshot/ui);
    assert.match(document, /Do not(?: ask AKK to)? send `\/clear`/u);
    assert.doesNotMatch(document, /`follow_up`/u);
  }
  for (const document of [operatorContract, terminal]) {
    assert.match(
      document,
      /first attach[\s\S]{0,200}explicitly named by the user/ui
    );
  }
  for (const document of [operatorContract, interactions]) {
    assert.match(
      document,
      /(?:prefilled[^.\n]*unmanaged raw-terminal row|unmanaged raw-terminal row[^.\n]*prefilled)[^.\n]*`terminal_id`/ui
    );
    assert.match(
      document,
      /(?:terminal-scoped (?:manual )?Codex approval|raw[- ](?:terminal|status))[\s\S]*prefill(?:ed|s)?(?: with)?(?: its(?: exact)?| the exact)? `terminal_id`/ui
    );
    assert.match(document, /never construct[\s\S]*guess/ui);
    assert.doesNotMatch(
      document,
      /expected_approval_fingerprint|--expected-approval-fingerprint/u
    );
    assert.match(
      document,
      /(?:managed )?`approve\(\{turn_id\}\)`|`approve\(\{terminal_id\}\)`/u
    );
  }
  assert.match(operatorContract, /v31 `action_contracts`/u);
  assert.match(
    quickstart,
    /terminal_user_explicit_composer_policy=per_agent[\s\S]*Codex-named field remains a compatibility alias/u
  );
  assert.match(
    terminal,
    /terminal_user_explicit_composer_policy[\s\S]*Codex-named field is a v28 compatibility alias/u
  );
  assert.match(
    operatorContract,
    /`terminal_user_explicit`[\s\S]*exact live physical terminal\/process[\s\S]*scanned,? non-blocked approval state/u
  );
  assert.match(
    operatorContract,
    /Composer visibility, stability, or exactness[\s\S]*Codex physical fallback[\s\S]*`C-u`[\s\S]*Claude Code refuses an existing stashed draft before input[\s\S]*one `C-s`[\s\S]*restored content stops task submission[\s\S]*paste window[\s\S]*Enter exactly once/u
  );
  assert.match(operatorContract, /Composer observation cannot veto Enter/u);
  for (const document of [operatorContract, quickstart, terminal]) {
    assert.match(document.replace(/\s+/gu, " "),
      /Claude.*empty recognized main Composer.*known native footer.*no running or unproven foreground turn/u);
    assert.match(document, /background shells alone do not block/iu);
  }
  for (const document of [
    operatorContract,
    quickstart.replace(/\s+/gu, " "),
    terminal.replace(/\s+/gu, " ")
  ]) {
    assert.match(
      document,
      /preparation finishes before task text or Enter[\s\S]*visible `› stashed`[\s\S]*before any terminal input[\s\S]*`C-s` once[\s\S]*leaves that content in the input box[\s\S]*does not re-stash or delete it/u
    );
    assert.match(
      document,
      /uncertain[\s\S]*stops without task text or Enter[\s\S]*does not retry the key[\s\S]*no new marker is written[\s\S]*no Composer observation or cleanup after task text or Enter/u
    );
  }
  for (const document of [quickstart, terminal]) {
    assert.match(document, /replace_current_composer_and_submit/u);
    assert.match(document, /require_empty_composer_and_submit/u);
    assert.match(
      document,
      /Codex and Claude Code `terminal_user_explicit`/u
    );
    assert.match(
      document,
      /(?:Codex[^.\n]*`C-u`|`C-u`[^.\n]*Codex)/u
    );
    assert.match(
      document,
      /Claude Code refuses an existing stashed draft before input[\s\S]*restored content stops task submission and remains for the user/u
    );
    assert.match(document, /Enter exactly once/u);
  }
  assert.match(
    operatorContract,
    /explicitly selected physical-input operation[\s\S]*unmanaged input once and best-effort attach[\s\S]*Terminal Watch available/u
  );
  assert.match(
    operatorContract,
    /verified exact-task Watch can provide a completion callback[\s\S]*absent native identity means acceptance and completion remain unproven/u
  );
  assert.match(
    operatorContract,
    /callback reports stable idle with best-effort confidence, never exact task success/u
  );
  assert.match(
    operatorContract,
    /Watch persistence failure never vetoes, revokes, or retries a successful Send/u
  );
  assert.match(
    hosts,
    /compact projection v5 \(explicit v4 remains available\)[\s\S]*CLI keeps the complete operator\/debug action contract/u
  );
  assert.match(
    skill,
    /agent-knock-knock\/host-list-compact[\s\S]*available_actions[\s\S]*action_inputs/u
  );
  assert.match(
    hosts,
    /register the complete capability-handshake-verified semantic AKK tool catalog/u
  );
  assert.match(
    controls,
    /repair_model_control[\s\S]*agent_knock_knock_repair_model_control\(\{terminal_id\}\)[\s\S]*never presses Enter[\s\S]*never retry an uncertain repair/u
  );
  assert.match(
    interactions,
    /same controller conversation[\s\S]*agent_knock_knock_status[\s\S]*turn_id[\s\S]*managed Turn[\s\S]*watch_id[\s\S]*response-capable exact Watch[\s\S]*interaction_state[\s\S]*agent_knock_knock_respond_interaction[\s\S]*same exact subject id[\s\S]*one call answers only the current step[\s\S]*call Status again/iu
  );
  assert.match(
    interactions,
    /approve_once[\s\S]*reject[\s\S]*approve\(\{turn_id,decision\}\)[\s\S]*terminal-scoped[\s\S]*approve-once-only/u
  );
  assert.match(
    interactions,
    /agent_knock_knock_cancel[\s\S]*explicitly intends to interrupt the whole Turn[\s\S]*never as a disguised No choice/u
  );
  assert.match(
    interactionDesign,
    /^Status: implemented public package contract$/mu
  );
  assert.doesNotMatch(
    interactionDesign,
    /not a published package contract|local POC implemented/u
  );
  assert.match(storageContract, /current writer protocol is 11/u);
  assert.match(
    storageContract,
    /Upgrading protocol 1 or 2[\s\S]*atomically publishing protocol 11/u
  );
  assert.match(
    storageContract,
    /Protocols 3 through 10 already have Session authority[\s\S]*manifest-only writer fence with no data migration/u
  );
  assert.match(
    operatorContract,
    /If `previous` is present, use only its exact prefilled (?:semantic-ID )?action for a natural-language “刚才那个” request/u
  );
  assert.match(
    controls,
    /A top-level `previous` block, when present, is the only authority for a “previous\/刚才那个” request/u
  );
  assert.match(
    controls,
    /For “previous” \/ “刚才那个”[^\n]*`previous\.available_actions\.resume_thread`[^\n]*use that exact (?:semantic-ID )?action(?: and|;) never substitute the newest row/u
  );
  assert.match(
    operatorContract,
    /number and short-ID resume forms[^.]*displayed snapshot[^.]*neither is a durable identity or model authority/iu
  );
  for (const document of [operatorContract, protocol, quickstart]) {
    assert.match(document, /five(?:-| )minute(?:s)?/u);
    assert.match(document, /complete(?: native thread)? UUID/u);
  }
  assert.match(operatorContract, /candidate-set[^.]*changes/u);
  assert.match(quickstart, /candidate change/u);
  assert.match(
    protocol,
    /replaced or changed transcript\/rollout cannot be resumed under stale metadata/u
  );
  assert.match(
    protocol,
    /revalidates the entire ordered candidate set, terminal dispatch generation, process, workspace, and binding before input/u
  );
  assert.match(
    changelog,
    /ordinary sends to an existing AKK Session target its `session_id`/u
  );
  assert.match(
    changelog,
    /unmanaged row may prefill its own `selector`[\s\S]*`conversation_id`/u
  );
  assert.match(changelog, /## 0\.10\.0 - 2026-08-06/u);
  assert.match(changelog, /Publish the v5 list\/action contract/u);
});

function read(relativePath: string): string {
  return fs.readFileSync(path.join(packageRoot, relativePath), "utf8");
}

function markdownSection(
  document: string,
  startHeading: string,
  endHeading: string
): string {
  const start = document.indexOf(startHeading);
  const end = document.indexOf(endHeading, start + startHeading.length);
  assert.notEqual(start, -1, `missing heading: ${startHeading}`);
  assert.notEqual(end, -1, `missing heading: ${endHeading}`);
  return document.slice(start, end);
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}
