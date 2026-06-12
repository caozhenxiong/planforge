# Claude Code Dynamic Workflows 调研说明

调研时间：2026-06-02（Asia/Kuala_Lumpur）

面向目标：为后续定制 Codex 桌面版 workflow 插件做需求拆解、架构映射和风险预判。

## 结论摘要

Claude Code 最新的 workflow 能力指的是 **Dynamic Workflows**。Anthropic 官方博客在 2026-05-28 发布该功能。它不是旧版「常见工作流」提示词集合，也不是单纯的 slash command，而是一个 research preview 功能：Claude 根据用户任务生成一段 JavaScript 编排脚本，由独立 runtime 在后台执行，批量调度多个 subagent，并在最终结果进入主会话前做交叉验证。

官方文档给出的核心定位是：当任务规模超过单轮对话或少量 subagent 能稳定协调的范围时，把「计划、循环、分支、中间结果」从 Claude 的上下文窗口挪到脚本 runtime 中。这样主会话保持响应，中间状态不持续挤占上下文，只把最终综合结果返回给用户。

对 Codex 插件定制来说，最值得复制的不是「自动生成 JS」这个外壳，而是 5 个机制：

1. 外部化的 workflow plan。
2. 可恢复的后台 run state。
3. 批量 worker / subagent fan-out。
4. 独立 verifier / adversarial reviewer。
5. 明确的权限、成本和并发上限。

## 官方功能画像

### 可用性

Dynamic Workflows 是 research preview，官方要求 Claude Code v2.1.154 或更高版本。官方页面说明它可用于 Claude Code CLI、Desktop app、IDE extensions、`claude -p` 非交互模式和 Agent SDK；付费计划、Anthropic API、Amazon Bedrock、Google Cloud Vertex AI、Microsoft Foundry 均覆盖。Pro 计划需要在 `/config` 的 Dynamic workflows 行开启。

本机校验结果：

```text
claude --version
2.1.159 (Claude Code)

npm view @anthropic-ai/claude-code version dist-tags --json
latest: 2.1.159
stable: 2.1.150
```

所以这台机器的 Claude Code 版本已经高于 Dynamic Workflows 的最低版本要求。

### 触发方式

官方给了 3 条入口：

| 入口 | 用法 | 适合场景 |
| --- | --- | --- |
| 显式 prompt | 在 prompt 中包含 `workflow` 一词，例如 `Run a workflow to audit...` | 单个大任务，需要临时启用 |
| `ultracode` | `/effort ultracode` | 当前会话中让 Claude 自行判断哪些任务需要 workflow |
| 已保存命令 | `/deep-research` 或用户保存的 workflow command | 可重复执行的固定流程 |

`ultracode` 本质上是 `xhigh` reasoning effort 加自动 workflow 编排。官方提醒它会让每个实质任务都可能触发 workflow，因此更慢、更贵，不适合常规小修小改。

### 内置 workflow

目前官方文档明确列出的内置 workflow 是：

| 命令 | 行为 |
| --- | --- |
| `/deep-research <question>` | 从多个角度 fan-out Web 搜索，抓取并交叉核验来源，对 claim 做投票，过滤未通过交叉验证的说法，最后返回带引用的报告 |

用户自己保存的 workflow 会和内置 workflow 一样出现在 `/` autocomplete 中。

### 保存与复用

当 Claude 为某个任务生成了 workflow，如果运行效果符合预期，可以在 `/workflows` 视图中选中该 run，按 `s` 保存脚本。保存位置有两个：

| 位置 | 范围 |
| --- | --- |
| `.claude/workflows/` | 项目级，随仓库共享 |
| `~/.claude/workflows/` | 个人级，所有项目可用 |

如果项目级和个人级 workflow 同名，项目级优先。

### 运行与管理

Workflow 在后台运行，主会话保持可交互。通过 `/workflows` 可以查看运行中和已完成的 workflow，并进入进度视图。官方进度视图支持查看 phase、agent 数量、token 总量、耗时、agent prompt、最近工具调用和结果。

关键操作包括：

| 操作 | 含义 |
| --- | --- |
| `p` | 暂停或恢复 run |
| `x` | 停止选中 agent 或整个 workflow |
| `r` | 重启选中 agent |
| `s` | 保存当前 run 的脚本为命令 |

恢复能力只在同一个 Claude Code session 内成立。如果退出 Claude Code，下个 session 会从头启动 workflow。已经完成的 agent 结果可以在同 session 恢复时复用缓存。

### 权限与审批

CLI 中每次 workflow 启动前会显示 phase plan，并给出运行、以后不再询问、查看原始脚本、取消等选项。Desktop app 中则是 approval card，包含 workflow 名称、phase list 和 token 使用提醒，并提供 Once、Always、Deny。

需要特别注意：

1. 用户的 permission mode 只控制 workflow 启动前的审批。
2. workflow spawn 出来的 subagent 总是以 `acceptEdits` 模式运行，并继承 tool allowlist。
3. workflow script 自身不能直接访问文件系统或 shell；真正读写文件和运行命令的是被调度的 agent。
4. shell、web fetch、MCP tool 如果未在 allowlist 中，仍可能在中途触发权限请求。

这个设计对插件复刻很关键：编排器和执行者必须分权，编排器只负责计划、分发、汇总，不应该直接做破坏性文件操作。

### 官方限制

| 限制 | 官方解释 |
| --- | --- |
| 中途不能向用户要输入 | 只有 agent permission prompt 可以暂停；需要人工 sign-off 的阶段应该拆成多个 workflow |
| workflow script 不能直接访问文件系统或 shell | script 只协调 agent，文件读写和命令执行由 agent 完成 |
| 最多 16 个并发 agent | 低 CPU 机器可能更少，用于限制本地资源消耗 |
| 每个 run 最多 1,000 个 agent | 防止 runaway loop |
| 同 session 内可恢复 | 退出 Claude Code 后重新开始 |
| 成本显著更高 | 每个 agent 默认使用当前 session model，除非脚本显式路由到其他 model |

## 和 Claude Code 其他能力的关系

| 能力 | 谁持有计划 | 中间结果在哪里 | 规模 | 适合场景 |
| --- | --- | --- | --- | --- |
| Skill | Claude 按说明执行 | Claude 主上下文 | 小到中 | 可复用提示词、检查清单、多步骤操作 |
| Subagent | Claude 逐步调度 | worker 自己上下文，摘要回主会话 | 少量 worker | 大量检索、日志分析、局部验证 |
| Agent team | team lead 与 task list | 多个独立 session | 多 worker 协作 | worker 之间需要通信、分配任务、互相同步 |
| Dynamic workflow | 脚本 runtime | script variables / run state | 数十到数百个 agent | 大规模审计、迁移、交叉验证研究 |

一句话判断：如果流程本身需要被保存、复跑、暂停、恢复，并且中间状态不能塞回主上下文，就应该考虑 workflow；如果只是固定提示词或单个专家角色，skill / subagent 更轻。

## 对 Codex 桌面插件的设计启发

### 不要照搬的部分

Claude Code 官方插件参考目前列出的组件包括 skills、agents、hooks、MCP servers、LSP servers、monitors、themes 等，并未把 workflows 列为插件组件。workflow 的保存位置是 `.claude/workflows/` 或 `~/.claude/workflows/`，这更像运行时生成的可复用命令，而不是已稳定公开的插件 manifest 字段。

因此，Codex 插件不要假设有一个现成的「workflow component」可以直接映射。更稳的做法是把它拆成 Codex 可控的本地能力：

1. 用 skill 作为用户入口。
2. 用本地脚本或 MCP server 管理 run state。
3. 用可配置 worker adapter 调度 Codex 可用的子任务能力。
4. 用 verifier 阶段做收敛和证据审查。
5. 用文件系统保存 workflow spec、run log、agent result 和 final report。

### 推荐的 Codex 插件抽象

| Claude Dynamic Workflows 概念 | Codex 插件中建议的抽象 |
| --- | --- |
| workflow script | 受限 DSL 或 YAML/JSON workflow spec，不直接执行任意生成代码 |
| runtime | `workflow-runner` 本地进程或 MCP server |
| phase | spec 中的 `phases[]` |
| subagent | worker adapter：Codex subagent / thread / shell task / MCP tool |
| `/workflows` 视图 | `workflow status` 命令 + run state 文件，后续再接 Codex UI |
| save as command | 保存到 `workflows/<name>.yaml`，并生成对应 skill 入口 |
| approval card | run 前输出 plan + cost estimate + file/tool scope，需要用户确认 |
| acceptEdits worker | 默认禁止；写文件阶段必须走 worktree、patch preview 或显式 approval |

### 建议的目录结构

```text
codex-workflow-plugin/
├── .codex-plugin/
│   └── plugin.json
├── skills/
│   ├── dynamic-workflow/
│   │   └── SKILL.md
│   ├── workflow-status/
│   │   └── SKILL.md
│   └── workflow-save/
│       └── SKILL.md
├── agents/
│   ├── researcher.md
│   ├── implementer.md
│   ├── verifier.md
│   └── adversarial-reviewer.md
├── workflows/
│   ├── deep-research.yaml
│   ├── codebase-audit.yaml
│   └── migration-plan.yaml
├── mcp/
│   └── workflow-server/
├── scripts/
│   ├── workflow-runner.ts
│   ├── workflow-validate.ts
│   └── workflow-report.ts
├── state/
│   └── .gitkeep
└── docs/
    └── claude-code-dynamic-workflows-research.md
```

说明：

1. `.codex-plugin/plugin.json` 是 Codex 插件的基础 manifest。
2. `skills/` 提供用户入口，而不是把所有逻辑塞进 prompt。
3. `workflows/` 保存可复用 spec。
4. `state/` 保存本地运行态，但实际实现时建议默认 gitignore。
5. `mcp/workflow-server/` 用于把状态查询、任务创建、结果汇总暴露为结构化工具。

### Workflow spec 草案

建议先用声明式 spec，而不是让模型生成可执行 JS。原因是 Codex 插件初版需要可审查、可限制、可测试。

```yaml
name: codebase-audit
description: Audit a repository area with independent finding and verification phases.
version: 0.1.0

limits:
  max_concurrency: 4
  max_workers: 24
  max_runtime_minutes: 90

scope:
  include:
    - src/**
  exclude:
    - node_modules/**
    - dist/**

phases:
  - id: inventory
    type: research
    workers: 3
    prompt: |
      Map the target area. Return files, ownership boundaries, risky modules, and unknowns.

  - id: findings
    type: fanout
    depends_on: [inventory]
    workers: 8
    shard_by: file_cluster
    prompt: |
      Inspect your assigned shard for correctness, security, and test gaps.
      Return only evidence-backed findings with file references.

  - id: verification
    type: adversarial_review
    depends_on: [findings]
    workers: 4
    prompt: |
      Try to disprove each finding. Mark it confirmed, rejected, or uncertain.

  - id: synthesis
    type: report
    depends_on: [verification]
    prompt: |
      Produce a concise report with confirmed findings first, rejected items omitted,
      and uncertain items in a separate section.
```

### Run state 草案

每个 run 应该持久化，不依赖聊天上下文：

```json
{
  "run_id": "wf_20260602_001",
  "workflow": "codebase-audit",
  "status": "running",
  "created_at": "2026-06-02T02:40:00+08:00",
  "limits": {
    "max_concurrency": 4,
    "max_workers": 24
  },
  "phases": [
    {
      "id": "inventory",
      "status": "completed",
      "workers": [
        {
          "worker_id": "inventory-1",
          "status": "completed",
          "input_hash": "sha256:...",
          "result_path": "state/runs/wf_20260602_001/inventory-1.md"
        }
      ]
    }
  ]
}
```

### MVP 分期

#### Phase 1：只读研究型 workflow

目标：复刻 `/deep-research` 和 codebase audit 的核心体验，但不写文件。

范围：

1. workflow spec validator。
2. run state 创建、暂停、恢复、取消。
3. phase 顺序执行和有限 fan-out。
4. worker 结果落盘。
5. final report 合成。

验收标准：

1. 同一个 run 中断后可继续。
2. 已完成 worker 不重复执行。
3. final report 中每条结论都能回溯到 worker result。
4. max concurrency 和 max worker 生效。

#### Phase 2：代码审计与验证门禁

目标：支持 repository audit、测试覆盖建议、安全检查。

范围：

1. reviewer / verifier / adversarial reviewer 三类 worker。
2. finding schema。
3. rejected finding 过滤。
4. 证据不足时降级为 uncertain。

验收标准：

1. 报告按 severity 排序。
2. 每条 confirmed finding 有文件、证据、影响、建议。
3. verifier 能驳回无证据发现。

#### Phase 3：可写迁移型 workflow

目标：支持大规模修改，但必须隔离风险。

范围：

1. 每个 worker 在独立 worktree 或 patch 文件中产出修改。
2. synthesis 阶段只合并通过验证的 patch。
3. run 前显示预估修改范围。
4. run 后必须有测试或静态检查证据。

验收标准：

1. 默认不直接改主工作区。
2. 每个 patch 有 owner worker、verification status、test evidence。
3. 合并前可人工查看。

#### Phase 4：Codex Desktop 体验整合

目标：把状态和操作接进 Codex 桌面交互。

范围：

1. `workflow-status` skill 输出当前 run 摘要。
2. 可点击打开 run report。
3. 可保存 workflow spec 为新 skill。
4. 可按 workflow name 复跑。

验收标准：

1. 用户不需要读 state JSON 也能知道进度。
2. 每个 run 有稳定 report 路径。
3. 保存后的 workflow 可通过 slash/skill 入口调用。

## 风险清单

| 风险 | 说明 | 建议 |
| --- | --- | --- |
| 成本失控 | 多 worker 会线性放大 token 与工具调用 | 默认低并发、低 worker 上限，run 前显示估算 |
| 错误共识 | 多个 worker 可能共享错误前提 | 强制 adversarial verification，要求证据链 |
| 上下文污染 | 把所有 worker 输出塞回主会话会抵消 workflow 价值 | 中间结果落盘，主会话只收摘要和最终报告 |
| 写文件冲突 | 多 worker 编辑同一文件会互相覆盖 | 写入阶段使用 worktree 或 patch queue |
| 权限绕过 | 自动化 worker 可能执行危险命令 | worker 级 allowlist，破坏性命令必须人工确认 |
| 任意脚本执行 | 让模型生成 JS 并直接运行风险过高 | 初版使用声明式 spec 和受限 runner |
| 恢复语义不清 | 断点恢复如果没有 input hash，会复用错误结果 | worker input、prompt、scope 都参与 hash |

## 后续实现建议

1. 先做只读 workflow runner，不碰代码修改。
2. workflow spec 用 YAML，但进入 runner 前转换成 JSON 并做 schema 校验。
3. 每个 worker 输出结构化 frontmatter，便于汇总和验证。
4. 状态目录默认放在 `.codex-workflows/runs/`，并加入 `.gitignore`。
5. 可复用 workflow 放在 `workflows/`，可以提交。
6. 写文件型 workflow 必须等只读审计和 verifier 稳定后再做。
7. Codex 插件初版把入口做成 skill，复杂状态管理放到 MCP server 或本地脚本，避免 prompt 里堆运行时逻辑。

## 资料来源

官方资料：

- [Orchestrate subagents at scale with dynamic workflows](https://code.claude.com/docs/en/workflows)
- [Introducing dynamic workflows in Claude Code](https://claude.com/blog/introducing-dynamic-workflows-in-claude-code)
- [Run agents in parallel](https://code.claude.com/docs/en/agents)
- [Extend Claude with skills](https://code.claude.com/docs/en/skills)
- [Hooks reference](https://code.claude.com/docs/en/hooks)
- [Plugins reference](https://code.claude.com/docs/en/plugins-reference)
- [Claude Code documentation index](https://code.claude.com/docs/llms.txt)

本机校验：

- `claude --version`：`2.1.159 (Claude Code)`
- `npm view @anthropic-ai/claude-code version dist-tags --json`：`latest` 为 `2.1.159`
