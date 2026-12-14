import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { animateListEdit, useMotionPreference } from '../design/motion';
/**
 * 本机显式用户记忆：支持偏好/项目/事实分类、置顶优先级、启停开关、
 * 闲时/一键整理与 2400 字额度视图。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SectionLabel } from '../components/ui';
import { useNav } from '../nav/NavHost';
import { peopleContextClient } from '../core/peopleContext';
import {
  HIG_ACTION_ROW,
  HIG_GROUP_RADIUS,
  HIG_INSET_MARGIN,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { useTheme } from '../design/theme';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';
import {
  agentClient,
  type AgentMemoryBudget,
  type AgentMemoryEntry,
  type AgentMemoryKind,
  type AgentStorageStatus,
} from '../core/agent';
import {
  computeMemoryBudgetView,
  filterMemoryEntries,
  formatStorageNotice,
  MEMORY_KIND_LABELS,
  MEMORY_KINDS,
} from '../core/agentPersistence';

export function AgentMemoryScreen({ active = true }: { active?: boolean }) {
  const reduced = useMotionPreference();
  const mayAnimate = useRef(false);
  mayAnimate.current = active && !reduced;
  useEffect(() => () => { mayAnimate.current = false; }, []);
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [peopleCount, setPeopleCount] = useState<number | null>(null);
  const [entries, setEntries] = useState<AgentMemoryEntry[]>([]);
  const [review, setReview] = useState<import('../core/agent').MemoryReview | null>(null);
  const [budget, setBudget] = useState<AgentMemoryBudget | null>(null);
  const [storage, setStorage] = useState<AgentStorageStatus | null>(null);
  const [editing, setEditing] = useState<AgentMemoryEntry | null>(null);
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  const [kind, setKind] = useState<AgentMemoryKind>('fact');
  const [projectName, setProjectName] = useState('');
  const [scopeProject, setScopeProject] = useState<string>();
  const [pinned, setPinned] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [filterKind, setFilterKind] = useState<'all' | AgentMemoryKind>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadedSession = useRef<string | undefined>(undefined);
  const load = useCallback(async () => {
    try {
      const nextBudget = await agentClient.getMemoryBudget();
      const [nextEntries, nextStorage, nextPeople] = await Promise.all([
        agentClient.getMemory(nextBudget.sessionId),
        agentClient.storageStatus().catch(() => null),
        peopleContextClient.get().catch(() => null),
      ]);
      if (nextPeople) setPeopleCount(nextPeople.people.length);
      if (loadedSession.current !== nextBudget.sessionId) {
        setEditing(null); setKey(''); setValue(''); setKind('fact'); setScopeProject(undefined); setProjectName(''); setPinned(false); setEnabled(true); setReview(null);
      }
      loadedSession.current = nextBudget.sessionId;
      setEntries(nextEntries);
      setBudget(nextBudget);
      if (nextBudget.sessionId) setReview(await agentClient.reviewMemory(nextBudget.sessionId, 'review'));
      if (nextStorage) setStorage(nextStorage);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const tidy = async (action: string) => {
    if (!budget?.sessionId || busy) return;
    setBusy(true);
    try { await agentClient.reviewMemory(budget.sessionId, action); await load(); }
    catch (failure) { setError(String((failure as Error).message)); }
    finally { setBusy(false); }
  };

  const reset = () => {
    setScopeProject(undefined);
    setEditing(null);
    setKey('');
    setValue('');
    setKind('fact');
    setPinned(false);
    setEnabled(true);
  };

  const downgradeBlocked = Boolean(storage?.downgradeBlocked);
  const storageNotice = useMemo(() => formatStorageNotice(storage), [storage]);
  const budgetView = useMemo(
    () => computeMemoryBudgetView(entries, budget),
    [entries, budget],
  );
  const visibleEntries = useMemo(
    () => filterMemoryEntries(entries, { kind: filterKind, query: searchQuery }),
    [entries, filterKind, searchQuery],
  );

  const save = useCallback(async () => {
    if (downgradeBlocked) {
      setError('本机存储处于只读保护状态，无法修改记忆');
      return;
    }
    if (!budget?.sessionId) return;
    if (!key.trim() || !value.trim()) {
      setError('名称和内容都不能为空');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await agentClient.saveMemoryEntry(
        editing?.id ?? null,
        key.trim(),
        value.trim(),
        kind,
        pinned,
        enabled,
        scopeProject ? 'project' : 'global', scopeProject, budget.sessionId,
      );
      reset();
      await load();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [budget?.sessionId, downgradeBlocked, editing, enabled, key, kind, load, pinned, scopeProject, value]);

  const toggleFlag = useCallback(
    async (entry: AgentMemoryEntry, field: 'pinned' | 'enabled') => {
      if (busy || downgradeBlocked || !budget?.sessionId) return;
      setBusy(true);
      setError(null);
      try {
        const nextPinned = field === 'pinned' ? !entry.pinned : Boolean(entry.pinned);
        const nextEnabled = field === 'enabled' ? entry.enabled === false : entry.enabled !== false;
        await agentClient.saveMemoryEntry(
          entry.id,
          entry.key,
          entry.value,
          entry.kind ?? 'fact',
          nextPinned,
          nextEnabled, undefined, undefined, budget.sessionId,
        );
        await load();
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [budget?.sessionId, busy, downgradeBlocked, load],
  );

  const remove = useCallback((entry: AgentMemoryEntry) => {
    if (downgradeBlocked || !budget?.sessionId) return;
    showDialog('删除这条记忆？', `${entry.key} 只保存在本机。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setBusy(true);
            try {
              await agentClient.deleteMemory(entry.id, budget.sessionId);
              animateListEdit(!mayAnimate.current);
              setEntries(current => current.filter(item => item.id !== entry.id));
              if (editing?.id === entry.id) reset();
              await load();
            } catch (failure) {
              setError(String((failure as Error)?.message ?? failure));
            } finally {
              setBusy(false);
            }
          })();
        },
      },
    ]);
  }, [budget?.sessionId, showDialog, downgradeBlocked, editing?.id, load]);

  return (
    <View style={styles.root}>
      <Header title="记忆" />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.groupedNavCard}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="打开常聊对象"
            feedback="row"
            onPress={() => nav.push('PeopleContext')}
            style={styles.groupedNavRow}
          >
            <View style={styles.groupedNavIcon}>
              <Text style={styles.groupedNavIconText} accessible={false}>◎</Text>
            </View>
            <Text style={styles.groupedNavTitle} numberOfLines={1}>常聊对象</Text>
            <Text style={styles.groupedNavValue}>
              {peopleCount === null ? '' : peopleCount > 0 ? `${peopleCount} 人` : '未添加'}
            </Text>
            <Text style={styles.groupedNavChevron} accessible={false}>›</Text>
          </Pressable>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>当前项目{budget?.project ? ` · ${budget.project}` : ''}</Text>
          {budget?.project ? (
            <Text style={styles.hint}>切换对话可进入其他项目。</Text>
          ) : (
            <>
              <Text style={styles.hint}>同名项目共享限定记忆。</Text>
              <TextInput
                accessibilityLabel="项目名称"
                placeholder="项目名称"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={80}
                style={styles.input}
                value={projectName}
                onChangeText={setProjectName}
              />
              <View style={styles.actions}>
                <Pressable
                  style={[styles.secondaryBtn, (busy || downgradeBlocked || !projectName.trim() || !budget?.sessionId) ? styles.muted : null]}
                  accessibilityRole="button"
                  accessibilityLabel="绑定项目"
                  disabled={busy || downgradeBlocked || !projectName.trim() || !budget?.sessionId}
                  onPress={async () => {
                    if (!budget?.sessionId) return;
                    setBusy(true);
                    try {
                      await agentClient.bindMemoryProject(budget.sessionId, projectName.trim());
                      await load();
                    } catch (e) {
                      setError(String(e));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  <Text style={styles.secondaryText}>绑定项目</Text>
                </Pressable>
              </View>
            </>
          )}
        </View>

        {review ? (
          <View style={styles.card}>
            <Text style={styles.cardTitle}>记忆整理</Text>
            <Text style={styles.hint}>
              {review.pending.length ? review.pending.join('\n') : '当前没有待整理条目'}
            </Text>
            {review.last.length > 0 ? (
              <Text style={styles.budgetHint}>上次变更{'\n'}{review.last.join('\n')}</Text>
            ) : null}
            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={review.idle ? '关闭闲时整理' : '开启闲时整理'}
                disabled={busy || downgradeBlocked}
                onPress={() => void tidy(review.idle ? 'disable' : 'enable')}
                style={[styles.secondaryBtn, busy || downgradeBlocked ? styles.muted : null]}
              >
                <Text style={styles.secondaryText}>
                  {review.idle ? '关闭闲时整理' : '开启闲时整理'}
                </Text>
              </Pressable>
              {review.canUndo ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="恢复快照"
                  disabled={busy || downgradeBlocked}
                  onPress={() => void tidy('undo')}
                  style={[styles.secondaryBtn, busy || downgradeBlocked ? styles.muted : null]}
                >
                  <Text style={styles.secondaryText}>恢复快照</Text>
                </Pressable>
              ) : null}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="一键整理"
                disabled={busy || downgradeBlocked}
                onPress={() => void tidy('tidy')}
                style={[styles.primaryBtn, busy || downgradeBlocked ? styles.muted : null]}
              >
                <Text style={styles.primaryText}>一键整理</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {storageNotice ? (
          <View
            style={[
              styles.card,
              storageNotice.tone === 'danger' ? styles.dangerBorder : styles.warningBorder,
            ]}
          >
            <Text style={styles.storageTitle}>{storageNotice.title}</Text>
            <Text style={styles.hint}>{storageNotice.body}</Text>
          </View>
        ) : null}

        <View style={styles.budgetCard}>
          <View style={styles.budgetHeader}>
            <Text style={styles.budgetLine}>
              已用额度 {budgetView.usedChars} / {budgetView.maxChars} 字
            </Text>
            {budgetView.overBudget ? (
              <Text style={styles.budgetWarn}>{budgetView.truncatedCount} 条超出额度</Text>
            ) : null}
          </View>
          <View style={styles.budgetTrack}>
            <View
              style={[
                styles.budgetFill,
                { width: `${Math.round(budgetView.ratio * 100)}%` },
                budgetView.overBudget ? styles.budgetFillWarn : null,
              ]}
            />
          </View>
        </View>

        <View style={styles.card}>
          <Text style={styles.cardTitle}>{editing ? '编辑记忆' : '新增记忆'}</Text>
          <View style={styles.chipRow}>
            {MEMORY_KINDS.map((option) => {
              const selected = kind === option;
              return (
                <Pressable
                  key={option}
                  onPress={() => setKind(option)}
                  accessibilityRole="button"
                  accessibilityLabel={`分类 ${MEMORY_KIND_LABELS[option]}`}
                  style={[styles.chip, selected ? styles.chipSelected : null]}
                >
                  <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                    {MEMORY_KIND_LABELS[option]}
                  </Text>
                </Pressable>
              );
            })}
            <Pressable
              onPress={() => setPinned((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel={pinned ? '取消置顶优先' : '设为置顶优先'}
              style={[styles.chip, pinned ? styles.chipPinned : null]}
            >
              <Text style={[styles.chipText, pinned ? styles.chipTextPinned : null]}>
                {pinned ? '★ 已置顶' : '☆ 置顶'}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setEnabled((prev) => !prev)}
              accessibilityRole="button"
              accessibilityLabel={enabled ? '停用此条记忆' : '启用此条记忆'}
              style={[styles.chip, enabled ? styles.chipSelected : null]}
            >
              <Text style={[styles.chipText, enabled ? styles.chipTextSelected : null]}>
                {enabled ? '已启用' : '已停用'}
              </Text>
            </Pressable>
          </View>
          <View style={styles.chipRow}>
            {([['全局使用', undefined], ['仅本项目', budget?.project]] as const).map(([label, project]) => {
              const disabled = label === '仅本项目' && !project;
              const selected = !disabled && project === scopeProject;
              return (
                <Pressable
                  key={label}
                  accessibilityRole="button"
                  accessibilityLabel={label}
                  accessibilityState={{ selected, disabled }}
                  disabled={disabled}
                  onPress={() => setScopeProject(project)}
                  style={[styles.chip, selected ? styles.chipSelected : null, disabled ? styles.muted : null]}
                >
                  <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          {!!scopeProject && <Text style={styles.hint}>范围 · {scopeProject}</Text>}
          <TextInput
            style={styles.input}
            value={key}
            onChangeText={setKey}
            placeholder="名称，例如：回复语言"
            placeholderTextColor={tv.colors.textFaint}
            maxLength={80}
            accessibilityLabel="记忆名称"
          />
          <TextInput
            style={[styles.input, styles.valueInput]}
            value={value}
            onChangeText={setValue}
            placeholder="内容，例如：用中文回答，代码保持英文"
            placeholderTextColor={tv.colors.textFaint}
            maxLength={2000}
            multiline
            accessibilityLabel="记忆内容"
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <View style={styles.actions}>
            {editing ? (
              <Pressable onPress={reset} accessibilityRole="button" accessibilityLabel="取消编辑" style={styles.secondaryBtn}>
                <Text style={styles.secondaryText}>取消编辑</Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => void save()}
              disabled={busy || downgradeBlocked}
              accessibilityRole="button"
              accessibilityLabel={editing ? '保存记忆修改' : '保存记忆'}
              style={[styles.primaryBtn, busy || downgradeBlocked ? styles.muted : null]}
            >
              <Text style={styles.primaryText}>
                {busy ? '保存中…' : editing ? '保存修改' : '保存记忆'}
              </Text>
            </Pressable>
          </View>
        </View>

        <SectionLabel text="已保存" right={`${visibleEntries.length}/${entries.length}`} />
        <View style={styles.filterWrap}>
          <View style={styles.chipRow}>
            {(['all', ...MEMORY_KINDS] as const).map((option) => {
              const selected = filterKind === option;
              const text = option === 'all' ? '全部' : MEMORY_KIND_LABELS[option];
              return (
                <Pressable
                  key={option}
                  onPress={() => { if (!selected) { setFilterKind(option); } }}
                  accessibilityRole="button"
                  accessibilityLabel={`筛选 ${text}`}
                  style={[styles.chip, selected ? styles.chipSelected : null]}
                >
                  <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                    {text}
                  </Text>
                </Pressable>
              );
            })}
          </View>
          <TextInput
            style={[styles.input, styles.searchInput]}
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="搜索名称或内容…"
            placeholderTextColor={tv.colors.textFaint}
            accessibilityLabel="搜索记忆"
          />
        </View>

        <View style={styles.card}>
          {visibleEntries.length === 0 ? (
            <Text style={styles.hint}>
              {entries.length === 0 ? '还没有记忆。' : '没有匹配的记忆。'}
            </Text>
          ) : visibleEntries.map((entry, idx) => {
            const status = budgetView.statusOf(entry.id);
            const entryKind = entry.kind ?? 'fact';
            const statusLabel =
              entry.scope === 'project' && entry.project !== budget?.project
                ? '其他项目'
                : status === 'disabled'
                  ? '已停用'
                  : status === 'truncated'
                    ? '超出额度'
                    : '生效中';
            return (
              <View key={entry.id} style={[styles.row, idx === 0 ? styles.rowFirst : null]}>
                <Pressable
                  onPress={() => {
                    setEditing(entry);
                    setScopeProject(entry.scope === 'project' ? entry.project : undefined);
                    setKey(entry.key);
                    setValue(entry.value);
                    setKind(entryKind);
                    setPinned(Boolean(entry.pinned));
                    setEnabled(entry.enabled !== false);
                  }}
                  accessibilityRole="button"
                  accessibilityLabel={`编辑记忆 ${entry.key}`}
                  style={styles.entryBody}
                >
                  <View style={styles.badgeRow}>
                    <View style={[styles.tag, styles.chipSelected]}>
                      <Text style={styles.tagText}>
                        {entry.scope === 'project' ? `仅项目 · ${entry.project}` : '全局'}
                      </Text>
                    </View>
                    <View style={styles.tag}>
                      <Text style={styles.tagText}>{MEMORY_KIND_LABELS[entryKind]}</Text>
                    </View>
                    {entry.pinned ? (
                      <View style={[styles.tag, styles.tagPin]}>
                        <Text style={styles.tagPinText}>置顶</Text>
                      </View>
                    ) : null}
                    <View
                      style={[
                        styles.tag,
                        status === 'included'
                          ? styles.tagOk
                          : status === 'truncated'
                            ? styles.tagWarn
                            : styles.tagMuted,
                      ]}
                    >
                      <Text
                        style={[
                          styles.tagText,
                          status === 'included'
                            ? styles.tagOkText
                            : status === 'truncated'
                              ? styles.tagWarnText
                              : null,
                        ]}
                      >
                        {statusLabel}
                      </Text>
                    </View>
                  </View>
                  <Text style={styles.entryKey}>{entry.key}</Text>
                  <Text style={styles.entryValue} numberOfLines={4}>{entry.value}</Text>
                </Pressable>
                <View style={styles.rowActions}>
                  <Pressable
                    onPress={() => void toggleFlag(entry, 'pinned')}
                    disabled={busy || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={entry.pinned ? `取消置顶 ${entry.key}` : `置顶 ${entry.key}`}
                    style={styles.smallBtn}
                  >
                    <Text style={styles.smallBtnText}>{entry.pinned ? '取消置顶' : '置顶'}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void toggleFlag(entry, 'enabled')}
                    disabled={busy || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={entry.enabled === false ? `启用 ${entry.key}` : `停用 ${entry.key}`}
                    style={styles.smallBtn}
                  >
                    <Text style={styles.smallBtnText}>
                      {entry.enabled === false ? '启用' : '停用'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => remove(entry)}
                    disabled={busy || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={`删除记忆 ${entry.key}`}
                    style={styles.deleteBtn}
                  >
                    <Text style={styles.deleteText}>删除</Text>
                  </Pressable>
                </View>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const innerBtnRadius = higConcentricRadius(HIG_GROUP_RADIUS, 4);
  const innerInputRadius = higConcentricRadius(HIG_GROUP_RADIUS, 6);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    groupedNavCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    groupedNavRow: {
      minHeight: 50,
      paddingHorizontal: HIG_ROW_PADDING_H,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
    },
    groupedNavIcon: {
      width: 28,
      height: 28,
      borderRadius: 7,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    groupedNavIconText: {
      color: C.brand,
      fontSize: 14,
      fontWeight: '600',
    },
    groupedNavTitle: {
      flex: 1,
      color: C.text,
      fontSize: HIG_ROW_TITLE_SIZE,
      fontWeight: '500',
    },
    groupedNavValue: {
      color: C.textTertiary,
      fontSize: tv.type.sm,
      fontVariant: ['tabular-nums'],
    },
    groupedNavChevron: {
      color: C.textFaint,
      fontSize: 18,
    },
    card: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      padding: HIG_ROW_PADDING_H,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    budgetCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 14,
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    warningBorder: { borderColor: C.warning },
    dangerBorder: { borderColor: C.danger },
    storageTitle: { color: C.text, fontSize: HIG_ROW_TITLE_SIZE, fontWeight: '600', marginBottom: 4 },
    cardTitle: { color: C.text, fontSize: HIG_ROW_TITLE_SIZE, fontWeight: '600' },
    budgetHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    budgetLine: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    budgetWarn: {
      color: C.warning,
      fontSize: tv.type.xs,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
    },
    budgetTrack: {
      height: 5,
      borderRadius: 2.5,
      backgroundColor: C.fillControl,
      overflow: 'hidden',
      marginTop: tv.space.sm,
    },
    budgetFill: { height: '100%', backgroundColor: C.brand },
    budgetFillWarn: { backgroundColor: C.warning },
    budgetHint: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      marginTop: 6,
      lineHeight: 18,
      fontVariant: ['tabular-nums'],
    },
    filterWrap: { marginHorizontal: HIG_INSET_MARGIN },
    chipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: tv.space.sm },
    chip: {
      ...capsuleContainerStyle({ height: 30, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    chipSelected: { backgroundColor: C.brandWash },
    chipPinned: { backgroundColor: C.warningWash },
    chipText: { ...capsuleTextStyle(tv.type.xs), color: C.textSecondary },
    chipTextSelected: { color: C.brand, fontWeight: '600' },
    chipTextPinned: { color: C.warning, fontWeight: '600' },
    input: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: innerInputRadius,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: 10,
      marginTop: tv.space.sm,
    },
    searchInput: { marginTop: tv.space.sm },
    valueInput: { minHeight: 90, textAlignVertical: 'top' },
    error: { color: C.danger, fontSize: tv.type.xs, marginTop: tv.space.sm },
    actions: { ...HIG_ACTION_ROW, marginTop: tv.space.md },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 18,
      borderRadius: innerBtnRadius,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: innerBtnRadius,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    muted: { opacity: 0.55 },
    hint: { color: C.textTertiary, fontSize: tv.type.sm - 0.5, lineHeight: 19, marginTop: 4 },
    row: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      paddingTop: tv.space.sm + 2,
      marginTop: tv.space.sm + 2,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    rowFirst: { paddingTop: 0, marginTop: 0, borderTopWidth: 0 },
    entryBody: { flex: 1 },
    badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 4 },
    tag: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: tv.radius.xs,
      backgroundColor: C.fillControl,
    },
    tagPin: { backgroundColor: C.warningWash },
    tagPinText: { color: C.warning, fontSize: tv.type.micro, fontWeight: '600' },
    tagOk: { backgroundColor: C.successWash },
    tagOkText: { color: C.success, fontWeight: '600' },
    tagWarn: { backgroundColor: C.warningWash },
    tagWarnText: { color: C.warning, fontWeight: '600' },
    tagMuted: { opacity: 0.7 },
    tagText: { color: C.textSecondary, fontSize: tv.type.micro },
    entryKey: { color: C.text, fontSize: tv.type.base, fontWeight: '600' },
    entryValue: { color: C.textSecondary, fontSize: tv.type.sm, lineHeight: 20, marginTop: 3 },
    rowActions: { alignItems: 'flex-end', gap: 4, marginLeft: tv.space.sm },
    smallBtn: {
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    smallBtnText: { ...capsuleTextStyle(tv.type.xs), color: C.accentBright, fontWeight: '500' },
    deleteBtn: {
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.dangerWash,
    },
    deleteText: { ...capsuleTextStyle(tv.type.xs), color: C.danger },
  });
}
