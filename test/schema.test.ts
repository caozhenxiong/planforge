import { describe, expect, test } from "vitest";
import { parseWorkflowPlan } from "../src/schema.js";

const basePlan = {
  schemaVersion: "codex.dynamicBlueprint.v4",
  name: "auth-audit",
  objective: "Audit auth handling and coordinate follow-up work",
  execution: {
    approval: "plan-only",
    workerVisibility: "visible-codex-threads",
    agentLaunch: "codex-visible-thread",
  },
  limits: {
    maxWorkers: 6,
    maxConcurrency: 2,
  },
  nodes: [
    {
      id: "map-entrypoints",
      title: "Map auth entrypoints",
      type: "inspect",
      intent: "Find route files and auth boundaries",
      dependsOn: [],
      agentCount: 2,
      workers: [
        {
          id: "map-routes",
          title: "Map routes",
          agent: "explorer",
          prompt: "Find route files and auth boundaries.",
          context: ["src"],
          expectedOutput: "A concise inventory with file references.",
        },
        {
          id: "map-tests",
          title: "Map tests",
          agent: "explorer",
          prompt: "Find test coverage around auth boundaries.",
          context: ["test"],
          expectedOutput: "A concise coverage inventory.",
        },
      ],
    },
    {
      id: "implementation",
      title: "Implement findings",
      type: "implement",
      intent: "Make the needed project changes directly in the Codex workspace",
      dependsOn: ["map-entrypoints"],
      agentCount: 2,
      workers: [
        {
          id: "impl-1",
          title: "Implement backend changes",
          agent: "worker",
          prompt: "Implement the required backend changes.",
          context: ["src"],
          expectedOutput: "Summary of changed files, artifacts, and risks.",
        },
        {
          id: "impl-2",
          title: "Implement test changes",
          agent: "worker",
          prompt: "Implement the required test changes.",
          context: ["test"],
          expectedOutput: "Summary of changed files, artifacts, and risks.",
        },
      ],
    },
    {
      id: "review",
      title: "Review implementation",
      type: "review",
      intent: "Review the work produced by implementation workers",
      dependsOn: ["implementation"],
      agentCount: 1,
      workers: [
        {
          id: "reviewer",
          title: "Review implementation",
          agent: "reviewer",
          prompt: "Review the resulting implementation.",
          context: [],
          expectedOutput: "Review findings and residual risks.",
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
              id: "fix-findings",
              title: "Fix review findings",
              agent: "worker",
              prompt: "Fix required reviewer findings, then report changed files and risks.",
              context: ["src", "test"],
              expectedOutput: "Fix summary with changed files and residual risks.",
            },
          ],
        },
      },
    },
  ],
};

describe("parseWorkflowPlan", () => {
  test("accepts a v4 typed DAG with a bounded review gate and no staged write permissions", () => {
    const plan = parseWorkflowPlan(basePlan);

    expect(plan.schemaVersion).toBe("codex.dynamicBlueprint.v4");
    expect(plan.execution.workerVisibility).toBe("visible-codex-threads");
    expect(plan.nodes.map((node) => node.id)).toEqual([
      "map-entrypoints",
      "implementation",
      "review",
    ]);
    expect(plan.nodes[1].workers).toHaveLength(2);
    expect(plan.nodes[1].workers[0]).toHaveProperty("context", ["src"]);
    expect(plan.nodes[2].reviewGate?.mode).toBe("until-pass");
    expect(plan.nodes[2].reviewGate?.maxIterations).toBe(3);
    expect(plan.nodes[2].reviewGate?.rework.workers[0].id).toBe("fix-findings");
    expect(JSON.stringify(plan)).not.toContain("targetFile");
    expect(JSON.stringify(plan)).not.toContain("mayWrite");
    expect(JSON.stringify(plan)).not.toContain("staged-apply");
  });

  test("accepts raised v4 limits for nodes, per-node agents, and concurrency", () => {
    const sixteenWorkers = Array.from({ length: 16 }, (_, index) => ({
      id: `slot-${index + 1}`,
      title: `Slot ${index + 1}`,
      agent: index % 3 === 0 ? "worker" : "explorer",
      prompt: `Run slot ${index + 1}.`,
      context: index === 0 ? [] : ["src"],
      expectedOutput: "Bounded worker output.",
    }));
    const singleNodePlan = parseWorkflowPlan({
      ...basePlan,
      limits: { maxWorkers: 16, maxConcurrency: 8 },
      nodes: [
        {
          id: "wide-node",
          title: "Wide node",
          type: "inspect",
          intent: "Use the largest approved per-node agent fanout",
          dependsOn: [],
          agentCount: 16,
          workers: sixteenWorkers,
        },
      ],
    });

    expect(singleNodePlan.nodes[0].agentCount).toBe(16);
    expect(singleNodePlan.limits.maxConcurrency).toBe(8);

    const sixteenNodes = Array.from({ length: 16 }, (_, index) => ({
      id: `node-${index + 1}`,
      title: `Node ${index + 1}`,
      type: index === 15 ? "review" : "inspect",
      intent: `Run node ${index + 1}.`,
      dependsOn: index === 0 ? [] : [`node-${index}`],
      agentCount: 1,
      workers: [
        {
          id: `worker-${index + 1}`,
          title: `Worker ${index + 1}`,
          agent: index === 15 ? "reviewer" : "explorer",
          prompt: `Run worker ${index + 1}.`,
          context: index === 15 ? [] : ["src"],
          expectedOutput: "Bounded worker output.",
        },
      ],
    }));
    const deepPlan = parseWorkflowPlan({
      ...basePlan,
      limits: { maxWorkers: 16, maxConcurrency: 8 },
      nodes: sixteenNodes,
    });

    expect(deepPlan.nodes).toHaveLength(16);
  });

  test("rejects legacy v2/v3 staged-write plans and permission fields", () => {
    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        schemaVersion: "codex.dynamicBlueprint.v2",
      }),
    ).toThrow(/v4|schemaVersion/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        schemaVersion: "codex.dynamicBlueprint.v3",
      }),
    ).toThrow(/v4|schemaVersion/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        execution: {
          ...basePlan.execution,
          writeMode: "staged-apply",
        },
      }),
    ).toThrow(/writeMode|unsupported key/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          {
            ...basePlan.nodes[0],
            workers: [
              {
                ...basePlan.nodes[0].workers[0],
                scope: { read: ["src"], write: "reports/out.md", mayWrite: true },
              },
            ],
          },
          basePlan.nodes[1],
          basePlan.nodes[2],
        ],
      }),
    ).toThrow(/scope|unsupported key/i);
  });

  test("rejects DAG cycles, missing dependencies, and mismatched agent slots", () => {
    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          { ...basePlan.nodes[0], dependsOn: ["review"] },
          basePlan.nodes[1],
          basePlan.nodes[2],
        ],
      }),
    ).toThrow(/cycle/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          basePlan.nodes[0],
          { ...basePlan.nodes[1], dependsOn: ["missing-node"] },
          basePlan.nodes[2],
        ],
      }),
    ).toThrow(/unknown/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          {
            ...basePlan.nodes[0],
            agentCount: 3,
          },
          basePlan.nodes[1],
          basePlan.nodes[2],
        ],
      }),
    ).toThrow(/agentCount/i);
  });

  test("rejects unsafe ids but treats context as guidance rather than permissions", () => {
    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          { ...basePlan.nodes[0], id: "../bad" },
          basePlan.nodes[1],
          basePlan.nodes[2],
        ],
      }),
    ).toThrow(/id|segment/i);

    const plan = parseWorkflowPlan({
      ...basePlan,
      nodes: [
        {
          ...basePlan.nodes[0],
          workers: [
            {
              ...basePlan.nodes[0].workers[0],
              context: ["src/**", "README.md", "Architecture notes from user"],
            },
            basePlan.nodes[0].workers[1],
          ],
        },
        basePlan.nodes[1],
        basePlan.nodes[2],
      ],
    });

    expect(plan.nodes[0].workers[0].context).toContain("src/**");
  });

  test("rejects invalid review gate placement and unbounded rework slots", () => {
    const reviewGate = basePlan.nodes[2].reviewGate;
    if (!reviewGate) throw new Error("fixture reviewGate missing");
    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          {
            ...basePlan.nodes[0],
            reviewGate: basePlan.nodes[2].reviewGate,
          },
          basePlan.nodes[1],
          { ...basePlan.nodes[2], reviewGate: undefined },
        ],
      }),
    ).toThrow(/reviewGate.*review node/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          basePlan.nodes[0],
          basePlan.nodes[1],
          {
            ...basePlan.nodes[2],
            reviewGate: {
              ...reviewGate,
              maxIterations: 0,
            },
          },
        ],
      }),
    ).toThrow(/maxIterations/i);

    expect(() =>
      parseWorkflowPlan({
        ...basePlan,
        nodes: [
          basePlan.nodes[0],
          basePlan.nodes[1],
          {
            ...basePlan.nodes[2],
            reviewGate: {
              ...reviewGate,
              rework: {
                agentCount: 2,
                workers: reviewGate.rework.workers,
              },
            },
          },
        ],
      }),
    ).toThrow(/rework.*agentCount.*workers\.length/i);
  });
});
