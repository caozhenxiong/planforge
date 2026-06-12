import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  listWorkerThreadRegistryEntries,
  sealWorkerThreadRegistryEntry,
  writeWorkerThreadRegistryReserved,
  writeWorkerThreadRegistryStarted,
} from "../src/thread-registry.js";

describe("worker thread registry", () => {
  test("stores append-only visible child thread entries keyed by node and worker", async () => {
    const workspaceRoot = await mkdtemp(path.join(os.tmpdir(), "planforge-thread-registry-"));
    const workspaceId = `ws_registry_${Date.now()}`;

    await writeWorkerThreadRegistryReserved({
      workspaceId,
      workspaceRoot,
      runId: "run-1",
      nodeId: "implement",
      workerId: "implement-work",
      serviceName: "dynamic-blueprint:ws:run-1:implement:implement-work:worker",
    });
    await writeWorkerThreadRegistryStarted({
      workspaceId,
      workspaceRoot,
      runId: "run-1",
      nodeId: "implement",
      workerId: "implement-work",
      serviceName: "dynamic-blueprint:ws:run-1:implement:implement-work:worker",
      threadId: "thread-1",
      controlledTurnId: "turn-1",
    });
    await sealWorkerThreadRegistryEntry({
      workspaceId,
      workspaceRoot,
      runId: "run-1",
      nodeId: "implement",
      workerId: "implement-work",
      serviceName: "dynamic-blueprint:ws:run-1:implement:implement-work:worker",
      threadId: "thread-1",
      controlledTurnId: "turn-1",
      threadIdentityDigest: "sha256:identity",
      threadQuiescenceDigest: "sha256:quiescent",
      itemAuditDigest: "sha256:items",
    });

    const entries = await listWorkerThreadRegistryEntries(workspaceId, workspaceRoot);
    expect(entries).toHaveLength(1);
    expect(entries[0].nodeId).toBe("implement");
    expect(entries[0].status).toBe("terminal_sealed");
    expect(entries[0].threadIdentityDigest).toBe("sha256:identity");
  });
});
