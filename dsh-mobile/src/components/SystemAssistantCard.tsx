/**
 * R27.9.8 本机系统助手 MCP 设置卡片（苹果 HIG 五条铁律 / 零闪烁）。
 *
 * 文案减法：只留「现在是什么状态」和「我能做什么」。5 颗工具一行一个短名，
 * 不写参数说明 —— 那是 SKILL.md 的事。
 */
import React, { useCallback, useEffect, useState } from 'react';
import { Platform, StyleSheet, Switch, Text, View, type StyleProp, type ViewStyle } from 'react-native';

import { MotionPressable as Pressable } from './MotionPressable';
import { getOutpostAgentNative } from '../core/outpostBridge';
import { switchColors } from '../design/switchColors';
import { useTheme } from '../design/theme';

type RecentCall = {
  id: number;
  at: number;
  tool: string;
  summary: string;
  status: string;
  elapsedMs: number;
  preview: string;
};

export type SystemAssistantStatus = {
  detected: boolean;
  displayName: string | null;
  version: string;
  verified: boolean;
  enabled: boolean;
  foregroundFallback: boolean;
  backgroundReady: boolean;
  available: boolean;
  statusLine: string;
  tools: string[];
  recent: RecentCall[];
};

const TOOL_LABELS: Record<string, string> = {
  assistant_search: '实时查资料',
  assistant_smarthome: '智能家居',
  assistant_system_control: '系统设置',
  assistant_shortcut: '小爱捷径',
  assistant_ask: '生活服务',
};

type SystemAssistantBridge = {
  getSystemAssistantStatus(): Promise<string>;
  setSystemAssistantEnabled(enabled: boolean): Promise<boolean>;
  setSystemAssistantForegroundFallback(enabled: boolean): Promise<boolean>;
  clearSystemAssistantLog(): Promise<boolean>;
};

const getBridge = () => getOutpostAgentNative<SystemAssistantBridge>();

const EMPTY: SystemAssistantStatus = {
  detected: false,
  displayName: null,
  version: '',
  verified: false,
  enabled: false,
  foregroundFallback: false,
  backgroundReady: false,
  available: false,
  statusLine: '未检测到受支持系统助手',
  tools: [],
  recent: [],
};

function formatTime(at: number): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function SystemAssistantCard({ active, style }: { active: boolean; style?: StyleProp<ViewStyle> }) {
  const tv = useTheme();
  const styles = React.useMemo(() => makeStyles(tv), [tv]);
  const [status, setStatus] = useState<SystemAssistantStatus>(EMPTY);
  const [loaded, setLoaded] = useState(false);

  const refresh = useCallback(() => {
    const bridge = getBridge();
    if (Platform.OS !== 'android' || !bridge) return;
    let live = true;
    bridge
      .getSystemAssistantStatus()
      .then(raw => {
        if (!live) return;
        setStatus({ ...EMPTY, ...(JSON.parse(raw) as Partial<SystemAssistantStatus>) });
        setLoaded(true);
      })
      .catch(() => {
        if (live) setLoaded(true);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    return refresh();
  }, [active, refresh]);

  const toggle = useCallback(
    async (key: 'enabled' | 'foregroundFallback', value: boolean) => {
      const bridge = getBridge();
      if (!bridge) return;
      // 乐观更新：开关立刻跟手，不等原生回执，避免闪烁。
      setStatus(prev => ({ ...prev, [key]: value }));
      try {
        const saved = key === 'enabled'
          ? await bridge.setSystemAssistantEnabled(value)
          : await bridge.setSystemAssistantForegroundFallback(value);
        setStatus(prev => ({ ...prev, [key]: saved }));
      } catch {
        setStatus(prev => ({ ...prev, [key]: !value }));
      }
    },
    [],
  );

  const clearLog = useCallback(async () => {
    const bridge = getBridge();
    if (!bridge) return;
    setStatus(prev => ({ ...prev, recent: [] }));
    try {
      await bridge.clearSystemAssistantLog();
    } catch {
      refresh();
    }
  }, [refresh]);

  if (Platform.OS !== 'android' || !getBridge()) return null;

  return (
    <View style={[style ?? styles.card, styles.content]}>
      <View style={styles.headerRow}>
        <View style={styles.titleWrap}>
          <Text style={styles.title}>本机系统助手 MCP</Text>
          <View
            style={[
              styles.dot,
              { backgroundColor: status.available ? tv.colors.success : tv.colors.textFaint },
            ]}
          />
        </View>
        <Switch
          value={status.enabled}
          disabled={!status.detected}
          onValueChange={value => void toggle('enabled', value)}
          {...switchColors(tv.colors, status.enabled)}
          accessibilityLabel="启用本机系统助手 MCP"
        />
      </View>

      <Text style={styles.sub}>
        {loaded ? status.statusLine : '正在检测…'}
        {status.detected && status.version ? ` · v${status.version}` : ''}
      </Text>

      {status.enabled ? (
        <>
          <View style={styles.row}>
            <Text style={styles.rowTitle}>无副屏时允许前台执行</Text>
            <Switch
              value={status.foregroundFallback}
              onValueChange={value => void toggle('foregroundFallback', value)}
              {...switchColors(tv.colors, status.foregroundFallback)}
              accessibilityLabel="无副屏时允许前台执行"
            />
          </View>

          <View style={styles.toolsRow}>
            {status.tools.map(name => (
              <View key={name} style={styles.chip}>
                <Text style={styles.chipText}>{TOOL_LABELS[name] ?? name}</Text>
              </View>
            ))}
          </View>

          {status.recent.length > 0 ? (
            <View style={styles.logWrap}>
              {status.recent.slice(0, 3).map(entry => (
                <View key={entry.id} style={styles.logRow}>
                  <Text style={styles.logText} numberOfLines={1}>
                    {formatTime(entry.at)} · {TOOL_LABELS[entry.tool] ?? entry.tool} · {entry.summary}
                  </Text>
                  <Text
                    style={[
                      styles.logStatus,
                      { color: entry.status === 'OK' ? tv.colors.success : tv.colors.danger },
                    ]}
                  >
                    {entry.status === 'OK' ? '成功' : '未完成'}
                  </Text>
                </View>
              ))}
              <View style={styles.actionRow}>
                <Pressable
                  onPress={() => void clearLog()}
                  accessibilityRole="button"
                  accessibilityLabel="清空系统助手调用记录"
                  style={styles.softBtn}
                >
                  <Text style={styles.softBtnText}>清空记录</Text>
                </Pressable>
              </View>
            </View>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

const makeStyles = (tv: ReturnType<typeof useTheme>) => {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    content: { gap: tv.space.sm },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: tv.space.sm },
    titleWrap: { flexDirection: 'row', alignItems: 'center', gap: tv.space.sm, flex: 1 },
    dot: { width: 8, height: 8, borderRadius: 4 },
    title: { color: C.text, fontSize: tv.type.sm, lineHeight: tv.type.sm * 1.4, fontWeight: '600', flexShrink: 1 },
    sub: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.6 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      minHeight: 44,
      gap: tv.space.sm,
    },
    rowTitle: { color: C.text, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.6, flexShrink: 1 },
    toolsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: tv.space.xs },
    chip: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
    },
    chipText: { color: C.textSecondary, fontSize: tv.type.xs },
    logWrap: { gap: tv.space.xs },
    logRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: tv.space.sm },
    logText: { color: C.textSecondary, fontSize: tv.type.xs, flexShrink: 1 },
    logStatus: { fontSize: tv.type.xs, fontWeight: '500' },
    // 表单操作按钮右对齐（铁律 4）。
    actionRow: { flexDirection: 'row', justifyContent: 'flex-end' },
    softBtn: {
      minHeight: 44,
      paddingHorizontal: 11,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    softBtnText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
  });
};
