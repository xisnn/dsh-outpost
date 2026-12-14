/**
 * 常聊对象（People Context）管理页：按人严格隔离的关系、口吻备注与近期前情要点。
 * 遵循苹果 HIG 规范：单行顶栏、Inset Grouped 分组卡、左缩进分割线、主钮右对齐、主题化 Switch、0 闪烁。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OpticalCapsule } from '../components/OpticalCapsule';
import { useDialog } from '../components/RureaDialog';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { SectionLabel } from '../components/ui';
import {
  filterPeopleContext,
  parseAliasesInput,
  peopleContextClient,
  RELATIONSHIP_PRESETS,
  validatePersonDraft,
  type PeopleContextState,
  type PersonContextRecord,
} from '../core/peopleContext';
import {
  HIG_ACTION_ROW,
  HIG_GROUP_RADIUS,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { animateListEdit, useMotionPreference } from '../design/motion';
import { switchColors } from '../design/switchColors';
import { useTheme } from '../design/theme';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';

export function PeopleContextScreen({ active = true }: { active?: boolean }) {
  const reduced = useMotionPreference();
  const mayAnimate = useRef(false);
  mayAnimate.current = active && !reduced;
  useEffect(() => () => { mayAnimate.current = false; }, []);

  const tv = useTheme();
  const showDialog = useDialog();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const [state, setState] = useState<PeopleContextState>({
    autoRecordFacts: true,
    selfStyleProfile: '',
    presets: [...RELATIONSHIP_PRESETS],
    maxRecentFacts: 6,
    people: [],
  });
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [displayName, setDisplayName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [customRelationshipMode, setCustomRelationshipMode] = useState(false);
  const [toneNote, setToneNote] = useState('');
  const [styleEditorOpen, setStyleEditorOpen] = useState(false);
  const [styleDraft, setStyleDraft] = useState('');
  const [aliasesText, setAliasesText] = useState('');
  const [searchQuery, setSearchQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const next = await peopleContextClient.get();
      setState(next);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const resetForm = useCallback(() => {
    setEditingId(null);
    setDisplayName('');
    setRelationship('');
    setCustomRelationshipMode(false);
    setToneNote('');
    setAliasesText('');
    setError(null);
  }, []);

  const openStyleEditor = useCallback(() => {
    setStyleDraft(state.selfStyleProfile);
    setStyleEditorOpen((open) => !open);
    setError(null);
  }, [state.selfStyleProfile]);

  const saveSelfStyle = useCallback(async (profile: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const next = await peopleContextClient.setSelfStyleProfile(profile);
      setState(next);
      setStyleDraft(next.selfStyleProfile);
      setStyleEditorOpen(false);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [busy]);

  const openCreate = useCallback(() => {
    if (editorOpen && !editingId) {
      setEditorOpen(false);
      resetForm();
      return;
    }
    resetForm();
    setEditorOpen(true);
  }, [editingId, editorOpen, resetForm]);

  const openEdit = useCallback(
    (person: PersonContextRecord) => {
      setEditingId(person.id);
      setDisplayName(person.displayName);
      setRelationship(person.relationship);
      setCustomRelationshipMode(
        Boolean(person.relationship) && !state.presets.includes(person.relationship),
      );
      setToneNote(person.toneNote);
      setAliasesText(person.aliases.join('，'));
      setError(null);
      setEditorOpen(true);
    },
    [state.presets],
  );

  const savePerson = useCallback(async () => {
    const validation = validatePersonDraft({
      id: editingId,
      displayName,
      relationship,
      toneNote,
    });
    if (validation) {
      setError(validation);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await peopleContextClient.savePerson({
        id: editingId,
        displayName: displayName.trim(),
        relationship: relationship.trim(),
        toneNote: toneNote.trim(),
        aliases: parseAliasesInput(aliasesText),
      });
      animateListEdit(!mayAnimate.current);
      setState(next);
      resetForm();
      setEditorOpen(false);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setBusy(false);
    }
  }, [aliasesText, displayName, editingId, relationship, resetForm, toneNote]);

  const toggleAutoRecord = useCallback(
    async (value: boolean) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const next = await peopleContextClient.setAutoRecord(value);
        setState(next);
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const confirmDeletePerson = useCallback(
    (person: PersonContextRecord) => {
      if (busy) return;
      showDialog(
        `删除「${person.displayName}」？`,
        '将清空此对象的关系标签、口吻备注和全部近期前情要点，不影响其他对象。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setBusy(true);
                try {
                  const next = await peopleContextClient.deletePerson(person.id);
                  animateListEdit(!mayAnimate.current);
                  setState(next);
                  if (editingId === person.id) {
                    resetForm();
                    setEditorOpen(false);
                  }
                } catch (failure) {
                  setError(String((failure as Error)?.message ?? failure));
                } finally {
                  setBusy(false);
                }
              })();
            },
          },
        ],
      );
    },
    [busy, editingId, resetForm, showDialog],
  );

  const removeFact = useCallback(
    async (personId: string, index: number) => {
      if (busy) return;
      setBusy(true);
      setError(null);
      try {
        const next = await peopleContextClient.deleteFact(personId, index);
        animateListEdit(!mayAnimate.current);
        setState(next);
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [busy],
  );

  const confirmClearFacts = useCallback(
    (person: PersonContextRecord) => {
      if (busy || person.recentFacts.length === 0) return;
      showDialog(
        `清空「${person.displayName}」的前情要点？`,
        '会保留关系标签与口吻备注，仅清除已记录的近期前情。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '清空前情',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setBusy(true);
                try {
                  const next = await peopleContextClient.clearFacts(person.id);
                  animateListEdit(!mayAnimate.current);
                  setState(next);
                } catch (failure) {
                  setError(String((failure as Error)?.message ?? failure));
                } finally {
                  setBusy(false);
                }
              })();
            },
          },
        ],
      );
    },
    [busy, showDialog],
  );

  const visiblePeople = useMemo(
    () => filterPeopleContext(state.people, searchQuery),
    [searchQuery, state.people],
  );

  const presets = state.presets.length > 0 ? state.presets : [...RELATIONSHIP_PRESETS];
  const styleSummary = state.selfStyleProfile || (state.autoRecordFacts
    ? '使用「帮我拟回复」时会自动从你的真实回复里安静学习，无需手动填表。'
    : '尚未形成回话画像。开启下方自动学习后，会从你的真实回复里安静学习，也可以手动填写。');

  return (
    <View style={styles.root}>
      <Header
        title="常聊对象"
        right={
          <OpticalCapsule
            label={editorOpen ? '收起' : '添加'}
            height={34}
            onPress={openCreate}
            accessibilityLabel={editorOpen ? '收起对象表单' : '添加常聊对象'}
            hitSlop={{ top: 5, bottom: 5, left: 4, right: 4 }}
            style={editorOpen ? styles.headerCapsuleNeutral : styles.headerCapsuleTinted}
            textStyle={editorOpen ? styles.headerCapsuleNeutralText : styles.headerCapsuleTintedText}
          />
        }
      />

      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <SectionLabel text="我的回话风格" />
        <View style={styles.groupedCard}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={styleEditorOpen ? '收起我的回话风格' : '查看或编辑我的回话风格'}
            onPress={openStyleEditor}
            feedback="row"
            disabled={busy}
            style={styles.styleSummaryRow}
          >
            <View style={styles.styleSummaryText}>
              <Text style={state.selfStyleProfile ? styles.styleProfile : styles.styleEmpty}>
                {styleSummary}
              </Text>
              <Text style={styles.styleActionHint}>{styleEditorOpen ? '收起' : '查看与编辑'} ›</Text>
            </View>
          </Pressable>
          {styleEditorOpen ? (
            <View style={styles.styleEditor}>
              <View style={styles.rowDivider} />
              <TextInput
                style={[styles.input, styles.multilineInput]}
                value={styleDraft}
                onChangeText={setStyleDraft}
                placeholder="例如：句子简短，少用感叹号，熟人间自然随意，工作沟通清晰直接。"
                placeholderTextColor={tv.colors.textFaint}
                multiline
                maxLength={400}
                editable={!busy}
                accessibilityLabel="我的回话风格内容"
              />
              <View style={styles.styleEditorFooter}>
                <Text style={styles.styleLength}>{styleDraft.length}/400</Text>
                <View style={styles.styleEditorActions}>
                  {state.selfStyleProfile ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="清空我的回话风格"
                      disabled={busy}
                      onPress={() => void saveSelfStyle('')}
                      feedback="button"
                      style={styles.styleClearButton}
                    >
                      <Text style={styles.styleClearText}>清空</Text>
                    </Pressable>
                  ) : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="保存我的回话风格"
                    disabled={busy}
                    onPress={() => void saveSelfStyle(styleDraft)}
                    feedback="button"
                    style={styles.styleSaveButton}
                  >
                    <Text style={styles.styleSaveText}>保存</Text>
                  </Pressable>
                </View>
              </View>
            </View>
          ) : null}
        </View>

        <View style={styles.groupedCard}>
          <View style={styles.switchRow}>
            <Text style={styles.switchTitle}>拟回复后自动记录前情</Text>
            <Switch
              testID="people-auto-record-switch"
              accessibilityLabel="拟回复后自动记录前情"
              value={state.autoRecordFacts}
              disabled={busy}
              onValueChange={(value) => void toggleAutoRecord(value)}
              {...switchColors(tv.colors, state.autoRecordFacts)}
            />
          </View>
        </View>
        <Text style={styles.groupFootnote}>
          按人严格隔离，仅在给对应对象拟回复时读取；密码、验证码、银行卡与金额等敏感信息绝不落盘。
        </Text>

        {editorOpen ? (
          <View style={styles.formCard}>
            <Text style={styles.formTitle}>{editingId ? '编辑常聊对象' : '新增常聊对象'}</Text>
            <TextInput
              style={styles.input}
              value={displayName}
              onChangeText={setDisplayName}
              placeholder="名称或备注名，例如：张哥、妈妈"
              placeholderTextColor={tv.colors.textFaint}
              maxLength={40}
              accessibilityLabel="对象名称"
            />

            <Text style={styles.fieldLabel}>关系标签</Text>
            <View style={styles.chipRow}>
              {presets.map((preset) => {
                const selected = !customRelationshipMode && relationship === preset;
                return (
                  <Pressable
                    key={preset}
                    accessibilityRole="button"
                    accessibilityLabel={`关系 ${preset}`}
                    accessibilityState={{ selected }}
                    onPress={() => {
                      setCustomRelationshipMode(false);
                      setRelationship(selected ? '' : preset);
                    }}
                    style={[styles.chip, selected ? styles.chipSelected : null]}
                  >
                    <Text style={[styles.chipText, selected ? styles.chipTextSelected : null]}>
                      {preset}
                    </Text>
                  </Pressable>
                );
              })}
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="自定义关系"
                accessibilityState={{ selected: customRelationshipMode }}
                onPress={() => {
                  setCustomRelationshipMode(true);
                  if (presets.includes(relationship)) setRelationship('');
                }}
                style={[styles.chip, customRelationshipMode ? styles.chipSelected : null]}
              >
                <Text style={[styles.chipText, customRelationshipMode ? styles.chipTextSelected : null]}>
                  自定义
                </Text>
              </Pressable>
            </View>

            {customRelationshipMode ? (
              <TextInput
                style={styles.input}
                value={relationship}
                onChangeText={setRelationship}
                placeholder="输入自定义关系，例如：导师、物业、房东"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={24}
                accessibilityLabel="自定义关系名称"
              />
            ) : null}

            <TextInput
              style={[styles.input, styles.multilineInput]}
              value={toneNote}
              onChangeText={setToneNote}
              placeholder="口吻偏好与禁忌，例如：简短干脆、先说结论，不发过多表情"
              placeholderTextColor={tv.colors.textFaint}
              maxLength={240}
              multiline
              accessibilityLabel="口吻偏好与禁忌"
            />

            <TextInput
              style={styles.input}
              value={aliasesText}
              onChangeText={setAliasesText}
              placeholder="常用别名（选填，逗号分隔）"
              placeholderTextColor={tv.colors.textFaint}
              maxLength={120}
              accessibilityLabel="对象别名"
            />

            {error ? <Text style={styles.error}>{error}</Text> : null}

            <View style={styles.actions}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消编辑对象"
                onPress={() => {
                  resetForm();
                  setEditorOpen(false);
                }}
                style={styles.secondaryBtn}
              >
                <Text style={styles.secondaryText}>取消</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={editingId ? '保存对象修改' : '保存常聊对象'}
                disabled={busy}
                onPress={() => void savePerson()}
                style={[styles.primaryBtn, busy ? styles.muted : null]}
              >
                <Text style={styles.primaryText}>
                  {busy ? '保存中…' : editingId ? '保存修改' : '保存'}
                </Text>
              </Pressable>
            </View>
          </View>
        ) : error ? (
          <Text style={[styles.error, styles.standaloneError]}>{error}</Text>
        ) : null}

        <SectionLabel
          text="已记住的对象"
          right={`${visiblePeople.length}/${state.people.length}`}
        />

        {state.people.length >= 4 ? (
          <View style={styles.searchWrap}>
            <TextInput
              style={styles.input}
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder="搜索姓名、关系或前情要点"
              placeholderTextColor={tv.colors.textFaint}
              accessibilityLabel="搜索常聊对象"
            />
          </View>
        ) : null}

        {visiblePeople.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>
              {state.people.length === 0 ? '还没有常聊对象' : '没有匹配的对象'}
            </Text>
            <Text style={styles.emptyHint}>
              {state.people.length === 0
                ? '在聊天界面使用悬浮球「帮我拟回复」时会自动识别对象，也可以点右上角「添加」提前配置关系与口吻。'
                : '换个关键词试试，或清空搜索框查看全部对象。'}
            </Text>
          </View>
        ) : (
          visiblePeople.map((person) => (
            <View key={person.id} style={styles.personCard}>
              <View style={styles.personHeader}>
                <View style={styles.avatar}>
                  <Text style={styles.avatarText}>
                    {person.displayName.slice(0, 1)}
                  </Text>
                </View>
                <View style={styles.personTitleCol}>
                  <View style={styles.personNameRow}>
                    <Text style={styles.personName} numberOfLines={1}>
                      {person.displayName}
                    </Text>
                    {person.relationship ? (
                      <View style={styles.relBadge}>
                        <Text style={styles.relBadgeText}>{person.relationship}</Text>
                      </View>
                    ) : null}
                  </View>
                  {person.aliases.length > 0 ? (
                    <Text style={styles.aliasHint} numberOfLines={1}>
                      别名：{person.aliases.join('、')}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.headerBtns}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`编辑 ${person.displayName}`}
                    onPress={() => openEdit(person)}
                    style={styles.inlineBtn}
                  >
                    <Text style={styles.inlineBtnText}>编辑</Text>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`删除 ${person.displayName}`}
                    onPress={() => confirmDeletePerson(person)}
                    style={styles.inlineBtn}
                  >
                    <Text style={styles.inlineDangerText}>删除</Text>
                  </Pressable>
                </View>
              </View>

              {person.toneNote ? (
                <View style={styles.toneRow}>
                  <Text style={styles.toneLabel}>口吻</Text>
                  <Text style={styles.toneBody}>{person.toneNote}</Text>
                </View>
              ) : null}

              <View style={styles.factsBlock}>
                <View style={styles.factsHeader}>
                  <Text style={styles.factsTitle}>
                    近期前情（{person.recentFacts.length}/{state.maxRecentFacts}）
                  </Text>
                  {person.recentFacts.length > 0 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`清空 ${person.displayName} 的前情`}
                      onPress={() => confirmClearFacts(person)}
                      hitSlop={8}
                    >
                      <Text style={styles.clearFactsText}>清空前情</Text>
                    </Pressable>
                  ) : null}
                </View>
                {person.recentFacts.length === 0 ? (
                  <Text style={styles.emptyFactsText}>暂无近期前情要点</Text>
                ) : (
                  person.recentFacts.map((fact, idx) => (
                    <React.Fragment key={`${person.id}-fact-${idx}`}>
                      {idx > 0 ? <View style={styles.factDivider} /> : null}
                      <View style={styles.factRow}>
                        <Text style={styles.factBullet} accessible={false}>•</Text>
                        <Text style={styles.factText}>{fact}</Text>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={`删除前情：${fact}`}
                          onPress={() => void removeFact(person.id, idx)}
                          hitSlop={10}
                          style={styles.factRemoveBtn}
                        >
                          <Text style={styles.factRemoveText}>×</Text>
                        </Pressable>
                      </View>
                    </React.Fragment>
                  ))
                )}
              </View>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  const chipOptics = capsuleContainerStyle({ height: 32, kind: 'text-only', fontSize: tv.type.sm });
  const chipTextOptics = capsuleTextStyle(tv.type.sm);
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    headerCapsuleTinted: { backgroundColor: C.brandWash },
    headerCapsuleTintedText: { color: C.brand },
    headerCapsuleNeutral: { backgroundColor: C.fillControl },
    headerCapsuleNeutralText: { color: C.textSecondary },
    groupedCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      backgroundColor: C.bgRaised,
      borderRadius: HIG_GROUP_RADIUS,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    switchRow: {
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.md,
    },
    switchTitle: {
      flex: 1,
      fontSize: HIG_ROW_TITLE_SIZE,
      color: C.text,
      fontWeight: tv.weight.medium,
    },
    styleSummaryRow: {
      minHeight: HIG_ROW_MIN_HEIGHT,
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 12,
    },
    styleSummaryText: {
      gap: tv.space.xs,
    },
    styleProfile: {
      color: C.text,
      fontSize: tv.type.sm,
      lineHeight: 21,
    },
    styleEmpty: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
      lineHeight: 21,
    },
    styleActionHint: {
      color: C.brand,
      fontSize: tv.type.xs,
      fontWeight: tv.weight.medium,
    },
    styleEditor: {
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingBottom: HIG_ROW_PADDING_H,
      gap: tv.space.sm,
    },
    rowDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginBottom: 2,
    },
    styleEditorFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tv.space.sm,
    },
    styleLength: {
      color: C.textTertiary,
      fontSize: tv.type.xs,
      fontVariant: ['tabular-nums'],
    },
    styleEditorActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.sm,
    },
    styleClearButton: {
      minHeight: 36,
      paddingHorizontal: 14,
      justifyContent: 'center',
    },
    styleClearText: {
      color: C.danger,
      fontSize: tv.type.sm,
      fontWeight: tv.weight.medium,
    },
    styleSaveButton: {
      minHeight: 36,
      paddingHorizontal: 20,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    styleSaveText: {
      color: C.onBrand,
      fontSize: tv.type.sm,
      fontWeight: tv.weight.semibold,
    },
    groupFootnote: {
      marginHorizontal: HIG_INSET_MARGIN + 4,
      marginTop: tv.space.xs + 2,
      fontSize: tv.type.xs,
      lineHeight: 17,
      color: C.textTertiary,
    },
    formCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginTop: tv.space.md,
      padding: HIG_ROW_PADDING_H,
      backgroundColor: C.bgRaised,
      borderRadius: HIG_GROUP_RADIUS,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: tv.space.sm,
    },
    formTitle: {
      fontSize: tv.type.base,
      fontWeight: tv.weight.semibold,
      color: C.text,
    },
    fieldLabel: {
      fontSize: tv.type.xs,
      color: C.textSecondary,
      marginTop: 2,
    },
    input: {
      backgroundColor: C.bg,
      borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 8),
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      paddingHorizontal: 12,
      paddingVertical: 10,
      fontSize: tv.type.base,
      color: C.text,
    },
    multilineInput: {
      minHeight: 74,
      textAlignVertical: 'top',
    },
    chipRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tv.space.xs + 2,
    },
    chip: {
      ...chipOptics,
      backgroundColor: C.fillControl,
      borderWidth: 1,
      borderColor: 'transparent',
    },
    chipSelected: {
      backgroundColor: C.brandWash,
      borderColor: C.brand,
    },
    chipText: {
      ...chipTextOptics,
      color: C.textSecondary,
      fontWeight: tv.weight.medium,
    },
    chipTextSelected: {
      color: C.brand,
      fontWeight: tv.weight.semibold,
    },
    actions: {
      ...HIG_ACTION_ROW,
      marginTop: tv.space.xs,
    },
    primaryBtn: {
      minHeight: 42,
      paddingHorizontal: 20,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: {
      color: C.onBrand,
      fontSize: tv.type.sm,
      fontWeight: tv.weight.semibold,
    },
    secondaryBtn: {
      minHeight: 42,
      paddingHorizontal: 16,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: {
      color: C.textSecondary,
      fontSize: tv.type.sm,
      fontWeight: tv.weight.medium,
    },
    muted: { opacity: 0.5 },
    error: {
      color: C.danger,
      fontSize: tv.type.sm,
    },
    standaloneError: {
      marginHorizontal: HIG_INSET_MARGIN + 4,
      marginTop: tv.space.sm,
    },
    searchWrap: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginBottom: tv.space.sm,
    },
    emptyCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      padding: HIG_ROW_PADDING_H + 2,
      backgroundColor: C.bgRaised,
      borderRadius: HIG_GROUP_RADIUS,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: tv.space.xs,
    },
    emptyTitle: {
      fontSize: tv.type.base,
      fontWeight: tv.weight.semibold,
      color: C.text,
    },
    emptyHint: {
      fontSize: tv.type.sm,
      lineHeight: 20,
      color: C.textSecondary,
    },
    personCard: {
      marginHorizontal: HIG_INSET_MARGIN,
      marginBottom: tv.space.sm + 2,
      padding: HIG_ROW_PADDING_H,
      backgroundColor: C.bgRaised,
      borderRadius: HIG_GROUP_RADIUS,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: tv.space.sm,
    },
    personHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.sm,
    },
    avatar: {
      width: 36,
      height: 36,
      borderRadius: 18,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    avatarText: {
      fontSize: tv.type.base,
      fontWeight: tv.weight.semibold,
      color: C.brand,
    },
    personTitleCol: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    personNameRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.xs + 2,
    },
    personName: {
      fontSize: HIG_ROW_TITLE_SIZE,
      fontWeight: tv.weight.semibold,
      color: C.text,
      flexShrink: 1,
    },
    relBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
    },
    relBadgeText: {
      fontSize: tv.type.xs,
      fontWeight: tv.weight.semibold,
      color: C.brand,
    },
    aliasHint: {
      fontSize: tv.type.xs,
      color: C.textTertiary,
    },
    headerBtns: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.xs,
    },
    inlineBtn: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    inlineBtnText: {
      fontSize: tv.type.xs,
      fontWeight: tv.weight.medium,
      color: C.textSecondary,
    },
    inlineDangerText: {
      fontSize: tv.type.xs,
      fontWeight: tv.weight.medium,
      color: C.danger,
    },
    toneRow: {
      flexDirection: 'row',
      alignItems: 'flex-start',
      gap: tv.space.sm,
      paddingVertical: 6,
      paddingHorizontal: 10,
      borderRadius: higConcentricRadius(HIG_GROUP_RADIUS, 8),
      backgroundColor: C.fillControl,
    },
    toneLabel: {
      fontSize: tv.type.xs,
      fontWeight: tv.weight.semibold,
      color: C.textSecondary,
      marginTop: 1,
    },
    toneBody: {
      flex: 1,
      fontSize: tv.type.sm,
      lineHeight: 19,
      color: C.text,
    },
    factsBlock: {
      paddingTop: 2,
      gap: tv.space.xs,
    },
    factsHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    factsTitle: {
      fontSize: tv.type.xs,
      fontWeight: tv.weight.semibold,
      color: C.textSecondary,
    },
    clearFactsText: {
      fontSize: tv.type.xs,
      color: C.danger,
      fontWeight: tv.weight.medium,
    },
    emptyFactsText: {
      fontSize: tv.type.xs,
      color: C.textFaint,
    },
    factDivider: {
      height: StyleSheet.hairlineWidth,
      backgroundColor: C.border,
      marginLeft: 14,
    },
    factRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tv.space.xs + 2,
      paddingVertical: 4,
    },
    factBullet: {
      fontSize: tv.type.sm,
      color: C.brand,
    },
    factText: {
      flex: 1,
      fontSize: tv.type.sm,
      lineHeight: 19,
      color: C.text,
    },
    factRemoveBtn: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
    },
    factRemoveText: {
      fontSize: 16,
      color: C.textTertiary,
    },
  });
}
