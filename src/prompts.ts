import type { DependencyPackage } from "./worker-result.js";
import { WORKFLOW_LIMITS, type WorkflowNode, type WorkflowPlan, type WorkerTask } from "./schema.js";

const nodeTypes = ["research", "inspect", "design", "implement", "review", "verify", "synthesize"];
const agents = ["explorer", "worker", "reviewer", "synthesizer"];

export function buildNoToolBaseInstructions(input: {
  role: "planner" | "worker";
}): string {
  return [
    `You are the PlanForge ${input.role}.`,
    "Do not call tools in this controlled turn.",
    "Do not inspect the filesystem directly. Use only the user message, developer instructions, output schema, and bounded input included in the prompt.",
    "Return only the requested structured output.",
  ].join("\n");
}

export function buildPlannerOutputSchema(): unknown {
  const workerSchema = {
    type: "object",
    additionalProperties: false,
    required: ["id", "title", "agent", "prompt", "context", "expectedOutput"],
    properties: {
      id: { type: "string", minLength: 1 },
      title: { type: "string", minLength: 1 },
      agent: { type: "string", enum: agents },
      prompt: { type: "string", minLength: 1 },
      context: {
        type: "array",
        items: { type: "string", minLength: 1 },
        default: [],
      },
      expectedOutput: { type: "string", minLength: 1 },
    },
  };
  const reviewGateSchema = {
    type: "object",
    additionalProperties: false,
    required: ["mode", "maxIterations", "passCriteria", "onMaxIterations", "rework"],
    properties: {
      mode: { type: "string", const: "until-pass" },
      maxIterations: { type: "integer", minimum: 1, maximum: 8 },
      passCriteria: { type: "string", minLength: 1 },
      onMaxIterations: { type: "string", const: "blocked" },
      rework: {
        type: "object",
        additionalProperties: false,
        required: ["agentCount", "workers"],
        properties: {
          agentCount: {
            type: "integer",
            minimum: 1,
            maximum: WORKFLOW_LIMITS.maxNodeAgents,
          },
          workers: {
            type: "array",
            minItems: 1,
            maxItems: WORKFLOW_LIMITS.maxNodeAgents,
            items: workerSchema,
          },
        },
      },
    },
  };
  return {
    type: "object",
    additionalProperties: false,
    required: ["schemaVersion", "name", "objective", "execution", "limits", "nodes"],
    properties: {
      schemaVersion: { type: "string", const: "codex.dynamicBlueprint.v4" },
      name: { type: "string", minLength: 1 },
      objective: { type: "string", minLength: 1 },
      execution: {
        type: "object",
        additionalProperties: false,
        required: ["approval", "workerVisibility", "agentLaunch"],
        properties: {
          approval: { type: "string", const: "plan-only" },
          workerVisibility: { type: "string", const: "visible-codex-threads" },
          agentLaunch: { type: "string", const: "codex-visible-thread" },
        },
      },
      limits: {
        type: "object",
        additionalProperties: false,
        required: ["maxWorkers", "maxConcurrency"],
        properties: {
          maxWorkers: {
            type: "integer",
            minimum: 1,
            maximum: WORKFLOW_LIMITS.maxWorkers,
          },
          maxConcurrency: {
            type: "integer",
            minimum: 1,
            maximum: WORKFLOW_LIMITS.maxConcurrency,
          },
        },
      },
      nodes: {
        type: "array",
        minItems: 1,
        maxItems: WORKFLOW_LIMITS.maxNodes,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "title", "type", "intent", "dependsOn", "agentCount", "workers"],
          properties: {
            id: { type: "string", minLength: 1 },
            title: { type: "string", minLength: 1 },
            type: { type: "string", enum: nodeTypes },
            intent: { type: "string", minLength: 1 },
            dependsOn: {
              type: "array",
              items: { type: "string", minLength: 1 },
              default: [],
            },
            agentCount: {
              type: "integer",
              minimum: 1,
              maximum: WORKFLOW_LIMITS.maxNodeAgents,
            },
            workers: {
              type: "array",
              minItems: 1,
              maxItems: WORKFLOW_LIMITS.maxNodeAgents,
              items: workerSchema,
            },
            reviewGate: reviewGateSchema,
          },
        },
      },
    },
  };
}

type PlannerPromptInput = {
  objective: string;
  cwd: string;
  contextCandidates?: string[];
};

export function buildPlannerPrompt(input: PlannerPromptInput): string {
  const contextCandidates = input.contextCandidates?.length
    ? input.contextCandidates.map((item) => `- ${item}`).join("\n")
    : "- none discovered";
  return [
    "You are the planner for a PlanForge workflow.",
    "Your job is to create a typed DAG of workflow nodes for the user's concrete scenario.",
    "The current main-session agent or planner must decide the node graph from the task, not fill fixed slots.",
    "",
    "Hard contract:",
    "- Return only JSON. Do not wrap it in Markdown.",
    "- schemaVersion must be codex.dynamicBlueprint.v4.",
    "- execution.approval must be plan-only.",
    "- execution.workerVisibility must be visible-codex-threads.",
    "- execution.agentLaunch must be codex-visible-thread.",
    "- Use nodes[] to describe the complete typed DAG for approval.",
    "- Do not use phases[] or any fixed explore/execute/verify sequence.",
    "- Node type must be one of: research, inspect, design, implement, review, verify, synthesize.",
    "- Each node must declare dependsOn and agentCount, and agentCount must equal workers.length.",
    `- Use at most ${WORKFLOW_LIMITS.maxWorkers} total workers and maxConcurrency at most ${WORKFLOW_LIMITS.maxConcurrency}.`,
    "- Treat worker, node, and concurrency limits as ceilings, not targets.",
    "- Calibrate node count, worker count, and maxConcurrency to workload size, dependency structure, and real parallelism.",
    "- Small or tightly coupled tasks should use fewer nodes, fewer workers, and lower concurrency.",
    "- Large tasks with independent research areas, modules, or review surfaces may use more nodes/workers and parallel ready waves.",
    "- Do not split work only to fill capacity; each parallel worker must have an independent concrete task, clear handoff, and expected output.",
    "- Do not ask for or invent a target file.",
    "- Do not declare file permissions, write scopes, or a single writer.",
    "- Worker context is guidance only: paths, materials, or notes that may help a visible Codex child agent.",
    "- Nodes may naturally produce, modify, or review files inside the Codex workspace according to Codex workspace permissions.",
    "- Worker prompts may include task-specific role or persona instructions when that helps the node.",
    "- A review node may declare reviewGate for bounded until-pass review loops.",
    "- reviewGate.mode must be until-pass, maxIterations must be 1..8, onMaxIterations must be blocked, and rework must declare concrete worker slots.",
    "- Use reviewGate only when the task naturally needs review-fix-review iteration; do not add it to every review node by habit.",
    "- Generate enough node and worker detail for a complete approval preview showing every node and every forked agent slot.",
    "- Do not create generic scale-out work; every worker must have a concrete task and expected output.",
    "",
    `Allowed node types: ${nodeTypes.join(", ")}.`,
    `Allowed agents: ${agents.join(", ")}.`,
    "",
    `Working directory: ${input.cwd}`,
    `Objective: ${input.objective}`,
    "",
    "Context candidates. Use these only when they are useful; they do not define permissions:",
    contextCandidates,
    "",
    "Required JSON shape:",
    JSON.stringify(
      {
        schemaVersion: "codex.dynamicBlueprint.v4",
        name: "short-blueprint-name",
        objective: input.objective,
        execution: {
          approval: "plan-only",
          workerVisibility: "visible-codex-threads",
          agentLaunch: "codex-visible-thread",
        },
        limits: {
          maxWorkers: 3,
          maxConcurrency: 1,
        },
        nodes: [
          {
            id: "inspect-context",
            title: "Inspect task context",
            type: "inspect",
            intent: "Collect evidence before implementation",
            dependsOn: [],
            agentCount: 1,
            workers: [
              {
                id: "inspect-context",
                title: "Inspect task context",
                agent: "explorer",
                prompt: "Inspect the relevant inputs and summarize evidence needed for downstream nodes.",
                context: ["src", "test"],
                expectedOutput: "Evidence summary with references, risks, and recommended next inputs.",
              },
            ],
          },
          {
            id: "review-context",
            title: "Review task result",
            type: "review",
            intent: "Review until blocking issues are gone",
            dependsOn: ["inspect-context"],
            agentCount: 1,
            workers: [
              {
                id: "review-context",
                title: "Review task result",
                agent: "reviewer",
                prompt: "Review the produced work against the objective and return pass or required changes.",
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
                    id: "fix-review-findings",
                    title: "Fix review findings",
                    agent: "worker",
                    prompt: "Fix required review findings, then report changed files and residual risks.",
                    context: ["src", "test"],
                    expectedOutput: "Fix summary with changed files and residual risks.",
                  },
                ],
              },
            },
          },
        ],
      },
      null,
      2,
    ),
  ].join("\n");
}

export function buildWorkerDeveloperInstructions(input: {
  node: WorkflowNode;
  worker: WorkerTask;
}): string {
  return [
    "PlanForge visible worker contract:",
    `nodeId=${input.node.id}`,
    `workerId=${input.worker.id}`,
    `agent=${input.worker.agent}`,
    "Codex workspace permissions define what you can do. PlanForge does not impose target-file limits.",
    "Return one worker-result-json block with changedFiles, createdFiles, artifacts, risks, and a concise summary.",
  ].join("\n");
}

export function buildWorkerOutputSchema(input: {
  node: WorkflowNode;
  worker: WorkerTask;
}): unknown {
  const reviewDecisionSchema = {
    type: "object",
    additionalProperties: false,
    required: ["outcome", "findings", "requiredChanges"],
    properties: {
      outcome: { type: "string", enum: ["pass", "needs_changes", "blocked"] },
      findings: { type: "array", maxItems: 16, items: { type: "string", minLength: 1, maxLength: 500 } },
      requiredChanges: { type: "array", maxItems: 16, items: { type: "string", minLength: 1, maxLength: 500 } },
    },
  };
  const required = [
    "schemaVersion",
    "nodeId",
    "workerId",
    "agent",
    "status",
    "summary",
    "body",
    "artifacts",
    "changedFiles",
    "createdFiles",
    "risks",
  ];
  if (input.node.reviewGate && input.worker.agent === "reviewer") required.push("reviewDecision");
  return {
    type: "object",
    additionalProperties: false,
    required,
    properties: {
      schemaVersion: { type: "string", const: "codex.dynamicBlueprint.workerResult.v2" },
      nodeId: { type: "string", const: input.node.id },
      workerId: { type: "string", const: input.worker.id },
      agent: { type: "string", const: input.worker.agent },
      status: { type: "string", enum: ["completed", "failed", "blocked"] },
      summary: { type: "string", minLength: 1 },
      body: { type: "string" },
      artifacts: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["type", "path", "action"],
          properties: {
            type: { type: "string", const: "file" },
            path: { type: "string", minLength: 1 },
            action: { type: "string", enum: ["created", "modified", "deleted"] },
          },
        },
      },
      changedFiles: { type: "array", items: { type: "string", minLength: 1 } },
      createdFiles: { type: "array", items: { type: "string", minLength: 1 } },
      risks: { type: "array", maxItems: 8, items: { type: "string", maxLength: 200 } },
      reviewDecision: reviewDecisionSchema,
    },
  };
}

type WorkerPromptInput = {
  plan: WorkflowPlan;
  node: WorkflowNode;
  worker: WorkerTask;
  dependencyPackage: DependencyPackage;
};

export function buildWorkerPrompt(input: WorkerPromptInput): string {
  const { plan, node, worker } = input;
  const context = worker.context.length ? worker.context.join(", ") : "none";
  return [
    `Plan: ${plan.name}`,
    `Objective: ${plan.objective}`,
    `Node: ${node.id} - ${node.title}`,
    `Node type: ${node.type}`,
    `Node intent: ${node.intent}`,
    `Worker ID: ${worker.id}`,
    `Worker title: ${worker.title}`,
    `Agent: ${worker.agent}`,
    `Context guidance: ${context}`,
    "",
    "Execution contract:",
    "Codex workspace permissions define what you can do.",
    "Work naturally inside the current Codex workspace. Do not invent PlanForge file-count or target-file restrictions.",
    "Report actual changedFiles, createdFiles, artifacts, risks, and verification in worker-result-json.",
    ...reviewGatePromptLines(node),
    "",
    "Worker task:",
    worker.prompt,
    "",
    "Expected output:",
    worker.expectedOutput,
    "",
    buildDependencyPromptSection(input.dependencyPackage),
    "",
    "Return exactly one fenced JSON block named worker-result-json.",
    "Example shape:",
    "```worker-result-json",
    JSON.stringify(
      {
        schemaVersion: "codex.dynamicBlueprint.workerResult.v2",
        nodeId: node.id,
        workerId: worker.id,
        agent: worker.agent,
        status: "completed",
        summary: "Concise result summary.",
        body: "Details for audit. This is not forwarded in full downstream.",
        artifacts: [],
        changedFiles: [],
        createdFiles: [],
        risks: [],
        ...(node.reviewGate && worker.agent === "reviewer"
          ? {
              reviewDecision: {
                outcome: "pass",
                findings: [],
                requiredChanges: [],
              },
            }
          : {}),
      },
      null,
      2,
    ),
    "```",
  ].join("\n");
}

export type ApprovalPreviewInput = {
  plan: WorkflowPlan;
  workspaceId: string;
  runId: string;
  planDigest: string;
  workspaceDigest: string;
  runtimeVersion: string;
  runtimeImplementationDigest: string;
  runtimeToolchainDigest: string;
};

export function buildApprovalPreview(input: ApprovalPreviewInput): string {
  const nodeLines = input.plan.nodes.flatMap((node) => [
    `- ${node.id} [${node.type}] ${node.title}`,
    `  intent: ${node.intent}`,
    `  dependsOn: ${node.dependsOn.length ? node.dependsOn.join(", ") : "none"}`,
    `  agentCount: ${node.agentCount}`,
    ...node.workers.flatMap((worker, index) => [
      `  ${index + 1}. ${worker.id} (${worker.agent}) - ${worker.title}`,
      `     task: ${worker.prompt}`,
      `     context: ${worker.context.length ? worker.context.join(", ") : "none"}`,
      `     expectedOutput: ${worker.expectedOutput}`,
    ]),
    ...reviewGatePreviewLines(node),
  ]);
  return [
    "# PlanForge Approval Preview",
    "",
    `Workspace ID: ${input.workspaceId}`,
    `Run ID: ${input.runId}`,
    `Plan: ${input.plan.name}`,
    `Objective: ${input.plan.objective}`,
    `Plan digest: ${input.planDigest}`,
    `Workspace digest: ${input.workspaceDigest}`,
    `Runtime version: ${input.runtimeVersion}`,
    `Runtime implementation digest: ${input.runtimeImplementationDigest}`,
    `Runtime toolchain digest: ${input.runtimeToolchainDigest}`,
    `Worker visibility: ${input.plan.execution.workerVisibility}`,
    `Agent launch: ${input.plan.execution.agentLaunch}`,
    `Max workers: ${input.plan.limits.maxWorkers}`,
    `Max concurrency: ${input.plan.limits.maxConcurrency}`,
    "",
    "Workflow DAG:",
    ...nodeLines,
    "",
    "Approve this preview once before launching visible Codex children from the main session.",
    "PlanForge does not constrain file count, target file, or output directory; Codex workspace permissions define the environment boundary.",
  ].join("\n");
}

function reviewGatePromptLines(node: WorkflowNode): string[] {
  if (!node.reviewGate) return [];
  return [
    "",
    "Review gate:",
    `mode=${node.reviewGate.mode}`,
    `maxIterations=${node.reviewGate.maxIterations}`,
    `passCriteria=${node.reviewGate.passCriteria}`,
    `onMaxIterations=${node.reviewGate.onMaxIterations}`,
    "If you are a reviewer in this gate, reviewDecision.outcome must be pass, needs_changes, or blocked.",
    "Use needs_changes only when concrete requiredChanges are needed for a visible rework worker.",
  ];
}

function reviewGatePreviewLines(node: WorkflowNode): string[] {
  if (!node.reviewGate) return [];
  return [
    `  reviewGate: ${node.reviewGate.mode}`,
    `    maxIterations: ${node.reviewGate.maxIterations}`,
    `    passCriteria: ${node.reviewGate.passCriteria}`,
    `    onMaxIterations: ${node.reviewGate.onMaxIterations}`,
    `    reworkAgentCount: ${node.reviewGate.rework.agentCount}`,
    ...node.reviewGate.rework.workers.flatMap((worker, index) => [
      `    rework ${index + 1}. ${worker.id} (${worker.agent}) - ${worker.title}`,
      `       task: ${worker.prompt}`,
      `       context: ${worker.context.length ? worker.context.join(", ") : "none"}`,
      `       expectedOutput: ${worker.expectedOutput}`,
    ]),
  ];
}

export function buildDependencyPromptSection(input: DependencyPackage): string {
  return [
    "Dependency package:",
    JSON.stringify(
      {
        dependencyClosureDigest: input.dependencyClosureDigest,
        items: input.items.map((item) => ({
          key: item.key,
          nodeId: item.nodeId,
          workerId: item.workerId,
          agent: item.agent,
          status: item.status,
          summary: item.summary,
          artifacts: item.artifacts,
          changedFiles: item.changedFiles,
          createdFiles: item.createdFiles,
          risks: item.risks,
          reviewDecision: item.reviewDecision,
          workerResultDigest: item.workerResultDigest,
        })),
      },
      null,
      2,
    ),
  ].join("\n");
}
