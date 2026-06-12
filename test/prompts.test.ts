import { describe, expect, test } from "vitest";
import {
  buildApprovalPreview,
  buildDependencyPromptSection,
  buildPlannerOutputSchema,
  buildPlannerPrompt,
  buildWorkerDeveloperInstructions,
  buildWorkerOutputSchema,
  buildWorkerPrompt,
} from "../src/prompts.js";
import type { WorkflowPlan, WorkerTask } from "../src/schema.js";
import type { DependencyPackage } from "../src/worker-result.js";

const worker: WorkerTask = {
  id: "implement-auth",
  title: "Implement auth changes",
  agent: "worker",
  prompt: "Implement the assigned auth changes and report actual outputs.",
  context: ["src", "test"],
  expectedOutput: "Summary of changed files, created artifacts, risks, and verification.",
};

const plan: WorkflowPlan = {
  schemaVersion: "codex.dynamicBlueprint.v4",
  name: "auth-audit",
  objective: "Audit auth handling",
  execution: {
    approval: "plan-only",
    workerVisibility: "visible-codex-threads",
    agentLaunch: "codex-visible-thread",
  },
  limits: {
    maxWorkers: 4,
    maxConcurrency: 2,
  },
  nodes: [
    {
      id: "inspect-auth",
      title: "Inspect auth",
      type: "inspect",
      intent: "Inspect auth entrypoints",
      dependsOn: [],
      agentCount: 1,
      workers: [
        {
          id: "inspect-routes",
          title: "Inspect routes",
          agent: "explorer",
          prompt: "Inspect route auth boundaries.",
          context: ["src"],
          expectedOutput: "Route inventory.",
        },
      ],
    },
    {
      id: "implement-auth",
      title: "Implement auth",
      type: "implement",
      intent: "Implement the required changes in Codex workspace",
      dependsOn: ["inspect-auth"],
      agentCount: 1,
      workers: [worker],
    },
    {
      id: "review-auth",
      title: "Review auth",
      type: "review",
      intent: "Review auth changes until blocking issues are gone",
      dependsOn: ["implement-auth"],
      agentCount: 1,
      workers: [
        {
          id: "review-auth",
          title: "Review auth",
          agent: "reviewer",
          prompt: "Review auth changes and return pass or required changes.",
          context: ["src", "test"],
          expectedOutput: "Review decision with findings and required changes.",
        },
      ],
      reviewGate: {
        mode: "until-pass",
        maxIterations: 3,
        passCriteria: "No blocking correctness, regression, or contract issues remain.",
        onMaxIterations: "blocked",
        rework: {
          agentCount: 1,
          workers: [
            {
              id: "fix-auth-review",
              title: "Fix auth review findings",
              agent: "worker",
              prompt: "Fix required review findings and report changed files.",
              context: ["src", "test"],
              expectedOutput: "Fix summary with changed files and residual risks.",
            },
          ],
        },
      },
    },
  ],
};

describe("prompt builders", () => {
  test("planner prompt asks for a v4 typed DAG with bounded review gates and no staged writes", () => {
    const prompt = buildPlannerPrompt({
      objective: "Fix flaky checkout tests",
      cwd: "/repo",
      contextCandidates: ["src", "test", "README.md"],
    });

    expect(prompt).toContain("typed DAG");
    expect(prompt).toContain("codex.dynamicBlueprint.v4");
    expect(prompt).toContain("nodes");
    expect(prompt).toContain("agentCount");
    expect(prompt).toContain("reviewGate");
    expect(prompt).toContain("until-pass");
    expect(prompt).toContain("maxIterations");
    expect(prompt).toContain("complete approval preview");
    expect(prompt).toContain("Use at most 16 total workers and maxConcurrency at most 8.");
    expect(prompt).toContain("Treat worker, node, and concurrency limits as ceilings, not targets.");
    expect(prompt).toContain("Calibrate node count, worker count, and maxConcurrency to workload size");
    expect(prompt).toContain("Do not split work only to fill capacity");
    expect(prompt).toContain("Do not ask for or invent a target file");
    expect(prompt).toContain("may include task-specific role or persona instructions");
    expect(prompt).toContain("Context candidates");
    expect(prompt).not.toContain("Target file:");
    expect(prompt).not.toContain("staged-apply");
    expect(prompt).not.toContain("mayWrite");
  });

  test("planner output schema requires the v4 node DAG shape with review gates", () => {
    const outputSchema = buildPlannerOutputSchema() as {
      properties: {
        schemaVersion: { const: string };
        execution: { properties: Record<string, unknown> };
        limits: {
          properties: {
            maxWorkers: { maximum: number };
            maxConcurrency: { maximum: number };
          };
        };
        nodes: {
          maxItems: number;
          items: {
            properties: {
              agentCount: { maximum: number };
              workers: { maxItems: number };
              reviewGate?: unknown;
            };
          };
        };
      };
    };
    const schema = JSON.stringify(outputSchema);

    expect(outputSchema.properties.schemaVersion.const).toBe("codex.dynamicBlueprint.v4");
    expect(schema).toContain("nodes");
    expect(schema).toContain("agentCount");
    expect(schema).toContain("context");
    expect(schema).toContain("reviewGate");
    expect(schema).toContain("maxIterations");
    expect(schema).toContain("passCriteria");
    expect(schema).toContain("onMaxIterations");
    expect(schema).toContain("until-pass");
    expect(schema).toContain("visible-codex-threads");
    expect(outputSchema.properties.limits.properties.maxWorkers.maximum).toBe(16);
    expect(outputSchema.properties.limits.properties.maxConcurrency.maximum).toBe(8);
    expect(outputSchema.properties.nodes.maxItems).toBe(16);
    expect(outputSchema.properties.nodes.items.properties.agentCount.maximum).toBe(16);
    expect(outputSchema.properties.nodes.items.properties.workers.maxItems).toBe(16);
    expect(schema).not.toContain("phases");
    expect(schema).not.toContain("targetFile");
    expect(schema).not.toContain("mayWrite");
    expect(schema).not.toContain("writeMode");
  });

  test("worker prompt lets Codex-native workers operate naturally and report outputs", () => {
    const dependencyPackage: DependencyPackage = {
      dependencyClosureDigest: "sha256:abc",
      items: [],
    };
    const prompt = buildWorkerPrompt({
      plan,
      node: plan.nodes[1],
      worker,
      dependencyPackage,
    });

    expect(prompt).toContain("Node: implement-auth - Implement auth");
    expect(prompt).toContain("Worker ID: implement-auth");
    expect(prompt).toContain("Context guidance: src, test");
    expect(prompt).toContain("Codex workspace permissions define what you can do");
    expect(prompt).toContain("changedFiles");
    expect(prompt).toContain("createdFiles");
    expect(prompt).toContain("artifacts");
    expect(prompt).toContain("```worker-result-json");
    expect(prompt).not.toContain("You must not write the target file");
    expect(prompt).not.toContain("Return patch inline");
    expect(prompt).not.toContain("contentBase64");
  });

  test("review gate worker prompt and output schema require structured review decisions", () => {
    const node = plan.nodes[2];
    const reviewWorker = node.workers[0];
    const dependencyPackage: DependencyPackage = {
      dependencyClosureDigest: "sha256:deps",
      items: [],
    };
    const prompt = buildWorkerPrompt({
      plan,
      node,
      worker: reviewWorker,
      dependencyPackage,
    });
    const outputSchema = buildWorkerOutputSchema({
      node,
      worker: reviewWorker,
    });
    const outputSchemaText = JSON.stringify(outputSchema);

    expect(prompt).toContain("Review gate");
    expect(prompt).toContain("until-pass");
    expect(prompt).toContain("No blocking correctness");
    expect(prompt).toContain("reviewDecision");
    expect(outputSchemaText).toContain("reviewDecision");
    expect(outputSchemaText).toContain("pass");
    expect(outputSchemaText).toContain("needs_changes");
    expect(outputSchemaText).toContain("blocked");
  });

  test("worker role contract and output schema bind node worker identity", () => {
    const node = plan.nodes[1];
    const instructions = buildWorkerDeveloperInstructions({
      node,
      worker,
    });
    const outputSchema = buildWorkerOutputSchema({
      node,
      worker,
    });

    expect(instructions).toContain("nodeId=implement-auth");
    expect(instructions).toContain("workerId=implement-auth");
    expect(instructions).toContain("agent=worker");
    expect(JSON.stringify(outputSchema)).toContain('"const":"implement-auth"');
    expect(JSON.stringify(outputSchema)).toContain('"const":"worker"');
    expect(JSON.stringify(outputSchema)).toContain("changedFiles");
    expect(JSON.stringify(outputSchema)).not.toContain("targetFileRel");
    expect(JSON.stringify(outputSchema)).not.toContain("patch");
  });

  test("approval preview includes the complete node DAG and every agent slot", () => {
    const preview = buildApprovalPreview({
      plan,
      workspaceId: "ws_prompt",
      runId: "run-1",
      planDigest: "sha256:plan",
      workspaceDigest: "sha256:workspace",
      runtimeVersion: "runtime:package=test@1.0.0",
      runtimeImplementationDigest: "sha256:runtime",
      runtimeToolchainDigest: "sha256:toolchain",
    });

    expect(preview).toContain("Workspace ID: ws_prompt");
    expect(preview).toContain("Run ID: run-1");
    expect(preview).toContain("Plan digest: sha256:plan");
    expect(preview).toContain("Worker visibility: visible-codex-threads");
    expect(preview).toContain("Agent launch: codex-visible-thread");
    expect(preview).toContain("Workflow DAG:");
    expect(preview).toContain("- inspect-auth [inspect]");
    expect(preview).toContain("dependsOn: none");
    expect(preview).toContain("agentCount: 1");
    expect(preview).toContain("1. inspect-routes (explorer)");
    expect(preview).toContain("context: src");
    expect(preview).toContain("- implement-auth [implement]");
    expect(preview).toContain("dependsOn: inspect-auth");
    expect(preview).toContain("- review-auth [review]");
    expect(preview).toContain("reviewGate: until-pass");
    expect(preview).toContain("maxIterations: 3");
    expect(preview).toContain("passCriteria: No blocking correctness");
    expect(preview).toContain("rework 1. fix-auth-review (worker)");
    expect(preview).not.toContain("Target file");
    expect(preview).not.toContain("scope.write");
    expect(preview).not.toContain("mayWrite");
  });

  test("dependency prompt section carries summarized upstream worker data", () => {
    const section = buildDependencyPromptSection({
      dependencyClosureDigest: "sha256:deps",
      items: [
        {
          key: "inspect-auth/inspect-routes",
          nodeId: "inspect-auth",
          workerId: "inspect-routes",
          agent: "explorer",
          status: "completed",
          summary: "Mapped auth routes.",
          artifacts: [{ type: "file", path: "reports/auth-map.md", action: "created" }],
          changedFiles: [],
          createdFiles: ["reports/auth-map.md"],
          risks: [],
          workerResultDigest: "sha256:worker",
        },
      ],
    });

    expect(section).toContain("sha256:deps");
    expect(section).toContain("inspect-auth/inspect-routes");
    expect(section).toContain("reports/auth-map.md");
    expect(section).not.toContain("body");
    expect(section).not.toContain("patch");
  });
});
