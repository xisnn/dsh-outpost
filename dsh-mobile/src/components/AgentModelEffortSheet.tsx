/**
 * Rurea × Hotaru 聊天底栏快速切换抽屉（多 Key 模型池 + 准确思考强度）：
 * - 按服务商 / Key 分组列出全部已启用模型，跨多个 API Key 一键秒切；
 * - 思考强度档位严格按当前模型与协议真实支持情况动态呈现（非推理模型不展示无效档位）；
 * - 保留上下文占用条、一键压缩上下文、联网搜索模式与备用模型续跑入口。
 */
import React, { useMemo } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';

import { MotionModal as Modal, SheetPanel, SheetContentScrollView, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';
import { OpticalCapsule } from './OpticalCapsule';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import {
  capsuleContainerStyle,
  capsuleTextStyle,
  computeCapsuleOptics,
} from '../rurea/capsuleOptics';
import {
  PROTOCOL_LABELS,
  type AgentModelProfile,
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
import {
  compactModelLabel,
  getModelThinkingSpec,
  normalizeEffortForModel,
} from '../core/modelThinking';

function enabledModelsOf(profile: AgentModelProfile): string[] {
  const list = (profile.enabledModels ?? []).map((item) => item.trim()).filter(Boolean);
  if (list.length > 0) return list;
  return profile.model?.trim() ? [profile.model.trim()] : [];
}

export function AgentModelEffortSheet({
  visible,
  profilesState,
  busy = false,
  compacting = false,
  error = null,
  estimatedTokens = null,
  resumeHint = null,
  onSelectProfile,
  onSelectProfileModel,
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
  onSelectProfileModel?: (profileId: string, model: string) => void;
  onSelectEffort: (effort: AgentThinkingEffort) => void;
  onSelectWebSearchMode?: (mode: AgentWebSearchMode) => void;
  onCompactSession?: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}) {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const profiles = profilesState?.profiles ?? [];
  const activeProfile =
    profiles.find((p) => p.id === profilesState?.activeProfileId) ?? profiles[0] ?? null;

  const thinkingSpec = useMemo(
    () => getModelThinkingSpec(activeProfile?.protocol, activeProfile?.model),
    [activeProfile?.protocol, activeProfile?.model],
  );
  const activeEffort =
    normalizeEffortForModel(
      activeProfile?.protocol,
      activeProfile?.model,
      profilesState?.thinkingEffort ?? activeProfile?.thinkingEffort ?? 'auto',
    ) ?? 'auto';
  const visibleEffortOptions = useMemo(
    () => THINKING_EFFORT_OPTIONS.filter((opt) => thinkingSpec.tiers.includes(opt.value)),
    [thinkingSpec.tiers],
  );
  const activeEffortMeta =
    visibleEffortOptions.find((item) => item.value === activeEffort) ?? visibleEffortOptions[0] ?? null;

  const activeWebSearchMode = profilesState?.webSearchMode ?? 'auto';
  const activeWebSearchMeta =
    WEB_SEARCH_MODE_OPTIONS.find((item) => item.value === activeWebSearchMode) ??
    WEB_SEARCH_MODE_OPTIONS[0];
  const meter = computeContextMeter(estimatedTokens, activeProfile?.contextWindow ?? 128_000);
  const totalEnabledModels = useMemo(
    () => profiles.reduce((sum, p) => sum + enabledModelsOf(p).length, 0),
    [profiles],
  );

  const pickModel = (profile: AgentModelProfile, modelId: string) => {
    if (onSelectProfileModel) {
      onSelectProfileModel(profile.id, modelId);
    } else {
      onSelectProfile(profile.id);
    }
  };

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
          <View style={styles.handle} />
          <View style={styles.header}>
            <View style={styles.headerTextWrap}>
              <Text style={styles.title}>{resumeHint ? '选择备用模型并续跑' : '切换模型与思考强度'}</Text>
              <Text style={styles.subtitle}>
                {resumeHint || '跨已配置的多个服务商与密钥一键切换模型'}
              </Text>
            </View>
            <OpticalCapsule
              height={36}
              kind="trailing-icon"
              trailingGlyph="›"
              label="管理密钥"
              fontSize={tv.type.xs}
              onPress={onOpenSettings}
              accessibilityRole="button"
              accessibilityLabel="前往完整模型设置"
              style={styles.managePill}
              textStyle={styles.managePillText}
              glyphStyle={styles.managePillText}
            />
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

          {thinkingSpec.mode === 'fixed_on' ? (
            <View style={styles.fixedThinkingCard}>
              <View style={[styles.keyDot, { backgroundColor: tv.colors.brand }]} />
              <View style={styles.fixedThinkingBody}>
                <Text style={styles.fixedThinkingTitle}>{thinkingSpec.label}</Text>
                <Text style={styles.effortHint}>{thinkingSpec.hint}</Text>
              </View>
            </View>
          ) : visibleEffortOptions.length > 0 ? (
            <View style={styles.section}>
              <View style={styles.sectionHeaderRow}>
                <Text style={styles.sectionTitle}>推理深度（{thinkingSpec.label || 'Thinking Effort'}）</Text>
                {activeProfile?.model ? (
                  <Text style={styles.sectionTag} numberOfLines={1}>
                    {compactModelLabel(activeProfile.model, 20)}
                  </Text>
                ) : null}
              </View>
              <View style={styles.effortRow}>
                {visibleEffortOptions.map((option) => {
                  const selected = option.value === activeEffort;
                  return (
                    <Pressable
                      key={option.value}
                      disabled={busy}
                      onPress={() => onSelectEffort(option.value)}
                      accessibilityRole="button"
                      accessibilityLabel={`切换推理深度为 ${option.label}`}
                      accessibilityState={{ selected, disabled: busy }}
                      style={[styles.effortChip, selected ? styles.effortChipActive : null]}
                    >
                      <Text style={[styles.effortText, selected ? styles.effortTextActive : null]}>
                        {option.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {activeEffortMeta ? (
                <Text style={styles.effortHint}>{activeEffortMeta.hint}</Text>
              ) : null}
            </View>
          ) : null}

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
                    accessibilityState={{ selected, disabled: busy || !onSelectWebSearchMode }}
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
            <Text style={styles.sectionTitle}>
              可用模型池（{profiles.length} 组密钥 · {totalEnabledModels} 个模型）
            </Text>
            {profiles.length === 0 ? (
              <View style={styles.emptyBox}>
                <Text style={styles.emptyText}>尚未配置模型与密钥，前往设置添加服务商即可一键拉取可用模型。</Text>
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
                  const isActiveProfile = profile.id === profilesState?.activeProfileId;
                  const models = enabledModelsOf(profile);
                  const winLabel = formatContextWindowLabel(profile.contextWindow);
                  const shrinkWarn =
                    !isActiveProfile && willSwitchShrinkContext(estimatedTokens, profile.contextWindow);

                  if (models.length <= 1) {
                    const onlyModel = models[0] ?? profile.model;
                    const singleSpec = getModelThinkingSpec(profile.protocol, onlyModel);
                    return (
                      <Pressable
                        key={profile.id}
                        disabled={busy}
                        onPress={() => onSelectProfile(profile.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`切换到模型方案 ${profile.name}`}
                        style={[styles.profileCard, isActiveProfile ? styles.profileCardActive : null]}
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
                            {onlyModel || '未填模型'} · {PROTOCOL_LABELS[profile.protocol] ?? profile.protocol}
                            {singleSpec.mode !== 'none' ? ' · 支持思考' : ''}
                          </Text>
                          {shrinkWarn ? (
                            <Text style={styles.shrinkWarnText}>窗口较小，将自动压缩</Text>
                          ) : null}
                        </View>
                        <Text style={[styles.profileCheck, isActiveProfile ? styles.profileCheckActive : null]}>
                          {isActiveProfile ? (resumeHint ? '用当前续跑' : '当前') : (resumeHint ? '切换并续跑' : '切换')}
                        </Text>
                      </Pressable>
                    );
                  }

                  return (
                    <View
                      key={profile.id}
                      style={[styles.providerGroup, isActiveProfile ? styles.providerGroupActive : null]}
                    >
                      <Pressable
                        disabled={busy}
                        onPress={() => onSelectProfile(profile.id)}
                        accessibilityRole="button"
                        accessibilityLabel={`切换到模型方案 ${profile.name}`}
                        style={styles.providerHeader}
                      >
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
                          <Text style={styles.windowBadgeText}>{models.length} 模型 · {winLabel}</Text>
                        </View>
                      </Pressable>
                      {shrinkWarn ? (
                        <Text style={styles.shrinkWarnText}>窗口较小，将自动压缩</Text>
                      ) : null}
                      <View style={styles.modelPillWrap}>
                        {models.map((modelId) => {
                          const selected = isActiveProfile && profile.model === modelId;
                          const mSpec = getModelThinkingSpec(profile.protocol, modelId);
                          const hasThink = mSpec.mode !== 'none';
                          const pillOptics = computeCapsuleOptics({
                            height: 40,
                            kind:
                              selected && hasThink
                                ? 'both'
                                : selected
                                  ? 'leading-icon'
                                  : hasThink
                                    ? 'trailing-icon'
                                    : 'text-only',
                            leadingGlyph: selected ? '✓' : undefined,
                            trailingSlot: hasThink ? 'circle' : undefined,
                            trailingSize: hasThink ? 22 : undefined,
                            fontSize: tv.type.xs + 0.5,
                          });
                          return (
                            <Pressable
                              key={`${profile.id}:${modelId}`}
                              disabled={busy}
                              onPress={() => pickModel(profile, modelId)}
                              accessibilityRole="button"
                              accessibilityLabel={`切换到 ${profile.name} 的模型 ${modelId}`}
                              accessibilityState={{ selected, disabled: busy }}
                              style={[
                                pillOptics.containerStyle,
                                styles.modelPill,
                                selected ? styles.modelPillActive : null,
                              ]}
                            >
                              {selected ? (
                                <View style={pillOptics.leadingBoxStyle ?? undefined} accessible={false}>
                                  <Text style={[styles.modelPillText, styles.modelPillTextActive]}>✓</Text>
                                </View>
                              ) : null}
                              <Text
                                style={[
                                  pillOptics.textStyle,
                                  styles.modelPillText,
                                  selected ? styles.modelPillTextActive : null,
                                ]}
                                numberOfLines={1}
                              >
                                {compactModelLabel(modelId, 26)}
                              </Text>
                              {hasThink ? (
                                <View
                                  style={[
                                    styles.thinkTag,
                                    selected ? styles.thinkTagActive : null,
                                  ]}
                                >
                                  <Text
                                    style={[
                                      styles.thinkTagText,
                                      selected ? styles.thinkTagTextActive : null,
                                    ]}
                                  >
                                    思考
                                  </Text>
                                </View>
                              ) : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    </View>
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
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: C.borderStrong,
      marginBottom: 4,
    },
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
      ...capsuleContainerStyle({ height: 36, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    compactPillText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.brand,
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
      ...capsuleContainerStyle({ height: 22, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.fillControl,
    },
    windowBadgeText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.textTertiary,
      fontFamily: 'monospace',
    },
    shrinkWarnText: {
      color: C.warning,
      fontSize: tv.type.micro + 0.5,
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
      borderTopLeftRadius: tv.radius.xl + 4,
      borderTopRightRadius: tv.radius.xl + 4,
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.md,
      paddingBottom: tv.space.xl + 4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: tv.space.md,
      maxHeight: '82%',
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
      fontFamily: typography.heading.fontFamily,
      fontSize: tv.type.lg,
      fontWeight: '700',
      letterSpacing: 0.3,
    },
    subtitle: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
    },
    managePill: {
      minHeight: 40,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    managePillText: {
      ...capsuleTextStyle(tv.type.xs),
      color: C.brand,
      fontWeight: '600',
    },
    errorText: {
      color: C.danger,
      fontSize: tv.type.xs,
    },
    fixedThinkingCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.brandWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.accentDim,
    },
    fixedThinkingBody: {
      flex: 1,
      gap: 2,
    },
    fixedThinkingTitle: {
      color: C.brand,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '700',
    },
    section: {
      gap: tv.space.xs + 2,
    },
    sectionHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    sectionTitle: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    sectionTag: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      fontFamily: 'monospace',
      maxWidth: '46%',
    },
    effortRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tv.space.xs + 2,
    },
    effortChip: {
      ...capsuleContainerStyle({ height: 40, kind: 'text-only', fontSize: tv.type.xs + 0.5 }),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
    },
    effortChipActive: {
      borderColor: C.brand,
      backgroundColor: C.brandWash,
    },
    effortText: {
      ...capsuleTextStyle(tv.type.xs + 0.5),
      color: C.textSecondary,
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
      maxHeight: 280,
    },
    profileCard: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
      minHeight: 56,
      paddingHorizontal: tv.space.md,
      paddingVertical: tv.space.sm + 2,
      borderRadius: tv.radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
      marginBottom: tv.space.sm,
    },
    profileCardActive: {
      borderColor: C.brand,
      backgroundColor: C.brandWash,
    },
    providerGroup: {
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
      marginBottom: tv.space.sm,
      gap: tv.space.sm,
    },
    providerGroupActive: {
      borderColor: C.brand,
    },
    providerHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
    },
    modelPillWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 7,
    },
    modelPill: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.surfaceElevated,
      maxWidth: '100%',
    },
    modelPillActive: {
      borderColor: C.brand,
      backgroundColor: C.brand,
    },
    modelPillText: {
      ...capsuleTextStyle(tv.type.xs + 0.5),
      color: C.text,
      fontWeight: '600',
      flexShrink: 1,
    },
    modelPillTextActive: {
      color: C.onBrand,
    },
    thinkTag: {
      ...capsuleContainerStyle({ height: 22, kind: 'text-only', fontSize: tv.type.micro }),
      backgroundColor: C.brandWash,
    },
    thinkTagActive: {
      backgroundColor: 'rgba(255,255,255,0.22)',
    },
    thinkTagText: {
      ...capsuleTextStyle(tv.type.micro),
      color: C.brand,
      fontWeight: '700',
    },
    thinkTagTextActive: {
      color: C.onBrand,
    },
    profileMain: {
      flex: 1,
      minWidth: 0,
      gap: 3,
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
      ...capsuleContainerStyle({ height: 44, kind: 'text-only', fontSize: tv.type.xs + 0.5 }),
      backgroundColor: C.brand,
    },
    emptyBtnText: {
      ...capsuleTextStyle(tv.type.xs + 0.5),
      color: C.onBrand,
      fontWeight: '600',
    },
  });
};
