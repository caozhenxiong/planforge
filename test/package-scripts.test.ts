import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";

describe("package blueprint scripts", () => {
  test("only orchestration preview commands remain", async () => {
    const pkg = JSON.parse(await readFile("package.json", "utf8"));

    expect(pkg.scripts["blueprint:plan"]).toBe("tsx src/cli.ts plan");
    expect(pkg.scripts["blueprint:preview"]).toBe("tsx src/cli.ts preview");
    expect(pkg.scripts["blueprint:list"]).toBe("tsx src/cli.ts list");
    expect(pkg.scripts).not.toHaveProperty("blueprint:approve");
    expect(pkg.scripts).not.toHaveProperty("blueprint:run");
    expect(pkg.dependencies).toHaveProperty("tsx");
    expect(pkg.devDependencies ?? {}).not.toHaveProperty("tsx");
  });
});
