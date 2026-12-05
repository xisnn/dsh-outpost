import React, {useState} from 'react';
import {Text, View} from 'react-native';
import {agentClient, type AgentSnapshot, type BriefSource, type DataBrief} from '../core/agent';
import type {PickedFile} from '../core/picker';
import type {AgentButlerStyles} from './AgentButlerStyles';
import {MotionPressable as Pressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';

const names: Record<BriefSource, string> = {CALENDAR: '日历', CONTACTS: '联系人', GALLERY: '相册', FILES: '选定文件', APP: '已获准 App', BROWSER: '内置浏览器'};
export function DataBriefCard({card, styles, threadId, onDecision}: {
  card: DataBrief; styles: AgentButlerStyles; threadId?: string; onDecision?: (state: AgentSnapshot) => void;
}) {
  const [sources, setSources] = useState(card.sources);
  const [period, setPeriod] = useState(card.period);
  const [keyword, setKeyword] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const waiting = !!onDecision && card.phase === 'waiting';
  const reading = !!onDecision && card.phase === 'reading';
  const choose = (label: string, action: () => void, selected?: boolean) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{selected, disabled: busy}} disabled={busy}
      style={selected ? styles.smallAction : styles.secondaryBtn} onPress={action}>
      <Text style={selected ? styles.smallActionText : styles.secondaryText}>{label}</Text>
    </Pressable>
  );
  async function submit(allow: boolean) {
    if (!threadId || !onDecision || busy) return;
    setBusy(true); setError('');
    try { onDecision(await agentClient.answerDataBrief(threadId, card.taskId, allow, {sources, period, keyword, files})); }
    catch (e) { setError((e as Error).message); }
    finally { setBusy(false); }
  }
  const visible = waiting ? sources : card.sources;
  return <View style={styles.systemCard}>
    <Text style={styles.systemTitle}>{waiting ? '确认本次数据范围' : reading ? '正在生成本地简报' : '透明读取回执'}</Text>
    {waiting && <View style={styles.actions}>{(Object.keys(names) as BriefSource[]).map(s => choose(names[s], () =>
      setSources(current => current.includes(s) ? current.filter(v => v !== s) : [...current, s]), sources.includes(s)))}</View>}
    {visible.map(s => <Text key={s} style={styles.systemText}>{names[s]} · {card.fields[s]}{waiting ? '' : ' · 已读 ' + (card.counts[s] ?? 0) + ' 条'}</Text>)}
    {waiting && sources.includes('CONTACTS') && <ThemedTextInput accessibilityLabel="联系人匹配词" placeholder="姓名或号码" value={keyword} onChangeText={setKeyword} />}
    {waiting && sources.includes('FILES') && <>{choose('选择本次资料', () => { void import('../core/picker').then(picker => picker.pickAttachments('files', 'open')).then(v => { if (v.length) setFiles(v); }).catch(() => setError('文件选择失败')); })}
      <Text style={styles.systemHint}>已选 {card.attachedFiles + files.length} 份{files.length ? ' · ' + files.map(f => f.name).join('、') : ''}</Text></>}
    {waiting && sources.includes('APP') && <Text style={styles.systemHint}>使用发送任务时一并选中的 {card.attachedScreens} 份屏幕摘要</Text>}
    {waiting && sources.includes('BROWSER') && <Text style={styles.systemHint}>使用本对话内置浏览器当前选定的页面</Text>}
    {waiting && (sources.includes('CALENDAR') || sources.includes('GALLERY')) ? <><Text style={styles.systemText}>时间范围（日历和相册）</Text><View style={styles.actions}>
      {Object.entries({today: '今天', yesterday: '昨天', week: '近七天'}).map(([v, label]) => choose(label, () => setPeriod(v), period === v))}
    </View></> : <Text style={styles.systemText}>时间范围 · {waiting ? '本次选取' : card.range}</Text>}
    <Text style={styles.systemText}>处理位置 · {card.processor}</Text>
    <Text style={styles.systemText}>结果去向 · {card.destination}</Text>
    {!waiting && <Text style={styles.systemHint}>实际发往模型 · {card.sent.map(s => names[s]).join('、') || '无'}</Text>}
    {error ? <Text accessibilityLiveRegion="polite" style={styles.systemHint}>{error}</Text> : null}
    {(waiting || reading) && <View style={styles.actions}>
      {waiting && choose('同意本次读取', () => void submit(true), true)}
      {choose(waiting ? '拒绝读取' : '撤销本次授权', () => void submit(false))}
    </View>}
  </View>;
}
