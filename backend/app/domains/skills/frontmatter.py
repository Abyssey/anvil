from __future__ import annotations

import re
from dataclasses import dataclass, field

import yaml
from yaml.composer import ComposerError
from yaml.events import AliasEvent

MAX_SKILL_FILE_SIZE, MAX_FRONTMATTER_YAML_BYTES = 10 * 1024 * 1024, 64 * 1024
MAX_SKILL_DESCRIPTION_LENGTH, MAX_SKILL_COMPATIBILITY_LENGTH = 1024, 500
_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_FM_RE = re.compile(r"^---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|$)", re.DOTALL)


class _NoAliasLoader(yaml.SafeLoader):
    def compose_node(self, parent: yaml.Node | None, index: object) -> yaml.Node | None:  # type: ignore[override]
        if self.check_event(AliasEvent):
            raise ComposerError(None, None, "YAML aliases disallowed", self.peek_event().start_mark)
        return super().compose_node(parent, index)  # type: ignore[arg-type]

@dataclass(frozen=True)
class ParsedSkillFrontmatter:
    name: str
    description: str
    license: str | None = None
    compatibility: str | None = None
    metadata: dict[str, str] = field(default_factory=dict)
    body: str = ""

def validate_skill_name(name: str) -> str:
    bad = not isinstance(name, str) or not _NAME_RE.fullmatch(name) or name.endswith("-")
    if bad or "--" in name:
        raise ValueError("Invalid skill name: must be 1-64 lowercase alphanumeric/single hyphens.")
    return name

def _opt_str(val: object, limit: int | None = None) -> str | None:
    if not isinstance(val, str) or not (s := val.strip()):
        return None
    return s[:limit] if limit is not None else s

def parse_skill_frontmatter(content: str, *, strict_name: bool = True) -> ParsedSkillFrontmatter:
    norm = content.removeprefix("\ufeff")
    if len(norm.encode("utf-8")) > MAX_SKILL_FILE_SIZE:
        raise ValueError(f"SKILL.md exceeds maximum size of {MAX_SKILL_FILE_SIZE} bytes.")
    if (m := _FM_RE.match(norm)) is None:
        raise ValueError("SKILL.md is missing valid YAML frontmatter delimited by '---'.")
    if len(m.group(1).encode("utf-8")) > MAX_FRONTMATTER_YAML_BYTES:
        raise ValueError(f"SKILL.md YAML frontmatter exceeds {MAX_FRONTMATTER_YAML_BYTES} bytes.")
    try:
        loaded = yaml.load(m.group(1), Loader=_NoAliasLoader)
    except (yaml.YAMLError, RecursionError) as exc:
        raise ValueError(f"Invalid YAML in SKILL.md frontmatter: {exc}") from exc
    if not isinstance(loaded, dict):
        raise ValueError("SKILL.md frontmatter must be a YAML mapping.")
    rn, rd = loaded.get("name"), loaded.get("description")
    if not isinstance(rn, str) or not isinstance(rd, str):
        raise ValueError("SKILL.md frontmatter 'name' and 'description' must be strings.")
    if not (n := rn.strip()) or not (d := rd.strip()):
        raise ValueError("SKILL.md frontmatter requires non-empty 'name' and 'description'.")
    if strict_name:
        validate_skill_name(n)
    rm = loaded.get("metadata")
    meta = {
        str(k): str(v) for k, v in (rm.items() if isinstance(rm, dict) else ())
        if isinstance(k, str | int) and isinstance(v, str | int | float | bool)
    }
    return ParsedSkillFrontmatter(
        name=n, description=d[:MAX_SKILL_DESCRIPTION_LENGTH],
        license=_opt_str(loaded.get("license")),
        compatibility=_opt_str(loaded.get("compatibility"), MAX_SKILL_COMPATIBILITY_LENGTH),
        metadata=meta, body=norm[m.end() :].strip(),
    )
