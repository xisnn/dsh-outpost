/**
 * Rurea × CDS 离线本机工作台（Wave 3 模块化薄壳）：
 * - 100% 脱离电脑与大模型 API Key，直接真机可用；
 * - 四个独立子模块：文件浏览、`/` 快捷技能库、离线定时提醒、本机工具直测（__DEV__）。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, ScrollView, Text, View } from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { OpticalCapsule } from '../components/OpticalCapsule';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { useTheme } from '../design/theme';
import {
  AgentWorkspaceFilesTab,
  type WorkspaceFilesActions,
} from './AgentWorkspaceFilesTab';
import {
  AgentWorkspaceSkillsTab,
  type WorkspaceSkillsActions,
} from './AgentWorkspaceSkillsTab';
import { AgentWorkspaceRemindersTab } from './AgentWorkspaceRemindersTab';
import { AgentWorkspaceToolsTab } from './AgentWorkspaceToolsTab';
import { makeWorkspaceStyles } from './AgentWorkspaceStyles';

export type WorkspaceTab = 'files' | 'skills' | 'reminders' | 'tools';

const TAB_OPTIONS: Array<SegmentOption<WorkspaceTab>> = [
  { value: 'files', label: '文件' },
  { value: 'skills', label: '技能' },
  { value: 'reminders', label: '定时任务' },
  ...(__DEV__ ? [{ value: 'tools' as const, label: '自测' }] : []),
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
  const tv = useTheme();
  const styles = useMemo(() => makeWorkspaceStyles(tv), [tv]);

  const [tab, setTab] = useState<WorkspaceTab>(!__DEV__ && initialTab === 'tools' ? 'files' : initialTab);
  const [foreground, setForeground] = useState(() => AppState.currentState === 'active');
  const [fileOwnerReady, setFileOwnerReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const filesActionsRef = useRef<WorkspaceFilesActions | null>(null);
  const skillsActionsRef = useRef<WorkspaceSkillsActions | null>(null);

  const showWorkspaceSwitcher = initialTab !== 'skills';
  const remindersVisible = active && foreground && tab === 'reminders';

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => {
      setToast((current) => (current === msg ? null : current));
    }, 1800);
  }, []);

  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setForeground(state === 'active'));
    setForeground(AppState.currentState === 'active');
    return () => sub.remove();
  }, []);

  return (
    <View style={styles.root}>
      <Header
        title={tab === 'skills' ? '技能' : '手机工作台'}
        right={
          tab === 'files' ? (
            <Pressable
              disabled={!fileOwnerReady}
              accessibilityState={{ disabled: !fileOwnerReady }}
              onPress={() => filesActionsRef.current?.openNewFile()}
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
                onPress={() => skillsActionsRef.current?.openImport()}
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
                onPress={() => skillsActionsRef.current?.openNewSkill()}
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
              if (!__DEV__ && next === 'tools') return;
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

      <AgentWorkspaceFilesTab
        active={active}
        visible={tab === 'files'}
        styles={styles}
        actionsRef={filesActionsRef}
        onOwnerReadyChange={setFileOwnerReady}
        onError={setError}
        onToast={showToast}
      />

      {tab !== 'files' ? (
        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[styles.scrollContent, tab === 'skills' ? styles.skillScrollContent : null]}
          keyboardShouldPersistTaps="handled"
        >
          <AgentWorkspaceSkillsTab
            active={active}
            visible={tab === 'skills'}
            manageAllSkills={manageAllSkills}
            styles={styles}
            actionsRef={skillsActionsRef}
            onError={setError}
            onToast={showToast}
            onSwitchToReminders={() => setTab('reminders')}
          />

          {tab === 'reminders' ? (
            <AgentWorkspaceRemindersTab
              visible={remindersVisible}
              styles={styles}
              onError={setError}
              onToast={showToast}
            />
          ) : null}

          {__DEV__ && tab === 'tools' ? (
            <AgentWorkspaceToolsTab
              active={active}
              styles={styles}
              onError={setError}
              onToast={showToast}
            />
          ) : null}
        </ScrollView>
      ) : null}
    </View>
  );
}
