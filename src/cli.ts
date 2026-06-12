import crypto from "node:crypto";
import { mkdir, readFile, readdir, realpath, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import YAML from "yaml";
import { CodexAppServerClient } from "./app-server-client.js";
import {
  computeRuntimeVersion,
  computeRuntimeImplementationDigest,
  computeRuntimeToolchainDigest,
  createPreviewArtifact,
  type PreviewArtifact,
} from "./approval.js";
import { generatePlan } from "./planner.js";
import { buildApprovalPreview } from "./prompts.js";
import { parseWorkflowPlan, type WorkflowPlan } from "./schema.js";
import { buildWorkflowPreviewHtml } from "./visual-preview.js";
import {
  ensureWorkspaceIdentityForPreview,
  resolveStableWorkspaceRoot,
} from "./workspace-identity.js";

const command = process.argv[2];
const args = parseArgs(process.argv.slice(3));

try {
  if (command === "plan") {
    await planCommand(args);
  } else if (command === "preview") {
    await previewCommand(args);
  } else if (command === "list") {
    await listCommand(args);
  } else {
    throw new Error("Usage: cli.ts <plan|preview|list> [--objective text] [--plan path] [--cwd path]");
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}

async function planCommand(args: Record<string, string>): Promise<void> {
  const objective = required(args.objective, "--objective is required");
  const cwd = await resolveStableWorkspaceRoot(path.resolve(args.cwd ?? process.cwd()));
  const outDir = path.resolve(args.out ?? defaultRunDir());
  await mkdir(outDir, { recursive: true });

  const client = await CodexAppServerClient.start();
  try {
    const plan = await generatePlan({ objective, cwd, client });
    const planPath = path.join(outDir, "plan.yaml");
    await writeFile(planPath, YAML.stringify(plan), "utf8");
    const identity = await ensureWorkspaceIdentityForPreview(cwd, plan);
    const preview = await buildPreviewArtifactForRun({
      plan,
      planPath,
      cwd: identity.workspaceRootRealpath,
      runDir: outDir,
      runId: path.basename(outDir),
      workspaceId: identity.workspaceId,
      approvalKeyId: identity.approvalKeyId,
    });
    const previewPath = path.join(outDir, "preview.json");
    await writeFile(previewPath, JSON.stringify(preview, null, 2), "utf8");
    const visualPreviewPath = await writeVisualPreview({ plan, preview, outDir });
    console.log(buildPreviewText(plan, preview));
    console.log("");
    console.log(`Plan written to: ${planPath}`);
    console.log(`Preview written to: ${previewPath}`);
    printVisualPreviewLocation(visualPreviewPath);
  } finally {
    await client.close();
  }
}

async function previewCommand(args: Record<string, string>): Promise<void> {
  const planPath = path.resolve(required(args.plan, "--plan is required"));
  const requestedCwd = path.resolve(args.cwd ?? process.cwd());
  const outDir = path.resolve(args.out ?? defaultRunDir());
  await mkdir(outDir, { recursive: true });
  const plan = await readPlan(planPath);
  const cwd = await resolveStableWorkspaceRoot(requestedCwd, plan);
  const copiedPlanPath = path.join(outDir, "plan.yaml");
  await writeFile(copiedPlanPath, YAML.stringify(plan), "utf8");
  const identity = await ensureWorkspaceIdentityForPreview(cwd, plan);
  const preview = await buildPreviewArtifactForRun({
    plan,
    planPath: copiedPlanPath,
    cwd,
    runDir: outDir,
    runId: path.basename(outDir),
    workspaceId: identity.workspaceId,
    approvalKeyId: identity.approvalKeyId,
  });
  const previewPath = path.join(outDir, "preview.json");
  await writeFile(previewPath, JSON.stringify(preview, null, 2), "utf8");
  const visualPreviewPath = await writeVisualPreview({ plan, preview, outDir });
  console.log(buildPreviewText(plan, preview));
  console.log("");
  console.log(`Preview written to: ${previewPath}`);
  printVisualPreviewLocation(visualPreviewPath);
}

async function listCommand(args: Record<string, string>): Promise<void> {
  const cwd = await resolveStableWorkspaceRoot(path.resolve(args.cwd ?? process.cwd()));
  if (args["plugin-smoke"]) {
    const pluginRoot = await resolvePluginRuntimeRoot();
    const client = await CodexAppServerClient.start();
    try {
      const plugin = await client.readPluginInstallation({
        pluginName: "planforge",
        cwd,
        expectedRepoRoot: pluginRoot,
      });
      console.log(JSON.stringify({
        plugin: plugin.name,
        id: plugin.id,
        installed: plugin.installed,
        enabled: plugin.enabled,
        marketplacePath: plugin.marketplacePath,
        marketplaceRealpath: plugin.marketplaceRealpath,
        sourcePath: plugin.sourcePath,
        sourceRealpath: plugin.sourceRealpath,
        manifestSha256: plugin.manifestSha256,
        appServerUserAgent: plugin.appServerUserAgent,
        appServerSchemaDigest: plugin.appServerSchemaDigest,
        pluginSmokeDigest: plugin.pluginSmokeDigest,
        skills: plugin.skills.map((skill) => ({
          name: skill.name,
          pathRealpath: skill.pathRealpath,
          fileSha256: skill.fileSha256,
          skillsListPathRealpath: skill.skillsListPathRealpath,
          skillsListFileSha256: skill.skillsListFileSha256,
        })),
      }, null, 2));
    } finally {
      await client.close();
    }
    return;
  }

  const runsRoot = path.join(cwd, ".codex-workflows", "runs");
  const runIds = await readdir(runsRoot).catch(() => []);
  if (!runIds.length) {
    console.log(`Runs directory: ${runsRoot}`);
    console.log("No PlanForge runs found.");
    return;
  }
  for (const runId of runIds.sort()) {
    const runDir = path.join(runsRoot, runId);
    const planPath = path.join(runDir, "plan.yaml");
    const previewPath = path.join(runDir, "preview.json");
    const visualPreviewPath = path.join(runDir, "preview.html");
    const hasPlan = await exists(planPath);
    const hasPreview = await exists(previewPath);
    const hasVisualPreview = await exists(visualPreviewPath);
    const title = hasPlan ? await readPlanName(planPath).catch(() => "-") : "-";
    const status = hasPreview ? "preview_ready" : hasPlan ? "plan_ready" : "incomplete";
    console.log([
      `run:${runId}`,
      `status:${status}`,
      `name:${title}`,
      `plan:${hasPlan ? planPath : "-"}`,
      `preview:${hasPreview ? previewPath : "-"}`,
      `visual:${hasVisualPreview ? visualPreviewPath : "-"}`,
    ].join(" "));
  }
}

async function readPlan(planPath: string): Promise<WorkflowPlan> {
  const raw = await readFile(planPath, "utf8");
  const parsed = planPath.endsWith(".json") ? JSON.parse(raw) : YAML.parse(raw);
  return parseWorkflowPlan(parsed);
}

async function readPlanName(planPath: string): Promise<string> {
  return (await readPlan(planPath)).name;
}

async function exists(file: string): Promise<boolean> {
  try {
    await stat(file);
    return true;
  } catch (error: any) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

function parseArgs(argv: string[]): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith("--")) {
      parsed[key] = "true";
    } else {
      parsed[key] = value;
      i++;
    }
  }
  return parsed;
}

function required(value: string | undefined, message: string): string {
  if (!value) throw new Error(message);
  return value;
}

async function resolvePluginRuntimeRoot(): Promise<string> {
  const candidates = [
    path.resolve(process.cwd()),
    path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."),
  ];
  for (const candidate of candidates) {
    if (await exists(path.join(candidate, ".codex-plugin", "plugin.json"))) {
      return candidate;
    }
  }
  throw new Error("cannot locate plugin runtime root");
}

function defaultRunDir(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return path.join(process.cwd(), ".codex-workflows", "runs", stamp);
}

async function buildPreviewArtifactForRun(input: {
  plan: WorkflowPlan;
  planPath: string;
  cwd: string;
  runDir: string;
  runId: string;
  workspaceId: string;
  approvalKeyId: string;
}): Promise<PreviewArtifact> {
  const runDirRealpath = path.resolve(input.runDir);
  const runtimeRoot = await resolvePluginRuntimeRoot();
  return createPreviewArtifact({
    plan: input.plan,
    runId: input.runId,
    workspaceId: input.workspaceId,
    runDirRealpath,
    planPathRealpath: path.resolve(input.planPath),
    previewPathRealpath: path.join(runDirRealpath, "preview.json"),
    visualPreviewPathRealpath: path.join(runDirRealpath, "preview.html"),
    workspaceDigest: workspaceDigest({
      workspaceRoot: await realpath(input.cwd),
      workspaceId: input.workspaceId,
    }),
    runtimeImplementationDigest: await computeRuntimeImplementationDigest(runtimeRoot),
    runtimeToolchainDigest: await computeRuntimeToolchainDigest(runtimeRoot),
    runtimeVersion: await computeRuntimeVersion(runtimeRoot),
    approvalKeyId: input.approvalKeyId,
    cwd: input.cwd,
  });
}

async function writeVisualPreview(input: {
  plan: WorkflowPlan;
  preview: PreviewArtifact;
  outDir: string;
}): Promise<string> {
  const visualPreviewPath = path.join(input.outDir, "preview.html");
  await writeFile(
    visualPreviewPath,
    buildWorkflowPreviewHtml({ plan: input.plan, preview: input.preview }),
    "utf8",
  );
  return visualPreviewPath;
}

function printVisualPreviewLocation(visualPreviewPath: string): void {
  console.log(`Visual preview written to: ${visualPreviewPath}`);
  console.log(`Visual preview URL: ${pathToFileURL(visualPreviewPath).href}`);
}

function buildPreviewText(plan: WorkflowPlan, preview: PreviewArtifact): string {
  return buildApprovalPreview({
    plan,
    workspaceId: preview.workspaceId,
    runId: preview.runId,
    planDigest: preview.planDigest,
    workspaceDigest: preview.workspaceDigest,
    runtimeVersion: preview.runtimeVersion,
    runtimeImplementationDigest: preview.runtimeImplementationDigest,
    runtimeToolchainDigest: preview.runtimeToolchainDigest,
  });
}

function workspaceDigest(input: { workspaceRoot: string; workspaceId: string }): string {
  return sha256(canonicalJson(input));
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
