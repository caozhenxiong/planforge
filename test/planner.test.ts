import { describe, expect, test } from "vitest";
import type { CodexTurnRunner, RunVisibleTurnInput } from "../src/app-server-client.js";
import { generatePlan } from "../src/planner.js";
import { defaultBlueprintModel } from "../src/runtime-contract.js";

describe("planner runtime contract", () => {
  test("planner turn does not require a target file and parses a valid v4 plan", async () => {
    let captured: RunVisibleTurnInput | undefined;
    let auditInput:
      | { threadId: string; expectedServiceName: string; controlledTurnId: string }
      | undefined;
    const client: CodexTurnRunner = {
      async runVisibleTurn(input) {
        captured = input;
        return {
          threadId: "planner-thread",
          turnId: "planner-turn",
          status: "completed",
          text: JSON.stringify({
            schemaVersion: "codex.dynamicBlueprint.v4",
            name: "planner-test",
            objective: "Coordinate implementation",
            execution: {
              approval: "plan-only",
              workerVisibility: "visible-codex-threads",
              agentLaunch: "codex-visible-thread",
            },
            limits: { maxWorkers: 2, maxConcurrency: 1 },
            nodes: [
              {
                id: "inspect",
                title: "Inspect",
                type: "inspect",
                intent: "Inspect repo",
                dependsOn: [],
                agentCount: 1,
                workers: [
                  {
                    id: "inspect-repo",
                    title: "Inspect repo",
                    agent: "explorer",
                    prompt: "Inspect.",
                    context: ["src"],
                    expectedOutput: "Inventory.",
                  },
                ],
              },
              {
                id: "implement",
                title: "Implement",
                type: "implement",
                intent: "Implement naturally",
                dependsOn: ["inspect"],
                agentCount: 1,
                workers: [
                  {
                    id: "implement-work",
                    title: "Implement work",
                    agent: "worker",
                    prompt: "Implement.",
                    context: ["src", "test"],
                    expectedOutput: "Changed files, created files, artifacts, and risks.",
                  },
                ],
              },
            ],
          }),
        };
      },
      async readDynamicBlueprintThread(input) {
        auditInput = input;
        return {
          threadId: input.threadId,
          cwd: captured?.cwd ?? "/repo",
          serviceName: input.expectedServiceName,
          status: "idle",
          latestTurnId: input.controlledTurnId,
          hasExtraTurnAfterControlledTurn: false,
          threadIdentityDigest: "sha256:thread",
          threadQuiescenceDigest: "sha256:quiescent",
          itemAuditDigest: "sha256:items",
        };
      },
      async close() {},
    };

    const plan = await generatePlan({
      objective: "Coordinate implementation",
      cwd: "/repo",
      client,
    });

    expect(plan.name).toBe("planner-test");
    expect(captured?.sandboxPolicy).toEqual({
      type: "readOnly",
      access: { type: "restricted", includePlatformDefaults: false, readableRoots: [] },
      networkAccess: false,
    });
    expect(captured?.plannerMode).toBe(true);
    expect(captured?.model).toBe(defaultBlueprintModel);
    expect(captured?.serviceName).toBe("dynamic-blueprint:planner");
    expect(captured?.baseInstructions).toContain("Do not call tools");
    expect(JSON.stringify(captured?.outputSchema)).toContain("expectedOutput");
    expect(JSON.stringify(captured?.outputSchema)).not.toContain("targetFile");
    expect(JSON.stringify(captured?.prompt)).not.toContain("Target file:");
    expect(captured).not.toHaveProperty("toolPolicy");
    expect(auditInput).toEqual({
      threadId: "planner-thread",
      expectedServiceName: "dynamic-blueprint:planner",
      controlledTurnId: "planner-turn",
    });
  });
});
