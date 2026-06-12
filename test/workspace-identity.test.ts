import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import type { WorkflowPlan } from "../src/schema.js";
import {
  ensureWorkspaceIdentityForPreview,
  resolveStableWorkspaceRoot,
} from "../src/workspace-identity.js";

describe("workspace identity", () => {
  test("preview-created workspace marker records createdAt metadata", async () => {
    const root = await makeWorkspace();

    await withCodexHome(root, async () => {
      await ensureWorkspaceIdentityForPreview(root, makePlan());

      const marker = JSON.parse(
        await readFile(path.join(root, ".codex-workflows", "workspace.json"), "utf8"),
      );
      expect(marker.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    });
  });

  test("non-git root resolution discovers an existing nearest workspace marker", async () => {
    const root = await makeWorkspace();
    const subdir = path.join(root, "nested", "app");
    await mkdir(subdir, { recursive: true });

    await withCodexHome(root, async () => {
      await ensureWorkspaceIdentityForPreview(root, makePlan());

      await expect(resolveStableWorkspaceRoot(subdir)).resolves.toBe(await realpath(root));
    });
  });

  test("preview initialization rejects nested markers before creating a root marker", async () => {
    const root = await makeWorkspace();
    const srcRoot = path.join(root, "src");
    await mkdir(path.join(srcRoot, ".codex-workflows"), { recursive: true });
    await writeFile(
      path.join(srcRoot, ".codex-workflows", "workspace.json"),
      JSON.stringify({
        schemaVersion: "codex.dynamicBlueprint.workspace.v1",
        workspaceId: "ws_nested",
        workspaceRootRealpath: await realpath(srcRoot),
        approvalKeyId: "workspace:ws_nested",
        createdAt: "2026-06-02T00:00:00.000Z",
      }),
      "utf8",
    );

    await withCodexHome(root, async () => {
      await expect(ensureWorkspaceIdentityForPreview(root, makePlan())).rejects.toThrow(
        /workspace marker/i,
      );
      await expect(
        readFile(path.join(root, ".codex-workflows", "workspace.json"), "utf8"),
      ).rejects.toMatchObject({ code: "ENOENT" });
    });
  });
});

async function makeWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "codex-workspace-id-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await mkdir(path.join(root, "reports"), { recursive: true });
  await writeFile(path.join(root, "src", "source.ts"), "export const ok = true;\n");
  return root;
}

async function withCodexHome<T>(root: string, fn: () => Promise<T>): Promise<T> {
  const previous = process.env.CODEX_HOME;
  process.env.CODEX_HOME = path.join(root, ".codex-home");
  try {
    return await fn();
  } finally {
    if (previous === undefined) {
      delete process.env.CODEX_HOME;
    } else {
      process.env.CODEX_HOME = previous;
    }
  }
}

function makePlan(): WorkflowPlan {
  return {
    schemaVersion: "codex.dynamicBlueprint.v4",
    name: "workspace-identity-test",
    objective: "Coordinate work",
    execution: {
      approval: "plan-only",
      workerVisibility: "visible-codex-threads",
      agentLaunch: "codex-visible-thread",
    },
    limits: { maxWorkers: 2, maxConcurrency: 1 },
    nodes: [
      {
        id: "execute",
        title: "Execute",
        type: "implement",
        intent: "Implement work",
        dependsOn: [],
        agentCount: 1,
        workers: [
          {
            id: "implement-work",
            title: "Implement work",
            agent: "worker",
            prompt: "Implement.",
            context: ["src"],
            expectedOutput: "Changed files, created files, artifacts, and risks.",
          },
        ],
      },
    ],
  };
}
