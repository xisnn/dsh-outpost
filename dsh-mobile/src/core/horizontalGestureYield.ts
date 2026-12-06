import React, { createContext, useContext } from 'react';

/**
 * 轻量子容器横向手势仲裁上下文：
 * 当触摸落在空会话可划掉建议卡、代码块或横向滚动附件轨内部时，
 * 子容器在 onTouchStart 通知父级聊天区，使对话页中段右拉侧边抽屉手势让位于子容器；
 * 父级在 onTouchStartCapture 每次新触摸落下时自动复位，杜绝状态泄漏。
 */
const HorizontalGestureYieldContext = createContext<(() => void) | null>(null);

export const HorizontalGestureYieldProvider = HorizontalGestureYieldContext.Provider;

export function useHorizontalGestureYield(): (() => void) | null {
  return useContext(HorizontalGestureYieldContext);
}
