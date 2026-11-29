"""Agent Skills SKILL.md YAML frontmatter parser and strict name validator (stdlib + yaml)."""

from __future__ import annotations

import re
from dataclasses import dataclass, field

import yaml
from yaml.composer import ComposerError
from yaml.events import AliasEvent

MAX_SKILL_FILE_SIZE = 10 * 1024 * 1024  # 10 MiB
MAX_FRONTMATTER_YAML_BYTES = 64 * 1024  # 64 KiB
MAX_SKILL_DESCRIPTION_LENGTH = 1024
MAX_SKILL_COMPATIBILITY_LENGTH = 500

SKILL_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")
_FRONTMATTER_RE = re.compile(r"^---\s*\r?\n(.*?)\r?\n---\s*(?:\r?\n|$)", re.DOTALL)


class _NoAliasSafeLoader(yaml.SafeLoader):
    """YAML SafeLoader disallowing anchor/alias expansion to prevent Billion-Laughs bombs."""

    def compose_node(self, parent: yaml.Node | None, index: object) -> yaml.Node | None:  # type: ignore[override]
        if self.check_event(AliasEvent):
            event = self.peek_event()
            raise ComposerError(
                None,
                None,
                "YAML aliases are disallowed in SKILL.md frontmatter",
                event.start_mark,
            )
        return super().compose_node(parent, index)  # type: ignore[arg-type]


@dataclass(frozen=True)
class ParsedSkillFrontmatter:
    """Validated metadata and markdown body extracted from a SKILL.md document."""

    name: str
    description: str
    license: str | None = None
    compatibility: str | None = None
    metadata: dict[str, str] = field(default_factory=dict)
    body: str = ""


def validate_skill_name(name: str) -> str:
    """Validate a skill identifier against the strict Agent Skills slug policy."""
    if not isinstance(name, str) or not SKILL_NAME_RE.fullmatch(name):
        raise ValueError(
            "Skill name must be 1-64 lowercase alphanumeric characters or single hyphens."
        )
    if name.endswith("-") or "--" in name:
        raise ValueError("Skill name must not end with '-' or contain consecutive hyphens '--'.")
    return name


def is_valid_skill_name(name: str) -> bool:
    """Return True when name satisfies the strict skill identifier grammar."""
    try:
        validate_skill_name(name)
    except ValueError:
        return False
    return True


def parse_skill_frontmatter(
    content: str,
    *,
    strict_name: bool = True,
) -> ParsedSkillFrontmatter:
    """Parse and validate YAML frontmatter from SKILL.md content."""
    normalized = content.removeprefix("\ufeff")
    if len(normalized.encode("utf-8")) > MAX_SKILL_FILE_SIZE:
        raise ValueError(f"SKILL.md exceeds maximum size of {MAX_SKILL_FILE_SIZE} bytes.")

    match = _FRONTMATTER_RE.match(normalized)
    if match is None:
        raise ValueError("SKILL.md is missing valid YAML frontmatter delimited by '---'.")

    raw_yaml = match.group(1)
    if len(raw_yaml.encode("utf-8")) > MAX_FRONTMATTER_YAML_BYTES:
        raise ValueError(
            f"SKILL.md YAML frontmatter exceeds maximum size of {MAX_FRONTMATTER_YAML_BYTES} bytes."
        )

    try:
        loaded = yaml.load(raw_yaml, Loader=_NoAliasSafeLoader)
    except (yaml.YAMLError, RecursionError) as exc:
        raise ValueError(f"Invalid YAML in SKILL.md frontmatter: {exc}") from exc

    if not isinstance(loaded, dict):
        raise ValueError("SKILL.md frontmatter must be a YAML mapping.")

    raw_name = loaded.get("name")
    raw_desc = loaded.get("description")
    if not isinstance(raw_name, str) or not isinstance(raw_desc, str):
        raise ValueError("SKILL.md frontmatter 'name' and 'description' must be strings.")
    name = raw_name.strip()
    description = raw_desc.strip()
    if not name or not description:
        raise ValueError("SKILL.md frontmatter requires non-empty 'name' and 'description'.")

    if strict_name:
        validate_skill_name(name)

    if len(description) > MAX_SKILL_DESCRIPTION_LENGTH:
        description = description[:MAX_SKILL_DESCRIPTION_LENGTH]

    raw_license = loaded.get("license")
    license_val = raw_license.strip() or None if isinstance(raw_license, str) else None

    raw_compat = loaded.get("compatibility")
    compat_val = raw_compat.strip() or None if isinstance(raw_compat, str) else None
    if compat_val is not None and len(compat_val) > MAX_SKILL_COMPATIBILITY_LENGTH:
        compat_val = compat_val[:MAX_SKILL_COMPATIBILITY_LENGTH]

    raw_meta = loaded.get("metadata")
    metadata: dict[str, str] = {}
    if isinstance(raw_meta, dict):
        metadata = {
            str(k): str(v)
            for k, v in raw_meta.items()
            if isinstance(k, str | int) and isinstance(v, str | int | float | bool)
        }

    body = normalized[match.end() :].strip()
    return ParsedSkillFrontmatter(
        name=name,
        description=description,
        license=license_val,
        compatibility=compat_val,
        metadata=metadata,
        body=body,
    )
