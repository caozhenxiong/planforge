import crypto from "node:crypto";
import { execFile } from "node:child_process";
import type { Stats } from "node:fs";
import {
  chmod,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readlink,
  readdir,
  realpath,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const isolationSchemaVersion = "codex.dynamicBlueprint.isolation.v1" as const;
const isolationPolicyVersion = "R35" as const;
const execFileAsync = promisify(execFile);

const isolationRootName = "codex-dynamic-blueprint";
const allowedAmbientEnv = new Set([
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "LOGNAME",
  "PATH",
  "SHELL",
  "TEMP",
  "TERM",
  "TMP",
  "TMPDIR",
  "USER",
]);
const mutableAppServerHomeEntries = new Set([
  "cache",
  "history",
  "logs",
  "pid",
  "runtime",
  "thread-db",
  "threads",
  "wal",
]);
const credentialBootstrapAppServerHomeEntries = new Set(["auth.json"]);
const forbiddenAppServerHomeEntries = new Set([
  ".env",
  ".mcp",
  "config.toml",
  "mcp.json",
  "plugins",
  "secrets",
]);

export type AppServerHomeEvidence = {
  appServerHomeRealpath: string;
  appServerHomeMode: "0700";
  appServerHomeBootstrapDigest: string;
  appServerHomeContaminationPolicyDigest: string;
  appServerHomeContaminationDigest: string;
  sanitizedEnvAllowlistDigest: string;
  codexExecutableDigest: string | null;
};

type AppServerHomeScanPhase =
  | "preview"
  | "planner"
  | "worker_start"
  | "worker_terminal";

export function buildAppServerHome(input: {
  workspaceId: string;
  runId: string;
  purpose: "planner" | "orchestrator";
}): string {
  return path.join(
    os.tmpdir(),
    isolationRootName,
    "app-server-home",
    safeSegment(input.workspaceId),
    safeSegment(input.runId),
    input.purpose,
  );
}

export async function prepareAppServerHome(
  home: string,
  input: {
    workspaceId?: string;
    runId?: string;
    scanPhase?: AppServerHomeScanPhase;
    sourceCodexHome?: string;
    requireAuth?: boolean;
  } = {},
): Promise<AppServerHomeEvidence> {
  await mkdir(home, { recursive: true, mode: 0o700 });
  await chmod(home, 0o700);
  const appServerHomeRealpath = await realpath(home);
  const stat = await lstat(appServerHomeRealpath);
  if (!stat.isDirectory()) {
    throw new Error("app-server home must be a directory");
  }
  if ((stat.mode & 0o777) !== 0o700) {
    throw new Error("app-server home must be owner-only 0700");
  }
  if (input.requireAuth || input.sourceCodexHome) {
    await bootstrapCodexAuthJson({
      appServerHomeRealpath,
      sourceCodexHome: input.sourceCodexHome,
      requireAuth: input.requireAuth === true,
    });
  }
  const sanitizedEnvAllowlistDigest = computeSanitizedEnvAllowlistDigest();
  const codexExecutableDigest = await computeCodexExecutableDigest();
  const bootstrapDigest = appServerHomeBootstrapDigest({
    appServerHomeRealpath,
    appServerHomeMode: "0700",
    sanitizedEnvAllowlistDigest,
    codexExecutableDigest,
  });
  const contaminationPolicyDigest = appServerHomeContaminationPolicyDigest();
  const contamination = await scanAppServerHome(appServerHomeRealpath, {
    workspaceId: input.workspaceId ?? workspaceIdFromAppServerHome(appServerHomeRealpath),
    runId: input.runId ?? runIdFromAppServerHome(appServerHomeRealpath),
    scanPhase: input.scanPhase ?? "worker_start",
    appServerHomeBootstrapDigest: bootstrapDigest,
    appServerHomeContaminationPolicyDigest: contaminationPolicyDigest,
  });
  if (contamination.rejected.length) {
    throw new Error(`app-server home contamination rejected: ${contamination.rejected.join(",")}`);
  }
  return {
    appServerHomeRealpath,
    appServerHomeMode: "0700",
    appServerHomeBootstrapDigest: bootstrapDigest,
    appServerHomeContaminationPolicyDigest: contaminationPolicyDigest,
    appServerHomeContaminationDigest: sha256(canonicalJson(contamination)),
    sanitizedEnvAllowlistDigest,
    codexExecutableDigest,
  };
}

export function buildAppServerEnv(
  sourceEnv: NodeJS.ProcessEnv,
  appServerHome: string,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of Object.keys(sourceEnv).sort()) {
    if (allowedAmbientEnv.has(key) || key.startsWith("LC_")) {
      env[key] = sourceEnv[key];
    }
  }
  env.CODEX_HOME = appServerHome;
  return env;
}

export function computeSanitizedEnvAllowlistDigest(): string {
  return sha256(
    canonicalJson({
      schemaVersion: isolationSchemaVersion,
      policyVersion: isolationPolicyVersion,
      allowedAmbientEnv: [...allowedAmbientEnv].sort(),
      allowLcPrefix: true,
      forcedEnv: ["CODEX_HOME"],
      deniedEnvFamilies: ["ANTHROPIC_API_KEY", "AWS_", "GITHUB_TOKEN", "HOME", "OPENAI_API_KEY"],
    }),
  );
}

export function appServerHomeBootstrapDigest(input: {
  appServerHomeRealpath?: string;
  appServerHomeMode?: "0700";
  sanitizedEnvAllowlistDigest?: string;
  codexExecutableDigest?: string | null;
} = {}): string {
  return sha256(
    canonicalJson({
      schemaVersion: isolationSchemaVersion,
      policyVersion: isolationPolicyVersion,
      type: "app-server-home-bootstrap",
      appServerHomeRealpath: input.appServerHomeRealpath ?? "runtime-provided",
      ownerOnlyMode: input.appServerHomeMode ?? "0700",
      codexExecutableDigest: input.codexExecutableDigest ?? "runtime-bound",
      sanitizedEnvAllowlistDigest:
        input.sanitizedEnvAllowlistDigest ?? computeSanitizedEnvAllowlistDigest(),
      forbiddenPathAbsence: [...forbiddenAppServerHomeEntries].sort(),
      allowedCredentialBootstrap: [...credentialBootstrapAppServerHomeEntries].sort(),
      excludedMutableState: [
        "cache",
        "history",
        "logs",
        "pid",
        "runtime",
        "thread-db",
        "threads",
        "wal",
      ],
    }),
  );
}

export function appServerHomeContaminationPolicyDigest(): string {
  return sha256(
    canonicalJson({
      schemaVersion: isolationSchemaVersion,
      policyVersion: isolationPolicyVersion,
      scannerVersion: "1",
      type: "app-server-home-contamination-policy",
      pathNormalization: "realpath-posix",
      scanPhases: [
        "preview",
        "planner",
        "worker_start",
        "worker_terminal",
      ],
      unknownEntryPolicy: "reject",
      forbiddenConfigFamilies: [
        ...[...forbiddenAppServerHomeEntries].sort(),
        "mcp",
        "plugin",
        "memory",
        "connector-credentials",
        "workspace-secret",
      ],
      unexpectedExecutablePolicy: "reject",
      unexpectedConfigFilePolicy: "reject",
      symlinkPolicy: "record-and-reject-unless-mutable-state-allowlisted",
      hardlinkPolicy: "reject-unknown-nlink",
      deviceFifoSocketPolicy: "reject",
      writableByGroupOrWorldPolicy: "reject",
      nonRunnerCreatedFilePolicy: "reject",
      runnerCreatedMarkerPolicy: "optional-v1",
      hashAlgorithm: "sha256",
      allowedFileTypes: ["directory", "file", "symlink"],
      allowedMutableTopLevelEntries: [...mutableAppServerHomeEntries].sort(),
      allowedCredentialBootstrapEntries: [
        ...credentialBootstrapAppServerHomeEntries,
      ].sort(),
      credentialBootstrapRules: {
        source: "user-codex-home-auth-json",
        fileType: "regular-file",
        owner: "current-user",
        mode: "0600",
        nlink: 1,
        contentExcludedFromStableBootstrapDigest: true,
      },
      findingFields: [
        "path",
        "realpath",
        "entry",
        "classification",
        "fileType",
        "mode",
        "uid",
        "gid",
        "nlink",
        "owner",
        "sha256",
        "linkTarget",
        "reason",
        "policyRuleId",
      ],
      mutableStateExcludedFromStableIdentity: true,
    }),
  );
}

async function scanAppServerHome(home: string, input: {
  workspaceId: string;
  runId: string;
  scanPhase: AppServerHomeScanPhase;
  appServerHomeBootstrapDigest: string;
  appServerHomeContaminationPolicyDigest: string;
}): Promise<{
  schemaVersion: typeof isolationSchemaVersion;
  policyVersion: typeof isolationPolicyVersion;
  scannerVersion: "1";
  workspaceId: string;
  runId: string;
  appServerHomeRealpath: string;
  appServerHomeBootstrapDigest: string;
  appServerHomeContaminationPolicyDigest: string;
  scanPhase: AppServerHomeScanPhase;
  scanStatus: "clean" | "rejected";
  findings: Array<Record<string, unknown>>;
  rejected: string[];
}> {
  const findings: Array<Record<string, unknown>> = [];
  const rejected: string[] = [];
  for (const entry of await readdir(home)) {
    const abs = path.join(home, entry);
    const stat = await lstat(abs);
    const fileType = stat.isDirectory()
      ? "directory"
      : stat.isFile()
        ? "file"
        : stat.isSymbolicLink()
          ? "symlink"
          : "other";
    const finding: Record<string, unknown> = {
      path: abs,
      realpath: await realpath(abs).catch(() => null),
      entry,
      fileType,
      mode: `0${(stat.mode & 0o777).toString(8)}`,
      uid: stat.uid,
      gid: stat.gid,
      nlink: stat.nlink,
      owner: stat.uid === process.getuid?.() ? "current-user" : "other-user",
    };
    if (stat.isFile()) {
      finding.sha256 = sha256Buffer(await readFile(abs));
    }
    if (stat.isSymbolicLink()) {
      finding.linkTarget = await readlink(abs);
    }
    if (mutableAppServerHomeEntries.has(entry)) {
      findings.push({
        ...finding,
        classification: "accepted-mutable",
        reason: "allowed mutable app-server state",
        policyRuleId: "mutable-state-allowlist",
      });
      continue;
    }
    if (credentialBootstrapAppServerHomeEntries.has(entry)) {
      const rejection = credentialBootstrapRejection(stat);
      if (rejection) {
        findings.push({
          ...finding,
          classification: "forbidden-credential-bootstrap",
          reason: rejection,
          policyRuleId: "credential-bootstrap-owner-only",
        });
        rejected.push(`credential:${entry}`);
        continue;
      }
      findings.push({
        ...finding,
        classification: "accepted-credential-bootstrap",
        reason: "owner-only Codex auth bootstrap",
        policyRuleId: "credential-bootstrap-allowlist",
      });
      continue;
    }
    if (forbiddenAppServerHomeEntries.has(entry)) {
      findings.push({
        ...finding,
        classification: "forbidden",
        reason: "forbidden app-server config or secret entry",
        policyRuleId: "forbidden-config-family",
      });
      rejected.push(`forbidden:${entry}`);
      continue;
    }
    findings.push({
      ...finding,
      classification: "unknown",
      reason: "entry is not runner-created mutable state",
      policyRuleId: "unknown-entry-policy",
    });
    rejected.push(`unknown:${entry}`);
  }
  return {
    schemaVersion: isolationSchemaVersion,
    policyVersion: isolationPolicyVersion,
    scannerVersion: "1",
    workspaceId: input.workspaceId,
    runId: input.runId,
    appServerHomeRealpath: home,
    appServerHomeBootstrapDigest: input.appServerHomeBootstrapDigest,
    appServerHomeContaminationPolicyDigest:
      input.appServerHomeContaminationPolicyDigest,
    scanPhase: input.scanPhase,
    scanStatus: rejected.length ? "rejected" : "clean",
    findings: findings.sort((a, b) => String(a.entry).localeCompare(String(b.entry))),
    rejected: rejected.sort(),
  };
}

async function bootstrapCodexAuthJson(input: {
  appServerHomeRealpath: string;
  sourceCodexHome?: string;
  requireAuth: boolean;
}): Promise<void> {
  const sourceCodexHome = path.resolve(
    input.sourceCodexHome ??
      process.env.CODEX_HOME ??
      path.join(os.homedir(), ".codex"),
  );
  const sourceAuthPath = path.join(sourceCodexHome, "auth.json");
  let sourceStat: Stats;
  try {
    sourceStat = await lstat(sourceAuthPath);
  } catch (error: any) {
    if (error?.code === "ENOENT" && !input.requireAuth) return;
    throw new Error(`isolated app-server auth bootstrap requires ${sourceAuthPath}`);
  }
  const sourceRejection = credentialBootstrapRejection(sourceStat);
  if (sourceRejection) {
    throw new Error(`source Codex auth.json is not safe to bootstrap: ${sourceRejection}`);
  }

  const targetAuthPath = path.join(input.appServerHomeRealpath, "auth.json");
  await copyFile(sourceAuthPath, targetAuthPath);
  await chmod(targetAuthPath, 0o600);
  const targetRejection = credentialBootstrapRejection(await lstat(targetAuthPath));
  if (targetRejection) {
    throw new Error(`isolated app-server auth.json bootstrap failed: ${targetRejection}`);
  }
}

function credentialBootstrapRejection(stat: Stats): string | null {
  if (!stat.isFile()) return "auth.json must be a regular file";
  if (stat.nlink !== 1) return "auth.json hardlinks are not allowed";
  if ((stat.mode & 0o777) !== 0o600) {
    return "auth.json must be owner-only 0600";
  }
  if (stat.uid !== process.getuid?.()) {
    return "auth.json must be owned by the current user";
  }
  return null;
}

async function computeCodexExecutableDigest(): Promise<string | null> {
  const executable = await commandPath("codex");
  if (!executable) return null;
  try {
    return sha256Buffer(await readFile(executable));
  } catch {
    return sha256(executable);
  }
}

async function commandPath(command: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("/bin/sh", ["-lc", `command -v ${command}`], {
      timeout: 2000,
      maxBuffer: 1024 * 1024,
    });
    const found = String(stdout).trim();
    return found ? await realpath(found).catch(() => found) : null;
  } catch {
    return null;
  }
}

export function isolationConfigDigest(input: {
  workerIsolatedCwdPolicy?: unknown;
  workspaceId?: string;
  runId?: string;
  appServerHomeRealpath?: string;
  appServerHomeBootstrapDigest?: string;
  appServerHomeContaminationPolicyDigest?: string;
  requestedSandboxPolicyDigest?: string;
  noToolItemAuditPolicyDigest?: string;
  threadPolicyDigest?: string;
  turnPolicyDigest?: string;
  runtimeVersion?: string;
  sanitizedEnvAllowlistDigest?: string;
  codexExecutableDigest?: string | null;
} = {}): string {
  return sha256(
    canonicalJson({
      schemaVersion: isolationSchemaVersion,
      policyVersion: isolationPolicyVersion,
      workspaceId: input.workspaceId ?? "runtime-provided",
      runId: input.runId ?? "runtime-provided",
      appServerHomeRealpath: input.appServerHomeRealpath ?? "runtime-provided",
      appServerHomeBootstrapDigest:
        input.appServerHomeBootstrapDigest ?? appServerHomeBootstrapDigest(),
      appServerHomeContaminationPolicyDigest:
        input.appServerHomeContaminationPolicyDigest ??
        appServerHomeContaminationPolicyDigest(),
      requestedSandboxPolicyDigest: input.requestedSandboxPolicyDigest ?? "runtime-provided",
      noToolItemAuditPolicyDigest: input.noToolItemAuditPolicyDigest ?? "runtime-provided",
      threadPolicyDigest: input.threadPolicyDigest ?? "runtime-provided",
      turnPolicyDigest: input.turnPolicyDigest ?? "runtime-provided",
      runtimeVersion: input.runtimeVersion ?? "runtime-bound",
      sanitizedEnvAllowlistDigest:
        input.sanitizedEnvAllowlistDigest ?? computeSanitizedEnvAllowlistDigest(),
      codexExecutableDigest: input.codexExecutableDigest ?? "runtime-bound",
      workerIsolatedCwdPolicy: input.workerIsolatedCwdPolicy,
    }),
  );
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "blank";
}

function workspaceIdFromAppServerHome(home: string): string {
  const parts = home.split(path.sep).filter(Boolean);
  const index = parts.lastIndexOf("app-server-home");
  return index >= 0 && parts[index + 1] ? parts[index + 1] : "runtime-provided";
}

function runIdFromAppServerHome(home: string): string {
  const parts = home.split(path.sep).filter(Boolean);
  const index = parts.lastIndexOf("app-server-home");
  return index >= 0 && parts[index + 2] ? parts[index + 2] : "runtime-provided";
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
