import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Keyboard, Text, View } from 'react-native';

import { MotionPressable as Pressable } from '../components/MotionPressable';
import { PhoneSeatNotice } from '../components/PhoneSeatNotice';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import type { makeAgentButlerStyles } from '../components/AgentButlerStyles';
import type { AgentSessionSummary, AgentSnapshot } from '../core/agent';
import { truncateSessionTitle } from '../core/agentPersistence';
import { haptic } from '../design/haptics';
import { useTheme } from '../design/theme';

export interface AgentButlerTopBarProps {
  styles: ReturnType<typeof makeAgentButlerStyles>;
  insetsTop: number;
  backgroundConnected: boolean;
  activeSession: AgentSessionSummary | null;
  sessions: AgentSessionSummary[];
  snapshot: AgentSnapshot | null;
  sessionControlsLocked: boolean;
  floatingAvatar: boolean;
  showWelcome: boolean;
  titleEditing: boolean;
  onTitleEditingChange: (editing: boolean) => void;
  onTopBarHeightChange: (height: number) => void;
  onOpenSidebar: () => void;
  onOpenSessionInfo: () => void;
  onRenameActiveSession: (nextTitle: string) => Promise<void>;
  onSelectSession: (sessionId: string) => Promise<void>;
  onStop: () => void;
}

export function AgentButlerTopBar({
  styles,
  insetsTop,
  backgroundConnected,
  activeSession,
  sessions,
  snapshot,
  sessionControlsLocked,
  floatingAvatar,
  showWelcome,
  titleEditing,
  onTitleEditingChange,
  onTopBarHeightChange,
  onOpenSidebar,
  onOpenSessionInfo,
  onRenameActiveSession,
  onSelectSession,
  onStop,
}: AgentButlerTopBarProps) {
  const tv = useTheme();
  const [titleDraft, setTitleDraft] = useState('');
  const previousSessionId = useRef(activeSession?.id);

  useEffect(() => {
    if (previousSessionId.current === activeSession?.id) return;
    previousSessionId.current = activeSession?.id;
    onTitleEditingChange(false);
  }, [activeSession?.id, onTitleEditingChange]);

  const beginTopBarRename = useCallback(() => {
    if (sessionControlsLocked || !activeSession) {
      onOpenSessionInfo();
      return;
    }
    setTitleDraft(activeSession.title);
    onTitleEditingChange(true);
  }, [activeSession, onOpenSessionInfo, onTitleEditingChange, sessionControlsLocked]);

  const commitTopBarRename = useCallback(async () => {
    const clean = titleDraft.trim();
    onTitleEditingChange(false);
    if (!clean || !activeSession || clean === activeSession.title) return;
    await onRenameActiveSession(clean);
  }, [activeSession, onRenameActiveSession, onTitleEditingChange, titleDraft]);

  return (
    <>
      {/* 1. 极致留白顶栏：左 ☰ 侧边栏 · 正中纯标题（轻点直接改名，长按/详情入口保留会话详情与缓存用量）· 右上角 0 按钮留白 */}
      <View
        style={[styles.topBar, { paddingTop: insetsTop + 8 }]}
        onLayout={(event) => {
          const h = Math.round(event.nativeEvent.layout.height);
          if (h > 0) onTopBarHeightChange(h);
        }}
      >
        <Pressable
          onPress={() => {
            Keyboard.dismiss();
            onOpenSidebar();
          }}
          feedback="icon"
          accessibilityRole="button"
          accessibilityLabel="打开侧边栏"
          style={styles.iconBtn}
        >
          <Text style={styles.iconBtnMenu}>☰</Text>
          {backgroundConnected ? <View style={styles.bgHeaderDot} /> : null}
        </Pressable>

        <View style={styles.topBarCenter}>
          {titleEditing ? (
            <View style={styles.titleEditRow}>
              <TextInput
                autoFocus
                value={titleDraft}
                onChangeText={setTitleDraft}
                maxLength={40}
                returnKeyType="done"
                selectTextOnFocus
                onSubmitEditing={() => void commitTopBarRename()}
                onBlur={() => void commitTopBarRename()}
                placeholder="输入对话标题"
                placeholderTextColor={tv.colors.textFaint}
                accessibilityLabel="编辑当前对话标题"
                style={styles.titleEditInput}
              />
              <Pressable
                onPress={() => void commitTopBarRename()}
                feedback="icon"
                accessibilityRole="button"
                accessibilityLabel="保存当前对话标题"
                style={styles.titleEditDoneBtn}
              >
                <Text style={styles.titleEditDoneText}>✓</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              onPress={beginTopBarRename}
              onLongPress={() => {
                haptic('tick');
                onOpenSessionInfo();
              }}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={`当前对话：${activeSession?.title ?? '默认对话'}，点击修改标题`}
              accessibilityHint="长按查看会话详情与缓存用量"
              style={styles.sessionTitleHit}
            >
              <Text style={styles.sessionTitle} numberOfLines={1} ellipsizeMode="tail">
                {truncateSessionTitle(activeSession?.title ?? '默认对话', 14)}
              </Text>
            </Pressable>
          )}
        </View>

        <View style={styles.topBarSpacer} pointerEvents="none" accessible={false} />
      </View>

      {/* 标题编辑态或关闭悬浮头像时，保留柔和居中入口直达会话详情与缓存用量（右上仍 0 按钮） */}
      {titleEditing || (!floatingAvatar && !showWelcome) ? (
        <View style={styles.titleInfoRibbon}>
          <Pressable
            onPress={() => {
              onTitleEditingChange(false);
              onOpenSessionInfo();
            }}
            feedback="button"
            accessibilityRole="button"
            accessibilityLabel="查看当前对话信息"
            style={styles.titleInfoChip}
          >
            <Text style={styles.titleInfoChipText}>会话详情与缓存用量 ›</Text>
          </Pressable>
        </View>
      ) : null}

      {activeSession?.buddyId &&
      (activeSession.parentId || sessions.some((item) => item.parentId === activeSession.id)) ? (
        <View style={styles.buddyStrip}>
          {activeSession.parentId ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => void onSelectSession(activeSession.parentId!)}
              style={styles.buddyBackBtn}
            >
              <Text style={styles.buddyBackText}>‹ 返回伙伴主线</Text>
            </Pressable>
          ) : (
            <>
              {sessions
                .filter((item) => item.parentId === activeSession.id)
                .filter(
                  (job, i) =>
                    i < 4 ||
                    ['waiting_user', 'running', 'waiting_phone_seat'].includes(job.runPhase ?? ''),
                )
                .map((job) => (
                  <Pressable
                    key={job.id}
                    accessibilityRole="button"
                    accessibilityLabel={'后台任务详情 ' + job.title}
                    onPress={() => void onSelectSession(job.id)}
                    style={styles.buddyJobCard}
                  >
                    <View
                      style={[
                        styles.buddyJobDot,
                        {
                          backgroundColor:
                            job.runPhase === 'waiting_user'
                              ? tv.colors.warning
                              : job.runPhase === 'running'
                                ? tv.colors.gold
                                : tv.colors.brand,
                        },
                      ]}
                    />
                    <Text numberOfLines={1} style={styles.buddyJobText}>
                      {job.runPhase === 'waiting_user'
                        ? '需要你确认'
                        : job.runPhase === 'running'
                          ? '后台执行中'
                          : job.runPhase === 'waiting_phone_seat'
                            ? '等待手机空闲'
                            : '后台任务'}{' '}
                      · {job.title}
                    </Text>
                    <Text style={styles.buddyJobChevron}>›</Text>
                  </Pressable>
                ))}
            </>
          )}
        </View>
      ) : null}

      <PhoneSeatNotice snapshot={snapshot} styles={styles} onView={onSelectSession} onCancel={onStop} />
    </>
  );
}
