import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { MotionModal, SheetContentScrollView, SheetPanel, SheetScrim } from './MotionModal';
import { useTheme } from '../design/theme';
import { TaskPressable } from './TaskMotion';

export function TaskDetailSheet({ visible, onClose, onAfterClose, children }: {
  visible: boolean;
  onClose: () => void;
  onAfterClose: () => void;
  children: React.ReactNode;
}) {
  const tv = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <MotionModal
      visible={visible}
      sheet
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
      onAfterClose={onAfterClose}
    >
      <View style={{ flex: 1, justifyContent: 'flex-end', paddingTop: insets.top + 8 }}>
        <SheetScrim color={tv.colors.scrim} />
        <TaskPressable feedback="none" style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <SheetPanel
          accessibilityViewIsModal
          accessibilityLabel="任务详情"
          style={{
            height: '92%',
            backgroundColor: tv.colors.bg,
            borderTopLeftRadius: tv.radius.xl,
            borderTopRightRadius: tv.radius.xl,
            overflow: 'hidden',
          }}
        >
          <View style={{ alignSelf: 'center', width: 36, height: 4, borderRadius: 2, backgroundColor: tv.colors.borderStrong, marginTop: 10, marginBottom: 10 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: tv.layout.screenPadding, paddingRight: tv.space.sm, paddingBottom: tv.space.sm, borderBottomWidth: 0.5, borderBottomColor: tv.colors.border }}>
            <Text accessibilityRole="header" style={{ flex: 1, color: tv.colors.text, fontSize: tv.type.lg, fontWeight: '600' }}>任务详情</Text>
            <TaskPressable accessibilityRole="button" accessibilityLabel="关闭任务详情" onPress={onClose} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ color: tv.colors.accent, fontSize: 26 }}>×</Text>
            </TaskPressable>
          </View>
          <SheetContentScrollView
            style={{ flex: 1 }}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ paddingHorizontal: tv.layout.screenPadding, paddingTop: tv.space.md, paddingBottom: insets.bottom + tv.space.xxxl }}
          >
            {children}
          </SheetContentScrollView>
        </SheetPanel>
      </View>
    </MotionModal>
  );
}
