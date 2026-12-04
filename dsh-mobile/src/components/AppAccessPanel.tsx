import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { switchColors } from '../design/switchColors';
import React, { useEffect, useMemo, useState } from 'react';
import { NativeModules, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { useTheme } from '../design/theme';

const arcTitles = { CAPTURE: '收集本屏', VOICE: '语音对讲', MINI_APPS: '打开小工具', TASK: '查看当前任务' } as const;
type ArcSlot = keyof typeof arcTitles;
type ArcConfig = { enabled: boolean; slots: ArcSlot[] };
type AppRow = { packageName: string; name: string; blocked: boolean; recommended: boolean };
export function AppAccessPanel({ section = 'apps' }: { section?: 'phone' | 'apps' }) {
  const tv = useTheme();
  const [apps, setApps] = useState<AppRow[]>([]);
  const [query, setQuery] = useState('');
  const [repair, setRepair] = useState(false);
  const [mute, setMute] = useState(true);
  const [capsule, setCapsule] = useState(false);
  const [arc, setArc] = useState<ArcConfig | null>(null);
  const [arcSaving, setArcSaving] = useState(false);
  const arcLock = React.useRef(false);
  const [capsuleSaving, setCapsuleSaving] = useState(false);
  const [error, setError] = useState('');
  const native = NativeModules.OutpostAgent;
  useEffect(() => { void native?.getAppAccess().then((raw: string) => {
    const value = JSON.parse(raw); setApps(value.apps); setRepair(value.repairEnabled); setMute(value.autoMute); setCapsule(Boolean(value.floatingCapsule)); setArc(value.capsuleArc ?? null);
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
  const saveArc = async (next: ArcConfig) => {
    if (arcLock.current) return;
    arcLock.current = true;
    setArcSaving(true);
    try {
      if (!(await native.setCapsuleArc(JSON.stringify(next)))) throw new Error('快捷盘设置保存失败');
      setArc(next);
      setError('');
    } catch (reason) { setError(String(reason)); }
    finally { arcLock.current = false; setArcSaving(false); }
  };
  const moveSlot = (index: number, by: number) => {
    if (!arc) return;
    const slots = [...arc.slots];
    [slots[index], slots[index + by]] = [slots[index + by], slots[index]];
    void saveArc({ ...arc, slots });
  };
  return <View style={[styles.card, { backgroundColor: tv.colors.surfaceElevated }]}>
    {section === 'phone' ? <>
    {native?.setFloatingCapsule && <>
      <Text style={[styles.title, { color: tv.colors.text }]}>全局悬浮胶囊</Text>
      <Text style={[styles.body, { color: tv.colors.textSecondary }]}>启用无障碍服务后，胶囊会显示在其他应用的屏幕边缘。点开查看任务，双击把经过校验的屏幕摘要加入草稿。</Text>
      <Switch accessibilityLabel="全局悬浮胶囊" value={capsule} {...switchColors(tv.colors, capsule)} disabled={capsuleSaving} onValueChange={value => void saveCapsule(value)} />
    </>}
    {arc && <>
      <Text style={[styles.title, { color: tv.colors.text }]}>弧形快捷盘</Text>
      <Text style={[styles.body, { color: tv.colors.textSecondary }]}>从胶囊下方的小箭头向屏幕内拉，滑到动作上松手。滑回箭头可取消。也可以点箭头打开，点空白处收起。</Text>
      <Switch accessibilityLabel="弧形快捷盘" style={{minHeight: 44}} value={arc.enabled} {...switchColors(tv.colors, arc.enabled)} disabled={arcSaving} onValueChange={enabled => void saveArc({ ...arc, enabled })} />
      {arc.enabled && arc.slots.map((slot, index) => <View key={slot} style={styles.row}>
        <Text style={[styles.info, {color: tv.colors.text}]}>{index + 1} · {arcTitles[slot]}</Text>
        {([-1, 1] as const).map(by => {
          const disabled = arcSaving || index + by < 0 || index + by >= arc.slots.length;
          const label = by < 0 ? '上移' : '下移';
          return <Pressable key={by} accessibilityRole="button" accessibilityLabel={label + arcTitles[slot]} accessibilityState={{disabled}} disabled={disabled} onPress={() => moveSlot(index, by)} style={styles.slotButton}>
            <Text style={{color: disabled ? tv.colors.textFaint : tv.colors.brand}}>{label}</Text>
          </Pressable>;
        })}
      </View>)}
    </>}
    <Text style={[styles.title, { color: tv.colors.text }]}>自动重连已授权的无障碍服务</Text>
    <Text style={[styles.body, { color: tv.colors.textSecondary }]}>请先在 Android 无障碍设置中允许 Rurea。内置助手在线时，服务断开后会等待 3 秒，再尝试重连，最多两次。若系统撤销或限制授权，请回到系统设置确认。</Text>
    <Switch accessibilityLabel="自动重连已授权的无障碍服务" value={repair} {...switchColors(tv.colors, repair)} onValueChange={value => void saveSwitch('repair', value)} />
    <Pressable style={styles.action} accessibilityRole="button" onPress={() => void native.openAccessibilitySettings().catch((reason: Error) => setError(reason.message))}><Text style={{ color: tv.colors.brand }}>打开 Android 无障碍设置</Text></Pressable>
    <Text style={[styles.title, { color: tv.colors.text }]}>副屏运行时自动静音目标应用</Text>
    <Text style={[styles.body, { color: tv.colors.textSecondary }]}>只静音副屏打开的应用，任务结束或搬到主屏时按原始设置还原。</Text>
    <Switch accessibilityLabel="副屏运行时自动静音目标应用" value={mute} {...switchColors(tv.colors, mute)} onValueChange={value => void saveSwitch('mute', value)} />
    </> : <>
    <Text style={[styles.title, { color: tv.colors.text }]}>应用访问 · 已禁用 {apps.filter(app => app.blocked).length}</Text>
    <Text style={[styles.body, { color: tv.colors.textSecondary }]}>禁用的 App 不会被读取或操作；支付与银行 App 原本就始终禁止。可随时返回其他 App 或按返回键离开。</Text>
    {apps.some(app => app.recommended && !app.blocked) && <Pressable style={styles.action} accessibilityRole="button" onPress={() => void blockRecommended().catch(reason => setError(String(reason)))}><Text style={{ color: tv.colors.brand }}>禁用所有建议禁用的应用</Text></Pressable>}
    <TextInput accessibilityLabel="搜索应用名称或包名" placeholder="搜索应用名称或包名" placeholderTextColor={tv.colors.textFaint} value={query} onChangeText={setQuery} style={[styles.search, { color: tv.colors.text, backgroundColor: tv.colors.fillControl }]} />
    {filtered.map(app => <View key={app.packageName} style={styles.row}>
      <View style={styles.info}><Text style={{ color: tv.colors.text }}>{app.name}{app.recommended ? ' · 建议禁用' : ''}</Text><Text style={[styles.package, { color: tv.colors.textSecondary }]}>{app.packageName}</Text></View>
      <Switch accessibilityLabel={`${app.blocked ? '允许' : '禁用'} ${app.name}`} value={!app.blocked} {...switchColors(tv.colors, !app.blocked)} onValueChange={allowed => void toggle(app.packageName, !allowed).catch(reason => setError(String(reason)))} />
    </View>)}
    </>}
    {error ? <Text accessibilityRole="alert">{error}</Text> : null}
  </View>;
}
const styles = StyleSheet.create({ slotButton: {minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center'}, action: { minHeight: 44, justifyContent: 'center' }, card: { borderRadius: 16, padding: 16, gap: 10 }, title: { fontSize: 16, fontWeight: '600', marginTop: 6 }, body: { fontSize: 13, lineHeight: 20 }, search: { borderRadius: 10, paddingHorizontal: 12, minHeight: 44 }, row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 52 }, info: { flex: 1 }, package: { fontSize: 11 } });
