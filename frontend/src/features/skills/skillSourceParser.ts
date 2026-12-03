export function parseDirectSource(raw: string): { source: string; skillId?: string } {
  const t = raw.trim();
  if (!t) return { source: "" };
  if (/^https?:\/\//.test(t)) {
    try {
      const u = new URL(t);
      const host = u.hostname.toLowerCase().replace(/^www\./, "");
      const p = u.pathname.split("/").filter(Boolean);
      if (p.length >= 2) {
        const source = `${p[0]}/${p[1].replace(/\.git$/, "")}`;
        if (host === "github.com") {
          if (p.length >= 5 && (p[2] === "tree" || p[2] === "blob")) {
            const leaf = p[p.length - 1];
            const isMd = leaf.toLowerCase() === "skill.md";
            return { source, skillId: isMd ? (p.length >= 6 ? p[p.length - 2] : undefined) : leaf };
          }
          return { source };
        }
        if (host === "skills.sh" && p.length >= 3) return { source, skillId: p[p.length - 1] };
      }
    } catch {
      return { source: t };
    }
  }
  const at = t.indexOf("@");
  if (at > 0) return { source: t.slice(0, at).trim(), skillId: t.slice(at + 1).trim() || undefined };
  const s = t.split("/").filter(Boolean);
  return s.length === 3 && !t.startsWith(".") && !t.startsWith("/")
    ? { source: `${s[0]}/${s[1]}`, skillId: s[2] }
    : { source: t };
}
