import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildPluginReadParams,
  buildThreadListParams,
  buildThreadStartParams,
  buildTurnStartParams,
  resolveTurnCompletedText,
  validateThreadStartResponse,
  validateThreadListResponse,
  validatePluginSmokeResponses,
  validateThreadReadResponse,
  validateTurnStartResponse,
} from "../src/app-server-client.js";
import { defaultBlueprintModel } from "../src/runtime-contract.js";

describe("app-server policy contract", () => {
  test("thread/start params bind visible runner-owned thread policy", () => {
    const params = buildThreadStartParams({
      cwd: "/repo",
      serviceName: "dynamic-blueprint:workspace:run:execute:write-report:worker",
      developerInstructions: "role contract",
    });

    expect(params.cwd).toBe("/repo");
    expect(params.ephemeral).toBe(false);
    expect(params.approvalPolicy).toBe("never");
    expect(params.persistExtendedHistory).toBe(true);
    expect(params.serviceName).toContain("dynamic-blueprint:");
    expect(params.developerInstructions).toBe("role contract");
    expect(params.baseInstructions).toBeUndefined();
    expect(params).not.toHaveProperty("runnerExclusive");
    expect(params).not.toHaveProperty("externalTurnPolicy");
  });

  test("thread/start params bind persistent auditable planner policy", () => {
    const params = buildThreadStartParams({
      cwd: "/repo",
      serviceName: "dynamic-blueprint:planner",
      plannerMode: true,
    });

    expect(params.cwd).toBe("/repo");
    expect(params.ephemeral).toBe(false);
    expect(params.approvalPolicy).toBe("never");
    expect(params.persistExtendedHistory).toBe(true);
    expect(params).not.toHaveProperty("runnerExclusive");
    expect(params).not.toHaveProperty("externalTurnPolicy");
  });

  test("thread/start params can replace default Codex base instructions for no-tool runtime", () => {
    const params = buildThreadStartParams({
      cwd: "/repo",
      serviceName: "dynamic-blueprint:planner",
      baseInstructions: "No tools.",
    });

    expect(params.baseInstructions).toBe("No tools.");
  });

  test("turn/start params use public app-server fields without private tool/context policy", () => {
    const params = buildTurnStartParams({
      threadId: "thread-1",
      cwd: "/repo",
      prompt: "Do work",
      sandboxPolicy: {
        type: "readOnly",
        access: { type: "restricted", includePlatformDefaults: false, readableRoots: [] },
        networkAccess: false,
      },
      outputSchema: { type: "object" },
    });

    expect(params.approvalPolicy).toBe("never");
    expect(params.sandboxPolicy).toEqual({
      type: "readOnly",
      access: { type: "restricted", includePlatformDefaults: false, readableRoots: [] },
      networkAccess: false,
    });
    expect(params).not.toHaveProperty("includeWorkspaceContext");
    expect(params).not.toHaveProperty("toolPolicy");
    expect(params.outputSchema).toEqual({ type: "object" });
    expect(params.model).toBe(defaultBlueprintModel);
  });

  test("thread/start accepts public app-server responses without private serviceName echo", () => {
    expect(() =>
      validateThreadStartResponse({
        response: {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            ephemeral: false,
          },
          approvalPolicy: "never",
        },
        expected: {
          cwd: "/repo",
          serviceName: "dynamic-blueprint:run:execute:write-report:worker",
          plannerMode: false,
        },
      }),
    ).not.toThrow();
  });

  test("thread/start accepts public responses that omit optional effective policy echoes", () => {
    expect(() =>
      validateThreadStartResponse({
        response: {
          thread: {
            id: "thread-1",
          },
          approvalPolicy: "never",
        },
        expected: {
          cwd: "/repo",
          serviceName: "dynamic-blueprint:run:execute:write-report:worker",
          plannerMode: false,
        },
      }),
    ).not.toThrow();
  });

  test("turn/start response exposing forbidden tools fails closed", () => {
    expect(() =>
      validateTurnStartResponse({
        response: {
          turn: {
            id: "turn-1",
            threadId: "thread-1",
            status: "running",
            approvalPolicy: "never",
            includeWorkspaceContext: false,
            effectiveSandboxPolicy: {
              type: "readOnly",
              access: {
                type: "restricted",
                includePlatformDefaults: false,
                readableRoots: ["/repo/src"],
              },
              networkAccess: false,
            },
            effectiveToolPolicy: {
              type: "restricted",
              exposedToolFamilies: ["shell"],
              toolInventoryDigest: "sha256:tools",
            },
          },
        },
        expected: {
          threadId: "thread-1",
        },
      }),
    ).toThrow(/forbidden tool/i);
  });

  test("turn/start response missing workspaceWrite public sandbox ack fails closed", () => {
    expect(() =>
      validateTurnStartResponse({
        response: {
          turn: {
            id: "turn-1",
            threadId: "thread-1",
            status: "running",
            approvalPolicy: "never",
            includeWorkspaceContext: false,
            effectiveSandboxPolicy: {
              type: "workspaceWrite",
              writableRoots: ["/repo/.codex-workflows/staging/run/write-report"],
              readOnlyAccess: {
                type: "restricted",
                includePlatformDefaults: false,
                readableRoots: ["/repo/src", "/repo/reports"],
              },
              networkAccess: true,
              excludeTmpdirEnvVar: false,
              excludeSlashTmp: true,
            },
            effectiveToolPolicy: {
              type: "restricted",
              exposedToolFamilies: [],
              toolInventoryDigest: "sha256:tools",
            },
          },
        },
        expected: {
          threadId: "thread-1",
          sandboxPolicy: {
            type: "workspaceWrite",
            writableRoots: ["/repo/.codex-workflows/staging/run/write-report"],
            readOnlyAccess: {
              type: "restricted",
              includePlatformDefaults: false,
              readableRoots: ["/repo/src", "/repo/reports"],
            },
            networkAccess: false,
            excludeTmpdirEnvVar: true,
            excludeSlashTmp: true,
          },
        },
      }),
    ).toThrow(/networkAccess|tmp exclusions/);
  });

  test("turn/start accepts public app-server responses without private effective policy echoes", () => {
    expect(() =>
      validateTurnStartResponse({
        response: {
          turn: {
            id: "turn-1",
            status: "inProgress",
            items: [],
          },
        },
        expected: {
          threadId: "thread-1",
          sandboxPolicy: {
            type: "readOnly",
            access: {
              type: "restricted",
              includePlatformDefaults: false,
              readableRoots: ["/repo/reports"],
            },
            networkAccess: false,
          },
        },
      }),
    ).not.toThrow();
  });

  test("thread/read rejects latest-turn drift", () => {
    expect(
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-2",
            turns: [
              { id: "turn-1", status: "completed", itemsComplete: true, itemCount: 0, items: [] },
              { id: "turn-2", status: "completed", itemsComplete: true, itemCount: 0, items: [] },
            ],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
        },
      ).hasExtraTurnAfterControlledTurn,
    ).toBe(true);
  });

  test("thread/read requires complete turn summary facts", () => {
    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
        },
      ),
    ).toThrow(/turn summary|turns/i);
  });

  test("thread/read accepts thread name as the persisted serviceName custody tag", () => {
    const thread = validateThreadReadResponse(
      {
        thread: {
            id: "thread-1",
            cwd: "/repo",
            name: "dynamic-blueprint:run:execute:write-report:worker",
            status: { type: "idle" },
          turns: [{ id: "turn-1", status: "completed", itemsComplete: true, itemCount: 0, items: [] }],
        },
      },
      {
        threadId: "thread-1",
        expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
        controlledTurnId: "turn-1",
      },
    );

    expect(thread.serviceName).toBe("dynamic-blueprint:run:execute:write-report:worker");
    expect(thread.latestTurnId).toBe("turn-1");
  });

  test("thread/read rejects controlled turns containing tool or file side-effect items", () => {
    for (const itemType of ["commandExecution", "mcpToolCall", "fileChange"]) {
      expect(() =>
        validateThreadReadResponse(
          {
            thread: {
              id: "thread-1",
              cwd: "/repo",
              serviceName: "dynamic-blueprint:run:execute:write-report:worker",
              status: "idle",
              latestTurnId: "turn-1",
              latestTurn: {
                id: "turn-1",
                status: "completed",
                items: [
                  {
                    id: "item-1",
                    type: "agentMessage",
                    status: "completed",
                    text: "final worker result",
                  },
                  {
                    id: "item-2",
                    type: itemType,
                    status: "completed",
                  },
                ],
                itemsComplete: true,
                itemCount: 2,
              },
              turns: [{ id: "turn-1", status: "completed" }],
            },
          },
          {
            threadId: "thread-1",
            expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
            controlledTurnId: "turn-1",
            requireFinalAgentMessageText: true,
          },
        ),
      ).toThrow(/side-effect item/i);
    }
  });

  test("thread/read accepts public includeTurns item arrays without private itemCount echoes", () => {
    const thread = validateThreadReadResponse(
      {
        thread: {
          id: "thread-1",
          cwd: "/repo",
          name: "dynamic-blueprint:planner",
          status: { type: "notLoaded" },
          turns: [
            {
              id: "turn-1",
              status: "completed",
              items: [
                { id: "item-1", type: "userMessage" },
                { id: "item-2", type: "agentMessage", text: "{\"ok\":true}" },
              ],
            },
          ],
        },
      },
      {
        threadId: "thread-1",
        expectedServiceName: "dynamic-blueprint:planner",
        controlledTurnId: "turn-1",
        requireFinalAgentMessageText: true,
      },
    );

    expect(thread.itemAuditDigest).toMatch(/^sha256:/);
    expect(thread.finalText).toBe("{\"ok\":true}");
  });

  test("thread/read public includeTurns shape still rejects side-effect items", () => {
    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            name: "dynamic-blueprint:planner",
            status: { type: "notLoaded" },
            turns: [
              {
                id: "turn-1",
                status: "completed",
                items: [
                  { id: "item-1", type: "userMessage" },
                  { id: "call-1", type: "mcpToolCall", status: "completed" },
                  { id: "item-2", type: "agentMessage", text: "{\"ok\":true}" },
                ],
              },
            ],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:planner",
          controlledTurnId: "turn-1",
          requireFinalAgentMessageText: true,
        },
      ),
    ).toThrow(/side-effect item/i);
  });

  test("thread/read requires complete controlled turn items for no-tool audit", () => {
    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
            turns: [{ id: "turn-1", status: "completed" }],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
        },
      ),
    ).toThrow(/item completeness/i);
  });

  test("thread/read rejects unknown or non-message item types", () => {
    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
            latestTurn: {
              id: "turn-1",
              status: "completed",
              items: [{ id: "item-1", type: "webSearch", status: "completed" }],
              itemsComplete: true,
              itemCount: 1,
            },
            turns: [{ id: "turn-1", status: "completed" }],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
        },
      ),
    ).toThrow(/side-effect item|unknown item/i);
  });

  test("thread/read reconciles event-stream completed item evidence", () => {
    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
            latestTurn: {
              id: "turn-1",
              status: "completed",
              items: [
                {
                  id: "item-agent",
                  type: "agentMessage",
                  status: "completed",
                  text: "final worker result",
                },
              ],
              itemsComplete: true,
              itemCount: 1,
            },
            turns: [{ id: "turn-1", status: "completed" }],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
          completedItemsFromEventStream: [
            { id: "item-agent", type: "agentMessage", status: "completed" },
            { id: "item-tool", type: "mcpToolCall", status: "completed" },
          ],
        },
      ),
    ).toThrow(/event stream|side-effect item/i);
  });

  test("thread/read tolerates public event-stream id drift for safe item types", () => {
    const thread = validateThreadReadResponse(
      {
        thread: {
          id: "thread-1",
          cwd: "/repo",
          serviceName: "dynamic-blueprint:planner",
          status: "idle",
          latestTurnId: "turn-1",
          turns: [
            {
              id: "turn-1",
              status: "completed",
              items: [
                { id: "item-1", type: "userMessage" },
                { id: "item-2", type: "agentMessage", text: "{\"ok\":true}" },
              ],
            },
          ],
        },
      },
      {
        threadId: "thread-1",
        expectedServiceName: "dynamic-blueprint:planner",
        controlledTurnId: "turn-1",
        completedItemsFromEventStream: [
          {
            id: "64aa7602-5d12-4548-b597-add0c7c4c65c",
            type: "agentMessage",
            status: "completed",
          },
        ],
      },
    );

    expect(thread.itemAuditDigest).toMatch(/^sha256:/);
  });

  test("thread/read final text recovery requires completed latestTurn agentMessage text", () => {
    expect(
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
            latestTurn: {
              id: "turn-1",
              status: "completed",
              items: [
                {
                  id: "item-1",
                  type: "agentMessage",
                  status: "completed",
                  text: "final worker result",
                },
              ],
              itemsComplete: true,
              itemCount: 1,
            },
            turns: [{ id: "turn-1", status: "completed" }],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
          requireFinalAgentMessageText: true,
        },
      ).finalText,
    ).toBe("final worker result");

    expect(() =>
      validateThreadReadResponse(
        {
          thread: {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
            latestTurnId: "turn-1",
            latestTurn: {
              id: "turn-1",
              status: "completed",
              items: [{ id: "item-1", type: "agentMessage", status: "completed" }],
              itemsComplete: true,
              itemCount: 1,
            },
            turns: [{ id: "turn-1", status: "completed" }],
          },
        },
        {
          threadId: "thread-1",
          expectedServiceName: "dynamic-blueprint:run:execute:write-report:worker",
          controlledTurnId: "turn-1",
          requireFinalAgentMessageText: true,
        },
      ),
    ).toThrow(/final agentMessage text/i);
  });

  test("turn completion text never falls back to a delta-only buffer", () => {
    expect(
      resolveTurnCompletedText({
        completedMessages: ["final worker result"],
        recoveredText: null,
      }),
    ).toBe("final worker result");
    expect(
      resolveTurnCompletedText({
        completedMessages: [],
        recoveredText: "recovered worker result",
      }),
    ).toBe("recovered worker result");
    expect(() =>
      resolveTurnCompletedText({
        completedMessages: [],
        recoveredText: null,
        deltaText: "```worker-result-json\n{}\n```",
      }),
    ).toThrow(/final agentMessage text/i);
  });

  test("thread/list params are bounded and response must prove pagination completion", () => {
    expect(buildThreadListParams({
      cwd: "/repo",
      serviceNamePrefix: "dynamic-blueprint:",
    })).toEqual({
      cwd: "/repo",
      serviceNamePrefix: "dynamic-blueprint:",
      limit: 100,
      cursor: null,
    });

    expect(() =>
      validateThreadListResponse(
        {
          threads: [],
          complete: false,
          nextCursor: "page-2",
        },
        { cwd: "/repo", serviceNamePrefix: "dynamic-blueprint:" },
      ),
    ).toThrow(/pagination|complete/i);
  });

  test("thread/list filters by cwd and serviceName prefix", () => {
    const threads = validateThreadListResponse(
      {
        complete: true,
        nextCursor: null,
        threads: [
          {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
          },
          {
            id: "thread-2",
            cwd: "/other",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
          },
        ],
      },
      { cwd: "/repo", serviceNamePrefix: "dynamic-blueprint:" },
    );

    expect(threads.map((thread) => thread.threadId)).toEqual(["thread-1"]);
  });

  test("thread/list accepts app-server data array responses with null nextCursor", () => {
    const threads = validateThreadListResponse(
      {
        data: [
          {
            id: "thread-1",
            cwd: "/repo",
            serviceName: "dynamic-blueprint:run:execute:write-report:worker",
            status: "idle",
          },
        ],
        nextCursor: null,
      },
      { cwd: "/repo", serviceNamePrefix: "dynamic-blueprint:" },
    );

    expect(threads.map((thread) => thread.threadId)).toEqual(["thread-1"]);
  });

  test("plugin smoke binds plugin/list, plugin/read, and forceReload skills/list to current files", async () => {
    const fixture = await createPluginSmokeFixture();
    const result = await validatePluginSmokeResponses(
      fixture.responses,
      fixture.expected,
    );

    expect(result.pluginSmokeDigest).toMatch(/^sha256:/);
    expect(result.appServerUserAgent).toBe("Codex Desktop/test");
    expect(result.marketplaceRealpath).toBe(await realpath(fixture.marketplacePath));
    expect(result.sourceRealpath).toBe(await realpath(fixture.repoRoot));
    expect(result.manifestSha256).toMatch(/^sha256:/);
    expect(result.skills.map((skill) => skill.name).sort()).toEqual([
      "create-blueprint",
      "list-blueprints",
      "run-blueprint",
    ]);
    for (const skill of result.skills) {
      expect(skill.fileSha256).toMatch(/^sha256:/);
      expect(skill.description).toBe(skillDescriptions[skill.name]);
    }
    expect(
      buildPluginReadParams({
        marketplacePath: result.marketplacePath,
        pluginName: result.name,
      }),
    ).toEqual({
      marketplacePath: fixture.marketplacePath,
      pluginName: "planforge",
    });
    expect(
      buildPluginReadParams({
        marketplacePath: result.marketplacePath,
        pluginName: result.name,
      }),
    ).not.toHaveProperty("id");
  });

  test("plugin smoke rejects duplicate plugin/list candidates", async () => {
    const fixture = await createPluginSmokeFixture();
    const duplicate = clone(fixture.responses.pluginListResponse);
    duplicate.marketplaces.push(clone(duplicate.marketplaces[0]));

    await expect(
      validatePluginSmokeResponses(
        { ...fixture.responses, pluginListResponse: duplicate },
        fixture.expected,
      ),
    ).rejects.toThrow(/exactly one|duplicate/i);
  });

  test("plugin smoke rejects stale skills/list cache files even when frontmatter still matches", async () => {
    const fixture = await createPluginSmokeFixture();
    const staleCacheRoot = path.join(fixture.root, "stale-cache");
    const skillsListResponse = clone(fixture.responses.skillsListResponse);
    for (const skill of skillsListResponse.data[0].skills) {
      const rawName = skill.name.split(":").at(-1);
      const cachePath = path.join(staleCacheRoot, rawName, "SKILL.md");
      await mkdir(path.dirname(cachePath), { recursive: true });
      const currentPath = path.join(fixture.repoRoot, "skills", rawName, "SKILL.md");
      const body =
        rawName === "list-blueprints"
          ? `${await readFile(currentPath, "utf8")}\nStale cached implementation notes.\n`
          : await readFile(currentPath, "utf8");
      await writeFile(cachePath, body, "utf8");
      skill.path = cachePath;
    }

    await expect(
      validatePluginSmokeResponses(
        { ...fixture.responses, skillsListResponse },
        fixture.expected,
      ),
    ).rejects.toThrow(/failed_stale_plugin_cache/i);
  });

  test("plugin smoke rejects plugin/read metadata drift", async () => {
    const fixture = await createPluginSmokeFixture();
    const pluginReadResponse = clone(fixture.responses.pluginReadResponse);
    pluginReadResponse.plugin.skills[0].description = "old cached description";

    await expect(
      validatePluginSmokeResponses(
        { ...fixture.responses, pluginReadResponse },
        fixture.expected,
      ),
    ).rejects.toThrow(/failed_stale_plugin_cache/i);
  });

  test("plugin smoke rejects skills/list forceReload errors", async () => {
    const fixture = await createPluginSmokeFixture();
    const skillsListResponse = clone(fixture.responses.skillsListResponse);
    skillsListResponse.data[0].errors = ["forceReload failed"];

    await expect(
      validatePluginSmokeResponses(
        { ...fixture.responses, skillsListResponse },
        fixture.expected,
      ),
    ).rejects.toThrow(/failed_stale_plugin_cache|forceReload/i);
  });

  test("plugin smoke rejects missing app-server initialize evidence", async () => {
    const fixture = await createPluginSmokeFixture();

    await expect(
      validatePluginSmokeResponses(
        fixture.responses,
        { ...fixture.expected, appServerUserAgent: "unknown" },
      ),
    ).rejects.toThrow(/initialize\.userAgent|failed_stale_plugin_cache/i);

    await expect(
      validatePluginSmokeResponses(
        fixture.responses,
        { ...fixture.expected, appServerSchemaDigest: "" },
      ),
    ).rejects.toThrow(/schema digest|failed_stale_plugin_cache/i);
  });

  test("plugin smoke ignores unrelated skills/list errors from other plugins", async () => {
    const fixture = await createPluginSmokeFixture();
    const skillsListResponse = clone(fixture.responses.skillsListResponse);
    skillsListResponse.data[0].errors = [
      {
        path: path.join(fixture.root, "openai-curated", "other-plugin", "skills", "bad", "SKILL.md"),
        message: "invalid description",
      },
    ];

    await expect(
      validatePluginSmokeResponses(
        { ...fixture.responses, skillsListResponse },
        fixture.expected,
      ),
    ).resolves.toMatchObject({
      name: "planforge",
      installed: true,
      enabled: true,
    });
  });
});

const requiredPluginSkills = [
  "create-blueprint",
  "run-blueprint",
  "list-blueprints",
] as const;

const skillDescriptions: Record<(typeof requiredPluginSkills)[number], string> = {
  "create-blueprint":
    "Use when @planforge is mentioned for a new task: create a v4 DAG preview first, open preview.html, and wait for explicit approval before execution.",
  "run-blueprint":
    "Use when @planforge is asked to run an existing v4 plan.yaml: preview the DAG first and wait for explicit approval before execution.",
  "list-blueprints": "List local PlanForge runs and saved blueprint plans in this workspace.",
};

async function createPluginSmokeFixture(): Promise<{
  root: string;
  repoRoot: string;
  workspace: string;
  marketplacePath: string;
  responses: {
    pluginListResponse: any;
    pluginReadResponse: any;
    skillsListResponse: any;
  };
  expected: {
    pluginName: "planforge";
    cwd: string;
    expectedRepoRoot: string;
    expectedMarketplacePath: string;
    appServerUserAgent: string;
    appServerSchemaDigest: string;
  };
}> {
  const root = await mkdtemp(path.join(os.tmpdir(), "plugin-smoke-"));
  const repoRoot = path.join(root, "planforge");
  const workspace = path.join(root, "workspace");
  const marketplacePath = path.join(root, ".agents", "plugins", "marketplace.json");
  await mkdir(path.join(repoRoot, ".codex-plugin"), { recursive: true });
  await mkdir(workspace, { recursive: true });
  await mkdir(path.dirname(marketplacePath), { recursive: true });
  await writeFile(
    marketplacePath,
    JSON.stringify({ name: "personal", plugins: [{ name: "planforge" }] }),
    "utf8",
  );
  await writeFile(
    path.join(repoRoot, ".codex-plugin", "plugin.json"),
    JSON.stringify({
      name: "planforge",
      version: "0.1.0",
      interface: { displayName: "PlanForge" },
    }),
    "utf8",
  );
  for (const name of requiredPluginSkills) {
    const skillPath = path.join(repoRoot, "skills", name, "SKILL.md");
    await mkdir(path.dirname(skillPath), { recursive: true });
    await writeFile(
      skillPath,
      `---\nname: ${name}\ndescription: ${JSON.stringify(skillDescriptions[name])}\n---\n\nCurrent ${name} body.\n`,
      "utf8",
    );
  }

  const summary = {
    id: "planforge@personal",
    name: "planforge",
    source: {
      type: "local",
      path: repoRoot,
    },
    installed: true,
    enabled: true,
    interface: {
      displayName: "PlanForge",
      shortDescription: "Create approval-first, visible multi-agent plans in Codex.",
    },
  };
  const skillItems = requiredPluginSkills.map((name) => ({
    name: `planforge:${name}`,
    description: skillDescriptions[name],
    path: path.join(repoRoot, "skills", name, "SKILL.md"),
    enabled: true,
    interface: null,
  }));
  return {
    root,
    repoRoot,
    workspace,
    marketplacePath,
    responses: {
      pluginListResponse: {
        marketplaces: [
          {
            name: "personal",
            path: marketplacePath,
            interface: { displayName: "Personal" },
            plugins: [summary],
          },
        ],
      },
      pluginReadResponse: {
        plugin: {
          marketplaceName: "personal",
          marketplacePath,
          summary,
          description:
            "PlanForge turns @planforge task requests into approved, visible multi-agent plans before execution.",
          skills: skillItems,
          apps: [],
          mcpServers: [],
        },
      },
      skillsListResponse: {
        data: [
          {
            cwd: workspace,
            skills: skillItems.map((skill) => ({ ...skill, scope: "user" })),
            errors: [],
          },
        ],
      },
    },
    expected: {
      pluginName: "planforge",
      cwd: workspace,
      expectedRepoRoot: repoRoot,
      expectedMarketplacePath: marketplacePath,
      appServerUserAgent: "Codex Desktop/test",
      appServerSchemaDigest:
        "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    },
  };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
