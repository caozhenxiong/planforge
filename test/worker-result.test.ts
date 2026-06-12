import { describe, expect, test } from "vitest";
import {
  buildDependencyPackage,
  createDownstreamEnvelope,
  extractWorkerResult,
  validateWorkerResultIdentity,
} from "../src/worker-result.js";
import type { WorkflowPlan } from "../src/schema.js";

const plan: WorkflowPlan = {
  schemaVersion: "codex.dynamicBlueprint.v4",
  name: "worker-result-test",
  objective: "Coordinate work",
  execution: {
    approval: "plan-only",
    workerVisibility: "visible-codex-threads",
    agentLaunch: "codex-visible-thread",
  },
  limits: { maxWorkers: 3, maxConcurrency: 2 },
  nodes: [
    {
      id: "inspect",
      title: "Inspect",
      type: "inspect",
      intent: "Inspect",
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
      intent: "Implement",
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
    {
      id: "synthesize",
      title: "Synthesize",
      type: "synthesize",
      intent: "Summarize",
      dependsOn: ["inspect", "implement"],
      agentCount: 1,
      workers: [
        {
          id: "summarize",
          title: "Summarize",
          agent: "synthesizer",
          prompt: "Summarize.",
          context: [],
          expectedOutput: "Summary.",
        },
      ],
    },
  ],
};

describe("worker-result contract", () => {
  test("rejects final assistant text above the hard byte budget", () => {
    expect(() => extractWorkerResult("x".repeat(256 * 1024 + 1))).toThrow(
      /final assistant text byte budget/i,
    );
  });

  test("extracts exactly one worker-result-json block with natural output fields", () => {
    const result = extractWorkerResult(
      [
        "Done.",
        "```worker-result-json",
        JSON.stringify({
          schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
          nodeId: "implement",
          workerId: "implement-work",
          agent: "worker",
          status: "completed",
          summary: "Implemented changes.",
          body: "Long body kept for audit only.",
          artifacts: [{ type: "file", path: "reports/auth-map.md", action: "created" }],
          changedFiles: ["src/auth.ts"],
          createdFiles: ["reports/auth-map.md"],
          risks: [],
        }),
        "```",
      ].join("\n"),
    );

    expect(result.nodeId).toBe("implement");
    expect(result.changedFiles).toEqual(["src/auth.ts"]);
    expect(result.createdFiles).toEqual(["reports/auth-map.md"]);
  });

  test("extracts raw JSON output produced by app-server output schema mode", () => {
    const result = extractWorkerResult(
      JSON.stringify({
        schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
        nodeId: "inspect",
        workerId: "inspect-repo",
        agent: "explorer",
        status: "completed",
        summary: "Inspected repo.",
        body: "Structured output returned raw JSON.",
        artifacts: [],
        changedFiles: [],
        createdFiles: [],
        risks: [],
      }),
    );

    expect(result.workerId).toBe("inspect-repo");
  });

  test("extracts review gate decisions and forwards them through dependency envelopes", () => {
    const result = extractWorkerResult(
      JSON.stringify({
        schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
        nodeId: "review",
        workerId: "review-impl",
        agent: "reviewer",
        status: "completed",
        summary: "Review found blocking issues.",
        body: "Detailed review body.",
        artifacts: [],
        changedFiles: [],
        createdFiles: [],
        risks: ["One regression remains."],
        reviewDecision: {
          outcome: "needs_changes",
          findings: ["Move validation into the engine boundary."],
          requiredChanges: ["Add a regression test for invalid moves."],
        },
      }),
    );
    const envelope = createDownstreamEnvelope({ result });

    expect(result.reviewDecision?.outcome).toBe("needs_changes");
    expect(envelope.reviewDecision?.requiredChanges).toEqual([
      "Add a regression test for invalid moves.",
    ]);
  });

  test("rejects patch and target inspection remnants", () => {
    expect(() =>
      extractWorkerResult(
        JSON.stringify({
          schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
          nodeId: "implement",
          workerId: "implement-work",
          agent: "worker",
          status: "completed",
          summary: "Old protocol.",
          body: "",
          artifacts: [],
          changedFiles: ["src/auth.ts"],
          createdFiles: [],
          patch: { operation: "write_file" },
          targetInspection: null,
          risks: [],
        }),
      ),
    ).toThrow(/unsupported key|patch|targetInspection/);
  });

  test("downstream envelope omits body and runner metadata", () => {
    const result = extractWorkerResult(
      [
        "```worker-result-json",
        JSON.stringify({
          schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
          nodeId: "implement",
          workerId: "implement-work",
          agent: "worker",
          status: "completed",
          summary: "Implemented changes.",
          body: "Do not forward this prose.",
          artifacts: [{ type: "file", path: "reports/auth-map.md", action: "created" }],
          changedFiles: ["src/auth.ts"],
          createdFiles: ["reports/auth-map.md"],
          risks: [],
        }),
        "```",
      ].join("\n"),
    );
    const envelope = createDownstreamEnvelope({ result });

    expect(envelope).not.toHaveProperty("body");
    expect(envelope).not.toHaveProperty("patchPath");
    expect(envelope).not.toHaveProperty("patchDigest");
    expect(envelope.workerResultDigest).toMatch(/^sha256:/);
    expect(envelope.createdFiles).toEqual(["reports/auth-map.md"]);
  });

  test("rejects worker supplied nextInputs", () => {
    expect(() =>
      extractWorkerResult(
        [
          "```worker-result-json",
          JSON.stringify({
            schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
            nodeId: "implement",
            workerId: "implement-work",
            agent: "worker",
            status: "completed",
            summary: "Implemented changes.",
            body: "",
            nextInputs: ["do not forward"],
            artifacts: [],
            changedFiles: ["src/auth.ts"],
            createdFiles: [],
            risks: [],
          }),
          "```",
        ].join("\n"),
      ),
    ).toThrow(/nextInputs/);
  });

  test("rejects worker-result identity that does not match the controlled worker", () => {
    const result = extractWorkerResult(
      [
        "```worker-result-json",
        JSON.stringify({
          schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
          nodeId: "implement",
          workerId: "implement-work",
          agent: "reviewer",
          status: "completed",
          summary: "Wrong role.",
          body: "",
          artifacts: [],
          changedFiles: ["src/auth.ts"],
          createdFiles: [],
          risks: [],
        }),
        "```",
      ].join("\n"),
    );

    expect(() =>
      validateWorkerResultIdentity({
        result,
        nodeId: "implement",
        workerId: "implement-work",
        agent: "worker",
      }),
    ).toThrow(/agent mismatch/);
  });

  test("rejects invalid artifact and changedFiles workspace paths", () => {
    expect(() =>
      extractWorkerResult(
        [
          "```worker-result-json",
          JSON.stringify({
            schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
            nodeId: "implement",
            workerId: "implement-work",
            agent: "worker",
            status: "completed",
            summary: "Bad path.",
            body: "",
            artifacts: [{ type: "file", path: "../reports/out.md", action: "modified" }],
            changedFiles: ["reports//out.md"],
            createdFiles: [],
            risks: [],
          }),
          "```",
        ].join("\n"),
      ),
    ).toThrow(/workspace-root-relative|reserved/);
  });

  test("dependency package ordering is stable under peer completion order", () => {
    const first = createDownstreamEnvelope({
      result: {
        schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
        nodeId: "inspect",
        workerId: "inspect-repo",
        agent: "explorer",
        status: "completed",
        summary: "Inspect.",
        body: "",
        artifacts: [],
        changedFiles: [],
        createdFiles: [],
        risks: [],
      },
    });
    const second = createDownstreamEnvelope({
      result: {
        schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
        nodeId: "implement",
        workerId: "implement-work",
        agent: "worker",
        status: "completed",
        summary: "Implement.",
        body: "",
        artifacts: [],
        changedFiles: ["src/auth.ts"],
        createdFiles: [],
        risks: [],
      },
    });

    const packageA = buildDependencyPackage({
      plan,
      envelopes: [second, first],
      dependsOnNodeIds: ["implement", "inspect"],
    });
    const packageB = buildDependencyPackage({
      plan,
      envelopes: [first, second],
      dependsOnNodeIds: ["inspect", "implement"],
    });

    expect(packageA.items.map((item) => item.key)).toEqual([
      "inspect/inspect-repo",
      "implement/implement-work",
    ]);
    expect(packageA.dependencyClosureDigest).toBe(packageB.dependencyClosureDigest);
  });
});
