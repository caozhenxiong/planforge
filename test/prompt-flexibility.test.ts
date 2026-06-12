import { constants } from "node:fs";
import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { computeRuntimeImplementationDigest } from "../src/approval.js";

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath, constants.F_OK);
    return true;
  } catch (error: any) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

const staleCatalogMarkers = [
  "roles/",
  ["Role", "Pack"].join(" "),
  ["Role", "preset:"].join(" "),
  ["preset", "role", "libraries"].join(" "),
  ["预", "设"].join(""),
  ["备", "用"].join(""),
] as const;

describe("PlanForge worker prompt flexibility", () => {
  test("no local prompt catalog is shipped as part of the plugin contract", async () => {
    await expect(exists("roles")).resolves.toBe(false);
  });

  test("skills leave task-specific role or persona text to the main session", async () => {
    const create = await readText("skills/create-blueprint/SKILL.md");
    const run = await readText("skills/run-blueprint/SKILL.md");
    const skills = `${create}\n${run}`;

    expect(create).toContain("may define task-specific role or persona instructions");
    expect(create).toContain("generated from the objective, node intent, and context");
    expect(run).toContain("task-specific role or persona text in `worker.prompt`");

    for (const marker of staleCatalogMarkers) {
      expect(skills).not.toContain(marker);
    }
  });

  test("README describes dynamic worker prompt freedom without catalog language", async () => {
    const readme = await readText("README.md");

    expect(readme).toContain("可以由主会话根据节点目标动态生成轻量角色或人设说明");
    expect(readme).toContain("PlanForge 负责流程、状态和结果追踪");
    for (const marker of staleCatalogMarkers) {
      expect(readme).not.toContain(marker);
    }
  });

  test("runtime implementation digest ignores any local roles directory", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "planforge-no-roles-"));
    try {
      await mkdir(path.join(root, ".codex-plugin"), { recursive: true });
      await mkdir(path.join(root, "src"), { recursive: true });
      await mkdir(path.join(root, "skills", "create-blueprint"), { recursive: true });
      await writeFile(
        path.join(root, ".codex-plugin", "plugin.json"),
        JSON.stringify({ name: "planforge" }),
        "utf8",
      );
      await writeFile(path.join(root, "README.md"), "PlanForge\n", "utf8");
      await writeFile(path.join(root, "package.json"), JSON.stringify({ name: "planforge" }), "utf8");
      await writeFile(path.join(root, "package-lock.json"), "lock\n", "utf8");
      await writeFile(path.join(root, "tsconfig.json"), "{}\n", "utf8");
      await writeFile(path.join(root, "src", "schema.ts"), "export const schema = 3;\n", "utf8");
      await writeFile(path.join(root, "skills", "create-blueprint", "SKILL.md"), "skill\n", "utf8");

      const before = await computeRuntimeImplementationDigest(root);
      await mkdir(path.join(root, "roles"), { recursive: true });
      await writeFile(path.join(root, "roles", "index.md"), "role prompt\n", "utf8");
      const after = await computeRuntimeImplementationDigest(root);

      expect(after).toBe(before);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

async function readText(filePath: string): Promise<string> {
  return await import("node:fs/promises").then(({ readFile }) => readFile(filePath, "utf8"));
}
