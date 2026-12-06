import { Button, ButtonGroup, HStack, IconButton } from "@astryxdesign/core";
import {
  ArrowsPointingInIcon,
  ArrowsPointingOutIcon,
  MagnifyingGlassMinusIcon,
  MagnifyingGlassPlusIcon,
  MapIcon,
  ViewfinderCircleIcon,
} from "@heroicons/react/24/outline";
import { renderCompactIcon } from "@/shared/ui";

export interface TrailCanvasDockProps {
  zoomPct: number;
  autoFollow: boolean;
  canShowMinimap?: boolean;
  showMinimap: boolean;
  unfoldAll: boolean;
  onZoomOut: () => void;
  onZoomIn: () => void;
  onFit: () => void;
  onToggleAutoFollow: () => void;
  onToggleUnfoldAll: () => void;
  onToggleMinimap: () => void;
}

export function TrailCanvasDock({
  zoomPct,
  autoFollow,
  canShowMinimap = true,
  showMinimap,
  unfoldAll,
  onZoomOut,
  onZoomIn,
  onFit,
  onToggleAutoFollow,
  onToggleUnfoldAll,
  onToggleMinimap,
}: TrailCanvasDockProps) {
  return (
    <HStack gap={1.5} vAlign="center">
      <ButtonGroup label="Canvas zoom controls" size="sm" elevation="low">
        <IconButton
          label="Zoom out"
          tooltip="축소"
          variant="secondary"
          icon={renderCompactIcon(MagnifyingGlassMinusIcon)}
          onClick={onZoomOut}
        />
        <Button
          label={`${zoomPct}%`}
          tooltip="전체 화면 맞춤 (Fit)"
          variant="secondary"
          onClick={onFit}
        />
        <IconButton
          label="Zoom in"
          tooltip="확대"
          variant="secondary"
          icon={renderCompactIcon(MagnifyingGlassPlusIcon)}
          onClick={onZoomIn}
        />
      </ButtonGroup>
      <ButtonGroup label="Canvas view options" size="sm" elevation="low">
        <IconButton
          label={autoFollow ? "실시간 추적 ON" : "화면 고정됨"}
          tooltip={
            autoFollow
              ? "실시간 활성 노드 자동 추적 중 (클릭하여 고정)"
              : "화면 고정됨 (클릭하여 활성 노드로 이동 및 자동 추적)"
          }
          variant={autoFollow ? "primary" : "secondary"}
          icon={renderCompactIcon(ViewfinderCircleIcon)}
          onClick={onToggleAutoFollow}
        />
        <IconButton
          label={unfoldAll ? "모두 접기" : "모두 펼치기"}
          tooltip={unfoldAll ? "모든 스텝 접기" : "모든 스텝 펼치기"}
          variant={unfoldAll ? "primary" : "secondary"}
          icon={renderCompactIcon(unfoldAll ? ArrowsPointingInIcon : ArrowsPointingOutIcon)}
          onClick={onToggleUnfoldAll}
        />
        {canShowMinimap && (
          <IconButton
            label="Toggle minimap"
            tooltip={showMinimap ? "미니맵 숨기기" : "미니맵 보기"}
            variant={showMinimap ? "primary" : "secondary"}
            icon={renderCompactIcon(MapIcon)}
            onClick={onToggleMinimap}
          />
        )}
      </ButtonGroup>
    </HStack>
  );
}
