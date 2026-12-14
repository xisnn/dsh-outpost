/**
 * 顶栏居中人物胶囊点击弹出的轻量「当前对话信息」卡片：
 * - 展示当前品牌头像、会话标题、消息数与模型状态；
 * - 支持行内快捷改名、切换模型推理、展开侧边栏或清空当前对话；
 * - 基于 MotionModal(sheet) 自动具备 1:1 物理跟手下拉关闭。
 */
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { MotionModal as Modal, SheetPanel, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { RureaLiveAvatar } from './RureaLiveAvatar';
import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { type AgentSessionSummary } from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import { useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';

export function AgentSessionInfoSheet({
  visible,
  session,
  running,
  configured,
  modelLabel,
  threadLength,
  estimatedTokens,
  busy,
  downgradeBlocked,
  onClose,
  onRename,
  onOpenModelSheet,
  onOpenSidebar,
  onClearThread,
  onOpenBuddyPanel,
  buddyAvatarValue,
  buddyDisplayName,
}: {
  visible: boolean;
  session: AgentSessionSummary | null;
  running: boolean;
  configured: boolean;
  modelLabel: string;
  threadLength: number;
  estimatedTokens?: number | null;
  busy: boolean;
  downgradeBlocked: boolean;
  onClose: () => void;
  onRename: (nextTitle: string) => Promise<void> | void;
  onOpenModelSheet: () => void;
  onOpenSidebar: () => void;
  onClearThread: () => void;
  onOpenBuddyPanel?: (tab: '派活' | '主题记忆' | '档案') => void;
  buddyAvatarValue?: string;
  buddyDisplayName?: string;
}) {
  const tv = useTheme();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [editing, setEditing] = useState(false);
  const [titleDraft, setTitleDraft] = useState(session?.title ?? '默认对话');

  useEffect(() => {
    if (!visible) {
      setEditing(false);
      return;
    }
    setTitleDraft(session?.title ?? '默认对话');
  }, [visible, session?.id, session?.title]);

  const title = session?.title ?? '默认对话';
  const identityName = session?.buddyId ? buddyDisplayName ?? title : displayName;
  const usage = session?.cacheUsage;
  const read = usage?.cachedInputTokens;
  const rate = read != null && usage && usage.measuredInputTokens > 0
    ? (100 * read / usage.measuredInputTokens).toFixed(1) + '%'
    : null;
  const attempts = usage?.attempts ?? 0;
  const readReports = usage?.cacheReadReports ?? 0;
  const cacheMissingReports = usage?.cacheMissingReports ?? 0;
  const invalidReports = usage?.invalidReports ?? 0;
  const coverage = attempts > 0 ? (100 * readReports / attempts).toFixed(1) + '%' : null;
  const metaParts = [
    `${threadLength} 条消息`,
    session?.updatedAt ? `更新于 ${formatShortTime(session.updatedAt)}` : null,
    estimatedTokens && estimatedTokens > 0 ? `约 ${estimatedTokens.toLocaleString()} tokens` : null,
  ].filter(Boolean);

  const commit = async () => {
    const clean = titleDraft.trim();
    if (!clean) return;
    await onRename(clean);
    setEditing(false);
  };

  return (
    <Modal
      visible={visible}
      sheet
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.backdrop}>
        <SheetScrim color={tv.colors.scrim} />
        <Pressable
          feedback="none"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessible={false}
        />
        <SheetPanel style={styles.card}>
          <View style={styles.handle} />
          <View style={styles.headerRow}>
            <RureaLiveAvatar
              variant="compact"
              size={44}
              active={running}
              unconfigured={!configured}
              avatarValue={session?.buddyId ? buddyAvatarValue ?? session.avatar : undefined}
              statusDotColor={
                running ? tv.colors.gold : configured ? tv.colors.success : tv.colors.warning
              }
            />
            <View style={styles.headerMeta}>
              <Text style={styles.brandBadge}>{identityName} · 当前对话</Text>
              <Text style={styles.title} numberOfLines={1}>
                {title}
              </Text>
              <Text style={styles.sub} numberOfLines={1}>
                {metaParts.join(' · ')}
              </Text>
            </View>
          </View>

          <View style={styles.usageCard}>
            <View style={styles.usageHead}>
              <Text style={styles.brandBadge}>
                {rate == null ? '提示缓存 · 暂无命中率数据' : usage?.legacy ? '提示缓存 · 历史记录' : '提示缓存命中率'}
              </Text>
              {rate != null ? (
                <View style={styles.usageRatePill}>
                  <Text style={styles.usageRateText}>{rate}</Text>
                </View>
              ) : null}
            </View>
            {read != null && usage && usage.measuredInputTokens > 0 ? (
              <View style={styles.usageTrack}>
                <View
                  style={[
                    styles.usageFill,
                    { width: `${Math.min(100, Math.max(0, (100 * read) / usage.measuredInputTokens))}%` },
                  ]}
                />
              </View>
            ) : null}
            {read != null && (
              <Text style={styles.usageMeta}>
                模型实报缓存 {read.toLocaleString()} / {usage!.measuredInputTokens.toLocaleString()} 个输入 Token
              </Text>
            )}
            {usage?.cacheCreationInputTokens != null && (
              <Text style={styles.usageMeta}>
                已写入缓存 {usage.cacheCreationInputTokens.toLocaleString()} 个 Token
              </Text>
            )}
            {coverage != null && (
              <Text style={styles.usageMeta}>
                升级后本会话含视觉和重试，缓存回报覆盖 {readReports.toLocaleString()} / {attempts.toLocaleString()} 次（{coverage}）
              </Text>
            )}
            {cacheMissingReports > 0 && (
              <Text style={styles.usageMeta}>
                {cacheMissingReports.toLocaleString()} 次未回报缓存用量，未计入命中率
              </Text>
            )}
            {invalidReports > 0 && (
              <Text style={styles.usageMeta}>
                {invalidReports.toLocaleString()} 次缓存字段异常，未计入命中率
              </Text>
            )}
          </View>

          {editing ? (
            <View style={styles.renameBox}>
              <TextInput
                style={styles.renameInput}
                value={titleDraft}
                onChangeText={setTitleDraft}
                placeholder="输入新的对话标题"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={40}
                accessibilityLabel="当前对话新名称"
              />
              <View style={styles.renameActions}>
                <Pressable
                  onPress={() => setEditing(false)}
                  feedback="button"
                  accessibilityRole="button"
                  accessibilityLabel="取消改名"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>取消</Text>
                </Pressable>
                <Pressable
                  onPress={() => void commit()}
                  disabled={busy || !titleDraft.trim()}
                  feedback="button"
                  accessibilityRole="button"
                  accessibilityLabel="保存对话名称"
                  style={[styles.primaryBtn, busy || !titleDraft.trim() ? styles.muted : null]}
                >
                  <Text style={styles.primaryText}>保存名称</Text>
                </Pressable>
              </View>
            </View>
          ) : (
            <View style={styles.actionList}>
              {session?.buddyId && onOpenBuddyPanel ? (
                <>
                  <Pressable
                    onPress={() => { onClose(); onOpenBuddyPanel('派活'); }}
                    feedback="row"
                    accessibilityRole="button"
                    accessibilityLabel="打开伙伴派活"
                    style={styles.actionRow}
                  >
                    <Text style={styles.actionTitle}>派活</Text>
                    <Text style={styles.actionArrow}>›</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => { onClose(); onOpenBuddyPanel('主题记忆'); }}
                    feedback="row"
                    accessibilityRole="button"
                    accessibilityLabel="打开伙伴主题记忆"
                    style={styles.actionRow}
                  >
                    <Text style={styles.actionTitle}>主题记忆</Text>
                    <Text style={styles.actionArrow}>›</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => { onClose(); onOpenBuddyPanel('档案'); }}
                    feedback="row"
                    accessibilityRole="button"
                    accessibilityLabel="打开伙伴档案"
                    style={styles.actionRow}
                  >
                    <Text style={styles.actionTitle}>档案</Text>
                    <Text style={styles.actionArrow}>›</Text>
                  </Pressable>
                </>
              ) : null}
              <Pressable
                onPress={() => setEditing(true)}
                disabled={busy || downgradeBlocked || !session}
                feedback="row"
                accessibilityRole="button"
                accessibilityLabel="重命名当前对话"
                style={[styles.actionRow, busy || downgradeBlocked || !session ? styles.muted : null]}
              >
                <Text style={styles.actionTitle}>重命名当前对话</Text>
                <Text style={styles.actionArrow}>›</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  onClose();
                  onOpenModelSheet();
                }}
                feedback="row"
                accessibilityRole="button"
                accessibilityLabel="切换模型与推理深度"
                style={styles.actionRow}
              >
                <View style={styles.actionMain}>
                  <Text style={styles.actionTitle}>当前模型与推理</Text>
                  <Text style={styles.actionSub} numberOfLines={1}>
                    {modelLabel}
                  </Text>
                </View>
                <Text style={styles.actionArrow}>›</Text>
              </Pressable>

              <Pressable
                onPress={() => {
                  onClose();
                  onOpenSidebar();
                }}
                feedback="row"
                accessibilityRole="button"
                accessibilityLabel="在侧边栏管理全部对话"
                style={styles.actionRow}
              >
                <Text style={styles.actionTitle}>管理全部对话与常用工具</Text>
                <Text style={styles.actionArrow}>›</Text>
              </Pressable>

              {threadLength > 0 ? (
                <Pressable
                  onPress={() => {
                    onClose();
                    onClearThread();
                  }}
                  feedback="row"
                  accessibilityRole="button"
                  accessibilityLabel="清空本机对话"
                  style={[styles.actionRow, styles.dangerRow]}
                >
                  <Text style={styles.dangerText}>清空当前对话</Text>
                </Pressable>
              ) : null}
            </View>
          )}
        </SheetPanel>
      </View>
    </Modal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    backdrop: {
      flex: 1,
      justifyContent: 'flex-end',
      padding: tv.space.md,
      paddingBottom: tv.space.xl,
    },
    card: {
      backgroundColor: C.surfaceElevated,
      borderRadius: tv.radius.xl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingHorizontal: tv.space.lg,
      paddingBottom: tv.space.lg,
      overflow: 'hidden',
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
      marginTop: 10,
      marginBottom: 14,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      paddingBottom: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    headerMeta: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    usageCard: {
      marginTop: 12,
      padding: 12,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    usageHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    usageRatePill: {
      paddingHorizontal: 9,
      paddingVertical: 2.5,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
    },
    usageRateText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    usageTrack: {
      height: 5,
      borderRadius: 3,
      backgroundColor: C.fillControl,
      overflow: 'hidden',
    },
    usageFill: {
      height: '100%',
      borderRadius: 3,
      backgroundColor: C.brand,
    },
    usageMeta: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 17,
      fontVariant: ['tabular-nums'],
    },
    brandBadge: {
      color: C.brand,
      fontSize: tv.type.micro + 0.5,
      fontWeight: '600',
    },
    title: {
      color: C.text,
      fontSize: tv.type.base,
      fontWeight: '700',
    },
    sub: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
    },
    actionList: {
      marginTop: 8,
      marginHorizontal: -tv.space.lg,
      marginBottom: -tv.space.lg,
    },
    actionRow: {
      minHeight: 48,
      paddingHorizontal: tv.space.lg,
      paddingVertical: 8,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
    },
    actionMain: {
      flex: 1,
      minWidth: 0,
    },
    actionTitle: {
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '600',
    },
    actionSub: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginTop: 2,
    },
    actionArrow: {
      color: C.textTertiary,
      fontSize: 18,
      fontWeight: '500',
    },
    dangerRow: {
      marginTop: 4,
      backgroundColor: C.dangerWash,
      justifyContent: 'center',
    },
    dangerText: {
      color: C.danger,
      fontSize: tv.type.sm + 0.5,
      fontWeight: '600',
    },
    renameBox: {
      marginTop: 14,
      gap: 12,
    },
    renameInput: {
      minHeight: 46,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.md,
      color: C.text,
      fontSize: tv.type.sm + 0.5,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    renameActions: {
      flexDirection: 'row',
      justifyContent: 'flex-end',
      gap: 8,
    },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: {
      color: C.onBrand,
      fontSize: tv.type.sm,
      fontWeight: '600',
    },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '500',
    },
    muted: {
      opacity: 0.48,
    },
  });
}
