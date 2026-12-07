/**
 * Rurea × CDS 离线本机工作台（B3 + C1/C2）：
 * - 100% 脱离电脑与大模型 API Key，直接真机可用；
 * - 四个分段面板：沙箱文件浏览/Markdown 预览与编辑、`/` 快捷技能库、离线定时提醒、本机工具直测。
 */
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { pick, types, isErrorWithCode, errorCodes } from '@react-native-documents/picker';

import {BuddyFileLibrary} from '../components/BuddyFileLibrary';
import { AgentDeliverableCard } from '../components/AgentDeliverableCard';
import { AgentScheduledTasksPanel } from '../components/AgentScheduledTasksPanel';
import { AgentHealthChecklistCard } from '../components/AgentHealthChecklistCard';
import { Header } from '../components/Header';
import { MarkdownView } from '../components/MarkdownView';
import {
  MotionModal as Modal,
  SheetContentScrollView,
  SheetPanel,
  SheetScrim,
} from '../components/MotionModal';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OpticalCapsule } from '../components/OpticalCapsule';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { copyTextToClipboard } from '../components/clipboard';
import { useTheme } from '../design/theme';
import {
  HIG_ACTION_ROW,
  HIG_GROUP_RADIUS,
  HIG_ICON_ROW_DIVIDER_INSET,
  HIG_ICON_TILE_RADIUS,
  HIG_ICON_TILE_SIZE,
  HIG_INSET_MARGIN,
  HIG_ROW_MIN_HEIGHT,
  HIG_ROW_PADDING_H,
  HIG_ROW_TITLE_SIZE,
  HIG_ROW_VALUE_SIZE,
  HIG_SECTION_HEADER_SIZE,
  higConcentricRadius,
} from '../design/higLayout';
import { capsuleContainerStyle, capsuleTextStyle } from '../rurea/capsuleOptics';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type BackgroundDisplayStatus,
  type AgentLocalToolResult,
  type AgentModelSettings,
  type AgentSkill,
  type AgentSkillCategory,
  type SkillImportPreview,
  type AgentWorkspaceFile,
  type PhoneCapabilities,
} from '../core/agent';
import { formatShortTime } from '../core/agentPersistence';
import {
  requestOrOpenNotificationPermission,
  subscribeLivePhoneCapabilities,
} from '../core/agentCapabilities';
import {
  parseDailyTimeInput,
  type HealthItemAction,
} from '../core/agentR4';
import {
  canUseSkillInBuddy,
  SKILL_CATEGORIES,
  SKILL_CATEGORY_LABELS,
  formatFileSize,
  setPendingSkillDraft,
  applySkillToDraft,
} from '../core/agentSkills';

export type WorkspaceTab = 'files' | 'skills' | 'reminders' | 'tools';

const TAB_OPTIONS: Array<SegmentOption<WorkspaceTab>> = [
  { value: 'files', label: '文件' },
  { value: 'skills', label: '技能' },
  { value: 'reminders', label: '定时任务' },
  { value: 'tools', label: '自测' },
];

const SKILL_IMPORT_MODE_OPTIONS: Array<SegmentOption<'markdown' | 'zip' | 'github'>> = [
  { value: 'markdown', label: 'SKILL.md' },
  { value: 'zip', label: 'ZIP 包' },
  { value: 'github', label: 'GitHub' },
];

const SKILL_SCOPE_OPTIONS: Array<SegmentOption<'global' | 'buddy'>> = [
  { value: 'global', label: '全局可用' },
  { value: 'buddy', label: '绑定伙伴' },
];

const SHEET_OUTER_RADIUS = 28;
const SHEET_INNER_RADIUS = higConcentricRadius(SHEET_OUTER_RADIUS, HIG_INSET_MARGIN);

const REMINDER_PRESETS = [
  { label: '10 秒测试', seconds: 10 },
  { label: '5 分钟', seconds: 300 },
  { label: '30 分钟', seconds: 1800 },
  { label: '1 小时', seconds: 3600 },
];

export function AgentWorkspaceScreen({
  active = true,
  initialTab = 'files',
  manageAllSkills = true,
}: {
  active?: boolean;
  initialTab?: WorkspaceTab;
  manageAllSkills?: boolean;
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const [tab, setTab] = useState<WorkspaceTab>(initialTab);
  const showWorkspaceSwitcher = initialTab !== 'skills';
  const [foreground, setForeground] = useState(() => AppState.currentState === 'active');
  const remindersVisible = active && foreground && tab === 'reminders';
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // 文件浏览器状态
  const [cwd, setCwd] = useState<string>('');
  const [files, setFiles] = useState<AgentWorkspaceFile[]>([]);
  const [fileBusy, setFileBusy] = useState(false);
  const [fileOwner, setFileOwner] = useState<string>();
  const currentOwner = useRef<string | undefined>(undefined);
  const scopePath = useCallback((path: string) => fileOwner ? '@library/' + fileOwner + '/' + path : path, [fileOwner]);
  const selectOwner = useCallback((owner: string) => {
    if (currentOwner.current === owner) return;
    currentOwner.current = owner;
    setFileOwner(owner);
    setCwd('');
    setFiles([]);
    setFileModalOpen(false);
    setError(null);
  }, []);
  const [fileModalOpen, setFileModalOpen] = useState(false);
  const [filePathInput, setFilePathInput] = useState('');
  const [fileContentInput, setFileContentInput] = useState('');
  const [fileIsNew, setFileIsNew] = useState(false);
  const [filePreviewMode, setFilePreviewMode] = useState(true);

  // 技能库状态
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
  const [skillBuddies, setSkillBuddies] = useState<Array<{id: string; title: string}>>([]);
  const [skillScopeTarget, setSkillScopeTarget] = useState<AgentSkill | null>(null);
  const [skillPreview, setSkillPreview] = useState<{skill: AgentSkill; markdown: string; files: string[]} | null>(null);
  const [skillPreviewOpen, setSkillPreviewOpen] = useState(false);
  const [skillPreviewBusy, setSkillPreviewBusy] = useState(false);

  // 定时提醒状态
  const [reminderTitle, setReminderTitle] = useState('');
  const [reminderBody, setReminderBody] = useState('');
  const [reminderDelaySec, setReminderDelaySec] = useState(300);
  const [reminderBusy, setReminderBusy] = useState(false);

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
      const list = await agentClient.listWorkspaceFiles(scopePath(dir) || null);
      if (currentOwner.current !== fileOwner) return;
      setFiles(list);
      setCwd(dir);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      if (currentOwner.current === fileOwner) setFileBusy(false);
    }
  }, [fileOwner, scopePath]);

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
          .map((session) => ({id: session.id, title: session.title})),
      );
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [manageAllSkills]);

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
    if (!active || tab !== 'tools') return;
    return subscribeLivePhoneCapabilities({
      onUpdate: (cap) => setPhone(cap),
      onForeground: () => {
        void loadHealthState();
      },
    });
  }, [active, tab, loadHealthState]);

  const openFile = useCallback(async (item: AgentWorkspaceFile) => {
    if (item.isDirectory) {
      void loadFiles(item.path);
      return;
    }
    setFileBusy(true);
    try {
      const doc = await agentClient.readWorkspaceFile(scopePath(item.path));
      if (currentOwner.current !== fileOwner) return;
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
  }, [fileOwner, loadFiles, scopePath]);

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
      await agentClient.writeWorkspaceFile(scopePath(cleanPath), fileContentInput);
      setFileModalOpen(false);
      showToast(`已保存 ${cleanPath}`);
      await loadFiles(cwd);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setFileBusy(false);
    }
  }, [cwd, fileContentInput, filePathInput, loadFiles, scopePath, showToast]);

  const confirmDeleteFile = useCallback((target: string) => {
    if (!target) return;
    showDialog('删除工作区文件', `确认删除「${target}」？此操作不可恢复。`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            setFileBusy(true);
            try {
              await agentClient.deleteWorkspaceFile(scopePath(target));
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
  }, [showDialog, cwd, loadFiles, scopePath, showToast]);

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
      const updated = await agentClient.setSkillEnabled(skill.id, !skill.enabled);
      setSkillPreview((previous) => previous?.skill.id === updated.id ? {...previous, skill: updated} : previous);
      await loadSkills();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [loadSkills]);

  const removeSkill = useCallback((skill: AgentSkill) => {
    showDialog('删除技能', `确认删除技能「/${skill.slug} · ${skill.title}」？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => {
          void (async () => {
            try {
              await agentClient.deleteSkill(skill.id);
              showToast('已删除技能');
              setSkillPreviewOpen(false);
              setSkillPreview(null);
              await loadSkills();
            } catch (failure) {
              setError(String((failure as Error)?.message ?? failure));
            }
          })();
        },
      },
    ]);
  }, [showDialog, loadSkills, showToast]);

  const prepareSkillImport = useCallback(async (prepare: () => Promise<SkillImportPreview>) => {
    if (skillScope === 'buddy' && !skillBuddyId) {
      setError('请选择要绑定的伙伴');
      return;
    }
    setSkillBusy(true);
    setError(null);
    try {
      setSkillImportPreview(await prepare());
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [skillBuddyId, skillScope]);

  const installPreparedSkill = useCallback(async () => {
    if (!skillImportPreview) return;
    setSkillBusy(true);
    setError(null);
    try {
      await agentClient.installPreparedSkill(
        skillImportPreview.token,
        skillScope,
        skillScope === 'buddy' ? skillBuddyId : undefined,
      );
      setSkillImportPreview(null);
      setSkillImportOpen(false);
      setSkillImportUrl('');
      showToast('技能已安装');
      await loadSkills();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [loadSkills, showToast, skillBuddyId, skillImportPreview, skillScope]);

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
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [prepareSkillImport, skillImportMode]);

  const importSkillFromUrl = useCallback(() => {
    const url = skillImportUrl.trim();
    if (!url) {
      setError('请输入 GitHub 技能链接');
      return;
    }
    void prepareSkillImport(() => agentClient.previewSkillUrl(url));
  }, [prepareSkillImport, skillImportUrl]);

  const openSkillPreview = useCallback(async (skill: AgentSkill) => {
    setSkillPreviewBusy(true);
    try {
      const preview = await agentClient.previewSkill(skill.id);
      setSkillPreview(preview);
      setSkillPreviewOpen(true);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillPreviewBusy(false);
    }
  }, []);

  const saveSkillScope = useCallback(async (scope: 'global' | 'buddy', buddyId?: string) => {
    if (!skillScopeTarget) return;
    if (scope === 'buddy' && !buddyId) {
      setError('请选择要绑定的伙伴');
      return;
    }
    setSkillBusy(true);
    try {
      const updated = await agentClient.setSkillScope(skillScopeTarget.id, scope, scope === 'buddy' ? buddyId : undefined);
      setSkillPreview((previous) => previous?.skill.id === updated.id ? {...previous, skill: updated} : previous);
      setSkillScopeTarget(null);
      await loadSkills();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setSkillBusy(false);
    }
  }, [loadSkills, skillScopeTarget]);

  const getCurrentVisibleSkill = useCallback(async (id: string) => {
    const sessions = await agentClient.sessions();
    const activeSession = sessions.sessions.find((session) => session.id === sessions.activeSessionId);
    const buddyId = activeSession?.buddyId ?? null;
    const skill = (await agentClient.listSkillsForBuddy(buddyId)).find((row) => row.id === id);
    return skill && canUseSkillInBuddy(skill, buddyId) ? skill : null;
  }, []);

  const useSkillInChat = useCallback(async (skill: AgentSkill) => {
    try {
      const visibleSkill = await getCurrentVisibleSkill(skill.id);
      if (!visibleSkill) {
        setError('此技能未启用，或当前对话不可见');
        return;
      }
      setPendingSkillDraft(applySkillToDraft(visibleSkill, skillParameters[skill.id]));
      setSkillPreviewOpen(false);
      nav.pop();
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [getCurrentVisibleSkill, nav, skillParameters]);

  const openSkillRoutineModal = useCallback(async (skill: AgentSkill) => {
    try {
      const visibleSkill = await getCurrentVisibleSkill(skill.id);
      if (!visibleSkill) {
        setError('此技能未启用，或当前对话不可见');
        return;
      }
      setRoutineSkill(visibleSkill);
      setRoutineDaily(true);
      setRoutineTimeText('08:30');
      setError(null);
      setSkillPreviewOpen(false);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, [getCurrentVisibleSkill]);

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
        const visibleSkill = await getCurrentVisibleSkill(routineSkill.id);
        if (!visibleSkill) {
          setRoutineSkill(null);
          setError('此技能未启用，或当前对话不可见');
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
        showToast('已安排技能定时任务');
        setTab('reminders');
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setRoutineBusy(false);
      }
    },
    [getCurrentVisibleSkill, routineDaily, routineSkill, routineTimeText, showToast],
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
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    } finally {
      setReminderBusy(false);
    }
  }, [reminderBody, reminderDelaySec, reminderTitle, showToast]);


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
  const detailScopeLabel = detailSkill?.scope === 'buddy'
    ? (detailSkill.buddyId ? buddyTitleMap.get(detailSkill.buddyId) : undefined) ?? '伙伴专属'
    : '全局可用';

  return (
    <View style={styles.root}>
      <Header
        title={tab === 'skills' ? '技能' : '手机工作台'}
        right={
          tab === 'files' ? (
            <Pressable
              onPress={openNewFile}
              accessibilityRole="button"
              accessibilityLabel="新建工作区笔记"
              hitSlop={{ top: 4, bottom: 4 }}
              style={styles.headerActionBtn}
            >
              <Text style={styles.headerActionText}>＋ 新建</Text>
            </Pressable>
          ) : tab === 'skills' ? (
            <View style={styles.headerActions}>
              <OpticalCapsule
                label="导入"
                leadingGlyph="↓"
                height={34}
                fontSize={tv.type.xs}
                hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
                onPress={() => {
                  setSkillImportMode('markdown');
                  setSkillImportPreview(null);
                  setSkillImportOpen(true);
                  setError(null);
                }}
                accessibilityLabel="导入标准技能"
                style={styles.headerCapsuleTinted}
                textStyle={styles.headerCapsuleTintedText}
                glyphStyle={styles.headerCapsuleTintedText}
              />
              <OpticalCapsule
                label="新建"
                leadingGlyph="＋"
                height={34}
                fontSize={tv.type.xs}
                hitSlop={{ top: 5, bottom: 5, left: 2, right: 2 }}
                onPress={() => openSkillEditor()}
                accessibilityLabel="新建快捷技能"
                style={styles.headerCapsuleNeutral}
                textStyle={styles.headerCapsuleNeutralText}
                glyphStyle={styles.headerCapsuleNeutralText}
              />
            </View>
          ) : null
        }
      />

      {showWorkspaceSwitcher ? (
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
      ) : null}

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
        contentContainerStyle={[styles.scrollContent, tab === 'skills' ? styles.skillScrollContent : null]}
        keyboardShouldPersistTaps="handled"
      >
        {tab === 'files' ? (
          <View style={styles.section}>
            <BuddyFileLibrary onOwner={selectOwner} />
            <View style={styles.pathBar}>
              <Text style={styles.pathText} numberOfLines={1}>
                目录：{cwd ? `/${cwd}` : '/（工作区根目录）'}
              </Text>
              {cwd ? (
                <Pressable
                  onPress={() => void loadFiles(parentDir)}
                  accessibilityRole="button"
                  accessibilityLabel="返回上级目录"
                  hitSlop={{ top: 4, bottom: 4 }}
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
                        relativePath: scopePath(item.path),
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
                    onPress={() => {
                      setSkillImportMode('markdown');
                      setSkillImportPreview(null);
                      setSkillImportOpen(true);
                      setError(null);
                    }}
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

        {tab === 'reminders' ? (
          <View style={styles.section}>
            <AgentScheduledTasksPanel visible={remindersVisible} />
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
              <View style={styles.modalFooter}>
                <Pressable
                  onPress={() => void createReminder()}
                  disabled={reminderBusy}
                  accessibilityRole="button"
                  accessibilityLabel="创建本地提醒"
                  style={[styles.primaryBtn, reminderBusy ? styles.muted : null]}
                >
                  <Text style={styles.primaryBtnText}>
                    {reminderBusy ? '创建中…' : '创建'}
                  </Text>
                </Pressable>
              </View>
            </View>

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
                  hitSlop={{ top: 4, bottom: 4 }}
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
                  hitSlop={{ top: 4, bottom: 4 }}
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
                  hitSlop={{ top: 4, bottom: 4 }}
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
                      hitSlop={{ top: 4, bottom: 4 }}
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
                hitSlop={{ top: 4, bottom: 4 }}
                style={styles.secondaryMiniBtn}
              >
                <Text style={styles.secondaryMiniText}>复制</Text>
              </Pressable>
              {!fileIsNew ? (
                <Pressable accessibilityRole="button" onPress={() => confirmDeleteFile(filePathInput.trim())} hitSlop={{ top: 4, bottom: 4 }} style={styles.dangerMiniBtn}>
                  <Text style={styles.dangerMiniText}>删除</Text>
                </Pressable>
              ) : null}
              {(!filePreviewMode || fileIsNew) ? (
                <Pressable
                  onPress={() => void saveFile()}
                  disabled={fileBusy}
                  hitSlop={{ top: 4, bottom: 4 }}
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
                onPress={() => { setSkillImportOpen(false); setSkillImportPreview(null); }}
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
                    onPress={() => { setSkillImportOpen(false); setSkillImportPreview(null); }}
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
                  onChangeText={(value) => setSkillParameters((current) => ({...current, [detailSkill.id]: value}))}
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
              <Pressable
                onPress={() => void submitSkillRoutine(10)}
                disabled={routineBusy}
                accessibilityRole="button"
                accessibilityLabel="10 秒后测试技能通知"
                style={styles.sheetSecondaryBtn}
              >
                <Text style={styles.sheetSecondaryBtnText}>10 秒测试</Text>
              </Pressable>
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
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    headerActionBtn: {
      ...capsuleContainerStyle({ height: 36, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.brandWash,
    },
    headerActionText: { ...capsuleTextStyle(tv.type.xs), color: C.brand, fontWeight: '600' },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    headerCapsuleTinted: { backgroundColor: C.brandWash },
    headerCapsuleTintedText: { color: C.brand, fontWeight: '600' },
    headerCapsuleNeutral: { backgroundColor: C.fillControl },
    headerCapsuleNeutralText: { color: C.text, fontWeight: '600' },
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
    skillScrollContent: { paddingHorizontal: HIG_INSET_MARGIN, paddingTop: tv.space.md },
    section: { gap: tv.space.sm },
    skillsWrap: { gap: 0 },
    skillSectionSpaced: { marginTop: tv.space.xl },
    skillSectionHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 4,
      marginBottom: tv.space.sm,
    },
    skillSectionTitle: {
      color: C.textTertiary,
      fontSize: HIG_SECTION_HEADER_SIZE,
      fontWeight: '500',
      letterSpacing: 0.2,
    },
    skillSectionCount: {
      color: C.textTertiary,
      fontSize: HIG_SECTION_HEADER_SIZE,
      fontWeight: '500',
      fontVariant: ['tabular-nums'],
    },
    skillEmptyCard: {
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: HIG_INSET_MARGIN,
      gap: tv.space.md,
    },
    skillEmptyTitle: { color: C.textSecondary, fontSize: HIG_ROW_TITLE_SIZE, fontWeight: '500' },
    importHint: { color: C.textSecondary, fontSize: tv.type.sm - 0.5, lineHeight: (tv.type.sm - 0.5) * 1.45 },
    importPreview: { gap: 10, maxHeight: '72%' },
    importPreviewHeader: { gap: 4 },
    importPreviewTitle: { color: C.text, fontSize: tv.type.base, fontWeight: '600' },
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
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.micro + 0.5 }),
      minHeight: 36,
      backgroundColor: C.fillControl,
    },
    smallPillText: { ...capsuleTextStyle(tv.type.micro + 0.5), color: C.text, fontWeight: '600' },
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
    skillListGroup: {
      borderRadius: HIG_GROUP_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    skillRow: {
      minHeight: HIG_ROW_MIN_HEIGHT + 10,
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: HIG_ROW_PADDING_H,
      paddingVertical: 10,
      gap: 12,
    },
    skillRowIcon: {
      width: HIG_ICON_TILE_SIZE,
      height: HIG_ICON_TILE_SIZE,
      borderRadius: HIG_ICON_TILE_RADIUS,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    skillRowIconActive: {
      backgroundColor: C.brandWash,
    },
    skillRowGlyph: {
      color: C.brand,
      fontSize: 14,
      fontWeight: '600',
      includeFontPadding: false,
      textAlignVertical: 'center',
    },
    skillRowGlyphMuted: { color: C.textTertiary },
    skillRowMain: { flex: 1, minWidth: 0, gap: 2 },
    skillRowTitle: { color: C.text, fontSize: HIG_ROW_TITLE_SIZE, fontWeight: '600' },
    skillRowTitleMuted: { color: C.textSecondary },
    skillRowMeta: { color: C.textTertiary, fontSize: tv.type.xs + 1 },
    skillRowValue: { color: C.textTertiary, fontSize: HIG_ROW_VALUE_SIZE },
    skillRowDivider: {
      marginLeft: HIG_ICON_ROW_DIVIDER_INSET,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    skillDetailMeta: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    metaCapsuleBrand: { backgroundColor: C.brandWash },
    metaCapsuleBrandText: { color: C.brand, fontWeight: '600' },
    metaCapsuleNeutral: { backgroundColor: C.fillControl },
    metaCapsuleNeutralText: { color: C.textSecondary, fontWeight: '500' },
    metaCapsuleNeutralGlyph: { color: C.brand, fontWeight: '600' },
    markdownBox: {
      borderRadius: SHEET_INNER_RADIUS,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: 12,
    },
    skillMarkdownText: {
      color: C.text,
      fontSize: tv.type.xs + 1,
      lineHeight: (tv.type.xs + 1) * 1.55,
      fontFamily: 'monospace',
    },
    detailParamInput: { marginTop: 10 },
    skillDetailActions: {
      gap: 10,
      paddingTop: 12,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    skillDetailPrimaryRow: { ...HIG_ACTION_ROW },
    skillDetailSecondaryRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    detailFiles: { gap: 8, paddingTop: 12 },
    disabledAction: { opacity: 0.45 },
    sheetBackdrop: {
      flex: 1,
      justifyContent: 'flex-end',
    },
    sheetCard: {
      maxHeight: '86%',
      borderTopLeftRadius: SHEET_OUTER_RADIUS,
      borderTopRightRadius: SHEET_OUTER_RADIUS,
      backgroundColor: C.surfaceElevated,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingHorizontal: HIG_INSET_MARGIN,
      paddingTop: 10,
      paddingBottom: tv.space.xxl,
      gap: 12,
    },
    sheetHandle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: tv.radius.pill,
      backgroundColor: C.borderStrong,
      marginBottom: 2,
    },
    sheetSectionLabel: {
      color: C.textTertiary,
      fontSize: HIG_SECTION_HEADER_SIZE,
      fontWeight: '500',
      letterSpacing: 0.2,
      marginTop: 4,
    },
    sheetGroup: {
      borderRadius: SHEET_INNER_RADIUS,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      overflow: 'hidden',
    },
    sheetGroupDivider: {
      marginLeft: HIG_ROW_PADDING_H,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    scopeRow: {
      minHeight: HIG_ROW_MIN_HEIGHT,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: HIG_ROW_PADDING_H,
      gap: 12,
    },
    scopeRowSelected: {
      backgroundColor: C.brandWash,
    },
    scopeRowLabel: {
      flex: 1,
      color: C.text,
      fontSize: HIG_ROW_TITLE_SIZE,
      fontWeight: '500',
    },
    scopeCheck: {
      color: C.brand,
      fontSize: 16,
      fontWeight: '700',
    },
    sheetInput: {
      minHeight: 44,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      borderRadius: SHEET_INNER_RADIUS,
      color: C.text,
      fontSize: tv.type.sm + 1,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    sheetEditorInput: {
      minHeight: 150,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      borderRadius: SHEET_INNER_RADIUS,
      color: C.text,
      fontSize: tv.type.xs + 1,
      lineHeight: (tv.type.xs + 1) * 1.5,
      fontFamily: 'monospace',
      padding: 12,
    },
    sheetPrimaryBtn: {
      ...capsuleContainerStyle({ height: 44, kind: 'text-only', fontSize: tv.type.sm }),
      backgroundColor: C.brand,
    },
    sheetPrimaryBtnText: { ...capsuleTextStyle(tv.type.sm), color: C.onBrand, fontWeight: '600' },
    sheetSecondaryBtn: {
      ...capsuleContainerStyle({ height: 44, kind: 'text-only', fontSize: tv.type.sm }),
      backgroundColor: C.fillControl,
    },
    sheetSecondaryBtnText: { ...capsuleTextStyle(tv.type.sm), color: C.text, fontWeight: '500' },
    fileCapsule: { backgroundColor: C.fillControl },
    fileCapsuleText: { color: C.textSecondary, fontWeight: '500' },
    fileCapsuleGlyph: { color: C.brand, fontWeight: '600' },
    primaryMiniBtn: {
      ...capsuleContainerStyle({ height: 36, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.brand,
    },
    primaryMiniText: { ...capsuleTextStyle(tv.type.xs), color: C.onBrand, fontWeight: '600' },
    secondaryMiniBtn: {
      ...capsuleContainerStyle({ height: 36, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    secondaryMiniText: { ...capsuleTextStyle(tv.type.xs), color: C.text, fontWeight: '500' },
    dangerMiniBtn: {
      ...capsuleContainerStyle({ height: 36, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.dangerWash,
    },
    dangerMiniText: { ...capsuleTextStyle(tv.type.xs), color: C.danger, fontWeight: '600' },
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
      ...capsuleContainerStyle({ height: 34, kind: 'text-only', fontSize: tv.type.xs }),
      backgroundColor: C.fillControl,
    },
    presetChipActive: { backgroundColor: C.brandWash },
    presetText: { ...capsuleTextStyle(tv.type.xs), color: C.textSecondary, fontWeight: '500' },
    presetTextActive: { color: C.brand, fontWeight: '600' },
    primaryBtn: {
      minHeight: 44,
      minWidth: 88,
      paddingHorizontal: 22,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryBtnText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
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
    modalTitle: { flex: 1, color: C.text, fontSize: tv.type.lg, fontWeight: '700' },
    modalCloseBtn: { minWidth: 44, minHeight: 44, alignItems: 'flex-end', justifyContent: 'center' },
    modalClose: { color: C.textSecondary, fontSize: tv.type.sm, fontWeight: '500' },
    modeRow: { flexDirection: 'row', gap: 8 },
    modalBody: { maxHeight: 380 },
    modalFields: { gap: 10 },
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
      ...HIG_ACTION_ROW,
      paddingTop: 4,
    },
    filePills: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    previewBody: { maxHeight: 420 },
    muted: { opacity: 0.45 },
  });
}
