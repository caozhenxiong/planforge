import crypto from "node:crypto";
import { execFile } from "node:child_process";
import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { buildApprovalPreview } from "./prompts.js";
import type { WorkflowPlan } from "./schema.js";

const runtimeContractVersion = "codex.dynamicBlueprint.runtime.v4" as const;
const previewSchemaVersion = "codex.dynamicBlueprint.preview.v4" as const;
const execFileAsync = promisify(execFile);

export type PreviewArtifact = {
  schemaVersion: typeof previewSchemaVersion;
  workspaceId: string;
  runId: string;
  runDirRealpath: string;
  planPathRealpath: string;
  previewPathRealpath: string;
  visualPreviewPathRealpath: string;
  planDigest: string;
  workspaceDigest: string;
  runtimeContractVersion: typeof runtimeContractVersion;
  runtimeVersion: string;
  runtimeImplementationDigest: string;
  runtimeToolchainDigest: string;
  approvalKeyId: string;
  cwd: string;
  previewTextDigest: string;
};

export function computePlanDigest(plan: WorkflowPlan | unknown): string {
  return sha256(canonicalJson(plan));
}

export async function computeRuntimeImplementationDigest(
  workspaceRoot: string,
): Promise<string> {
  const files = [
    ".codex-plugin/plugin.json",
    "README.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    ...(await collectMatchingFiles(workspaceRoot, "src", (file) => file.endsWith(".ts"))),
    ...(await collectMatchingFiles(workspaceRoot, "skills", (file) => file.endsWith(".md"))),
  ].sort();
  const parts: Array<{ path: string; digest: string }> = [];
  for (const file of files) {
    const abs = path.join(workspaceRoot, file);
    const bytes = await readFile(abs).catch(() => null);
    if (bytes) parts.push({ path: file, digest: sha256Buffer(bytes) });
  }
  return sha256(canonicalJson(parts));
}

export async function computeRuntimeToolchainDigest(
  workspaceRoot: string,
): Promise<string> {
  const nodeExecutablePath = await realpath(process.execPath).catch(() => process.execPath);
  const npmExecPath = process.env.npm_execpath
    ? await realpath(process.env.npm_execpath).catch(() => process.env.npm_execpath)
    : await commandPath("npm");
  const npmVersion = npmExecPath ? await commandOutput(npmExecPath, ["--version"]) : null;
  const codexIdentity = await computeCodexRuntimeIdentity();
  return sha256(
    canonicalJson({
      runtimeContractVersion,
      previewSchemaVersion,
      nodeVersion: process.version,
      nodeExecutablePath,
      nodeExecutableDigest: await optionalFileDigest(nodeExecutablePath),
      npmExecPath,
      npmExecDigest: npmExecPath ? await optionalFileDigest(npmExecPath) : null,
      npmVersion,
      codexIdentity,
      packageJsonDigest: await optionalFileDigest(path.join(workspaceRoot, "package.json")),
      npmLockDigest: await optionalFileDigest(path.join(workspaceRoot, "package-lock.json")),
      nodeModulesLockDigest: await optionalFileDigest(
        path.join(workspaceRoot, "node_modules", ".package-lock.json"),
      ),
      allowlistedEnvDigest: computeAllowlistedEnvDigest(),
      runtimePackages: ["tsx", "typescript", "yaml", "zod"],
    }),
  );
}

export async function computeRuntimeVersion(workspaceRoot: string): Promise<string> {
  const packageJson = JSON.parse(
    await readFile(path.join(workspaceRoot, "package.json"), "utf8"),
  ) as { name?: string; version?: string };
  const nodeExecutablePath = await realpath(process.execPath).catch(() => process.execPath);
  const nodeExecutableDigest = await optionalFileDigest(nodeExecutablePath);
  const codexIdentity = await computeCodexRuntimeIdentity();
  const packageLockDigest = await optionalFileDigest(path.join(workspaceRoot, "package-lock.json"));
  const npmPath = process.env.npm_execpath
    ? await realpath(process.env.npm_execpath).catch(() => process.env.npm_execpath)
    : await commandPath("npm");
  const npmVersion = npmPath ? await commandOutput(npmPath, ["--version"]) : null;
  return `runtime:${[
    `package=${packageJson.name ?? "unknown"}@${packageJson.version ?? "0.0.0"}`,
    `node=${process.version}`,
    `nodeExec=${nodeExecutableDigest ?? "unreadable"}`,
    `npm=${npmVersion ?? "missing"}`,
    `tsx=${await optionalPackageVersion(workspaceRoot, "tsx")}`,
    `typescript=${await optionalPackageVersion(workspaceRoot, "typescript")}`,
    `packageLock=${packageLockDigest ?? "missing"}`,
    `env=${computeAllowlistedEnvDigest()}`,
    `codex=${codexIdentity.executableDigest ?? codexIdentity.executablePath ?? "missing"}`,
    `codexVersion=${codexIdentity.version ?? "unknown"}`,
    `appServer=${codexIdentity.appServerDigest ?? "missing"}`,
    `appBundle=${codexIdentity.appBundleBuildId ?? codexIdentity.appBundleDigest ?? "missing"}`,
    `contract=${runtimeContractVersion}`,
    `schema=${previewSchemaVersion}`,
  ].join(";")}`;
}

export function createPreviewArtifact(input: {
  plan: WorkflowPlan;
  runId: string;
  workspaceId: string;
  runDirRealpath: string;
  planPathRealpath: string;
  previewPathRealpath: string;
  visualPreviewPathRealpath: string;
  workspaceDigest: string;
  runtimeImplementationDigest: string;
  runtimeToolchainDigest: string;
  runtimeVersion: string;
  approvalKeyId: string;
  cwd: string;
}): PreviewArtifact {
  assertWorkspaceApprovalKey({
    workspaceId: input.workspaceId,
    approvalKeyId: input.approvalKeyId,
  });
  const base = {
    schemaVersion: previewSchemaVersion,
    workspaceId: input.workspaceId,
    runId: input.runId,
    runDirRealpath: input.runDirRealpath,
    planPathRealpath: input.planPathRealpath,
    previewPathRealpath: input.previewPathRealpath,
    visualPreviewPathRealpath: input.visualPreviewPathRealpath,
    planDigest: computePlanDigest(input.plan),
    workspaceDigest: input.workspaceDigest,
    runtimeContractVersion,
    runtimeVersion: input.runtimeVersion,
    runtimeImplementationDigest: input.runtimeImplementationDigest,
    runtimeToolchainDigest: input.runtimeToolchainDigest,
    approvalKeyId: input.approvalKeyId,
    cwd: input.cwd,
  };
  return {
    ...base,
    previewTextDigest: sha256(
      buildApprovalPreview({
        plan: input.plan,
        workspaceId: base.workspaceId,
        runId: base.runId,
        planDigest: base.planDigest,
        workspaceDigest: base.workspaceDigest,
        runtimeVersion: base.runtimeVersion,
        runtimeImplementationDigest: base.runtimeImplementationDigest,
        runtimeToolchainDigest: base.runtimeToolchainDigest,
      }),
    ),
  };
}

function assertWorkspaceApprovalKey(input: {
  workspaceId: string;
  approvalKeyId: string;
}): void {
  if (input.approvalKeyId !== `workspace:${input.workspaceId}`) {
    throw new Error("approvalKeyId must match workspaceId");
  }
}

function sha256(value: string): string {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function sha256Buffer(value: Buffer): string {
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

async function collectMatchingFiles(
  root: string,
  relDir: string,
  predicate: (relPath: string) => boolean,
): Promise<string[]> {
  const output: string[] = [];
  const absDir = path.join(root, relDir);
  async function walk(abs: string, rel: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(abs, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : String(entry.name);
      const childAbs = path.join(abs, String(entry.name));
      if (entry.isDirectory()) {
        await walk(childAbs, childRel);
      } else if (entry.isFile()) {
        const fullRel = `${relDir}/${childRel}`;
        if (predicate(fullRel)) output.push(fullRel);
      }
    }
  }
  await walk(absDir, "");
  return output;
}

async function optionalFileDigest(filePath: string): Promise<string | null> {
  const bytes = await readFile(filePath).catch(() => null);
  return bytes ? sha256Buffer(bytes) : null;
}

async function commandPath(command: string): Promise<string | null> {
  const safeCommand = command.replace(/'/g, "'\\''");
  const result = await commandOutput("sh", ["-lc", `command -v '${safeCommand}'`]).catch(() => null);
  return result || null;
}

async function commandOutput(command: string, args: string[]): Promise<string | null> {
  try {
    const result = await execFileAsync(command, args, {
      timeout: 5000,
      maxBuffer: 1024 * 1024,
    });
    return result.stdout.trim() || null;
  } catch {
    return null;
  }
}

async function optionalPackageVersion(root: string, packageName: string): Promise<string> {
  const packageJson = await readFile(
    path.join(root, "node_modules", packageName, "package.json"),
    "utf8",
  ).catch(() => null);
  if (!packageJson) return "missing";
  return (JSON.parse(packageJson) as { version?: string }).version ?? "unknown";
}

function computeAllowlistedEnvDigest(): string {
  const env = {
    NODE_ENV: process.env.NODE_ENV ?? null,
    npm_config_user_agent: process.env.npm_config_user_agent ?? null,
  };
  return sha256(canonicalJson(env));
}

async function computeCodexRuntimeIdentity(): Promise<{
  executablePath: string | null;
  executableDigest: string | null;
  version: string | null;
  appServerDigest: string | null;
  appBundleDigest: string | null;
  appBundleBuildId: string | null;
}> {
  const executablePath = await commandPath("codex");
  const executableRealpath = executablePath
    ? await realpath(executablePath).catch(() => executablePath)
    : null;
  const appServerPath = "/Applications/Codex.app/Contents/Resources/app-server";
  const appBundlePath = "/Applications/Codex.app/Contents/Info.plist";
  return {
    executablePath: executableRealpath,
    executableDigest: executableRealpath ? await optionalFileDigest(executableRealpath) : null,
    version: executablePath ? await commandOutput(executablePath, ["--version"]) : null,
    appServerDigest: await optionalFileDigest(appServerPath),
    appBundleDigest: await optionalFileDigest(appBundlePath),
    appBundleBuildId: null,
  };
}
