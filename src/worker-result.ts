import crypto from "node:crypto";
import { z } from "zod";
import type { WorkflowPlan } from "./schema.js";

export const workerResultByteBudgets = {
  maxFinalAssistantTextBytes: 256 * 1024,
} as const;

const ArtifactSchema = z
  .object({
    type: z.literal("file"),
    path: z.string().min(1),
    action: z.enum(["created", "modified", "deleted"]),
  })
  .strict();

const ReviewDecisionSchema = z
  .object({
    outcome: z.enum(["pass", "needs_changes", "blocked"]),
    findings: z.array(z.string().min(1).max(500)).max(16).default([]),
    requiredChanges: z.array(z.string().min(1).max(500)).max(16).default([]),
  })
  .strict();

const WorkerResultSchema = z
  .object({
    schemaVersion: z.literal("codex.dynamicBlueprint.workerResult.v2"),
    nodeId: z.string().min(1),
    workerId: z.string().min(1),
    agent: z.enum(["explorer", "worker", "reviewer", "synthesizer"]),
    status: z.enum(["completed", "failed", "blocked"]),
    summary: z.string().min(1),
    body: z.string(),
    artifacts: z.array(ArtifactSchema).default([]),
    changedFiles: z.array(z.string().min(1)).default([]),
    createdFiles: z.array(z.string().min(1)).default([]),
    risks: z.array(z.string().max(200)).max(8).default([]),
    reviewDecision: ReviewDecisionSchema.optional(),
  })
  .strict();

type WorkerResult = z.infer<typeof WorkerResultSchema>;
export type DownstreamEnvelope = {
  key?: string;
  nodeId: string;
  workerId: string;
  agent: WorkerResult["agent"];
  status: WorkerResult["status"];
  summary: string;
  artifacts: WorkerResult["artifacts"];
  changedFiles: string[];
  createdFiles: string[];
  risks: string[];
  reviewDecision?: WorkerResult["reviewDecision"];
  workerResultDigest: string;
};

type DependencyPackageItem = DownstreamEnvelope & {
  key: string;
};

export type DependencyPackage = {
  dependencyClosureDigest: string;
  items: DependencyPackageItem[];
};

export function extractWorkerResult(text: string): WorkerResult {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (Buffer.byteLength(normalized, "utf8") > workerResultByteBudgets.maxFinalAssistantTextBytes) {
    throw new Error("final assistant text byte budget exceeded");
  }
  const matches = [
    ...normalized.matchAll(/```worker-result-json\s*\n([\s\S]*?)\n```/g),
  ];
  if (matches.length !== 1) {
    if (matches.length > 1) {
      throw new Error(`expected exactly one worker-result-json block, found ${matches.length}`);
    }
    return parseWorkerResultJson(normalized.trim());
  }
  return parseWorkerResultJson(matches[0][1]);
}

function parseWorkerResultJson(jsonText: string): WorkerResult {
  try {
    const parsed = JSON.parse(jsonText);
    const result = WorkerResultSchema.parse(parsed);
    validateWorkerResultPaths(result);
    validateReviewDecision(result);
    return result;
  } catch (error) {
    if (error instanceof z.ZodError) {
      throw new Error(formatZodError(error));
    }
    throw error;
  }
}

export function validateWorkerResultIdentity(input: {
  result: WorkerResult;
  nodeId: string;
  workerId: string;
  agent: WorkerResult["agent"];
}): void {
  if (input.result.nodeId !== input.nodeId) {
    throw new Error("workerResult nodeId mismatch");
  }
  if (input.result.workerId !== input.workerId) {
    throw new Error("workerResult workerId mismatch");
  }
  if (input.result.agent !== input.agent) {
    throw new Error("workerResult agent mismatch");
  }
}

export function createDownstreamEnvelope(input: {
  result: WorkerResult;
}): DownstreamEnvelope {
  return {
    nodeId: input.result.nodeId,
    workerId: input.result.workerId,
    agent: input.result.agent,
    status: input.result.status,
    summary: input.result.summary,
    artifacts: input.result.artifacts,
    changedFiles: input.result.changedFiles,
    createdFiles: input.result.createdFiles,
    risks: input.result.risks,
    reviewDecision: input.result.reviewDecision,
    workerResultDigest: sha256(canonicalJson(input.result)),
  };
}

export function buildDependencyPackage(input: {
  plan: WorkflowPlan;
  envelopes: DownstreamEnvelope[];
  dependsOnNodeIds: string[];
}): DependencyPackage {
  const order = buildWorkerOrder(input.plan);
  const dependencyNodeIds = new Set(input.dependsOnNodeIds);
  const items = input.envelopes
    .filter((envelope) => dependencyNodeIds.has(envelope.nodeId))
    .map((envelope) => ({
      ...envelope,
      key: `${envelope.nodeId}/${envelope.workerId}`,
    }))
    .sort((a, b) => (order.get(a.key) ?? "").localeCompare(order.get(b.key) ?? ""));
  return {
    dependencyClosureDigest: sha256(canonicalJson(items)),
    items,
  };
}

function validateWorkerResultPaths(result: WorkerResult): void {
  for (const [index, artifact] of result.artifacts.entries()) {
    validateWorkspaceRelPath(artifact.path, `artifacts[${index}].path`);
  }
  for (const [index, changedFile] of result.changedFiles.entries()) {
    validateWorkspaceRelPath(changedFile, `changedFiles[${index}]`);
  }
  for (const [index, createdFile] of result.createdFiles.entries()) {
    validateWorkspaceRelPath(createdFile, `createdFiles[${index}]`);
  }
}

function validateReviewDecision(result: WorkerResult): void {
  const decision = result.reviewDecision;
  if (!decision) return;
  if (result.agent !== "reviewer") {
    throw new Error("reviewDecision is only valid for reviewer workers");
  }
  if (decision.outcome === "needs_changes" && decision.requiredChanges.length === 0) {
    throw new Error("reviewDecision.requiredChanges is required when outcome is needs_changes");
  }
  if (decision.outcome === "pass" && decision.requiredChanges.length > 0) {
    throw new Error("reviewDecision.requiredChanges must be empty when outcome is pass");
  }
}

function validateWorkspaceRelPath(value: string, label: string): void {
  if (value.includes("\\")) throw new Error(`${label} must use POSIX paths`);
  if (value.includes("*")) throw new Error(`${label} cannot use glob paths`);
  const normalized = value ? value.split("/").filter(Boolean).join("/") : "";
  if (
    !normalized ||
    normalized !== value ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    value.startsWith("/")
  ) {
    throw new Error(`${label} must be workspace-root-relative`);
  }
  const segments = normalized.split("/");
  if (segments.some((segment) => segment === "." || segment === "..")) {
    throw new Error(`${label} must be workspace-root-relative`);
  }
  if (segments.includes(".git") || segments.includes(".codex-workflows") || segments.includes("node_modules")) {
    throw new Error(`${label} cannot target reserved/control paths`);
  }
}

function buildWorkerOrder(plan: WorkflowPlan): Map<string, string> {
  const order = new Map<string, string>();
  plan.nodes.forEach((node, nodeIndex) => {
    node.workers.forEach((worker, workerIndex) => {
      order.set(
        `${node.id}/${worker.id}`,
        `${nodeIndex.toString().padStart(4, "0")}:${workerIndex.toString().padStart(4, "0")}`,
      );
    });
  });
  return order;
}

function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const at = issue.path.length ? issue.path.join(".") : "workerResult";
      if (issue.code === "unrecognized_keys") {
        return `${at} has unsupported key(s): ${issue.keys.join(", ")}`;
      }
      return `${at}: ${issue.message}`;
    })
    .join("; ");
}

function sha256(value: string): string {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined) result[key] = sortJson(item);
  }
  return result;
}
