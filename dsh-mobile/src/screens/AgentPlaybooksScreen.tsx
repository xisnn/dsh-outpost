import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { agentClient, type AgentAppCatalogRow, type AgentAppPlaybook } from '../core/agent';
import { useTheme } from '../design/theme';

type Tab = 'playbooks' | 'catalog';
const tabs: SegmentOption<Tab>[] = [
  { value: 'playbooks', label: '已学手册' },
  { value: 'catalog', label: '应用能力地图' },
];
const playbookSourceLabels = { auto: '自动沉淀', user: '手动编辑' };
const catalogSourceLabels = { builtin: '系统内置', learned: playbookSourceLabels.auto, user: playbookSourceLabels.user };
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
type Draft = Record<Field, string> & {
  packageName: string;
  appName: string;
  editing: boolean;
};

function makeDraft(book: AgentAppPlaybook): Draft {
  return {
    packageName: book.packageName,
    appName: book.appName,
    editing: true,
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
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [tab, setTab] = useState<Tab>('playbooks');
  const [books, setBooks] = useState<AgentAppPlaybook[] | null>(null);
  const [catalog, setCatalog] = useState<{ query: string | null; revision: number; rows: AgentAppCatalogRow[] } | null>(null);
  const [search, setSearch] = useState('');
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

  const sortedBooks = useMemo(() => [...(books ?? [])].sort((first, second) =>
    Number(second.pinned) - Number(first.pinned) || second.updatedAt - first.updatedAt,
  ), [books]);
  const byPackage = useMemo(() => new Map(sortedBooks.map((book) => [book.packageName, book])), [sortedBooks]);
  const refresh = () => setRevision((previous) => previous + 1);

  const selectTab = (next: Tab) => {
    setActionError(null);
    setTab(next);
  };

  const mutate = async <T,>(operation: () => Promise<T>, apply: (value: T) => void) => {
    if (saving.current || !mounted.current) return;
    saving.current = true;
    setBusy(true);
    setActionError(null);
    try {
      const result = await operation();
      if (mounted.current) {
        apply(result);
        refresh();
      }
    } catch (failure) {
      if (mounted.current) setActionError(errorMessage(failure));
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
        summary: '', entryHints: '', pitfalls: '', shortcuts: '', keywords: '',
      });
    }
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
    Alert.alert('删除应用手册？', book.appName, [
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

  const action = (label: string, onPress: () => void, options?: { name?: string; danger?: boolean }) => (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={options?.name ? `${label} ${options.name}` : label}
      disabled={busy}
      onPress={onPress}
      style={[styles.button, busy && styles.disabled]}
    >
      <Text style={options?.danger ? styles.danger : styles.buttonText}>{label}</Text>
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

  const renderCatalogRow = ({ item: app }: { item: AgentAppCatalogRow }) => (
    <View style={styles.card}>
      <Text style={styles.title}>{app.label}</Text>
      <Text selectable style={styles.meta}>{app.packageName}</Text>
      <Text style={styles.meta}>
        {[app.category, app.source ? catalogSourceLabels[app.source] : '本机应用'].filter(Boolean).join(' · ')}
      </Text>
      <Text style={styles.body}>{app.summary}</Text>
      {app.keywords.length > 0 ? <Text style={styles.meta}>{app.keywords.join(' · ')}</Text> : null}
      {app.paymentRestricted ? (
        <Text style={styles.warning}>支付限制 · 无法创建手册</Text>
      ) : action(byPackage.has(app.packageName) ? '编辑手册' : app.hasPlaybook ? '查看手册' : '新建手册',
        () => openCatalogBook(app), { name: app.label })}
    </View>
  );

  return (
    <View style={styles.root}>
      <Header title={draft ? (draft.editing ? '编辑手册' : '新建手册') : '应用手册'} />
      {!draft ? (
        <View style={styles.controls}>
          <SlideSegmented options={tabs} value={tab} onChange={selectTab} accessibilityLabel="应用手册视图" />
          {tab === 'catalog' ? (
            <TextInput
              accessibilityLabel="搜索已安装应用"
              autoCapitalize="none"
              autoCorrect={false}
              placeholder="搜索应用名、包名或能力"
              placeholderTextColor={tv.colors.textSecondary}
              style={styles.input}
              value={search}
              onChangeText={setSearch}
            />
          ) : null}
        </View>
      ) : null}
      {actionError ? <Text accessibilityRole="alert" style={styles.errorNotice}>{actionError}</Text> : null}
      {draft ? (
        <ScrollView key="editor" contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <Text style={styles.title}>{draft.appName}</Text>
            <Text selectable style={styles.meta}>{draft.packageName}</Text>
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
            <View style={styles.actions}>
              {action('保存手册', save)}
              {action('取消', () => { setDraft(null); setActionError(null); })}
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
            <View key={book.packageName} style={styles.card}>
              <Text style={styles.title}>{book.appName}</Text>
              <Text selectable style={styles.meta}>{book.packageName}</Text>
              <Text style={book.pinned ? styles.highlight : styles.meta}>
                {playbookSourceLabels[book.source]} · {book.pinned ? '已锁定' : '未锁定'}
              </Text>
              {book.appVersion ? <Text style={styles.meta}>手册记录版本 {book.appVersion}</Text> : null}
              {book.stale ? <Text style={[styles.warning, styles.staleBadge]}>可能已过期</Text> : null}
              {book.summary ? <Text style={styles.body}>{book.summary}</Text> : null}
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
                {action('删除手册', () => confirmDelete(book), { name: book.appName, danger: true })}
              </View>
            </View>
          ))}
        </ScrollView>
      ) : (
        <FlatList
          data={visibleApps}
          keyExtractor={(app) => app.packageName}
          renderItem={renderCatalogRow}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.catalogContent}
          ListHeaderComponent={listStatus}
          ItemSeparatorComponent={() => <View style={styles.separator} />}
          ListEmptyComponent={!loading && !loadError ? (
            <Text style={styles.meta}>{query ? '没有匹配的已安装应用' : '没有可用的已安装应用'}</Text>
          ) : null}
        />
      )}
    </View>
  );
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
      borderRadius: radius.lg, padding: space.lg, gap: space.sm,
    },
    title: { color: colors.text, fontSize: type.lg, fontWeight: weight.semibold },
    label: { color: colors.text, fontSize: type.sm, fontWeight: weight.semibold },
    body: { color: colors.text, fontSize: type.base, lineHeight: type.base * type.lineHeight },
    meta: { color: colors.textSecondary, fontSize: type.sm },
    warning: { color: colors.warning, fontSize: type.sm, fontWeight: weight.medium },
    staleBadge: {
      alignSelf: 'flex-start', backgroundColor: colors.warningWash, borderRadius: radius.sm,
      paddingHorizontal: space.sm, paddingVertical: space.xs,
    },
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
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
    button: {
      alignSelf: 'flex-start', justifyContent: 'center', minHeight: 44, paddingHorizontal: space.md,
      backgroundColor: colors.bgCard, borderRadius: radius.md,
    },
    buttonText: { color: colors.accentBright, fontSize: type.sm, fontWeight: weight.semibold },
    disabled: { opacity: 0.5 },
  });
}
