import React, { useEffect, useState } from 'react';
import { StyleSheet, Switch, Text, View, type LayoutChangeEvent } from 'react-native';
import { useTheme } from '../design/theme';
import {
  HIG_ACTION_ROW,
  HIG_GROUP_RADIUS,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { switchColors } from '../design/switchColors';
import { localConfiguration as config } from '../core/localConfiguration';
import type { AgentDeliverable } from '../core/agent';
import { MotionPressable } from './MotionPressable';
import { ThemedTextInput } from './ThemedTextInput';
import { useDialog } from './RureaDialog';
import { AgentDeliverableCard } from './AgentDeliverableCard';
import { useDisplayName } from '../core/useBrand';
import type { FocusKey } from '../core/settingsFocus';
import { useFocusHighlight } from './SettingsRows';

export function LocalConfigurationPanel({
  showPause = true,
  focusKeys,
}: {
  /** 少用的总闸在设置首页单独成卡；文件与备份页不再重复画它 */
  showPause?: boolean;
  /** 页内定位：产出文件库 / 备份与迁移 */
  focusKeys?: { files?: FocusKey; backup?: FocusKey };
} = {}) {
  const tv = useTheme();
  const { colors } = tv;
  const dialog = useDialog();
  const displayName = useDisplayName();
  const filesFocus = useFocusHighlight(focusKeys?.files);
  const backupFocus = useFocusHighlight(focusKeys?.backup);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<'files' | 'backup' | null>(null);
  const [files, setFiles] = useState<AgentDeliverable[]>([]);
  const [query, setQuery] = useState('');
  const [password, setPassword] = useState('');

  useEffect(() => {
    let live = true;
    void config
      .paused()
      .then((v) => {
        if (live) setPaused(v);
      })
      .catch((e) => dialog('暂停设置', String(e)));
    return () => {
      live = false;
    };
  }, [dialog]);

  const refresh = () =>
    config
      .outputs()
      .then(setFiles)
      .catch((e) => dialog('产出文件库', String(e)));

  const transfer = async (save: boolean) => {
    setBusy(true);
    try {
      const result = await config.transfer(save, password, tv.mode);
      if (result == null) return;
      if (!save) await config.applyAppearance(tv.setMode);
      dialog(
        save ? '备份已导出' : '配置已恢复',
        save ? '请妥善保管备份文件和口令。' : '本机配置已经生效。',
      );
    } catch (e) {
      dialog(
        save ? '备份未导出' : '无法恢复备份',
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      setBusy(false);
      setPassword('');
    }
  };

  const accordionRow = (
    label: string,
    open: boolean,
    press: () => void,
    disabled = false,
    focus?: { onLayout: (event: LayoutChangeEvent) => void; overlay: React.ReactNode },
  ) => (
    <View onLayout={focus?.onLayout} style={{ position: 'relative' }}>
      {focus?.overlay}
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open, disabled }}
        feedback="row"
        disabled={disabled}
        onPress={press}
        style={{
          minHeight: HIG_ROW_MIN_HEIGHT,
          paddingHorizontal: HIG_ROW_PADDING_H,
          paddingVertical: 10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 12,
          opacity: disabled ? 0.5 : 1,
        }}
      >
        <Text
          style={{
            flex: 1,
            color: colors.text,
            fontSize: HIG_ROW_TITLE_SIZE,
            fontWeight: '500',
          }}
          numberOfLines={1}
        >
          {label}
        </Text>
        <Text
          style={{
            color: colors.textFaint,
            fontSize: 15,
            fontWeight: '500',
          }}
        >
          {open ? '▴' : '▾'}
        </Text>
      </MotionPressable>
    </View>
  );

  const actionBtn = (
    label: string,
    accessibilityLabel: string,
    press: () => void,
    opts: { primary?: boolean; disabled?: boolean } = {},
  ) => (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      feedback="button"
      disabled={opts.disabled}
      onPress={press}
      style={{
        minHeight: 44,
        paddingHorizontal: 16,
        borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 4),
        backgroundColor: opts.primary ? colors.brand : colors.fillControl,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: opts.disabled ? 0.45 : 1,
      }}
    >
      <Text
        style={{
          color: opts.primary ? colors.onBrand : colors.text,
          fontSize: 14,
          fontWeight: '600',
        }}
      >
        {label}
      </Text>
    </MotionPressable>
  );

  const groupCard = {
    marginHorizontal: HIG_INSET_MARGIN,
    marginTop: tv.space.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderRadius: HIG_GROUP_RADIUS,
    overflow: 'hidden' as const,
  };

  const field = {
    minHeight: 44,
    paddingHorizontal: tv.space.md,
    borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 6),
    color: colors.text,
    backgroundColor: colors.bg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    fontSize: 14,
  };

  const matches = files.filter((f) =>
    f.relativePath.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <>
      {showPause ? (
      <View
        style={[
          groupCard,
          {
            paddingHorizontal: HIG_ROW_PADDING_H,
            paddingVertical: 14,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            borderColor: paused ? colors.warning : colors.border,
          },
        ]}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <Text
            style={{
              color: colors.text,
              fontSize: HIG_ROW_TITLE_SIZE,
              fontWeight: '600',
            }}
          >
            {`一键暂停 ${displayName}`}
          </Text>
          <Text style={{ color: colors.textTertiary, fontSize: 13, lineHeight: 18 }}>
            {paused ? '已暂停后台计划与悬浮胶囊' : '暂停后台计划与悬浮胶囊'}
          </Text>
        </View>
        <Switch
          accessibilityLabel={`一键暂停 ${displayName}`}
          style={{ minHeight: 44, minWidth: 48 }}
          disabled={busy || paused === null}
          value={paused === true}
          {...switchColors(colors, !!paused)}
          onValueChange={async (value) => {
            setBusy(true);
            try {
              setPaused(await config.setPaused(value));
            } catch (e) {
              dialog('暂停设置', String(e));
            } finally {
              setBusy(false);
            }
          }}
        />
      </View>
      ) : null}

      <View style={groupCard}>
        {accordionRow(
          '产出文件库',
          section === 'files',
          () => {
            setSection(section === 'files' ? null : 'files');
            setPassword('');
            void refresh();
          },
          busy,
          filesFocus,
        )}
        {section === 'files' && (
          <View
            style={{
              gap: 10,
              paddingHorizontal: HIG_ROW_PADDING_H,
              paddingBottom: 14,
            }}
          >
            <ThemedTextInput
              placeholderTextColor={colors.textTertiary}
              placeholder="搜索文件名或路径"
              accessibilityLabel="搜索产出文件"
              value={query}
              onChangeText={setQuery}
              style={field}
            />
            {matches.map((f) => (
              <AgentDeliverableCard
                key={f.relativePath}
                deliverable={f}
                onDelete={() =>
                  dialog('删除产出文件', f.relativePath, [
                    { text: '取消', style: 'cancel' },
                    {
                      text: '删除',
                      style: 'destructive',
                      onPress: () =>
                        void config
                          .deleteOutput(f.relativePath)
                          .then(refresh)
                          .catch((e) => dialog('删除失败', String(e))),
                    },
                  ])
                }
              />
            ))}
            {!matches.length && (
              <Text style={{ color: colors.textTertiary, fontSize: 13, paddingVertical: 4 }}>
                {query ? '没有匹配的文件' : '暂无产出文件'}
              </Text>
            )}
          </View>
        )}
        <View
          style={{
            height: StyleSheet.hairlineWidth,
            backgroundColor: colors.border,
            marginLeft: HIG_ROW_PADDING_H,
          }}
        />
        {accordionRow(
          '备份与迁移',
          section === 'backup',
          () => {
            setSection(section === 'backup' ? null : 'backup');
            setPassword('');
          },
          busy,
          backupFocus,
        )}
        {section === 'backup' && (
          <View
            style={{
              gap: 10,
              paddingHorizontal: HIG_ROW_PADDING_H,
              paddingBottom: 14,
            }}
          >
            <Text style={{ color: colors.textTertiary, fontSize: 13, lineHeight: 19 }}>
              口令加密打包本机配置与数据，API Key 仅留在当前设备。
            </Text>
            <ThemedTextInput
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={512}
              accessibilityLabel="备份口令"
              placeholderTextColor={colors.textTertiary}
              placeholder="输入加密口令"
              value={password}
              onChangeText={setPassword}
              style={field}
            />
            <View style={HIG_ACTION_ROW}>
              {actionBtn(
                '恢复备份',
                '恢复加密备份',
                () =>
                  dialog(
                    '恢复本机配置',
                    '所选备份将替换本机对应配置。',
                    [
                      { text: '取消', style: 'cancel' },
                      {
                        text: '选择备份文件',
                        onPress: () => void transfer(false),
                      },
                    ],
                  ),
                { disabled: busy || !password },
              )}
              {actionBtn('导出备份', '导出加密备份', () => void transfer(true), {
                primary: true,
                disabled: busy || !password,
              })}
            </View>
          </View>
        )}
      </View>
    </>
  );
}
