import { z } from "zod";

const NodeTypeSchema = z.enum([
  "research",
  "inspect",
  "design",
  "implement",
  "review",
  "verify",
  "synthesize",
]);
const AgentSchema = z.enum(["explorer", "worker", "reviewer", "synthesizer"]);
const SafeIdSchema = z
  .string()
  .min(1)
  .refine((value) => isSafePathSegment(value), "id must be a safe path segment");

export const WORKFLOW_LIMITS = {
  maxNodes: 16,
  maxWorkers: 16,
  maxNodeAgents: 16,
  maxConcurrency: 8,
} as const;

const WorkerTaskSchema = z
  .object({
    id: SafeIdSchema,
    title: z.string().min(1),
    agent: AgentSchema,
    prompt: z.string().min(1),
    context: z.array(z.string().min(1)).default([]),
    expectedOutput: z.string().min(1),
  })
  .strict();

const ReviewGateSchema = z
  .object({
    mode: z.literal("until-pass"),
    maxIterations: z.number().int().min(1).max(8),
    passCriteria: z.string().min(1),
    onMaxIterations: z.literal("blocked"),
    rework: z
      .object({
        agentCount: z.number().int().positive().max(WORKFLOW_LIMITS.maxNodeAgents),
        workers: z.array(WorkerTaskSchema).min(1).max(WORKFLOW_LIMITS.maxNodeAgents),
      })
      .strict(),
  })
  .strict();

const WorkflowNodeSchema = z
  .object({
    id: SafeIdSchema,
    title: z.string().min(1),
    type: NodeTypeSchema,
    intent: z.string().min(1),
    dependsOn: z.array(SafeIdSchema).default([]),
    agentCount: z.number().int().positive().max(WORKFLOW_LIMITS.maxNodeAgents),
    workers: z.array(WorkerTaskSchema).min(1).max(WORKFLOW_LIMITS.maxNodeAgents),
    reviewGate: ReviewGateSchema.optional(),
  })
  .strict();

const WorkflowPlanSchema = z
  .object({
    schemaVersion: z.literal("codex.dynamicBlueprint.v4"),
    name: z.string().min(1),
    objective: z.string().min(1),
    execution: z
      .object({
        approval: z.literal("plan-only"),
        workerVisibility: z.literal("visible-codex-threads"),
        agentLaunch: z.literal("codex-visible-thread"),
      })
      .strict(),
    limits: z
      .object({
        maxWorkers: z.number().int().positive().max(WORKFLOW_LIMITS.maxWorkers),
        maxConcurrency: z.number().int().positive().max(WORKFLOW_LIMITS.maxConcurrency),
      })
      .strict(),
    nodes: z.array(WorkflowNodeSchema).min(1).max(WORKFLOW_LIMITS.maxNodes),
  })
  .strict();

export type WorkerTask = z.infer<typeof WorkerTaskSchema>;
export type ReviewGate = z.infer<typeof ReviewGateSchema>;
export type WorkflowNode = z.infer<typeof WorkflowNodeSchema>;
export type WorkflowPhase = WorkflowNode;
export type WorkflowPlan = z.infer<typeof WorkflowPlanSchema>;

export function parseWorkflowPlan(input: unknown): WorkflowPlan {
  try {
    const plan = WorkflowPlanSchema.parse(input);
    validateNodeGraph(plan);
    validateWorkerLimits(plan);
    return plan;
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(formatZodError(error));
    }
    throw error;
  }
}

export function workflowNodesInExecutionOrder(plan: WorkflowPlan): WorkflowNode[] {
  return topologicalNodes(plan).map((id) => {
    const node = plan.nodes.find((item) => item.id === id);
    if (!node) throw new Error(`unknown node: ${id}`);
    return node;
  });
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const at = issue.path.length ? issue.path.join(".") : "plan";
      if (issue.code === "invalid_literal") {
        return `${at} must be ${String(issue.expected)}`;
      }
      if (issue.code === "unrecognized_keys") {
        const keys = issue.keys.join(", ");
        if (keys.includes("phases")) return `${at} uses legacy phases; use v4 nodes`;
        if (keys.includes("scope")) return `${at} uses legacy scope; use worker.context`;
        if (keys.includes("writeMode")) return `${at} uses legacy writeMode; v4 has no staged writes`;
        return `${at} has unsupported key(s): ${keys}`;
      }
      return `${at}: ${issue.message}`;
    })
    .join("; ");
}

function isSafePathSegment(value: string): boolean {
  return (
    value !== "." &&
    value !== ".." &&
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value)
  );
}

function validateNodeGraph(plan: WorkflowPlan): void {
  const seen = new Set<string>();
  for (const node of plan.nodes) {
    if (seen.has(node.id)) {
      throw new Error(`Duplicate node id: ${node.id}`);
    }
    seen.add(node.id);

    if (node.agentCount !== node.workers.length) {
      throw new Error(
        `node ${node.id} agentCount must equal workers.length for approval`,
      );
    }

    const workerIds = new Set<string>();
    for (const worker of node.workers) {
      if (workerIds.has(worker.id)) {
        throw new Error(`Duplicate worker id in node ${node.id}: ${worker.id}`);
      }
      workerIds.add(worker.id);
    }

    if (node.reviewGate) {
      if (node.type !== "review") {
        throw new Error(`node ${node.id} reviewGate is only allowed on a review node`);
      }
      if (node.reviewGate.rework.agentCount !== node.reviewGate.rework.workers.length) {
        throw new Error(
          `node ${node.id} reviewGate rework agentCount must equal workers.length`,
        );
      }
      const reworkWorkerIds = new Set<string>();
      for (const worker of node.reviewGate.rework.workers) {
        if (reworkWorkerIds.has(worker.id)) {
          throw new Error(`Duplicate reviewGate rework worker id in node ${node.id}: ${worker.id}`);
        }
        reworkWorkerIds.add(worker.id);
      }
    }
  }

  const nodeIds = new Set(plan.nodes.map((node) => node.id));
  for (const node of plan.nodes) {
    for (const dependency of node.dependsOn) {
      if (!nodeIds.has(dependency)) {
        throw new Error(`Node ${node.id} depends on unknown node ${dependency}`);
      }
    }
  }

  topologicalNodes(plan);
}

function topologicalNodes(plan: WorkflowPlan): string[] {
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const order: string[] = [];

  function visit(nodeId: string): void {
    if (visited.has(nodeId)) return;
    if (visiting.has(nodeId)) {
      throw new Error(`Workflow DAG contains a cycle at node ${nodeId}`);
    }
    const node = byId.get(nodeId);
    if (!node) throw new Error(`Node depends on unknown node ${nodeId}`);
    visiting.add(nodeId);
    for (const dependency of node.dependsOn) visit(dependency);
    visiting.delete(nodeId);
    visited.add(nodeId);
    order.push(nodeId);
  }

  for (const node of plan.nodes) visit(node.id);
  return order;
}

function validateWorkerLimits(plan: WorkflowPlan): void {
  const totalWorkers = plan.nodes.reduce(
    (count, node) => count + node.workers.length + (node.reviewGate?.rework.workers.length ?? 0),
    0,
  );
  if (totalWorkers > plan.limits.maxWorkers) {
    throw new Error(
      `Plan declares ${totalWorkers} workers but maxWorkers is ${plan.limits.maxWorkers}`,
    );
  }
  if (plan.limits.maxConcurrency > totalWorkers) {
    throw new Error("maxConcurrency cannot exceed actual worker count");
  }
  if (plan.limits.maxConcurrency > plan.limits.maxWorkers) {
    throw new Error("maxConcurrency cannot exceed maxWorkers");
  }
}
