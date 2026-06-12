# PlanForge

PlanForge 是一个面向 Codex Desktop 的本地插件，用于把复杂任务拆成可审批、可观测、可复用的动态 DAG 蓝图。它的核心原则是：先生成完整预览，等待用户明确审批，再由主会话启动可见的 Codex 子 agent 或 thread 执行。

PlanForge 适合需要多角色协作、分阶段验证、审查返工循环或长任务拆解的场景。它不是后台任务系统，也不是固定的 `explore -> execute -> verify` 模板；它负责把执行结构显式化，让用户在真正开工前看到完整 DAG、每个 worker slot、上下文建议和预期产出。

## 核心能力

- **审批优先：** `@planforge` 接到新任务后，必须先生成 `plan.yaml`、`preview.json` 和 `preview.html`，不能直接分析项目或启动执行。
- **动态 DAG：** 主会话根据任务规模生成 `codex.dynamicBlueprint.v4` 计划，支持任意合法节点顺序和依赖关系。
- **可见执行：** 审批后由主会话启动可见 Codex 子 agent 或 Codex thread，并立即回报 thread id。
- **有界并发：** 最多 16 个节点、16 个总 worker slot、单节点 16 个 worker slot，最大并发 8。
- **Review Gate：** `review` 节点可以声明 `reviewGate`，用有上限的 `until-pass` 循环表达“审查未通过就返工再审查”。
- **离线可视化：** `preview.html` 是审批面的一部分，展示 DAG、执行 wave、worker slot、依赖、并发和 review gate 信息。
- **插件 smoke：** `blueprint:list -- --plugin-smoke` 可以检查 Codex app-server 看到的插件、skill 和缓存状态是否一致。

## 隐私与安全

PlanForge 是本地插件，仓库只应该保存源代码、skill、测试和可复用文档。以下内容不应提交到 Git：

- `node_modules/`
- `.codex-workflows/`
- `.env`、`.env.*`、`.npmrc`
- 本地运行生成的 `preview.html`、`preview.json` 和临时 `plan.yaml`
- 系统缓存、日志、coverage、`.DS_Store`
- API key、token、cookie、私有仓库地址、真实客户数据或个人本机目录

本仓库的 `.gitignore` 已排除这些常见本地文件。README 中的命令使用 `<workspace-root>`、`<plan-path>` 等占位符，避免把维护者的本机路径写入公开文档。

PlanForge 运行时可能会在工作区写入 `.codex-workflows/workspace.json`，并在 `$CODEX_HOME/dynamic-blueprint/secrets/` 下保存本地审批密钥。这些文件用于本机预览与审批绑定，不属于公开源码。提交前可以运行：

```bash
rg -n "/Users/|/home/|token|secret|password|api[_-]?key|Bearer |ghp_|github_pat|sk-" \
  --glob '!node_modules/**' \
  --glob '!.codex-workflows/**'
```

命中结果需要逐项判断：测试里的假 token、假路径可以保留；真实凭据、真实私有路径和本地运行产物必须移除。

## 工作流

PlanForge 的默认执行路径是 Codex-native orchestration：

1. 主会话根据用户目标生成 `codex.dynamicBlueprint.v4` 计划。
2. 插件 CLI 校验计划并生成审批预览。
3. 主会话打开 `preview.html`，让用户查看完整 DAG。
4. 用户明确审批完整计划和所有 worker slot。
5. 主会话初始化 Codex 原生 task/status 面板。
6. 主会话按 DAG 依赖启动可见子 agent 或 thread。
7. 每个子 agent/thread 在 Codex 工作区权限范围内完成任务。
8. 如节点声明 `reviewGate`，主会话执行 bounded review -> rework -> review 循环。
9. 主会话汇总结果、变更文件、产物和残余风险。

PlanForge 不限制文件数量、目标目录或写入 worker。环境边界由 Codex 工作区权限控制；PlanForge 负责流程、状态和结果追踪。Worker prompt 可以由主会话根据节点目标动态生成轻量角色或人设说明，但这些说明必须来自目标、节点意图、上下文建议和交付物要求。

## 安装

### 环境要求

- Node.js 20 或更高版本
- npm
- Codex Desktop 本地插件环境

### 安装依赖

```bash
npm install
```

### 注册本地插件

```bash
bash scripts/install-local-plugin.sh
```

安装脚本会：

- 把当前插件目录注册到个人插件 marketplace；
- 清理旧的 `codex-workflow-plugin` 链接；
- 清理 PlanForge 的旧插件缓存；
- 通过 Codex app-server 安装插件。

如果只想验证脚本行为，不希望触发 app-server 安装，可以使用：

```bash
PLANFORGE_SKIP_APP_SERVER_INSTALL=1 bash scripts/install-local-plugin.sh
```

## 使用方式

### 在 Codex 中创建蓝图

在 Codex 中使用 `@planforge` 触发新任务：

```text
@planforge 帮我把这个模块的重构计划拆成可审批的执行 DAG
```

插件入口必须先生成并展示完整预览。看到 `preview.html` 和所有 worker slot 后，用户需要明确批准，主会话才能开始执行。

### 预览已有计划

```bash
npm run blueprint:preview -- --plan "<plan-path>" --cwd "<workspace-root>"
```

该命令会在 run 目录写入：

- `plan.yaml`
- `preview.json`
- `preview.html`

### 让本地 planner 生成计划

```bash
npm run blueprint:plan -- --objective "<objective>" --cwd "<workspace-root>"
```

一般情况下，主会话可以手写符合 schema 的计划，然后调用 `blueprint:preview` 校验和生成预览。只有在明确需要插件 runtime 生成 DAG 时，才使用 `blueprint:plan`。

### 列出本地运行记录

```bash
npm run blueprint:list -- --cwd "<workspace-root>"
```

### 插件 smoke 检查

```bash
npm run blueprint:list -- --cwd "<workspace-root>" --plugin-smoke
```

该命令会通过 Codex app-server 检查插件安装来源、manifest、skill 文件和缓存摘要是否一致。若插件行为异常，优先重新执行本地安装脚本并再次 smoke。

## Plan Schema

当前 schema 版本为 `codex.dynamicBlueprint.v4`。最小结构如下：

```yaml
schemaVersion: codex.dynamicBlueprint.v4
name: example-plan
objective: Describe the task objective.
execution:
  approval: plan-only
  workerVisibility: visible-codex-threads
  agentLaunch: codex-visible-thread
limits:
  maxWorkers: 4
  maxConcurrency: 2
nodes:
  - id: inspect
    title: Inspect target area
    type: inspect
    intent: Understand the relevant files and constraints.
    dependsOn: []
    agentCount: 1
    workers:
      - id: inspect-code
        title: Inspect code
        agent: explorer
        prompt: Inspect the target area and report key files, risks, and unknowns.
        context:
          - src
          - test
        expectedOutput: Key files, constraints, risks, and open questions.
```

### 节点类型

支持的节点类型：

- `research`
- `inspect`
- `design`
- `implement`
- `review`
- `verify`
- `synthesize`

支持的 worker agent：

- `explorer`
- `worker`
- `reviewer`
- `synthesizer`

### 规模约束

- 最多 16 个节点。
- 总 worker slot 最多 16，包括 `reviewGate.rework.workers`。
- 单个节点最多 16 个 worker slot。
- 最大并发最多 8。
- `agentCount` 必须等于 `workers.length`。
- `limits.maxConcurrency` 不能超过实际 worker 数。

这些数字是上限，不是目标。小任务应保持小 DAG；只有存在真实独立工作面时才增加节点、worker 和并发。

## Review Gate

`reviewGate` 用于表达 bounded until-pass 审查循环，但不会让 DAG 变成有环图。循环被封装在一个 `review` 节点内部，并且必须在审批预览里完整展示。

示例：

```yaml
nodes:
  - id: implement
    title: Implement change
    type: implement
    intent: Make the requested code change.
    dependsOn: []
    agentCount: 1
    workers:
      - id: implement-change
        title: Implement change
        agent: worker
        prompt: Implement the requested change and report modified files.
        context:
          - src
          - test
        expectedOutput: Changed files, tests run, and residual risks.

  - id: review
    title: Review implementation
    type: review
    intent: Review the implementation and require fixes when needed.
    dependsOn:
      - implement
    agentCount: 1
    workers:
      - id: review-change
        title: Review change
        agent: reviewer
        prompt: Review the implementation. Return reviewDecision.outcome.
        context:
          - src
          - test
        expectedOutput: Review decision with findings and required changes.
    reviewGate:
      mode: until-pass
      maxIterations: 3
      passCriteria: No blocking correctness, regression, or contract issues remain.
      onMaxIterations: blocked
      rework:
        agentCount: 1
        workers:
          - id: fix-review-findings
            title: Fix review findings
            agent: worker
            prompt: Fix required review findings and report changed files.
            context:
              - src
              - test
            expectedOutput: Fix summary, tests run, and residual risks.
```

执行语义：

- 所有 reviewer 返回 `reviewDecision.outcome: pass` 时，该 review 节点完成。
- 任一 reviewer 返回 `blocked` 时，该节点阻塞。
- 任一 reviewer 返回 `needs_changes` 且未达到 `maxIterations` 时，主会话启动已审批的 rework worker，再进入下一轮 review。
- 达到 `maxIterations` 后仍未通过时，该节点阻塞；不能隐式新增轮次或 worker。

## 开发

常用命令：

```bash
npm run typecheck
npm test
npm ls tsx --omit=dev
```

更严格的本地检查可以按需运行：

```bash
npx tsc --noEmit --noUnusedLocals --noUnusedParameters --pretty false
npx -y ts-prune
npx -y knip --reporter compact
```

修改 skill、manifest 或安装脚本后，建议重新安装并 smoke：

```bash
bash scripts/install-local-plugin.sh
npm run blueprint:list -- --cwd "<workspace-root>" --plugin-smoke
```

## 代码结构

```text
.codex-plugin/plugin.json       Codex 插件 manifest
skills/                         Codex 插件 skill 入口
src/schema.ts                   v4 plan schema 和 DAG 校验
src/prompts.ts                  planner、worker 和 approval prompt
src/visual-preview.ts           离线 HTML DAG 可视化预览
src/cli.ts                      blueprint CLI 入口
src/planner.ts                  可选本地 planner
src/approval.ts                 preview artifact 与 runtime digest
src/app-server-client.ts        Codex app-server 协议客户端
src/thread-registry.ts          可见子 thread id 记录
src/worker-result.ts            worker 结构化结果摘要
src/workspace-identity.ts       workspace marker 与审批密钥管理
scripts/install-local-plugin.sh 本地插件安装脚本
docs/                           设计与调研文档
test/                           单元测试和合同测试
```

## 当前限制

- 默认执行路径仍依赖当前主会话调度；主会话丢失后没有完整断点恢复。
- `.codex-workflows` 是本地运行目录，不作为公开运行账本提交。
- `preview.html` 是静态离线页面，适合审批展示；复杂运行监控仍依赖主会话状态更新。
- PlanForge 只编排 Codex 可见 worker，不提供独立后台 worker 池。

## 发布前检查

公开发布前建议执行：

```bash
npm run typecheck
npm test
npm ls tsx --omit=dev
git status --short
git diff --check
```

并确认：

- 没有提交 `.codex-workflows/`、`node_modules/`、`.env*`、`.npmrc` 或 `.DS_Store`。
- README 和示例命令不包含维护者本机路径。
- 文档中没有真实 token、API key、cookie、私有客户信息或内部仓库地址。
- `tsx` 仍在 `dependencies`，因为插件安装后运行 CLI 需要它。

## 设计文档

- [Claude Code Dynamic Workflows 调研说明](docs/claude-code-dynamic-workflows-research.md)
- [PlanForge Dynamic Blueprint V2 设计说明](docs/superpowers/specs/2026-06-03-dynamic-blueprint-workflow-v2-design.md)
