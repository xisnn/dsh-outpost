import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTheme } from '../design/theme';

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
