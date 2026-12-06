import { type ComponentProps } from "react";
import { Icon } from "@astryxdesign/core";

export const renderCompactIcon = (icon: ComponentProps<typeof Icon>["icon"]) => (
  <Icon icon={icon} size="sm" />
);
