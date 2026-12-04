import React, {useEffect, useState} from 'react';
import {AppState, NativeModules, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import {useDialog} from './RureaDialog';
import {MotionPressable} from './MotionPressable';
import {SectionLabel} from './ui';

const bridge = NativeModules.OutpostAgent as {
  isDefaultAssistant(): Promise<boolean>;
  openAssistantSettings(): Promise<void>;
};

export function AssistantSettings({active}: {active: boolean}) {
  const {colors, radius, space} = useTheme();
  const showDialog = useDialog();
  const [status, setStatus] = useState('正在读取系统设置…');
  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = () => bridge.isDefaultAssistant().then(selected => {
      if (live) setStatus(selected ? 'Rurea 是当前默认助理' : '尚未设为默认助理');
    }).catch(() => { if (live) setStatus('暂时无法读取系统设置'); });
    void refresh();
    const listener = AppState.addEventListener('change', state => { if (state === 'active') void refresh(); });
    return () => { live = false; listener.remove(); };
  }, [active]);
  return <>
    <SectionLabel text="默认数字助理" />
    <View style={{backgroundColor: colors.bgRaised, padding: space.md, borderRadius: radius.lg, gap: space.sm}}>
      <Text style={{color: colors.text, fontWeight: '600'}}>{status}</Text>
      <Text style={{color: colors.textSecondary}}>选中 Rurea 后，使用手机的助理手势即可打开对话。部分手机支持长按电源键或从底角上滑。</Text>
      <Text style={{color: colors.textSecondary}}>允许系统提供屏幕内容时，普通页面的文字会放入草稿，点发送才会交给模型。银行、支付、禁用的应用、含输入框或受保护的页面会跳过。</Text>
      <MotionPressable accessibilityRole="button" accessibilityLabel="打开系统默认助理设置" onPress={() => void bridge.openAssistantSettings().catch(() =>
        showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。'))}
        style={{minHeight: 44, justifyContent: 'center'}}>
        <Text style={{color: colors.brand}}>打开系统默认助理设置  ›</Text>
      </MotionPressable>
    </View>
  </>;
}
