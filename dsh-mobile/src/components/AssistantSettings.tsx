import React from 'react';
import { agentClient } from '../core/agent';
import { useDialog } from './RureaDialog';
import type { FocusKey } from '../core/settingsFocus';
import { SettingsRow } from './SettingsRows';

export function AssistantSettings({
  selected,
  focusKey,
  first = true,
}: {
  selected: boolean | null;
  focusKey?: FocusKey;
  first?: boolean;
}) {
  const showDialog = useDialog();
  return (
    <SettingsRow
      first={first}
      icon="◎"
      title="默认数字助理"
      trailing="arrow"
      attention={selected === false}
      focusKey={focusKey}
      accessibilityLabel="打开系统默认助理设置"
      accessibilityHint="打开系统设置"
      onPress={() => {
        void agentClient.openAssistantSettings().catch(() =>
          showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。'));
      }}
    />
  );
}
