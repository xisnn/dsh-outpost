import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, ScrollView, StyleSheet, Text, View } from 'react-native';

import { Header } from '../components/Header';
import { AppPlaybookIcon } from '../components/AppPlaybookIcon';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { CollapsibleDrawer } from '../components/CollapsibleDrawer';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { agentClient, type AgentAppCatalogRow, type AgentAppPlaybook, type AgentAppPlaybookLearning, type AgentPlaybookRule } from '../core/agent';
import { HIG_ACTION_ROW } from '../design/higLayout';
import { useTheme } from '../design/theme';

type Tab = 'playbooks' | 'catalog';
const tabs: SegmentOption<Tab>[] = [
  { value: 'playbooks', label: '已学手册' },
  { value: 'catalog', label: '导入 / 探索应用' },
];
type Filter = 'all' | 'unlearned' | 'known';
const filters: SegmentOption<Filter>[] = [
  { value: 'all', label: '全部' },
  { value: 'unlearned', label: '未学习' },
  { value: 'known', label: '已掌握' },
];
const playbookSourceLabels = { builtin: '系统预置', auto: '自动沉淀', user: '手动编辑' };
const phaseLabels: Record<AgentAppPlaybookLearning['phase'], string> = {
  connecting: '连接后台虚拟屏', exploring: '只读探索中', saving: '正在整理手册',
  stopping: '正在停止', stopped: '学习已停止', completed: '手册已学会', failed: '学习未完成',
};
const isLearning = (state: AgentAppPlaybookLearning | null) => state != null &&
  ['connecting', 'exploring', 'saving', 'stopping'].includes(state.phase);
const learningErrors: Record<string, string> = {
  BACKGROUND_NOT_READY: '请在设置的「后台虚拟屏」中完成连接，并开启无障碍控制后重试。',
  BACKGROUND_DISPLAY_LOST: '后台虚拟屏已断开。请在「后台虚拟屏」重新连接后重试。',
  MODEL_NOT_CONFIGURED: '请先在模型设置中配置并选用可用模型。',
  PLAYBOOK_PINNED: '此手册已锁定。请先在已学手册中解除锁定。',
  PLAYBOOK_USER_OWNED: '此手册由你编辑。请先移除手动手册，再重新学习。',
  PLAYBOOK_LEARNING_BUSY: '有任务正在运行。请在当前任务结束后再学习。',
  EXPLORE_SAVE_REQUIRED: '本次步数已用完，模型未保存手册。',
  PAYMENT_HARD_DENIED: '支付和银行应用无法创建手册。',
  APP_NOT_INSTALLED: '此应用已不在本机应用列表中。',
};
function statusLabel(book?: AgentAppPlaybook) {
  if (book?.pinned) return '已锁定';
  if (book?.stale) return '已过期';
  if (book?.source === 'builtin') return '系统预置';
  return book ? '已学会' : '未学习';
}
const detailFields = [
  { key: 'entryHints', label: '入口提示', placeholder: '每行一项' },
  { key: 'pitfalls', label: '常见陷阱', placeholder: '每行一项' },
  { key: 'shortcuts', label: '快捷路径', placeholder: '每行一个 HTTPS 应用链接' },
] as const;
const fields = [
  { key: 'summary', label: '能力摘要', placeholder: '填写这个应用的用途' },
  ...detailFields,
  { key: 'keywords', label: '搜索关键词', placeholder: '每行一项' },
] as const;

type Field = typeof fields[number]['key'];
const ruleFields = [
  ['name', '步骤名'], ['startCondition', '开始时应看到的文字'], ['target', '目标控件文字'],
  ['postCheck', '完成后应看到的文字'], ['stopCondition', '看到即停的文字'],
  ['resourceId', '控件资源 ID'], ['context', '同名控件的辅助说明'], ['postGone', '完成后应消失的文字'],
  ['postPackage', '跳转后的应用包名'], ['idempotencyCheck', '证明本条已处理的文字'],
  ['retryCondition', '证明尚未处理的文字'], ['evidenceId', '采集正文的控件资源 ID'],
] as const;
const emptyRule = (): AgentPlaybookRule => ({ name: '', startCondition: '', target: '', resourceId: '', context: '',
  postCheck: '', postGone: '', postPackage: '', stopCondition: '', idempotencyCheck: '', retryCondition: '', evidenceId: '' });
type Draft = Record<Field, string> & {
  packageName: string;
  appName: string;
  editing: boolean;
  steps: AgentPlaybookRule[];
};

function makeDraft(book: AgentAppPlaybook): Draft {
  return {
    packageName: book.packageName,
    appName: book.appName,
    editing: true,
    steps: (book.steps ?? []).map(step => ({ ...step })),
    summary: book.summary,
    entryHints: book.entryHints.join('\n'),
    pitfalls: book.pitfalls.join('\n'),
    shortcuts: book.shortcuts.join('\n'),
    keywords: book.keywords.join('\n'),
  };
}

const toLines = (value: string) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
const errorMessage = (failure: unknown) => String((failure as Error)?.message ?? failure);

export function AgentPlaybooksScreen({ active = true }: { active?: boolean }) {
  const showDialog = useDialog();
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [tab, setTab] = useState<Tab>('playbooks');
  const [books, setBooks] = useState<AgentAppPlaybook[] | null>(null);
  const [catalog, setCatalog] = useState<{ query: string | null; revision: number; rows: AgentAppCatalogRow[] } | null>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedPackage, setSelectedPackage] = useState<string | null>(null);
  const [learning, setLearning] = useState<AgentAppPlaybookLearning | null>(null);
  const [learnedPackage, setLearnedPackage] = useState<string | null>(null);
  const completedRun = useRef<string | null>(null);
  const [revision, setRevision] = useState(0);
  const [playbookError, setPlaybookError] = useState<string | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const mounted = useRef(true);
  const query = search.trim() || null;
  const visibleApps = catalog?.query === query && catalog.revision === revision ? catalog.rows : null;
  const learningActive = isLearning(learning);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    if (!active) return;
    let current = true;
    setPlaybookError(null);
    void agentClient.listAppPlaybooks().then(
      (rows) => { if (current) setBooks(rows); },
      (failure) => { if (current) setPlaybookError(errorMessage(failure)); },
    );
    return () => { current = false; };
  }, [active, revision]);

  useEffect(() => {
    if (!active || tab !== 'catalog') return;
    let current = true;
    setCatalogError(null);
    const load = () => {
      void agentClient.listAppCatalog(query).then(
        (rows) => { if (current) setCatalog({ query, revision, rows }); },
        (failure) => { if (current) setCatalogError(errorMessage(failure)); },
      );
    };
    const timer = query === null ? undefined : setTimeout(load, 200);
    if (query === null) load();
    return () => {
      current = false;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [active, tab, query, revision]);

  useEffect(() => {
    if (!active) return;
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const read = async () => {
      try {
        const state = await agentClient.appPlaybookLearningStatus();
        if (!current) return;
        setLearning(state);
        if (state?.phase === 'completed' && completedRun.current !== state.id) {
          completedRun.current = state.id;
          setLearnedPackage(state.packageName);
          setSelectedPackage(null);
          setTab('playbooks');
          setRevision((previous) => previous + 1);
        }
        if (isLearning(state)) timer = setTimeout(read, 300);
      } catch (failure) {
        if (current && learningActive) {
          setActionError(errorMessage(failure));
          timer = setTimeout(read, 1000);
        }
      }
    };
    void read();
    return () => { current = false; if (timer !== undefined) clearTimeout(timer); };
  }, [active, learning?.id, learningActive]);

  const sortedBooks = useMemo(() => [...(books ?? [])].sort((first, second) =>
    Number(second.packageName === learnedPackage) - Number(first.packageName === learnedPackage) ||
    Number(second.pinned) - Number(first.pinned) || second.updatedAt - first.updatedAt,
  ), [books, learnedPackage]);
  const byPackage = useMemo(() => new Map(sortedBooks.map((book) => [book.packageName, book])), [sortedBooks]);
  const filteredApps = visibleApps?.filter((app) => {
    const book = byPackage.get(app.packageName);
    const known = book != null && !book.stale && book.source !== 'builtin';
    return filter === 'all' || (!app.paymentRestricted && (filter === 'known' ? known : !known));
  });
  const refresh = () => setRevision((previous) => previous + 1);

  const selectTab = (next: Tab) => {
    setActionError(null);
    setTab(next);
  };

  const mutate = async <T,>(operation: () => Promise<T>, apply: (value: T) => void, refreshAfter = true) => {
    if (saving.current || !mounted.current) return;
    saving.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await operation();
      if (mounted.current) {
        apply(result);
        if (refreshAfter) refresh();
      }
    } catch (failure) {
      if (mounted.current) {
        const message = errorMessage(failure);
        setActionError(learningErrors[message] ?? message);
      }
    } finally {
      saving.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  const updateBook = (saved: AgentAppPlaybook) => {
    setBooks((current) => [...(current ?? []).filter((book) => book.packageName !== saved.packageName), saved]);
  };

  const editBook = (book: AgentAppPlaybook) => {
    setActionError(null);
    setDraft(makeDraft(book));
  };

  const openCatalogBook = (app: AgentAppCatalogRow) => {
    if (app.paymentRestricted) return;
    const book = byPackage.get(app.packageName);
    if (book) {
      editBook(book);
    } else if (app.hasPlaybook) {
      selectTab('playbooks');
      refresh();
    } else {
      setActionError(null);
      setDraft({
        packageName: app.packageName, appName: app.label, editing: false,
        summary: '', entryHints: '', pitfalls: '', shortcuts: '', keywords: '', steps: [],
      });
    }
  };

  const startLearning = (app: AgentAppCatalogRow) => {
    if (app.packageName !== selectedPackage || learningActive || app.paymentRestricted) return;
    void mutate(() => agentClient.startAppPlaybookLearning(app.packageName), (state) => {
      setLearnedPackage(null);
      setLearning(state);
    }, false);
  };

  const stopLearning = () => {
    if (!learning || !learningActive || learning.phase === 'stopping') return;
    void mutate(() => agentClient.stopAppPlaybookLearning(learning.id), setLearning, false);
  };

  const save = () => {
    if (!draft) return;
    void mutate(() => agentClient.saveAppPlaybook({
      packageName: draft.packageName,
      summary: draft.summary.trim(),
      entryHints: toLines(draft.entryHints),
      pitfalls: toLines(draft.pitfalls),
      shortcuts: toLines(draft.shortcuts),
      keywords: toLines(draft.keywords),
      ...(draft.steps.length || byPackage.get(draft.packageName)?.steps?.length ? { steps: draft.steps } : {}),
    }), (saved) => {
      updateBook(saved);
      setDraft(null);
      setTab('playbooks');
    });
  };

  const togglePin = (book: AgentAppPlaybook) => {
    void mutate(() => agentClient.setAppPlaybookPinned(book.packageName, !book.pinned), updateBook);
  };

  const confirmDelete = (book: AgentAppPlaybook) => {
    showDialog('删除应用手册？', book.appName, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除', style: 'destructive', onPress: () => {
          void mutate(() => agentClient.deleteAppPlaybook(book.packageName), () => {
            setBooks((current) => current?.filter((entry) => entry.packageName !== book.packageName) ?? []);
          });
        },
      },
    ]);
  };

  const action = (label: string, onPress: () => void, options?: {
    name?: string; danger?: boolean; primary?: boolean; disabled?: boolean;
  }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={options?.name ? `${label} ${options.name}` : label}
      disabled={busy || options?.disabled === true}
      onPress={onPress}
      style={[styles.button, options?.primary && styles.primary, (busy || options?.disabled) && styles.disabled]}
    >
      <Text style={options?.primary ? styles.primaryText : options?.danger ? styles.danger : styles.buttonText}>{label}</Text>
    </Pressable>
  );

  const loadError = tab === 'playbooks' ? playbookError : catalogError;
  const loading = tab === 'playbooks' ? books === null : visibleApps === null;
  const listStatus = loadError ? (
    <View style={styles.card}>
      <Text accessibilityRole="alert" style={styles.danger}>{loadError}</Text>
      {action('重试', refresh)}
    </View>
  ) : loading ? (
    <ActivityIndicator accessibilityLabel="正在加载" color={tv.colors.accent} />
  ) : null;

  const appHeader = (packageName: string, name: string, badge?: string) => (
    <View style={styles.appHeader}>
      <AppPlaybookIcon packageName={packageName} label={name} />
      <View style={styles.appIdentity}>
        <Text style={styles.title}>{name}</Text>
        <Text selectable style={styles.meta}>{packageName}</Text>
      </View>
      {badge ? <Text style={styles.badge}>{badge}</Text> : null}
    </View>
  );

  const renderCatalogRow = ({ item: app }: { item: AgentAppCatalogRow }) => {
    const selected = selectedPackage === app.packageName;
    const book = byPackage.get(app.packageName);
    const learningBlocked = book?.pinned || book?.source === 'user';
    const summary = <View style={{ flexGrow: 1, flexShrink: 1, gap: tv.space.sm }}>
      {appHeader(app.packageName, app.label, app.paymentRestricted ? '支付禁用' : statusLabel(book))}
      {app.summary !== '未建档' ? <Text style={styles.body}>{app.summary}</Text> : null}
      {app.keywords.length > 0 ? <Text style={styles.meta}>{app.keywords.join(' · ')}</Text> : null}
    </View>;
    if (app.paymentRestricted) return (
      <Pressable disabled accessibilityRole="button" accessibilityLabel={'选择 ' + app.label}
        accessibilityState={{disabled: true}} style={styles.card}>{summary}</Pressable>
    );
    return (
      <CollapsibleDrawer open={selected} style={[styles.card, {padding: 0, gap: 0}, selected && styles.selected]}
        header={summary} accessibilityLabel={(selected ? '收起 ' : '选择 ') + app.label}
        onToggle={() => { setActionError(null); setSelectedPackage(selected ? null : app.packageName); }}>
          <View style={[styles.field, {paddingHorizontal: tv.space.lg, paddingBottom: tv.space.lg}]}>
            <Text style={styles.meta}>
              {book?.pinned ? '请先在已学手册中解除锁定。' : learningBlocked ?
                '此手册由你编辑。移除后可重新学习。' : '只读踩点约 6～10 步，不点赞不发消息不付费。'}
            </Text>
            <View style={styles.actions}>
              {action('手动编辑', () => openCatalogBook(app), { name: app.label })}
              {!learningBlocked ? action('在副屏自主学习', () => startLearning(app), {
                name: app.label, primary: true, disabled: learningActive,
              }) : null}
            </View>
          </View>
      </CollapsibleDrawer>
    );
  };

  return (
    <View style={styles.root}>
      <Header title={draft ? (draft.editing ? '编辑手册' : '新建手册') : '应用手册'} />
      {!draft ? (
        <View style={styles.controls}>
          <SlideSegmented options={tabs} value={tab} onChange={selectTab} accessibilityLabel="应用手册视图" />
          {tab === 'catalog' ? <>
            <TextInput
              accessibilityLabel="搜索已安装应用"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="搜索应用名、包名或能力"
              placeholderTextColor={tv.colors.textSecondary}
              style={styles.input}
              value={search}
              onChangeText={(value) => { setSearch(value); setSelectedPackage(null); }}
            />
            <SlideSegmented options={filters} value={filter} accessibilityLabel="筛选应用学习状态"
              onChange={(value) => { setFilter(value); setSelectedPackage(null); }} />
          </> : null}
        </View>
      ) : null}
      {actionError ? <Text accessibilityRole="alert" style={styles.errorNotice}>{actionError}</Text> : null}
      {learning && learning.phase !== 'completed' ? (
        <View style={[styles.card, styles.progress]}>
          {appHeader(learning.packageName, learning.appName)}
          <Text accessibilityLiveRegion="polite" style={styles.highlight}>
            {phaseLabels[learning.phase]}{learning.step > 0 ? ' · ' + learning.step + '/' + learning.maxSteps : ''}
          </Text>
          {learning.error ? <Text accessibilityRole="alert" style={styles.danger}>
            {learningErrors[learning.error] ?? '模型或后台虚拟屏出现问题，请检查连接后重试。'}
          </Text> : null}
          {learningActive ? action('停止学习', stopLearning, { danger: true, disabled: learning.phase === 'stopping' }) : null}
        </View>
      ) : null}
      {draft ? (
        <ScrollView key="editor" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            {appHeader(draft.packageName, draft.appName)}
            {fields.map(({ key, label, placeholder }) => (
              <View key={key} style={styles.field}>
                <Text style={styles.label}>{label}</Text>
                <TextInput
                  accessibilityLabel={label}
                  autoCapitalize={key === 'shortcuts' ? 'none' : undefined}
                  autoCorrect={key === 'shortcuts' ? false : undefined}
                  editable={!busy}
                  multiline
                  onChangeText={(value) => setDraft((current) => current && { ...current, [key]: value })}
                  placeholder={placeholder}
                  placeholderTextColor={tv.colors.textSecondary}
                  style={[styles.input, styles.multiline]}
                  value={draft[key]}
                />
              </View>
            ))}
            {draft.steps.map((rule, index) => <RuleEditor key={index} rule={rule} index={index} disabled={busy}
              change={(key, value) => setDraft(current => current && { ...current, steps: current.steps.map((row, i) =>
                i === index ? { ...row, [key]: value } : row) })}
              remove={() => setDraft(current => current && { ...current, steps: current.steps.filter((_, i) => i !== index) })} />)}
            {action('添加关键步骤', () => setDraft(current => current && { ...current, steps: [...current.steps, emptyRule()] }), { disabled: draft.steps.length >= 40 })}
            <View style={styles.actions}>
              {action('取消', () => { setDraft(null); setActionError(null); })}
              {action('保存手册', save, { primary: true })}
            </View>
          </View>
        </ScrollView>
      ) : tab === 'playbooks' ? (
        <ScrollView key="playbooks" contentContainerStyle={styles.content}>
          {listStatus}
          {!loadError && books?.length === 0 ? (
            <View style={styles.card}>
              <Text style={styles.meta}>暂无已学手册</Text>
              {action('查找应用并新建手册', () => selectTab('catalog'))}
            </View>
          ) : null}
          {sortedBooks.map((book) => (
            <View key={book.packageName} style={[styles.card, book.packageName === learnedPackage && styles.selected]}>
              {appHeader(book.packageName, book.appName, statusLabel(book))}
              {book.source !== 'builtin' ? <Text style={styles.meta}>{playbookSourceLabels[book.source]}</Text> : null}
              {book.appVersion ? <Text style={styles.meta}>手册记录版本 {book.appVersion}</Text> : null}
              {book.stale && book.pinned ? <Text style={styles.warning}>已过期</Text> : null}
              {book.summary ? <Text style={styles.body}>{book.summary}</Text> : null}
              {(book.steps ?? []).map(step => <View key={step.name} style={styles.field}>
                <Text style={styles.label}>{step.name}</Text>
                {ruleFields.slice(1).filter(([key]) => step[key]).map(([key, label]) =>
                  <Text key={key} style={styles.body}>{label} · {step[key]}</Text>)}
              </View>)}
              {detailFields.map(({ key, label }) => {
                const lines = book[key];
                if (key === 'shortcuts' && lines.length === 0) return null;
                return (
                  <View key={key} style={styles.field}>
                    <Text style={styles.label}>{label}</Text>
                    <Text selectable={key === 'shortcuts'} style={styles.body}>{lines.join('\n') || '暂无'}</Text>
                  </View>
                );
              })}
              <View style={styles.actions}>
                {action('编辑手册', () => editBook(book), { name: book.appName })}
                {action(book.pinned ? '解除锁定' : '锁定手册', () => togglePin(book), { name: book.appName })}
                {book.source !== 'builtin' ? action('删除手册', () => confirmDelete(book), { name: book.appName, danger: true }) : null}
              </View>
            </View>
          ))}
        </ScrollView>
      ) : (
        <FlatList
          data={filteredApps ?? []}
          keyExtractor={(app) => app.packageName}
          renderItem={renderCatalogRow}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.catalogContent}
          ListHeaderComponent={listStatus}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          ListEmptyComponent={!loading && !loadError ? (
            <Text style={styles.meta}>{query || filter !== 'all' ? '没有匹配的已安装应用' : '没有可用的已安装应用'}</Text>
          ) : null}
        />
      )}
    </View>
  );
}

function RuleEditor({ rule, index, disabled, change, remove }: { rule: AgentPlaybookRule; index: number; disabled: boolean;
  change: (key: keyof AgentPlaybookRule, value: string) => void; remove: () => void }) {
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const [expanded, setExpanded] = useState(false);
  const renderField = ([key, label]: typeof ruleFields[number]) => <View key={key} style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} style={styles.input} editable={!disabled} value={rule[key]} maxLength={130}
        autoCapitalize="none" onChangeText={value => change(key, value)} />
    </View>;
  return <View style={styles.ruleCard}>
    <View style={styles.ruleHead}>
      <View style={styles.ruleBadge}><Text style={styles.ruleBadgeText}>步骤 {index + 1}</Text></View>
      <Text accessibilityRole="header" style={styles.ruleTitle} numberOfLines={1}>{rule.name.trim() || `关键步骤 ${index + 1}`}</Text>
    </View>
    {ruleFields.slice(0, 5).map(renderField)}
    <CollapsibleDrawer title="更多核验条件" open={expanded} onToggle={() => setExpanded(!expanded)}
      accessibilityLabel={expanded ? '收起更多核验条件' : '展开更多核验条件'} style={styles.moreDrawer}>
      <View style={{paddingHorizontal: theme.space.md, gap: theme.space.sm, paddingBottom: theme.space.md}}>
        {ruleFields.slice(5).map(renderField)}
      </View>
    </CollapsibleDrawer>
    <View style={styles.actions}>
      <Pressable accessibilityRole="button" style={[styles.button, styles.dangerButton]} disabled={disabled} onPress={remove}>
        <Text style={styles.danger}>移除此步骤</Text></Pressable>
    </View>
  </View>;
}

function makeStyles({ colors, layout, radius, space, type, weight }: ReturnType<typeof useTheme>) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    controls: { paddingHorizontal: layout.screenPadding, paddingTop: space.md, gap: space.sm },
    content: { padding: layout.screenPadding, paddingBottom: space.xxxl, gap: space.md },
    catalogContent: { padding: layout.screenPadding, paddingBottom: space.xxxl },
    separator: { height: space.md },
    card: {
      backgroundColor: colors.bgRaised, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.xl, padding: space.lg, gap: space.sm,
    },
    ruleCard: {
      overflow: 'hidden',
      backgroundColor: colors.surfaceElevated, borderColor: colors.borderStrong, borderWidth: StyleSheet.hairlineWidth,
      borderRadius: radius.lg, padding: space.md, gap: space.sm,
    },
    ruleHead: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    moreDrawer: { marginHorizontal: -space.md },
    ruleBadge: {
      paddingHorizontal: 9, paddingVertical: 3, borderRadius: radius.pill, backgroundColor: colors.brandWash,
    },
    ruleBadgeText: { color: colors.brand, fontSize: type.xs, fontWeight: weight.bold },
    ruleTitle: { flex: 1, color: colors.text, fontSize: type.base, fontWeight: weight.semibold },
    dangerButton: { backgroundColor: colors.dangerWash },
    selected: { borderColor: colors.brand, borderWidth: 1.5 },
    progress: { marginHorizontal: layout.screenPadding, marginTop: space.md, borderColor: colors.brand },
    appHeader: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    appIdentity: { flex: 1 },
    badge: {
      color: colors.brand, backgroundColor: colors.brandWash, fontSize: type.xs, fontWeight: weight.semibold,
      borderRadius: radius.pill, overflow: 'hidden', paddingHorizontal: 10, paddingVertical: 4,
    },
    title: { color: colors.text, fontSize: type.lg, fontWeight: weight.semibold },
    label: { color: colors.text, fontSize: type.sm, fontWeight: weight.semibold },
    body: { color: colors.text, fontSize: type.base, lineHeight: type.base * type.lineHeight },
    meta: { color: colors.textSecondary, fontSize: type.sm },
    warning: { color: colors.warning, fontSize: type.sm, fontWeight: weight.medium },
    highlight: { color: colors.accentBright, fontSize: type.sm, fontWeight: weight.medium },
    danger: { color: colors.danger, fontSize: type.sm, fontWeight: weight.medium },
    errorNotice: { color: colors.danger, paddingHorizontal: layout.screenPadding, paddingTop: space.sm },
    field: { gap: space.xs },
    input: {
      color: colors.text, backgroundColor: colors.fillControl, borderColor: colors.border,
      borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, fontSize: type.base,
      minHeight: 44, paddingHorizontal: space.md, paddingVertical: space.sm,
    },
    multiline: { minHeight: 64, textAlignVertical: 'top' },
    actions: { ...HIG_ACTION_ROW },
    button: {
      alignSelf: 'flex-start', justifyContent: 'center', minHeight: 44, paddingHorizontal: space.md,
      backgroundColor: colors.bgCard, borderRadius: radius.md,
    },
    buttonText: { color: colors.brand, fontSize: type.sm, fontWeight: weight.semibold },
    primary: { backgroundColor: colors.brand },
    primaryText: { color: colors.onBrand, fontSize: type.sm, fontWeight: weight.semibold },
    disabled: { opacity: 0.5 },
  });
}
