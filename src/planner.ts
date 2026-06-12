import type { Dirent } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import {
  buildNoToolBaseInstructions,
  buildPlannerOutputSchema,
  buildPlannerPrompt,
} from "./prompts.js";
import { parseWorkflowPlan, type WorkflowPlan } from "./schema.js";
import type { CodexTurnRunner, SandboxPolicy } from "./app-server-client.js";
import { defaultBlueprintModel } from "./runtime-contract.js";

type GeneratePlanInput = {
  objective: string;
  cwd: string;
  client: CodexTurnRunner;
};

export async function generatePlan(input: GeneratePlanInput): Promise<WorkflowPlan> {
  const serviceName = "dynamic-blueprint:planner";
  const contextCandidates = await collectPlannerContextCandidates(input.cwd);
  const result = await input.client.runVisibleTurn({
    cwd: input.cwd,
    prompt: buildPlannerPrompt({
      objective: input.objective,
      cwd: input.cwd,
      contextCandidates,
    }),
    serviceName,
    plannerMode: true,
    baseInstructions: buildNoToolBaseInstructions({ role: "planner" }),
    model: defaultBlueprintModel,
    sandboxPolicy: plannerSandboxPolicy(),
    outputSchema: buildPlannerOutputSchema(),
  });
  if (!input.client.readDynamicBlueprintThread) {
    throw new Error("thread/read capability required for planner no-tool audit");
  }
  const audit = await input.client.readDynamicBlueprintThread({
    threadId: result.threadId,
    expectedServiceName: serviceName,
    controlledTurnId: result.turnId,
  });
  if (audit.latestTurnId !== result.turnId || audit.hasExtraTurnAfterControlledTurn) {
    throw new Error("planner thread latest turn is not the controlled turn");
  }

  return parseWorkflowPlan(extractJson(result.text));
}

async function collectPlannerContextCandidates(cwd: string): Promise<string[]> {
  const candidates = new Set<string>();
  const workspaceRoot = path.resolve(cwd);
  const maxDepth = 5;
  const maxCandidates = 120;
  const interestingNames = new Set([
    "doc",
    "docs",
    "java",
    "main",
    "resources",
    "src",
    "test",
    "tests",
  ]);

  async function walk(abs: string, rel: string, depth: number): Promise<void> {
    let entries: Dirent[];
    try {
      entries = (await readdir(abs, { withFileTypes: true })) as Dirent[];
    } catch {
      return;
    }
    if (rel && !hasReservedSegment(rel)) {
      const basename = path.posix.basename(rel);
      const hasPlannerMarker = entries.some((entry) =>
        ["pom.xml", "package.json", "README.md", "README.MD", "readme.md"].includes(String(entry.name))
      );
      if (
        hasPlannerMarker ||
        interestingNames.has(basename) ||
        rel.includes("/src/main/java") ||
        rel.includes("/src/test/java")
      ) {
        candidates.add(rel);
      }
    }
    if (depth >= maxDepth || candidates.size >= maxCandidates) return;
    for (const entry of entries) {
      const entryName = String(entry.name);
      if (!entry.isDirectory() || shouldSkipDir(entryName)) continue;
      const childAbs = path.join(abs, entryName);
      const stat = await lstat(childAbs).catch(() => null);
      if (!stat?.isDirectory() || stat.isSymbolicLink()) continue;
      const childRel = rel ? `${rel}/${entryName}` : entryName;
      await walk(childAbs, childRel, depth + 1);
      if (candidates.size >= maxCandidates) break;
    }
  }

  await walk(workspaceRoot, "", 0);
  return [...candidates].sort();
}

function shouldSkipDir(name: string): boolean {
  return (
    name === ".git" ||
    name === ".codex-workflows" ||
    name === "node_modules" ||
    name === "dist" ||
    name === "build" ||
    name === ".next" ||
    name === ".turbo"
  );
}

function hasReservedSegment(value: string): boolean {
  const segments = value.split("/");
  return segments.includes(".git") || segments.includes(".codex-workflows") || segments.includes("node_modules");
}

function plannerSandboxPolicy(): SandboxPolicy {
  return {
    type: "readOnly",
    access: { type: "restricted", includePlatformDefaults: false, readableRoots: [] },
    networkAccess: false,
  };
}

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(candidate);
}
