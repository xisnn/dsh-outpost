import React, {useEffect, useState} from 'react';
import {AppState, NativeModules, StyleSheet, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import {useDialog} from './RureaDialog';
import {MotionPressable} from './MotionPressable';
import {SectionLabel} from './ui';

const bridge = NativeModules.OutpostAgent as {
  isDefaultAssistant(): Promise<boolean>;
  openAssistantSettings(): Promise<void>;
};

export function AssistantSettings({active}: {active: boolean}) {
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
  return <>
    <SectionLabel text="默认数字助理" />
    <View style={{
      marginHorizontal: layout.screenPadding,
      backgroundColor: colors.surfaceElevated,
      borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth,
      padding: space.lg,
      borderRadius: radius.lg + 2,
      gap: space.sm + 2,
    }}>
      <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
        <View style={{paddingHorizontal: 10, paddingVertical: 4, borderRadius: radius.pill, backgroundColor: badgeBg, flexDirection: 'row', alignItems: 'center', gap: 6}}>
          <View style={{width: 6.5, height: 6.5, borderRadius: 3.25, backgroundColor: badgeInk}} />
          <Text style={{color: badgeInk, fontSize: 12.5, fontWeight: '600'}}>{status}</Text>
        </View>
      </View>
      <Text style={{color: colors.textSecondary, fontSize: 13.5, lineHeight: 20}}>选中 Rurea 后，使用手机的助理手势即可打开对话。部分手机支持长按电源键或从底角上滑。</Text>
      <Text style={{color: colors.textTertiary, fontSize: 12.5, lineHeight: 19}}>允许系统提供屏幕内容时，普通页面的文字会放入草稿，点发送才会交给模型。银行、支付、禁用的应用、含输入框或受保护的页面会跳过。</Text>
      <MotionPressable accessibilityRole="button" accessibilityLabel="打开系统默认助理设置" feedback="button" onPress={() => void bridge.openAssistantSettings().catch(() =>
        showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。'))}
        style={{alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 16, borderRadius: radius.md, backgroundColor: colors.brandWash, justifyContent: 'center', alignItems: 'center'}}>
        <Text style={{color: colors.brand, fontSize: 13.5, fontWeight: '600'}}>打开系统默认助理设置  ›</Text>
      </MotionPressable>
    </View>
  </>;
}
