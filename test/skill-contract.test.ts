import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("plugin skill command contracts", () => {
  test("create/run/list skills preview through CLI and execute through main-session children", async () => {
    const create = await readFile("skills/create-blueprint/SKILL.md", "utf8");
    const run = await readFile("skills/run-blueprint/SKILL.md", "utf8");
    const list = await readFile("skills/list-blueprints/SKILL.md", "utf8");
    const all = `${create}\n${run}\n${list}`;

    expect(create).toContain("If the user @mentions PlanForge for a new task, this skill is mandatory.");
    expect(create).toContain("Before reading project files for task execution");
    expect(create).toContain("PlanForge-style");
    expect(create).toContain("Ask for explicit user approval");
    expect(create).toContain("codex.dynamicBlueprint.v4");
    expect(create).toContain("blueprint:plan");
    expect(create).not.toContain("--target");
    expect(create).toContain("blueprint:preview -- --plan");
    expect(create).toContain("preview.html");
    expect(create).toContain("Codex in-app Browser");
    expect(create).toContain("multi_agent_v1.spawn_agent");
    expect(create).toContain("fork_context: true");
    expect(create).toContain("codex_app.create_thread");
    expect(create).toContain("must not call `blueprint:approve` or `blueprint:run`");
    expect(create).toContain("Codex native task/status panel");
    expect(create).toContain("update_plan");
    expect(create).toContain("one status item per DAG node");
    expect(create).toContain("reviewGate");
    expect(create).toContain("reviewDecision.outcome");
    expect(create).toContain("needs_changes");
    expect(create).toContain("maxIterations");
    expect(create).toContain("node started");
    expect(create).toContain("node completed");
    expect(create).toContain("node failed or blocked");
    expect(create).toContain("agent/thread id");
    expect(create).toContain("at most 16 nodes, 16 total workers, 16 worker slots in one node, and maxConcurrency 8");
    expect(create).toContain("These bounds are ceilings, not targets.");
    expect(create).toContain("Set `limits.maxConcurrency` to the number of worker slots that can usefully run at once");
    expect(create).toContain("Do not split work only to fill capacity.");
    expect(create).toContain("Codex workspace permissions");

    expect(run).toContain("Do not start executing an existing plan merely because it exists");
    expect(run).toContain("Ask for explicit user approval");
    expect(run).toContain("codex.dynamicBlueprint.v4");
    expect(run).toContain("blueprint:preview -- --plan");
    expect(run).toContain("preview.html");
    expect(run).toContain("Codex in-app Browser");
    expect(run).toContain("multi_agent_v1.spawn_agent");
    expect(run).toContain("fork_context: true");
    expect(run).toContain("codex_app.create_thread");
    expect(run).toContain("Default execution is main-session orchestration");
    expect(run).toContain("Codex native task/status panel");
    expect(run).toContain("update_plan");
    expect(run).toContain("one status item per DAG node");
    expect(run).toContain("reviewGate");
    expect(run).toContain("reviewDecision.outcome");
    expect(run).toContain("needs_changes");
    expect(run).toContain("maxIterations");
    expect(run).toContain("node started");
    expect(run).toContain("node completed");
    expect(run).toContain("node failed or blocked");
    expect(run).toContain("agent/thread id");
    expect(run).toContain("Codex workspace permissions");

    expect(list).toContain("blueprint:list");
    expect(list).toContain("--plugin-smoke");
    expect(list).not.toContain("--ack-dirty");
    expect(list).not.toContain("--ack-orphan");

    expect(all).not.toContain("staged-apply");
    expect(all).not.toContain("single staged-write target");
    expect(all).not.toContain("mayWrite=true");
    expect(all).not.toContain("fallback");
    expect(all).not.toContain("runner journal");
  });
});
