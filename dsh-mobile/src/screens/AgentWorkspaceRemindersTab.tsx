import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { AgentScheduledTasksPanel } from '../components/AgentScheduledTasksPanel';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useTheme } from '../design/theme';
import { agentClient } from '../core/agent';
import type { WorkspaceStyles } from './AgentWorkspaceStyles';

const REMINDER_PRESETS = [
  ...(__DEV__ ? [{ label: '10 秒测试', seconds: 10 }] : []),
  { label: '5 分钟', seconds: 300 },
  { label: '30 分钟', seconds: 1800 },
  { label: '1 小时', seconds: 3600 },
];

export function AgentWorkspaceRemindersTab({
  visible,
  styles,
  onError,
  onToast,
}: {
  visible: boolean;
  styles: WorkspaceStyles;
  onError: (message: string | null) => void;
  onToast: (message: string) => void;
}) {
  const tv = useTheme();
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderBody, setReminderBody] = useState('');
  const [reminderDelaySec, setReminderDelaySec] = useState(300);
  const [reminderBusy, setReminderBusy] = useState(false);

  const createReminder = useCallback(async () => {
    const cleanTitle = reminderTitle.trim() || 'Rurea 本地提醒';
    setReminderBusy(true);
    try {
      await agentClient.scheduleReminder(cleanTitle, reminderBody.trim(), reminderDelaySec);
      setReminderTitle('');
      setReminderBody('');
      onToast('已安排本机定时提醒');
    } catch (failure) {
      onError(String((failure as Error)?.message ?? failure));
    } finally {
      setReminderBusy(false);
    }
  }, [onError, onToast, reminderBody, reminderDelaySec, reminderTitle]);

  return (
    <View style={styles.section}>
      <AgentScheduledTasksPanel visible={visible} />
      <View style={styles.formCard}>
        <Text style={styles.formHeading}>安排离线本机提醒</Text>
        <TextInput
          value={reminderTitle}
          onChangeText={setReminderTitle}
          placeholder="提醒标题（例如：喝水 / 查看测试结果）"
          placeholderTextColor={tv.colors.textTertiary}
          style={styles.input}
          maxLength={80}
        />
        <TextInput
          value={reminderBody}
          onChangeText={setReminderBody}
          placeholder="补充备注（可选）"
          placeholderTextColor={tv.colors.textTertiary}
          style={styles.input}
          maxLength={200}
        />
        <View style={styles.presetRow}>
          {REMINDER_PRESETS.map((preset) => {
            const selected = reminderDelaySec === preset.seconds;
            return (
              <Pressable
                key={preset.seconds}
                onPress={() => setReminderDelaySec(preset.seconds)}
                accessibilityRole="button"
                accessibilityLabel={`选择提醒时间 ${preset.label}`}
                style={[styles.presetChip, selected ? styles.presetChipActive : null]}
              >
                <Text style={[styles.presetText, selected ? styles.presetTextActive : null]}>
                  {preset.label}
                </Text>
              </Pressable>
            );
          })}
        </View>
        <View style={styles.modalFooter}>
          <Pressable
            onPress={() => void createReminder()}
            disabled={reminderBusy}
            accessibilityRole="button"
            accessibilityLabel="创建本地提醒"
            style={[styles.primaryBtn, reminderBusy ? styles.muted : null]}
          >
            <Text style={styles.primaryBtnText}>
              {reminderBusy ? '创建中…' : '创建'}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}
