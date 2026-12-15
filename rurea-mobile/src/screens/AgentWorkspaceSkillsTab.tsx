import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { pick, types, isErrorWithCode, errorCodes } from '@react-native-documents/picker';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import {
  MotionModal as Modal,
  SheetContentScrollView,
  SheetPanel,
  SheetScrim,
} from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OpticalCapsule } from '../components/OpticalCapsule';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { useTheme } from '../design/theme';
import { HIG_ACTION_ROW } from '../design/higLayout';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type AgentSkill,
  type AgentSkillCategory,
  type SkillImportPreview,
} from '../core/agent';
import { parseDailyTimeInput } from '../core/agentR4';
import {
  applySkillToDraft,
  canUseSkillInBuddy,
  setPendingSkillDraft,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
} from '../core/agentSkills';
import type { WorkspaceStyles } from './AgentWorkspaceStyles';

const SKILL_IMPORT_MODE_OPTIONS: Array<SegmentOption<'markdown' | 'zip' | 'github'>> = [
  { value: 'markdown', label: 'SKILL.md' },
  { value: 'zip', label: 'ZIP 包' },
  { value: 'github', label: 'GitHub' },
];

const SKILL_SCOPE_OPTIONS: Array<SegmentOption<'global' | 'buddy'>> = [
  { value: 'global', label: '全局可用' },
  { value: 'buddy', label: '绑定伙伴' },
];

export interface WorkspaceSkillsActions {
  openImport: () => void;
  openNewSkill: () => void;
}

export function AgentWorkspaceSkillsTab({
  active,
  visible,
  manageAllSkills,
  styles,
  actionsRef,
  onError,
  onToast,
  onSwitchToReminders,
}: {
  active: boolean;
  visible: boolean;
  manageAllSkills: boolean;
  styles: WorkspaceStyles;
  actionsRef: React.MutableRefObject<WorkspaceSkillsActions | null>;
  onError: (message: string | null) => void;
  onToast: (message: string) => void;
  onSwitchToReminders: () => void;
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();

  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const skillListRevision = useRef(0);
  const [currentBuddyId, setCurrentBuddyId] = useState<string | null>(null);
  const [currentVisibleSkillIds, setCurrentVisibleSkillIds] = useState<Set<string>>(() => new Set());
  const [skillParameters, setSkillParameters] = useState<Record<string, string>>({});
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<AgentSkill | null>(null);
  const [skillSlug, setSkillSlug] = useState('');
  const [skillTitle, setSkillTitle] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillCategory, setSkillCategory] = useState<AgentSkillCategory>('custom');
  const [skillPrompt, setSkillPrompt] = useState('');
  const [skillBusy, setSkillBusy] = useState(false);
  const [skillImportOpen, setSkillImportOpen] = useState(false);
  const [skillImportMode, setSkillImportMode] = useState<'markdown' | 'zip' | 'github'>('markdown');
  const [skillImportUrl, setSkillImportUrl] = useState('');
  const [skillImportPreview, setSkillImportPreview] = useState<SkillImportPreview | null>(null);
  const [skillScope, setSkillScope] = useState<'global' | 'buddy'>('global');
  const [skillBuddyId, setSkillBuddyId] = useState('');
  const [skillBuddies, setSkillBuddies] = useState<Array<{ id: string; title: string }>>([]);
  const [skillScopeTarget, setSkillScopeTarget] = useState<AgentSkill | null>(null);
  const [skillPreview, setSkillPreview] = useState<{ skill: AgentSkill; markdown: string; files: string[] } | null>(null);
  const [skillPreviewOpen, setSkillPreviewOpen] = useState(false);
  const [skillPreviewBusy, setSkillPreviewBusy] = useState(false);

  const [routineSkill, setRoutineSkill] = useState<AgentSkill | null>(null);
  const [routineDaily, setRoutineDaily] = useState(true);
  const [routineTimeText, setRoutineTimeText] = useState('08:30');
  const [routineBusy, setRoutineBusy] = useState(false);

  const loadSkills = useCallback(async () => {
    const revision = ++skillListRevision.current;
    try {
      const sessions = await agentClient.sessions();
      if (revision !== skillListRevision.current) return;
      const activeSession = sessions.sessions.find((session) => session.id === sessions.activeSessionId);
      const buddyId = activeSession?.buddyId ?? null;
      const [allRows, visibleRows] = await Promise.all([
        manageAllSkills ? agentClient.listSkills() : Promise.resolve(null),
        agentClient.listSkillsForBuddy(buddyId),
      ]);
      if (revision !== skillListRevision.current) return;
      setCurrentBuddyId(buddyId);
      setCurrentVisibleSkillIds(new Set(visibleRows.map((skill) => skill.id)));
      setSkills(allRows ?? visibleRows);
      setSkillBuddies(
        sessions.sessions
          .filter((session) => session.buddyId === session.id)
          .map((session) => ({ id: session.id, title: session.title })),
      );
      onError(null);
    } catch (failure) {
      onError(String((failure as Error)?.message ?? failure));
    }
  }, [manageAllSkills, onError]);

  useEffect(() => {
    if (!active || !visible) return;
    void loadSkills();
  }, [active, visible, loadSkills]);

  const openSkillEditor = useCallback((skill?: AgentSkill) => {
    setSkillPreviewOpen(false);
    setEditingSkill(skill ?? null);
    setSkillSlug(skill?.slug ?? '');
    setSkillTitle(skill?.title ?? '');
    setSkillDesc(skill?.description ?? '');
    setSkillCategory(skill?.category ?? 'custom');
    setSkillPrompt(skill?.prompt ?? '');
    setSkillModalOpen(true);
  }, []);

  const openSkillImport = useCallback(() => {
    setSkillImportMode('markdown');
    setSkillImportPreview(null);
    setSkillImportOpen(true);
    onError(null);
  }, [onError]);

  actionsRef.current = { openImport: openSkillImport, openNewSkill: () => openSkillEditor() };

  const saveSkill = useCallback(async () => {
    if (!skillSlug.trim() || !skillTitle.trim() || !skillPrompt.trim()) {
      onError('技能标识、名称和指令内容不能为空');
      return;
    }
    setSkillBusy(true);
    try {
      await agentClient.saveSkill({
        id: editingSkill?.id ?? null,
        slug: skillSlug.trim(),
        title: skillTitle.trim(),
        description: skillDesc.trim(),
        prompt: skillPrompt.trim(),
        category: skillCategory,
        toolHints: editingSkill?.toolHints ?? [],
        enabled: editingSkill?.enabled ?? true,
      });
      setSkillModalOpen(false);
      onToast('技能已保存');
      await loadSkills();
    } catch (failure) {
      onError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [editingSkill, loadSkills, onError, onToast, skillCategory, skillDesc, skillPrompt, skillSlug, skillTitle]);

  const toggleSkillEnabled = useCallback(
    async (skill: AgentSkill) => {
      setSkillBusy(true);
      try {
        const updated = await agentClient.setSkillEnabled(skill.id, !skill.enabled);
        setSkillPreview((previous) => (previous?.skill.id === updated.id ? { ...previous, skill: updated } : previous));
        await loadSkills();
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setSkillBusy(false);
      }
    },
    [loadSkills, onError],
  );

  const removeSkill = useCallback(
    (skill: AgentSkill) => {
      showDialog('删除技能', `确认删除技能「/${skill.slug} · ${skill.title}」？`, [
        { text: '取消', style: 'cancel' },
        {
          text: '删除',
          style: 'destructive',
          onPress: () => {
            void (async () => {
              try {
                await agentClient.deleteSkill(skill.id);
                onToast('已删除技能');
                setSkillPreviewOpen(false);
                setSkillPreview(null);
                await loadSkills();
              } catch (failure) {
                onError(String((failure as Error)?.message ?? failure));
              }
            })();
          },
        },
      ]);
    },
    [loadSkills, onError, onToast, showDialog],
  );

  const prepareSkillImport = useCallback(
    async (prepare: () => Promise<SkillImportPreview>) => {
      if (skillScope === 'buddy' && !skillBuddyId) {
        onError('请选择要绑定的伙伴');
        return;
      }
      setSkillBusy(true);
      onError(null);
      try {
        setSkillImportPreview(await prepare());
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setSkillBusy(false);
      }
    },
    [onError, skillBuddyId, skillScope],
  );

  const installPreparedSkill = useCallback(async () => {
    if (!skillImportPreview) return;
    setSkillBusy(true);
    onError(null);
    try {
      await agentClient.installPreparedSkill(
        skillImportPreview.token,
        skillScope,
        skillScope === 'buddy' ? skillBuddyId : undefined,
      );
      setSkillImportPreview(null);
      setSkillImportOpen(false);
      setSkillImportUrl('');
      onToast('技能已安装');
      await loadSkills();
    } catch (failure) {
      onError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [loadSkills, onError, onToast, skillBuddyId, skillImportPreview, skillScope]);

  const importSkillFromFile = useCallback(async () => {
    try {
      const [picked] = await pick({
        type: [types.allFiles],
        allowMultiSelection: false,
        mode: 'open',
      });
      const name = (picked.name ?? '').toLowerCase();
      const sourceUri = picked.uri;
      if (skillImportMode === 'zip') {
        if (!name.endsWith('.zip')) throw new Error('请选择 ZIP 技能包');
        await prepareSkillImport(() => agentClient.previewSkillFile(sourceUri));
        return;
      }
      if (name !== 'skill.md') throw new Error('请选择标准 SKILL.md 文件');
      await prepareSkillImport(() => agentClient.previewSkillFile(sourceUri));
    } catch (failure) {
      if (isErrorWithCode(failure) && failure.code === errorCodes.OPERATION_CANCELED) return;
      onError(String((failure as Error)?.message ?? failure));
    }
  }, [onError, prepareSkillImport, skillImportMode]);

  const importSkillFromUrl = useCallback(() => {
    const url = skillImportUrl.trim();
    if (!url) {
      onError('请输入 GitHub 技能链接');
      return;
    }
    void prepareSkillImport(() => agentClient.previewSkillUrl(url));
  }, [onError, prepareSkillImport, skillImportUrl]);

  const openSkillPreview = useCallback(
    async (skill: AgentSkill) => {
      setSkillPreviewBusy(true);
      try {
        const preview = await agentClient.previewSkill(skill.id);
        setSkillPreview(preview);
        setSkillPreviewOpen(true);
        onError(null);
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setSkillPreviewBusy(false);
      }
    },
    [onError],
  );

  const saveSkillScope = useCallback(
    async (scope: 'global' | 'buddy', buddyId?: string) => {
      if (!skillScopeTarget) return;
      if (scope === 'buddy' && !buddyId) {
        onError('请选择要绑定的伙伴');
        return;
      }
      setSkillBusy(true);
      try {
        const updated = await agentClient.setSkillScope(
          skillScopeTarget.id,
          scope,
          scope === 'buddy' ? buddyId : undefined,
        );
        setSkillPreview((previous) => (previous?.skill.id === updated.id ? { ...previous, skill: updated } : previous));
        setSkillScopeTarget(null);
        await loadSkills();
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setSkillBusy(false);
      }
    },
    [loadSkills, onError, skillScopeTarget],
  );

  const getCurrentVisibleSkill = useCallback(async (id: string) => {
    const sessions = await agentClient.sessions();
    const activeSession = sessions.sessions.find((session) => session.id === sessions.activeSessionId);
    const buddyId = activeSession?.buddyId ?? null;
    const skill = (await agentClient.listSkillsForBuddy(buddyId)).find((row) => row.id === id);
    return skill && canUseSkillInBuddy(skill, buddyId) ? skill : null;
  }, []);

  const useSkillInChat = useCallback(
    async (skill: AgentSkill) => {
      try {
        const visibleSkill = await getCurrentVisibleSkill(skill.id);
        if (!visibleSkill) {
          onError('此技能未启用，或当前对话不可见');
          return;
        }
        setPendingSkillDraft(applySkillToDraft(visibleSkill, skillParameters[skill.id]));
        setSkillPreviewOpen(false);
        nav.pop();
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      }
    },
    [getCurrentVisibleSkill, nav, onError, skillParameters],
  );

  const openSkillRoutineModal = useCallback(
    async (skill: AgentSkill) => {
      try {
        const visibleSkill = await getCurrentVisibleSkill(skill.id);
        if (!visibleSkill) {
          onError('此技能未启用，或当前对话不可见');
          return;
        }
        setRoutineSkill(visibleSkill);
        setRoutineDaily(true);
        setRoutineTimeText('08:30');
        onError(null);
        setSkillPreviewOpen(false);
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      }
    },
    [getCurrentVisibleSkill, onError],
  );

  const submitSkillRoutine = useCallback(
    async (quickTestSeconds?: number) => {
      if (!__DEV__ && quickTestSeconds !== undefined) return;
      if (!routineSkill) return;
      const isQuickTest = typeof quickTestSeconds === 'number' && quickTestSeconds > 0;
      const parsedTime = !isQuickTest && routineDaily ? parseDailyTimeInput(routineTimeText) : null;
      if (!isQuickTest && routineDaily && !parsedTime) {
        onError('请输入 24 小时制每日时间，例如 08:30 或 21:15');
        return;
      }
      setRoutineBusy(true);
      onError(null);
      try {
        const visibleSkill = await getCurrentVisibleSkill(routineSkill.id);
        if (!visibleSkill) {
          setRoutineSkill(null);
          onError('此技能未启用，或当前对话不可见');
          return;
        }
        await agentClient.scheduleSkillRoutine({
          skillSlug: visibleSkill.slug,
          title: `定时 · /${visibleSkill.slug}`,
          prompt: visibleSkill.format === 'standard' ? `/${visibleSkill.slug}` : visibleSkill.prompt,
          delaySeconds: isQuickTest ? quickTestSeconds : 300,
          repeatDaily: !isQuickTest && routineDaily,
          dailyHour: parsedTime?.hour ?? null,
          dailyMinute: parsedTime?.minute ?? null,
        });
        setRoutineSkill(null);
        onToast('已安排技能定时任务');
        onSwitchToReminders();
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setRoutineBusy(false);
      }
    },
    [getCurrentVisibleSkill, onError, onSwitchToReminders, onToast, routineDaily, routineSkill, routineTimeText],
  );

  const detailSkill = skillPreview?.skill ?? null;
  const detailSkillUsable = Boolean(
    detailSkill &&
      currentVisibleSkillIds.has(detailSkill.id) &&
      canUseSkillInBuddy(detailSkill, currentBuddyId),
  );
  const buddyTitleMap = useMemo(
    () => new Map(skillBuddies.map((buddy) => [buddy.id, buddy.title])),
    [skillBuddies],
  );
  const customSkills = useMemo(() => skills.filter((skill) => !skill.builtin), [skills]);
  const builtinSkills = useMemo(() => skills.filter((skill) => skill.builtin), [skills]);
  const skillSections = useMemo(() => {
    const groups: Array<{ key: string; title: string; items: AgentSkill[] }> = [];
    if (customSkills.length > 0) {
      groups.push({ key: 'installed', title: '已安装', items: customSkills });
    }
    if (builtinSkills.length > 0) {
      groups.push({ key: 'builtin', title: '内置技能', items: builtinSkills });
    }
    return groups;
  }, [builtinSkills, customSkills]);
  const detailScopeLabel =
    detailSkill?.scope === 'buddy'
      ? (detailSkill.buddyId ? buddyTitleMap.get(detailSkill.buddyId) : undefined) ?? '伙伴专属'
      : '全局可用';

  return (
    <>
      {visible ? (
        <View style={styles.skillsWrap}>
          {skillSections.length ? (
            skillSections.map((group, groupIndex) => {
              const enabledCount = group.items.filter((item) => item.enabled).length;
              return (
                <View key={group.key} style={groupIndex > 0 ? styles.skillSectionSpaced : undefined}>
                  <View style={styles.skillSectionHeader}>
                    <Text style={styles.skillSectionTitle}>{group.title}</Text>
                    <Text style={styles.skillSectionCount}>
                      {enabledCount}/{group.items.length}
                    </Text>
                  </View>
                  <View style={styles.skillListGroup}>
                    {group.items.map((skill, index) => {
                      const scopeBuddyLabel =
                        skill.scope === 'buddy' && skill.buddyId
                          ? buddyTitleMap.get(skill.buddyId) ?? '伙伴专属'
                          : null;
                      return (
                        <React.Fragment key={skill.id}>
                          <Pressable
                            onPress={() => void openSkillPreview(skill)}
                            disabled={skillPreviewBusy}
                            feedback="row"
                            accessibilityRole="button"
                            accessibilityLabel={`查看技能 ${skill.name ?? skill.title}`}
                            accessibilityHint="打开技能正文与管理操作"
                            style={styles.skillRow}
                          >
                            <View
                              style={[
                                styles.skillRowIcon,
                                skill.enabled ? styles.skillRowIconActive : null,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.skillRowGlyph,
                                  !skill.enabled ? styles.skillRowGlyphMuted : null,
                                ]}
                                accessible={false}
                              >
                                ✦
                              </Text>
                            </View>
                            <View style={styles.skillRowMain}>
                              <Text
                                style={[
                                  styles.skillRowTitle,
                                  !skill.enabled ? styles.skillRowTitleMuted : null,
                                ]}
                                numberOfLines={1}
                              >
                                {skill.name ?? skill.title}
                              </Text>
                              <Text style={styles.skillRowMeta} numberOfLines={1}>
                                /{skill.slug}
                                {scopeBuddyLabel ? ` · ${scopeBuddyLabel}` : ''}
                              </Text>
                            </View>
                            {!skill.enabled ? (
                              <Text style={styles.skillRowValue}>已停用</Text>
                            ) : null}
                            <Text style={styles.chevron} accessible={false}>›</Text>
                          </Pressable>
                          {index < group.items.length - 1 ? <View style={styles.skillRowDivider} /> : null}
                        </React.Fragment>
                      );
                    })}
                  </View>
                </View>
              );
            })
          ) : (
            <View style={styles.skillEmptyCard}>
              <Text style={styles.skillEmptyTitle}>
                {skillPreviewBusy ? '正在读取…' : '还没有技能'}
              </Text>
              <View style={HIG_ACTION_ROW}>
                <OpticalCapsule
                  label="导入技能"
                  leadingGlyph="↓"
                  height={36}
                  fontSize={tv.type.xs}
                  hitSlop={{ top: 4, bottom: 4 }}
                  onPress={openSkillImport}
                  accessibilityLabel="导入技能"
                  style={styles.headerCapsuleTinted}
                  textStyle={styles.headerCapsuleTintedText}
                  glyphStyle={styles.headerCapsuleTintedText}
                />
              </View>
            </View>
          )}
        </View>
      ) : null}

      {/* 技能编辑 Sheet */}
      <Modal
        visible={skillModalOpen}
        sheet
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSkillModalOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <SheetScrim color={tv.colors.scrim} />
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setSkillModalOpen(false)}
            accessible={false}
          />
          <SheetPanel style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {editingSkill ? `编辑 /${editingSkill.slug}` : '新建技能'}
              </Text>
              <Pressable
                onPress={() => setSkillModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能编辑"
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            <SheetContentScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
              <View style={styles.modalFields}>
                <TextInput
                  value={skillSlug}
                  onChangeText={setSkillSlug}
                  editable={!editingSkill?.builtin}
                  placeholder="命令标识，如 summary"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.sheetInput}
                  autoCapitalize="none"
                />
                <TextInput
                  value={skillTitle}
                  onChangeText={setSkillTitle}
                  placeholder="技能名称"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.sheetInput}
                />
                <TextInput
                  value={skillDesc}
                  onChangeText={setSkillDesc}
                  placeholder="简短说明（可选）"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.sheetInput}
                />
                <View style={styles.presetRow}>
                  {SKILL_CATEGORIES.map((cat) => (
                    <Pressable
                      key={cat}
                      onPress={() => setSkillCategory(cat)}
                      hitSlop={{ top: 5, bottom: 5 }}
                      style={[styles.presetChip, skillCategory === cat ? styles.presetChipActive : null]}
                    >
                      <Text
                        style={[
                          styles.presetText,
                          skillCategory === cat ? styles.presetTextActive : null,
                        ]}
                      >
                        {SKILL_CATEGORY_LABELS[cat]}
                      </Text>
                    </Pressable>
                  ))}
                </View>
                <TextInput
                  value={skillPrompt}
                  onChangeText={setSkillPrompt}
                  multiline
                  textAlignVertical="top"
                  placeholder="执行指令…"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.sheetEditorInput}
                />
              </View>
            </SheetContentScrollView>

            <View style={[styles.modalFooter, HIG_ACTION_ROW]}>
              <Pressable
                onPress={() => setSkillModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="取消编辑技能"
                style={styles.sheetSecondaryBtn}
              >
                <Text style={styles.sheetSecondaryBtnText}>取消</Text>
              </Pressable>
              <Pressable
                onPress={() => void saveSkill()}
                disabled={skillBusy}
                accessibilityRole="button"
                accessibilityLabel="保存技能"
                style={[styles.sheetPrimaryBtn, skillBusy ? styles.muted : null]}
              >
                <Text style={styles.sheetPrimaryBtnText}>
                  {skillBusy ? '保存中…' : '保存技能'}
                </Text>
              </Pressable>
            </View>
          </SheetPanel>
        </View>
      </Modal>

      {/* 三路导入技能 Sheet */}
      <Modal
        visible={skillImportOpen}
        sheet
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          setSkillImportOpen(false);
          setSkillImportPreview(null);
        }}
      >
        <View style={styles.sheetBackdrop}>
          <SheetScrim color={tv.colors.scrim} />
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => {
              setSkillImportOpen(false);
              setSkillImportPreview(null);
            }}
            accessible={false}
          />
          <SheetPanel style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {skillImportPreview ? '确认安装' : '导入技能'}
              </Text>
              <Pressable
                onPress={() => {
                  setSkillImportOpen(false);
                  setSkillImportPreview(null);
                }}
                accessibilityRole="button"
                accessibilityLabel="关闭导入技能"
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>
            {skillImportPreview ? (
              <View style={styles.importPreview}>
                <View style={styles.importPreviewHeader}>
                  <Text style={styles.importPreviewTitle} numberOfLines={1}>{skillImportPreview.name}</Text>
                  {skillImportPreview.description ? (
                    <Text style={styles.importHint} numberOfLines={2}>{skillImportPreview.description}</Text>
                  ) : null}
                </View>
                {skillImportPreview.files.length ? (
                  <View style={styles.filePills}>
                    {skillImportPreview.files.map((file) => (
                      <OpticalCapsule
                        key={file}
                        label={file}
                        leadingGlyph="◇"
                        height={26}
                        fontSize={tv.type.xs}
                        style={styles.fileCapsule}
                        textStyle={styles.fileCapsuleText}
                        glyphStyle={styles.fileCapsuleGlyph}
                      />
                    ))}
                  </View>
                ) : null}
                <SheetContentScrollView style={styles.previewBody}>
                  <View style={styles.markdownBox}>
                    <Text selectable style={styles.skillMarkdownText}>{skillImportPreview.markdown}</Text>
                  </View>
                </SheetContentScrollView>
              </View>
            ) : (
              <SheetContentScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
                <View style={styles.modalFields}>
                  <SlideSegmented<'markdown' | 'zip' | 'github'>
                    compact
                    options={SKILL_IMPORT_MODE_OPTIONS}
                    value={skillImportMode}
                    onChange={(mode) => {
                      setSkillImportMode(mode);
                      setSkillImportPreview(null);
                    }}
                    accessibilityLabel="选择导入方式"
                  />

                  {skillImportMode === 'github' ? (
                    <TextInput
                      value={skillImportUrl}
                      onChangeText={setSkillImportUrl}
                      placeholder="粘贴 GitHub 技能链接"
                      placeholderTextColor={tv.colors.textTertiary}
                      style={styles.sheetInput}
                      autoCapitalize="none"
                      keyboardType="url"
                      accessibilityLabel="GitHub 技能链接"
                    />
                  ) : (
                    <Text style={styles.importHint}>
                      {skillImportMode === 'zip' ? '选择包含 SKILL.md 的 ZIP 包' : '选择标准 SKILL.md 文件'}
                    </Text>
                  )}

                  <Text style={styles.sheetSectionLabel}>可见范围</Text>
                  <SlideSegmented<'global' | 'buddy'>
                    compact
                    options={SKILL_SCOPE_OPTIONS}
                    value={skillScope}
                    onChange={(scope) => {
                      setSkillScope(scope);
                      if (scope === 'buddy' && !skillBuddyId) setSkillBuddyId(skillBuddies[0]?.id ?? '');
                    }}
                    accessibilityLabel="选择技能可见范围"
                  />
                  {skillScope === 'buddy' ? (
                    skillBuddies.length ? (
                      <View style={styles.sheetGroup}>
                        {skillBuddies.map((buddy, idx) => {
                          const selected = skillBuddyId === buddy.id;
                          return (
                            <React.Fragment key={buddy.id}>
                              {idx > 0 ? <View style={styles.sheetGroupDivider} /> : null}
                              <Pressable
                                onPress={() => setSkillBuddyId(buddy.id)}
                                feedback="row"
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                style={[styles.scopeRow, selected ? styles.scopeRowSelected : null]}
                              >
                                <Text style={styles.scopeRowLabel} numberOfLines={1}>{buddy.title}</Text>
                                {selected ? <Text style={styles.scopeCheck} accessible={false}>✓</Text> : null}
                              </Pressable>
                            </React.Fragment>
                          );
                        })}
                      </View>
                    ) : <Text style={styles.importHint}>还没有可绑定的伙伴</Text>
                  ) : null}
                </View>
              </SheetContentScrollView>
            )}
            <View style={[styles.modalFooter, HIG_ACTION_ROW]}>
              {skillImportPreview ? (
                <>
                  <Pressable onPress={() => setSkillImportPreview(null)} style={styles.sheetSecondaryBtn}>
                    <Text style={styles.sheetSecondaryBtnText}>返回</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void installPreparedSkill()}
                    disabled={skillBusy}
                    style={[styles.sheetPrimaryBtn, skillBusy ? styles.muted : null]}
                  >
                    <Text style={styles.sheetPrimaryBtnText}>{skillBusy ? '安装中…' : '安装技能'}</Text>
                  </Pressable>
                </>
              ) : (
                <>
                  <Pressable
                    onPress={() => {
                      setSkillImportOpen(false);
                      setSkillImportPreview(null);
                    }}
                    style={styles.sheetSecondaryBtn}
                  >
                    <Text style={styles.sheetSecondaryBtnText}>取消</Text>
                  </Pressable>
                  {skillImportMode === 'github' ? (
                    <Pressable
                      onPress={importSkillFromUrl}
                      disabled={skillBusy}
                      style={[styles.sheetPrimaryBtn, skillBusy ? styles.muted : null]}
                    >
                      <Text style={styles.sheetPrimaryBtnText}>{skillBusy ? '读取中…' : '预览技能'}</Text>
                    </Pressable>
                  ) : (
                    <Pressable
                      onPress={() => void importSkillFromFile()}
                      disabled={skillBusy}
                      style={[styles.sheetPrimaryBtn, skillBusy ? styles.muted : null]}
                    >
                      <Text style={styles.sheetPrimaryBtnText}>{skillBusy ? '读取中…' : '选择文件'}</Text>
                    </Pressable>
                  )}
                </>
              )}
            </View>
          </SheetPanel>
        </View>
      </Modal>

      {/* 伙伴可见范围 Sheet */}
      <Modal
        visible={Boolean(skillScopeTarget)}
        sheet
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSkillScopeTarget(null)}
      >
        <View style={styles.sheetBackdrop}>
          <SheetScrim color={tv.colors.scrim} />
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setSkillScopeTarget(null)}
            accessible={false}
          />
          <SheetPanel style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>可见范围</Text>
              <Pressable
                onPress={() => setSkillScopeTarget(null)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能范围"
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>
            <View style={styles.modalFields}>
              <View style={styles.sheetGroup}>
                <Pressable
                  onPress={() => setSkillScope('global')}
                  disabled={skillBusy}
                  feedback="row"
                  accessibilityRole="button"
                  accessibilityState={{ selected: skillScope === 'global' }}
                  style={[styles.scopeRow, skillScope === 'global' ? styles.scopeRowSelected : null]}
                >
                  <Text style={styles.scopeRowLabel}>全局可用</Text>
                  {skillScope === 'global' ? <Text style={styles.scopeCheck} accessible={false}>✓</Text> : null}
                </Pressable>
                {skillBuddies.map((buddy) => {
                  const selected = skillScope === 'buddy' && skillBuddyId === buddy.id;
                  return (
                    <React.Fragment key={buddy.id}>
                      <View style={styles.sheetGroupDivider} />
                      <Pressable
                        onPress={() => {
                          setSkillScope('buddy');
                          setSkillBuddyId(buddy.id);
                        }}
                        disabled={skillBusy}
                        feedback="row"
                        accessibilityRole="button"
                        accessibilityState={{ selected }}
                        style={[styles.scopeRow, selected ? styles.scopeRowSelected : null]}
                      >
                        <Text style={styles.scopeRowLabel} numberOfLines={1}>{buddy.title}</Text>
                        {selected ? <Text style={styles.scopeCheck} accessible={false}>✓</Text> : null}
                      </Pressable>
                    </React.Fragment>
                  );
                })}
              </View>
              {!skillBuddies.length ? (
                <Text style={styles.importHint}>还没有可绑定的伙伴</Text>
              ) : null}
            </View>
            <View style={[styles.modalFooter, HIG_ACTION_ROW]}>
              <Pressable onPress={() => setSkillScopeTarget(null)} style={styles.sheetSecondaryBtn}>
                <Text style={styles.sheetSecondaryBtnText}>取消</Text>
              </Pressable>
              <Pressable
                onPress={() => void saveSkillScope(skillScope, skillBuddyId)}
                disabled={skillBusy || (skillScope === 'buddy' && !skillBuddyId)}
                style={[
                  styles.sheetPrimaryBtn,
                  (skillBusy || (skillScope === 'buddy' && !skillBuddyId)) ? styles.muted : null,
                ]}
              >
                <Text style={styles.sheetPrimaryBtnText}>{skillBusy ? '保存中…' : '保存'}</Text>
              </Pressable>
            </View>
          </SheetPanel>
        </View>
      </Modal>

      {/* 技能详情与附带文件 Sheet */}
      <Modal
        visible={skillPreviewOpen}
        sheet
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSkillPreviewOpen(false)}
      >
        <View style={styles.sheetBackdrop}>
          <SheetScrim color={tv.colors.scrim} />
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setSkillPreviewOpen(false)}
            accessible={false}
          />
          <SheetPanel style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {skillPreview?.skill.name ?? skillPreview?.skill.title ?? '技能'}
              </Text>
              <Pressable
                onPress={() => setSkillPreviewOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能预览"
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>
            {detailSkill ? (
              <View style={styles.skillDetailMeta}>
                <OpticalCapsule
                  label={`/${detailSkill.slug}`}
                  height={26}
                  fontSize={tv.type.xs}
                  style={styles.metaCapsuleBrand}
                  textStyle={styles.metaCapsuleBrandText}
                />
                <OpticalCapsule
                  label={detailScopeLabel}
                  leadingGlyph={detailSkill.scope === 'buddy' ? '◎' : '✦'}
                  height={26}
                  fontSize={tv.type.xs}
                  style={styles.metaCapsuleNeutral}
                  textStyle={styles.metaCapsuleNeutralText}
                  glyphStyle={styles.metaCapsuleNeutralGlyph}
                />
                {!detailSkill.enabled ? (
                  <OpticalCapsule
                    label="已停用"
                    height={26}
                    fontSize={tv.type.xs}
                    style={styles.metaCapsuleNeutral}
                    textStyle={styles.metaCapsuleNeutralText}
                  />
                ) : null}
              </View>
            ) : null}
            <SheetContentScrollView style={styles.previewBody} keyboardShouldPersistTaps="handled">
              <View style={styles.markdownBox}>
                {skillPreview?.markdown ? (
                  <Text selectable style={styles.skillMarkdownText}>{skillPreview.markdown}</Text>
                ) : (
                  <Text style={styles.importHint}>暂无技能正文</Text>
                )}
              </View>
              {detailSkill?.format !== 'standard' && detailSkill?.prompt.includes('{{value}}') ? (
                <TextInput
                  accessibilityLabel="本次技能参数"
                  placeholder="本次参数"
                  placeholderTextColor={tv.colors.textTertiary}
                  maxLength={130}
                  style={[styles.sheetInput, styles.detailParamInput]}
                  value={skillParameters[detailSkill.id] ?? ''}
                  onChangeText={(value) => setSkillParameters((current) => ({ ...current, [detailSkill.id]: value }))}
                />
              ) : null}
              {skillPreview?.files.length ? (
                <View style={styles.detailFiles}>
                  <Text style={styles.sheetSectionLabel}>附带文件</Text>
                  <View style={styles.filePills}>
                    {skillPreview.files.map((file) => (
                      <OpticalCapsule
                        key={file}
                        label={file}
                        leadingGlyph="◇"
                        height={28}
                        fontSize={tv.type.xs}
                        style={styles.fileCapsule}
                        textStyle={styles.fileCapsuleText}
                        glyphStyle={styles.fileCapsuleGlyph}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </SheetContentScrollView>
            {detailSkill ? (
              <View style={styles.skillDetailActions}>
                <View style={styles.skillDetailSecondaryRow}>
                  <Pressable
                    onPress={() => void toggleSkillEnabled(detailSkill)}
                    disabled={skillBusy}
                    hitSlop={{ top: 4, bottom: 4 }}
                    accessibilityRole="button"
                    accessibilityLabel={`${detailSkill.enabled ? '停用' : '启用'}技能 ${detailSkill.name ?? detailSkill.title}`}
                    style={styles.secondaryMiniBtn}
                  >
                    <Text style={styles.secondaryMiniText}>{detailSkill.enabled ? '停用' : '启用'}</Text>
                  </Pressable>
                  {!detailSkill.builtin ? (
                    <Pressable
                      onPress={() => {
                        setSkillScopeTarget(detailSkill);
                        setSkillScope(detailSkill.scope === 'buddy' ? 'buddy' : 'global');
                        setSkillBuddyId(detailSkill.buddyId ?? skillBuddies[0]?.id ?? '');
                        setSkillPreviewOpen(false);
                      }}
                      hitSlop={{ top: 4, bottom: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`设置技能范围 ${detailSkill.name ?? detailSkill.title}`}
                      style={styles.secondaryMiniBtn}
                    >
                      <Text style={styles.secondaryMiniText}>范围</Text>
                    </Pressable>
                  ) : null}
                  {detailSkill.format !== 'standard' ? (
                    <Pressable
                      onPress={() => openSkillEditor(detailSkill)}
                      hitSlop={{ top: 4, bottom: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`编辑技能 ${detailSkill.name ?? detailSkill.title}`}
                      style={styles.secondaryMiniBtn}
                    >
                      <Text style={styles.secondaryMiniText}>编辑</Text>
                    </Pressable>
                  ) : null}
                  {!detailSkill.builtin ? (
                    <Pressable
                      onPress={() => removeSkill(detailSkill)}
                      hitSlop={{ top: 4, bottom: 4 }}
                      accessibilityRole="button"
                      accessibilityLabel={`卸载技能 ${detailSkill.name ?? detailSkill.title}`}
                      style={styles.dangerMiniBtn}
                    >
                      <Text style={styles.dangerMiniText}>卸载</Text>
                    </Pressable>
                  ) : null}
                </View>
                <View style={styles.skillDetailPrimaryRow}>
                  <Pressable
                    onPress={() => void openSkillRoutineModal(detailSkill)}
                    disabled={!detailSkillUsable || skillBusy}
                    accessibilityRole="button"
                    accessibilityLabel={`定时执行技能 ${detailSkill.name ?? detailSkill.title}`}
                    style={[styles.sheetSecondaryBtn, !detailSkillUsable ? styles.disabledAction : null]}
                  >
                    <Text style={styles.sheetSecondaryBtnText}>定时</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void useSkillInChat(detailSkill)}
                    disabled={!detailSkillUsable || skillBusy}
                    accessibilityRole="button"
                    accessibilityLabel={`填入对话 ${detailSkill.name ?? detailSkill.title}`}
                    style={[styles.sheetPrimaryBtn, !detailSkillUsable ? styles.disabledAction : null]}
                  >
                    <Text style={styles.sheetPrimaryBtnText}>
                      {detailSkillUsable ? '在当前对话使用' : '当前对话不可用'}
                    </Text>
                  </Pressable>
                </View>
              </View>
            ) : null}
          </SheetPanel>
        </View>
      </Modal>

      {/* 定时执行 /技能 Sheet */}
      <Modal
        visible={Boolean(routineSkill)}
        sheet
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setRoutineSkill(null)}
      >
        <View style={styles.sheetBackdrop}>
          <SheetScrim color={tv.colors.scrim} />
          <Pressable
            feedback="none"
            style={StyleSheet.absoluteFill}
            onPress={() => setRoutineSkill(null)}
            accessible={false}
          />
          <SheetPanel style={styles.sheetCard}>
            <View style={styles.sheetHandle} />
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {routineSkill ? `定时运行 /${routineSkill.slug}` : '定时运行技能'}
              </Text>
              <Pressable
                onPress={() => setRoutineSkill(null)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能定时设置"
                style={styles.modalCloseBtn}
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            <View style={styles.modalFields}>
              <Text style={styles.importHint}>到点推送本机通知，点开即可执行。</Text>
              <View style={styles.presetRow}>
                <Pressable
                  onPress={() => setRoutineDaily(true)}
                  hitSlop={{ top: 5, bottom: 5 }}
                  accessibilityRole="button"
                  accessibilityLabel="设为每日重复"
                  style={[styles.presetChip, routineDaily ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, routineDaily ? styles.presetTextActive : null]}>
                    每日定时
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setRoutineDaily(false)}
                  hitSlop={{ top: 5, bottom: 5 }}
                  accessibilityRole="button"
                  accessibilityLabel="设为单次延时 5 分钟"
                  style={[styles.presetChip, !routineDaily ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, !routineDaily ? styles.presetTextActive : null]}>
                    5 分钟后单次
                  </Text>
                </Pressable>
              </View>

              {routineDaily ? (
                <TextInput
                  value={routineTimeText}
                  onChangeText={setRoutineTimeText}
                  placeholder="24 小时制时间，如 08:30"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.sheetInput}
                  keyboardType="numbers-and-punctuation"
                  maxLength={8}
                  accessibilityLabel="每日触发时间 HH:mm"
                />
              ) : null}
            </View>

            <View style={[styles.modalFooter, HIG_ACTION_ROW]}>
              {__DEV__ && (
                <Pressable
                  onPress={() => void submitSkillRoutine(10)}
                  disabled={routineBusy}
                  accessibilityRole="button"
                  accessibilityLabel="10 秒后测试技能通知"
                  style={styles.sheetSecondaryBtn}
                >
                  <Text style={styles.sheetSecondaryBtnText}>10 秒测试</Text>
                </Pressable>
              )}
              <Pressable
                onPress={() => void submitSkillRoutine()}
                disabled={routineBusy}
                accessibilityRole="button"
                accessibilityLabel="确认保存技能定时"
                style={[styles.sheetPrimaryBtn, routineBusy ? styles.muted : null]}
              >
                <Text style={styles.sheetPrimaryBtnText}>
                  {routineBusy ? '安排中…' : routineDaily ? '开启每日定时' : '5 分钟后触发'}
                </Text>
              </Pressable>
            </View>
          </SheetPanel>
        </View>
      </Modal>
    </>
  );
}
