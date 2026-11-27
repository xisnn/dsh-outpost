/**
 * Rurea × CDS 离线本机工作台（B3 + C1/C2）：
 * - 100% 脱离电脑与大模型 API Key，直接真机可用；
 * - 四个分段面板：沙箱文件浏览/Markdown 预览与编辑、`/` 快捷技能库、离线定时提醒、本机工具直测。
 * - 保持与 dsh AppContext 完全隔离（绝不调用 useApp）。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { AgentDeliverableCard } from '../components/AgentDeliverableCard';
import { AgentHealthChecklistCard } from '../components/AgentHealthChecklistCard';
import { Header } from '../components/Header';
import { MarkdownView } from '../components/MarkdownView';
import { MotionModal as Modal } from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { copyTextToClipboard } from '../components/clipboard';
import { useTheme } from '../design/theme';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type BackgroundDisplayStatus,
  type AgentLocalToolResult,
  type AgentModelSettings,
  type AgentReminder,
  type AgentSkill,
  type AgentSkillCategory,
  type AgentWorkspaceFile,
  type PhoneCapabilities,
} from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import { nextReminderTickMs } from '../core/agentScreenRefresh';
import {
  requestOrOpenNotificationPermission,
  subscribeLivePhoneCapabilities,
} from '../core/agentCapabilities';
import {
  formatDailyTime,
  parseDailyTimeInput,
  type HealthItemAction,
} from '../core/agentR4';
import {
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  formatFileSize,
  formatReminderCountdown,
  setPendingSkillDraft,
} from '../core/agentSkills';

export type WorkspaceTab = 'files' | 'skills' | 'reminders' | 'tools';

const TAB_OPTIONS: Array<SegmentOption<WorkspaceTab>> = [
  { value: 'files', label: '文件' },
  { value: 'skills', label: '技能' },
  { value: 'reminders', label: '提醒' },
  { value: 'tools', label: '自测' },
];

const REMINDER_PRESETS = [
  { label: '10 秒测试', seconds: 10 },
  { label: '5 分钟', seconds: 300 },
  { label: '30 分钟', seconds: 1800 },
  { label: '1 小时', seconds: 3600 },
];

export function AgentWorkspaceScreen({
  active = true,
  initialTab = 'files',
}: {
  active?: boolean;
  initialTab?: WorkspaceTab;
}) {
  const tv = useTheme();
  const nav = useNav();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const [foreground, setForeground] = useState(() => AppState.currentState === 'active');
  const remindersVisible = active && foreground && tab === 'reminders';
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 文件浏览器状态
  const [cwd, setCwd] = useState<string>('');
  const [files, setFiles] = useState<AgentWorkspaceFile[]>([]);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [filePathInput, setFilePathInput] = useState('');
  const [fileContentInput, setFileContentInput] = useState('');
  const [fileIsNew, setFileIsNew] = useState(false);
  const [filePreviewMode, setFilePreviewMode] = useState(true);

  // 技能库状态
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  const [skillModalOpen, setSkillModalOpen] = useState(false);
  const [editingSkill, setEditingSkill] = useState<AgentSkill | null>(null);
  const [skillSlug, setSkillSlug] = useState('');
  const [skillTitle, setSkillTitle] = useState('');
  const [skillDesc, setSkillDesc] = useState('');
  const [skillCategory, setSkillCategory] = useState<AgentSkillCategory>('custom');
  const [skillPrompt, setSkillPrompt] = useState('');
  const [skillBusy, setSkillBusy] = useState(false);

  // 定时提醒状态
  const [reminders, setReminders] = useState<AgentReminder[]>([]);
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderBody, setReminderBody] = useState('');
  const [reminderDelaySec, setReminderDelaySec] = useState(300);
  const [reminderBusy, setReminderBusy] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  // 离线工具直测 & 本机健康自检状态
  const [clipInput, setClipInput] = useState('Rurea 手机工作台剪贴板测试');
  const [webQueryInput, setWebQueryInput] = useState('今天人工智能最新进展');
  const [webUrlInput, setWebUrlInput] = useState('https://kotlinlang.org');
  const [toolBusy, setToolBusy] = useState(false);
  const [toolResult, setToolResult] = useState<AgentLocalToolResult | null>(null);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [modelSettings, setModelSettings] = useState<AgentModelSettings | null>(null);
  const [backgroundStatus, setBackgroundStatus] = useState<BackgroundDisplayStatus | null>(null);

  // 技能定时调度 Modal 状态
  const [routineSkill, setRoutineSkill] = useState<AgentSkill | null>(null);
  const [routineDaily, setRoutineDaily] = useState(true);
  const [routineTimeText, setRoutineTimeText] = useState('08:30');
  const [routineBusy, setRoutineBusy] = useState(false);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((current) => (current === msg ? null : current));
    }, 1800);
  }, []);

  const loadFiles = useCallback(async (dir: string) => {
    setFileBusy(true);
    try {
      const list = await agentClient.listWorkspaceFiles(dir || null);
      setFiles(list);
      setCwd(dir);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setFileBusy(false);
    }
  }, []);

  const loadSkills = useCallback(async () => {
    try {
      setSkills(await agentClient.listSkills());
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const loadReminders = useCallback(async () => {
    try {
      setReminders(await agentClient.listReminders());
      setNowMs(Date.now());
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  const loadHealthState = useCallback(async () => {
    try {
      const [cap, cfg, bg] = await Promise.all([
        agentClient.getPhoneCapabilities().catch(() => null),
        agentClient.getModelSettings().catch(() => null),
        agentClient.backgroundStatus().catch(() => null),
      ]);
      if (cap) setPhone(cap);
      if (cfg) setModelSettings(cfg);
      if (bg) setBackgroundStatus(bg);
    } catch {
      // Optional health checklist metadata.
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    if (tab === 'files') void loadFiles(cwd);
    else if (tab === 'skills') void loadSkills();
    else if (tab === 'tools') void loadHealthState();
  }, [active, tab, cwd, loadFiles, loadSkills, loadHealthState]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    setForeground(AppState.currentState === 'active');
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (remindersVisible) void loadReminders();
  }, [remindersVisible, loadReminders]);

  useEffect(() => {
    if (!active || tab !== 'tools') return;
    return subscribeLivePhoneCapabilities({
      onUpdate: (cap) => setPhone(cap),
      onForeground: () => {
        void loadHealthState();
      },
    });
  }, [active, tab, loadHealthState]);

  useEffect(() => {
    if (!remindersVisible) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = (previousNow?: number) => {
      if (AppState.currentState !== 'active') return;
      const now = Date.now();
      setNowMs(now);
      if (previousNow !== undefined && reminders.some((item) =>
        item.status === 'scheduled' && item.triggerAt > previousNow && item.triggerAt <= now,
      )) {
        void loadReminders();
      }
      const delay = nextReminderTickMs(reminders, now);
      if (delay !== null) timer = setTimeout(() => tick(now), delay);
    };
    tick();
    return () => clearTimeout(timer);
  }, [remindersVisible, reminders, loadReminders]);

  const openFile = useCallback(async (item: AgentWorkspaceFile) => {
    if (item.isDirectory) {
      void loadFiles(item.path);
      return;
    }
    setFileBusy(true);
    try {
      const doc = await agentClient.readWorkspaceFile(item.path);
      setFilePathInput(doc.path);
      setFileContentInput(doc.content);
      setFileIsNew(false);
      setFilePreviewMode(true);
      setFileModalOpen(true);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setFileBusy(false);
    }
  }, [loadFiles]);

  const openNewFile = useCallback(() => {
    const prefix = cwd ? `${cwd}/` : '';
    setFilePathInput(`${prefix}note-${Date.now().toString().slice(-4)}.md`);
    setFileContentInput('# 新笔记\n\n- ');
    setFileIsNew(true);
    setFilePreviewMode(false);
    setFileModalOpen(true);
  }, [cwd]);

  const saveFile = useCallback(async () => {
    const cleanPath = filePathInput.trim();
    if (!cleanPath) {
      setError('请输入相对文件路径');
      return;
    }
    setFileBusy(true);
    try {
      await agentClient.writeWorkspaceFile(cleanPath, fileContentInput);
      setFileModalOpen(false);
      showToast(`已保存 ${cleanPath}`);
      await loadFiles(cwd);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setFileBusy(false);
    }
  }, [cwd, fileContentInput, filePathInput, loadFiles, showToast]);

  const confirmDeleteFile = useCallback((target: string) => {
    if (!target) return;
    Alert.alert('删除工作区文件', `确认删除「${target}」？此操作不可恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setFileBusy(true);
            try {
              await agentClient.deleteWorkspaceFile(target);
              setFileModalOpen(false);
              showToast(`已删除 ${target}`);
              await loadFiles(cwd);
            } catch (failure) {
              setError(String((failure as Error)?.message ?? failure));
            } finally {
              setFileBusy(false);
            }
          })();
        },
      },
    ]);
  }, [cwd, loadFiles, showToast]);

  const openSkillEditor = useCallback((skill?: AgentSkill) => {
    setEditingSkill(skill ?? null);
    setSkillSlug(skill?.slug ?? '');
    setSkillTitle(skill?.title ?? '');
    setSkillDesc(skill?.description ?? '');
    setSkillCategory(skill?.category ?? 'custom');
    setSkillPrompt(skill?.prompt ?? '');
    setSkillModalOpen(true);
  }, []);

  const saveSkill = useCallback(async () => {
    if (!skillSlug.trim() || !skillTitle.trim() || !skillPrompt.trim()) {
      setError('技能标识、名称和指令内容不能为空');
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
      showToast('技能已保存');
      await loadSkills();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [editingSkill, loadSkills, showToast, skillCategory, skillDesc, skillPrompt, skillSlug, skillTitle]);

  const toggleSkillEnabled = useCallback(async (skill: AgentSkill) => {
    setSkillBusy(true);
    try {
      await agentClient.saveSkill({
        id: skill.id,
        slug: skill.slug,
        title: skill.title,
        description: skill.description,
        prompt: skill.prompt,
        category: skill.category,
        toolHints: skill.toolHints,
        enabled: !skill.enabled,
      });
      await loadSkills();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [loadSkills]);

  const removeSkill = useCallback((skill: AgentSkill) => {
    Alert.alert('删除技能', `确认删除技能「/${skill.slug} · ${skill.title}」？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await agentClient.deleteSkill(skill.id);
              showToast('已删除技能');
              await loadSkills();
            } catch (failure) {
              setError(String((failure as Error)?.message ?? failure));
            }
          })();
        },
      },
    ]);
  }, [loadSkills, showToast]);

  const useSkillInChat = useCallback((skill: AgentSkill) => {
    setPendingSkillDraft(skill.prompt);
    nav.pop();
  }, [nav]);

  const openSkillRoutineModal = useCallback((skill: AgentSkill) => {
    setRoutineSkill(skill);
    setRoutineDaily(true);
    setRoutineTimeText('08:30');
    setError(null);
  }, []);

  const submitSkillRoutine = useCallback(
    async (quickTestSeconds?: number) => {
      if (!routineSkill) return;
      const isQuickTest = typeof quickTestSeconds === 'number' && quickTestSeconds > 0;
      const parsedTime = !isQuickTest && routineDaily ? parseDailyTimeInput(routineTimeText) : null;
      if (!isQuickTest && routineDaily && !parsedTime) {
        setError('请输入 24 小时制每日时间，例如 08:30 或 21:15');
        return;
      }
      setRoutineBusy(true);
      setError(null);
      try {
        await agentClient.scheduleSkillRoutine({
          skillSlug: routineSkill.slug,
          title: `定时 · /${routineSkill.slug}`,
          prompt: routineSkill.prompt,
          delaySeconds: isQuickTest ? quickTestSeconds : 300,
          repeatDaily: !isQuickTest && routineDaily,
          dailyHour: parsedTime?.hour ?? null,
          dailyMinute: parsedTime?.minute ?? null,
        });
        setRoutineSkill(null);
        showToast(isQuickTest ? '已安排 10 秒通知自测' : '已安排每日 /技能 自动提醒');
        await loadReminders();
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setRoutineBusy(false);
      }
    },
    [loadReminders, routineDaily, routineSkill, routineTimeText, showToast],
  );

  const handleHealthAction = useCallback(
    (action: HealthItemAction) => {
      switch (action) {
        case 'openModelSettings':
          nav.push('AgentSettings');
          break;
        case 'openAccessibility':
          void agentClient.openAccessibilitySettings().catch((f) => setError(String(f)));
          break;
        case 'openOverlay':
          void agentClient.openOverlaySettings().catch((f) => setError(String(f)));
          break;
        case 'openNotifications':
          void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled))
            .then(() => loadHealthState())
            .catch((f) => setError(String(f)));
          break;
        case 'openBattery':
          void agentClient.openBatteryOptimizationSettings().catch((f) => setError(String(f)));
          break;
        default:
          nav.push('BackgroundDisplay');
          break;
      }
    },
    [loadHealthState, nav, phone?.notificationsEnabled],
  );

  const createReminder = useCallback(async () => {
    const cleanTitle = reminderTitle.trim() || 'Rurea 本地提醒';
    setReminderBusy(true);
    try {
      await agentClient.scheduleReminder(cleanTitle, reminderBody.trim(), reminderDelaySec);
      setReminderTitle('');
      setReminderBody('');
      showToast('已安排本机定时提醒');
      await loadReminders();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setReminderBusy(false);
    }
  }, [loadReminders, reminderBody, reminderDelaySec, reminderTitle, showToast]);

  const cancelReminder = useCallback(async (id: string) => {
    setReminderBusy(true);
    try {
      await agentClient.cancelReminder(id);
      showToast('已取消提醒');
      await loadReminders();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setReminderBusy(false);
    }
  }, [loadReminders, showToast]);

  const runDirectTool = useCallback(async (toolName: string, args?: Record<string, unknown>) => {
    setToolBusy(true);
    try {
      const res = await agentClient.runLocalToolDirect(toolName, args);
      setToolResult(res);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setToolBusy(false);
    }
  }, []);

  const parentDir = cwd.includes('/') ? cwd.slice(0, cwd.lastIndexOf('/')) : '';

  return (
    <View style={styles.root}>
      <Header
        title="手机工作台"
        subtitle="离线本机文件 · 技能 · 提醒 · 工具自测"
        right={
          tab === 'files' ? (
            <Pressable
              onPress={openNewFile}
              accessibilityRole="button"
              accessibilityLabel="新建工作区笔记"
              style={styles.headerActionBtn}
            >
              <Text style={styles.headerActionText}>＋ 新建</Text>
            </Pressable>
          ) : tab === 'skills' ? (
            <Pressable
              onPress={() => openSkillEditor()}
              accessibilityRole="button"
              accessibilityLabel="新建技能"
              style={styles.headerActionBtn}
            >
              <Text style={styles.headerActionText}>＋ 技能</Text>
            </Pressable>
          ) : null
        }
      />

      <View style={styles.segmentWrap}>
        <SlideSegmented<WorkspaceTab>
          options={TAB_OPTIONS}
          value={tab}
          onChange={(next) => {
            setError(null);
            setTab(next);
          }}
          accessibilityLabel="切换工作台标签"
        />
      </View>

      {toast ? (
        <View style={styles.toastBanner}>
          <Text style={styles.toastText}>{toast}</Text>
        </View>
      ) : null}

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
      >
        {tab === 'files' ? (
          <View style={styles.section}>
            <View style={styles.pathBar}>
              <Text style={styles.pathText} numberOfLines={1}>
                目录：{cwd ? `/${cwd}` : '/（工作区根目录）'}
              </Text>
              {cwd ? (
                <Pressable
                  onPress={() => void loadFiles(parentDir)}
                  accessibilityRole="button"
                  accessibilityLabel="返回上级目录"
                  style={styles.smallPill}
                >
                  <Text style={styles.smallPillText}>返回上级</Text>
                </Pressable>
              ) : null}
            </View>

            {files.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>
                  {fileBusy ? '正在读取工作区…' : '当前目录为空'}
                </Text>
                <Text style={styles.emptyHint}>
                  可点击右上角「＋ 新建」创建离线 Markdown 笔记或供 Agent 读取的文档。
                </Text>
              </View>
            ) : (
              files.map((item) => {
                const extension = /\.([^.]+)$/.exec(item.name.toLowerCase())?.[1];
                if (!item.isDirectory && (extension === 'docx' || extension === 'xlsx' || extension === 'pptx' || extension === 'pdf')) {
                  return (
                    <AgentDeliverableCard
                      key={item.path}
                      deliverable={{
                        relativePath: item.path,
                        name: item.name,
                        kind: extension,
                        sizeBytes: item.size,
                        summary: extension === 'pdf'
                          ? 'PDF 文档'
                          : item.updatedAt ? `更新 ${formatShortTime(item.updatedAt)}` : '',
                      }}
                      onDelete={() => confirmDeleteFile(item.path)}
                    />
                  );
                }
                return (
                  <Pressable
                    key={item.path}
                    onPress={() => void openFile(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`${item.isDirectory ? '打开目录' : '查看文件'} ${item.name}`}
                    style={styles.itemCard}
                  >
                    <View style={styles.itemIconBox}>
                      <Text style={styles.itemIcon}>{item.isDirectory ? '📁' : '📄'}</Text>
                    </View>
                    <View style={styles.itemMain}>
                      <Text style={styles.itemTitle} numberOfLines={1}>
                        {item.name}
                      </Text>
                      <Text style={styles.itemMeta}>
                        {item.isDirectory ? '目录' : formatFileSize(item.size)}
                        {item.updatedAt ? ` · ${formatShortTime(item.updatedAt)}` : ''}
                      </Text>
                    </View>
                    <Text style={styles.chevron}>›</Text>
                  </Pressable>
                );
              })
            )}
          </View>
        ) : null}

        {tab === 'skills' ? (
          <View style={styles.section}>
            {skills.map((skill) => (
              <View key={skill.id} style={styles.skillCard}>
                <View style={styles.skillHead}>
                  <View style={styles.slugBadge}>
                    <Text style={styles.slugBadgeText}>/{skill.slug}</Text>
                  </View>
                  <Text style={styles.skillTitle} numberOfLines={1}>
                    {skill.title}
                  </Text>
                  <View style={styles.tagPill}>
                    <Text style={styles.tagText}>
                      {SKILL_CATEGORY_LABELS[skill.category] ?? '自定义'}
                    </Text>
                  </View>
                  {skill.builtin ? (
                    <View style={styles.tagPill}>
                      <Text style={styles.tagText}>内置</Text>
                    </View>
                  ) : null}
                </View>

                {skill.description ? (
                  <Text style={styles.skillDesc}>{skill.description}</Text>
                ) : null}
                <Text style={styles.skillPromptPreview} numberOfLines={2}>
                  {skill.prompt}
                </Text>

                <View style={styles.skillActions}>
                  <Pressable
                    onPress={() => useSkillInChat(skill)}
                    accessibilityRole="button"
                    accessibilityLabel={`填入对话 ${skill.title}`}
                    style={styles.primaryMiniBtn}
                  >
                    <Text style={styles.primaryMiniText}>填入对话</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openSkillRoutineModal(skill)}
                    accessibilityRole="button"
                    accessibilityLabel={`定时执行技能 ${skill.title}`}
                    style={styles.secondaryMiniBtn}
                  >
                    <Text style={styles.secondaryMiniText}>定时</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void toggleSkillEnabled(skill)}
                    disabled={skillBusy}
                    accessibilityRole="button"
                    accessibilityLabel={`${skill.enabled ? '停用' : '启用'}技能 ${skill.title}`}
                    style={styles.secondaryMiniBtn}
                  >
                    <Text style={styles.secondaryMiniText}>
                      {skill.enabled ? '已启用' : '已停用'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openSkillEditor(skill)}
                    accessibilityRole="button"
                    accessibilityLabel={`编辑技能 ${skill.title}`}
                    style={styles.secondaryMiniBtn}
                  >
                    <Text style={styles.secondaryMiniText}>编辑</Text>
                  </Pressable>
                  {!skill.builtin ? (
                    <Pressable
                      onPress={() => removeSkill(skill)}
                      accessibilityRole="button"
                      accessibilityLabel={`删除技能 ${skill.title}`}
                      style={styles.dangerMiniBtn}
                    >
                      <Text style={styles.dangerMiniText}>删除</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            ))}
          </View>
        ) : null}

        {tab === 'reminders' ? (
          <View style={styles.section}>
            <View style={styles.formCard}>
              <Text style={styles.formHeading}>安排离线本机提醒</Text>
              <TextInput
                value={reminderTitle}
                onChangeText={setReminderTitle}
                placeholder="提醒标题（例如：喝水 / 查看测试结果）"
                placeholderTextColor={tv.colors.textTertiary}
                style={styles.input}
                maxLength={80}
              />
              <TextInput
                value={reminderBody}
                onChangeText={setReminderBody}
                placeholder="补充备注（可选）"
                placeholderTextColor={tv.colors.textTertiary}
                style={styles.input}
                maxLength={200}
              />
              <View style={styles.presetRow}>
                {REMINDER_PRESETS.map((preset) => {
                  const selected = reminderDelaySec === preset.seconds;
                  return (
                    <Pressable
                      key={preset.seconds}
                      onPress={() => setReminderDelaySec(preset.seconds)}
                      accessibilityRole="button"
                      accessibilityLabel={`选择提醒时间 ${preset.label}`}
                      style={[styles.presetChip, selected ? styles.presetChipActive : null]}
                    >
                      <Text style={[styles.presetText, selected ? styles.presetTextActive : null]}>
                        {preset.label}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              <Pressable
                onPress={() => void createReminder()}
                disabled={reminderBusy}
                accessibilityRole="button"
                accessibilityLabel="创建本地提醒"
                style={[styles.primaryBtn, reminderBusy ? styles.muted : null]}
              >
                <Text style={styles.primaryBtnText}>
                  {reminderBusy ? '安排中…' : '创建本地通知提醒'}
                </Text>
              </Pressable>
            </View>

            {reminders.length === 0 ? (
              <View style={styles.emptyCard}>
                <Text style={styles.emptyTitle}>暂无提醒记录</Text>
                <Text style={styles.emptyHint}>
                  可先点「10 秒测试」体验离线本机闹钟通知触发（无需联网或 API Key）。
                </Text>
              </View>
            ) : (
              reminders.map((item) => {
                const countdown = formatReminderCountdown(item.triggerAt, item.status, nowMs);
                const isScheduled = item.status === 'scheduled';
                const dailyClock = item.repeatDaily
                  ? formatDailyTime(item.dailyHour, item.dailyMinute)
                  : null;
                return (
                  <View key={item.id} style={styles.itemCard}>
                    <View style={styles.itemMain}>
                      <View style={styles.reminderTitleRow}>
                        <Text style={styles.itemTitle} numberOfLines={1}>
                          {item.title}
                        </Text>
                        {item.skillSlug ? (
                          <View style={styles.slugBadge}>
                            <Text style={styles.slugBadgeText}>/{item.skillSlug}</Text>
                          </View>
                        ) : null}
                        {dailyClock ? (
                          <View style={styles.tagPill}>
                            <Text style={styles.tagText}>每日 {dailyClock}</Text>
                          </View>
                        ) : null}
                      </View>
                      {item.body ? (
                        <Text style={styles.itemMeta} numberOfLines={2}>
                          {item.body}
                        </Text>
                      ) : null}
                      <Text
                        style={[
                          styles.countdownLine,
                          isScheduled ? { color: tv.colors.brand } : null,
                        ]}
                      >
                        {countdown} · {formatShortTime(item.triggerAt)}
                      </Text>
                    </View>
                    {isScheduled ? (
                      <Pressable
                        onPress={() => void cancelReminder(item.id)}
                        disabled={reminderBusy}
                        accessibilityRole="button"
                        accessibilityLabel={`取消提醒 ${item.title}`}
                        style={styles.dangerMiniBtn}
                      >
                        <Text style={styles.dangerMiniText}>取消</Text>
                      </Pressable>
                    ) : null}
                  </View>
                );
              })
            )}
          </View>
        ) : null}

        {tab === 'tools' ? (
          <View style={styles.section}>
            <View style={styles.formCard}>
              <Text style={styles.formHeading}>免 API Key 本机工具直测</Text>
              <Text style={styles.emptyHint}>
                不经过云端大模型，直接触发底层原生能力并观察结构化返回与耗时。
              </Text>
              <View style={styles.toolBtnGrid}>
                <Pressable
                  onPress={() => void runDirectTool('phone_device_info')}
                  disabled={toolBusy}
                  accessibilityRole="button"
                  accessibilityLabel="直测查看手机状态"
                  style={styles.toolTestBtn}
                >
                  <Text style={styles.toolTestText}>◐ 手机状态</Text>
                </Pressable>
                <Pressable
                  onPress={() => void runDirectTool('phone_clipboard_read')}
                  disabled={toolBusy}
                  accessibilityRole="button"
                  accessibilityLabel="直测读取剪贴板"
                  style={styles.toolTestBtn}
                >
                  <Text style={styles.toolTestText}>⎘ 读剪贴板</Text>
                </Pressable>
                <Pressable
                  onPress={() => void runDirectTool('memory_search', { query: '' })}
                  disabled={toolBusy}
                  accessibilityRole="button"
                  accessibilityLabel="直测检索本机记忆"
                  style={styles.toolTestBtn}
                >
                  <Text style={styles.toolTestText}>⌕ 查记忆库</Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    void runDirectTool('phone_share', {
                      subject: 'Rurea 自测',
                      text: clipInput.trim() || '来自 Rurea 手机工作台的分享测试',
                    })
                  }
                  disabled={toolBusy}
                  accessibilityRole="button"
                  accessibilityLabel="直测调起系统分享"
                  style={styles.toolTestBtn}
                >
                  <Text style={styles.toolTestText}>⤴ 系统分享</Text>
                </Pressable>
              </View>

              <View style={styles.clipWriteRow}>
                <TextInput
                  value={clipInput}
                  onChangeText={setClipInput}
                  placeholder="输入要写入剪贴板或分享的文本"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={[styles.input, { flex: 1 }]}
                />
                <Pressable
                  onPress={() =>
                    void runDirectTool('phone_clipboard_write', { text: clipInput })
                  }
                  disabled={toolBusy || !clipInput.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="直测写入剪贴板"
                  style={styles.primaryMiniBtn}
                >
                  <Text style={styles.primaryMiniText}>写入剪贴板</Text>
                </Pressable>
              </View>

              <View style={styles.clipWriteRow}>
                <TextInput
                  value={webQueryInput}
                  onChangeText={setWebQueryInput}
                  placeholder="输入关键词直测 web_search"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={[styles.input, { flex: 1 }]}
                />
                <Pressable
                  onPress={() =>
                    void runDirectTool('web_search', { query: webQueryInput, count: 3 })
                  }
                  disabled={toolBusy || !webQueryInput.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="直测联网搜索"
                  style={styles.secondaryMiniBtn}
                >
                  <Text style={styles.secondaryMiniText}>🌐 直测搜索</Text>
                </Pressable>
              </View>

              <View style={styles.clipWriteRow}>
                <TextInput
                  value={webUrlInput}
                  onChangeText={setWebUrlInput}
                  placeholder="输入 https:// 网址直测 web_fetch"
                  placeholderTextColor={tv.colors.textTertiary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  style={[styles.input, { flex: 1 }]}
                />
                <Pressable
                  onPress={() =>
                    void runDirectTool('web_fetch', { url: webUrlInput, maxChars: 4000 })
                  }
                  disabled={toolBusy || !webUrlInput.trim()}
                  accessibilityRole="button"
                  accessibilityLabel="直测读取网页正文"
                  style={styles.secondaryMiniBtn}
                >
                  <Text style={styles.secondaryMiniText}>◪ 读网页</Text>
                </Pressable>
              </View>
            </View>

            {toolResult ? (
              <View style={styles.resultCard}>
                <View style={styles.resultHead}>
                  <Text style={styles.resultTitle}>
                    {toolResult.toolName} · {toolResult.status}
                  </Text>
                  <View style={styles.resultMetaRow}>
                    <Text style={styles.resultLatency}>{toolResult.latencyMs}ms</Text>
                    <Pressable
                      onPress={() => {
                        copyTextToClipboard(toolResult.content);
                        showToast('已复制返回内容');
                      }}
                      accessibilityRole="button"
                      accessibilityLabel="复制直测结果"
                      style={styles.smallPill}
                    >
                      <Text style={styles.smallPillText}>复制</Text>
                    </Pressable>
                  </View>
                </View>
                <Text style={styles.resultCode} selectable>
                  {toolResult.content}
                </Text>
              </View>
            ) : null}

            <AgentHealthChecklistCard
              modelConfigured={Boolean(modelSettings?.hasKey && modelSettings.model)}
              modelSummary={
                modelSettings?.hasKey && modelSettings.model ? modelSettings.model : null
              }
              phone={phone}
              background={backgroundStatus}
              onAction={handleHealthAction}
              onRefresh={() => void loadHealthState()}
            />
          </View>
        ) : null}
      </ScrollView>

      {/* 文件查看 / 编辑 Modal */}
      <Modal
        visible={fileModalOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setFileModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {fileIsNew ? '新建工作区文件' : filePathInput}
              </Text>
              <Pressable
                onPress={() => setFileModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭文件弹窗"
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            {fileIsNew ? (
              <TextInput
                value={filePathInput}
                onChangeText={setFilePathInput}
                placeholder="相对路径（如 notes/todo.md）"
                placeholderTextColor={tv.colors.textTertiary}
                style={styles.input}
                autoCapitalize="none"
              />
            ) : (
              <View style={styles.modeRow}>
                <Pressable
                  onPress={() => setFilePreviewMode(true)}
                  style={[styles.presetChip, filePreviewMode ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, filePreviewMode ? styles.presetTextActive : null]}>
                    Markdown 预览
                  </Text>
                </Pressable>
                <Pressable
                  onPress={() => setFilePreviewMode(false)}
                  style={[styles.presetChip, !filePreviewMode ? styles.presetChipActive : null]}
                >
                  <Text style={[styles.presetText, !filePreviewMode ? styles.presetTextActive : null]}>
                    编辑源码
                  </Text>
                </Pressable>
              </View>
            )}

            <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
              {filePreviewMode && !fileIsNew ? (
                <MarkdownView text={fileContentInput} inset={false} />
              ) : (
                <TextInput
                  value={fileContentInput}
                  onChangeText={setFileContentInput}
                  multiline
                  textAlignVertical="top"
                  placeholder="输入文本或 Markdown 内容…"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.editorInput}
                />
              )}
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => {
                  copyTextToClipboard(fileContentInput);
                  showToast('已复制文件内容');
                }}
                style={styles.secondaryMiniBtn}
              >
                <Text style={styles.secondaryMiniText}>复制</Text>
              </Pressable>
              {!fileIsNew ? (
                <Pressable onPress={() => confirmDeleteFile(filePathInput.trim())} style={styles.dangerMiniBtn}>
                  <Text style={styles.dangerMiniText}>删除</Text>
                </Pressable>
              ) : null}
              {(!filePreviewMode || fileIsNew) ? (
                <Pressable
                  onPress={() => void saveFile()}
                  disabled={fileBusy}
                  style={styles.primaryMiniBtn}
                >
                  <Text style={styles.primaryMiniText}>
                    {fileBusy ? '保存中…' : '保存文件'}
                  </Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        </View>
      </Modal>

      {/* 技能编辑 Modal */}
      <Modal
        visible={skillModalOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setSkillModalOpen(false)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle}>
                {editingSkill ? `编辑 /${editingSkill.slug}` : '新建快捷技能'}
              </Text>
              <Pressable
                onPress={() => setSkillModalOpen(false)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能编辑"
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            <ScrollView style={styles.modalBody} keyboardShouldPersistTaps="handled">
              <View style={styles.modalFields}>
                <TextInput
                  value={skillSlug}
                  onChangeText={setSkillSlug}
                  editable={!editingSkill?.builtin}
                  placeholder="命令触发词（英文数字，如 summary）"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.input}
                  autoCapitalize="none"
                />
                <TextInput
                  value={skillTitle}
                  onChangeText={setSkillTitle}
                  placeholder="技能标题"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.input}
                />
                <TextInput
                  value={skillDesc}
                  onChangeText={setSkillDesc}
                  placeholder="简短说明（可选）"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.input}
                />
                <View style={styles.presetRow}>
                  {SKILL_CATEGORIES.map((cat) => (
                    <Pressable
                      key={cat}
                      onPress={() => setSkillCategory(cat)}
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
                  placeholder="选择该技能时填充给 Rurea 的执行指令…"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.editorInput}
                />
              </View>
            </ScrollView>

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => void saveSkill()}
                disabled={skillBusy}
                style={styles.primaryMiniBtn}
              >
                <Text style={styles.primaryMiniText}>
                  {skillBusy ? '保存中…' : '保存技能'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* 定时执行 /技能 Modal */}
      <Modal
        visible={Boolean(routineSkill)}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setRoutineSkill(null)}
      >
        <View style={styles.modalBackdrop}>
          <View style={styles.modalCard}>
            <View style={styles.modalHead}>
              <Text style={styles.modalTitle} numberOfLines={1}>
                {routineSkill ? `定时运行 /${routineSkill.slug}` : '定时运行技能'}
              </Text>
              <Pressable
                onPress={() => setRoutineSkill(null)}
                accessibilityRole="button"
                accessibilityLabel="关闭技能定时设置"
              >
                <Text style={styles.modalClose}>关闭</Text>
              </Pressable>
            </View>

            <View style={styles.modalFields}>
              <Text style={styles.skillDesc}>
                到点后系统会推送离线通知；点开通知即可自动填入该技能指令并一键执行。
              </Text>
              <View style={styles.presetRow}>
                <Pressable
                  onPress={() => setRoutineDaily(true)}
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
                  placeholder="24 小时制时间，如 08:30 或 21:00"
                  placeholderTextColor={tv.colors.textTertiary}
                  style={styles.input}
                  keyboardType="numbers-and-punctuation"
                  maxLength={8}
                  accessibilityLabel="每日触发时间 HH:mm"
                />
              ) : null}
            </View>

            <View style={styles.modalFooter}>
              <Pressable
                onPress={() => void submitSkillRoutine(10)}
                disabled={routineBusy}
                accessibilityRole="button"
                accessibilityLabel="10 秒后测试技能通知"
                style={styles.secondaryMiniBtn}
              >
                <Text style={styles.secondaryMiniText}>10 秒测试</Text>
              </Pressable>
              <Pressable
                onPress={() => void submitSkillRoutine()}
                disabled={routineBusy}
                accessibilityRole="button"
                accessibilityLabel="确认保存技能定时"
                style={styles.primaryMiniBtn}
              >
                <Text style={styles.primaryMiniText}>
                  {routineBusy ? '安排中…' : routineDaily ? '开启每日定时' : '5 分钟后触发'}
                </Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    headerActionBtn: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
      justifyContent: 'center',
      alignItems: 'center',
    },
    headerActionText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600' },
    segmentWrap: {
      paddingHorizontal: tv.layout.screenPadding,
      paddingTop: tv.space.sm,
      paddingBottom: tv.space.xs,
    },
    toastBanner: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.xs,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: tv.radius.sm,
      backgroundColor: C.successWash,
    },
    toastText: { color: C.success, fontSize: tv.type.xs, fontWeight: '600' },
    errorBanner: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.xs,
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: tv.radius.sm,
      backgroundColor: C.dangerWash,
    },
    errorText: { color: C.danger, fontSize: tv.type.xs },
    scroll: { flex: 1 },
    scrollContent: {
      paddingHorizontal: tv.layout.screenPadding,
      paddingTop: tv.space.sm,
      paddingBottom: tv.space.xxl,
      gap: tv.space.sm,
    },
    section: { gap: tv.space.sm },
    pathBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    pathText: { flex: 1, color: C.textSecondary, fontSize: tv.type.xs, fontFamily: 'monospace' },
    smallPill: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    smallPillText: { color: C.text, fontSize: tv.type.micro + 0.5, fontWeight: '600' },
    emptyCard: {
      padding: tv.space.lg,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    emptyTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    emptyHint: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.45 },
    itemCard: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    itemIconBox: {
      width: 34,
      height: 34,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    itemIcon: { fontSize: 16 },
    itemMain: { flex: 1, minWidth: 0, gap: 2 },
    itemTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    itemMeta: { color: C.textTertiary, fontSize: tv.type.micro + 0.5 },
    chevron: { color: C.textTertiary, fontSize: 18 },
    skillCard: {
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    skillHead: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
    slugBadge: {
      paddingHorizontal: 8,
      paddingVertical: 2,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
    },
    slugBadgeText: { color: C.brand, fontSize: tv.type.micro + 1, fontWeight: '700' },
    skillTitle: { flex: 1, color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    tagPill: {
      paddingHorizontal: 7,
      paddingVertical: 2,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    tagText: { color: C.textTertiary, fontSize: tv.type.micro },
    skillDesc: { color: C.textSecondary, fontSize: tv.type.xs },
    skillPromptPreview: {
      color: C.textTertiary,
      fontSize: tv.type.micro + 0.5,
      lineHeight: (tv.type.micro + 0.5) * 1.45,
    },
    skillActions: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    primaryMiniBtn: {
      minHeight: 32,
      paddingHorizontal: 12,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brand,
      justifyContent: 'center',
      alignItems: 'center',
    },
    primaryMiniText: { color: C.onBrand, fontSize: tv.type.xs, fontWeight: '600' },
    secondaryMiniBtn: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      justifyContent: 'center',
      alignItems: 'center',
    },
    secondaryMiniText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
    dangerMiniBtn: {
      minHeight: 32,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.dangerWash,
      justifyContent: 'center',
      alignItems: 'center',
    },
    dangerMiniText: { color: C.danger, fontSize: tv.type.xs, fontWeight: '600' },
    formCard: {
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 10,
    },
    formHeading: { color: C.text, fontSize: tv.type.sm, fontWeight: '700' },
    input: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.xs + 1,
      paddingHorizontal: 10,
      paddingVertical: 8,
    },
    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    presetChip: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    presetChipActive: { backgroundColor: C.brandWash },
    presetText: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500' },
    presetTextActive: { color: C.brand, fontWeight: '600' },
    primaryBtn: {
      minHeight: 40,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    countdownLine: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '600', marginTop: 2 },
    toolBtnGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    toolTestBtn: {
      minHeight: 38,
      paddingHorizontal: 12,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      justifyContent: 'center',
      alignItems: 'center',
    },
    toolTestText: { color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    clipWriteRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    resultCard: {
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    resultHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    resultTitle: { color: C.text, fontSize: tv.type.xs, fontWeight: '700' },
    resultMetaRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    resultLatency: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontVariant: ['tabular-nums'],
    },
    resultCode: {
      color: C.textSecondary,
      fontSize: tv.type.micro + 0.5,
      lineHeight: (tv.type.micro + 0.5) * 1.5,
      fontFamily: 'monospace',
    },
    modalBackdrop: {
      flex: 1,
      justifyContent: 'center',
      backgroundColor: C.scrim,
      padding: tv.space.lg,
    },
    modalCard: {
      maxHeight: '84%',
      borderRadius: tv.radius.xl,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: tv.space.md,
      gap: 10,
    },
    modalHead: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    modalTitle: { flex: 1, color: C.text, fontSize: tv.type.base, fontWeight: '700' },
    modalClose: { color: C.textTertiary, fontSize: tv.type.xs, fontWeight: '600' },
    modeRow: { flexDirection: 'row', gap: 8 },
    modalBody: { maxHeight: 360 },
    modalFields: { gap: 8 },
    editorInput: {
      minHeight: 160,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      lineHeight: (tv.type.xs + 0.5) * 1.5,
      fontFamily: 'monospace',
      padding: 10,
    },
    modalFooter: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'flex-end',
      gap: 8,
    },
    reminderTitleRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      flexWrap: 'wrap',
    },
    muted: { opacity: 0.5 },
  });
}
