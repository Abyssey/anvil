import { Banner } from "@astryxdesign/core";
import type { SessionNotice } from "../types";

export interface SessionNoticeBannerProps {
  notice: SessionNotice | null;
  onDismiss?: () => void;
}

export function SessionNoticeBanner({ notice, onDismiss }: SessionNoticeBannerProps) {
  if (!notice) return null;
  const blockerLabel = notice.blocking_session_id
    ? `Session (${notice.blocking_session_id})`
    : "Another session";
  return (
    <Banner
      status="warning"
      collapsible={false}
      isDismissable={Boolean(onDismiss)}
      onDismiss={onDismiss}
      title="Workspace write lease timed out"
      description={`${blockerLabel} is currently editing the same project folder. You can continue read-only exploration or retry once the other run finishes.`}
    />
  );
}
