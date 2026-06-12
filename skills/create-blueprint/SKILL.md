---
name: create-blueprint
description: "Use when @planforge is mentioned for a new task: create a v4 DAG preview first, open preview.html, and wait for explicit approval before execution."
---

Use this skill when the user mentions `@planforge`, PlanForge, a dynamic workflow, blueprint workflow, or Claude Code-style dynamic workflow for a new task. This includes ordinary task requests such as research, documentation, coding, review, analysis, or artifact generation when the user routes them through PlanForge.

Do not use this skill only when the user asks to list saved blueprints or provides an existing `plan.yaml` to run.

## Entry Gate

- If the user @mentions PlanForge for a new task, this skill is mandatory.
- Before reading project files for task execution, doing web research, writing deliverables, modifying files, or launching child agents, create and show the approval preview.
- A "PlanForge-style" decomposition is not enough. The user must see the full DAG, visual `preview.html`, every node, and every worker slot before work starts.
- The only allowed pre-approval work is lightweight orientation needed to restate the objective and draft the plan. Do not begin substantive source analysis or artifact production before approval.
- Ask for explicit user approval to launch the displayed DAG. Do not treat plugin mention, task wording, or general confirmation as approval unless the user has already seen the complete approval surface.

## Workflow

1. Restate the user's objective in one sentence.
2. Use the current main Codex session to design a complete `codex.dynamicBlueprint.v4` typed DAG. The plan must include every node, each node's `dependsOn`, `agentCount`, and every worker/agent slot with its task, context guidance, and expected output. Choose node count, worker count, and `limits.maxConcurrency` from the actual workload size, dependency structure, and available parallelism. When the task naturally needs review-fix-review iteration, a `review` node may declare `reviewGate` with `mode: until-pass`, bounded `maxIterations`, pass criteria, and explicit rework worker slots.
3. The main session may define task-specific role or persona instructions in `worker.prompt` when useful. These instructions should be generated from the objective, node intent, and context.
4. Do not ask for a target file, output directory, write scope, or file count. Codex workspace permissions define the environment boundary; PlanForge only designs orchestration.
5. Write the v4 plan to a run directory as `plan.yaml`, or run the CLI planner only when the user explicitly wants the plugin runtime to generate the DAG:

```bash
npm run blueprint:plan -- --objective "<objective>" --cwd "<absolute workspace path>"
```

6. For a hand-authored main-session plan, preview it from the plugin root. Preview is for validation and user approval only:

```bash
npm run blueprint:preview -- --plan "<runDir/plan.yaml>" --cwd "<absolute workspace path>"
```

7. Show the generated approval preview, `preview.json`, `preview.html`, and plan path to the user. The preview must list the full DAG, every forked agent slot, context guidance, and expected output; do not show just a summary.
8. Open the generated `preview.html` in the Codex in-app Browser when the Browser capability is available. Try the `file://` URL first; if Browser policy blocks local files, start a temporary `127.0.0.1` static server rooted at the run directory and open the HTTP URL instead. If the Browser capability is unavailable, show the `preview.html` path and state that browser opening is unavailable.
9. Ask for explicit user approval to launch the displayed DAG from the current main session.
10. After approval, initialize the Codex native task/status panel before launching children:
   - Use `update_plan` when it is available and permitted by the current collaboration mode.
   - Create one status item per DAG node, plus an initial `Preview approved` item.
   - Mark dependency-blocked nodes as pending, the current execution wave as in progress, and completed nodes as completed.
   - Update status at each transition: node started, worker slot launched, node completed, and node failed or blocked.
   - For a `reviewGate`, update the same node status for each attempt, for example `review-auth: review attempt 1/3`, `review-auth: rework attempt 1/3`, and `review-auth: passed`.
   - If Codex native status tooling is unavailable, explicitly say status display is plain progress messages before continuing.
11. After status is initialized, must not call `blueprint:approve` or `blueprint:run`. The main session must launch the approved worker slots directly:
   - Prefer `multi_agent_v1.spawn_agent` with `fork_context: true` for each approved worker slot when the subagent tool is available.
   - If subagent tools are unavailable but Codex thread tools are available, use `codex_app.create_thread` to create visible Codex threads.
   - Every launched child must receive its node id, worker id, dependencies, context guidance, task, and expected output.
   - Launch only nodes whose dependencies are satisfied; collect each child result in the main session before starting dependent nodes.
   - Do not launch more than `limits.maxConcurrency` worker slots at once; split a ready wave into batches when needed.
   - Child agents may naturally create or modify files according to Codex workspace permissions and the task.
   - For a node with `reviewGate`, execute a bounded until-pass loop inside that node:
     - Launch the approved review worker slots for attempt 1 and require each reviewer result to include `reviewDecision.outcome`.
     - Treat the gate as passed only when every collected `reviewDecision.outcome` is `pass`.
     - If any reviewer returns `blocked`, mark the node blocked and do not launch downstream nodes.
     - If any reviewer returns `needs_changes` and the attempt is below `maxIterations`, summarize the required changes, launch the approved `reviewGate.rework.workers` as visible children, report every rework agent/thread id, collect their worker-result-json, then start the next review attempt.
     - If `needs_changes` remains at `maxIterations`, mark the reviewGate node blocked and report the final required changes.
     - Never create unapproved extra workers inside the loop; each attempt may only reuse the review workers and rework workers shown in the approved preview.
12. Report each child agent/thread id as soon as it is launched, then summarize results, changed files, created files, artifacts, and unresolved risks.

## Constraints

- The only supported design path is main-session generated v4 DAG, not fixed planner slots.
- Worker prompts must stay grounded in the concrete node task, context, expected output, and handoff needs.
- Dynamic role or persona instructions are optional; let the main session decide whether they help each node.
- `reviewGate` is the only supported way to model "往回走 / until review pass"; do not draw cyclic `dependsOn` edges.
- `reviewGate.maxIterations` is a hard cap. Do not continue iterating after the cap without creating a new user-approved plan.
- Keep the plan bounded: at most 16 nodes, 16 total workers, 16 worker slots in one node, and maxConcurrency 8.
- These bounds are ceilings, not targets. Small or tightly coupled tasks should stay small; large tasks may use more nodes/workers only when the work has real independent areas.
- Set `limits.maxConcurrency` to the number of worker slots that can usefully run at once, not automatically to 8.
- Do not split work only to fill capacity. Every parallel worker must have an independent concrete task, clear handoff, and expected output.
- Do not approve or run a plan until the user has seen the complete node DAG, visual `preview.html`, and every agent slot.
- Do not start task execution under "PlanForge-style" wording without the real approval preview.
- `preview.html` is part of the approval surface and should be opened in the Codex in-app Browser before asking for approval when Browser capability is available.
- Default execution is main-session orchestration. Do not call removed runner commands.
- The Codex native task/status panel is part of the default execution contract; do not run approved nodes without initializing it when available.
- Maintain one status item per DAG node and update it on node started, node completed, and node failed or blocked.
- Obey `limits.maxConcurrency` during main-session child launch; visible subagents/threads do not bypass the concurrency cap.
- Report every child agent/thread id immediately after launch and keep the matching node status in progress until the child result is collected.
- Child agents/threads must remain visible Codex surfaces and their ids must be reported.
- Do not hide work in background processes.
- If the planner output fails validation, explain the validation error and rerun planning with a narrower objective.
