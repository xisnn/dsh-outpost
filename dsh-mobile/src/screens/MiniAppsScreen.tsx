import { CollapsibleDrawer } from '../components/CollapsibleDrawer';
import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {requireNativeComponent, ScrollView, StyleSheet, Text, View, type ViewProps} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {Header} from '../components/Header';
import {MotionPressable} from '../components/MotionPressable';
import {useDialog} from '../components/RureaDialog';
import {miniApps, type MiniAppData, type MiniAppSummary} from '../core/miniApps';
import {useMotionPreference} from '../design/motion';
import {useTheme} from '../design/theme';
import {typography} from '../design/typography';
import {useNav} from '../nav/NavHost';

const Runner = requireNativeComponent<ViewProps & {page: {id: string; dark: boolean; reduced: boolean; bg: string; surface: string; text: string; accent: string}}>('RureaMiniAppView');

function Action({label, onPress, tone = 'secondary'}: {label: string; onPress: () => void; tone?: 'primary' | 'secondary' | 'danger'}) {
  const {colors} = useTheme();
  const bg = tone === 'primary' ? colors.brand : tone === 'danger' ? colors.dangerWash : colors.fillControl;
  const ink = tone === 'primary' ? colors.onBrand : tone === 'danger' ? colors.danger : colors.text;
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} feedback="button" onPress={onPress}
    style={[styles.button, {backgroundColor: bg}]}>
    <Text style={[styles.buttonText, {color: ink}]}>{label}</Text>
  </MotionPressable>;
}

export function MiniAppCard({app, children}: React.PropsWithChildren<{app: MiniAppSummary}>) {
  const {colors} = useTheme();
  const nav = useNav();
  return <View style={[styles.card, {backgroundColor: colors.surfaceElevated, borderColor: colors.border}]}>
    <View style={styles.cardHeader}>
      <View style={[styles.iconTile, {backgroundColor: colors.brandWash}]}>
        <Text style={styles.iconText}>{app.icon}</Text>
      </View>
      <View style={styles.cardCopy}>
        <Text accessibilityRole="header" style={[styles.name, {color: colors.text}]} numberOfLines={1}>{app.name}</Text>
        {app.description ? <Text style={[styles.desc, {color: colors.textSecondary}]} numberOfLines={2}>{app.description}</Text> : null}
      </View>
    </View>
    <View style={styles.actions}>
      <Action label="打开小工具" tone="primary" onPress={() => nav.push('MiniAppRunner', {id: app.id, title: app.name})} />
      {children}
    </View>
  </View>;
}

export function MiniAppRunner({id, title}: {id: string; title: string}) {
  const {colors, isDark} = useTheme();
  const reduced = useMotionPreference();
  const {bottom} = useSafeAreaInsets();
  const page = useMemo(() => ({id, dark: isDark, reduced, bg: colors.bg, surface: colors.surfaceElevated, text: colors.text, accent: colors.brand}), [id, isDark, reduced, colors]);
  return <View style={{flex: 1, backgroundColor: colors.bg, paddingBottom: bottom}}><Header title={title} />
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
  const importPack = () => run(async () => { if (await miniApps.transfer(null)) { await refresh(); setNotice('已导入小工具'); } });
  return <View style={{flex: 1, backgroundColor: colors.bg}}>
    <Header title="小工具" right={
      <MotionPressable accessibilityRole="button" accessibilityLabel="导入定义包" feedback="button" onPress={importPack}
        style={[styles.headerPill, {backgroundColor: colors.brandWash}]}>
        <Text style={[styles.headerPillText, {color: colors.brand}]}>＋ 导入</Text>
      </MotionPressable>
    } />
    <ScrollView contentContainerStyle={[styles.list, {paddingBottom: bottom + 24}]}>
      {notice ? <View style={[styles.noticePill, {backgroundColor: colors.brandWash, borderColor: colors.accentDim}]}>
        <Text accessibilityLiveRegion="polite" style={[styles.noticeText, {color: colors.brand}]}>{notice}</Text>
      </View> : null}
      {!apps.length && <View style={[styles.emptyCard, {backgroundColor: colors.surfaceElevated, borderColor: colors.border}]}>
        <View style={[styles.emptyIcon, {backgroundColor: colors.brandWash}]}>
          <Text style={[styles.emptyGlyph, {color: colors.brand}]}>▧</Text>
        </View>
        <Text style={[styles.emptyTitle, {color: colors.text}]}>还没有离线小工具</Text>
        <Text style={[styles.emptyBody, {color: colors.textSecondary}]}>在对话中说「做一个喝水记录小工具」，或导入已有定义包，即可离线独立运行。</Text>
        <View style={{alignSelf: 'center'}}>
          <Action label="导入定义包" tone="primary" onPress={importPack} />
        </View>
      </View>}
      {apps.map(app => <View key={app.id} style={styles.cardWrap}>
        <MiniAppCard app={app}>
          <Action label="导出定义包" onPress={() => run(async () => { if (await miniApps.transfer(app.id)) setNotice('已导出定义包'); })} />
          <Action label="清空数据" tone="danger" onPress={() => change(app, 'clear')} />
          <Action label="删除小工具" tone="danger" onPress={() => change(app, 'delete')} />
        </MiniAppCard>
        <CollapsibleDrawer style={{borderRadius: 16, backgroundColor: colors.surfaceElevated}} open={current?.id === app.id}
        title={current?.id === app.id ? '收起数据' : '查看数据'} onToggle={() => run(async () => {
          if (current?.id === app.id) setCurrent(null); else setCurrent({id: app.id, data: await miniApps.data(app.id)});
        })}>
        {current?.id === app.id && <View style={[styles.dataBox, {backgroundColor: colors.bgRaised, borderColor: colors.border}]}>
          <View style={styles.dataHeader}>
            <Text style={[styles.dataTitle, {color: colors.text}]}>本地存储概览</Text>
            <View style={[styles.dataCountPill, {backgroundColor: colors.fillControl}]}>
              <Text style={[styles.dataCountText, {color: colors.textSecondary}]}>
                键值 {Object.keys(current.data.kv).length} · 记录 {current.data.records.length}
              </Text>
            </View>
          </View>
          {Object.entries(current.data.kv).map(([k,v]) => <Text selectable key={k} style={[styles.dataRow, {color: colors.textSecondary}]}>{k} · {JSON.stringify(v)}</Text>)}
          {current.data.records.slice().reverse().map(r => <Text selectable key={r.id} style={[styles.dataRow, {color: colors.textSecondary}]}>{new Date(r.at).toLocaleString()} · {JSON.stringify(r.value)}</Text>)}
          {!Object.keys(current.data.kv).length && !current.data.records.length ? <Text style={[styles.dataRow, {color: colors.textTertiary}]}>尚无已保存键值或记录</Text> : null}
        </View>}
        </CollapsibleDrawer>
      </View>)}
    </ScrollView></View>;
}

const styles = StyleSheet.create({
  list: {padding: 18, gap: 12},
  headerPill: {minHeight: 44, minWidth: 44, paddingHorizontal: 14, borderRadius: 999, alignItems: 'center', justifyContent: 'center'},
  headerPillText: {fontSize: 13, fontWeight: '600'},
  noticePill: {paddingHorizontal: 14, paddingVertical: 10, borderRadius: 12, borderWidth: StyleSheet.hairlineWidth},
  noticeText: {fontSize: 13, fontWeight: '600'},
  emptyCard: {alignItems: 'center', paddingHorizontal: 22, paddingVertical: 28, borderRadius: 20, borderWidth: StyleSheet.hairlineWidth, gap: 10},
  emptyIcon: {width: 52, height: 52, borderRadius: 16, alignItems: 'center', justifyContent: 'center', marginBottom: 4},
  emptyGlyph: {fontSize: 24},
  emptyTitle: typography.heading,
  emptyBody: {fontSize: 14, lineHeight: 22, textAlign: 'center', marginBottom: 6},
  cardWrap: {gap: 8},
  card: {borderWidth: StyleSheet.hairlineWidth, borderRadius: 18, padding: 16, gap: 12},
  cardHeader: {flexDirection: 'row', alignItems: 'center', gap: 12},
  iconTile: {width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center'},
  iconText: {fontSize: 21},
  cardCopy: {flex: 1, minWidth: 0, gap: 3},
  name: {fontSize: 16, fontWeight: '700'},
  desc: {fontSize: 13, lineHeight: 19},
  actions: {flexDirection: 'row', flexWrap: 'wrap', gap: 8},
  button: {minWidth: 44, minHeight: 44, paddingHorizontal: 14, borderRadius: 12, alignItems: 'center', justifyContent: 'center', alignSelf: 'flex-start'},
  buttonText: {fontSize: 13, fontWeight: '600'},
  dataBox: {borderRadius: 14, borderWidth: StyleSheet.hairlineWidth, padding: 14, gap: 6},
  dataHeader: {flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 2},
  dataTitle: {fontSize: 13, fontWeight: '600'},
  dataCountPill: {paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999},
  dataCountText: {fontSize: 11, fontWeight: '600', fontVariant: ['tabular-nums']},
  dataRow: {fontSize: 12, lineHeight: 18, fontFamily: 'monospace'},
});
