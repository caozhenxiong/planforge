---
name: run-blueprint
description: "Use when @planforge is asked to run an existing v4 plan.yaml: preview the DAG first and wait for explicit approval before execution."
---

Use this skill when the user mentions `@planforge` with a saved `plan.yaml` or asks to rerun a blueprint.

Do not start executing an existing plan merely because it exists. The plan must be previewed again, and the user must explicitly approve the displayed DAG and worker slots before execution starts.

## Workflow

1. Inspect the provided plan file. It must be a `codex.dynamicBlueprint.v4` plan with `nodes[]`, `agentCount`, and explicit worker slots. If a `review` node declares `reviewGate`, preserve and run its bounded until-pass loop exactly as written.
   - Do not rewrite or enhance the plan by default.
   - Run the plan exactly as written unless the user explicitly asks to regenerate it.
   - Treat `worker.context` as guidance only, not as a file permission boundary.
2. Generate the approval preview with:

```bash
npm run blueprint:preview -- --plan "<plan path>" --cwd "<absolute workspace path>"
```

3. Show the approval preview, `preview.json`, and `preview.html` path. The preview must list the full DAG, node dependencies, every forked agent slot, context guidance, and expected output.
4. Open the generated `preview.html` in the Codex in-app Browser when the Browser capability is available. Try the `file://` URL first; if Browser policy blocks local files, start a temporary `127.0.0.1` static server rooted at the run directory and open the HTTP URL instead. If the Browser capability is unavailable, show the `preview.html` path and state that browser opening is unavailable.
5. Ask for explicit user approval to launch the displayed DAG from the current main session.
6. After approval, initialize the Codex native task/status panel before launching children:
   - Use `update_plan` when it is available and permitted by the current collaboration mode.
   - Create one status item per DAG node, plus an initial `Preview approved` item.
   - Mark dependency-blocked nodes as pending, the current execution wave as in progress, and completed nodes as completed.
   - Update status at each transition: node started, worker slot launched, node completed, and node failed or blocked.
   - For a `reviewGate`, update the same node status for each attempt, for example `review-auth: review attempt 1/3`, `review-auth: rework attempt 1/3`, and `review-auth: passed`.
   - If Codex native status tooling is unavailable, explicitly say status display is plain progress messages before continuing.
7. After status is initialized, must not call `blueprint:approve` or `blueprint:run`. Execute the approved DAG directly from the main session:
   - Prefer `multi_agent_v1.spawn_agent` with `fork_context: true` for each worker slot when available.
   - If subagent tools are unavailable but Codex thread tools are available, use `codex_app.create_thread`.
   - Start nodes only after their dependencies complete.
   - Do not launch more than `limits.maxConcurrency` worker slots at once; split a ready wave into batches when needed.
   - Pass each child its node id, worker id, task, context guidance, expected output, and dependency summaries.
   - Report every child agent/thread id.
   - For a node with `reviewGate`, execute a bounded until-pass loop inside that node:
     - Launch the approved review worker slots for attempt 1 and require each reviewer result to include `reviewDecision.outcome`.
     - Treat the gate as passed only when every collected `reviewDecision.outcome` is `pass`.
     - If any reviewer returns `blocked`, mark the node blocked and do not launch downstream nodes.
     - If any reviewer returns `needs_changes` and the attempt is below `maxIterations`, summarize the required changes, launch the approved `reviewGate.rework.workers` as visible children, report every rework agent/thread id, collect their worker-result-json, then start the next review attempt.
     - If `needs_changes` remains at `maxIterations`, mark the reviewGate node blocked and report the final required changes.
     - Never create unapproved extra workers inside the loop; each attempt may only reuse the review workers and rework workers shown in the approved preview.
8. Report run status, changed files, created files, artifacts, visible child agent/thread ids, and unresolved risks.

## Constraints

- Do not modify the plan before running unless the user explicitly asks.
- If an existing plan already contains task-specific role or persona text in `worker.prompt`, run it exactly as written.
- `reviewGate` is the only supported way to model "往回走 / until review pass"; do not draw cyclic `dependsOn` edges.
- `reviewGate.maxIterations` is a hard cap. Do not continue iterating after the cap without creating a new user-approved plan.
- Keep the plan bounded: at most 16 nodes, 16 total workers, 16 worker slots in one node, and maxConcurrency 8.
- `preview.html` is part of the approval surface and should be opened in the Codex in-app Browser before asking for approval when Browser capability is available.
- Default execution is main-session orchestration. Do not call removed runner commands.
- Codex workspace permissions define what child agents can do; PlanForge must not add target-file, output-directory, file-count, or single-writer limits.
- The Codex native task/status panel is part of the default execution contract; do not run approved nodes without initializing it when available.
- Maintain one status item per DAG node and update it on node started, node completed, and node failed or blocked.
- Obey `limits.maxConcurrency` during main-session child launch; visible subagents/threads do not bypass the concurrency cap.
- Report every child agent/thread id immediately after launch and keep the matching node status in progress until the child result is collected.
- If validation fails, stop and explain the failing contract.
