import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAYER_DIRS = ["shared", "features", "app"] as const;
const EXPECTED_FEATURES = ["agent", "sessions", "skills", "trail", "workspace"] as const;
const ALLOWED_FEATURE_DEPS: Record<string, ReadonlySet<string>> = {
  workspace: new Set(),
  skills: new Set(),
  agent: new Set(),
  sessions: new Set(["agent"]),
  trail: new Set(["agent", "sessions", "workspace"]),
};
const MAX_MODULE_LOC = 400;
const BANNED_ENDPOINTS = [
  "/api/workspace/trace-report",
  "/api/workspace/llm-ping",
  "/api/workspace/prompt-preview",
];
const BANNED_RAW_TAGS = new Set(["div", "span", "svg"]);
const BANNED_JSX_ATTRS = new Set(["className", "style", "dangerouslySetInnerHTML"]);

function collectSourceFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "__tests__") continue;
      results.push(...collectSourceFiles(full));
    } else if (/\.(ts|tsx)$/.test(entry) && !/\.test\.(ts|tsx)$/.test(entry)) {
      results.push(full);
    }
  }
  return results;
}

function collectImports(filePath: string, code: string): string[] {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true);
  const specifiers: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) {
      specifiers.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return specifiers;
}

function resolveImportToFile(fromFile: string, spec: string, knownFiles: Set<string>): string | null {
  let base: string | null = null;
  if (spec.startsWith("@/")) {
    base = path.resolve(SRC_ROOT, spec.slice(2));
  } else if (spec.startsWith(".")) {
    base = path.resolve(path.dirname(fromFile), spec);
  }
  if (!base) return null;
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const cand of candidates) {
    if (knownFiles.has(cand)) return cand;
  }
  return null;
}

function collectRawJsxViolations(filePath: string, code: string): string[] {
  const sf = ts.createSourceFile(filePath, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const violations: string[] = [];
  const checkAttrs = (attrs: ts.JsxAttributes) => {
    for (const prop of attrs.properties) {
      if (ts.isJsxAttribute(prop) && ts.isIdentifier(prop.name) && BANNED_JSX_ATTRS.has(prop.name.text)) {
        violations.push(`${path.relative(SRC_ROOT, filePath)} uses attr "${prop.name.text}"`);
      }
    }
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node)) {
      if (ts.isIdentifier(node.tagName) && BANNED_RAW_TAGS.has(node.tagName.text)) {
        violations.push(`${path.relative(SRC_ROOT, filePath)} uses <${node.tagName.text}>`);
      }
      checkAttrs(node.attributes);
    } else if (ts.isJsxSelfClosingElement(node)) {
      if (ts.isIdentifier(node.tagName) && BANNED_RAW_TAGS.has(node.tagName.text)) {
        violations.push(`${path.relative(SRC_ROOT, filePath)} uses <${node.tagName.text} />`);
      }
      checkAttrs(node.attributes);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

describe("frontend 5-slice Vertical Slice & Bulletproof React v2 architecture boundaries", () => {
  const layerFiles = LAYER_DIRS.flatMap((dir) => collectSourceFiles(path.join(SRC_ROOT, dir)));

  it("enforces exactly five macro vertical feature slices", () => {
    const actual = readdirSync(path.join(SRC_ROOT, "features"))
      .filter((name) => statSync(path.join(SRC_ROOT, "features", name)).isDirectory())
      .sort();
    expect(actual).toEqual([...EXPECTED_FEATURES]);
  });

  it("enforces downward shared -> features -> app direction, acyclic slice DAG, and entry-point imports", () => {
    const violations: string[] = [];
    for (const file of layerFiles) {
      const rel = path.relative(SRC_ROOT, file).replace(/\\/g, "/");
      const code = readFileSync(file, "utf8");
      const specs = collectImports(file, code);
      const isShared = rel.startsWith("shared/");
      const isFeature = rel.startsWith("features/");
      const currentFeature = isFeature ? rel.split("/")[1] : null;

      for (const spec of specs) {
        let resolvedRel: string | null = null;
        if (spec.startsWith("@/")) {
          resolvedRel = spec.slice(2);
        } else if (spec.startsWith(".")) {
          resolvedRel = path.relative(SRC_ROOT, path.resolve(path.dirname(file), spec)).replace(/\\/g, "/");
        }
        if (!resolvedRel) continue;

        if (isShared && (resolvedRel.startsWith("features/") || resolvedRel === "features" || resolvedRel.startsWith("app/") || resolvedRel === "app")) {
          violations.push(`${rel} must not import upper layer "${spec}"`);
        }
        if (isFeature && (resolvedRel.startsWith("app/") || resolvedRel === "app")) {
          violations.push(`${rel} must not import app layer "${spec}"`);
        }
        if (resolvedRel.startsWith("features/")) {
          const parts = resolvedRel.split("/");
          const targetFeature = parts[1];
          if (targetFeature && targetFeature !== currentFeature) {
            if (parts.length > 2) {
              violations.push(`${rel} deep-imports slice "${targetFeature}" via "${spec}"; use "@/features/${targetFeature}" entry point`);
            }
            if (currentFeature) {
              const allowed = ALLOWED_FEATURE_DEPS[currentFeature] ?? new Set();
              if (!allowed.has(targetFeature)) {
                violations.push(`${rel} violates unidirectional slice DAG: "${currentFeature}" must not import "${targetFeature}"`);
              }
            }
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("has zero circular module imports across shared, features, and app", () => {
    const known = new Set(layerFiles);
    const graph = new Map<string, string[]>();
    for (const file of layerFiles) {
      const specs = collectImports(file, readFileSync(file, "utf8"));
      const deps = specs
        .map((s) => resolveImportToFile(file, s, known))
        .filter((d): d is string => d !== null && d !== file);
      graph.set(file, deps);
    }
    const state = new Map<string, number>(); // 0=unvisited, 1=visiting, 2=done
    const stack: string[] = [];
    const cycles: string[] = [];
    const dfs = (node: string) => {
      state.set(node, 1);
      stack.push(node);
      for (const next of graph.get(node) ?? []) {
        const st = state.get(next) ?? 0;
        if (st === 1) {
          const idx = stack.indexOf(next);
          const cycle = [...stack.slice(idx), next]
            .map((p) => path.relative(SRC_ROOT, p).replace(/\\/g, "/"))
            .join(" -> ");
          cycles.push(cycle);
        } else if (st === 0) {
          dfs(next);
        }
      }
      stack.pop();
      state.set(node, 2);
    };
    for (const file of layerFiles) {
      if ((state.get(file) ?? 0) === 0) dfs(file);
    }
    expect(cycles).toEqual([]);
  });

  it("keeps every non-test module under 400 LOC", () => {
    const oversized = layerFiles
      .map((f) => ({
        file: path.relative(SRC_ROOT, f).replace(/\\/g, "/"),
        lines: readFileSync(f, "utf8").split("\n").length,
      }))
      .filter((item) => item.lines >= MAX_MODULE_LOC);
    expect(oversized).toEqual([]);
  });

  it("forbids legacy deleted backend endpoints in all frontend source modules", () => {
    const hits: string[] = [];
    for (const file of layerFiles) {
      const code = readFileSync(file, "utf8");
      for (const endpoint of BANNED_ENDPOINTS) {
        if (code.includes(endpoint)) hits.push(`${path.relative(SRC_ROOT, file)}: ${endpoint}`);
      }
    }
    expect(hits).toEqual([]);
  });

  it("enforces Astryx-only UI purity in TSX files (no div/span/svg/className/style)", () => {
    const violations = layerFiles
      .filter((f) => f.endsWith(".tsx"))
      .flatMap((f) => collectRawJsxViolations(f, readFileSync(f, "utf8")));
    expect(violations).toEqual([]);
  });
});
