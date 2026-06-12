import crypto from "node:crypto";
import { appendFile, mkdir, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

type WorkerThreadRegistryEntry = {
  schemaVersion: "codex.dynamicBlueprint.workerThreadRegistry.v1";
  workspaceId: string;
  workspaceRootDigest: string;
  runId: string;
  nodeId: string;
  workerId: string;
  serviceName: string;
  status: "reserved" | "started" | "terminal_sealed";
  threadId: string;
  controlledTurnId: string;
  workerIsolatedCwd?: string;
  appServerHomeRealpath?: string;
  appServerHomeBootstrapDigest?: string;
  appServerHomeContaminationPolicyDigest?: string;
  appServerHomeContaminationDigest?: string;
  threadIdentityDigest?: string;
  threadQuiescenceDigest?: string;
  itemAuditDigest?: string;
  recordedAt: string;
  registryEntryDigest: string;
};

export async function writeWorkerThreadRegistryStarted(input: {
  workspaceId: string;
  workspaceRoot: string;
  runId: string;
  nodeId: string;
  workerId: string;
  serviceName: string;
  threadId: string;
  controlledTurnId: string;
  workerIsolatedCwd?: string;
  appServerHomeRealpath?: string;
  appServerHomeBootstrapDigest?: string;
  appServerHomeContaminationPolicyDigest?: string;
  appServerHomeContaminationDigest?: string;
}): Promise<WorkerThreadRegistryEntry> {
  return await writeRegistryEntry({
    schemaVersion: "codex.dynamicBlueprint.workerThreadRegistry.v1",
    ...input,
    status: "started",
  });
}

export async function writeWorkerThreadRegistryReserved(input: {
  workspaceId: string;
  workspaceRoot: string;
  runId: string;
  nodeId: string;
  workerId: string;
  serviceName: string;
  workerIsolatedCwd?: string;
}): Promise<WorkerThreadRegistryEntry> {
  return await writeRegistryEntry({
    schemaVersion: "codex.dynamicBlueprint.workerThreadRegistry.v1",
    ...input,
    status: "reserved",
    threadId: "pending",
    controlledTurnId: "pending",
  });
}

export async function sealWorkerThreadRegistryEntry(input: {
  workspaceId: string;
  workspaceRoot: string;
  runId: string;
  nodeId: string;
  workerId: string;
  serviceName: string;
  threadId: string;
  controlledTurnId: string;
  workerIsolatedCwd?: string;
  appServerHomeRealpath?: string;
  appServerHomeBootstrapDigest?: string;
  appServerHomeContaminationPolicyDigest?: string;
  appServerHomeContaminationDigest?: string;
  threadIdentityDigest: string;
  threadQuiescenceDigest: string;
  itemAuditDigest?: string;
}): Promise<WorkerThreadRegistryEntry> {
  return await writeRegistryEntry({
    schemaVersion: "codex.dynamicBlueprint.workerThreadRegistry.v1",
    ...input,
    status: "terminal_sealed",
  });
}

export async function listWorkerThreadRegistryEntries(
  workspaceId: string,
  workspaceRoot: string,
): Promise<WorkerThreadRegistryEntry[]> {
  const file = registryLogPath({ workspaceId, workspaceRoot });
  const raw = await readFile(file, "utf8").catch((error: any) => {
    if (error?.code === "ENOENT") return "";
    throw error;
  });
  const latest = new Map<string, WorkerThreadRegistryEntry>();
  const lines = raw.split("\n").filter((line) => line.trim());
  for (const [index, line] of lines.entries()) {
    const parsed = JSON.parse(line);
    if (parsed?.schemaVersion !== "codex.dynamicBlueprint.workerThreadRegistry.v1") {
      throw new Error(`worker thread registry entry invalid at ${file}:${index + 1}`);
    }
    const { registryEntryDigest, ...payload } = parsed;
    if (registryEntryDigest !== digestRegistryPayload(payload)) {
      throw new Error(`worker thread registry digest mismatch at ${file}:${index + 1}`);
    }
    const entry = parsed as WorkerThreadRegistryEntry;
    latest.set(registryEntryKey(entry), entry);
  }
  return [...latest.values()].sort((a, b) => registryEntryKey(a).localeCompare(registryEntryKey(b)));
}

export function workspaceIdFromApprovalKeyId(approvalKeyId: string): string | null {
  const match = approvalKeyId.match(/^workspace:(.+)$/);
  return match?.[1] ?? null;
}

type RegistryWritePayload = Omit<
  WorkerThreadRegistryEntry,
  "recordedAt" | "registryEntryDigest" | "workspaceRootDigest"
> & {
  workspaceRoot: string;
};

async function writeRegistryEntry(
  payload: RegistryWritePayload,
): Promise<WorkerThreadRegistryEntry> {
  const { workspaceRoot, ...registryPayload } = payload;
  const entryPayload = {
    ...registryPayload,
    workspaceRootDigest: digestRegistryPayload({ workspaceRoot }),
    recordedAt: new Date().toISOString(),
  };
  const entry = {
    ...entryPayload,
    registryEntryDigest: digestRegistryPayload(entryPayload),
  };
  const file = registryLogPath(payload);
  await mkdir(path.dirname(file), { recursive: true });
  if (payload.status === "reserved") {
    await assertNoOpenEntryForReservation(payload);
  } else {
    await assertRegistryTransitionTarget(payload);
  }
  await appendFile(file, `${JSON.stringify(entry)}\n`, "utf8");
  return entry;
}

async function assertNoOpenEntryForReservation(payload: RegistryWritePayload): Promise<void> {
  const existing = await latestRegistryEntryFor(payload);
  if (existing && existing.status !== "terminal_sealed") {
    throw new Error(`worker thread registry entry is not sealed: ${existing.threadId}`);
  }
}

async function assertRegistryTransitionTarget(payload: RegistryWritePayload): Promise<void> {
  const existing = await latestRegistryEntryFor(payload);
  if (!existing) return;
  if (
    payload.status === "started" &&
    existing.status !== "reserved" &&
    existing.status !== "terminal_sealed"
  ) {
    throw new Error(`worker thread registry cannot start from ${existing.status}`);
  }
  if (payload.status === "terminal_sealed" && existing.status === "reserved") {
    throw new Error("worker thread registry cannot seal before start");
  }
}

async function latestRegistryEntryFor(input: {
  workspaceId: string;
  workspaceRoot: string;
  runId: string;
  nodeId: string;
  workerId: string;
}): Promise<WorkerThreadRegistryEntry | undefined> {
  const entries = await listWorkerThreadRegistryEntries(input.workspaceId, input.workspaceRoot);
  return entries.find((entry) =>
    entry.runId === input.runId &&
    entry.nodeId === input.nodeId &&
    entry.workerId === input.workerId
  );
}

function registryLogPath(input: {
  workspaceId: string;
  workspaceRoot: string;
}): string {
  return path.join(
    registryWorkspaceRoot(input.workspaceId, input.workspaceRoot),
    "events.jsonl",
  );
}

function registryWorkspaceRoot(workspaceId: string, workspaceRoot: string): string {
  return path.join(
    registryStorageRoot(),
    "thread-registry",
    safeSegment(workspaceId),
    safeSegment(shortHash(workspaceRoot)),
  );
}

function registryStorageRoot(): string {
  const codexHome = process.env.CODEX_HOME;
  if (codexHome) return path.join(codexHome, "dynamic-blueprint");
  return path.join(os.homedir(), ".codex", "dynamic-blueprint");
}

function registryEntryKey(input: {
  runId: string;
  nodeId: string;
  workerId: string;
}): string {
  return `${input.runId}\n${input.nodeId}\n${input.workerId}`;
}

function digestRegistryPayload(payload: unknown): string {
  return `sha256:${crypto.createHash("sha256").update(canonicalJson(payload)).digest("hex")}`;
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 120) || "blank";
}

function shortHash(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex").slice(0, 24);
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
