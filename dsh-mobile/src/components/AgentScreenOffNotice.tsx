import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../design/theme';

/**
 * 息屏语义的说明文字。
 *
 * R26.3 起不再常驻在聊天输入框下方（那两行会挤占底栏），改收进
 * 「设置 → 手机操作与后台副屏」里，由调用方决定放在哪。
 */
export const SCREEN_OFF_SEMANTICS_TEXT =
  '息屏后，对话和文档任务可继续。操作主屏时息屏会安全停止，亮屏后可重新发起。';

export function AgentScreenOffNotice() {
  const tv = useTheme();
  return (
    <View style={styles.row}>
      <Text style={[styles.text, { color: tv.colors.textTertiary }]}>{SCREEN_OFF_SEMANTICS_TEXT}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { paddingHorizontal: 18, paddingTop: 6, paddingBottom: 8 },
  text: { fontSize: 11, lineHeight: 16, textAlign: 'center' },
});
