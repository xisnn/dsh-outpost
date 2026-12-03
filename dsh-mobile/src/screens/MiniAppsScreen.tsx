import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {requireNativeComponent, ScrollView, StyleSheet, Text, View, type ViewProps} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Header} from '../components/Header';
import {MotionPressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {miniApps, type MiniAppData, type MiniAppSummary} from '../core/miniApps';
import {useMotionPreference} from '../design/motion';
import {useTheme} from '../design/theme';
import {useNav} from '../nav/NavHost';

const Runner = requireNativeComponent<ViewProps & {page: {id: string; dark: boolean; reduced: boolean; bg: string; surface: string; text: string; accent: string}}>('RureaMiniAppView');

function Action({label, onPress, danger = false}: {label: string; onPress: () => void; danger?: boolean}) {
  const {colors} = useTheme();
  return <MotionPressable accessibilityRole="button" onPress={onPress} style={styles.button}>
    <Text style={{color: danger ? colors.danger : colors.accent, fontWeight: '600'}}>{label}</Text>
  </MotionPressable>;
}

export function MiniAppCard({app, children}: React.PropsWithChildren<{app: MiniAppSummary}>) {
  const {colors} = useTheme();
  const nav = useNav();
  return <View style={[styles.card, {backgroundColor: colors.bgRaised, borderColor: colors.border}]}>
    <Text accessibilityRole="header" style={[styles.name, {color: colors.text}]}>{app.icon}  {app.name}</Text>
    {app.description ? <Text style={{color: colors.textSecondary}}>{app.description}</Text> : null}
    <Action label="打开小工具" onPress={() => nav.push('MiniAppRunner', {id: app.id, title: app.name})} />
    {children}
  </View>;
}

export function MiniAppRunner({id, title}: {id: string; title: string}) {
  const {colors, isDark} = useTheme();
  const reduced = useMotionPreference();
  const {bottom} = useSafeAreaInsets();
  const page = useMemo(() => ({id, dark: isDark, reduced, bg: colors.bg, surface: colors.bgRaised, text: colors.text, accent: colors.accent}), [id, isDark, reduced, colors]);
  return <View style={{flex: 1, backgroundColor: colors.bg, paddingBottom: bottom}}><Header title={title} subtitle="离线小工具" />
    <Runner page={page} style={{flex: 1}} />
  </View>;
}

export function MiniAppsScreen({active}: {active: boolean}) {
  const {colors} = useTheme();
  const {bottom} = useSafeAreaInsets();
  const dialog = useDialog();
  const [apps, setApps] = useState<MiniAppSummary[]>([]);
  const [current, setCurrent] = useState<{id: string; data: MiniAppData} | null>(null);
  const [notice, setNotice] = useState('');
  const refresh = useCallback(async () => { setApps(await miniApps.list()); }, []);
  useEffect(() => { if (active) { setCurrent(null); void refresh().catch(e => setNotice(String(e))); } }, [active, refresh]);
  const run = (task: () => Promise<void>) => { setNotice(''); void task().catch(e => dialog('小工具', String(e))); };
  const change = (app: MiniAppSummary, op: 'clear' | 'delete') => {
    const clear = op === 'clear';
    dialog(clear ? '清空本地数据？' : '删除小工具？', clear ? '将清空「' + app.name + '」的键值与全部记录。' : '将删除「' + app.name + '」和它的全部记录。', [
      {text: '取消', style: 'cancel'}, {text: clear ? '清空' : '删除', style: 'destructive', onPress: () => run(async () => {
        await miniApps.change(op, app.id); setCurrent(null); await refresh(); setNotice(clear ? '已清空数据' : '已删除小工具');
      })},
    ]);
  };
  return <View style={{flex: 1, backgroundColor: colors.bg}}><Header title="小工具" />
    <ScrollView contentContainerStyle={[styles.list, {paddingBottom: bottom + 20}]}>
      <Action label="导入定义包" onPress={() => run(async () => { if (await miniApps.transfer(null)) { await refresh(); setNotice('已导入小工具'); } })} />
      {notice ? <Text accessibilityLiveRegion="polite" style={{color: colors.textSecondary}}>{notice}</Text> : null}
      {!apps.length && <Text style={{color: colors.textSecondary}}>在对话中说「做一个喝水记录小工具」，或导入已有定义包。</Text>}
      {apps.map(app => <MiniAppCard key={app.id} app={app}>
        <View style={styles.actions}>
          <Action label={current?.id === app.id ? '收起数据' : '查看数据'} onPress={() => run(async () => {
            if (current?.id === app.id) setCurrent(null); else setCurrent({id: app.id, data: await miniApps.data(app.id)});
          })} />
          <Action label="导出定义包" onPress={() => run(async () => { if (await miniApps.transfer(app.id)) setNotice('已导出定义包'); })} />
          <Action label="清空数据" danger onPress={() => change(app, 'clear')} /><Action label="删除小工具" danger onPress={() => change(app, 'delete')} />
        </View>
        {current?.id === app.id && <View style={{gap: 6}}>
          <Text style={{color: colors.text}}>键值 {Object.keys(current.data.kv).length} 项 · 记录 {current.data.records.length} 条</Text>
          {Object.entries(current.data.kv).map(([k,v]) => <Text selectable key={k} style={{color: colors.textSecondary}}>{k} · {JSON.stringify(v)}</Text>)}
          {current.data.records.slice().reverse().map(r => <Text selectable key={r.id} style={{color: colors.textSecondary}}>{new Date(r.at).toLocaleString()} · {JSON.stringify(r.value)}</Text>)}
        </View>}
      </MiniAppCard>)}
    </ScrollView></View>;
}

const styles = StyleSheet.create({
  list: {padding: 18, gap: 12}, card: {borderWidth: StyleSheet.hairlineWidth, borderRadius: 16, padding: 16, gap: 6},
  name: {fontSize: 18, fontWeight: '600'}, actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 4},
  button: {minWidth: 44, minHeight: 44, paddingHorizontal: 8, justifyContent: 'center', alignSelf: 'flex-start'},
});
