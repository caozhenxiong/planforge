import { access } from "node:fs/promises";
import { constants } from "node:fs";
import { describe, expect, test } from "vitest";

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch (error: any) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}

describe("documentation contract", () => {
  test("current workflow docs do not retain obsolete v1 implementation plans", async () => {
    await expect(
      exists("docs/superpowers/specs/2026-06-02-dynamic-blueprint-workflow-design.md"),
    ).resolves.toBe(false);
    await expect(
      exists("docs/superpowers/plans/2026-06-02-dynamic-blueprint-workflow.md"),
    ).resolves.toBe(false);
    await expect(
      exists("docs/superpowers/specs/2026-06-03-dynamic-blueprint-workflow-v2-design.md"),
    ).resolves.toBe(true);
  });
});
