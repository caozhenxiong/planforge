import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  buildAppServerEnv,
  prepareAppServerHome,
} from "../src/isolation.js";

describe("app-server isolation", () => {
  test("prepares owner-only app-server home with bootstrap and contamination evidence", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-app-home-"));
    const home = path.join(root, "home");

    const evidence = await prepareAppServerHome(home, {
      workspaceId: "ws_test",
      runId: "run-1",
      scanPhase: "worker_start",
    });

    expect(evidence.appServerHomeRealpath).toBe(await realpath(home));
    expect(evidence.appServerHomeBootstrapDigest).toMatch(/^sha256:/);
    expect(evidence.appServerHomeContaminationPolicyDigest).toMatch(/^sha256:/);
    expect(evidence.appServerHomeContaminationDigest).toMatch(/^sha256:/);
    expect(evidence.appServerHomeMode).toBe("0700");
  });

  test("app-server contamination digest binds scan phase and run identity", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-app-home-phase-"));
    const workerHome = path.join(root, "worker");
    const terminalHome = path.join(root, "terminal");

    const workerStart = await prepareAppServerHome(workerHome, {
      workspaceId: "ws_test",
      runId: "run-1",
      scanPhase: "worker_start",
    });
    const workerTerminal = await prepareAppServerHome(terminalHome, {
      workspaceId: "ws_test",
      runId: "run-1",
      scanPhase: "worker_terminal",
    });

    expect(workerStart.appServerHomeContaminationPolicyDigest).toBe(
      workerTerminal.appServerHomeContaminationPolicyDigest,
    );
    expect(workerStart.appServerHomeContaminationDigest).not.toBe(
      workerTerminal.appServerHomeContaminationDigest,
    );
  });

  test("rejects forbidden or unknown app-server home contamination", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-app-home-bad-"));
    const home = path.join(root, "home");
    await mkdir(home, { recursive: true, mode: 0o700 });
    await writeFile(path.join(home, "mcp.json"), "{}", "utf8");
    await chmod(home, 0o700);

    await expect(prepareAppServerHome(home)).rejects.toThrow(/contamination|forbidden/i);
  });

  test("bootstraps owner-only Codex auth into isolated app-server home when required", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-app-home-auth-"));
    const sourceCodexHome = path.join(root, "source-codex");
    const home = path.join(root, "home");
    await mkdir(sourceCodexHome, { recursive: true, mode: 0o700 });
    await writeFile(path.join(sourceCodexHome, "auth.json"), "{\"token\":\"test\"}\n", {
      encoding: "utf8",
      mode: 0o600,
    });
    await chmod(path.join(sourceCodexHome, "auth.json"), 0o600);

    const evidence = await prepareAppServerHome(home, {
      workspaceId: "ws_test",
      runId: "run-auth",
      sourceCodexHome,
      requireAuth: true,
    });

    const copiedAuth = path.join(home, "auth.json");
    const copiedStat = await lstat(copiedAuth);
    expect(await readFile(copiedAuth, "utf8")).toBe("{\"token\":\"test\"}\n");
    expect(copiedStat.isFile()).toBe(true);
    expect(copiedStat.nlink).toBe(1);
    expect(copiedStat.mode & 0o777).toBe(0o600);
    expect(evidence.appServerHomeContaminationDigest).toMatch(/^sha256:/);
  });

  test("fails closed when isolated app-server auth is required but unavailable", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "codex-app-home-no-auth-"));
    const sourceCodexHome = path.join(root, "source-codex");
    const home = path.join(root, "home");
    await mkdir(sourceCodexHome, { recursive: true, mode: 0o700 });

    await expect(
      prepareAppServerHome(home, { sourceCodexHome, requireAuth: true }),
    ).rejects.toThrow(/auth\.json/i);
  });

  test("builds a sanitized app-server environment without ambient secrets", () => {
    const env = buildAppServerEnv({
      PATH: "/bin",
      HOME: "/tmp/source-home",
      OPENAI_API_KEY: "secret",
      CODEX_HOME: "/old",
      TMPDIR: "/tmp",
    }, "/isolated/home");

    expect(env.CODEX_HOME).toBe("/isolated/home");
    expect(env.PATH).toBe("/bin");
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.HOME).toBeUndefined();
  });
});
