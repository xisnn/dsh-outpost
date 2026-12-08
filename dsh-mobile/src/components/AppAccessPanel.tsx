import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { MotionPressable as Pressable } from './MotionPressable';
import { switchColors } from '../design/switchColors';
import React, { useEffect, useMemo, useState } from 'react';
import { NativeModules, StyleSheet, Switch, Text, View } from 'react-native';
import { HIG_GROUP_RADIUS, HIG_INSET_MARGIN } from '../design/higLayout';
import { useTheme } from '../design/theme';
import { settingsText } from '../core/settingsStrings';

type AppRow = { packageName: string; name: string; blocked: boolean; recommended: boolean };
export function AppAccessPanel({ section = 'apps' }: { section?: 'phone' | 'apps' }) {
  const tv = useTheme();
  const [apps, setApps] = useState<AppRow[]>([]);
  const [query, setQuery] = useState('');
  const [repair, setRepair] = useState(false);
  const [mute, setMute] = useState(true);
  const [capsule, setCapsule] = useState(false);
  const [capsuleSaving, setCapsuleSaving] = useState(false);
  const [error, setError] = useState('');
  const native = NativeModules.OutpostAgent;
  useEffect(() => { void native?.getAppAccess().then((raw: string) => {
    const value = JSON.parse(raw); setApps(value.apps); setRepair(value.repairEnabled); setMute(value.autoMute); setCapsule(Boolean(value.floatingCapsule));
  }).catch((reason: Error) => setError(reason.message)); }, [native]);
  const filtered = useMemo(() => apps.filter(app => `${app.name} ${app.packageName}`.toLowerCase().includes(query.trim().toLowerCase())), [apps, query]);
  const toggle = async (packageName: string, blocked: boolean) => {
    if (!(await native.setAppAccess(packageName, blocked))) throw new Error("应用访问设置保存失败");
    setApps(current => current.map(app => app.packageName === packageName ? { ...app, blocked } : app));
  };
  const saveSwitch = async (setting: 'repair' | 'mute', value: boolean) => {
    try {
      const saved = setting === 'repair' ? await native.setAccessibilityRepair(value) : await native.setBackgroundAutoMute(value);
      if (!saved) throw new Error('设置保存失败');
      (setting === 'repair' ? setRepair : setMute)(value);
      setError('');
    } catch (reason) { setError(String(reason)); }
  };
  const blockRecommended = async () => {
    for (const app of apps.filter(row => row.recommended && !row.blocked)) await toggle(app.packageName, true);
  };
  const saveCapsule = async (value: boolean) => {
    setCapsuleSaving(true);
    try {
      if (!(await native.setFloatingCapsule(value))) throw new Error('悬浮胶囊设置保存失败');
      setCapsule(value);
      setError('');
    } catch (reason) { setError(String(reason)); }
    finally { setCapsuleSaving(false); }
  };
  return <View>
    {section === 'phone' ? <>
    {/* 危险开关：各自独立成卡 + 一条脚注 */}
    <View style={[styles.card, { marginHorizontal: HIG_INSET_MARGIN, backgroundColor: tv.colors.surfaceElevated, borderColor: tv.colors.border }]}>
      <View style={styles.toggleRow}>
        <View style={styles.info}>
          <Text style={[styles.title, { color: tv.colors.text }]}>自动重连无障碍服务</Text>
          <Text style={[styles.body, { color: tv.colors.textSecondary }]}>内置助手在线时，服务断开后自动尝试重连。</Text>
        </View>
        <Switch accessibilityLabel="自动重连已授权的无障碍服务" value={repair} {...switchColors(tv.colors, repair)} onValueChange={value => void saveSwitch('repair', value)} />
      </View>
      <Text style={[styles.body, { color: tv.colors.textTertiary }]}>{settingsText('danger.repair.footnote')}</Text>
      <Pressable feedback="button" style={[styles.action, { backgroundColor: tv.colors.brandWash }]} accessibilityRole="button" onPress={() => void native.openAccessibilitySettings().catch((reason: Error) => setError(reason.message))}>
        <Text style={{ color: tv.colors.brand, fontWeight: '600', fontSize: 13.5 }}>打开 Android 无障碍设置  ›</Text>
      </Pressable>
    </View>
    {/* 同类低风险开关：合并进一张卡 */}
    <View style={[styles.card, { marginHorizontal: HIG_INSET_MARGIN, backgroundColor: tv.colors.surfaceElevated, borderColor: tv.colors.border }]}>
      {native?.setFloatingCapsule && <View style={styles.toggleRow}>
        <View style={styles.info}>
          <Text style={[styles.title, { color: tv.colors.text }]}>全局悬浮胶囊</Text>
          <Text style={[styles.body, { color: tv.colors.textSecondary }]}>贴边常驻，点开看任务，双击收集当前屏幕。</Text>
        </View>
        <Switch accessibilityLabel="全局悬浮胶囊" value={capsule} {...switchColors(tv.colors, capsule)} disabled={capsuleSaving} onValueChange={value => void saveCapsule(value)} />
      </View>}
      <View style={[styles.sectionBlock, styles.toggleRow, { borderTopColor: tv.colors.border }]}>
        <View style={styles.info}>
          <Text style={[styles.title, { color: tv.colors.text }]}>副屏运行时自动静音目标应用</Text>
          <Text style={[styles.body, { color: tv.colors.textSecondary }]}>只静音副屏打开的应用，任务结束或搬到主屏时按原始设置还原。</Text>
        </View>
        <Switch accessibilityLabel="副屏运行时自动静音目标应用" value={mute} {...switchColors(tv.colors, mute)} onValueChange={value => void saveSwitch('mute', value)} />
      </View>
      <Text style={[styles.body, { color: tv.colors.textTertiary }]}>{settingsText('lowrisk.group.footnote')}</Text>
    </View>
    </> : <View style={[styles.card, { marginHorizontal: HIG_INSET_MARGIN, backgroundColor: tv.colors.surfaceElevated, borderColor: tv.colors.border }]}>
    <View style={styles.toggleRow}>
      <Text style={[styles.title, { color: tv.colors.text, flex: 1 }]}>应用访问</Text>
      <View style={[styles.countPill, { backgroundColor: tv.colors.fillControl }]}>
        <Text style={{ color: tv.colors.textSecondary, fontSize: 12, fontWeight: '600' }}>已禁用 {apps.filter(app => app.blocked).length}</Text>
      </View>
    </View>
    <Text style={[styles.body, { color: tv.colors.textSecondary }]}>禁用的应用不会被读取或操作，支付与银行应用始终受保护。</Text>
    {apps.some(app => app.recommended && !app.blocked) && <Pressable feedback="button" style={[styles.action, { backgroundColor: tv.colors.brandWash }]} accessibilityRole="button" onPress={() => void blockRecommended().catch(reason => setError(String(reason)))}>
      <Text style={{ color: tv.colors.brand, fontWeight: '600', fontSize: 13.5 }}>禁用所有建议禁用的应用</Text>
    </Pressable>}
    <TextInput accessibilityLabel="搜索应用名称或包名" placeholder="搜索应用名称或包名" placeholderTextColor={tv.colors.textFaint} value={query} onChangeText={setQuery}
      style={[styles.search, { color: tv.colors.text, backgroundColor: tv.colors.bg, borderColor: tv.colors.borderStrong }]} />
    {filtered.map((app, index) => <View key={app.packageName} style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tv.colors.border }]}>
      <View style={styles.info}>
        <Text style={{ color: tv.colors.text, fontSize: 14.5, fontWeight: '600' }}>{app.name}{app.recommended ? ' · 建议禁用' : ''}</Text>
        <Text style={[styles.package, { color: tv.colors.textSecondary }]} numberOfLines={1}>{app.packageName}</Text>
      </View>
      <Switch accessibilityLabel={`${app.blocked ? '允许' : '禁用'} ${app.name}`} value={!app.blocked} {...switchColors(tv.colors, !app.blocked)} onValueChange={allowed => void toggle(app.packageName, !allowed).catch(reason => setError(String(reason)))} />
    </View>)}
    </View>}
    {error ? <Text accessibilityRole="alert" style={{ color: tv.colors.danger, fontSize: 13 }}>{error}</Text> : null}
  </View>;
}
const styles = StyleSheet.create({
  card: { borderRadius: HIG_GROUP_RADIUS, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 12, marginTop: 12 },
  sectionBlock: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 10 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  countPill: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999 },
  action: { alignSelf: 'flex-start', minHeight: 44, paddingHorizontal: 16, borderRadius: 12, justifyContent: 'center', alignItems: 'center' },
  title: { fontSize: 15, fontWeight: '600' },
  body: { fontSize: 13, lineHeight: 19, marginTop: 3 },
  search: { borderRadius: 12, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, minHeight: 46, fontSize: 14 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 54, paddingVertical: 6 },
  info: { flex: 1, minWidth: 0 },
  package: { fontSize: 11.5, marginTop: 2, fontFamily: 'monospace' },
});
