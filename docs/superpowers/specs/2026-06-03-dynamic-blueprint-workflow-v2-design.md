# PlanForge Dynamic Blueprint V2 设计说明

## 目标

PlanForge V2 的目标是把 Dynamic Blueprint 从“固定 phase 槽位”改成“强类型 DAG 蓝图”。主会话 agent 或 planner 根据任务自主生成流程节点；用户在运行前审批完整流程图；审批后默认由主会话按 DAG 直接启动可见子 agent 或 Codex thread。TypeScript runner 只保留为显式 fallback。

## 核心合同

- Plan schema 为 `codex.dynamicBlueprint.v2`。
- 顶层使用 `nodes[]`，不再使用 `phases[]`。
- 每个 node 必须声明 `id`、`type`、`intent`、`dependsOn`、`agentCount` 和完整 `workers[]`。
- `agentCount` 必须等于 `workers.length`，审批预览必须展示每个 agent slot。
- 规模上限保持强约束：最多 16 个 node，单个 node 最多 16 个 agent slot，总 worker 数最多 16，最大并发为 8。
- 默认执行必须接入 Codex native task/status panel；状态粒度按 DAG node 展示，worker 粒度通过可见 agent/thread id 补充。
- 节点类型固定为 `research`、`inspect`、`design`、`implement`、`review`、`verify`、`synthesize`。
- DAG 可以重复节点类型，可以自主决定节点顺序；runtime 只校验依赖存在、无环、worker 上限、scope 和写入门禁。
- 当前执行模式为 `execution.agentLaunch = codex-visible-thread`。默认执行路径是主会话使用 `multi_agent_v1.spawn_agent({ fork_context: true })` 启动子 agent；若该工具不可用，可使用 `codex_app.create_thread` 创建可见 Codex thread。禁止无 thread id、不可观测的后台 worker。

## 审批预览

审批预览必须包含：

- plan digest、workspace digest、compiled execution digest、runtime digest。
- 拓扑流程的完整 node 列表。
- 每个 node 的依赖、类型、目的和 `agentCount`。
- 每个 worker 的角色、任务、`scope.read`、`scope.write`、`mayWrite` 和 `expectedOutput`。
- 唯一 staged-write target file 与所有 readable roots。

用户审批绑定的是这份完整 preview；plan、workspace、runtime 或 preview text 任一变化都必须重新 preview 和审批。

## 执行边界

- 主会话按 DAG 依赖拓扑执行节点。
- 审批通过后，主会话必须先初始化 Codex native task/status panel。使用 `update_plan` 时，每个 DAG node 对应一个状态项，并额外记录 `Preview approved`。
- 状态必须在 node started、worker slot launched、node completed、node failed or blocked 时更新；并行节点以当前 execution wave 展示为 in progress。
- 主会话 fork 子 agent/thread 时必须遵守 `limits.maxConcurrency`，同一时间最多启动 8 个 worker slot；ready wave 超过并发上限时必须分批执行。
- 如果当前会话没有可用的原生状态工具，主会话必须明确说明状态 fallback 为普通进度消息，不能悄悄退化。
- 每个 worker 通过主会话 fork 的可见子 agent 或 Codex thread 运行，并在主会话输出中报告 agent/thread id。
- worker 不直接获得 workspace writable roots。
- 当前版本仍保留单写入目标：完整 DAG 中恰好一个 worker 可以 `mayWrite=true`。默认主会话执行路径下，只有这个获批写入 worker 可以修改目标文件；其它 worker 必须只读。TypeScript runner fallback 才使用 inline patch 与 runner apply。
- 底层 worker result 为兼容现有审计协议，暂时继续使用字段名 `phaseId`，其值在 V2 中表示 node id。
- `blueprint:preview` 仍可用于校验和展示完整 plan；`blueprint:approve` 与 `blueprint:run` 只在用户明确要求 TypeScript runner fallback 时使用。

## 验收

- schema 接受任意合法 typed DAG，拒绝 legacy `phases[]`、依赖缺失、环、`agentCount` 不匹配和非法 scope。
- schema 上限为 16 nodes、16 total workers、16 workers per node、8 maxConcurrency。
- planner prompt 不再出现固定 `explore -> execute -> verify` 或 fixed slots。
- approval preview 展示完整 DAG 和每个 agent slot。
- create/run skill 默认禁止调用 `blueprint:approve` / `blueprint:run`，必须由主会话直接 launch 审批后的 agent slots。
- create/run skill 必须要求 Codex native task/status panel，不能只依赖 runner journal、最终摘要或子线程列表表达进度。
