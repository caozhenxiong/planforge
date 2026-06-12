import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);

async function makeWorkspace(): Promise<{ root: string; planPath: string; runDir: string }> {
  const root = await mkdtemp(path.join(os.tmpdir(), "planforge-cli-"));
  await mkdir(path.join(root, "src"), { recursive: true });
  await writeFile(path.join(root, "src", "auth.ts"), "export const ok = true;\n");
  const plan = {
    schemaVersion: "codex.dynamicBlueprint.v4",
    name: "cli-test",
    objective: "Coordinate implementation",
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
        intent: "Inspect repo",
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
        intent: "Implement naturally in Codex workspace",
        dependsOn: ["inspect"],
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
  const planPath = path.join(root, "seed-plan.yaml");
  const runDir = path.join(root, ".codex-workflows", "runs", "run-1");
  await writeFile(planPath, YAML.stringify(plan), "utf8");
  return { root, planPath, runDir };
}

async function runCli(args: string[], cwd: string) {
  const repoRoot = await realpath(process.cwd());
  return await execFileAsync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: repoRoot,
    env: { ...process.env, CODEX_HOME: path.join(cwd, ".codex-home") },
    maxBuffer: 1024 * 1024,
    timeout: 10000,
  }).catch((error: any) => {
    error.stdout = String(error.stdout ?? "");
    error.stderr = String(error.stderr ?? "");
    throw error;
  });
}

describe("CLI orchestration preview surface", () => {
  test("preview writes a v4 preview artifact next to copied plan", async () => {
    const workspace = await makeWorkspace();

    const result = await runCli(
      ["preview", "--plan", workspace.planPath, "--cwd", workspace.root, "--out", workspace.runDir],
      workspace.root,
    );

    const preview = JSON.parse(await readFile(path.join(workspace.runDir, "preview.json"), "utf8"));
    const visualPreview = await readFile(path.join(workspace.runDir, "preview.html"), "utf8");
    const copiedPlan = await readFile(path.join(workspace.runDir, "plan.yaml"), "utf8");
    expect(result.stdout).toContain("Preview written to:");
    expect(result.stdout).toContain("Visual preview written to:");
    expect(result.stdout).toContain("Visual preview URL:");
    expect(preview.runId).toBe("run-1");
    expect(preview.schemaVersion).toBe("codex.dynamicBlueprint.preview.v4");
    expect(preview.visualPreviewPathRealpath).toBe(path.join(workspace.runDir, "preview.html"));
    expect(preview.planDigest).toMatch(/^sha256:/);
    expect(preview.workspaceDigest).toMatch(/^sha256:/);
    expect(preview.runtimeImplementationDigest).toMatch(/^sha256:/);
    expect(preview.runtimeToolchainDigest).toMatch(/^sha256:/);
    expect(preview.runtimeVersion).toMatch(/^runtime:/);
    expect(preview).not.toHaveProperty("targetFileRel");
    expect(preview).not.toHaveProperty("compiledExecutionDigest");
    expect(JSON.stringify(preview)).not.toContain("staged-apply");
    expect(JSON.stringify(preview)).not.toContain("mayWrite");
    expect(copiedPlan).toContain("codex.dynamicBlueprint.v4");
    expect(visualPreview).toContain("PlanForge Workflow Preview");
    expect(visualPreview).toContain("cli-test");
    expect(visualPreview).toContain("inspect-repo");
    expect(visualPreview).toContain("<svg");
    const marker = JSON.parse(
      await readFile(path.join(workspace.root, ".codex-workflows", "workspace.json"), "utf8"),
    );
    expect(marker.workspaceId).toMatch(/^ws_/);
    expect(marker.approvalKeyId).toBe(preview.approvalKeyId);
    const secretPath = path.join(
      workspace.root,
      ".codex-home",
      "dynamic-blueprint",
      "secrets",
      `${marker.workspaceId}.key`,
    );
    expect((await stat(secretPath)).mode & 0o777).toBe(0o600);
  });

  test("preview from a repository subdirectory binds identity to the stable workspace root", async () => {
    const workspace = await makeWorkspace();
    await mkdir(path.join(workspace.root, ".git"), { recursive: true });
    const subdir = path.join(workspace.root, "nested", "app");
    await mkdir(subdir, { recursive: true });

    await runCli(
      ["preview", "--plan", workspace.planPath, "--cwd", subdir, "--out", workspace.runDir],
      workspace.root,
    );

    const rootRealpath = await realpath(workspace.root);
    const preview = JSON.parse(await readFile(path.join(workspace.runDir, "preview.json"), "utf8"));
    expect(preview.cwd).toBe(rootRealpath);
    const marker = JSON.parse(
      await readFile(path.join(workspace.root, ".codex-workflows", "workspace.json"), "utf8"),
    );
    expect(marker.workspaceRootRealpath).toBe(rootRealpath);
    await expect(
      readFile(path.join(subdir, ".codex-workflows", "workspace.json"), "utf8"),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });

  test("approve and run commands are removed instead of kept as fallback", async () => {
    const workspace = await makeWorkspace();

    await expect(runCli(["approve", "--preview", "preview.json"], workspace.root)).rejects.toMatchObject({
      stderr: expect.stringMatching(/Usage: cli\.ts <plan\|preview\|list>/),
    });
    await expect(runCli(["run", "--preview", "preview.json"], workspace.root)).rejects.toMatchObject({
      stderr: expect.stringMatching(/Usage: cli\.ts <plan\|preview\|list>/),
    });
  });

  test("list summarizes local v4 runs without journal ack state", async () => {
    const workspace = await makeWorkspace();
    await runCli(
      ["preview", "--plan", workspace.planPath, "--cwd", workspace.root, "--out", workspace.runDir],
      workspace.root,
    );

    const result = await runCli(["list", "--cwd", workspace.root], workspace.root);

    expect(result.stdout).toContain("run:run-1");
    expect(result.stdout).toContain("plan:");
    expect(result.stdout).toContain("preview:");
    expect(result.stdout).toContain("visual:");
    expect(result.stdout).toContain("status:preview_ready");
    expect(result.stdout).not.toContain("journal:");
    expect(result.stdout).not.toContain("ack:");
    expect(result.stdout).not.toContain("target:");
  });
});
