import crypto from "node:crypto";
import { spawn, type ChildProcessByStdio } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { createInterface, type Interface } from "node:readline";
import YAML from "yaml";
import { defaultBlueprintModel } from "./runtime-contract.js";
import {
  buildAppServerEnv,
  prepareAppServerHome,
  type AppServerHomeEvidence,
} from "./isolation.js";

export type CodexTurnResult = {
  threadId: string;
  turnId: string;
  text: string;
  status: string;
};

export type VisibleTurnStarted = {
  threadId: string;
  turnId: string;
  effectiveThreadPolicyDigest: string;
  effectiveTurnPolicyDigest: string;
  effectiveSandboxPolicyDigest: string;
  appServerHomeRealpath?: string;
  appServerHomeBootstrapDigest?: string;
  appServerHomeContaminationPolicyDigest?: string;
  appServerHomeContaminationDigest?: string;
  sanitizedEnvAllowlistDigest?: string;
  codexExecutableDigest?: string | null;
};

export type DynamicBlueprintThreadSummary = {
  threadId: string;
  cwd: string;
  serviceName: string;
  status: string;
  latestTurnId?: string;
};

type ThreadListParams = {
  cwd: string;
  serviceNamePrefix: string;
  limit: 100;
  cursor: string | null;
};

export type DynamicBlueprintThreadRead = DynamicBlueprintThreadSummary & {
  latestTurnId: string;
  hasExtraTurnAfterControlledTurn: boolean;
  threadIdentityDigest: string;
  threadQuiescenceDigest: string;
  itemAuditDigest?: string;
  finalText?: string;
};

type CompletedItemEvidence = {
  id: string | null;
  type: string | null;
  status: string | null;
};

type PluginReadResult = {
  id: string;
  name: string;
  installed: true;
  enabled: true;
  marketplacePath: string;
  marketplaceRealpath: string;
  sourcePath: string;
  sourceRealpath: string;
  manifestSha256: string;
  appServerUserAgent: string;
  appServerSchemaDigest: string;
  pluginSmokeDigest: string;
  skills: PluginSmokeSkill[];
};

type PluginSmokeSkill = {
  name: "create-blueprint" | "run-blueprint" | "list-blueprints";
  path: string;
  pathRealpath: string;
  description: string;
  fileSha256: string;
  pluginReadPathRealpath: string;
  skillsListPathRealpath: string;
  skillsListFileSha256: string;
};

export type SandboxPolicy =
  | {
      type: "readOnly";
      access: {
        type: "restricted";
        includePlatformDefaults: false;
        readableRoots: string[];
      };
      networkAccess: false;
    }
  | {
      type: "workspaceWrite";
      writableRoots: string[];
      readOnlyAccess: {
        type: "restricted";
        includePlatformDefaults: false;
        readableRoots: string[];
      };
      networkAccess: false;
      excludeTmpdirEnvVar: true;
      excludeSlashTmp: true;
    };

export type RunVisibleTurnInput = {
  cwd: string;
  prompt: string;
  title?: string;
  model?: string;
  serviceName?: string;
  plannerMode?: boolean;
  baseInstructions?: string;
  developerInstructions?: string;
  sandboxPolicy?: SandboxPolicy;
  outputSchema?: unknown;
  onTurnStarted?: (started: VisibleTurnStarted) => Promise<void> | void;
};

export type CodexTurnRunner = {
  runVisibleTurn(input: RunVisibleTurnInput): Promise<CodexTurnResult>;
  listDynamicBlueprintThreads?(input: {
    cwd: string;
    serviceNamePrefix: string;
  }): Promise<DynamicBlueprintThreadSummary[]>;
  readDynamicBlueprintThread?(input: {
    threadId: string;
    expectedServiceName: string;
    controlledTurnId: string;
  }): Promise<DynamicBlueprintThreadRead>;
  close(): Promise<void>;
};

type ThreadStartParams = {
  cwd: string;
  ephemeral: boolean;
  approvalPolicy: "never";
  persistExtendedHistory: boolean;
  serviceName: string;
  baseInstructions?: string;
  developerInstructions?: string;
};

type TurnStartParams = {
  threadId: string;
  input: Array<{
    type: "text";
    text: string;
    text_elements: [];
  }>;
  cwd?: string;
  approvalPolicy: "never";
  sandboxPolicy: SandboxPolicy;
  outputSchema?: unknown;
  model: string | null;
};

type JsonRpcMessage = {
  id?: number;
  method?: string;
  params?: any;
  result?: any;
  error?: { code: number; message: string };
};

type PendingRequest = {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
};

type PendingTurn = {
  threadId: string;
  turnId: string;
  serviceName: string;
  deltas: string[];
  completedMessages: string[];
  completedItems: CompletedItemEvidence[];
  resolve: (value: CodexTurnResult) => void;
  reject: (error: Error) => void;
};

export class CodexAppServerClient implements CodexTurnRunner {
  private nextId = 1;
  private pendingRequests = new Map<number, PendingRequest>();
  private pendingTurns = new Map<string, PendingTurn>();
  private appServerUserAgent?: string;
  private appServerSchemaDigest?: string;

  private constructor(
    private readonly proc: ChildProcessByStdio<Writable, Readable, null>,
    private readonly lines: Interface,
    private readonly appServerHomeEvidence?: AppServerHomeEvidence,
  ) {
    this.lines.on("line", (line) => this.handleLine(line));
    this.proc.on("error", (error) => this.rejectAll(error));
    this.proc.on("exit", (code) => {
      if (code !== 0 && code !== null) {
        this.rejectAll(new Error(`codex app-server exited with code ${code}`));
      }
    });
  }

  static async start(input: { appServerHome?: string } = {}): Promise<CodexAppServerClient> {
    const appServerHomeEvidence = input.appServerHome
      ? await prepareAppServerHome(input.appServerHome, { requireAuth: true })
      : undefined;
    const proc = spawn("codex", ["app-server"], {
      stdio: ["pipe", "pipe", "inherit"],
      env: appServerHomeEvidence
        ? buildAppServerEnv(process.env, appServerHomeEvidence.appServerHomeRealpath)
        : process.env,
    });
    const lines = createInterface({ input: proc.stdout });
    const client = new CodexAppServerClient(proc, lines, appServerHomeEvidence);

    const initializeResult = await client.request("initialize", {
      clientInfo: {
        name: "planforge",
        title: "PlanForge",
        version: "0.1.0",
      },
      capabilities: {
        experimentalApi: true,
      },
    });
    client.appServerUserAgent = extractAppServerUserAgent(initializeResult);
    client.appServerSchemaDigest = sha256(canonicalJson(initializeResult));
    client.notify("initialized", {});

    return client;
  }

  async runVisibleTurn(input: RunVisibleTurnInput): Promise<CodexTurnResult> {
    const serviceName = input.serviceName ?? "dynamic-blueprint:ad-hoc";
    const threadResponse = await this.request(
      "thread/start",
      buildThreadStartParams({
        cwd: input.cwd,
        serviceName,
        baseInstructions: input.baseInstructions,
        developerInstructions: input.developerInstructions,
        plannerMode: input.plannerMode,
      }),
    );
    validateThreadStartResponse({
      response: threadResponse,
      expected: { cwd: input.cwd, serviceName, plannerMode: input.plannerMode === true },
    });
    const threadId = threadResponse.thread.id as string;
    await this.request("thread/name/set", { threadId, name: serviceName });
    await this.assertThreadIdentityAfterNameSet({
      threadId,
      cwd: input.cwd,
      serviceName,
    });

    const sandboxPolicy = input.sandboxPolicy ?? defaultReadOnlySandbox();
    const turnResponse = await this.request(
      "turn/start",
      buildTurnStartParams({
        threadId,
        cwd: input.cwd,
        prompt: input.prompt,
        sandboxPolicy,
        outputSchema: input.outputSchema,
        model: input.model,
      }),
    );
    validateTurnStartResponse({
      response: turnResponse,
      expected: {
        threadId,
        sandboxPolicy,
      },
    });
    const turnId = turnResponse.turn.id as string;
    await input.onTurnStarted?.({
      threadId,
      turnId,
      effectiveThreadPolicyDigest: sha256(canonicalJson(threadResponse.thread)),
      effectiveTurnPolicyDigest: sha256(canonicalJson(turnResponse.turn)),
      effectiveSandboxPolicyDigest: sha256(
        canonicalJson(
          turnResponse.turn.effectiveSandboxPolicy ?? {
            requestedSandboxPolicy: sandboxPolicy,
            appServerAck: "not-present",
          },
        ),
      ),
      appServerHomeRealpath: this.appServerHomeEvidence?.appServerHomeRealpath,
      appServerHomeBootstrapDigest:
        this.appServerHomeEvidence?.appServerHomeBootstrapDigest,
      appServerHomeContaminationPolicyDigest:
        this.appServerHomeEvidence?.appServerHomeContaminationPolicyDigest,
      appServerHomeContaminationDigest:
        this.appServerHomeEvidence?.appServerHomeContaminationDigest,
      sanitizedEnvAllowlistDigest:
        this.appServerHomeEvidence?.sanitizedEnvAllowlistDigest,
      codexExecutableDigest: this.appServerHomeEvidence?.codexExecutableDigest,
    });

    return await this.waitForTurn(threadId, turnId, serviceName);
  }

  async listDynamicBlueprintThreads(input: {
    cwd: string;
    serviceNamePrefix: string;
  }): Promise<DynamicBlueprintThreadSummary[]> {
    const result: DynamicBlueprintThreadSummary[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const response = await this.request(
        "thread/list",
        buildThreadListParams({ ...input, cursor }),
      );
      const threads = threadListItems(response);
      result.push(...normalizeThreadList(threads, input));
      if (threadListComplete(response)) {
        if (threadListNextCursor(response) !== null) {
          throw new Error("thread/list complete response must not include nextCursor");
        }
        return result;
      }
      const nextCursor = threadListNextCursor(response);
      if (typeof nextCursor !== "string" || !nextCursor) {
        throw new Error("thread/list pagination incomplete without nextCursor");
      }
      cursor = nextCursor;
    }
    throw new Error("thread/list pagination exceeded page budget");
  }

  async readDynamicBlueprintThread(input: {
    threadId: string;
    expectedServiceName: string;
    controlledTurnId: string;
  }): Promise<DynamicBlueprintThreadRead> {
    const response = await this.request("thread/read", {
      threadId: input.threadId,
      includeTurns: true,
    });
    return validateThreadReadResponse(response, input);
  }

  async readPluginInstallation(
    input:
      | string
      | {
          pluginName?: string;
          cwd?: string;
          expectedRepoRoot?: string;
          expectedMarketplacePath?: string;
        } = {},
  ): Promise<PluginReadResult> {
    const options = typeof input === "string" ? { pluginName: input } : input;
    const pluginName = options.pluginName ?? "planforge";
    const cwd = path.resolve(options.cwd ?? process.cwd());
    const expectedRepoRoot = path.resolve(options.expectedRepoRoot ?? process.cwd());
    const expectedMarketplacePath = path.resolve(
      options.expectedMarketplacePath ?? defaultPersonalMarketplacePath(),
    );
    const pluginListResponse = await this.request("plugin/list", {
      cwds: [cwd],
      forceRemoteSync: false,
    });
    const candidate = await selectPluginListCandidate(pluginListResponse, {
      pluginName,
      expectedMarketplacePath,
      expectedRepoRoot,
    });
    const pluginReadResponse = await this.request(
      "plugin/read",
      buildPluginReadParams({
        marketplacePath: candidate.marketplacePath,
        pluginName: candidate.pluginName,
      }),
    );
    const skillsListResponse = await this.request("skills/list", {
      cwds: [cwd],
      forceReload: true,
    });
    return await validatePluginSmokeResponses(
      { pluginListResponse, pluginReadResponse, skillsListResponse },
      {
        pluginName,
        cwd,
        expectedRepoRoot,
        expectedMarketplacePath,
        appServerUserAgent: this.appServerUserAgent ?? "",
        appServerSchemaDigest: this.appServerSchemaDigest ?? "",
      },
    );
  }

  async close(): Promise<void> {
    this.lines.close();
    if (!this.proc.killed) {
      this.proc.kill();
    }
  }

  private request(method: string, params: unknown): Promise<any> {
    const id = this.nextId++;
    const message = { id, method, params };
    return new Promise((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify(message)}\n`);
    });
  }

  private notify(method: string, params: unknown): void {
    this.proc.stdin.write(`${JSON.stringify({ method, params })}\n`);
  }

  private waitForTurn(
    threadId: string,
    turnId: string,
    serviceName: string,
  ): Promise<CodexTurnResult> {
    return new Promise((resolve, reject) => {
      this.pendingTurns.set(turnId, {
        threadId,
        turnId,
        serviceName,
        deltas: [],
        completedMessages: [],
        completedItems: [],
        resolve,
        reject,
      });
    });
  }

  private handleLine(line: string): void {
    if (!line.trim()) return;

    let message: JsonRpcMessage;
    try {
      message = JSON.parse(line) as JsonRpcMessage;
    } catch {
      return;
    }

    if (message.id !== undefined) {
      const pending = this.pendingRequests.get(message.id);
      if (!pending) return;
      this.pendingRequests.delete(message.id);
      if (message.error) {
        pending.reject(new Error(message.error.message));
      } else {
        pending.resolve(message.result);
      }
      return;
    }

    this.handleNotification(message);
  }

  private handleNotification(message: JsonRpcMessage): void {
    if (message.method === "item/agentMessage/delta") {
      const turn = this.pendingTurns.get(message.params.turnId);
      if (turn) turn.deltas.push(message.params.delta);
      return;
    }

    if (message.method === "item/completed") {
      const turn = this.pendingTurns.get(message.params.turnId);
      if (turn) {
        turn.completedItems.push(normalizeCompletedItemEvidence(message.params.item));
        if (
          message.params.item?.type === "agentMessage" &&
          typeof message.params.item.text === "string"
        ) {
          turn.completedMessages.push(message.params.item.text);
        }
      }
      return;
    }

    if (message.method === "turn/completed") {
      const turnId = message.params.turn.id as string;
      const turn = this.pendingTurns.get(turnId);
      if (!turn) return;
      this.pendingTurns.delete(turnId);
      void this.resolveCompletedTurn({
        turn,
        status: message.params.turn.status,
      }).catch((error) => turn.reject(error));
    }
  }

  private async resolveCompletedTurn(input: {
    turn: PendingTurn;
    status: string;
  }): Promise<void> {
    const read = await this.readCompletedTurnAudit({
      turn: input.turn,
      requireFinalAgentMessageText: input.turn.completedMessages.length === 0,
    });
    const recoveredText = input.turn.completedMessages.length ? null : read.finalText ?? null;
    const text = resolveTurnCompletedText({
      completedMessages: input.turn.completedMessages,
      recoveredText,
      deltaText: input.turn.deltas.join(""),
    });
    input.turn.resolve({
      threadId: input.turn.threadId,
      turnId: input.turn.turnId,
      text,
      status: input.status,
    });
  }

  private async readCompletedTurnAudit(input: {
    turn: PendingTurn;
    requireFinalAgentMessageText: boolean;
  }): Promise<DynamicBlueprintThreadRead> {
    const response = await this.request("thread/read", {
      threadId: input.turn.threadId,
      includeTurns: true,
    });
    return validateThreadReadResponse(response, {
      threadId: input.turn.threadId,
      expectedServiceName: input.turn.serviceName,
      controlledTurnId: input.turn.turnId,
      requireFinalAgentMessageText: input.requireFinalAgentMessageText,
      completedItemsFromEventStream: input.turn.completedItems,
    });
  }

  private async assertThreadIdentityAfterNameSet(input: {
    threadId: string;
    cwd: string;
    serviceName: string;
  }): Promise<void> {
    const response = await this.request("thread/read", {
      threadId: input.threadId,
      includeTurns: false,
    });
    validateThreadIdentityResponse(response, input);
  }

  private rejectAll(error: Error): void {
    for (const pending of this.pendingRequests.values()) pending.reject(error);
    for (const pending of this.pendingTurns.values()) pending.reject(error);
    this.pendingRequests.clear();
    this.pendingTurns.clear();
  }
}

export function buildThreadStartParams(input: {
  cwd: string;
  serviceName: string;
  baseInstructions?: string;
  developerInstructions?: string;
  plannerMode?: boolean;
}): ThreadStartParams {
  void input.plannerMode;
  return {
    cwd: input.cwd,
    ephemeral: false,
    approvalPolicy: "never",
    persistExtendedHistory: true,
    serviceName: input.serviceName,
    baseInstructions: input.baseInstructions,
    developerInstructions: input.developerInstructions,
  };
}

export function buildTurnStartParams(input: {
  threadId: string;
  cwd: string;
  prompt: string;
  sandboxPolicy: SandboxPolicy;
  outputSchema?: unknown;
  model?: string;
}): TurnStartParams {
  return {
    threadId: input.threadId,
    input: [
      {
        type: "text",
        text: input.prompt,
        text_elements: [],
      },
    ],
    cwd: input.cwd,
    approvalPolicy: "never",
    sandboxPolicy: input.sandboxPolicy,
    outputSchema: input.outputSchema,
    model: input.model ?? defaultBlueprintModel,
  };
}

export function buildThreadListParams(input: {
  cwd: string;
  serviceNamePrefix: string;
  cursor?: string | null;
}): ThreadListParams {
  return {
    cwd: input.cwd,
    serviceNamePrefix: input.serviceNamePrefix,
    limit: 100,
    cursor: input.cursor ?? null,
  };
}

export function validateThreadStartResponse(input: {
  response: any;
  expected: { cwd: string; serviceName: string; plannerMode?: boolean };
}): void {
  const thread = input.response?.thread;
  void input.expected.plannerMode;
  if (!thread?.id) throw new Error("thread/start response missing thread.id");
  if (thread.cwd !== undefined && thread.cwd !== input.expected.cwd) {
    throw new Error("thread/start cwd drift");
  }
  if (thread.serviceName !== undefined && thread.serviceName !== input.expected.serviceName) {
    throw new Error("thread/start serviceName drift");
  }
  if (thread.ephemeral !== undefined && thread.ephemeral !== false) {
    throw new Error("thread/start ephemeral must be false for auditable workflow threads");
  }
  const approvalPolicy = thread.approvalPolicy ?? input.response?.approvalPolicy;
  if (approvalPolicy !== undefined && approvalPolicy !== "never") {
    throw new Error("thread/start approvalPolicy must be never");
  }
  if (
    thread.persistExtendedHistory !== undefined &&
    thread.persistExtendedHistory !== true
  ) {
    throw new Error("thread/start persistExtendedHistory must be true");
  }
}

function validateThreadIdentityResponse(
  response: any,
  expected: { threadId: string; cwd: string; serviceName: string },
): void {
  const thread = response?.thread ?? response;
  const threadId = thread?.threadId ?? thread?.id;
  if (threadId !== expected.threadId) {
    throw new Error("thread/read identity threadId mismatch");
  }
  if (thread.cwd !== undefined && thread.cwd !== expected.cwd) {
    throw new Error("thread/read identity cwd drift");
  }
  const serviceName =
    typeof thread?.serviceName === "string"
      ? thread.serviceName
      : typeof thread?.name === "string"
        ? thread.name
        : undefined;
  if (serviceName !== expected.serviceName) {
    throw new Error("thread/read identity serviceName mismatch");
  }
}

export function validateTurnStartResponse(input: {
  response: any;
  expected: {
    threadId: string;
    sandboxPolicy?: SandboxPolicy;
  };
}): void {
  const turn = input.response?.turn;
  if (!turn?.id) throw new Error("turn/start response missing turn.id");
  if (turn.threadId !== undefined && turn.threadId !== input.expected.threadId) {
    throw new Error("turn/start threadId mismatch");
  }
  if (turn.approvalPolicy !== undefined && turn.approvalPolicy !== "never") {
    throw new Error("turn/start approvalPolicy must be never");
  }
  if (turn.includeWorkspaceContext !== undefined && turn.includeWorkspaceContext !== false) {
    throw new Error("turn/start includeWorkspaceContext must be false");
  }
  if (input.expected.sandboxPolicy && turn.effectiveSandboxPolicy) {
    assertSandboxPolicyAck({
      expected: input.expected.sandboxPolicy,
      actual: turn.effectiveSandboxPolicy,
    });
  }
  const policy = turn.effectiveToolPolicy;
  if (policy) {
    if (policy.type !== "restricted") {
      throw new Error("turn/start effectiveToolPolicy must be restricted");
    }
    const exposedFamilies = new Set<string>(policy.exposedToolFamilies ?? []);
    const forbidden = [
      "shell",
      "exec",
      "web",
      "network",
      "browser",
      "mcp",
      "computer-use",
      "memory",
      "plugin-install",
      "thread-control",
      "multi-agent",
    ];
    for (const family of forbidden) {
      if (exposedFamilies.has(family)) {
        throw new Error(`forbidden tool family exposed: ${family}`);
      }
    }
  }
}

function assertSandboxPolicyAck(input: {
  expected: SandboxPolicy;
  actual: any;
}): void {
  if (input.actual.type !== input.expected.type) {
    throw new Error("turn/start effectiveSandboxPolicy type drift");
  }
  if (input.expected.type === "readOnly") {
    if (
      input.actual.access?.type !== "restricted" ||
      input.actual.access.includePlatformDefaults !== false ||
      input.actual.networkAccess !== false ||
      !sameStringSet(
        input.actual.access.readableRoots,
        input.expected.access.readableRoots,
      )
    ) {
      throw new Error("turn/start readOnly readableRoots drift");
    }
    return;
  }
  if (input.actual.networkAccess !== false) {
    throw new Error("turn/start workspaceWrite networkAccess must be false");
  }
  if (input.actual.excludeTmpdirEnvVar !== true || input.actual.excludeSlashTmp !== true) {
    throw new Error("turn/start workspaceWrite tmp exclusions must be true");
  }
  if (!sameStringSet(input.actual.writableRoots, input.expected.writableRoots)) {
    throw new Error("turn/start workspaceWrite writableRoots drift");
  }
  if (
    input.actual.readOnlyAccess?.type !== "restricted" ||
    input.actual.readOnlyAccess.includePlatformDefaults !== false ||
    !sameStringSet(
      input.actual.readOnlyAccess.readableRoots,
      input.expected.readOnlyAccess.readableRoots,
    )
  ) {
    throw new Error("turn/start workspaceWrite readableRoots drift");
  }
}

function sameStringSet(actual: unknown, expected: string[]): boolean {
  return (
    Array.isArray(actual) &&
    actual.every((item) => typeof item === "string") &&
    actual.length === expected.length &&
    [...actual].sort().join("\n") === [...expected].sort().join("\n")
  );
}

function defaultReadOnlySandbox(): SandboxPolicy {
  return {
    type: "readOnly",
    access: { type: "restricted", includePlatformDefaults: false, readableRoots: [] },
    networkAccess: false,
  };
}

export function validateThreadListResponse(
  response: any,
  expected: { cwd: string; serviceNamePrefix: string },
): DynamicBlueprintThreadSummary[] {
  const threads = threadListItems(response);
  if (!threadListComplete(response)) {
    throw new Error("thread/list response must prove pagination complete");
  }
  if (threadListNextCursor(response) !== null) {
    throw new Error("thread/list complete response must not include nextCursor");
  }
  return normalizeThreadList(threads, expected);
}

function threadListItems(response: any): any[] {
  if (Array.isArray(response?.threads)) return response.threads;
  if (Array.isArray(response?.data)) return response.data;
  throw new Error("thread/list response missing threads[]");
}

function threadListNextCursor(response: any): string | null {
  if (response?.nextCursor === null || response?.nextCursor === undefined) return null;
  return typeof response.nextCursor === "string" ? response.nextCursor : "";
}

function threadListComplete(response: any): boolean {
  if (response?.complete === true) return true;
  return Array.isArray(response?.data) && response.nextCursor === null;
}

export function validateThreadReadResponse(
  response: any,
  expected: {
    threadId: string;
    expectedServiceName: string;
    controlledTurnId: string;
    requireFinalAgentMessageText?: boolean;
    completedItemsFromEventStream?: CompletedItemEvidence[];
  },
): DynamicBlueprintThreadRead {
  const thread = response?.thread ?? response;
  const summary = normalizeThreadSummary(thread);
  if (summary.threadId !== expected.threadId) {
    throw new Error("thread/read threadId mismatch");
  }
  if (summary.serviceName !== expected.expectedServiceName) {
    throw new Error("thread/read serviceName mismatch");
  }
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  if (!turns.length) throw new Error("thread/read requires complete turn summary");
  for (const [index, turn] of turns.entries()) {
    if (typeof turn?.id !== "string" || typeof turn?.status !== "string") {
      throw new Error(`thread/read turn summary incomplete at index ${index}`);
    }
  }
  const latestTurn = getLatestTurn(thread, turns);
  const latestTurnId =
    typeof thread.latestTurnId === "string"
      ? thread.latestTurnId
      : typeof latestTurn?.id === "string"
        ? latestTurn.id
        : summary.latestTurnId;
  if (!latestTurnId) throw new Error("thread/read latest turn missing");
  const controlledIndex = turns.findIndex((turn: any) => turn?.id === expected.controlledTurnId);
  const latestIndex = turns.findIndex((turn: any) => turn?.id === latestTurnId);
  if (controlledIndex < 0) throw new Error("thread/read controlled turn missing from summary");
  if (latestIndex < 0) throw new Error("thread/read latest turn missing from summary");
  const hasExtraTurnAfterControlledTurn =
    latestTurnId !== expected.controlledTurnId ||
    (controlledIndex >= 0 && latestIndex > controlledIndex);
  const itemAuditDigest = assertNoSideEffectItems({
    turn: getControlledTurnForItemAudit(thread, turns, expected.controlledTurnId),
    completedItemsFromEventStream: expected.completedItemsFromEventStream,
  });
  const finalText = expected.requireFinalAgentMessageText
    ? extractFinalAgentMessageText(thread, expected.controlledTurnId)
    : undefined;
  return {
    ...summary,
    latestTurnId,
    hasExtraTurnAfterControlledTurn,
    itemAuditDigest,
    finalText,
    threadIdentityDigest:
      typeof thread.threadIdentityDigest === "string"
        ? thread.threadIdentityDigest
        : sha256(canonicalJson({ threadId: summary.threadId, cwd: summary.cwd, serviceName: summary.serviceName })),
    threadQuiescenceDigest:
      typeof thread.threadQuiescenceDigest === "string"
        ? thread.threadQuiescenceDigest
        : sha256(canonicalJson({ threadId: summary.threadId, latestTurnId, status: summary.status })),
  };
}

function getControlledTurnForItemAudit(
  thread: any,
  turns: any[],
  controlledTurnId: string,
): any {
  const latestTurn = getLatestTurn(thread, turns);
  if (latestTurn?.id === controlledTurnId) return latestTurn;
  return turns.find((turn: any) => turn?.id === controlledTurnId);
}

function assertNoSideEffectItems(input: {
  turn: any;
  completedItemsFromEventStream?: CompletedItemEvidence[];
}): string {
  const turn = input.turn;
  if (!Array.isArray(turn?.items)) {
    throw new Error("thread/read item completeness proof missing");
  }
  if (turn.itemsComplete === false) {
    throw new Error("thread/read item completeness proof missing");
  }
  if (turn.itemCount !== undefined && turn.itemCount !== turn.items.length) {
    throw new Error("thread/read item completeness count mismatch");
  }
  const itemCompletenessProof =
    turn.itemsComplete === true
      ? "itemsComplete:true"
      : turn.itemCount === turn.items.length
        ? "itemCount:matches-items-length"
        : "public-thread-read-includeTurns-items-array";
  const forbidden = new Set(["commandExecution", "mcpToolCall", "fileChange"]);
  const safe = new Set([
    "agentMessage",
    "assistantMessage",
    "developerMessage",
    "metadata",
    "note",
    "plan",
    "reasoning",
    "systemMessage",
    "taskList",
    "todoList",
    "userMessage",
  ]);
  const sideEffectPattern =
    /(browser|command|computer|exec|file|mcp|memory|network|plugin|shell|subagent|thread|tool|web)/i;
  const auditedItems = [];
  const items = turn.items;
  for (const [index, item] of items.entries()) {
    if (typeof item?.id !== "string" || !item.id) {
      throw new Error(`thread/read item completeness id missing at latestTurn.items[${index}]`);
    }
    const type = item?.type;
    if (typeof type !== "string") {
      throw new Error(`thread/read unknown item type at latestTurn.items[${index}]`);
    }
    auditedItems.push({
      index,
      id: item.id,
      type,
      status: typeof item?.status === "string" ? item.status : null,
    });
    if (forbidden.has(type) || sideEffectPattern.test(type)) {
      throw new DynamicBlueprintSideEffectItemError(
        `thread/read side-effect item forbidden at latestTurn.items[${index}]`,
        auditedItems,
      );
    }
    if (!safe.has(type)) {
      throw new DynamicBlueprintSideEffectItemError(
        `thread/read unknown item type at latestTurn.items[${index}]`,
        auditedItems,
      );
    }
  }
  reconcileEventStreamCompletedItems({
    completedItemsFromEventStream: input.completedItemsFromEventStream ?? [],
    threadReadItems: auditedItems,
  });
  return sha256(
    canonicalJson({
      schemaVersion: "codex.dynamicBlueprint.noToolItemAudit.v1",
      turnId: typeof turn?.id === "string" ? turn.id : null,
      itemCount: items.length,
      itemCompletenessProof,
      auditedItems,
      completedItemsFromEventStream: input.completedItemsFromEventStream ?? [],
    }),
  );
}

function reconcileEventStreamCompletedItems(input: {
  completedItemsFromEventStream: CompletedItemEvidence[];
  threadReadItems: Array<{
    index: number;
    id: string;
    type: string;
    status: string | null;
  }>;
}): void {
  const readById = new Map(input.threadReadItems.map((item) => [item.id, item]));
  for (const [index, eventItem] of input.completedItemsFromEventStream.entries()) {
    if (!eventItem.id || !eventItem.type) {
      throw new Error(`event stream completed item evidence incomplete at index ${index}`);
    }
    if (isForbiddenItemType(eventItem.type)) {
      throw new DynamicBlueprintSideEffectItemError(
        `event stream side-effect item forbidden at completedItems[${index}]`,
        {
          completedItemsFromEventStream: input.completedItemsFromEventStream,
          threadReadItems: input.threadReadItems,
        },
      );
    }
    const readItem = readById.get(eventItem.id);
    if (!readItem) {
      // Public app-server may persist safe completed items under normalized ids.
      continue;
    }
    if (readItem.type !== eventItem.type) {
      throw new Error(`event stream completed item type drift: ${eventItem.id}`);
    }
    if (eventItem.status && readItem.status && eventItem.status !== readItem.status) {
      throw new Error(`event stream completed item status drift: ${eventItem.id}`);
    }
  }
}

function isForbiddenItemType(type: string): boolean {
  const forbidden = new Set(["commandExecution", "mcpToolCall", "fileChange"]);
  const safe = new Set([
    "agentMessage",
    "assistantMessage",
    "developerMessage",
    "metadata",
    "note",
    "plan",
    "reasoning",
    "systemMessage",
    "taskList",
    "todoList",
    "userMessage",
  ]);
  const sideEffectPattern =
    /(browser|command|computer|exec|file|mcp|memory|network|plugin|shell|subagent|thread|tool|web)/i;
  return forbidden.has(type) || sideEffectPattern.test(type) || !safe.has(type);
}

function normalizeCompletedItemEvidence(item: any): CompletedItemEvidence {
  return {
    id: typeof item?.id === "string" ? item.id : null,
    type: typeof item?.type === "string" ? item.type : null,
    status: typeof item?.status === "string" ? item.status : null,
  };
}

class DynamicBlueprintSideEffectItemError extends Error {
  readonly sideEffectEvidenceDigest: string;
  readonly sideEffectEvidence: unknown;

  constructor(message: string, evidence: unknown) {
    super(message);
    this.name = "DynamicBlueprintSideEffectItemError";
    this.sideEffectEvidence = {
      schemaVersion: "codex.dynamicBlueprint.sideEffectEvidence.v1",
      evidence,
    };
    this.sideEffectEvidenceDigest = sha256(
      canonicalJson(this.sideEffectEvidence),
    );
  }
}

export function isDynamicBlueprintSideEffectItemError(
  error: unknown,
): error is DynamicBlueprintSideEffectItemError {
  return error instanceof DynamicBlueprintSideEffectItemError;
}

export function resolveTurnCompletedText(input: {
  completedMessages: string[];
  recoveredText: string | null;
  deltaText?: string;
}): string {
  const completedMessages = input.completedMessages.filter((message) => message.length > 0);
  if (completedMessages.length) return completedMessages.join("\n\n");
  if (input.recoveredText) return input.recoveredText;
  throw new Error("final agentMessage text missing; delta-only output is not trusted");
}

function extractFinalAgentMessageText(thread: any, controlledTurnId: string): string {
  const turns = Array.isArray(thread.turns) ? thread.turns : [];
  const latestTurn = getLatestTurn(thread, turns);
  if (latestTurn?.id !== controlledTurnId) {
    throw new Error("thread/read final text latestTurn mismatch");
  }
  const items = latestTurn.items;
  if (!Array.isArray(items)) {
    throw new Error("thread/read final text recovery missing latestTurn.items");
  }
  const messages = items
    .filter((item: any) => item?.type === "agentMessage" && typeof item.text === "string")
    .map((item: any) => item.text)
    .filter((text: string) => text.length > 0);
  if (!messages.length) throw new Error("thread/read final agentMessage text missing");
  return messages.join("\n\n");
}

function getLatestTurn(thread: any, turns: any[]): any {
  if (thread.latestTurn) return thread.latestTurn;
  return turns.at(-1);
}

function normalizeThreadList(
  threads: any[],
  expected: { cwd: string; serviceNamePrefix: string },
): DynamicBlueprintThreadSummary[] {
  return threads
    .map((thread) => normalizeThreadSummary(thread))
    .filter(
      (thread) =>
        thread.cwd === expected.cwd && thread.serviceName.startsWith(expected.serviceNamePrefix),
    );
}

const requiredPluginSkills = [
  "create-blueprint",
  "run-blueprint",
  "list-blueprints",
] as const;

type RequiredPluginSkill = (typeof requiredPluginSkills)[number];

type PluginSmokeExpected = {
  pluginName: string;
  cwd: string;
  expectedRepoRoot: string;
  expectedMarketplacePath: string;
  appServerUserAgent: string;
  appServerSchemaDigest: string;
};

type PluginListCandidate = {
  pluginId: string;
  pluginName: string;
  marketplaceName: string;
  marketplacePath: string;
  marketplaceRealpath: string;
  sourcePath: string;
  sourceRealpath: string;
  summary: any;
};

export function buildPluginReadParams(input: {
  marketplacePath: string;
  pluginName: string;
}): { marketplacePath: string; pluginName: string } {
  if (!input.marketplacePath) throw new Error("plugin/read marketplacePath is required");
  if (!input.pluginName) throw new Error("plugin/read pluginName is required");
  return {
    marketplacePath: input.marketplacePath,
    pluginName: input.pluginName,
  };
}

export async function validatePluginSmokeResponses(
  responses: {
    pluginListResponse: any;
    pluginReadResponse: any;
    skillsListResponse: any;
  },
  expected: PluginSmokeExpected,
): Promise<PluginReadResult> {
  if (!expected.appServerUserAgent || expected.appServerUserAgent === "unknown") {
    throw stalePluginCacheError("app-server initialize.userAgent missing");
  }
  if (!/^sha256:[a-f0-9]{64}$/.test(expected.appServerSchemaDigest)) {
    throw stalePluginCacheError("app-server initialize schema digest missing");
  }
  const candidate = await selectPluginListCandidate(responses.pluginListResponse, expected);
  const plugin = responses.pluginReadResponse?.plugin ?? responses.pluginReadResponse;
  const summary = plugin?.summary ?? plugin;
  if (!plugin || !summary) throw stalePluginCacheError("plugin/read response missing plugin");
  if (summary.name !== expected.pluginName) {
    throw stalePluginCacheError("plugin/read plugin name mismatch");
  }
  if (typeof summary.id !== "string" || !summary.id.startsWith(`${expected.pluginName}@`)) {
    throw stalePluginCacheError("plugin/read plugin id mismatch");
  }
  if (summary.installed !== true) {
    throw stalePluginCacheError("plugin/read installed must be true");
  }
  if (summary.enabled !== true) {
    throw stalePluginCacheError("plugin/read enabled must be true");
  }
  const pluginReadMarketplacePath = requiredString(
    plugin.marketplacePath,
    "plugin/read marketplacePath missing",
  );
  const pluginReadMarketplaceRealpath = await realpath(pluginReadMarketplacePath);
  if (pluginReadMarketplaceRealpath !== candidate.marketplaceRealpath) {
    throw stalePluginCacheError("plugin/read marketplace realpath mismatch");
  }
  const pluginReadSourcePath = pluginSourcePath(summary);
  const pluginReadSourceRealpath = await realpath(resolveAppServerSourcePath(pluginReadSourcePath));
  if (pluginReadSourceRealpath !== candidate.sourceRealpath) {
    throw stalePluginCacheError("plugin/read source realpath mismatch");
  }

  const manifestPath = path.join(candidate.sourceRealpath, ".codex-plugin", "plugin.json");
  const manifestRaw = await readFile(manifestPath, "utf8");
  const manifestSha256 = sha256(manifestRaw);
  const manifest = JSON.parse(manifestRaw) as { name?: unknown };
  if (manifest.name !== expected.pluginName) {
    throw stalePluginCacheError("manifest plugin name mismatch");
  }

  const pluginReadSkills = indexSkills(
    requiredArray(plugin.skills, "plugin/read skills[] missing"),
    expected.pluginName,
    "plugin/read",
  );
  const skillsListSkills = await selectSkillsListSkills(
    responses.skillsListResponse,
    expected,
  );
  const resultSkills: PluginSmokeSkill[] = [];
  for (const skillName of requiredPluginSkills) {
    const sourceSkillPath = path.join(candidate.sourceRealpath, "skills", skillName, "SKILL.md");
    const sourceSkillRealpath = await realpath(sourceSkillPath);
    const sourceSkillRaw = await readFile(sourceSkillPath, "utf8");
    const sourceSkillSha256 = sha256(sourceSkillRaw);
    const frontmatter = parseSkillFrontmatter(sourceSkillRaw, sourceSkillPath);
    if (frontmatter.name !== skillName) {
      throw stalePluginCacheError(`current SKILL.md name mismatch for ${skillName}`);
    }

    const pluginReadSkill = requiredMapEntry(pluginReadSkills, skillName, "plugin/read");
    assertSkillMetadataCurrent({
      source: "plugin/read",
      skill: pluginReadSkill,
      pluginName: expected.pluginName,
      skillName,
      expectedDescription: frontmatter.description,
    });
    const pluginReadPath = requiredString(
      pluginReadSkill.path,
      `plugin/read skill path missing for ${skillName}`,
    );
    const pluginReadPathRealpath = await realpath(pluginReadPath);
    if (pluginReadPathRealpath !== sourceSkillRealpath) {
      throw stalePluginCacheError(`plugin/read skill path mismatch for ${skillName}`);
    }

    const skillsListSkill = requiredMapEntry(skillsListSkills, skillName, "skills/list");
    assertSkillMetadataCurrent({
      source: "skills/list",
      skill: skillsListSkill,
      pluginName: expected.pluginName,
      skillName,
      expectedDescription: frontmatter.description,
    });
    if (
      canonicalJson(pluginReadSkill.interface ?? null) !==
      canonicalJson(skillsListSkill.interface ?? null)
    ) {
      throw stalePluginCacheError(`skill interface metadata mismatch for ${skillName}`);
    }
    const skillsListPath = requiredString(
      skillsListSkill.path,
      `skills/list skill path missing for ${skillName}`,
    );
    const skillsListPathRealpath = await realpath(skillsListPath);
    const skillsListFileSha256 = sha256(await readFile(skillsListPath, "utf8"));
    if (skillsListFileSha256 !== sourceSkillSha256) {
      throw stalePluginCacheError(`skills/list file sha mismatch for ${skillName}`);
    }
    resultSkills.push({
      name: skillName,
      path: sourceSkillPath,
      pathRealpath: sourceSkillRealpath,
      description: frontmatter.description,
      fileSha256: sourceSkillSha256,
      pluginReadPathRealpath,
      skillsListPathRealpath,
      skillsListFileSha256,
    });
  }

  const smokePreimage = {
    schemaVersion: "codex.dynamicBlueprint.pluginSmoke.v1",
    pluginId: candidate.pluginId,
    pluginName: expected.pluginName,
    marketplacePath: candidate.marketplacePath,
    marketplaceRealpath: candidate.marketplaceRealpath,
    sourcePath: candidate.sourcePath,
    sourceRealpath: candidate.sourceRealpath,
    manifestSha256,
    appServerUserAgent: expected.appServerUserAgent,
    appServerSchemaDigest: expected.appServerSchemaDigest,
    skills: resultSkills.map((skill) => ({
      name: skill.name,
      pathRealpath: skill.pathRealpath,
      fileSha256: skill.fileSha256,
      pluginReadPathRealpath: skill.pluginReadPathRealpath,
      skillsListPathRealpath: skill.skillsListPathRealpath,
      skillsListFileSha256: skill.skillsListFileSha256,
      description: skill.description,
    })),
    pluginReadInterfaceDigest: sha256(canonicalJson(summary.interface ?? null)),
  };

  return {
    id: candidate.pluginId,
    name: expected.pluginName,
    installed: true,
    enabled: true,
    marketplacePath: candidate.marketplacePath,
    marketplaceRealpath: candidate.marketplaceRealpath,
    sourcePath: candidate.sourcePath,
    sourceRealpath: candidate.sourceRealpath,
    manifestSha256,
    appServerUserAgent: expected.appServerUserAgent,
    appServerSchemaDigest: expected.appServerSchemaDigest,
    pluginSmokeDigest: sha256(canonicalJson(smokePreimage)),
    skills: resultSkills,
  };
}

async function selectPluginListCandidate(
  response: any,
  expected: {
    pluginName: string;
    expectedMarketplacePath: string;
    expectedRepoRoot: string;
  },
): Promise<PluginListCandidate> {
  const expectedMarketplaceRealpath = await realpath(expected.expectedMarketplacePath);
  const expectedRepoRootRealpath = await realpath(expected.expectedRepoRoot);
  const marketplaces = pluginListMarketplaces(response);
  const matches: Array<{ marketplace: any; summary: any }> = [];
  for (const marketplace of marketplaces) {
    for (const summary of Array.isArray(marketplace?.plugins) ? marketplace.plugins : []) {
      if (pluginSummaryMatchesName(summary, expected.pluginName)) {
        matches.push({ marketplace, summary });
      }
    }
  }
  if (matches.length !== 1) {
    throw new Error(
      `plugin/list must expose exactly one ${expected.pluginName} candidate; found ${matches.length}`,
    );
  }
  const { marketplace, summary } = matches[0];
  if (summary.installed !== true) {
    throw stalePluginCacheError("plugin/list installed must be true");
  }
  if (summary.enabled !== true) {
    throw stalePluginCacheError("plugin/list enabled must be true");
  }
  const marketplacePath = requiredString(
    marketplace.path,
    "plugin/list marketplace path missing",
  );
  const marketplaceRealpath = await realpath(marketplacePath);
  if (marketplaceRealpath !== expectedMarketplaceRealpath) {
    throw stalePluginCacheError("plugin/list marketplace realpath mismatch");
  }
  const sourcePath = pluginSourcePath(summary);
  const sourceRealpath = await realpath(resolveAppServerSourcePath(sourcePath));
  if (sourceRealpath !== expectedRepoRootRealpath) {
    throw stalePluginCacheError("plugin/list source realpath mismatch");
  }
  return {
    pluginId: requiredString(summary.id, "plugin/list plugin id missing"),
    pluginName: requiredString(summary.name, "plugin/list plugin name missing"),
    marketplaceName: requiredString(marketplace.name, "plugin/list marketplace name missing"),
    marketplacePath,
    marketplaceRealpath,
    sourcePath,
    sourceRealpath,
    summary,
  };
}

function pluginListMarketplaces(response: any): any[] {
  if (Array.isArray(response?.marketplaces)) return response.marketplaces;
  if (Array.isArray(response?.data)) return response.data;
  if (Array.isArray(response)) return response;
  throw new Error("plugin/list response missing marketplaces[]");
}

function pluginSummaryMatchesName(summary: any, pluginName: string): boolean {
  return (
    summary?.name === pluginName ||
    summary?.id === pluginName ||
    (typeof summary?.id === "string" && summary.id.startsWith(`${pluginName}@`))
  );
}

function pluginSourcePath(summary: any): string {
  const source = summary?.source;
  if (typeof source?.path === "string") return source.path;
  if (typeof source?.source?.path === "string") return source.source.path;
  throw stalePluginCacheError("plugin source path missing");
}

function resolveAppServerSourcePath(sourcePath: string): string {
  if (path.isAbsolute(sourcePath)) return sourcePath;
  const home = process.env.HOME;
  if (!home) return path.resolve(sourcePath);
  return path.resolve(home, sourcePath);
}

function indexSkills(
  skills: any[],
  pluginName: string,
  source: string,
): Map<RequiredPluginSkill, any> {
  const result = new Map<RequiredPluginSkill, any>();
  for (const skill of skills) {
    const rawName = typeof skill === "string" ? skill : skill?.name;
    const normalized = normalizePluginSkillName(rawName, pluginName);
    if (!isRequiredPluginSkill(normalized)) continue;
    if (result.has(normalized)) {
      throw stalePluginCacheError(`${source} duplicate skill: ${normalized}`);
    }
    result.set(normalized, typeof skill === "string" ? { name: skill } : skill);
  }
  return result;
}

async function selectSkillsListSkills(
  response: any,
  expected: PluginSmokeExpected,
): Promise<Map<RequiredPluginSkill, any>> {
  const groups = skillsListGroups(response);
  const expectedCwdRealpath = await realpath(expected.cwd);
  const matchingGroups = [];
  for (const group of groups) {
    const errors = relevantGroupErrors(group, expected);
    if (errors.length) {
      throw stalePluginCacheError(`skills/list forceReload errors: ${errors.join("; ")}`);
    }
    if (typeof group?.cwd !== "string") {
      matchingGroups.push(group);
      continue;
    }
    let groupCwdRealpath: string;
    try {
      groupCwdRealpath = await realpath(group.cwd);
    } catch {
      continue;
    }
    if (groupCwdRealpath === expectedCwdRealpath) {
      matchingGroups.push(group);
    }
  }
  if (!matchingGroups.length) {
    throw stalePluginCacheError("skills/list missing cwd result for plugin smoke");
  }
  const allSkills = matchingGroups.flatMap((group) =>
    requiredArray(group.skills, "skills/list skills[] missing"),
  );
  return indexSkills(allSkills, expected.pluginName, "skills/list");
}

function skillsListGroups(response: any): any[] {
  if (Array.isArray(response?.data)) return response.data;
  if (Array.isArray(response?.workspaces)) return response.workspaces;
  if (Array.isArray(response?.skills)) return [response];
  throw stalePluginCacheError("skills/list response missing data[]");
}

function relevantGroupErrors(group: any, expected: PluginSmokeExpected): string[] {
  if (!Array.isArray(group?.errors)) return [];
  return group.errors
    .filter((error: any) => isRelevantSkillsListError(error, expected))
    .map(formatSkillsListError);
}

function isRelevantSkillsListError(error: any, expected: PluginSmokeExpected): boolean {
  if (typeof error === "string") return true;
  const errorPath = typeof error?.path === "string" ? error.path : null;
  if (!errorPath) return true;
  const normalizedPath = errorPath.split(path.sep).join("/");
  if (normalizedPath.includes(`/plugins/cache/personal/${expected.pluginName}/`)) {
    return true;
  }
  if (normalizedPath.includes(`/${expected.pluginName}/`)) {
    return true;
  }
  return false;
}

function formatSkillsListError(error: any): string {
  return typeof error === "string" ? error : JSON.stringify(error);
}

function normalizePluginSkillName(name: unknown, pluginName: string): string | null {
  if (typeof name !== "string") return null;
  if (name.startsWith(`${pluginName}:`)) return name.slice(pluginName.length + 1);
  return name;
}

function isRequiredPluginSkill(name: string | null): name is RequiredPluginSkill {
  return requiredPluginSkills.includes(name as RequiredPluginSkill);
}

function assertSkillMetadataCurrent(input: {
  source: string;
  skill: any;
  pluginName: string;
  skillName: RequiredPluginSkill;
  expectedDescription: string;
}): void {
  const rawName = requiredString(
    input.skill.name,
    `${input.source} skill name missing for ${input.skillName}`,
  );
  const normalized = normalizePluginSkillName(rawName, input.pluginName);
  if (normalized !== input.skillName) {
    throw stalePluginCacheError(`${input.source} skill name mismatch for ${input.skillName}`);
  }
  if (input.skill.enabled !== undefined && input.skill.enabled !== true) {
    throw stalePluginCacheError(`${input.source} skill disabled for ${input.skillName}`);
  }
  if (input.skill.description !== input.expectedDescription) {
    throw stalePluginCacheError(
      `${input.source} skill description mismatch for ${input.skillName}`,
    );
  }
}

function parseSkillFrontmatter(
  raw: string,
  skillPath: string,
): { name: string; description: string } {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(raw);
  if (!match) throw stalePluginCacheError(`SKILL.md frontmatter missing: ${skillPath}`);
  const parsed = YAML.parse(match[1]) as { name?: unknown; description?: unknown } | null;
  const name = requiredString(parsed?.name, `SKILL.md name missing: ${skillPath}`);
  const description = requiredString(
    parsed?.description,
    `SKILL.md description missing: ${skillPath}`,
  );
  return { name, description };
}

function requiredMapEntry(
  map: Map<RequiredPluginSkill, any>,
  skillName: RequiredPluginSkill,
  source: string,
): any {
  const value = map.get(skillName);
  if (!value) throw stalePluginCacheError(`${source} missing skill: ${skillName}`);
  return value;
}

function requiredArray(value: unknown, message: string): any[] {
  if (!Array.isArray(value)) throw stalePluginCacheError(message);
  return value;
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== "string" || !value) throw stalePluginCacheError(message);
  return value;
}

function stalePluginCacheError(message: string): Error {
  return new Error(`failed_stale_plugin_cache: ${message}`);
}

function extractAppServerUserAgent(initializeResult: any): string {
  if (typeof initializeResult?.userAgent === "string") return initializeResult.userAgent;
  if (typeof initializeResult?.serverInfo?.userAgent === "string") {
    return initializeResult.serverInfo.userAgent;
  }
  return "unknown";
}

function defaultPersonalMarketplacePath(): string {
  const agentsHome = process.env.AGENTS_HOME ?? path.join(requiredEnvHome(), ".agents");
  return path.join(agentsHome, "plugins", "marketplace.json");
}

function requiredEnvHome(): string {
  if (!process.env.HOME) throw new Error("HOME is required to locate app-server marketplace");
  return process.env.HOME;
}

function normalizeThreadSummary(thread: any): DynamicBlueprintThreadSummary {
  const threadId = thread?.threadId ?? thread?.id;
  if (typeof threadId !== "string") throw new Error("thread response missing id");
  if (typeof thread?.cwd !== "string") throw new Error("thread response missing cwd");
  const serviceName =
    typeof thread?.serviceName === "string"
      ? thread.serviceName
      : typeof thread?.name === "string"
        ? thread.name
        : undefined;
  if (!serviceName) {
    throw new Error("thread response missing serviceName");
  }
  const status =
    typeof thread?.status === "string"
      ? thread.status
      : typeof thread?.status?.type === "string"
        ? thread.status.type
        : undefined;
  if (!status) throw new Error("thread response missing status");
  const latestTurnId =
    typeof thread?.latestTurnId === "string"
      ? thread.latestTurnId
      : typeof thread?.latestTurn?.id === "string"
        ? thread.latestTurn.id
        : Array.isArray(thread?.turns) && typeof thread.turns.at(-1)?.id === "string"
          ? thread.turns.at(-1).id
        : undefined;
  return {
    threadId,
    cwd: thread.cwd,
    serviceName,
    status,
    latestTurnId,
  };
}

function sha256(value: string): string {
  return `sha256:${crypto.createHash("sha256").update(value).digest("hex")}`;
}

function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJson(value));
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (!value || typeof value !== "object") return value;
  const result: Record<string, unknown> = {};
  for (const key of Object.keys(value).sort()) {
    const item = (value as Record<string, unknown>)[key];
    if (item !== undefined) result[key] = sortJson(item);
  }
  return result;
}
