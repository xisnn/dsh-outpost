import React, { useMemo, useState } from 'react';
import type { PhoneCapabilities } from '../core/agent';
import { buildHealthChecklist, type HealthItemAction } from '../core/agentR4';
import type { FocusKey } from '../core/settingsFocus';
import { SettingsCard, SettingsRow } from './SettingsRows';

const ITEM_ICONS: Record<string, string> = {
  model: '✧',
  accessibility: '☷',
  overlay: '◎',
  notifications: '◷',
  battery: '▢',
};

/** 手机页底部的按需自检：摘要常显，详细诊断只在用户展开后占用空间。 */
export function PhoneHealthChecklist({
  modelConfigured,
  modelSummary,
  phone,
  onAction,
  onRefresh,
  focusKeys,
}: {
  modelConfigured: boolean;
  modelSummary?: string | null;
  phone: PhoneCapabilities | null;
  onAction: (action: HealthItemAction) => void;
  onRefresh?: () => void;
  focusKeys?: Readonly<Record<string, FocusKey>>;
}) {
  const [expanded, setExpanded] = useState(false);
  const items = useMemo(
    () => buildHealthChecklist({ modelConfigured, modelSummary, phone }),
    [modelConfigured, modelSummary, phone],
  );
  const readyCount = items.filter(item => item.ok).length;

  return (
    <SettingsCard>
      <SettingsRow
        first
        icon="✓"
        title="本机自检"
        trailing="value"
        value={`${readyCount} / ${items.length} 项`}
        expanded={expanded}
        accessibilityLabel={expanded ? '收起本机自检' : '展开本机自检'}
        onPress={() => setExpanded(open => !open)}
      />
      {expanded ? <>
        {items.map(item => (
          <SettingsRow
            key={item.key}
            icon={ITEM_ICONS[item.key]}
            title={item.label}
            subtitle={item.detail}
            trailing="value"
            value={item.actionLabel}
            tone={item.ok ? 'neutral' : 'warn'}
            focusKey={focusKeys?.[item.key]}
            accessibilityLabel={`${item.label} ${item.actionLabel}`}
            onPress={() => onAction(item.action)}
          />
        ))}
        {onRefresh ? <SettingsRow
          icon="↻"
          title="刷新自检结果"
          trailing="arrow"
          accessibilityLabel="刷新本机自检状态"
          onPress={onRefresh}
        /> : null}
      </> : null}
    </SettingsCard>
  );
}
