import { execFile } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import YAML from "yaml";
import { describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);

describe("blueprint list surface", () => {
  test("lists preview-ready runs without ack or journal state", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "planforge-list-"));
    const runDir = path.join(root, ".codex-workflows", "runs", "run-1");
    await mkdir(runDir, { recursive: true });
    await writeFile(
      path.join(runDir, "plan.yaml"),
      YAML.stringify({
        schemaVersion: "codex.dynamicBlueprint.v4",
        name: "listed-plan",
        objective: "List me",
        execution: {
          approval: "plan-only",
          workerVisibility: "visible-codex-threads",
          agentLaunch: "codex-visible-thread",
        },
        limits: { maxWorkers: 1, maxConcurrency: 1 },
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
                context: [],
                expectedOutput: "Inventory.",
              },
            ],
          },
        ],
      }),
      "utf8",
    );
    await writeFile(
      path.join(runDir, "preview.json"),
      JSON.stringify(
        {
          schemaVersion: "codex.dynamicBlueprint.preview.v4",
          runId: "run-1",
          planPathRealpath: path.join(runDir, "plan.yaml"),
          previewPathRealpath: path.join(runDir, "preview.json"),
          previewTextDigest: "sha256:preview",
        },
        null,
        2,
      ),
      "utf8",
    );

    const listed = await runCli(["list", "--cwd", root]);
    expect(listed.stdout).toContain("run:run-1");
    expect(listed.stdout).toContain("status:preview_ready");
    expect(listed.stdout).toContain("plan:");
    expect(listed.stdout).toContain("preview:");
    expect(listed.stdout).not.toContain("journal:");
    expect(listed.stdout).not.toContain("ack:");
    expect(listed.stdout).not.toContain("target:");
  });
});

async function runCli(args: string[]) {
  const cwdIndex = args.indexOf("--cwd");
  const workspaceRoot = cwdIndex >= 0 ? args[cwdIndex + 1] : process.cwd();
  const repoRoot = await realpath(process.cwd());
  return await execFileAsync("npx", ["tsx", "src/cli.ts", ...args], {
    cwd: repoRoot,
    env: { ...process.env, CODEX_HOME: path.join(workspaceRoot, ".codex-home") },
    maxBuffer: 1024 * 1024,
    timeout: 10000,
  }).catch((error: any) => {
    error.stdout = String(error.stdout ?? "");
    error.stderr = String(error.stderr ?? "");
    throw error;
  });
}
