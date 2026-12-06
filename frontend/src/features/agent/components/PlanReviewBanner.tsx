import type { ReactNode } from "react";
import { Banner, Button, HStack, VStack } from "@astryxdesign/core";

export interface PlanReviewBannerProps {
  description: string;
  topContent?: ReactNode;
  startAction?: ReactNode;
  middleAction?: ReactNode;
  isBusy?: boolean;
  onApprove: () => void;
  onCancel: () => void;
}

export function PlanReviewBanner(p: PlanReviewBannerProps) {
  return (
    <Banner
      status="info"
      collapsible={false}
      title="Plan ready for review"
      description={p.description}
    >
      <VStack gap={2}>
        {p.topContent}
        <HStack gap={2} hAlign="end">
          {p.startAction}
          <Button
            label="Cancel"
            variant="ghost"
            size="sm"
            isDisabled={p.isBusy}
            onClick={p.onCancel}
          />
          {p.middleAction}
          <Button
            label="Proceed"
            variant="primary"
            size="sm"
            isDisabled={p.isBusy}
            onClick={p.onApprove}
          />
        </HStack>
      </VStack>
    </Banner>
  );
}
