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
import { View } from 'react-native';

import { DocumentShelf } from './DocumentShelf';
import { useDocumentViewer } from '../core/useDocumentViewer';
import {
  getShelfSnapshot,
  subscribeShelf,
  rememberShelfPlacement,
} from '../core/documentShelfStore';
import { shelfKeyOf, type ShelfRect, type ShelfViewport } from '../core/documentShelf';

export function ChatDocumentShelf({ viewport, avoidRect }: { viewport: ShelfViewport; avoidRect: ShelfRect | null }) {
  const viewer = useDocumentViewer();
  const placement = React.useSyncExternalStore(subscribeShelf, getShelfSnapshot, getShelfSnapshot);
  return <DocumentShelf entries={viewer.entries} viewport={viewport} avoidRect={avoidRect}
    activeKey={viewer.open ? shelfKeyOf(viewer.open.uri, viewer.open.name) : null}
    side={placement.side} offsetY={placement.offsetY} onOpen={viewer.openFromShelf}
    onPlacementChange={rememberShelfPlacement} />;
}

export function DocumentViewerHost() {
  const viewer = useDocumentViewer();
  const lastFile = React.useRef(viewer.open);
  if (viewer.open) lastFile.current = viewer.open;
  const file = viewer.open ?? lastFile.current;
  if (!file) return null;
  const {FloatingDocumentViewer} = require('./FloatingDocumentViewer') as typeof import('./FloatingDocumentViewer');
  return (
    <View pointerEvents="box-none" style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0 }}>
      <FloatingDocumentViewer
        visible={viewer.open !== null}
        file={file}
        readBytes={viewer.open?.readBytes}
        readLayout={viewer.open?.readLayout}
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
