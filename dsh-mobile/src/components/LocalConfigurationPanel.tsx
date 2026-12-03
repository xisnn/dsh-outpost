import React, {useEffect, useState} from 'react';
import {Switch, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import {switchColors} from '../design/switchColors';
import {localConfiguration as config} from '../core/localConfiguration';
import type {AgentDeliverable} from '../core/agent';
import {MotionPressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';
import {useDialog} from './RureaDialog';
import {AgentDeliverableCard} from './AgentDeliverableCard';

export function LocalConfigurationPanel() {
  const tv = useTheme(); const {colors} = tv; const dialog = useDialog();
  const [paused, setPaused] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [section, setSection] = useState<'files' | 'backup' | null>(null);
  const [files, setFiles] = useState<AgentDeliverable[]>([]);
  const [query, setQuery] = useState(''); const [password, setPassword] = useState('');
  useEffect(() => { let live = true; void config.paused().then(v => { if (live) setPaused(v); }).catch(e => dialog('暂停设置', String(e))); return () => { live = false; }; }, [dialog]);
  const refresh = () => config.outputs().then(setFiles).catch(e => dialog('产出文件库', String(e)));
  const transfer = async (save: boolean) => {
    setBusy(true);
    try {
      const result = await config.transfer(save, password, tv.mode);
      if (result == null) return;
      if (!save) await config.applyAppearance(tv.setMode);
      dialog(save ? '备份已导出' : '配置已恢复', save ? '请妥善保管备份文件和口令。' : '本机配置已经生效。');
    } catch (e) { dialog(save ? '备份未导出' : '无法恢复备份', e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); setPassword(''); }
  };
  const button = (label: string, press: () => void, disabled = false) => <MotionPressable accessibilityRole="button" accessibilityLabel={label}
    disabled={disabled} onPress={press} style={{minHeight: 44, justifyContent: 'center', opacity: disabled ? 0.5 : 1}}><Text style={{color: colors.brand, fontWeight: '600'}}>{label}</Text></MotionPressable>;
  const box = {backgroundColor: colors.bgRaised, padding: tv.space.md, borderRadius: tv.radius.lg, gap: tv.space.sm};
  const field = {minHeight: 44, paddingHorizontal: tv.space.sm, borderRadius: tv.radius.sm, color: colors.text, backgroundColor: colors.fillControl};
  const matches = files.filter(f => f.relativePath.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <View style={[box, {flexDirection: 'row', alignItems: 'center'}]}>
      <View style={{flex: 1}}><Text style={{color: colors.text, fontWeight: '700'}}>一键暂停 Rurea</Text>
        <Text style={{color: colors.textSecondary}}>{paused ? '已暂停定时任务、条件检查与悬浮胶囊' : '暂停后台计划和悬浮胶囊，保留全部规则'}</Text></View>
      <Switch accessibilityLabel="一键暂停 Rurea" style={{minHeight: 44, minWidth: 48}} disabled={busy || paused === null} value={paused === true} {...switchColors(colors, !!paused)}
        onValueChange={async value => { setBusy(true); try { setPaused(await config.setPaused(value)); } catch (e) { dialog('暂停设置', String(e)); } finally { setBusy(false); } }} />
    </View>
    <View style={box}>
      {button('产出文件库', () => { setSection(section === 'files' ? null : 'files'); setPassword(''); void refresh(); }, busy)}
      {section === 'files' && <><ThemedTextInput placeholderTextColor={colors.textTertiary} placeholder="按文件名或路径搜索" accessibilityLabel="搜索产出文件" value={query} onChangeText={setQuery} style={field} />
        {matches.map(f => <AgentDeliverableCard key={f.relativePath} deliverable={f}
          onDelete={() => dialog('删除产出文件', f.relativePath, [{text: '取消', style: 'cancel'}, {text: '删除', style: 'destructive', onPress: () => void config.deleteOutput(f.relativePath).then(refresh).catch(e => dialog('删除失败', String(e)))}])} />)}
        {!matches.length && <Text style={{color: colors.textSecondary}}>{query ? '没有匹配的文件' : '尚无产出文件'}</Text>}</>}
      {button('本机加密备份与迁移', () => { setSection(section === 'backup' ? null : 'backup'); setPassword(''); }, busy)}
      {section === 'backup' && <><Text style={{color: colors.textSecondary}}>备份人格、记忆、自建技能、计划、小工具及其本地数据、应用名单与外观触感。API Key 保留在当前设备。</Text>
        <ThemedTextInput secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={512} accessibilityLabel="备份口令" placeholderTextColor={colors.textTertiary} placeholder="备份口令" value={password} onChangeText={setPassword} style={field} />
        {button('导出加密备份', () => void transfer(true), busy || !password)}
        {button('恢复加密备份', () => dialog('恢复本机配置', '所选备份将替换本机对应配置。缺少原对话的计划会关联当前对话。', [{text: '取消', style: 'cancel'}, {text: '选择备份文件', onPress: () => void transfer(false)}]), busy || !password)}</>}
    </View>
  </>;
}
