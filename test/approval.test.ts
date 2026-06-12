import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  computePlanDigest,
  computeRuntimeToolchainDigest,
  computeRuntimeVersion,
  createPreviewArtifact,
} from "../src/approval.js";
import type { WorkflowPlan } from "../src/schema.js";

const plan: WorkflowPlan = {
  schemaVersion: "codex.dynamicBlueprint.v4",
  name: "approval-test",
  objective: "Coordinate work",
  execution: {
    approval: "plan-only",
    workerVisibility: "visible-codex-threads",
    agentLaunch: "codex-visible-thread",
  },
  limits: { maxWorkers: 2, maxConcurrency: 1 },
  nodes: [
    {
      id: "inspect",
      title: "Inspect",
      type: "inspect",
      intent: "Inspect",
      dependsOn: [],
      agentCount: 1,
      workers: [
        {
          id: "inspect-repo",
          title: "Inspect repo",
          agent: "explorer",
          prompt: "Inspect.",
          context: ["src"],
          expectedOutput: "Inventory.",
        },
      ],
    },
    {
      id: "implement",
      title: "Implement",
      type: "implement",
      intent: "Implement",
      dependsOn: ["inspect"],
      agentCount: 1,
      workers: [
        {
          id: "implement-work",
          title: "Implement work",
          agent: "worker",
          prompt: "Implement.",
          context: ["src", "test"],
          expectedOutput: "Changed files, created files, artifacts, and risks.",
        },
      ],
    },
  ],
};

describe("preview artifacts", () => {
  test("plan digest is canonical and independent of object key insertion order", () => {
    const digestA = computePlanDigest(plan);
    const digestB = computePlanDigest({
      objective: plan.objective,
      name: plan.name,
      schemaVersion: plan.schemaVersion,
      nodes: plan.nodes,
      limits: plan.limits,
      execution: plan.execution,
    });

    expect(digestA).toMatch(/^sha256:/);
    expect(digestA).toBe(digestB);
  });

  test("preview artifact binds plan, workspace, runtime, and preview text without target identity", () => {
    const preview = createPreviewArtifact({
      plan,
      runId: "run-1",
      runDirRealpath: "/repo/.codex-workflows/runs/run-1",
      planPathRealpath: "/repo/.codex-workflows/runs/run-1/plan.yaml",
      previewPathRealpath: "/repo/.codex-workflows/runs/run-1/preview.json",
      visualPreviewPathRealpath: "/repo/.codex-workflows/runs/run-1/preview.html",
      workspaceDigest: "sha256:workspace",
      runtimeImplementationDigest: "sha256:runtime",
      runtimeToolchainDigest: "sha256:toolchain",
      runtimeVersion: "runtime-v1",
      approvalKeyId: "workspace:ws_approval",
      cwd: "/repo",
      workspaceId: "ws_approval",
    });

    expect(preview.schemaVersion).toBe("codex.dynamicBlueprint.preview.v4");
    expect(preview.planDigest).toBe(computePlanDigest(plan));
    expect(preview.workspaceId).toBe("ws_approval");
    expect(preview.visualPreviewPathRealpath).toBe("/repo/.codex-workflows/runs/run-1/preview.html");
    expect(preview.previewTextDigest).toMatch(/^sha256:/);
    expect(preview).not.toHaveProperty("targetFileRel");
    expect(preview).not.toHaveProperty("compiledExecutionDigest");
  });

  test("runtime version is derived from the runtime root instead of a placeholder", async () => {
    const runtimeVersion = await computeRuntimeVersion(process.cwd());

    expect(runtimeVersion).toMatch(/^runtime:/);
    expect(runtimeVersion).not.toBe("codex-dynamic-blueprint-dev");
    expect(runtimeVersion).toContain("package=");
    expect(runtimeVersion).toContain("node=");
    expect(runtimeVersion).toContain("codex=");
    expect(runtimeVersion).toContain("appServer=");
    expect(runtimeVersion).toContain("schema=codex.dynamicBlueprint.preview.v4");
    expect(runtimeVersion).toContain("tsx=");
    expect(runtimeVersion).toContain("typescript=");
    expect(runtimeVersion).toContain("packageLock=");
    expect(runtimeVersion).toContain("npm=");
    expect(runtimeVersion).toContain("env=");
  });

  test("runtime toolchain digest binds installed runtime package bytes", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "planforge-runtime-"));
    try {
      await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "runtime-a" }), "utf8");
      await writeFile(path.join(root, "package-lock.json"), "lock-a", "utf8");
      await mkdir(path.join(root, "src"), { recursive: true });
      await writeFile(path.join(root, "src", "schema.ts"), "export const a = 1;\n", "utf8");
      const digestA = await computeRuntimeToolchainDigest(root);
      await writeFile(path.join(root, "package-lock.json"), "lock-b", "utf8");
      const digestB = await computeRuntimeToolchainDigest(root);

      expect(digestA).toMatch(/^sha256:/);
      expect(digestA).not.toBe(digestB);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
