import { ModalFrame } from "@/shared/ui";
import { LlmSettingsPane } from "./LlmSettingsPane";

export interface SettingsDialogProps {
  isOpen: boolean;
  onClose: () => void;
  onSaved?: () => void;
}

export function SettingsDialog({ isOpen, onClose, onSaved }: SettingsDialogProps) {
  return (
    <ModalFrame
      isOpen={isOpen}
      onClose={onClose}
      width={480}
      title="LLM Endpoint Settings"
      subtitle="OpenAI-compatible provider credentials (stored in your browser only)."
    >
      <LlmSettingsPane isActive={isOpen} onSaved={onSaved} onDone={onClose} />
    </ModalFrame>
  );
}
