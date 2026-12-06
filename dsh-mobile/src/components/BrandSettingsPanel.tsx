/**
 * 「外观与品牌」页的品牌身份面板。
 *
 * 三块能力：
 *   1. 官方内置品牌（Rurea / Hotaru）双主题预览卡，一键切换整套 UI 与原生桌面图标；
 *   2. 自定义显示名 —— App 内全站实时生效，可一键恢复当前主题默认名；
 *   3. 自定义本地图片头像（系统选择器安全导入）与「发送专属图标到桌面」。
 */
import React, { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { SectionLabel } from './ui';
import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { useDialog } from './RureaDialog';
import { HIG_ACTION_ROW, HIG_GROUP_RADIUS, HIG_INSET_MARGIN } from '../design/higLayout';
import { useTheme } from '../design/theme';
import { brandIds, brandNames, brandPalettes, type BrandId } from '../design/tokens';
import {
  CUSTOM_NAME_MAX,
  nativeBridge,
  normalizeCustomName,
  resolveDisplayName,
  setBrand,
  setCustomIcon,
  setCustomName,
} from '../core/brand';
import { brandArt } from '../core/brandArt';
import { useBrandIdentity } from '../core/useBrand';
import {
  getFloatingAvatarSnapshot,
  hydrateFloatingAvatar,
  setFloatingAvatarEnabled,
  subscribeFloatingAvatar,
} from '../core/chatAvatarPreference';
import {
  getCompactModeSnapshot,
  hydrateCompactMode,
  setCompactModeEnabled,
  subscribeCompactMode,
} from '../core/chatDisplayPreference';
import { haptic } from '../design/haptics';

const BRAND_BLURB: Record<BrandId, { tagline: string; light: string; dark: string }> = {
  rurea: {
    tagline: '宣纸暖白 × 暮紫暗夜 × 紫藤雅韵',
    light: '宣纸暖白 / 素白瓷感',
    dark: '暮紫暗夜',
  },
  hotaru: {
    tagline: '浅樱宣纸 × 樱夜深紫 × 樱玫柔月',
    light: '浅樱宣纸',
    dark: '樱夜深紫',
  },
};

export function BrandSettingsPanel() {
  const tv = useTheme();
  const { colors: C, space, radius, type } = tv;
  const showDialog = useDialog();
  const identity = useBrandIdentity();
  const displayName = resolveDisplayName(identity);
  const [draft, setDraft] = useState(identity.customName ?? '');
  const [busy, setBusy] = useState(false);
  const [launcherBrand, setLauncherBrand] = useState<BrandId | null>(null);
  // 「聊天页悬浮人物头像」开关：默认开启，持久化，重启保留。
  const floatingAvatar = useSyncExternalStore(
    subscribeFloatingAvatar,
    getFloatingAvatarSnapshot,
    getFloatingAvatarSnapshot,
  );
  useEffect(() => {
    void hydrateFloatingAvatar();
  }, []);

  // 「精简模式」开关：默认关闭，持久化，重启保留；隐藏思考过程与执行步骤，安全审批与人工接管永不隐藏。
  const compactMode = useSyncExternalStore(
    subscribeCompactMode,
    getCompactModeSnapshot,
    getCompactModeSnapshot,
  );
  useEffect(() => {
    void hydrateCompactMode();
  }, []);

  useEffect(() => { setDraft(identity.customName ?? ''); }, [identity.customName]);

  const refreshLauncher = useCallback(() => {
    void nativeBridge.activeLauncherBrand().then(setLauncherBrand).catch(() => setLauncherBrand(null));
  }, []);
  useEffect(refreshLauncher, [refreshLauncher]);

  const styles = useMemo(() => makeStyles(tv), [tv]);

  const applyBrand = useCallback((brand: BrandId) => {
    if (busy || (brand === identity.brand && (!nativeBridge.supported || launcherBrand === brand))) return;
    setBusy(true);
    const switchingLauncher = nativeBridge.supported && launcherBrand !== brand;
    const commit = async () => {
      try {
        // The launcher alias is the OS-visible half of the same brand switch.
        if (switchingLauncher) {
          await nativeBridge.switchLauncherBrand(brand);
          refreshLauncher();
        }
        await setBrand(brand);
        haptic('confirm');
      } catch (error) {
        showDialog('切换品牌', error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(false);
      }
    };
    if (!switchingLauncher) { void commit(); return; }
    showDialog(
      `切换到 ${brandNames[brand]} 桌面图标`,
      '桌面图标与名字切换后，系统桌面需要几秒刷新，应用可能短暂重启。聊天记录与设置不会丢失。',
      [
        { text: '取消', style: 'cancel', onPress: () => setBusy(false) },
        { text: '切换', onPress: () => void commit() },
      ],
    );
  }, [busy, identity.brand, launcherBrand, refreshLauncher, showDialog]);

  const applyName = useCallback(() => {
    const next = normalizeCustomName(draft);
    if (next === identity.customName) return;
    void setCustomName(next).then(() => haptic('tick')).catch(error =>
      showDialog('保存名称', error instanceof Error ? error.message : String(error)));
  }, [draft, identity.customName, showDialog]);

  const restoreName = useCallback(() => {
    setDraft('');
    if (identity.customName === null) return;
    void setCustomName(null).then(() => haptic('tick')).catch(error =>
      showDialog('恢复默认名', error instanceof Error ? error.message : String(error)));
  }, [identity.customName, showDialog]);

  const chooseImage = useCallback(() => {
    setBusy(true);
    nativeBridge.pickBrandIcon()
      .then(uri => {
        if (!uri) return;
        return setCustomIcon(uri).then(() => haptic('confirm'));
      })
      .catch(error => showDialog('选择图片', error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  }, [showDialog]);

  const restoreImage = useCallback(() => {
    void setCustomIcon(null).then(() => nativeBridge.clearBrandIcon()).then(() => haptic('tick')).catch(error =>
      showDialog('恢复默认头像', error instanceof Error ? error.message : String(error)));
  }, [showDialog]);

  const pinShortcut = useCallback(() => {
    setBusy(true);
    nativeBridge.requestPinnedShortcut(displayName, identity.customIcon)
      .then(added => {
        if (added) showDialog('已请求添加快捷方式', `「${displayName}」的添加请求已交给系统桌面，请在桌面提示中确认。`);
        else showDialog('未添加', '系统桌面拒绝了这次添加请求，或当前桌面不支持固定快捷方式。');
      })
      .catch(error => showDialog('发送到桌面', error instanceof Error ? error.message : String(error)))
      .finally(() => setBusy(false));
  }, [displayName, identity.customIcon, showDialog]);

  const previewAvatar = identity.customIcon
    ? { uri: identity.customIcon }
    : brandArt[identity.brand].avatar;

  return (
    <>
      <SectionLabel text="官方品牌主题" />
      <View style={styles.card}>
        <View style={{ gap: space.sm + 2 }}>
          {brandIds.map(brand => {
            const selected = identity.brand === brand;
            const palette = brandPalettes[brand];
            const blurb = BRAND_BLURB[brand];
            return (
              <Pressable
                key={brand}
                accessibilityRole="button"
                accessibilityLabel={`切换到 ${brandNames[brand]} 主题`}
                accessibilityState={{ selected, disabled: busy }}
                disabled={busy}
                feedback="row"
                onPress={() => applyBrand(brand)}
                style={[styles.brandCard, selected && { borderColor: C.brand, backgroundColor: C.brandWash }]}
              >
                <Image accessible={false} source={brandArt[brand].avatar} style={styles.brandAvatar} />
                <View style={{ flex: 1, gap: 4 }}>
                  <View style={styles.brandTitleRow}>
                    <Text style={[styles.brandName, selected && { color: C.brand }]}>{brandNames[brand]}</Text>
                    {selected ? (
                      <View style={[styles.selectedPill, { backgroundColor: C.brand }]}>
                        <Text style={[styles.selectedPillText, { color: C.onBrand }]}>使用中</Text>
                      </View>
                    ) : null}
                  </View>
                  <Text style={styles.brandTagline}>{blurb.tagline}</Text>
                  {/* 双色板预览：每套主题的浅色与暗夜各取背景、卡片与主强调色 */}
                  <View style={styles.swatchRow}>
                    {([['light', palette.light, blurb.light], ['dark', palette.dark, blurb.dark]] as const).map(([key, p, label]) => (
                      <View key={key} style={[styles.swatch, { backgroundColor: p.bg, borderColor: p.borderStrong }]}>
                        <View style={[styles.swatchCard, { backgroundColor: p.bgCard, borderColor: p.border }]}>
                          <View style={[styles.swatchDot, { backgroundColor: p.brand }]} />
                          <View style={[styles.swatchBar, { backgroundColor: p.textSecondary }]} />
                        </View>
                        <Text style={[styles.swatchLabel, { color: p.textSecondary }]} numberOfLines={1}>{label}</Text>
                      </View>
                    ))}
                  </View>
                </View>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.hint}>
          同步更新头像、配色、通话背景与桌面图标。
        </Text>
      </View>

      <SectionLabel text="自定义名称" />
      <View style={styles.card}>
        <TextInput
          value={draft}
          onChangeText={value => setDraft(Array.from(value).slice(0, CUSTOM_NAME_MAX).join(''))}
          onSubmitEditing={applyName}
          onBlur={applyName}
          placeholder={brandNames[identity.brand]}
          placeholderTextColor={C.textFaint}
          accessibilityLabel="自定义软件显示名"
          returnKeyType="done"
          style={styles.input}
        />
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="恢复当前主题默认名"
            accessibilityState={{ disabled: identity.customName === null }}
            disabled={identity.customName === null}
            feedback="button"
            onPress={restoreName}
            style={[styles.actionBtn, { backgroundColor: C.fillControl, opacity: identity.customName === null ? 0.45 : 1 }]}
          >
            <Text style={[styles.actionText, { color: C.text }]}>恢复默认名</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel="保存自定义名称" feedback="button" onPress={applyName} style={[styles.actionBtn, { backgroundColor: C.brand }]}>
            <Text style={[styles.actionText, { color: C.onBrand }]}>保存名称</Text>
          </Pressable>
        </View>
        <Text style={styles.hint}>
          当前显示名：{displayName}（最多 {CUSTOM_NAME_MAX} 字）。
        </Text>
      </View>

      <SectionLabel text="自定义头像图片" />
      <View style={styles.card}>
        <View style={styles.previewRow}>
          <Image accessible={false} source={previewAvatar} style={styles.previewAvatar} />
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.capTitle}>{identity.customIcon ? '已使用自选图片' : `${brandNames[identity.brand]} 官方头像`}</Text>
            <Text style={styles.capSub}>支持 JPG / PNG / WebP，单张不超过 12 MB。</Text>
          </View>
        </View>
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="恢复默认头像"
            accessibilityState={{ disabled: identity.customIcon === null }}
            disabled={identity.customIcon === null}
            feedback="button"
            onPress={restoreImage}
            style={[styles.actionBtn, { backgroundColor: C.fillControl, opacity: identity.customIcon === null ? 0.45 : 1 }]}
          >
            <Text style={[styles.actionText, { color: C.text }]}>恢复默认</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="从相册选择自定义头像"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            feedback="button"
            onPress={chooseImage}
            style={[styles.actionBtn, { backgroundColor: C.brand }]}
          >
            <Text style={[styles.actionText, { color: C.onBrand }]}>选择图片</Text>
          </Pressable>
        </View>
      </View>

      <SectionLabel text="聊天显示" />
      <View style={styles.card}>
        <View style={styles.toggleRow}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.capTitle}>聊天页悬浮人物头像</Text>
            <Text style={styles.capSub}>在标题下方悬浮圆形头像，关闭后恢复全高消息区。</Text>
          </View>
          {/* 自绘主题开关：品牌面板不使用系统原生开关控件，颜色全走主题 token。 */}
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="聊天页悬浮人物头像"
            accessibilityState={{ checked: floatingAvatar }}
            testID="chat-floating-avatar"
            feedback="button"
            onPress={() => {
              const next = !floatingAvatar;
              void setFloatingAvatarEnabled(next).then(() => haptic('tick'));
            }}
            style={[styles.switchTrack, { backgroundColor: floatingAvatar ? C.brand : C.fillControl, borderColor: floatingAvatar ? C.brand : C.borderStrong }]}
          >
            <View style={[styles.switchThumb, { backgroundColor: floatingAvatar ? C.onBrand : C.textTertiary, alignSelf: floatingAvatar ? 'flex-end' : 'flex-start' }]} />
          </Pressable>
        </View>

        <View style={styles.rowDivider} />

        <View style={styles.toggleRow}>
          <View style={{ flex: 1, gap: 3 }}>
            <Text style={styles.capTitle}>精简模式</Text>
            <Text style={styles.capSub}>隐藏思考过程与工具步骤，保留回复、文件、审批与人工接管。</Text>
          </View>
          <Pressable
            accessibilityRole="switch"
            accessibilityLabel="精简模式"
            accessibilityState={{ checked: compactMode }}
            testID="chat-compact-mode"
            feedback="button"
            onPress={() => {
              const next = !compactMode;
              void setCompactModeEnabled(next).then(() => haptic('tick'));
            }}
            style={[styles.switchTrack, { backgroundColor: compactMode ? C.brand : C.fillControl, borderColor: compactMode ? C.brand : C.borderStrong }]}
          >
            <View style={[styles.switchThumb, { backgroundColor: compactMode ? C.onBrand : C.textTertiary, alignSelf: compactMode ? 'flex-end' : 'flex-start' }]} />
          </Pressable>
        </View>
      </View>

      <SectionLabel text="发送到桌面" />
      <View style={styles.card}>
        <Text style={styles.capTitle}>用自定义图片和名字生成专属桌面入口</Text>
        <Text style={[styles.capSub, { marginTop: 4 }]}>
          内置预设可以直接换主图标；自定义名称「{displayName}」或自选头像可发送为专属桌面入口。
        </Text>
        <View style={styles.actionRow}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="发送专属图标到桌面"
            accessibilityState={{ disabled: busy }}
            disabled={busy}
            feedback="button"
            onPress={pinShortcut}
            style={[styles.actionBtn, { backgroundColor: C.brand }]}
          >
            <Text style={[styles.actionText, { color: C.onBrand }]}>发送专属图标到桌面</Text>
          </Pressable>
        </View>
      </View>
    </>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      marginHorizontal: HIG_INSET_MARGIN,
      padding: tv.space.md,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    brandCard: {
      flexDirection: 'row',
      gap: tv.space.md,
      alignItems: 'flex-start',
      padding: tv.space.md,
      borderRadius: tv.radius.md + 2,
      borderWidth: 1.2,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
      minHeight: 44,
    },
    brandAvatar: { width: 52, height: 52, borderRadius: 26, borderWidth: StyleSheet.hairlineWidth, borderColor: C.borderStrong },
    brandTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    brandName: { color: C.text, fontSize: tv.type.base + 1, fontWeight: '700' },
    brandTagline: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45 },
    selectedPill: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: tv.radius.pill },
    selectedPillText: { fontSize: 11, fontWeight: '700' },
    swatchRow: { flexDirection: 'row', gap: tv.space.sm, marginTop: 4 },
    swatch: { flex: 1, padding: 7, borderRadius: tv.radius.sm + 2, borderWidth: StyleSheet.hairlineWidth, gap: 5 },
    swatchCard: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 6, borderRadius: tv.radius.xs + 2, borderWidth: StyleSheet.hairlineWidth },
    swatchDot: { width: 11, height: 11, borderRadius: 5.5 },
    swatchBar: { flex: 1, height: 4, borderRadius: 2, opacity: 0.55 },
    swatchLabel: { fontSize: 10.5, fontWeight: '600' },
    input: {
      minHeight: 46,
      paddingHorizontal: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      color: C.text,
      fontSize: tv.type.base,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    actionRow: { ...HIG_ACTION_ROW, marginTop: tv.space.md },
    actionBtn: { minHeight: 44, borderRadius: tv.radius.md, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 16 },
    actionText: { fontSize: tv.type.sm, fontWeight: '600' },
    previewRow: { flexDirection: 'row', alignItems: 'center', gap: tv.space.md },
    toggleRow: { flexDirection: 'row', alignItems: 'center', gap: tv.space.md },
    rowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginVertical: tv.space.md,
    },
    // 自绘主题开关：热区 ≥44dp，颜色全走主题 token（不用系统原生开关控件）。
    switchTrack: {
      width: 52,
      height: 44,
      paddingHorizontal: 4,
      justifyContent: 'center',
      borderRadius: tv.radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
    },
    switchThumb: { width: 20, height: 20, borderRadius: 10 },
    previewAvatar: { width: 56, height: 56, borderRadius: 28, borderWidth: StyleSheet.hairlineWidth, borderColor: C.borderStrong },
    capTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    capSub: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5 },
    hint: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: tv.space.sm },
  });
}
