import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const SRC_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LAYER_DIRS = ["shared", "features", "app"] as const;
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

describe("frontend Bulletproof React v2 architecture boundaries", () => {
  const layerFiles = LAYER_DIRS.flatMap((dir) => collectSourceFiles(path.join(SRC_ROOT, dir)));

  it("enforces downward shared -> features -> app dependency direction and barrel imports", () => {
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
        if (isFeature && resolvedRel.startsWith("features/")) {
          const parts = resolvedRel.split("/");
          const targetFeature = parts[1];
          if (targetFeature && targetFeature !== currentFeature && parts.length > 2) {
            violations.push(`${rel} deep-imports sibling feature via "${spec}"; use "@/features/${targetFeature}" barrel`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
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
