const BASENAME_TO_LANGUAGE: Readonly<Record<string, string>> = {
  ".bashrc": "bash",
  ".bash_profile": "bash",
  ".profile": "bash",
  ".zshrc": "bash",
  dockerfile: "dockerfile",
};

const EXT_GROUPS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ["bash", ["bash", "sh", "zsh"]],
  ["c", ["c", "h"]],
  ["cpp", ["cc", "cpp", "cxx", "hh", "hpp", "hxx"]],
  ["html", ["htm", "html"]],
  ["javascript", ["cjs", "js", "mjs"]],
  ["json", ["json", "json5", "jsonc"]],
  ["kotlin", ["kt", "kts"]],
  ["markdown", ["markdown", "md", "mdx"]],
  ["python", ["py", "pyi", "pyw"]],
  ["typescript", ["cts", "mts", "ts"]],
  ["xml", ["plist", "xhtml", "xml"]],
  ["yaml", ["yaml", "yml"]],
];

const EXTENSION_TO_LANGUAGE: Readonly<Record<string, string>> = {
  css: "css",
  go: "go",
  hack: "hack",
  jsx: "jsx",
  less: "less",
  php: "php",
  rs: "rust",
  scss: "scss",
  sql: "sql",
  svg: "svg",
  swift: "swift",
  toml: "toml",
  tsx: "tsx",
  ...Object.fromEntries(EXT_GROUPS.flatMap(([lang, exts]) => exts.map((ext) => [ext, lang]))),
};

export function inferCodeLanguage(filePath: string): string {
  const normalized = filePath.trim().replaceAll("\\", "/");
  const basename = (normalized.split("/").pop() ?? "").toLowerCase();
  if (!basename) return "plaintext";
  if (BASENAME_TO_LANGUAGE[basename]) return BASENAME_TO_LANGUAGE[basename];
  const dotIdx = basename.lastIndexOf(".");
  return dotIdx > 0 && dotIdx < basename.length - 1
    ? (EXTENSION_TO_LANGUAGE[basename.slice(dotIdx + 1)] ?? "plaintext")
    : "plaintext";
}
