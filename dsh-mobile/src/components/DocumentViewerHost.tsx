/**
 * R26.3 文档查看器宿主：把「悬浮光晕查看器 + 小书架」挂到 App 根部。
 *
 * 四个真实入口（聊天内链接、附件、产出卡、文件卡/文件库）都只调用
 * `openDocument(...)`，由这里统一渲染唯一的悬浮查看器：
 *   - 展开起点 = 各入口记下的真实点击位置；
 *   - 点卡片外空白处 → 折页收纳进小书架；
 *   - ✕ → 从查看器与书架彻底移除该引用，源文件保留；
 *   - 小书架跨对话共用，只在聊天页显示。
 */
import React from 'react';
import { View, useWindowDimensions } from 'react-native';

import { FloatingDocumentViewer } from './FloatingDocumentViewer';
import { DocumentShelf } from './DocumentShelf';
import { useCurrentScreenName } from '../nav/NavHost';
import { useDocumentViewer } from '../core/useDocumentViewer';
import {
  getShelfSnapshot,
  hydrateShelf,
  rememberShelfPlacement,
} from '../core/documentShelfStore';
import type { ShelfSide } from '../core/documentShelf';

/** 小书架只在聊天页显示。 */
const SHELF_PAGES = new Set(['AgentButler']);

export function DocumentViewerHost() {
  const viewer = useDocumentViewer();
  // 本宿主挂在 NavHost 之外，读不到 NavContext；当前页面名由 NavHost 发布。
  const currentPage = useCurrentScreenName();
  const dims = useWindowDimensions();
  const [side, setSide] = React.useState<ShelfSide>(() => getShelfSnapshot().side);
  const [offsetY, setOffsetY] = React.useState(() => getShelfSnapshot().offsetY);

  React.useEffect(() => {
    void hydrateShelf().then((state) => {
      setSide(state.side);
      setOffsetY(state.offsetY);
    });
  }, []);

  const showShelf = currentPage !== null && SHELF_PAGES.has(currentPage);

  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      {showShelf ? (
        <DocumentShelf
          entries={viewer.entries}
          viewport={{ width: dims.width, height: dims.height, top: 96, bottom: 132 }}
          side={side}
          offsetY={offsetY}
          onOpen={viewer.openFromShelf}
          onPlacementChange={(nextSide, nextOffset) => {
            setSide(nextSide);
            setOffsetY(nextOffset);
            void rememberShelfPlacement(nextSide, nextOffset);
          }}
          activeKey={
            viewer.open
              ? viewer.entries.find(
                  (entry) => entry.uri === viewer.open?.uri || entry.name === viewer.open?.name,
                )?.key ?? null
              : null
          }
        />
      ) : null}

      <FloatingDocumentViewer
        visible={viewer.open !== null}
        file={viewer.open ? { uri: viewer.open.uri, name: viewer.open.name } : null}
        readBytes={viewer.open?.readBytes}
        originRect={viewer.originRect}
        shelved={viewer.shelved}
        onStow={viewer.stow}
        onDismiss={viewer.dismiss}
        onShare={viewer.open?.onShare}
        onSave={viewer.open?.onSave}
        onRetry={viewer.open?.onRetry}
      />
    </View>
  );
}
