import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

async function source(path: string): Promise<string> {
  return await readFile(path, "utf8");
}

describe("source export contract", () => {
  test("does not export module-internal schemas, helpers, and private types", async () => {
    await expect(source("src/schema.ts")).resolves.not.toContain("export const WorkerScopeSchema");
    await expect(source("src/schema.ts")).resolves.not.toContain("export const WorkerTaskSchema");
    await expect(source("src/schema.ts")).resolves.not.toContain("export const WorkflowNodeSchema");
    await expect(source("src/schema.ts")).resolves.not.toContain("export const WorkflowPlanSchema");
    await expect(source("src/schema.ts")).resolves.not.toContain("export type WorkerScope");

    await expect(source("src/worker-result.ts")).resolves.not.toContain(
      "export const WorkerResultSchema",
    );
    await expect(source("src/worker-result.ts")).resolves.not.toContain(
      "export type DependencyPackageItem",
    );

    await expect(source("src/planner.ts")).resolves.not.toContain("export function extractJson");
    await expect(source("src/app-server-client.ts")).resolves.not.toContain(
      "export function validateThreadIdentityResponse",
    );
  });
});
