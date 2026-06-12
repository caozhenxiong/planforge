import type { PreviewArtifact } from "./approval.js";
import type { WorkflowNode, WorkflowPlan } from "./schema.js";

type WorkflowPreviewInput = {
  plan: WorkflowPlan;
  preview: PreviewArtifact;
};

type PositionedNode = {
  node: WorkflowNode;
  level: number;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
};

const nodeTypeAccent: Record<string, string> = {
  research: "#2563eb",
  inspect: "#0f766e",
  design: "#7c3aed",
  implement: "#b45309",
  review: "#be123c",
  verify: "#047857",
  synthesize: "#475569",
};

export function buildWorkflowPreviewHtml(input: WorkflowPreviewInput): string {
  const layout = layoutNodes(input.plan);
  const waves = buildExecutionWaves(layout);
  const svg = buildDagSvg(layout);
  return [
    "<!doctype html>",
    '<html lang="en" data-ui-lang="en" data-planforge-preview="codex.dynamicBlueprint.v4">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(input.plan.name)} - PlanForge Workflow Preview</title>`,
    "<style>",
    css(),
    "</style>",
    "</head>",
    "<body>",
    '<main class="shell">',
    `<header class="topbar">`,
    `<div>`,
    `<div class="header-line">`,
    `<p class="eyebrow" data-i18n="previewTitle">PlanForge Workflow Preview</p>`,
    `<div class="language-switch" aria-label="Language selection" data-i18n-aria-label="languageSelection">`,
    `<span data-i18n="languageLabel">Language</span>`,
    `<button type="button" data-lang-choice="en" aria-pressed="true">EN</button>`,
    `<button type="button" data-lang-choice="zh" aria-pressed="false">中文</button>`,
    `</div>`,
    `</div>`,
    `<h1>${escapeHtml(input.plan.name)}</h1>`,
    `<p class="objective">${escapeHtml(input.plan.objective)}</p>`,
    `</div>`,
    `<dl class="meta-grid" aria-label="Preview metadata" data-i18n-aria-label="previewMetadata">`,
    metaItem("Run", input.preview.runId, "metaRun"),
    metaItem("Workspace", input.preview.workspaceId, "metaWorkspace"),
    metaItem("Schema", input.plan.schemaVersion, "metaSchema"),
    metaItem("Approval", input.plan.execution.approval, "metaApproval"),
    `</dl>`,
    `</header>`,
    `<section class="summary" aria-label="Workflow summary" data-i18n-aria-label="workflowSummary">`,
    metric("Nodes", String(input.plan.nodes.length), "metricNodes"),
    metric("Workers", String(totalWorkers(input.plan)), "metricWorkers"),
    metric("Max concurrency", String(input.plan.limits.maxConcurrency), "metricMaxConcurrency"),
    metric("Execution waves", String(waves.length), "metricExecutionWaves"),
    `</section>`,
    `<section class="diagram-section" aria-labelledby="diagram-title">`,
    `<div class="section-head">`,
    `<h2 id="diagram-title" data-i18n="diagramTitle">DAG</h2>`,
    `<p data-i18n="diagramDescription">Dependencies flow downward. Nodes in the same wave are placed in one horizontal row.</p>`,
    `</div>`,
    `<div class="diagram-scroll">${svg}</div>`,
    `</section>`,
    `<section class="waves" aria-labelledby="waves-title">`,
    `<div class="section-head">`,
    `<h2 id="waves-title" data-i18n="wavesTitle">Execution Waves</h2>`,
    `<p data-i18n="wavesDescription">Worker count is calculated from the node slots shown in the approved plan.</p>`,
    `</div>`,
    waves.map((wave) => waveBlock(wave, input.plan.limits.maxConcurrency)).join("\n"),
    `</section>`,
    `<section class="nodes" aria-labelledby="nodes-title">`,
    `<div class="section-head">`,
    `<h2 id="nodes-title" data-i18n="nodesTitle">Node Details</h2>`,
    `<p data-i18n="nodesDescription">Each worker slot remains visible when the main session launches children.</p>`,
    `</div>`,
    input.plan.nodes.map(nodeBlock).join("\n"),
    `</section>`,
    `<footer class="footer">`,
    `<span><span data-i18n="planDigestLabel">Plan digest</span>: ${escapeHtml(input.preview.planDigest)}</span>`,
    `<span><span data-i18n="previewJsonLabel">Preview JSON</span>: ${escapeHtml(input.preview.previewPathRealpath)}</span>`,
    `</footer>`,
    "</main>",
    `<script data-planforge-language>`,
    languageScript(),
    `</script>`,
    "</body>",
    "</html>",
  ].join("\n");
}

function layoutNodes(plan: WorkflowPlan): PositionedNode[] {
  const levels = computeLevels(plan);
  const byLevel = new Map<number, WorkflowNode[]>();
  for (const node of plan.nodes) {
    const level = levels.get(node.id) ?? 0;
    const bucket = byLevel.get(level) ?? [];
    bucket.push(node);
    byLevel.set(level, bucket);
  }
  const width = 270;
  const height = 124;
  const xGap = 130;
  const yGap = 60;
  const margin = 36;
  return plan.nodes.map((node) => {
    const level = levels.get(node.id) ?? 0;
    const bucket = byLevel.get(level) ?? [];
    const index = bucket.findIndex((item) => item.id === node.id);
    return {
      node,
      level,
      index,
      x: margin + Math.max(index, 0) * (width + xGap),
      y: margin + level * (height + yGap),
      width,
      height,
    };
  });
}

function computeLevels(plan: WorkflowPlan): Map<string, number> {
  const levels = new Map<string, number>();
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  function visit(node: WorkflowNode): number {
    const cached = levels.get(node.id);
    if (cached !== undefined) return cached;
    const level = node.dependsOn.length
      ? Math.max(...node.dependsOn.map((id) => visit(byId.get(id) ?? node))) + 1
      : 0;
    levels.set(node.id, level);
    return level;
  }
  for (const node of plan.nodes) visit(node);
  return levels;
}

function buildExecutionWaves(layout: PositionedNode[]): Array<{
  index: number;
  nodes: WorkflowNode[];
  workerCount: number;
}> {
  const nodesByLevel = new Map<number, WorkflowNode[]>();
  for (const item of layout) {
    const bucket = nodesByLevel.get(item.level) ?? [];
    bucket.push(item.node);
    nodesByLevel.set(item.level, bucket);
  }
  return [...nodesByLevel.entries()]
    .sort(([a], [b]) => a - b)
    .map(([level, nodes]) => ({
      index: level + 1,
      nodes,
      workerCount: nodes.reduce((sum, node) => sum + node.workers.length, 0),
    }));
}

function buildDagSvg(layout: PositionedNode[]): string {
  const byId = new Map(layout.map((item) => [item.node.id, item]));
  const maxX = Math.max(...layout.map((item) => item.x + item.width), 640) + 36;
  const maxY = Math.max(...layout.map((item) => item.y + item.height), 360) + 36;
  const edges = layout.flatMap((target) =>
    target.node.dependsOn.map((depId) => {
      const source = byId.get(depId);
      if (!source) return "";
      const x1 = source.x + source.width / 2;
      const y1 = source.y + source.height;
      const x2 = target.x + target.width / 2;
      const y2 = target.y;
      const mid = Math.max(30, (y2 - y1) / 2);
      return `<path class="edge" d="M ${x1} ${y1} C ${x1} ${y1 + mid}, ${x2} ${y2 - mid}, ${x2} ${y2}" marker-end="url(#arrow)" />`;
    }),
  );
  const nodes = layout.map((item) => {
    const accent = nodeTypeAccent[item.node.type] ?? "#475569";
    return [
      `<g class="dag-node" transform="translate(${item.x} ${item.y})">`,
      `<rect width="${item.width}" height="${item.height}" rx="8" ry="8" style="--accent:${accent}" />`,
      `<text class="node-type" x="18" y="28">${escapeSvgText(item.node.type)}</text>`,
      `<text class="node-title" x="18" y="56">${escapeSvgText(truncate(item.node.title, 28))}</text>`,
      `<text class="node-id" x="18" y="82">${escapeSvgText(item.node.id)}</text>`,
      `<text class="node-workers" x="18" y="106" data-i18n-worker-count="${item.node.workers.length}">${workerCountText(item.node.workers.length)}</text>`,
      `</g>`,
    ].join("\n");
  });
  return [
    `<svg role="img" aria-label="PlanForge workflow DAG" data-i18n-aria-label="diagramAria" viewBox="0 0 ${maxX} ${maxY}" width="${maxX}" height="${maxY}">`,
    `<defs><marker id="arrow" markerWidth="10" markerHeight="10" refX="9" refY="3" orient="auto" markerUnits="strokeWidth"><path d="M0,0 L0,6 L9,3 z" fill="#64748b" /></marker></defs>`,
    `<rect class="canvas" width="${maxX}" height="${maxY}" />`,
    ...edges,
    ...nodes,
    `</svg>`,
  ].join("\n");
}

function nodeBlock(node: WorkflowNode): string {
  return [
    `<article class="node-detail">`,
    `<header>`,
    `<span class="node-chip">${escapeHtml(node.type)}</span>`,
    `<div>`,
    `<h3>${escapeHtml(node.title)}</h3>`,
    `<p>${escapeHtml(node.intent)}</p>`,
    `</div>`,
    `</header>`,
    `<p class="dependency-line"><span data-i18n="dependsOnLabel">dependsOn</span>: ${dependsOnHtml(node)}</p>`,
    `<dl class="node-meta">`,
    metaItem("Node ID", node.id, "nodeIdLabel"),
    metaItem("dependsOn", node.dependsOn.length ? node.dependsOn.join(", ") : "none", "dependsOnLabel", node.dependsOn.length ? undefined : "none"),
    metaItem("agentCount", String(node.agentCount), "agentCountLabel"),
    `</dl>`,
    reviewGateBlock(node),
    `<div class="workers">`,
    node.workers.map(workerBlock).join("\n"),
    `</div>`,
    `</article>`,
  ].join("\n");
}

function workerBlock(worker: WorkflowNode["workers"][number]): string {
  return [
    `<section class="worker">`,
    `<h4>${escapeHtml(worker.title)} <span>${escapeHtml(worker.agent)}</span></h4>`,
    `<p><strong><span data-i18n="workerIdLabel">ID</span>:</strong> ${escapeHtml(worker.id)}</p>`,
    `<p><strong><span data-i18n="contextLabel">Context</span>:</strong> ${contextHtml(worker.context)}</p>`,
    `<p><strong><span data-i18n="expectedLabel">Expected</span>:</strong> ${escapeHtml(worker.expectedOutput)}</p>`,
    `<pre>${escapeHtml(worker.prompt)}</pre>`,
    `</section>`,
  ].join("\n");
}

function reviewGateBlock(node: WorkflowNode): string {
  if (!node.reviewGate) return "";
  return [
    `<section class="review-gate">`,
    `<h4 data-i18n="reviewGateTitle">Review Gate</h4>`,
    `<dl class="node-meta">`,
    metaItem("Mode", "Until pass", "reviewGateModeLabel", "untilPass"),
    metaItem("Max iterations", String(node.reviewGate.maxIterations), "maxIterationsLabel"),
    metaItem("Pass criteria", node.reviewGate.passCriteria, "passCriteriaLabel"),
    metaItem("On max iterations", node.reviewGate.onMaxIterations, "onMaxIterationsLabel"),
    `</dl>`,
    `<h5 data-i18n="reworkWorkersLabel">Rework workers</h5>`,
    `<div class="workers">`,
    node.reviewGate.rework.workers.map(workerBlock).join("\n"),
    `</div>`,
    `</section>`,
  ].join("\n");
}

function waveBlock(wave: { index: number; nodes: WorkflowNode[]; workerCount: number }, maxConcurrency: number): string {
  const batches = Math.max(1, Math.ceil(wave.workerCount / maxConcurrency));
  return [
    `<article class="wave">`,
    `<h3 data-i18n-wave-title="${wave.index}">Wave ${wave.index}</h3>`,
    `<p data-i18n-wave-summary data-workers="${wave.workerCount}" data-nodes="${wave.nodes.length}" data-batches="${batches}" data-max-concurrency="${maxConcurrency}">${waveSummaryText(wave.workerCount, wave.nodes.length, batches, maxConcurrency)}</p>`,
    `<ul>${wave.nodes.map((node) => `<li>${escapeHtml(node.id)} <span>${escapeHtml(node.type)}</span></li>`).join("")}</ul>`,
    `</article>`,
  ].join("\n");
}

function totalWorkers(plan: WorkflowPlan): number {
  return plan.nodes.reduce(
    (sum, node) => sum + node.workers.length + (node.reviewGate?.rework.workers.length ?? 0),
    0,
  );
}

function metric(label: string, value: string, labelI18n?: string): string {
  const labelAttrs = labelI18n ? ` data-i18n="${labelI18n}"` : "";
  return `<div class="metric"><span${labelAttrs}>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong></div>`;
}

function metaItem(label: string, value: string, labelI18n?: string, valueI18n?: string): string {
  const labelAttrs = labelI18n ? ` data-i18n="${labelI18n}"` : "";
  const valueAttrs = valueI18n ? ` data-i18n="${valueI18n}"` : "";
  return `<div><dt${labelAttrs}>${escapeHtml(label)}</dt><dd${valueAttrs}>${escapeHtml(value)}</dd></div>`;
}

function dependsOnHtml(node: WorkflowNode): string {
  return node.dependsOn.length ? escapeHtml(node.dependsOn.join(", ")) : `<span data-i18n="none">none</span>`;
}

function contextHtml(context: string[]): string {
  return context.length ? escapeHtml(context.join(", ")) : `<span data-i18n="none">none</span>`;
}

function workerCountText(count: number): string {
  return `${count} worker${count === 1 ? "" : "s"}`;
}

function waveSummaryText(workers: number, nodes: number, batches: number, maxConcurrency: number): string {
  return `${workerCountText(workers)} across ${nodes} node${nodes === 1 ? "" : "s"}; ${batches} batch${batches === 1 ? "" : "es"} at maxConcurrency ${maxConcurrency}.`;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeSvgText(value: string): string {
  return escapeHtml(value);
}

function truncate(value: string, maxLength: number): string {
  return value.length > maxLength ? `${value.slice(0, maxLength - 1)}...` : value;
}

function languageScript(): string {
  return [
    "(() => {",
    "  const messages = {",
    "    en: {",
    '      previewTitle: "PlanForge Workflow Preview",',
    '      languageLabel: "Language",',
    '      languageSelection: "Language selection",',
    '      previewMetadata: "Preview metadata",',
    '      workflowSummary: "Workflow summary",',
    '      metaRun: "Run",',
    '      metaWorkspace: "Workspace",',
    '      metaSchema: "Schema",',
    '      metaApproval: "Approval",',
    '      metricNodes: "Nodes",',
    '      metricWorkers: "Workers",',
    '      metricMaxConcurrency: "Max concurrency",',
    '      metricExecutionWaves: "Execution waves",',
    '      diagramTitle: "DAG",',
    '      diagramDescription: "Dependencies flow downward. Nodes in the same wave are placed in one horizontal row.",',
    '      diagramAria: "PlanForge workflow DAG",',
    '      wavesTitle: "Execution Waves",',
    '      wavesDescription: "Worker count is calculated from the node slots shown in the approved plan.",',
    '      nodesTitle: "Node Details",',
    '      nodesDescription: "Each worker slot remains visible when the main session launches children.",',
    '      dependsOnLabel: "dependsOn",',
    '      nodeIdLabel: "Node ID",',
    '      agentCountLabel: "agentCount",',
    '      workerIdLabel: "ID",',
    '      contextLabel: "Context",',
    '      expectedLabel: "Expected",',
    '      reviewGateTitle: "Review Gate",',
    '      reviewGateModeLabel: "Mode",',
    '      maxIterationsLabel: "Max iterations",',
    '      passCriteriaLabel: "Pass criteria",',
    '      onMaxIterationsLabel: "On max iterations",',
    '      reworkWorkersLabel: "Rework workers",',
    '      untilPass: "Until pass",',
    '      planDigestLabel: "Plan digest",',
    '      previewJsonLabel: "Preview JSON",',
    '      none: "none",',
    "    },",
    "    zh: {",
    '      previewTitle: "PlanForge 工作流预览",',
    '      languageLabel: "语言",',
    '      languageSelection: "语言选择",',
    '      previewMetadata: "预览元数据",',
    '      workflowSummary: "工作流概览",',
    '      metaRun: "运行",',
    '      metaWorkspace: "工作区",',
    '      metaSchema: "协议",',
    '      metaApproval: "审批",',
    '      metricNodes: "节点数",',
    '      metricWorkers: "Worker 数",',
    '      metricMaxConcurrency: "最大并发",',
    '      metricExecutionWaves: "执行批次",',
    '      diagramTitle: "流程图",',
    '      diagramDescription: "依赖关系从上往下流动。同一批可并行节点会横向排在同一排。",',
    '      diagramAria: "PlanForge 工作流流程图",',
    '      wavesTitle: "执行批次",',
    '      wavesDescription: "Worker 数根据已审批计划中的节点 slot 计算。",',
    '      nodesTitle: "节点详情",',
    '      nodesDescription: "主会话启动子 agent 后，每个 worker slot 都保持可见。",',
    '      dependsOnLabel: "依赖",',
    '      nodeIdLabel: "节点 ID",',
    '      agentCountLabel: "Agent 数",',
    '      workerIdLabel: "ID",',
    '      contextLabel: "上下文",',
    '      expectedLabel: "预期产出",',
    '      reviewGateTitle: "审查门禁",',
    '      reviewGateModeLabel: "模式",',
    '      maxIterationsLabel: "最大轮次",',
    '      passCriteriaLabel: "通过标准",',
    '      onMaxIterationsLabel: "达到最大轮次后",',
    '      reworkWorkersLabel: "返工 worker",',
    '      untilPass: "直到通过",',
    '      planDigestLabel: "计划摘要",',
    '      previewJsonLabel: "预览 JSON",',
    '      none: "无",',
    "    },",
    "  };",
    '  const planName = document.querySelector("h1")?.textContent || "PlanForge";',
    "  function t(lang, key) {",
    "    return messages[lang]?.[key] || messages.en[key] || key;",
    "  }",
    "  function formatWorkers(lang, count) {",
    '    return lang === "zh" ? `${count} 个 worker` : `${count} worker${count === 1 ? "" : "s"}`;',
    "  }",
    "  function formatWaveSummary(lang, workers, nodes, batches, maxConcurrency) {",
    '    if (lang === "zh") {',
    '      return `${workers} 个 worker，覆盖 ${nodes} 个节点；按 maxConcurrency ${maxConcurrency} 需要 ${batches} 批。`;',
    "    }",
    '    return `${formatWorkers(lang, workers)} across ${nodes} node${nodes === 1 ? "" : "s"}; ${batches} batch${batches === 1 ? "" : "es"} at maxConcurrency ${maxConcurrency}.`;',
    "  }",
    "  function pickInitialLanguage() {",
    "    try {",
    '      const saved = localStorage.getItem("planforge.preview.language");',
    '      if (saved === "en" || saved === "zh") return saved;',
    "    } catch {}",
    '    return navigator.language && navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";',
    "  }",
    "  function renderLanguage(lang) {",
    '    const selected = lang === "zh" ? "zh" : "en";',
    '    document.documentElement.lang = selected === "zh" ? "zh-Hans" : "en";',
    "    document.documentElement.dataset.uiLang = selected;",
    '    document.title = `${planName} - ${t(selected, "previewTitle")}`;',
    '    document.querySelectorAll("[data-i18n]").forEach((node) => {',
    '      const key = node.getAttribute("data-i18n");',
    "      if (key) node.textContent = t(selected, key);",
    "    });",
    '    document.querySelectorAll("[data-i18n-aria-label]").forEach((node) => {',
    '      const key = node.getAttribute("data-i18n-aria-label");',
    '      if (key) node.setAttribute("aria-label", t(selected, key));',
    "    });",
    '    document.querySelectorAll("[data-i18n-worker-count]").forEach((node) => {',
    '      const count = Number(node.getAttribute("data-i18n-worker-count") || "0");',
    "      node.textContent = formatWorkers(selected, count);",
    "    });",
    '    document.querySelectorAll("[data-i18n-wave-title]").forEach((node) => {',
    '      const index = Number(node.getAttribute("data-i18n-wave-title") || "0");',
    '      node.textContent = selected === "zh" ? `第 ${index} 批` : `Wave ${index}`;',
    "    });",
    '    document.querySelectorAll("[data-i18n-wave-summary]").forEach((node) => {',
    '      const workers = Number(node.getAttribute("data-workers") || "0");',
    '      const nodes = Number(node.getAttribute("data-nodes") || "0");',
    '      const batches = Number(node.getAttribute("data-batches") || "0");',
    '      const maxConcurrency = Number(node.getAttribute("data-max-concurrency") || "0");',
    "      node.textContent = formatWaveSummary(selected, workers, nodes, batches, maxConcurrency);",
    "    });",
    '    document.querySelectorAll("[data-lang-choice]").forEach((button) => {',
    '      const active = button.getAttribute("data-lang-choice") === selected;',
    '      button.setAttribute("aria-pressed", String(active));',
    "    });",
    "    try {",
    '      localStorage.setItem("planforge.preview.language", selected);',
    "    } catch {}",
    "  }",
    '  document.querySelectorAll("[data-lang-choice]").forEach((button) => {',
    '    button.addEventListener("click", () => renderLanguage(button.getAttribute("data-lang-choice")));',
    "  });",
    "  renderLanguage(pickInitialLanguage());",
    "})();",
  ].join("\n");
}

function css(): string {
  return `
:root {
  color-scheme: light;
  font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  background: #f8fafc;
  color: #0f172a;
}
* { box-sizing: border-box; }
body { margin: 0; background: #f8fafc; }
.shell { min-height: 100vh; padding: 28px; }
.topbar {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(320px, 0.7fr);
  gap: 24px;
  align-items: start;
  border-bottom: 1px solid #cbd5e1;
  padding-bottom: 22px;
}
.header-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 8px;
}
.eyebrow { margin: 0 0 8px; color: #0f766e; font-size: 12px; font-weight: 800; letter-spacing: 0; text-transform: uppercase; }
.header-line .eyebrow { margin-bottom: 0; }
.language-switch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
  padding: 3px;
  color: #64748b;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.language-switch span { padding: 0 6px; }
.language-switch button {
  appearance: none;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #334155;
  cursor: pointer;
  font: inherit;
  padding: 5px 8px;
}
.language-switch button[aria-pressed="true"] {
  background: #0f766e;
  color: #ffffff;
}
h1 { margin: 0; font-size: clamp(28px, 4vw, 44px); line-height: 1.08; letter-spacing: 0; }
.objective { max-width: 820px; margin: 12px 0 0; color: #475569; font-size: 16px; line-height: 1.55; }
.meta-grid, .node-meta {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
}
.meta-grid div, .node-meta div, .metric {
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
  padding: 12px;
}
dt, .metric span { display: block; color: #64748b; font-size: 12px; font-weight: 700; }
dd, .metric strong { display: block; margin: 4px 0 0; color: #0f172a; font-size: 14px; overflow-wrap: anywhere; }
.summary {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
  margin: 22px 0;
}
.metric strong { font-size: 28px; line-height: 1; }
.diagram-section, .waves, .nodes { margin-top: 24px; }
.section-head { display: flex; justify-content: space-between; align-items: end; gap: 20px; margin-bottom: 12px; }
.section-head h2 { margin: 0; font-size: 20px; }
.section-head p { max-width: 680px; margin: 0; color: #64748b; line-height: 1.45; }
.diagram-scroll {
  overflow: auto;
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
}
svg { display: block; min-width: 720px; }
.canvas { fill: #ffffff; }
.edge { fill: none; stroke: #64748b; stroke-width: 2; }
.dag-node rect { fill: #f8fafc; stroke: var(--accent); stroke-width: 2; }
.node-type { fill: var(--accent); font-size: 12px; font-weight: 800; text-transform: uppercase; }
.node-title { fill: #0f172a; font-size: 18px; font-weight: 800; }
.node-id, .node-workers { fill: #475569; font-size: 13px; }
.waves {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 12px;
}
.waves .section-head { grid-column: 1 / -1; }
.wave, .node-detail {
  border: 1px solid #cbd5e1;
  border-radius: 8px;
  background: #ffffff;
  padding: 16px;
}
.wave h3, .node-detail h3, .worker h4, .review-gate h4, .review-gate h5 { margin: 0; }
.wave p, .node-detail p, .worker p { color: #475569; line-height: 1.45; }
.wave ul { list-style: none; margin: 12px 0 0; padding: 0; display: grid; gap: 8px; }
.wave li { display: flex; justify-content: space-between; gap: 12px; padding: 8px 10px; background: #f8fafc; border-radius: 6px; }
.node-detail { margin-bottom: 14px; }
.node-detail > header { display: flex; gap: 12px; align-items: start; margin-bottom: 14px; }
.dependency-line { margin: 0 0 12px; font-weight: 700; color: #334155; }
.node-chip { flex: 0 0 auto; border-radius: 999px; background: #e0f2fe; color: #075985; padding: 6px 10px; font-size: 12px; font-weight: 800; }
.review-gate {
  border: 1px solid #fecdd3;
  border-radius: 8px;
  background: #fff7f8;
  margin-top: 14px;
  padding: 12px;
}
.review-gate h4 { color: #be123c; font-size: 14px; text-transform: uppercase; }
.review-gate h5 { color: #334155; font-size: 13px; margin-top: 12px; }
.workers { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin-top: 14px; }
.worker { border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; background: #fbfdff; }
.worker h4 { display: flex; justify-content: space-between; gap: 10px; }
.worker h4 span { color: #0f766e; font-size: 12px; text-transform: uppercase; }
pre { white-space: pre-wrap; overflow-wrap: anywhere; border-radius: 8px; background: #0f172a; color: #e2e8f0; padding: 12px; font-size: 12px; line-height: 1.5; }
.footer { display: flex; flex-wrap: wrap; gap: 12px; color: #64748b; border-top: 1px solid #cbd5e1; margin-top: 28px; padding-top: 16px; font-size: 12px; overflow-wrap: anywhere; }
@media (max-width: 760px) {
  .shell { padding: 16px; }
  .topbar, .summary, .meta-grid, .node-meta { grid-template-columns: 1fr; }
  .header-line { align-items: flex-start; flex-direction: column; }
  .section-head { display: block; }
  .section-head p { margin-top: 6px; }
}
`;
}
