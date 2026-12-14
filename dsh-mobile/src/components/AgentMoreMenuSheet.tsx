import React, { useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { MotionModal as Modal, SheetScrollPanel, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { useDisplayName } from '../core/useBrand';
import { SlideSegmented } from './SlideSegmented';
import { type AgentButlerStyles } from './AgentButlerStyles';
import { type BackgroundDisplayStatus, type AgentSnapshot } from '../core/agent';
import { type ThemeMode } from '../design/tokens';
import { quickPassClient, quickPassSummary, type QuickPassState } from '../core/quickPass';

export function AgentMoreMenuSheet({
  visible,
  styles,
  tv,
  running,
  configured,
  modelLabel,
  remoteMcp,
  background,
  threadLength,
  themeOptions,
  themeValue,
  onThemeChange,
  onClose,
  onOpenSettings,
  onOpenNodes,
  onOpenWorkspace,
  onOpenBrowser,
  onOpenSandbox,
  onOpenMemory,
  onOpenPlaybooks,
  onOpenQuickPass,
  onOpenHistory,
  onOpenBackground,
  onClearThread,
}: {
  visible: boolean;
  styles: AgentButlerStyles;
  tv: {
    colors: {
      success: string;
    };
    setMode: (mode: ThemeMode) => void;
  };
  running: boolean;
  configured: boolean;
  modelLabel: string;
  remoteMcp: AgentSnapshot['remoteMcp'];
  background: BackgroundDisplayStatus | null;
  threadLength: number;
  themeOptions: Array<{ value: ThemeMode; label: string }>;
  themeValue: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onOpenNodes: () => void;
  onOpenWorkspace: () => void;
  onOpenBrowser: () => void;
  onOpenSandbox?: () => void;
  onOpenMemory: () => void;
  onOpenPlaybooks: () => void;
  onOpenQuickPass: () => void;
  onOpenHistory: () => void;
  onOpenBackground: () => void;
  onClearThread: () => void;
}) {
  const [quickPass, setQuickPass] = useState<QuickPassState | null>(null);
  const displayName = useDisplayName();
  useEffect(() => {
    if (!visible) return;
    let current = true;
    const refresh = () => void quickPassClient.get().then(
      (state) => { if (current) setQuickPass(state); },
      () => { if (current) setQuickPass(null); },
    );
    refresh();
    const unsubscribe = quickPassClient.subscribe(refresh);
    return () => { current = false; unsubscribe(); };
  }, [visible]);

  const closeAnd = (action: () => void) => {
    onClose();
    action();
  };

  return (
    <Modal
      visible={visible}
      sheet transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={[styles.sheetBackdrop, { backgroundColor: 'transparent' }]}>
        <SheetScrim color={styles.sheetBackdrop?.backgroundColor} />
        <Pressable
          feedback="none"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />
        <SheetScrollPanel style={[styles.sheetCard, menuStyles.scroll]}>
          <View style={styles.sheetHandle} />
          <View style={styles.menuBrandHeader}>
            <RureaLiveAvatar variant="compact" size={28} active={running} />
            <View style={styles.menuBrandTextWrap}>
              <Text style={styles.sheetTitle}>{displayName} 工作台</Text>
              <Text style={styles.sheetSub}>萤火微明 · 并肩随行</Text>
            </View>
          </View>

          <Pressable
            onPress={() => closeAnd(onOpenSettings)}
            accessibilityRole="button"
            accessibilityLabel="打开模型与凭据设置"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>设置</Text>
              <Text style={styles.menuDesc}>{modelLabel}</Text>
            </View>
            <View style={[styles.menuTag, configured ? styles.menuTagOk : styles.menuTagWarn]}>
              <Text style={[styles.menuTagText, configured ? styles.menuTagTextOk : styles.menuTagTextWarn]}>
                {configured ? '已配置' : '待配置'}
              </Text>
            </View>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenNodes)}
            accessibilityRole="button"
            accessibilityLabel="打开电脑节点与 MCP 管理"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>连接电脑</Text>
              <Text style={styles.menuDesc}>
                {(remoteMcp?.activeToolCount ?? 0) > 0
                  ? `已启用 ${remoteMcp?.enabledNodes ?? 0} 个节点 · ${remoteMcp?.activeToolCount} 个远端工具`
                  : '使用已连接电脑上的文件和工具'}
              </Text>
            </View>
            <Text
              style={[
                styles.menuArrow,
                (remoteMcp?.activeToolCount ?? 0) > 0 ? { color: tv.colors.success } : null,
              ]}
            >
              {(remoteMcp?.activeToolCount ?? 0) > 0 ? '●' : '›'}
            </Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenWorkspace)}
            accessibilityRole="button"
            accessibilityLabel="打开手机工作台"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>手机工作台（文件 · 技能 · 提醒 · 自测）</Text>
              <Text style={styles.menuDesc}>脱离电脑与 API Key 也能浏览笔记、管技能与直测本机工具</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenBrowser)}
            accessibilityRole="button"
            accessibilityLabel="打开内置后台浏览器"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>内置后台浏览器</Text>
              <Text style={styles.menuDesc}>持久化登录态、下载上传与人工接管</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          {onOpenSandbox ? (
            <Pressable
              onPress={() => closeAnd(onOpenSandbox)}
              accessibilityRole="button"
              accessibilityLabel="打开本地 Linux 沙箱"
              style={styles.menuRow}
            >
              <View style={styles.menuMain}>
                <Text style={styles.menuLabel}>本地 Linux 沙箱</Text>
                <Text style={styles.menuDesc}>免 Root 按需扩展包、离线隔离与 /workspace 脚本执行</Text>
              </View>
              <Text style={styles.menuArrow}>›</Text>
            </Pressable>
          ) : null}

          <Pressable
            onPress={() => closeAnd(onOpenMemory)}
            accessibilityRole="button"
            accessibilityLabel={`打开 ${displayName} 记忆`}
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>{displayName} 记忆</Text>
              <Text style={styles.menuDesc}>查看与管理显式偏好、项目背景与事实笔记</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenPlaybooks)}
            accessibilityRole="button"
            accessibilityLabel="打开应用手册"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>应用手册</Text>
              <Text style={styles.menuDesc}>管理已学手册，查找本机应用能力</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenQuickPass)}
            accessibilityRole="button"
            accessibilityLabel="打开快捷通过"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>快捷通过</Text>
              <Text style={styles.menuDesc}>{quickPassSummary(quickPass)}</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenHistory)}
            accessibilityRole="button"
            accessibilityLabel="打开任务历史"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>任务历史与核对</Text>
              <Text style={styles.menuDesc}>查看运行时间线、崩溃恢复与待核对记录</Text>
            </View>
            <Text style={styles.menuArrow}>›</Text>
          </Pressable>

          <Pressable
            onPress={() => closeAnd(onOpenBackground)}
            accessibilityRole="button"
            accessibilityLabel="打开后台屏实验"
            style={styles.menuRow}
          >
            <View style={styles.menuMain}>
              <Text style={styles.menuLabel}>后台虚拟屏</Text>
              <Text style={styles.menuDesc}>
                {background?.connected ? `已连接 #${background.displayId}` : '未连接 · 点击管理或查看画面'}
              </Text>
            </View>
            <Text style={[styles.menuArrow, background?.connected ? { color: tv.colors.success } : null]}>
              {background?.connected ? '●' : '›'}
            </Text>
          </Pressable>

          <View style={styles.menuThemeSection}>
            <Text style={styles.menuThemeTitle}>外观主题</Text>
            <SlideSegmented<ThemeMode>
              compact
              options={themeOptions}
              value={themeValue}
              onChange={onThemeChange}
              accessibilityLabel="快速切换外观主题"
            />
          </View>

          {threadLength > 0 ? (
            <Pressable
              onPress={onClearThread}
              accessibilityRole="button"
              accessibilityLabel="清空本机对话"
              style={[styles.menuRow, styles.menuDangerRow]}
            >
              <Text style={styles.menuDangerText}>清空当前对话</Text>
            </Pressable>
          ) : null}
        </SheetScrollPanel>
      </View>
    </Modal>
  );
}

const menuStyles = StyleSheet.create({ scroll: { flexGrow: 0 } });
