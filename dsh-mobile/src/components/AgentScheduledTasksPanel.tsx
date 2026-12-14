import { ThemedTextInput as TextInput } from './ThemedTextInput';
import { useDialog } from './RureaDialog';
import { animateListEdit, useMotionPreference } from '../design/motion';
import { switchColors } from '../design/switchColors';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Switch, Text, View } from 'react-native';
import { HIG_ACTION_ROW } from '../design/higLayout';
import { useTheme } from '../design/theme';
import { agentClient, type AgentScheduledCondition, type AgentScheduledTask, type AgentTaskSchedule } from '../core/agent';
import { MotionModal as Modal, SheetPanel, SheetContentScrollView, SheetScrim } from './MotionModal';
import { MotionPressable as Pressable } from './MotionPressable';

const kinds = { task: '代理任务', reminder: '本地提醒' } as const;
const rhythms = { once: '一次', daily: '每日', weekly: '每周', interval: '间隔' } as const;
const operators = { above: '高于', below: '低于', contains: '包含', changed: '发生变化' } as const;
const outcomes: Record<string, string> = {
  queued: '排队中', running: '执行中', completed: '已完成', failed: '失败', interrupted: '已中断',
  condition_not_met: '条件未满足', cooldown: '冷却期内', daily_limit: '达到每日提醒上限',
};
const weekdays = ['一', '二', '三', '四', '五', '六', '日'];

function dateInput(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, '0');
  return [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-') +
    ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

function scheduleLabel(schedule: AgentTaskSchedule): string {
  if (schedule.type === 'once') return '一次 · ' + dateInput(schedule.at);
  if (schedule.type === 'interval') return '每 ' + schedule.intervalMinutes + ' 分钟';
  const when = schedule.time + (schedule.zone ? ' · ' + schedule.zone : '');
  return schedule.type === 'daily' ? '每日 ' + when :
    '每周' + schedule.weekdays.map(day => weekdays[day - 1]).join('、') + ' ' + when;
}

export function AgentScheduledTasksPanel({ visible }: { visible: boolean }) {
  const reduced = useMotionPreference();
  const mayAnimate = useRef(false);
  mayAnimate.current = visible && !reduced;
  useEffect(() => () => { mayAnimate.current = false; }, []);
  const showDialog = useDialog();
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [tasks, setTasks] = useState<AgentScheduledTask[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editor, setEditor] = useState<{ task?: AgentScheduledTask }>();

  const [hours, setHours] = useState<{enabled: boolean; start: string; end: string}>();
  useEffect(() => {
    let mounted = true;
    if (visible) agentClient.quietHours().then(value => { if (mounted) setHours(value); })
      .catch(failure => { if (mounted) setError(String(failure)); });
    return () => { mounted = false; };
  }, [visible]);
  const saveHours = async (next: NonNullable<typeof hours>) => {
    setBusy(true);
    try { setHours(await agentClient.quietHours(next)); setError(undefined); }
    catch { setError('无法保存安静时段，请使用 00:00 至 23:59 的时间。'); }
    finally { setBusy(false); }
  };

  const refresh = useCallback(async () => {
    try {
      setTasks(await agentClient.listScheduledTasks());
    } catch (failure) {
      setError(String((failure as Error).message ?? failure));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!visible) return;
    let timer: ReturnType<typeof setTimeout>;
    let disposed = false;
    const tick = async () => {
      await refresh();
      if (!disposed) timer = setTimeout(tick, 2_000);
    };
    void tick();
    return () => { disposed = true; clearTimeout(timer); };
  }, [refresh, visible]);

  const modify = async (op: 'pause' | 'resume' | 'runNow' | 'delete', task: AgentScheduledTask) => {
    setBusy(true);
    setError(undefined);
    try {
      await agentClient.updateScheduledTask(op, { id: task.id });
      if (op === 'delete') {
        animateListEdit(!mayAnimate.current);
        setTasks(current => current.filter(item => item.id !== task.id));
      }
      await refresh();
    } catch (failure) {
      setError(String((failure as Error).message ?? failure));
    } finally {
      setBusy(false);
    }
  };

  const action = (title: string, onPress: () => void, disabled = busy, tone: 'default' | 'primary' | 'danger' = 'default') => (
    <Pressable accessibilityRole="button" accessibilityLabel={title} onPress={onPress} disabled={disabled}
      accessibilityState={{ disabled }} hitSlop={{ top: 4, bottom: 4 }}
      style={[styles.cardAction, tone === 'primary' && styles.primary, tone === 'danger' && styles.danger, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, tone === 'primary' && styles.onPrimary, tone === 'danger' && styles.onDanger]}>{title}</Text></Pressable>
  );

  return <View style={styles.section}>
    <View style={styles.row}>
      <Text style={[styles.heading, styles.flex]}>定时任务</Text>
      {action('新建计划', () => setEditor({}), busy, 'primary')}
    </View>
    {hours && <View style={styles.card}>
      <View style={styles.row}><Text style={[styles.title, styles.flex]}>安静时段</Text>
        <Switch accessibilityLabel="安静时段" value={hours.enabled} disabled={busy} {...switchColors(theme.colors, hours.enabled)}
          onValueChange={enabled => void saveHours({...hours, enabled})} /></View>
      <Text style={styles.secondary}>定时结果静默写入原对话。审批、接管与主动任务仍会提醒。</Text>
      {hours.enabled && <><View style={styles.row}>
        {(['start', 'end'] as const).map(key => <View key={key} style={styles.flex}>
          <Text style={styles.secondary}>{key === 'start' ? '开始' : '结束'}</Text>
          <TextInput accessibilityLabel={key === 'start' ? '安静开始时间' : '安静结束时间'} value={hours[key]} style={styles.input}
            maxLength={5} editable={!busy} onChangeText={v => setHours({...hours, [key]: v})} />
        </View>)}
      </View><View style={styles.formActions}>{action('保存时段', () => void saveHours(hours), busy, 'primary')}</View></>}
    </View>}
    {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
    {tasks.length === 0 && <Text style={styles.secondary}>{loading ? '正在读取计划…' : '暂无计划。你也可以在聊天中说出目标和时间。'}</Text>}
    {tasks.map(task => {
      const busyTask = task.pending != null;
      const expiredOnce = task.schedule.type === 'once' && task.schedule.at <= Date.now();
      const condition = task.condition;
      return <View key={task.id} style={styles.card} testID={'scheduled-task-' + task.id}>
        <View style={styles.row}>
          <View style={styles.flex}>
            <Text style={styles.title}>{task.title}</Text>
            <Text style={styles.secondary}>{kinds[task.kind]} · {scheduleLabel(task.schedule)}</Text>
          </View>
          <Switch accessibilityLabel={'启用 ' + task.title} value={task.enabled} {...switchColors(theme.colors, task.enabled)}
            disabled={busy || (!task.enabled && expiredOnce)}
            onValueChange={value => void modify(value ? 'resume' : 'pause', task)} />
        </View>
        {!!task.goal && <Text style={styles.secondary} numberOfLines={3}>{task.goal}</Text>}
        <Text style={styles.secondary}>{task.nextRunAt ? '下次运行 ' + dateInput(task.nextRunAt) : expiredOnce ? '一次性窗口已结束' : '已暂停'}</Text>
        {condition && <Text style={styles.secondary}>
          {'条件 · ' + (condition.workspacePath || condition.publicUrl) + (condition.jsonField ? ' · ' + condition.jsonField : '') +
            ' ' + operators[condition.operator] + ' ' + condition.operand +
            ' · 冷却 ' + condition.cooldownMinutes + ' 分钟 · 每天至多 ' + condition.maxNotificationsPerDay + ' 次'}
        </Text>}
        {task.lastOutcome && <Text style={styles.secondary} accessibilityLiveRegion="polite">
          {outcomes[task.lastOutcome] ?? task.lastOutcome}
          {task.lastRunAt ? ' · ' + dateInput(task.lastRunAt) : ''}
          {task.lastObservedValue !== null ? ' · 观察值 ' + task.lastObservedValue.slice(0, 96) : ''}
        </Text>}
        {task.lastSummary && <Text style={styles.secondary} numberOfLines={5}>{task.lastSummary}</Text>}
        <View style={styles.options}>
          {action('立即运行', () => void modify('runNow', task), busy || busyTask)}
          {action('编辑', () => setEditor({ task }), busy || busyTask)}
          {action('删除', () => showDialog('删除计划', '删除「' + task.title + '」？', [
            { text: '取消', style: 'cancel' },
            { text: '删除', style: 'destructive', onPress: () => void modify('delete', task) },
          ]), busy || task.pending?.startedAt != null, 'danger')}
        </View>
      </View>;
    })}
    <Modal visible={!!editor && visible} sheet transparent animationType="fade" onRequestClose={() => setEditor(undefined)}>
      {editor && <ScheduleEditor key={editor.task?.id ?? 'new'} task={editor.task} onClose={() => setEditor(undefined)} onSaved={refresh} />}
    </Modal>
  </View>;
}

function ScheduleEditor({ task, onClose, onSaved }: {
  task?: AgentScheduledTask; onClose: () => void; onSaved: () => Promise<void>;
}) {
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const old = task?.schedule;
  const [title, setTitle] = useState(task?.title ?? '');
  const [goal, setGoal] = useState(task?.goal ?? '');
  const [kind, setKind] = useState<AgentScheduledTask['kind']>(task?.kind ?? 'task');
  const [type, setType] = useState<AgentTaskSchedule['type']>(old?.type ?? 'once');
  const [once, setOnce] = useState(dateInput(old?.type === 'once' ? old.at : Date.now() + 300_000));
  const [time, setTime] = useState(old?.type === 'daily' || old?.type === 'weekly' ? old.time : '09:00');
  const [days, setDays] = useState(old?.type === 'weekly' ? old.weekdays : [1]);
  const [interval, setIntervalMinutes] = useState(old?.type === 'interval' ? String(old.intervalMinutes) : '30');
  const [conditionEnabled, setConditionEnabled] = useState(Boolean(task?.condition));
  const [path, setPath] = useState(task?.condition?.workspacePath ?? '');
  const [source, setSource] = useState<'file' | 'web'>(task?.condition?.publicUrl ? 'web' : 'file');
  const [url, setUrl] = useState(task?.condition?.publicUrl ?? '');
  const [jsonField, setJsonField] = useState(task?.condition?.jsonField ?? '');
  const [operator, setOperator] = useState<AgentScheduledCondition['operator']>(task?.condition?.operator ?? 'contains');
  const [operand, setOperand] = useState(task?.condition?.operand ?? '');
  const [cooldown, setCooldown] = useState(String(task?.condition?.cooldownMinutes ?? 60));
  const [limit, setLimit] = useState(String(task?.condition?.maxNotificationsPerDay ?? 3));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const save = async () => {
    setBusy(true);
    setError(undefined);
    try {
      let schedule: AgentTaskSchedule;
      if (type === 'once') {
        const original = old?.type === 'once' && dateInput(old.at) === once;
        const at = original ? old.at : new Date(once.trim().replace(' ', 'T')).getTime();
        if (!Number.isFinite(at) || dateInput(at) !== once.trim()) throw new Error('请输入有效的日期和时间（YYYY-MM-DD HH:mm）。');
        schedule = { type, at };
      } else if (type === 'interval') {
        const minutes = Number(interval);
        if (!Number.isInteger(minutes) || minutes < 15) throw new Error('固定间隔至少 15 分钟。');
        schedule = { type, intervalMinutes: minutes,
          anchorAt: old?.type === 'interval' && old.intervalMinutes === minutes ? old.anchorAt : undefined };
      } else {
        const zone = old?.type === 'daily' || old?.type === 'weekly' ? old.zone : undefined;
        if (!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(time)) throw new Error('请输入 24 小时时间（HH:mm）。');
        if (type === 'weekly' && !days.length) throw new Error('至少选择一个星期。');
        schedule = type === 'daily' ? { type, time, zone } : { type, time, zone, weekdays: days };
      }
      const condition = conditionEnabled && kind === 'task' ? {
        workspacePath: source === 'file' ? path.trim() : undefined,
        publicUrl: source === 'web' ? url.trim() : undefined,
        jsonField: source === 'web' ? jsonField.trim() || undefined : undefined,
        operator, operand: operand.trim(),
        cooldownMinutes: Number(cooldown), maxNotificationsPerDay: Number(limit),
      } : null;
      await agentClient.updateScheduledTask(task ? 'edit' : 'create', { id: task?.id, title, goal, kind, schedule, condition });
      await onSaved();
      onClose();
    } catch (failure) {
      setError(String((failure as Error).message ?? failure));
    } finally {
      setBusy(false);
    }
  };

  const choice = (label: string, selected: boolean, onPress: () => void) => (
    <Pressable key={label} accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={[styles.button, selected && styles.selected]}><Text style={styles.buttonText}>{label}</Text></Pressable>
  );
  const input = (label: string, value: string, change: (value: string) => void, placeholder?: string) => (
    <View style={styles.field}>
      <Text style={styles.secondary}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={change} placeholder={placeholder}
        placeholderTextColor={theme.colors.textTertiary} style={styles.input} multiline={label === '目标或备注'} />
    </View>
  );

  return (
    <View style={styles.backdrop}>
      <SheetScrim color={theme.colors.scrim} />
      <SheetPanel style={styles.sheet}>
        <Text style={styles.heading}>{task ? '编辑定时任务' : '新建计划'}</Text>
        <SheetContentScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.section}>
          {!task && <View style={styles.options}>
            {choice(kinds.task, kind === 'task', () => setKind('task'))}
            {choice(kinds.reminder, kind === 'reminder', () => setKind('reminder'))}
          </View>}
          {!task && kind === 'task' && <View style={styles.options}>
            {(['日程', '相册'] as const).map(source => choice(source + '本地简报', title === source + '本地简报', () => {
              setTitle(source + '本地简报'); setType('daily');
              setGoal(source === '日程' ? '汇总今天的日程，生成仅本地处理的简报' : '汇总今天新增的相册条目，生成仅本地处理的简报');
            }))}
          </View>}
          {input('标题', title, setTitle)}
          {input('目标或备注', goal, setGoal)}
          <View style={styles.options}>
            {(Object.keys(rhythms) as Array<AgentTaskSchedule['type']>).map(key => choice(rhythms[key], type === key, () => setType(key)))}
          </View>
          {type === 'once' ? input('日期和时间', once, setOnce, 'YYYY-MM-DD HH:mm') : type === 'interval' ?
            input('间隔分钟数', interval, setIntervalMinutes) : input('时刻', time, setTime, 'HH:mm')}
          {type === 'weekly' && <View style={styles.options}>
            {weekdays.map((label, index) => {
              const day = index + 1;
              return choice('周' + label, days.includes(day), () => setDays(current =>
                current.includes(day) ? current.filter(value => value !== day) : [...current, day]));
            })}
          </View>}
          {kind === 'task' && <View style={styles.row}>
            <Text style={[styles.secondary, styles.flex]}>仅在条件满足时运行</Text>
            <Switch value={conditionEnabled} {...switchColors(theme.colors, conditionEnabled)} onValueChange={setConditionEnabled} accessibilityLabel="仅在条件满足时运行" />
          </View>}
          {kind === 'task' && conditionEnabled && <>
            <View style={styles.options}>
              {choice('工作区文件', source === 'file', () => setSource('file'))}
              {choice('公开网页', source === 'web', () => setSource('web'))}
            </View>
            {source === 'file' ? input('工作区文件路径', path, setPath, '例如 status.txt') : <>
              {input('公开 HTTPS 地址', url, setUrl, 'https://')}
              {input('JSON 字段（可选）', jsonField, setJsonField, '例如 current.precipitation')}
            </>}
            <View style={styles.options}>
              {(Object.keys(operators) as Array<AgentScheduledCondition['operator']>).map(key =>
                choice(operators[key], operator === key, () => setOperator(key)))}
            </View>
            {operator !== 'changed' && input('阈值或关键词', operand, setOperand)}
            {input('冷却分钟数', cooldown, setCooldown)}
            {input('每日通知上限', limit, setLimit)}
          </>}
          {error && <Text accessibilityLiveRegion="polite" style={styles.error}>{error}</Text>}
        </SheetContentScrollView>
        <View style={styles.formActions}>
          {choice('取消', false, onClose)}
          <Pressable accessibilityRole="button" onPress={() => void save()} disabled={busy} style={[styles.button, styles.primary, busy && styles.disabled]}>
            <Text style={[styles.buttonText, styles.onPrimary]}>{busy ? '正在保存…' : '保存计划'}</Text>
          </Pressable>
        </View>
      </SheetPanel>
    </View>
  );
}

function makeStyles(theme: ReturnType<typeof useTheme>) {
  const { colors, type } = theme;
  return StyleSheet.create({
    section: { gap: 12 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    options: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    formActions: { ...HIG_ACTION_ROW },
    flex: { flex: 1 },
    heading: { color: colors.text, fontSize: type.lg, fontWeight: '700' },
    title: { color: colors.text, fontSize: type.base, fontWeight: '700' },
    secondary: { color: colors.textSecondary, fontSize: type.sm },
    card: { gap: 8, padding: 14, borderWidth: 1, borderColor: colors.border, borderRadius: 16, backgroundColor: colors.bgCard },
    cardAction: { minHeight: 36, paddingHorizontal: 12, justifyContent: 'center', borderRadius: theme.radius.pill, backgroundColor: colors.fillControl },
    primary: { minHeight: 44, backgroundColor: colors.brand, borderColor: colors.brand },
    onPrimary: { color: colors.onBrand },
    danger: { backgroundColor: colors.dangerWash },
    onDanger: { color: colors.danger },
    button: { minHeight: 44, paddingHorizontal: 12, justifyContent: 'center', borderRadius: 12, borderWidth: 1, borderColor: colors.border },
    buttonText: { color: colors.brand, fontWeight: '600', fontSize: type.sm },
    disabled: { opacity: 0.45 },
    selected: { borderColor: colors.brand },
    backdrop: { flex: 1, justifyContent: 'center', padding: 16 },
    sheet: { maxHeight: '90%', padding: 16, borderRadius: 18, gap: 12, backgroundColor: colors.bgCard },
    field: { gap: 5 },
    input: { minHeight: 44, borderWidth: 1, borderColor: colors.border, borderRadius: 10, color: colors.text, paddingHorizontal: 10 },
    error: { color: colors.danger, fontSize: type.sm },
  });
}
