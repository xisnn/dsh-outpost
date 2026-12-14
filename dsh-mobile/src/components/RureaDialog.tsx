import React, { createContext, useContext, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { DialogQueue, type DialogRequest, type DialogState, type ShowDialog } from '../core/dialogQueue';
import { useTheme } from '../design/theme';
import { layout, radius, space } from '../design/tokens';
import { typography } from '../design/typography';
import { DialogPanel, MotionModal, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';

const DialogContext = createContext<ShowDialog | null>(null);
export function useDialog(): ShowDialog {
  const show = useContext(DialogContext);
  if (!show) throw new Error('DialogProvider is required');
  return show;
}

export function useDialogController() {
  const [state, setState] = useState<DialogState>(null);
  const [queue] = useState(() => new DialogQueue(setState));
  return { queue, state };
}

export function DialogProvider({ children }: React.PropsWithChildren) {
  return <DialogHost {...useDialogController()}>{children}</DialogHost>;
}

export function DialogHost({ children, queue, state }: React.PropsWithChildren<ReturnType<typeof useDialogController>>) {
  return <DialogContext.Provider value={queue.show}>
    {children}
    {state && <RureaDialog request={state.request} visible={!state.closing} queue={queue} />}
  </DialogContext.Provider>;
}

export function RureaDialog({ request, visible, queue }: {
  request: DialogRequest; visible: boolean; queue: DialogQueue;
}) {
  const { colors } = useTheme();
  const cancel = () => queue.choose(request);
  return <MotionModal transparent sheet statusBarTranslucent navigationBarTranslucent visible={visible} onRequestClose={cancel} onAfterClose={() => queue.exited(request)}>
    <View style={styles.center} accessibilityViewIsModal onAccessibilityEscape={cancel}>
      <SheetScrim color={colors.scrim} />
      <Pressable accessible={false} importantForAccessibility="no" style={StyleSheet.absoluteFill} onPress={cancel} />
      <DialogPanel style={[styles.card, { backgroundColor: colors.surfaceElevated, borderColor: colors.borderStrong }]}>
        <ScrollView bounces={false} style={styles.copy}>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.text }]}>{request.title}</Text>
          <Text style={[styles.message, { color: colors.textSecondary }]}>{request.message}</Text>
        </ScrollView>
        <View style={styles.actions}>
          {request.buttons.map((button, index) => {
            const danger = button.style === 'destructive';
            const secondary = button.style === 'cancel';
            const fill = danger ? colors.dangerWash : secondary ? colors.fillControl : colors.brand;
            const ink = danger ? colors.danger : secondary ? colors.text : colors.onBrand;
            return <Pressable key={index} accessibilityRole="button" accessibilityLabel={button.text}
              feedback="button" onPress={() => queue.choose(request, button)} style={[styles.button, { backgroundColor: fill }]}>
              <Text style={[styles.label, { color: ink }]}>{button.text}</Text>
            </Pressable>;
          })}
        </View>
      </DialogPanel>
    </View>
  </MotionModal>;
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  card: {
    width: '100%',
    maxWidth: 400,
    maxHeight: '92%',
    padding: space.xl,
    borderRadius: radius.sheet,
    borderWidth: StyleSheet.hairlineWidth,
    elevation: 14,
    shadowColor: '#1E172B',
    shadowOpacity: 0.18,
    shadowRadius: 24,
    shadowOffset: { width: 0, height: 10 },
  },
  copy: { flexGrow: 0, flexShrink: 1 },
  title: typography.heading,
  message: { ...typography.body, marginTop: space.sm },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm, marginTop: space.xl },
  button: { flexGrow: 1, flexBasis: 80, minHeight: layout.controlHeight, paddingHorizontal: space.md, paddingVertical: space.sm, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center' },
  label: { fontSize: 15, fontWeight: '600', textAlign: 'center' },
});
