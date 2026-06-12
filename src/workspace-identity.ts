import crypto from "node:crypto";
import {
  chmod,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  stat,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { WorkflowPlan } from "./schema.js";

type WorkspaceIdentity = {
  workspaceId: string;
  workspaceRootRealpath: string;
  approvalKeyId: string;
  secret: string;
  secretPath: string;
};

type WorkspaceMarker = {
  schemaVersion: "codex.dynamicBlueprint.workspace.v1";
  workspaceId: string;
  workspaceRootRealpath: string;
  approvalKeyId: string;
  createdAt: string;
};

export async function ensureWorkspaceIdentityForPreview(
  workspaceRoot: string,
  plan?: WorkflowPlan,
): Promise<WorkspaceIdentity> {
  const workspaceRootRealpath = await resolveStableWorkspaceRoot(workspaceRoot, plan);
  const markerPath = markerFile(workspaceRootRealpath);
  await mkdir(path.dirname(markerPath), { recursive: true });
  let marker = await readMarker(markerPath).catch(() => null);
  if (!marker) {
    await assertNoWorkspaceMarkerConflicts({ workspaceRootRealpath, plan });
    const workspaceId = `ws_${crypto.randomUUID().replace(/-/g, "")}`;
    marker = {
      schemaVersion: "codex.dynamicBlueprint.workspace.v1",
      workspaceId,
      workspaceRootRealpath,
      approvalKeyId: `workspace:${workspaceId}`,
      createdAt: new Date().toISOString(),
    };
    await writeFile(markerPath, JSON.stringify(marker, null, 2), {
      encoding: "utf8",
      flag: "wx",
    });
  } else {
    await assertNoWorkspaceMarkerConflicts({
      workspaceRootRealpath,
      plan,
      allowedMarkerPath: markerPath,
    });
  }
  assertMarkerRoot(marker, workspaceRootRealpath);
  const secret = await ensureSecret(marker.workspaceId);
  return {
    workspaceId: marker.workspaceId,
    workspaceRootRealpath,
    approvalKeyId: marker.approvalKeyId,
    ...secret,
  };
}

export async function readWorkspaceIdentity(
  workspaceRoot: string,
): Promise<WorkspaceIdentity> {
  const workspaceRootRealpath = await resolveStableWorkspaceRoot(workspaceRoot);
  const marker = await readMarker(markerFile(workspaceRootRealpath));
  assertMarkerRoot(marker, workspaceRootRealpath);
  const secret = await readSecret(marker.workspaceId);
  return {
    workspaceId: marker.workspaceId,
    workspaceRootRealpath,
    approvalKeyId: marker.approvalKeyId,
    ...secret,
  };
}

export async function resolveStableWorkspaceRoot(
  cwd: string,
  plan?: WorkflowPlan,
): Promise<string> {
  const cwdRealpath = await realpath(cwd);
  const gitRoot = await findGitRoot(cwdRealpath);
  if (gitRoot) return gitRoot;
  const markerRoot = await findNearestWorkspaceMarkerRoot(cwdRealpath);
  if (markerRoot) return markerRoot;
  if (plan) {
    const planRoot = await findPlanDeclaredRoot(cwdRealpath, plan);
    if (planRoot) return planRoot;
  }
  return cwdRealpath;
}

function markerFile(workspaceRootRealpath: string): string {
  return path.join(workspaceRootRealpath, ".codex-workflows", "workspace.json");
}

async function findNearestWorkspaceMarkerRoot(cwdRealpath: string): Promise<string | null> {
  for (const candidate of ancestors(cwdRealpath)) {
    if (await exists(markerFile(candidate))) return candidate;
  }
  return null;
}

async function findGitRoot(cwdRealpath: string): Promise<string | null> {
  for (const candidate of ancestors(cwdRealpath)) {
    if (await exists(path.join(candidate, ".git"))) return candidate;
  }
  return null;
}

async function findPlanDeclaredRoot(
  cwdRealpath: string,
  plan: WorkflowPlan,
): Promise<string | null> {
  const requiredRelPaths = declaredPlanProbePaths(plan);
  if (!requiredRelPaths.length) return null;
  for (const candidate of ancestors(cwdRealpath)) {
    if (await allExist(requiredRelPaths.map((rel) => path.join(candidate, rel)))) {
      return candidate;
    }
  }
  return null;
}

function declaredPlanProbePaths(plan: WorkflowPlan): string[] {
  const paths = new Set<string>();
  for (const node of plan.nodes) {
    for (const worker of node.workers) {
      for (const item of worker.context) {
        if (looksLikePath(item)) paths.add(item);
      }
    }
  }
  return [...paths].filter((item) => item && item !== ".");
}

function looksLikePath(value: string): boolean {
  return (
    !value.includes("*") &&
    !value.includes("\\") &&
    !path.isAbsolute(value) &&
    !value.startsWith("../") &&
    (value.includes("/") || /^[A-Za-z0-9._-]+$/.test(value))
  );
}

function ancestors(cwdRealpath: string): string[] {
  const result: string[] = [];
  let current = cwdRealpath;
  while (true) {
    result.push(current);
    const parent = path.dirname(current);
    if (parent === current) return result;
    current = parent;
  }
}

async function allExist(files: string[]): Promise<boolean> {
  for (const file of files) {
    if (!(await exists(file))) return false;
  }
  return true;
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

async function readMarker(file: string): Promise<WorkspaceMarker> {
  const marker = JSON.parse(await readFile(file, "utf8")) as WorkspaceMarker;
  if (marker.schemaVersion !== "codex.dynamicBlueprint.workspace.v1") {
    throw new Error("workspace marker schema mismatch");
  }
  return marker;
}

function assertMarkerRoot(marker: WorkspaceMarker, workspaceRootRealpath: string): void {
  if (marker.workspaceRootRealpath !== workspaceRootRealpath) {
    throw new Error("workspace marker root mismatch");
  }
  if (marker.approvalKeyId !== `workspace:${marker.workspaceId}`) {
    throw new Error("workspace marker approvalKeyId mismatch");
  }
  if (!marker.createdAt || Number.isNaN(Date.parse(marker.createdAt))) {
    throw new Error("workspace marker createdAt missing");
  }
}

async function assertNoWorkspaceMarkerConflicts(input: {
  workspaceRootRealpath: string;
  plan?: WorkflowPlan;
  allowedMarkerPath?: string;
}): Promise<void> {
  const allowedMarkerPath = input.allowedMarkerPath
    ? path.resolve(input.allowedMarkerPath)
    : null;
  const workspaceRoot = input.workspaceRootRealpath;
  for (const ancestor of ancestors(path.dirname(workspaceRoot))) {
    const markerPath = markerFile(ancestor);
    if (allowedMarkerPath && markerPath === allowedMarkerPath) continue;
    if (await exists(markerPath)) {
      throw new Error(`workspace marker conflict: parent marker exists at ${markerPath}`);
    }
  }
  const scanRoots = input.plan
    ? declaredPlanProbePaths(input.plan).map((rel) => path.join(workspaceRoot, rel))
    : [workspaceRoot];
  for (const scanRoot of scanRoots) {
    const stat = await lstat(scanRoot).catch(() => null);
    if (!stat?.isDirectory()) continue;
    for (const markerPath of await collectWorkspaceMarkers(scanRoot)) {
      const resolvedMarkerPath = path.resolve(markerPath);
      if (allowedMarkerPath && resolvedMarkerPath === allowedMarkerPath) continue;
      throw new Error(`workspace marker conflict: nested marker exists at ${markerPath}`);
    }
  }
}

async function collectWorkspaceMarkers(root: string): Promise<string[]> {
  const markers: string[] = [];
  async function walk(current: string): Promise<void> {
    const stat = await lstat(current).catch(() => null);
    if (!stat?.isDirectory()) return;
    for (const entry of await readdir(current)) {
      const child = path.join(current, entry);
      if (entry === ".codex-workflows") {
        const markerPath = path.join(child, "workspace.json");
        if (await exists(markerPath)) markers.push(markerPath);
        continue;
      }
      await walk(child);
    }
  }
  await walk(root);
  return markers;
}

async function ensureSecret(workspaceId: string): Promise<{
  secret: string;
  secretPath: string;
}> {
  const secretPath = secretFile(workspaceId);
  await mkdir(path.dirname(secretPath), { recursive: true, mode: 0o700 });
  try {
    await writeFile(secretPath, crypto.randomBytes(32).toString("hex"), {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    });
    await chmod(secretPath, 0o600);
  } catch (error: any) {
    if (error?.code !== "EEXIST") throw error;
  }
  return await readSecret(workspaceId);
}

async function readSecret(workspaceId: string): Promise<{
  secret: string;
  secretPath: string;
}> {
  const secretPath = secretFile(workspaceId);
  const info = await stat(secretPath);
  if ((info.mode & 0o777) !== 0o600) {
    throw new Error("workspace approval secret permissions must be 0600");
  }
  return {
    secret: (await readFile(secretPath, "utf8")).trim(),
    secretPath,
  };
}

function secretFile(workspaceId: string): string {
  const codexHome = process.env.CODEX_HOME ?? path.join(os.homedir(), ".codex");
  return path.join(codexHome, "dynamic-blueprint", "secrets", `${workspaceId}.key`);
}
