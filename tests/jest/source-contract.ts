import fs from "node:fs";
import path from "node:path";

const sourceCache = new Map<string, string>();

export function readSource(relPath: string): string {
  let content = sourceCache.get(relPath);
  if (content === undefined) {
    content = fs.readFileSync(path.join(process.cwd(), relPath), "utf8");
    sourceCache.set(relPath, content);
  }
  return content;
}

export function expectSource(
  source: string,
  checks: { contain?: readonly (string | RegExp)[]; notContain?: readonly (string | RegExp)[] },
): void {
  for (const item of checks.contain ?? []) {
    if (typeof item === "string") expect(source).toContain(item);
    else expect(source).toMatch(item);
  }
  for (const item of checks.notContain ?? []) {
    if (typeof item === "string") expect(source).not.toContain(item);
    else expect(source).not.toMatch(item);
  }
}
