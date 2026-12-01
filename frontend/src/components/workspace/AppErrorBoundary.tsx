import { Component, Fragment, useEffect, useState, type ComponentProps, type ReactNode } from "react";
import {
  AlertDialog, Banner, Button, Dialog, DialogHeader, Icon, Layout, LayoutContent, LayoutFooter, VStack,
} from "@astryxdesign/core";

export const errMsg = (err: unknown, fallback: string): string =>
  err instanceof Error ? err.message : fallback;

export const smIcon = (icon: ComponentProps<typeof Icon>["icon"]) => <Icon icon={icon} size="sm" />;

export function useMediaQuery(query: string): boolean {
  const read = () =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false;
  const [matches, setMatches] = useState(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = (e: MediaQueryListEvent) => setMatches(e.matches);
    setMatches(mql.matches);
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);
  return matches;
}

export function ModalFrame(p: {
  isOpen: boolean; onClose: () => void; purpose?: "form" | "info"; width: number | string;
  maxHeight?: string; title: string; subtitle?: string; headerEnd?: ReactNode;
  padding?: 2 | 4; isScrollable?: boolean; footer?: ReactNode; children: ReactNode;
}) {
  const onOpenChange = (open: boolean) => { if (!open) p.onClose(); };
  return (
    <Dialog isOpen={p.isOpen} onOpenChange={onOpenChange} purpose={p.purpose ?? "form"} width={p.width}
      maxHeight={p.maxHeight}>
      <Layout
        height="auto"
        header={
          <DialogHeader title={p.title} subtitle={p.subtitle} endContent={p.headerEnd} onOpenChange={onOpenChange} />
        }
        content={<LayoutContent padding={p.padding ?? 4} isScrollable={p.isScrollable}>{p.children}</LayoutContent>}
        footer={p.footer ? <LayoutFooter hasDivider>{p.footer}</LayoutFooter> : undefined}
      />
    </Dialog>
  );
}

export function ConfirmAlert(p: {
  isOpen: boolean; isBusy: boolean; title: string; description: string;
  actionLabel: string; onCancel: () => void; onConfirm: () => void;
}) {
  return (
    <AlertDialog isOpen={p.isOpen} onOpenChange={(open) => { if (!open && !p.isBusy) p.onCancel(); }} title={p.title}
      description={p.description} cancelLabel="Cancel" actionLabel={p.actionLabel} actionVariant="destructive"
      isActionLoading={p.isBusy} onAction={p.onConfirm} />
  );
}

interface State { error: Error | null; resetKey: number }

export class AppErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null, resetKey: 0 };
  static getDerivedStateFromError(error: Error): Partial<State> { return { error }; }
  override render(): ReactNode {
    if (!this.state.error) return <Fragment key={this.state.resetKey}>{this.props.children}</Fragment>;
    return (
      <VStack gap={4} padding={6}>
        <Banner
          status="error" role="alert" collapsible={false}
          title="Workspace UI encountered an unexpected error"
          description={this.state.error.message}
          endContent={
            <Button label="Try Again" variant="primary" size="sm"
              onClick={() => this.setState((s) => ({ error: null, resetKey: s.resetKey + 1 }))} />
          }
        />
      </VStack>
    );
  }
}
