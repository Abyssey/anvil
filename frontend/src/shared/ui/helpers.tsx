import { type ComponentProps } from "react";
import { Icon } from "@astryxdesign/core";

export const errMsg = (err: unknown, fallback: string): string =>
  err instanceof Error ? err.message : fallback;

export const smIcon = (icon: ComponentProps<typeof Icon>["icon"]) => (
  <Icon icon={icon} size="sm" />
);
