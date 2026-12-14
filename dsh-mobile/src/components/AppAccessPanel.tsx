import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { MotionPressable as Pressable } from './MotionPressable';
import { switchColors } from '../design/switchColors';
import React, { useEffect, useMemo, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { HIG_GROUP_RADIUS, HIG_INSET_MARGIN } from '../design/higLayout';
import { useTheme } from '../design/theme';
import { settingsText } from '../core/settingsStrings';
import { supportsFloatingCapsule } from '../core/agent';
import { getOutpostAgentNative } from '../core/outpostBridge';
import { FOCUS_KEYS } from '../core/settingsFocus';
import { DangerSwitchCard, SettingsCard, SettingsRow } from './SettingsRows';
import { CollapsibleDrawer } from './CollapsibleDrawer';

type AppRow = { packageName: string; name: string; blocked: boolean; recommended: boolean };

interface AppAccessNative {
  getAppAccess(): Promise<string>;
  setAppAccess(packageName: string, blocked: boolean): Promise<boolean>;
  setAccessibilityRepair(value: boolean): Promise<boolean>;
  setBackgroundAutoMute(value: boolean): Promise<boolean>;
  setFloatingCapsule(value: boolean): Promise<boolean>;
}

export function AppAccessPanel({ section = 'apps' }: { section?: 'phone' | 'apps' }) {
  const tv = useTheme();
  const [apps, setApps] = useState<AppRow[]>([]);
  const [query, setQuery] = useState('');
  const [packageFilter, setPackageFilter] = useState('');
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [repair, setRepair] = useState(false);
  const [mute, setMute] = useState(true);
  const [capsule, setCapsule] = useState(false);
  const [capsuleSaving, setCapsuleSaving] = useState(false);
  const [error, setError] = useState('');
  const native = getOutpostAgentNative<AppAccessNative>();
  const capsuleAvailable = supportsFloatingCapsule();
  useEffect(() => {
    void native?.getAppAccess?.().then((raw: string) => {
      const value = JSON.parse(raw);
      setApps(value.apps);
      setRepair(value.repairEnabled);
      setMute(value.autoMute);
      setCapsule(Boolean(value.floatingCapsule));
    }).catch((reason: Error) => setError(reason.message));
  }, [native]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const pkg = advancedOpen ? packageFilter.trim().toLowerCase() : '';
    if (!needle && !pkg) return apps;
    return apps.filter(app => {
      const haystack = advancedOpen ? `${app.name} ${app.packageName}` : app.name;
      return haystack.toLowerCase().includes(needle) && app.packageName.toLowerCase().includes(pkg);
    });
  }, [apps, query, advancedOpen, packageFilter]);

  const toggle = async (packageName: string, blocked: boolean) => {
    if (!native || !(await native.setAppAccess(packageName, blocked))) throw new Error('应用访问设置保存失败');
    setApps(current => current.map(app => app.packageName === packageName ? { ...app, blocked } : app));
  };
  const saveSwitch = async (setting: 'repair' | 'mute', value: boolean) => {
    try {
      if (!native) throw new Error('设置保存失败');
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
      if (!native || !(await native.setFloatingCapsule(value))) throw new Error('悬浮胶囊设置保存失败');
      setCapsule(value);
      setError('');
    } catch (reason) { setError(String(reason)); }
    finally { setCapsuleSaving(false); }
  };
  return <View>
    {section === 'phone' ? <>
    {/* 常用低风险开关合并成组；高风险恢复开关仍独立成卡。 */}
    <SettingsCard>
      {capsuleAvailable ? <SettingsRow
        first
        icon="◎"
        title={settingsText('lowrisk.capsule.title')}
        subtitle="贴边查看任务，双击收集当前屏幕"
        trailing="switch"
        checked={capsule}
        busy={capsuleSaving}
        focusKey={FOCUS_KEYS.FLOATING_CAPSULE}
        accessibilityLabel={settingsText('lowrisk.capsule.title')}
        onValueChange={value => void saveCapsule(value)}
      /> : null}
      <SettingsRow
        first={!capsuleAvailable}
        icon="♪"
        title={settingsText('lowrisk.mute.title')}
        subtitle="只静音后台画面里打开的应用"
        trailing="switch"
        checked={mute}
        accessibilityLabel="后台运行时自动静音目标应用"
        onValueChange={value => void saveSwitch('mute', value)}
      />
    </SettingsCard>
    <DangerSwitchCard
      icon="↻"
      title={settingsText('danger.repair.title')}
      footnote={settingsText('danger.repair.footnote')}
      checked={repair}
      accessibilityLabel="自动重连已授权的无障碍服务"
      onValueChange={value => void saveSwitch('repair', value)}
    />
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
    <TextInput
      accessibilityLabel={advancedOpen ? '搜索应用名称或包名' : '搜索应用名称'}
      placeholder={advancedOpen ? '搜索应用名称或包名' : '搜索应用名称'}
      placeholderTextColor={tv.colors.textFaint}
      value={query}
      onChangeText={setQuery}
      style={[styles.search, { color: tv.colors.text, backgroundColor: tv.colors.bg, borderColor: tv.colors.borderStrong }]}
    />
    <CollapsibleDrawer title="高级" open={advancedOpen} onToggle={() => setAdvancedOpen(v => !v)}
      accessibilityLabel={advancedOpen ? '收起高级包名筛选' : '展开高级包名筛选'}
      subtitle="显示包名与按包名筛选" style={{ marginHorizontal: -16, marginBottom: filtered.length ? 0 : -16 }}>
      <TextInput accessibilityLabel="按包名筛选" placeholder="仅匹配包名，例如 com.android"
        placeholderTextColor={tv.colors.textFaint} value={packageFilter} onChangeText={setPackageFilter}
        autoCapitalize="none" autoCorrect={false}
        style={[styles.search, { marginHorizontal: 16, marginBottom: 12, color: tv.colors.text, backgroundColor: tv.colors.bg, borderColor: tv.colors.borderStrong }]} />
    </CollapsibleDrawer>
    {filtered.map((app, index) => <View key={app.packageName} style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: tv.colors.border }]}>
      <View style={styles.info}>
        <Text style={{ color: tv.colors.text, fontSize: 14.5, fontWeight: '600' }}>{app.name}{app.recommended ? ' · 建议禁用' : ''}</Text>
        {advancedOpen ? (
          <Text style={[styles.package, { color: tv.colors.textSecondary }]} numberOfLines={1}>{app.packageName}</Text>
        ) : null}
      </View>
      <Switch accessibilityLabel={`${app.blocked ? '允许' : '禁用'} ${app.name}`} value={!app.blocked} {...switchColors(tv.colors, !app.blocked)} onValueChange={allowed => void toggle(app.packageName, !allowed).catch(reason => setError(String(reason)))} />
    </View>)}
    </View>}
    {error ? <Text accessibilityRole="alert" style={{ color: tv.colors.danger, fontSize: 13, marginHorizontal: 20, marginTop: 8 }}>{error}</Text> : null}
  </View>;
}
const styles = StyleSheet.create({
  card: { overflow: 'hidden', borderRadius: HIG_GROUP_RADIUS, borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 12, marginTop: 12 },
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
