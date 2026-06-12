import { describe, expect, test } from "vitest";
import { buildWorkflowPreviewHtml } from "../src/visual-preview.js";
import type { PreviewArtifact } from "../src/approval.js";
import type { WorkflowPlan } from "../src/schema.js";

const plan: WorkflowPlan = {
  schemaVersion: "codex.dynamicBlueprint.v4",
  name: "visual-test",
  objective: "Render a visible workflow preview",
  execution: {
    approval: "plan-only",
    workerVisibility: "visible-codex-threads",
    agentLaunch: "codex-visible-thread",
  },
  limits: { maxWorkers: 6, maxConcurrency: 2 },
  nodes: [
    {
      id: "inspect",
      title: "Inspect Inputs",
      type: "inspect",
      intent: "Collect source evidence",
      dependsOn: [],
      agentCount: 2,
      workers: [
        {
          id: "inspect-code",
          title: "Inspect Code",
          agent: "explorer",
          prompt: "Inspect relevant source files.",
          context: ["src"],
          expectedOutput: "Evidence summary.",
        },
        {
          id: "inspect-tests",
          title: "Inspect Tests",
          agent: "explorer",
          prompt: "Inspect relevant tests.",
          context: ["test"],
          expectedOutput: "Test coverage summary.",
        },
      ],
    },
    {
      id: "implement",
      title: "Implement <danger>",
      type: "implement",
      intent: "Make the change safely",
      dependsOn: ["inspect", "research-docs"],
      agentCount: 1,
      workers: [
        {
          id: "implement-work",
          title: "Implement Work",
          agent: "worker",
          prompt: "Implement without adding <script>alert(1)</script>.",
          context: ["src", "test"],
          expectedOutput: "Changed files, created files, artifacts, and risks.",
        },
      ],
    },
    {
      id: "research-docs",
      title: "Research Docs",
      type: "research",
      intent: "Review documentation requirements in parallel with inspection",
      dependsOn: [],
      agentCount: 1,
      workers: [
        {
          id: "research-docs",
          title: "Research Docs",
          agent: "explorer",
          prompt: "Research relevant docs.",
          context: ["README.md"],
          expectedOutput: "Documentation evidence summary.",
        },
      ],
    },
    {
      id: "review",
      title: "Review",
      type: "review",
      intent: "Check the implementation",
      dependsOn: ["implement"],
      agentCount: 1,
      workers: [
        {
          id: "review-work",
          title: "Review Work",
          agent: "reviewer",
          prompt: "Review the result.",
          context: ["src", "test"],
          expectedOutput: "Findings and risks.",
        },
      ],
      reviewGate: {
        mode: "until-pass",
        maxIterations: 3,
        passCriteria: "No blocking chess rule, regression, or LLM contract issues remain.",
        onMaxIterations: "blocked",
        rework: {
          agentCount: 1,
          workers: [
            {
              id: "fix-review",
              title: "Fix Review Findings",
              agent: "worker",
              prompt: "Fix required review findings.",
              context: ["src", "test"],
              expectedOutput: "Fix summary with changed files and risks.",
            },
          ],
        },
      },
    },
  ],
};

const preview: PreviewArtifact = {
  schemaVersion: "codex.dynamicBlueprint.preview.v4",
  workspaceId: "ws_visual",
  runId: "run-visual",
  runDirRealpath: "/repo/.codex-workflows/runs/run-visual",
  planPathRealpath: "/repo/.codex-workflows/runs/run-visual/plan.yaml",
  previewPathRealpath: "/repo/.codex-workflows/runs/run-visual/preview.json",
  visualPreviewPathRealpath: "/repo/.codex-workflows/runs/run-visual/preview.html",
  planDigest: "sha256:plan",
  workspaceDigest: "sha256:workspace",
  runtimeContractVersion: "codex.dynamicBlueprint.runtime.v4",
  runtimeVersion: "runtime:test",
  runtimeImplementationDigest: "sha256:runtime",
  runtimeToolchainDigest: "sha256:toolchain",
  approvalKeyId: "workspace:ws_visual",
  cwd: "/repo",
  previewTextDigest: "sha256:text",
};

describe("workflow visual preview", () => {
  test("renders a standalone DAG HTML preview with nodes, workers, waves, and safe escaping", () => {
    const html = buildWorkflowPreviewHtml({ plan, preview });

    expect(html).toContain("<!doctype html>");
    expect(html).toContain('data-planforge-preview="codex.dynamicBlueprint.v4"');
    expect(html).toContain("PlanForge Workflow Preview");
    expect(html).toContain('data-lang-choice="en"');
    expect(html).toContain('data-lang-choice="zh"');
    expect(html).toContain("PlanForge 工作流预览");
    expect(html).toContain("依赖关系从上往下流动");
    expect(html).toContain("renderLanguage");
    expect(html).toContain("<svg");
    expect(html).toContain("inspect-code");
    expect(html).toContain("research-docs");
    expect(html).toContain("implement-work");
    expect(html).toContain("Wave 1");
    expect(html).toContain("Wave 2");
    expect(html).toContain("Max concurrency");
    expect(html).toContain("2 batches");
    expect(html).toContain("Review Gate");
    expect(html).toContain("Until pass");
    expect(html).toContain("Max iterations");
    expect(html).toContain("No blocking chess rule");
    expect(html).toContain("fix-review");
    expect(html).toContain("审查门禁");
    expect(html).toContain("直到通过");
    expect(html).toContain('<span data-i18n="dependsOnLabel">dependsOn</span>: inspect, research-docs');
    expect(nodeTransform(html, "inspect")).toBe("translate(36 36)");
    expect(nodeTransform(html, "research-docs")).toBe("translate(436 36)");
    expect(nodeTransform(html, "implement")).toBe("translate(36 220)");
    expect(html).toContain("Implement &lt;danger&gt;");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert");
    expect(html).not.toContain("https://");
    expect(html).not.toContain("http://");
  });
});

function nodeTransform(html: string, nodeId: string): string | null {
  for (const match of html.matchAll(/<g class="dag-node" transform="([^"]+)">([\s\S]*?)<\/g>/g)) {
    if (match[2].includes(`>${nodeId}</text>`)) return match[1];
  }
  return null;
}
