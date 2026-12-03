import { AlertDialog } from "@astryxdesign/core";

export interface ConfirmAlertProps {
  isOpen: boolean;
  isBusy: boolean;
  title: string;
  description: string;
  actionLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}

export function ConfirmAlert(p: ConfirmAlertProps) {
  return (
    <AlertDialog
      isOpen={p.isOpen}
      onOpenChange={(open) => {
        if (!open && !p.isBusy) p.onCancel();
      }}
      title={p.title}
      description={p.description}
      cancelLabel="Cancel"
      actionLabel={p.actionLabel}
      actionVariant="destructive"
      isActionLoading={p.isBusy}
      onAction={p.onConfirm}
    />
  );
}
