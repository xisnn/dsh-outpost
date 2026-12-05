import React, {useCallback, useEffect, useState} from 'react';
import {ScrollView, Text, View} from 'react-native';
import {agentClient, type AgentSessionsState, type AgentSessionSummary} from '../core/agent';
import {useTheme} from '../design/theme';
import {MotionModal, SheetPanel, SheetScrim} from './MotionModal';
import {MotionPressable} from './MotionPressable';
import {SoulPersonaEditor} from './SoulPersonaEditor';
import {ThemedTextInput} from './ThemedTextInput';

import {avatars, BuddyAvatar} from './BuddyAvatar';
interface Card {title: string; body: string; pin: string}
interface Settings {global?: boolean; enabled?: boolean; dream?: boolean; interval?: number; cooldown?: number; near?: number; far?: number; bonus?: number; cap?: number}
interface Memory {cards: Card[]; summary: string; canUndo: boolean; settings: Settings; mount?: string}
const pace = [ ['interval','掷骰间隔（分钟）',120], ['cooldown','搭话冷却（分钟）',720], ['near','刚聊过的概率（%）',5], ['far','一天未聊的概率（%）',25], ['bonus','每次未中加成（%）',2], ['cap','累计加成上限（%）',20] ] as const;
const emptyCard: Card = {title: '', body: '', pin: ''};
export type BuddyTab = '档案' | '主题记忆' | '主动搭话' | '派活' | '删除';

export function BuddyPanel({session, creating, initial, onClose, onSessions, onDispatch}: {
  session: AgentSessionSummary | null; creating?: boolean; initial: BuddyTab; onClose: () => void;
  onSessions: (state: AgentSessionsState) => void; onDispatch: () => void;
}) {
  const {colors: c} = useTheme(); const id = session?.id ?? null; const buddy = Boolean(session?.buddyId);
  const [tab, setTab] = useState<BuddyTab>(initial); const [name, setName] = useState(creating ? '' : session?.title ?? '');
  const [avatar, setAvatar] = useState(creating ? 'leaf' : session?.avatar ?? 'leaf'); const [persona, setPersona] = useState(false);
  const [data, setData] = useState<Memory>(); const [card, setCard] = useState<Card | null>(null); const [goal, setGoal] = useState('');
  const [draftPace, setDraftPace] = useState<Record<string,string>>({}); const [busy, setBusy] = useState(false); const [notice, setNotice] = useState('');
  const reload = useCallback(async () => { const next = await agentClient.buddy<Memory>(id, 'state'); setData(next);
    setDraftPace(Object.fromEntries(pace.map(([key,,fallback]) => [key, String(next.settings[key] ?? fallback)]))); }, [id]);
  useEffect(() => { if (!creating) void reload().catch(e => setNotice(String(e.message))); }, [creating, reload]);
  const work = async (fn: () => Promise<void>) => { if (busy) return; setBusy(true); setNotice('');
    try { await fn(); } catch (e) { setNotice(String((e as Error).message)); } finally { setBusy(false); } };
  const button = (label: string, run: () => void, selected = false, danger = false) => <MotionPressable key={label} accessibilityLabel={label} accessibilityRole="button" accessibilityState={{selected, disabled: busy}} disabled={busy} onPress={run}
    style={{minHeight: 42, justifyContent: 'center', borderRadius: 12, paddingHorizontal: 13, backgroundColor: danger ? c.dangerWash : selected ? c.brandWash : c.fillControl}}>
    <Text style={{fontWeight: '600', color: danger ? c.danger : selected ? c.brand : c.text}}>{label}</Text></MotionPressable>;
  const field = (label: string, value: string, change: (s: string) => void, lines = false, numeric = false) => <View key={label} style={{gap: 5}}>
    <Text style={{color: c.textSecondary}}>{label}</Text><ThemedTextInput accessibilityLabel={label} value={value} onChangeText={change} editable={!busy} multiline={lines}
      keyboardType={numeric ? 'number-pad' : 'default'} textAlignVertical={lines ? 'top' : 'center'} style={{minHeight: lines ? 108 : 44, color: c.text, borderColor: c.border, borderWidth: 1, borderRadius: 12, padding: 10}} /></View>;
  const group = {flexDirection: 'row' as const, flexWrap: 'wrap' as const, alignItems: 'center' as const, gap: 7};
  const configure = (input: Settings) => void work(async () => { await agentClient.buddy(id, 'configure', input); await reload(); });
  const flag = (key: 'enabled'|'global'|'dream', label: string) => button(label + (data?.settings[key] ? ' · 开' : ' · 关'), () => configure({[key]: !data?.settings[key]}), data?.settings[key]);
  const tidy = (op: string) => void work(async () => { const result = await agentClient.buddy<Memory & {notice?:string}>(id, op); await reload(); setNotice(result.notice ?? result.summary); });
  const remove = (keep: boolean) => void work(async () => { onSessions(await agentClient.buddy<AgentSessionsState>(id, 'delete', {keep})); onClose(); });
  const beat = (roll: string) => void work(async () => { const r = await agentClient.buddy<{result:string;requests:number;notified?:boolean}>(id, 'beat', {roll});
    const names: Record<string,string> = {disabled:'开关已关闭', quiet:'处于安静时段', cooldown:'仍在冷却', miss:'未掷中', sent:'已发到主线', no_safe_text:'没有可发送的纯文本', model_unavailable:'请先配置模型', cancelled:'已取消'};
    setNotice((names[r.result] ?? r.result) + ' · 模型请求 ' + r.requests + (r.result === 'sent' ? r.notified ? ' · 已通知' : ' · 系统通知未开启' : '')); });
  const tabs: BuddyTab[] = buddy ? ['档案','主题记忆','主动搭话','派活'] : ['主题记忆','主动搭话'];
  return <MotionModal visible transparent sheet statusBarTranslucent onRequestClose={onClose}>
    <View style={{flex: 1, justifyContent: 'flex-end'}} accessibilityViewIsModal onAccessibilityEscape={onClose}>
      <SheetScrim color={c.scrim}/><SheetPanel style={{maxHeight: '90%', backgroundColor: c.surfaceElevated, padding: 18, paddingBottom: 30, borderTopLeftRadius: 24, borderTopRightRadius: 24, gap: 12}}>
        <View style={{...group, justifyContent: 'space-between'}}><Text accessibilityRole="header" style={{color: c.text, fontSize: 20, fontWeight:'700'}}>{creating ? '新建伙伴' : buddy ? name : '普通对话设置'}</Text>{button('关闭', onClose)}</View>
        {!creating && tab !== '删除' && <View style={group}>{tabs.map(t => button(t, () => {setTab(t); setNotice('');}, tab === t))}</View>}
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{gap: 12, paddingBottom: 18}}>
          {tab === '档案' && <>{field('伙伴名称', name, setName)}<View style={group}><BuddyAvatar value={avatar}/>{Object.keys(avatars).map(k => button(avatars[k], () => setAvatar(k), k === avatar))}
            {!creating && id && button('相册头像', () => void work(async () => {const uri = await agentClient.chooseBuddyAvatar(id); if (uri) setAvatar(uri);}))}</View>
            {button(creating ? '创建伙伴' : '保存档案', () => void work(async () => {const result = await agentClient.buddy<AgentSessionsState>(id, creating ? 'create' : 'edit', {name,avatar}); onSessions(result); onClose();}), true)}
            {!creating && id && <>{button('编辑 SOUL.md 人格', () => setPersona(!persona), persona)}{persona && <SoulPersonaEditor session={id}/>}
              <Text style={{color:c.textSecondary}}>手机目录{data?.mount ? ' · ' + data.mount : ' · 使用伙伴私有工作区'}</Text>
              {button(data?.mount ? '更换授权目录' : '挂载手机目录', () => void work(async () => {await agentClient.chooseBuddyTree(id); await reload();}))}
              {data?.mount && button('解绑目录', () => void work(async () => {await agentClient.buddy(id, 'unmount'); await reload();}))}
              {button('删除伙伴', () => setTab('删除'), false, true)}</>}
          </>}
          {tab === '删除' && <><Text style={{color:c.text}}>删除「{name}」会移除主线、子任务、人格和记忆。请选择产出文件的去向。手机授权目录中的原文件会保留。</Text>
            {button('取消', () => setTab('档案'))}{button('保留产出文件到公共文件库', () => remove(true))}{button('连同工作区一并彻底清理', () => remove(false),false,true)}</>}
          {tab === '主题记忆' && <>{flag('dream','闲时做梦')}<View style={group}>{button('立即整理', () => tidy('dream'))}{data?.canUndo && button('撤销上次整理', () => tidy('undo'))}</View>
            {!!data?.summary && <Text style={{color:c.textSecondary}}>{data.summary}</Text>}
            {data?.cards.map(item => button(item.title + '.md', () => setCard({...item}), card?.title === item.title))}
            {button('新建主题卡', () => setCard({...emptyCard}))}{card && <>{field('主题名称', card.title, title => setCard({...card,title}))}{field('Markdown 正文', card.body, body => setCard({...card,body}),true)}
              {field('置顶偏好（选填）', card.pin, pin => setCard({...card,pin}))}{button('保存主题卡', () => void work(async () => {await agentClient.buddy(id,'card',card); await reload(); setCard(null);}),true)}</>}
          </>}
          {tab === '主动搭话' && <>{flag('global','全局主动搭话')}{buddy && <>{flag('enabled','此伙伴主动搭话')}
            {pace.map(([key,label]) => field(label,draftPace[key] ?? '',v => setDraftPace({...draftPace,[key]:v}),false,true))}
            {button('保存搭话节奏', () => configure(Object.fromEntries(pace.map(([key]) => [key, Number(draftPace[key])]))))}
            <Text style={{color:c.textSecondary}}>演练使用当前开关、安静时段与冷却设置。掷中后会实际发送一句搭话。</Text>
            <View style={group}>{button('试掷高点数', () => beat('high'))}{button('试掷低点数', () => beat('low'))}</View></>}</>}
          {tab === '派活' && <>{field('后台任务说明',goal,setGoal,true)}{button('派到后台执行', () => void work(async () => {await agentClient.buddy(id,'dispatch',{goal}); onDispatch(); onClose();}),true)}</>}
          {!!notice && <Text accessibilityLiveRegion="polite" style={{color:c.text}}>{notice}</Text>}
        </ScrollView>
      </SheetPanel>
    </View>
  </MotionModal>;
}
