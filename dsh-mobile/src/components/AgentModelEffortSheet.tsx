/**
 * Rurea × CDS 聊天底栏快速切换抽屉（Model + Thinking Effort）：
 * - 让用户在聊天页点一次模型胶囊就能切换已保存的多模型方案或 5 档推理深度；
 * - 完整新建/编辑/测速保留在设置页，本组件职责轻量明确。
 */
import React, { useMemo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { MotionModal as Modal, SheetPanel, SheetContentScrollView, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { useTheme } from '../design/theme';
import {
  PROTOCOL_LABELS,
  type AgentModelProfilesState,
  type AgentThinkingEffort,
  type AgentWebSearchMode,
} from '../core/agent';
import { THINKING_EFFORT_OPTIONS } from '../core/agentR4';
import { WEB_SEARCH_MODE_OPTIONS } from '../core/agentUi';
import {
  computeContextMeter,
  formatContextWindowLabel,
  willSwitchShrinkContext,
} from '../core/agentR5';

export function AgentModelEffortSheet({
  visible,
  profilesState,
  busy = false,
  compacting = false,
  error = null,
  estimatedTokens = null,
  resumeHint = null,
  onSelectProfile,
  onSelectEffort,
  onSelectWebSearchMode,
  onCompactSession,
  onOpenSettings,
  onClose,
}: {
  visible: boolean;
  profilesState: AgentModelProfilesState | null;
  busy?: boolean;
  compacting?: boolean;
  error?: string | null;
  estimatedTokens?: number | null;
  resumeHint?: string | null;
  onSelectProfile: (profileId: string) => void;
  onSelectEffort: (effort: AgentThinkingEffort) => void;
  onSelectWebSearchMode?: (mode: AgentWebSearchMode) => void;
  onCompactSession?: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const activeEffort = profilesState?.thinkingEffort ?? 'auto';
  const activeEffortMeta =
    THINKING_EFFORT_OPTIONS.find((item) => item.value === activeEffort) ?? THINKING_EFFORT_OPTIONS[0];
  const activeWebSearchMode = profilesState?.webSearchMode ?? 'auto';
  const activeWebSearchMeta =
    WEB_SEARCH_MODE_OPTIONS.find((item) => item.value === activeWebSearchMode) ??
    WEB_SEARCH_MODE_OPTIONS[0];
  const profiles = profilesState?.profiles ?? [];
  const activeProfile =
    profiles.find((p) => p.id === profilesState?.activeProfileId) ?? profiles[0] ?? null;
  const meter = computeContextMeter(estimatedTokens, activeProfile?.contextWindow ?? 128_000);

  return (
    <Modal visible={visible} sheet transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.backdrop, { backgroundColor: 'transparent' }]}>
        <SheetScrim color={styles.backdrop?.backgroundColor} />
        <Pressable
          onPress={onClose}
          accessibilityLabel="关闭模型与推理选择"
          style={styles.dismissArea}
        />
        <SheetPanel style={styles.sheet}>
          <View style={styles.header}>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>{resumeHint ? '选择备用模型并续跑' : '模型与推理设置'}</Text>
              <Text style={styles.subtitle}>
                {resumeHint || '切换已保存模型方案、管理上下文与思考深度'}
              </Text>
            </View>
            <Pressable
              onPress={onOpenSettings}
              accessibilityRole="button"
              accessibilityLabel="前往完整模型设置"
              style={styles.managePill}
            >
              <Text style={styles.managePillText}>管理方案 ›</Text>
            </Pressable>
          </View>

          {error ? <Text style={styles.errorText}>{error}</Text> : null}

          {meter ? (
            <View style={styles.meterCard}>
              <View style={styles.meterTop}>
                <Text style={styles.meterLabel}>{meter.label}</Text>
                {onCompactSession ? (
                  <Pressable
                    disabled={busy || compacting}
                    onPress={onCompactSession}
                    accessibilityRole="button"
                    accessibilityLabel="一键压缩上下文"
                    style={styles.compactPill}
                  >
                    <Text style={styles.compactPillText}>
                      {compacting ? '压缩中…' : '一键压缩上下文'}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
              <View style={styles.meterBarTrack}>
                <View
                  style={[
                    styles.meterBarFill,
                    {
                      width: `${Math.max(4, meter.percent)}%`,
                      backgroundColor:
                        meter.tone === 'danger'
                          ? tv.colors.danger
                          : meter.tone === 'warning'
                            ? tv.colors.warning
                            : tv.colors.brand,
                    },
                  ]}
                />
              </View>
            </View>
          ) : null}

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>推理深度（Thinking Effort）</Text>
            <View style={styles.effortRow}>
              {THINKING_EFFORT_OPTIONS.map((option) => {
                const selected = option.value === activeEffort;
                return (
                  <Pressable
                    key={option.value}
                    disabled={busy}
                    onPress={() => onSelectEffort(option.value)}
                    accessibilityRole="button"
                    accessibilityLabel={`切换推理深度为 ${option.label}`}
                    style={[styles.effortChip, selected ? styles.effortChipActive : null]}
                  >
                    <Text style={[styles.effortText, selected ? styles.effortTextActive : null]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.effortHint}>{activeEffortMeta.hint}</Text>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>联网搜索（Web Search）</Text>
            <View style={styles.effortRow}>
              {WEB_SEARCH_MODE_OPTIONS.map((option) => {
                const selected = option.value === activeWebSearchMode;
                return (
                  <Pressable
                    key={option.value}
                    disabled={busy || !onSelectWebSearchMode}
                    onPress={() => onSelectWebSearchMode?.(option.value)}
                    accessibilityRole="button"
                    accessibilityLabel={`切换联网搜索为 ${option.label}`}
                    style={[styles.effortChip, selected ? styles.effortChipActive : null]}
                  >
                    <Text style={[styles.effortText, selected ? styles.effortTextActive : null]}>
                      {option.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.effortHint}>{activeWebSearchMeta.hint}</Text>
          </View>

          <View style={styles.section}>
            <Text style={styles.sectionTitle}>已保存模型方案（{profiles.length}）</Text>
            {profiles.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>尚未保存模型方案，请前往设置页添加 API Key。</Text>
                <Pressable
                  onPress={onOpenSettings}
                  accessibilityRole="button"
                  accessibilityLabel="立即配置模型"
                  style={styles.emptyBtn}
                >
                  <Text style={styles.emptyBtnText}>立即配置</Text>
                </Pressable>
              </View>
            ) : (
              <SheetContentScrollView style={styles.profileList} nestedScrollEnabled>
                {profiles.map((profile) => {
                  const selected = profile.id === profilesState?.activeProfileId;
                  const winLabel = formatContextWindowLabel(profile.contextWindow);
                  const shrinkWarn =
                    !selected && willSwitchShrinkContext(estimatedTokens, profile.contextWindow);
                  return (
                    <Pressable
                      key={profile.id}
                      disabled={busy}
                      onPress={() => onSelectProfile(profile.id)}
                      accessibilityRole="button"
                      accessibilityLabel={`切换到模型方案 ${profile.name}`}
                      style={[styles.profileCard, selected ? styles.profileCardActive : null]}
                    >
                      <View style={styles.profileMain}>
                        <View style={styles.profileNameRow}>
                          <View
                            style={[
                              styles.keyDot,
                              { backgroundColor: profile.hasKey ? tv.colors.success : tv.colors.warning },
                            ]}
                          />
                          <Text style={styles.profileName} numberOfLines={1}>
                            {profile.name}
                          </Text>
                          <View style={styles.windowBadge}>
                            <Text style={styles.windowBadgeText}>{winLabel}</Text>
                          </View>
                        </View>
                        <Text style={styles.profileMeta} numberOfLines={1}>
                          {profile.model || '未填模型'} · {PROTOCOL_LABELS[profile.protocol] ?? profile.protocol}
                        </Text>
                        {shrinkWarn ? (
                          <Text style={styles.shrinkWarnText}>窗口较小，将自动压缩</Text>
                        ) : null}
                      </View>
                      <Text style={[styles.profileCheck, selected ? styles.profileCheckActive : null]}>
                        {selected ? (resumeHint ? '用当前续跑' : '当前使用') : (resumeHint ? '切换并续跑' : '切换')}
                      </Text>
                    </Pressable>
                  );
                })}
              </SheetContentScrollView>
            )}
          </View>
        </SheetPanel>
      </View>
    </Modal>
  );
}

const makeStyles = (tv: ReturnType<typeof useTheme>) => {
  const C = tv.colors;
  return StyleSheet.create({
    meterCard: {
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    meterTop: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
    },
    meterLabel: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      fontFamily: 'monospace',
      flex: 1,
    },
    compactPill: {
      paddingHorizontal: tv.space.sm,
      paddingVertical: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    compactPillText: {
      color: C.brand,
      fontSize: tv.type.micro + 0.5,
      fontWeight: '600',
    },
    meterBarTrack: {
      height: 5,
      borderRadius: 3,
      backgroundColor: C.fillControl,
      overflow: 'hidden',
    },
    meterBarFill: {
      height: '100%',
      borderRadius: 3,
    },
    windowBadge: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    windowBadgeText: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontFamily: 'monospace',
    },
    shrinkWarnText: {
      color: C.warning,
      fontSize: tv.type.micro,
      fontWeight: '600',
    },
    backdrop: {
      flex: 1,
      backgroundColor: C.scrim,
      justifyContent: 'flex-end',
    },
    dismissArea: {
      flex: 1,
    },
    sheet: {
      backgroundColor: C.surfaceElevated,
      borderTopLeftRadius: tv.radius.xl,
      borderTopRightRadius: tv.radius.xl,
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.lg,
      paddingBottom: tv.space.xl,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: tv.space.md,
      maxHeight: '78%',
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
    },
    headerTextWrap: {
      flex: 1,
      gap: 2,
    },
    title: {
      color: C.text,
      fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
      fontSize: tv.type.base,
      fontWeight: '700',
      letterSpacing: 0.3,
    },
    subtitle: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
    },
    managePill: {
      paddingHorizontal: tv.space.md,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    managePillText: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    errorText: {
      color: C.danger,
      fontSize: tv.type.xs,
    },
    section: {
      gap: tv.space.xs,
    },
    sectionTitle: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    effortRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tv.space.xs,
    },
    effortChip: {
      paddingHorizontal: tv.space.md,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
    },
    effortChipActive: {
      borderColor: C.brand,
      backgroundColor: C.brandWash,
    },
    effortText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    effortTextActive: {
      color: C.brand,
    },
    effortHint: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      lineHeight: 16,
    },
    profileList: {
      maxHeight: 240,
    },
    profileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm,
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
      marginBottom: tv.space.xs,
    },
    profileCardActive: {
      borderColor: C.brand,
      backgroundColor: C.brandWash,
    },
    profileMain: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    profileNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    keyDot: {
      width: 7,
      height: 7,
      borderRadius: 3.5,
    },
    profileName: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '600',
      flex: 1,
    },
    profileMeta: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      fontFamily: 'monospace',
    },
    profileCheck: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    profileCheckActive: {
      color: C.brand,
    },
    emptyBox: {
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'flex-start',
      gap: tv.space.sm,
    },
    emptyText: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 18,
    },
    emptyBtn: {
      paddingHorizontal: tv.space.md,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
    },
    emptyBtnText: {
      color: C.onBrand,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
  });
};
