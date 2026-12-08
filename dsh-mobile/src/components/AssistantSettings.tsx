import React, { useEffect, useState } from 'react';
import { AppState, NativeModules } from 'react-native';
import { useDialog } from './RureaDialog';
import type { FocusKey } from '../core/settingsFocus';
import { SettingsRow } from './SettingsRows';

const bridge = NativeModules.OutpostAgent as {
  isDefaultAssistant(): Promise<boolean>;
  openAssistantSettings(): Promise<void>;
} | undefined;

/**
 * 默认助理只占一行：未完成时显示小黄点，不显示状态胶囊或提醒文案。
 * 回到前台重新读取真实系统状态，完成后圆点随即消失。
 */
export function AssistantSettings({
  active,
  focusKey,
  first = true,
  onStatusChange,
}: {
  active: boolean;
  focusKey?: FocusKey;
  first?: boolean;
  onStatusChange?: (selected: boolean | null) => void;
}) {
  const showDialog = useDialog();
  const [selected, setSelected] = useState<boolean | null>(null);

  useEffect(() => {
    if (!active) return;
    let live = true;
    const refresh = () => {
      if (!bridge) {
        setSelected(null);
        onStatusChange?.(null);
        return Promise.resolve();
      }
      return bridge.isDefaultAssistant().then(isDefault => {
        if (!live) return;
        setSelected(isDefault);
        onStatusChange?.(isDefault);
      }).catch(() => {
        if (!live) return;
        setSelected(null);
        onStatusChange?.(null);
      });
    };
    void refresh();
    const listener = AppState.addEventListener('change', state => {
      if (state === 'active') void refresh();
    });
    return () => {
      live = false;
      listener.remove();
    };
  }, [active, onStatusChange]);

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
        if (!bridge) {
          showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。');
          return;
        }
        void bridge.openAssistantSettings().catch(() =>
          showDialog('默认数字助理', '系统没有提供可打开的助理设置入口，请在系统默认应用中选择 Rurea。'));
      }}
    />
  );
}
