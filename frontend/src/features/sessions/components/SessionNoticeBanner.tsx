import { Banner } from "@astryxdesign/core";
import type { SessionNotice } from "../types";

export interface SessionNoticeBannerProps {
  notice: SessionNotice | null;
  onDismiss?: () => void;
}

export function SessionNoticeBanner({ notice, onDismiss }: SessionNoticeBannerProps) {
  if (!notice) return null;
  const blockerLabel = notice.blocking_session_id ? `세션 (${notice.blocking_session_id})` : "다른 세션";
  return (
    <Banner
      status="warning"
      collapsible={false}
      isDismissable={Boolean(onDismiss)}
      onDismiss={onDismiss}
      title="동시 쓰기 대기 초과"
      description={`${blockerLabel}이 같은 프로젝트 폴더를 수정 중이어서 쓰기 리스를 얻지 못했습니다. 읽기·분석을 계속하거나 상대 작업이 끝난 뒤 다시 시도하세요.`}
    />
  );
}
