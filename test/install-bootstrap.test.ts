import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, realpath, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, test } from "vitest";

const execFileAsync = promisify(execFile);

describe("local plugin bootstrap", () => {
  test("install-local-plugin creates app-server marketplace and clears stale skill cache", async () => {
    const repoRoot = await realpath(process.cwd());
    const home = await mkdtemp(path.join(os.tmpdir(), "plugin-home-"));
    const codexHome = path.join(home, ".codex");
    const oldPluginLink = path.join(home, "plugins", "codex-workflow-plugin");
    const oldCodexPluginLink = path.join(codexHome, "plugins", "personal", "codex-workflow-plugin");
    await mkdir(path.dirname(oldPluginLink), { recursive: true });
    await mkdir(path.dirname(oldCodexPluginLink), { recursive: true });
    await symlink("/tmp/old-codex-workflow-plugin", oldPluginLink);
    await symlink("/tmp/old-codex-workflow-plugin", oldCodexPluginLink);

    const staleOldCache = path.join(
      codexHome,
      "plugins",
      "cache",
      "personal",
      "planforge",
      "0.1.0",
      "skills",
      "list-blueprints",
      "SKILL.md",
    );
    const staleLegacyCache = path.join(
      codexHome,
      "plugins",
      "cache",
      "personal",
      "codex-workflow-plugin",
      "0.1.0",
      "skills",
      "list-blueprints",
      "SKILL.md",
    );
    const nestedLegacyCache = path.join(
      codexHome,
      "plugins",
      "cache",
      "personal",
      "plugin-install-old",
      "codex-workflow-plugin",
      "skills",
      "run-blueprint",
      "SKILL.md",
    );
    await mkdir(path.dirname(staleOldCache), { recursive: true });
    await mkdir(path.dirname(staleLegacyCache), { recursive: true });
    await mkdir(path.dirname(nestedLegacyCache), { recursive: true });
    await writeFile(staleOldCache, "stale", "utf8");
    await writeFile(staleLegacyCache, "stale", "utf8");
    await writeFile(nestedLegacyCache, "stale", "utf8");

    await execFileAsync("bash", ["scripts/install-local-plugin.sh"], {
      cwd: repoRoot,
      env: {
        ...process.env,
        HOME: home,
        CODEX_HOME: codexHome,
        PLANFORGE_SKIP_APP_SERVER_INSTALL: "1",
      },
    });

    const pluginLink = path.join(home, "plugins", "planforge");
    expect((await lstat(pluginLink)).isSymbolicLink()).toBe(true);
    expect(await readlink(pluginLink)).toBe(repoRoot);
    await expect(lstat(oldPluginLink)).rejects.toThrow(/ENOENT/);
    await expect(lstat(oldCodexPluginLink)).rejects.toThrow(/ENOENT/);

    const marketplace = JSON.parse(
      await readFile(
        path.join(home, ".agents", "plugins", "marketplace.json"),
        "utf8",
      ),
    );
    expect(marketplace.name).toBe("personal");
    expect(marketplace.plugins[0].name).toBe("planforge");
    expect(marketplace.plugins[0].source).toEqual({
      source: "local",
      path: "./plugins/planforge",
    });
    expect(marketplace.plugins[0].policy).toEqual({
      installation: "AVAILABLE",
      authentication: "ON_INSTALL",
    });
    await expect(lstat(staleOldCache)).rejects.toThrow(/ENOENT/);
    await expect(lstat(staleLegacyCache)).rejects.toThrow(/ENOENT/);
    await expect(lstat(nestedLegacyCache)).rejects.toThrow(/ENOENT/);
  });
});
