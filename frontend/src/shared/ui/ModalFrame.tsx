import type { ReactNode } from "react";
import { Dialog, DialogHeader, Layout, LayoutContent, LayoutFooter } from "@astryxdesign/core";

export interface ModalFrameProps {
  isOpen: boolean;
  onClose: () => void;
  purpose?: "form" | "info";
  width: number | string;
  maxHeight?: string;
  title: string;
  subtitle?: string;
  headerEnd?: ReactNode;
  padding?: 2 | 4;
  isScrollable?: boolean;
  footer?: ReactNode;
  children: ReactNode;
}

export function ModalFrame(p: ModalFrameProps) {
  const onOpenChange = (open: boolean) => {
    if (!open) p.onClose();
  };
  return (
    <Dialog
      isOpen={p.isOpen}
      onOpenChange={onOpenChange}
      purpose={p.purpose ?? "form"}
      width={p.width}
      maxHeight={p.maxHeight}
    >
      <Layout
        height="auto"
        header={
          <DialogHeader
            title={p.title}
            subtitle={p.subtitle}
            endContent={p.headerEnd}
            onOpenChange={onOpenChange}
          />
        }
        content={
          <LayoutContent padding={p.padding ?? 4} isScrollable={p.isScrollable}>
            {p.children}
          </LayoutContent>
        }
        footer={p.footer ? <LayoutFooter hasDivider>{p.footer}</LayoutFooter> : undefined}
      />
    </Dialog>
  );
}
