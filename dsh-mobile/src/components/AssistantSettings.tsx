import React, {useEffect, useState} from 'react';
import {AppState, NativeModules, StyleSheet, Text, View} from 'react-native';
import {HIG_ACTION_ROW, HIG_GROUP_RADIUS, HIG_INSET_MARGIN} from '../design/higLayout';
import {useTheme} from '../design/theme';
import {useDialog} from './RureaDialog';
import {MotionPressable} from './MotionPressable';
import {SectionLabel} from './ui';
import type {FocusKey} from '../core/settingsFocus';
import {useFocusHighlight} from './SettingsRows';

const bridge = NativeModules.OutpostAgent as {
  isDefaultAssistant(): Promise<boolean>;
  openAssistantSettings(): Promise<void>;
};

export function AssistantSettings({active, focusKey}: {active: boolean; focusKey?: FocusKey}) {
  const {colors, layout, radius, space} = useTheme();
  const showDialog = useDialog();
  const [selected, setSelected] = useState<boolean | null>(null);
  const [status, setStatus] = useState('正在读取系统设置…');
  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = () => bridge.isDefaultAssistant().then(isDefault => {
      if (live) {
        setSelected(isDefault);
        setStatus(isDefault ? 'Rurea 是当前默认助理' : '尚未设为默认助理');
      }
    }).catch(() => { if (live) { setSelected(null); setStatus('暂时无法读取系统设置'); } });
    void refresh();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { live = false; listener.remove(); };
  }, [active]);
  const badgeBg = selected === true ? colors.successWash : selected === false ? colors.warningWash : colors.fillControl;
  const badgeInk = selected === true ? colors.success : selected === false ? colors.warning : colors.textSecondary;
  const focus = useFocusHighlight(focusKey);
  return <>
    <SectionLabel text="默认数字助理" />
    <View
      onLayout={focus.onLayout}
      style={{
      marginHorizontal: HIG_INSET_MARGIN,
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth,
      padding: space.lg,
      borderRadius: HIG_GROUP_RADIUS,
      gap: space.sm + 2,
    }}>
      {focus.overlay}
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <View style={{paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: badgeBg, flexDirection: 'row', alignItems: 'center', gap: 6}}>
          <View style={{width: 6.5, height: 6.5, borderRadius: 3.25, backgroundColor: badgeInk}} />
          <Text style={{color: badgeInk, fontSize: 12.5, fontWeight: '600'}}>{status}</Text>
        </View>
      </View>
      <Text style={{color: colors.textSecondary, fontSize: 13.5, lineHeight: 20}}>设为默认助理后，可通过系统手势快速唤起对话，敏感与受保护页面会自动跳过。</Text>
      <View style={HIG_ACTION_ROW}>
        <MotionPressable accessibilityRole="button" accessibilityLabel="打开系统默认助理设置" feedback="button" onPress={() => void bridge.openAssistantSettings().catch(() =>
          showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。'))}
          style={{minHeight: 44, paddingHorizontal: 16, borderRadius: radius.md, backgroundColor: colors.brandWash, justifyContent: 'center', alignItems: 'center'}}>
          <Text style={{color: colors.brand, fontSize: 13.5, fontWeight: '600'}}>打开系统设置  ›</Text>
        </MotionPressable>
      </View>
    </View>
  </>;
}
