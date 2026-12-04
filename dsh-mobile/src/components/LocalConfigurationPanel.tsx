import React, {useEffect, useState} from 'react';
import {StyleSheet, Switch, Text, View} from 'react-native';
import {useTheme} from '../design/theme';
import {switchColors} from '../design/switchColors';
import {localConfiguration as config} from '../core/localConfiguration';
import type {AgentDeliverable} from '../core/agent';
import {MotionPressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';
import {useDialog} from './RureaDialog';
import {AgentDeliverableCard} from './AgentDeliverableCard';
import {useDisplayName} from '../core/useBrand';

export function LocalConfigurationPanel() {
  const tv = useTheme(); const {colors} = tv; const dialog = useDialog();
  const displayName = useDisplayName();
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
  const accordionRow = (label: string, subtitle: string, open: boolean, press: () => void, disabled = false) => (
    <MotionPressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{expanded: open, disabled}}
      feedback="row" disabled={disabled} onPress={press}
      style={{minHeight: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, opacity: disabled ? 0.5 : 1}}>
      <View style={{flex: 1, gap: 2}}>
        <Text style={{color: colors.text, fontSize: 15, fontWeight: '600'}}>{label}</Text>
        <Text style={{color: colors.textSecondary, fontSize: 12.5}}>{subtitle}</Text>
      </View>
      <Text style={{color: colors.brand, fontSize: 14, fontWeight: '600'}}>{open ? '收起 ▴' : '展开 ▾'}</Text>
    </MotionPressable>
  );
  const actionBtn = (label: string, press: () => void, opts: {primary?: boolean; disabled?: boolean} = {}) => (
    <MotionPressable accessibilityRole="button" accessibilityLabel={label} feedback="button"
      disabled={opts.disabled} onPress={press}
      style={{
        flex: 1,
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: tv.radius.md,
        backgroundColor: opts.primary ? colors.brand : colors.fillControl,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: opts.disabled ? 0.45 : 1,
      }}>
      <Text style={{color: opts.primary ? colors.onBrand : colors.text, fontSize: 13.5, fontWeight: '600'}}>{label}</Text>
    </MotionPressable>
  );
  const box = {
    marginHorizontal: tv.layout.screenPadding,
    marginTop: tv.space.md,
    backgroundColor: colors.surfaceElevated,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: tv.space.lg,
    borderRadius: tv.radius.lg + 2,
    gap: tv.space.sm + 2,
  };
  const field = {
    minHeight: 46,
    paddingHorizontal: tv.space.md,
    borderRadius: tv.radius.md,
    color: colors.text,
    backgroundColor: colors.bg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    fontSize: 14,
  };
  const matches = files.filter(f => f.relativePath.toLowerCase().includes(query.trim().toLowerCase()));
  return <>
    <View style={[box, {flexDirection: 'row', alignItems: 'center', gap: 12, borderColor: paused ? colors.warning : colors.border}]}>
      <View style={{flex: 1, gap: 4}}>
        <View style={{flexDirection: 'row', alignItems: 'center', gap: 8}}>
          <Text style={{color: colors.text, fontSize: 15.5, fontWeight: '700'}}>{`一键暂停 ${displayName}`}</Text>
          <View style={{paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: paused ? colors.warningWash : colors.successWash}}>
            <Text style={{color: paused ? colors.warning : colors.success, fontSize: 11, fontWeight: '600'}}>
              {paused === null ? '读取中' : paused ? '已暂停' : '运行中'}
            </Text>
          </View>
        </View>
        <Text style={{color: colors.textSecondary, fontSize: 13, lineHeight: 19}}>
          {paused ? '已暂停定时任务、条件检查与悬浮胶囊' : '暂停后台计划和悬浮胶囊，保留全部规则'}
        </Text>
      </View>
      <Switch accessibilityLabel={`一键暂停 ${displayName}`} style={{minHeight: 44, minWidth: 48}} disabled={busy || paused === null} value={paused === true} {...switchColors(colors, !!paused)}
        onValueChange={async value => { setBusy(true); try { setPaused(await config.setPaused(value)); } catch (e) { dialog('暂停设置', String(e)); } finally { setBusy(false); } }} />
    </View>
    <View style={box}>
      {accordionRow('产出文件库', `集中检索、预览与清理 ${displayName} 生成的文件`, section === 'files', () => { setSection(section === 'files' ? null : 'files'); setPassword(''); void refresh(); }, busy)}
      {section === 'files' && <View style={{gap: 10, paddingTop: 4}}>
        <ThemedTextInput placeholderTextColor={colors.textTertiary} placeholder="按文件名或路径搜索" accessibilityLabel="搜索产出文件" value={query} onChangeText={setQuery} style={field} />
        {matches.map(f => <AgentDeliverableCard key={f.relativePath} deliverable={f}
          onDelete={() => dialog('删除产出文件', f.relativePath, [{text: '取消', style: 'cancel'}, {text: '删除', style: 'destructive', onPress: () => void config.deleteOutput(f.relativePath).then(refresh).catch(e => dialog('删除失败', String(e)))}])} />)}
        {!matches.length && <Text style={{color: colors.textSecondary, fontSize: 13, paddingVertical: 6}}>{query ? '没有匹配的文件' : '尚无产出文件'}</Text>}
      </View>}
      <View style={{height: StyleSheet.hairlineWidth, backgroundColor: colors.border}} />
      {accordionRow('本机加密备份与迁移', '口令加密打包人格、记忆、技能、计划与小工具', section === 'backup', () => { setSection(section === 'backup' ? null : 'backup'); setPassword(''); }, busy)}
      {section === 'backup' && <View style={{gap: 10, paddingTop: 4}}>
        <Text style={{color: colors.textSecondary, fontSize: 13, lineHeight: 20}}>备份人格、记忆、自建技能、计划、小工具及其本地数据、应用名单与外观触感。API Key 保留在当前设备。</Text>
        <ThemedTextInput secureTextEntry autoCapitalize="none" autoCorrect={false} maxLength={512} accessibilityLabel="备份口令" placeholderTextColor={colors.textTertiary} placeholder="输入加密备份口令" value={password} onChangeText={setPassword} style={field} />
        <View style={{flexDirection: 'row', gap: 10}}>
          {actionBtn('导出加密备份', () => void transfer(true), {primary: true, disabled: busy || !password})}
          {actionBtn('恢复加密备份', () => dialog('恢复本机配置', '所选备份将替换本机对应配置。缺少原对话的计划会关联当前对话。', [{text: '取消', style: 'cancel'}, {text: '选择备份文件', onPress: () => void transfer(false)}]), {disabled: busy || !password})}
        </View>
      </View>}
    </View>
  </>;
}
