/**
 * Rurea 1:1 物理跟手左侧边二级抽屉：
 * - 抽屉顶栏：左侧品牌头像 + 品牌/自定义名，右侧中性柔底圆形「新建对话」按钮；
 * - 高频常用功能区：等宽圆角浅底小卡（图标在上、文字在下），直达内置浏览器 / 小工具 / 产出文件库 / 定时任务；
 * - 中间主体：分层对话列表（「进行中」与「最近聊天」、状态点、当前选中高亮、行内改名与删除）；
 * - 抽屉底栏：左侧圆底齿轮「设置」入口，右侧当前系统状态指示点与简短状态文案。
 *
 * 手势物理：
 * - 关闭态支持在对话屏左内侧区域水平右滑 1:1 跟随手指拉出（让出系统边缘返回区，不抢垂直滚屏）；
 * - 打开态支持在抽屉或遮罩上向左滑 1:1 推回关闭，遮罩透明度随位移实时插值联动；
 * - 松手依据位移阈值或甩动速度临界阻尼弹簧落位；严格对齐 Reduce Motion。
 */
import {ChatSearch} from './ChatSearch';
import {BuddyAvatar} from './BuddyAvatar';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  BackHandler,
  Easing,
  PanResponder,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { ShortcutGlyph } from './VectorGlyphs';
import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { type AgentSessionSummary } from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import {
  clamp,
  isSidebarCloseGesture,
  isSidebarOpenGesture,
  shouldSettleSidebarOpen,
  sidebarDragProgress,
  sidebarWidthForScreen,
} from '../core/gesturePhysics';
import { useDisplayName } from '../core/useBrand';
import { haptic } from '../design/haptics';
import { MOTION, useMotionPreference } from '../design/motion';
import { useTheme } from '../design/theme';

export interface SidebarGestureController {
  progress: Animated.Value;
  drawerWidth: number;
  interactive: boolean;
  openPanHandlers: ReturnType<typeof PanResponder.create>['panHandlers'];
  closePanHandlers: ReturnType<typeof PanResponder.create>['panHandlers'];
}

export function useSidebarGesture({
  open,
  enabled,
  screenWidth,
  onOpen,
  onClose,
  onDragBegin,
}: {
  open: boolean;
  enabled: boolean;
  screenWidth: number;
  onOpen: () => void;
  onClose: () => void;
  onDragBegin?: () => void;
}): SidebarGestureController {
  const reduceMotion = useMotionPreference();
  const drawerWidth = useMemo(() => sidebarWidthForScreen(screenWidth), [screenWidth]);
  const progress = useRef(new Animated.Value(open ? 1 : 0)).current;
  const [dragging, setDragging] = useState(false);
  const [animating, setAnimating] = useState(false);

  const openRef = useRef(open);
  openRef.current = open;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const screenWidthRef = useRef(screenWidth);
  screenWidthRef.current = screenWidth;
  const drawerWidthRef = useRef(drawerWidth);
  drawerWidthRef.current = drawerWidth;
  const reduceRef = useRef(reduceMotion);
  reduceRef.current = reduceMotion;
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const onDragBeginRef = useRef(onDragBegin);
  onDragBeginRef.current = onDragBegin;

  const dragActiveRef = useRef(false);
  const lastProgressRef = useRef(open ? 1 : 0);
  const runningRef = useRef<Animated.CompositeAnimation | null>(null);
  const settleTokenRef = useRef(0);

  const runSettle = useCallback(
    (targetOpen: boolean, vx = 0, syncState = true) => {
      const token = ++settleTokenRef.current;
      runningRef.current?.stop();
      const target = targetOpen ? 1 : 0;
      lastProgressRef.current = target;
      setAnimating(true);

      if (syncState) {
        if (targetOpen && !openRef.current) onOpenRef.current();
        if (!targetOpen && openRef.current) onCloseRef.current();
      }

      const finish = () => {
        if (settleTokenRef.current !== token) return;
        runningRef.current = null;
        setAnimating(false);
      };

      if (reduceRef.current) {
        const anim = Animated.timing(progress, {
          toValue: target,
          duration: MOTION.reducedFade,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        });
        runningRef.current = anim;
        anim.start(({ finished }) => {
          if (finished) finish();
        });
        return;
      }

      const velocity = clamp((vx * 1000) / Math.max(drawerWidthRef.current, 1), -10, 10);
      const anim = Animated.spring(progress, {
        toValue: target,
        velocity,
        stiffness: 320,
        damping: 34,
        mass: 0.9,
        overshootClamping: true,
        useNativeDriver: true,
      });
      runningRef.current = anim;
      anim.start(({ finished }) => {
        if (finished) finish();
      });
    },
    [progress],
  );

  // 响应外部受控开关（点 ☰、点遮罩、选会话、硬件返回键）
  const prevOpenRef = useRef(open);
  useEffect(() => {
    if (prevOpenRef.current === open) return;
    prevOpenRef.current = open;
    if (dragActiveRef.current) return;
    runSettle(open, 0, false);
  }, [open, runSettle]);

  useEffect(() => {
    if (!open) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      onCloseRef.current();
      return true;
    });
    return () => sub.remove();
  }, [open]);

  useEffect(
    () => () => {
      settleTokenRef.current += 1;
      runningRef.current?.stop();
    },
    [],
  );

  const openPan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponderCapture: (evt, g) => {
          if (!enabledRef.current || openRef.current) return false;
          const startX = evt.nativeEvent.pageX - g.dx;
          return isSidebarOpenGesture(startX, g.dx, g.dy, screenWidthRef.current, openRef.current);
        },
        onMoveShouldSetPanResponder: (evt, g) => {
          if (!enabledRef.current || openRef.current) return false;
          const startX = evt.nativeEvent.pageX - g.dx;
          return isSidebarOpenGesture(startX, g.dx, g.dy, screenWidthRef.current, openRef.current);
        },
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          settleTokenRef.current += 1;
          runningRef.current?.stop();
          dragActiveRef.current = true;
          lastProgressRef.current = 0;
          setDragging(true);
          onDragBeginRef.current?.();
        },
        onPanResponderMove: (_evt, g) => {
          if (!dragActiveRef.current) return;
          const next = sidebarDragProgress(0, g.dx, drawerWidthRef.current);
          lastProgressRef.current = next;
          progress.setValue(next);
        },
        onPanResponderRelease: (_evt, g) => {
          if (!dragActiveRef.current) return;
          dragActiveRef.current = false;
          setDragging(false);
          const willOpen = shouldSettleSidebarOpen(lastProgressRef.current, g.vx, false);
          if (willOpen) haptic('tick');
          prevOpenRef.current = willOpen;
          runSettle(willOpen, g.vx, true);
        },
        onPanResponderTerminate: () => {
          if (!dragActiveRef.current) return;
          dragActiveRef.current = false;
          setDragging(false);
          prevOpenRef.current = false;
          runSettle(false, 0, true);
        },
      }),
    [progress, runSettle],
  );

  const closePan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => false,
        onStartShouldSetPanResponderCapture: () => false,
        onMoveShouldSetPanResponderCapture: (_evt, g) =>
          openRef.current && isSidebarCloseGesture(g.dx, g.dy, openRef.current),
        onMoveShouldSetPanResponder: (_evt, g) =>
          openRef.current && isSidebarCloseGesture(g.dx, g.dy, openRef.current),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          settleTokenRef.current += 1;
          runningRef.current?.stop();
          dragActiveRef.current = true;
          lastProgressRef.current = 1;
          setDragging(true);
        },
        onPanResponderMove: (_evt, g) => {
          if (!dragActiveRef.current) return;
          const next = sidebarDragProgress(1, g.dx, drawerWidthRef.current);
          lastProgressRef.current = next;
          progress.setValue(next);
        },
        onPanResponderRelease: (_evt, g) => {
          if (!dragActiveRef.current) return;
          dragActiveRef.current = false;
          setDragging(false);
          const keepOpen = shouldSettleSidebarOpen(lastProgressRef.current, g.vx, true);
          if (!keepOpen) haptic('tick');
          prevOpenRef.current = keepOpen;
          runSettle(keepOpen, g.vx, true);
        },
        onPanResponderTerminate: () => {
          if (!dragActiveRef.current) return;
          dragActiveRef.current = false;
          setDragging(false);
          prevOpenRef.current = openRef.current;
          runSettle(openRef.current, 0, false);
        },
      }),
    [progress, runSettle],
  );

  return {
    progress,
    drawerWidth,
    interactive: open || dragging || animating,
    openPanHandlers: openPan.panHandlers,
    closePanHandlers: closePan.panHandlers,
  };
}

export interface AgentSidebarDrawerProps {
  open: boolean;
  controller: SidebarGestureController;
  sessions: AgentSessionSummary[];
  activeSessionId: string;
  sessionControlsLocked: boolean;
  sessionBusy: boolean;
  downgradeBlocked: boolean;
  renamingSessionId: string | null;
  renameTitle: string;
  running: boolean;
  configured: boolean;
  modelLabel: string;
  backgroundConnected?: boolean;
  onClose: () => void;
  onBuddy: (session?: AgentSessionSummary) => void;
  onOrdinaryMemory: () => void;
  onChatHit: (hit: import('../core/agent').ChatHit) => void;
  onCreate: () => void;
  onSelect: (sessionId: string) => void;
  onBeginRename: (session: AgentSessionSummary) => void;
  onRenameTitleChange: (title: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onDelete: (session: AgentSessionSummary) => void;
  onOpenMiniApps: () => void;
  onOpenBrowser: () => void;
  onOpenFiles: () => void;
  onOpenReminders: () => void;
  onOpenBackgroundScreens?: () => void;
  onOpenSettings: () => void;
}

export function AgentSidebarDrawer({
  onChatHit, onBuddy, onOrdinaryMemory,
  open,
  controller,
  sessions,
  activeSessionId,
  sessionControlsLocked,
  sessionBusy,
  downgradeBlocked,
  renamingSessionId,
  renameTitle,
  running,
  configured,
  modelLabel,
  backgroundConnected = false,
  onClose,
  onCreate,
  onSelect,
  onBeginRename,
  onRenameTitleChange,
  onCommitRename,
  onCancelRename,
  onDelete,
  onOpenMiniApps,
  onOpenBrowser,
  onOpenFiles,
  onOpenReminders,
  onOpenBackgroundScreens,
  onOpenSettings,
}: AgentSidebarDrawerProps) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  const reduceMotion = useMotionPreference();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const { progress, drawerWidth, interactive, closePanHandlers } = controller;

  const sessionScroll = useRef<ScrollView>(null);
  const lastScroll = useRef({session: activeSessionId, y: 0});
  const restoreScroll = useRef(true);
  if (!interactive) restoreScroll.current = true;

  const translateX = useMemo(
    () =>
      progress.interpolate({
        inputRange: [0, 1],
        outputRange: [-drawerWidth, 0],
      }),
    [drawerWidth, progress],
  );

  const closeAnd = (action: () => void) => {
    onClose();
    action();
  };

  const quickTools = [
    { key: 'browser', title: '浏览器', label: '打开内置浏览器', run: onOpenBrowser },
    { key: 'miniApps', title: '小工具', label: '打开小工具', run: onOpenMiniApps },
    { key: 'files', title: '文件库', label: '打开产出文件库', run: onOpenFiles },
    { key: 'reminders', title: '定时任务', label: '打开定时任务', run: onOpenReminders },
  ] as const;

  const isActiveRunPhase = (phase?: AgentSessionSummary['runPhase']) =>
    phase === 'running' ||
    phase === 'stopping' ||
    phase === 'waiting_user' ||
    phase === 'waiting_phone_seat';

  const runningSessions = useMemo(
    () => sessions.filter((item) => !item.buddyId && isActiveRunPhase(item.runPhase)),
    [sessions],
  );
  const recentSessions = useMemo(
    () => sessions.filter((item) => !item.buddyId && !isActiveRunPhase(item.runPhase)),
    [sessions],
  );

  const footerStatus = running
    ? { label: '运行中', color: tv.colors.gold, textColor: tv.colors.textSecondary }
    : configured
      ? { label: '已就绪', color: tv.colors.success, textColor: tv.colors.textTertiary }
      : { label: '待配置', color: tv.colors.warning, textColor: tv.colors.warning };

  const renderSessionRow = (session: AgentSessionSummary) => {
    const isActive = session.id === activeSessionId;
    const phase = session.runPhase;
    const status =
      phase === 'waiting_user'
        ? '等待确认'
        : phase === 'waiting_phone_seat'
          ? '等待手机座位'
          : phase === 'running' || phase === 'stopping'
            ? '进行中'
            : phase === 'completed'
              ? '已完成'
              : '';
    const statusColor =
      phase === 'waiting_user' || phase === 'waiting_phone_seat'
        ? tv.colors.warning
        : phase === 'running' || phase === 'stopping'
          ? tv.colors.gold
          : phase === 'completed'
            ? tv.colors.success
            : isActive
              ? tv.colors.brand
              : tv.colors.borderStrong;
    const deleteLocked = sessionControlsLocked || Boolean(status && phase !== 'completed');
    const isRenaming = renamingSessionId === session.id;

    return (
      <View
        key={session.id}
        style={[styles.sessionRow, isActive ? styles.sessionRowActive : null]}
      >
        {isRenaming ? (
          <View style={styles.renameRow}>
            <TextInput
              style={styles.renameInput}
              value={renameTitle}
              onChangeText={onRenameTitleChange}
              placeholder="输入会话名称"
              placeholderTextColor={tv.colors.textFaint}
              maxLength={40}
              accessibilityLabel="会话新名称"
            />
            <Pressable onPress={onCommitRename} feedback="button" style={styles.inlineActionBtn}>
              <Text style={styles.inlineActionPrimary}>保存</Text>
            </Pressable>
            <Pressable onPress={onCancelRename} feedback="button" style={styles.inlineActionBtn}>
              <Text style={styles.inlineActionMuted}>取消</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.sessionItemRow}>
            <Pressable
              onPress={() => {
                if (isActive) {
                  onClose();
                } else if (!sessionControlsLocked) {
                  onSelect(session.id);
                }
              }}
              disabled={sessionControlsLocked}
              feedback="row"
              accessibilityRole="button"
              accessibilityLabel={`切换到会话 ${session.title}`}
              style={styles.sessionItemMain}
            >
              <View style={styles.sessionTitleRow}>
                <View style={[styles.sessionDot, { backgroundColor: statusColor }]} />
                <Text
                  style={[
                    styles.sessionTitle,
                    isActive ? styles.sessionTitleActive : null,
                  ]}
                  numberOfLines={1}
                >
                  {session.title}
                </Text>
              </View>
              <Text style={styles.sessionMeta} numberOfLines={1}>
                {status ? `${status} · ` : ''}
                {session.messageCount} 条 · {formatShortTime(session.updatedAt) || '新建'}
                {session.compactedCount ? ` · 已压缩 ${session.compactedCount} 条` : ''}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => onBeginRename(session)}
              disabled={sessionBusy || downgradeBlocked}
              feedback="icon"
              accessibilityRole="button"
              accessibilityLabel={`重命名会话 ${session.title}`}
              style={styles.inlineActionBtn}
            >
              <Text style={styles.inlineActionPrimary}>改名</Text>
            </Pressable>
            <Pressable
              onPress={() => onDelete(session)}
              disabled={deleteLocked}
              feedback="icon"
              accessibilityRole="button"
              accessibilityLabel={`删除会话 ${session.title}`}
              style={[styles.inlineActionBtn, deleteLocked ? styles.muted : null]}
            >
              <Text style={styles.inlineActionDanger}>删除</Text>
            </Pressable>
          </View>
        )}
      </View>
    );
  };

  const panelAnimatedStyle = reduceMotion
    ? { opacity: progress }
    : { transform: [{ translateX }] };

  return (
    <View
      style={[styles.overlay, !interactive ? styles.overlayIdle : null]}
      pointerEvents={interactive ? 'auto' : 'none'}
      importantForAccessibility={interactive ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!interactive}
      {...closePanHandlers}
    >
      {interactive && <>
      {/* 右侧半透明遮罩：透明度 1:1 联动抽屉位移 */}
      <Animated.View
        pointerEvents="none"
        accessible={false}
        style={[
          StyleSheet.absoluteFillObject,
          { backgroundColor: tv.colors.scrim, opacity: progress },
        ]}
      />
      <Pressable
        feedback="none"
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel="关闭侧边栏"
        accessible={open}
      />

      {/* 左侧边二级抽屉主体 */}
      <Animated.View
        style={[
          styles.panel,
          { width: drawerWidth, paddingTop: insets.top + 10 },
          panelAnimatedStyle,
        ]}
        accessibilityViewIsModal={open}
      >
        {/* 1. 抽屉顶栏：左侧品牌头像 + 名称，右侧中性柔底圆形新建对话按钮 */}
        <View style={styles.drawerHeader}>
          <RureaLiveAvatar
            variant="compact"
            size={32}
            active={running}
            unconfigured={!configured}
            statusDotColor={footerStatus.color}
          />
          <View style={styles.drawerBrandCol}>
            <Text style={styles.drawerBrandName} numberOfLines={1}>
              {displayName}
            </Text>
            {configured && modelLabel ? (
              <Text style={styles.drawerBrandModel} numberOfLines={1}>
                {modelLabel}
              </Text>
            ) : null}
          </View>
          <Pressable
            onPress={onCreate}
            disabled={sessionControlsLocked}
            feedback="icon"
            accessibilityRole="button"
            accessibilityLabel="新建对话"
            style={[styles.newChatHit, sessionControlsLocked ? styles.muted : null]}
          >
            <View style={styles.newChatCircle}>
              <Text style={styles.newChatPlus}>＋</Text>
            </View>
          </Pressable>
        </View>

        {open && <ChatSearch onHit={onChatHit} />}
        {/* 2. 高频常用功能等宽圆角小卡区（图标在上、文字在下） */}
        <View style={styles.shortcutsRow}>
          {quickTools.map((tool) => (
            <Pressable
              key={tool.key}
              onPress={() => closeAnd(tool.run)}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={tool.label}
              style={styles.shortcutCard}
            >
              <ShortcutGlyph kind={tool.key} size={22} color={tv.colors.text} />
              <Text style={styles.shortcutLabel} numberOfLines={1}>
                {tool.title}
              </Text>
            </Pressable>
          ))}
        </View>

        {/* 3. 中间主体：分层对话列表（「进行中」与「最近聊天」） */}
        <ScrollView
            ref={sessionScroll}
            onContentSizeChange={() => {
              if (!restoreScroll.current) return;
              restoreScroll.current = false;
              if (lastScroll.current.session === activeSessionId && lastScroll.current.y > 0) {
                sessionScroll.current?.scrollTo({y: lastScroll.current.y, animated: false});
              }
            }}
            onScroll={event => { lastScroll.current = {session: activeSessionId, y: event.nativeEvent.contentOffset.y}; }}
            scrollEventThrottle={64}
          style={styles.sessionList}
          contentContainerStyle={styles.sessionListContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          <View style={styles.sessionSection}>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>伙伴</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="新建伙伴"
                disabled={sessionControlsLocked}
                onPress={() => closeAnd(() => onBuddy())}
                style={styles.sectionActionPill}
              >
                <Text style={styles.inlineActionPrimary}>＋ 新建伙伴</Text>
              </Pressable>
            </View>
            <View style={styles.sessionGroup}>
              {sessions.filter(item => item.buddyId === item.id).map(item => {
                const jobs = sessions.filter(child => child.parentId === item.id && isActiveRunPhase(child.runPhase));
                const isBuddyActive = item.id === activeSessionId;
                return (
                  <View key={item.id} style={[styles.sessionRow, isBuddyActive ? styles.sessionRowActive : null]}>
                    <View style={styles.sessionItemRow}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={'进入伙伴 ' + item.title}
                        onPress={() => onSelect(item.id)}
                        style={[styles.sessionItemMain, styles.buddyRowMain]}
                      >
                        <BuddyAvatar value={item.avatar} size={34} />
                        <View style={styles.buddyRowText}>
                          <Text
                            style={[styles.sessionTitle, isBuddyActive ? styles.sessionTitleActive : null]}
                            numberOfLines={1}
                          >
                            {item.title}
                          </Text>
                          <Text style={styles.sessionMeta} numberOfLines={1}>
                            {jobs.some(j => j.runPhase === 'waiting_user')
                              ? '等待你确认'
                              : jobs.length
                                ? jobs.length + ' 项后台任务'
                                : item.lastBeat
                                  ? '最近有搭话'
                                  : '长期对话'}
                          </Text>
                        </View>
                      </Pressable>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={'编辑伙伴 ' + item.title}
                        onPress={() => closeAnd(() => onBuddy(item))}
                        style={styles.inlineActionBtn}
                      >
                        <Text style={styles.inlineActionPrimary}>设置</Text>
                      </Pressable>
                    </View>
                  </View>
                );
              })}
            </View>
          </View>
          <View style={styles.ordinaryDivider}>
            <View style={styles.sectionHead}>
              <Text style={styles.sectionTitle}>普通对话</Text>
              <View style={styles.sectionActionGroup}>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => closeAnd(onOrdinaryMemory)}
                  style={styles.sectionActionPill}
                >
                  <Text style={styles.inlineActionMuted}>记忆</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="新建普通对话"
                  onPress={onCreate}
                  disabled={sessionControlsLocked}
                  style={styles.sectionActionPill}
                >
                  <Text style={styles.inlineActionPrimary}>＋ 新建</Text>
                </Pressable>
              </View>
            </View>
          </View>
          {runningSessions.length > 0 || backgroundConnected ? (
            <View style={styles.sessionSection}>
              <View style={styles.sectionHead}>
                <View style={styles.sectionHeadLeft}>
                  <Text style={styles.sectionTitle}>进行中</Text>
                  {runningSessions.length > 0 ? (
                    <Text style={styles.sectionCount}>{runningSessions.length}</Text>
                  ) : null}
                </View>
                {onOpenBackgroundScreens ? (
                  <Pressable
                    onPress={() => closeAnd(onOpenBackgroundScreens)}
                    feedback="button"
                    hitSlop={6}
                    accessibilityRole="button"
                    accessibilityLabel="打开后台屏"
                    style={styles.screensLinkBtn}
                  >
                    {backgroundConnected ? (
                      <View style={[styles.screensLinkDot, { backgroundColor: tv.colors.success }]} />
                    ) : null}
                    <Text style={styles.screensLinkText}>后台屏 ›</Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.sessionGroup}>
                {runningSessions.map(renderSessionRow)}
                {runningSessions.length === 0 && backgroundConnected && onOpenBackgroundScreens ? (
                  <Pressable
                    onPress={() => closeAnd(onOpenBackgroundScreens)}
                    feedback="row"
                    accessibilityRole="button"
                    accessibilityLabel="查看已连接的后台屏"
                    style={styles.liveScreenBanner}
                  >
                    <View style={[styles.sessionDot, { backgroundColor: tv.colors.success }]} />
                    <View style={styles.liveScreenBannerText}>
                      <Text style={styles.sessionTitle} numberOfLines={1}>
                        后台副屏运行中
                      </Text>
                      <Text style={styles.sessionMeta} numberOfLines={1}>
                        点击查看实时画面与全屏缩放
                      </Text>
                    </View>
                    <Text style={styles.liveScreenChevron}>›</Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
          ) : null}

          {recentSessions.length > 0 ? (
            <View style={styles.sessionSection}>
              <View style={styles.sectionHead}>
                <Text style={styles.sectionTitle}>最近聊天</Text>
                <Text style={styles.sectionCount}>{recentSessions.length}</Text>
              </View>
              <View style={styles.sessionGroup}>
                {recentSessions.map(renderSessionRow)}
              </View>
            </View>
          ) : null}
        </ScrollView>

        {/* 4. 抽屉底栏：左侧圆底齿轮「设置」入口，右侧当前系统状态指示点与简短文案 */}
        <View style={[styles.footerWrap, { paddingBottom: Math.max(insets.bottom, 10) }]}>
          <Pressable
            onPress={() => closeAnd(onOpenSettings)}
            feedback="row"
            accessibilityRole="button"
            accessibilityLabel="打开设置"
            style={styles.settingsEntry}
          >
            <View style={styles.settingsCircle}>
              <Text style={styles.settingsGlyph}>⚙</Text>
            </View>
            <Text style={styles.settingsLabel}>设置</Text>
          </Pressable>

          <View style={styles.statusPill} accessibilityLabel={`当前状态 ${footerStatus.label}`}>
            <View style={[styles.statusDot, { backgroundColor: footerStatus.color }]} />
            <Text style={[styles.statusText, { color: footerStatus.textColor }]} numberOfLines={1}>
              {footerStatus.label}
            </Text>
          </View>
        </View>
      </Animated.View>
      </>}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const shadowColor = tv.isDark ? '#09070E' : '#2E243B';
  return StyleSheet.create({
    overlay: {
      ...StyleSheet.absoluteFillObject,
      zIndex: 40,
      flexDirection: 'row',
    },
    overlayIdle: {
      opacity: 0,
    },
    panel: {
      height: '100%',
      backgroundColor: C.bg,
      borderTopRightRadius: 24,
      borderBottomRightRadius: 24,
      borderRightWidth: StyleSheet.hairlineWidth,
      borderRightColor: C.border,
      elevation: 18,
      shadowColor,
      shadowOpacity: tv.isDark ? 0.45 : 0.16,
      shadowRadius: 22,
      shadowOffset: { width: 4, height: 0 },
      overflow: 'hidden',
    },
    drawerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingLeft: 18,
      paddingRight: 10,
      paddingTop: 6,
      paddingBottom: 10,
      gap: 11,
    },
    drawerBrandCol: {
      flex: 1,
      minWidth: 0,
    },
    drawerBrandName: {
      color: C.text,
      fontSize: tv.type.lg,
      fontWeight: '700',
      letterSpacing: 0.2,
    },
    drawerBrandModel: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      marginTop: 1,
    },
    newChatHit: {
      width: 44,
      height: 44,
      borderRadius: 22,
      alignItems: 'center',
      justifyContent: 'center',
    },
    newChatCircle: {
      width: 38,
      height: 38,
      borderRadius: 19,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    newChatPlus: {
      color: C.text,
      fontSize: 18,
      fontWeight: '500',
      includeFontPadding: false,
    },
    shortcutsRow: {
      flexDirection: 'row',
      paddingHorizontal: 12,
      paddingTop: 4,
      paddingBottom: 8,
      gap: 8,
    },
    shortcutCard: {
      flex: 1,
      height: 70,
      borderRadius: 14,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingHorizontal: 9,
      paddingVertical: 11,
      justifyContent: 'space-between',
      alignItems: 'flex-start',
    },
    shortcutIcon: {
      color: C.text,
      fontSize: 19,
      fontWeight: '500',
      includeFontPadding: false,
    },
    shortcutLabel: {
      color: C.text,
      fontSize: tv.type.micro + 1,
      fontWeight: '600',
    },
    sessionSection: {
      marginTop: 8,
    },
    sectionHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 10,
      paddingBottom: 6,
      minHeight: 34,
    },
    sectionHeadLeft: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sectionTitle: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      fontWeight: '600',
      letterSpacing: 0.4,
    },
    sectionCount: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontVariant: ['tabular-nums'],
    },
    screensLinkBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 5,
      minHeight: 32,
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
    },
    screensLinkDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    screensLinkText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    liveScreenBanner: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      minHeight: 48,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      paddingHorizontal: 12,
      paddingVertical: 8,
    },
    liveScreenBannerText: {
      flex: 1,
      minWidth: 0,
    },
    liveScreenChevron: {
      color: C.textTertiary,
      fontSize: 16,
      fontWeight: '500',
    },
    sessionList: {
      flex: 1,
    },
    sessionListContent: {
      paddingHorizontal: 12,
      paddingBottom: 14,
    },
    sessionGroup: {
      gap: 6,
    },
    sessionRow: {
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    sessionRowActive: {
      backgroundColor: C.brandWash,
    },
    sessionItemRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 2,
    },
    sessionItemMain: {
      flex: 1,
      minHeight: 44,
      justifyContent: 'center',
      paddingRight: 4,
      borderRadius: tv.radius.xs,
    },
    sessionTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    sessionDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
      flexShrink: 0,
    },
    sessionTitle: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
    sessionTitleActive: {
      color: C.brand,
    },
    sessionMeta: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      marginTop: 2,
      marginLeft: 14,
    },
    sectionActionGroup: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    sectionActionPill: {
      minHeight: 36,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    buddyRowMain: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    buddyRowText: {
      flex: 1,
      minWidth: 0,
    },
    ordinaryDivider: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      paddingTop: 10,
      marginBottom: 4,
    },
    inlineActionBtn: {
      minHeight: 44,
      minWidth: 44,
      paddingHorizontal: 6,
      borderRadius: tv.radius.xs,
      alignItems: 'center',
      justifyContent: 'center',
    },
    inlineActionPrimary: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    inlineActionMuted: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      fontWeight: '500',
    },
    inlineActionDanger: {
      color: C.danger,
      fontSize: tv.type.xs,
      fontWeight: '500',
    },
    renameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      paddingVertical: 2,
    },
    renameInput: {
      flex: 1,
      minHeight: 38,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.xs,
      color: C.text,
      fontSize: tv.type.xs,
      paddingHorizontal: 8,
      paddingVertical: 6,
    },
    footerWrap: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      backgroundColor: C.bg,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingTop: 8,
      gap: 8,
    },
    settingsEntry: {
      minHeight: 46,
      borderRadius: 14,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      paddingHorizontal: 6,
      paddingRight: 12,
    },
    settingsCircle: {
      width: 32,
      height: 32,
      borderRadius: 16,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    settingsGlyph: {
      color: C.text,
      fontSize: 16,
      includeFontPadding: false,
    },
    settingsLabel: {
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '600',
    },
    statusPill: {
      minHeight: 46,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 10,
    },
    statusDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
    },
    statusText: {
      fontSize: tv.type.xs,
      fontWeight: '500',
    },
    muted: {
      opacity: 0.48,
    },
  });
}
