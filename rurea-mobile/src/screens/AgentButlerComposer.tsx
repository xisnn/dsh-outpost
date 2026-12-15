import React from 'react';
import { Platform, Text, View } from 'react-native';

import { AgentBackgroundRecoveryNotice } from '../components/AgentBackgroundRecoveryNotice';
import type { makeAgentButlerStyles } from '../components/AgentButlerStyles';
import { AgentSlashSkillsTray } from '../components/AgentSlashSkillsTray';
import { ChatComposer } from '../components/ChatComposer';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import type {
  AgentAttachment,
  AgentModelProfile,
  AgentSkill,
  AgentThinkingEffort,
  BackgroundDisplayStatus,
} from '../core/agent';
import { THINKING_EFFORT_OPTIONS } from '../core/agentR4';
import { computeComposerBottomPadding } from '../core/chatKeyboardLift';
import { compactModelLabel, type ModelThinkingSpec } from '../core/modelThinking';
import { supportsTeachRurea } from '../core/rureaR21';
import { useTheme } from '../design/theme';
import { computeGlyphOpticalOffset } from '../rurea/capsuleOptics';
import { supportsCall } from '../rurea/voiceCallStore';

export interface AgentButlerComposerProps {
  styles: ReturnType<typeof makeAgentButlerStyles>;
  displayName: string;
  kbHeight: number;
  insetsBottom: number;
  maxDraft: number;
  draft: string;
  stagedAttachments: AgentAttachment[];
  busy: boolean;
  stagingBusy: boolean;
  running: boolean;
  configured: boolean;
  consentLoaded: boolean;
  sendScope?: string;
  background: BackgroundDisplayStatus | null;
  backgroundNeedsAttention: boolean;
  backgroundIssueTitle: string;
  backgroundIssueHint: string;
  backgroundIssueAction: string;
  backgroundBusy: boolean;
  autoStartEnabled: boolean;
  showSlashTray: boolean;
  slashQuery: string | null;
  traySkills: AgentSkill[];
  modelBadge: { text: string; ready: boolean };
  activeProfileObj: AgentModelProfile | null;
  activeThinkingSpec: ModelThinkingSpec;
  activeEffectiveEffort: AgentThinkingEffort | null;
  voiceCalls: boolean;
  composerFocus?: number;
  onComposerHeightChange: (height: number) => void;
  onBackgroundIssue: () => void;
  onDisableAutoStart: () => Promise<void>;
  onDismissBgNotice: () => void;
  onSelectSkill: (skill: AgentSkill) => Promise<void>;
  onOpenSkillsManage: () => void;
  onCloseSlashTray: () => void;
  onToggleSlashTray: () => void;
  onOpenModelSheet: () => void;
  onOpenAttachSheet: () => void;
  onOpenTeachSheet: () => void;
  onDraftChange: (next: string) => void;
  onRemoveAttachment: (id: string) => void;
  onSend: () => void;
  onVoiceResult: (text: string, sendNow: boolean) => void;
  onInstallPack?: () => void;
  onVoiceCall?: () => void;
  onStop: () => void;
}

export function AgentButlerComposer({
  styles,
  displayName,
  kbHeight,
  insetsBottom,
  maxDraft,
  draft,
  stagedAttachments,
  busy,
  stagingBusy,
  running,
  configured,
  consentLoaded,
  sendScope,
  background,
  backgroundNeedsAttention,
  backgroundIssueTitle,
  backgroundIssueHint,
  backgroundIssueAction,
  backgroundBusy,
  autoStartEnabled,
  showSlashTray,
  slashQuery,
  traySkills,
  modelBadge,
  activeProfileObj,
  activeThinkingSpec,
  activeEffectiveEffort,
  voiceCalls,
  composerFocus,
  onComposerHeightChange,
  onBackgroundIssue,
  onDisableAutoStart,
  onDismissBgNotice,
  onSelectSkill,
  onOpenSkillsManage,
  onCloseSlashTray,
  onToggleSlashTray,
  onOpenModelSheet,
  onOpenAttachSheet,
  onOpenTeachSheet,
  onDraftChange,
  onRemoveAttachment,
  onSend,
  onVoiceResult,
  onInstallPack,
  onVoiceCall,
  onStop,
}: AgentButlerComposerProps) {
  const tv = useTheme();

  return (
    <View
      nativeID="rurea-composer"
      onLayout={(event) => onComposerHeightChange(event.nativeEvent.layout.height)}
      style={{
        backgroundColor: tv.colors.bg,
        marginBottom:
          computeComposerBottomPadding({ keyboardHeight: kbHeight, safeBottom: insetsBottom }) +
          (Platform.OS === 'android' ? kbHeight : 0),
      }}
    >
      <AgentBackgroundRecoveryNotice
        visible={backgroundNeedsAttention}
        styles={styles}
        title={backgroundIssueTitle}
        hint={backgroundIssueHint}
        actionLabel={backgroundIssueAction}
        busy={backgroundBusy}
        autoStartEnabled={autoStartEnabled}
        onAction={onBackgroundIssue}
        onDisableAutoStart={() => void onDisableAutoStart()}
        onDismiss={onDismissBgNotice}
      />

      <AgentSlashSkillsTray
        visible={showSlashTray}
        query={slashQuery}
        skills={traySkills}
        onSelectSkill={onSelectSkill}
        onOpenManage={onOpenSkillsManage}
        onClose={onCloseSlashTray}
      />

      <ChatComposer
        value={draft}
        attachments={stagedAttachments.map((att) => ({
          id: att.id,
          kind: att.kind,
          uri: att.uri,
          name: att.name,
          mimeType: att.mimeType,
          size: att.sizeBytes,
          summary: att.screenSummary,
        }))}
        sending={busy}
        uploading={stagingBusy}
        running={running}
        maxLength={maxDraft}
        sendScope={sendScope}
        attachmentsEnabled={false}
        showStopButton={false}
        brandSend
        enabled={consentLoaded}
        placeholder={
          // 紧凑态下输入框右侧为语音双键预留 106dp，实测正文可用宽度约 173dp；
          // 提示语按 15dp 字宽控制在 160dp 以内，避免在窄屏上被裁成半句。
          background?.connected
            ? '后台屏就绪，说任务…'
            : configured
              ? '输入任务，/ 呼出技能…'
              : `告诉 ${displayName} 想做什么…`
        }
        footerLeft={
          <Pressable
            onPress={onOpenModelSheet}
            accessibilityRole="button"
            accessibilityLabel={`当前模型 ${modelBadge.text}，点击切换方案或推理强度`}
            hitSlop={8}
            accessibilityHint="打开模型与推理设置"
            style={styles.composerModelPill}
          >
            <View
              style={[
                styles.dotSmall,
                { backgroundColor: modelBadge.ready ? tv.colors.success : tv.colors.warning },
              ]}
            />
            <Text style={styles.composerModelText} numberOfLines={1}>
              {activeProfileObj?.model
                ? compactModelLabel(activeProfileObj.model, 16)
                : modelBadge.text}
              {activeThinkingSpec.mode === 'fixed_on'
                ? ' · 思考'
                : activeEffectiveEffort && activeEffectiveEffort !== 'auto'
                  ? ` · ${THINKING_EFFORT_OPTIONS.find((o) => o.value === activeEffectiveEffort)?.label ?? activeEffectiveEffort}`
                  : ''}
            </Text>
            <Text
              style={[
                styles.composerModelText,
                {
                  color: tv.colors.textTertiary,
                  transform: [{ translateY: computeGlyphOpticalOffset('▾').translateY }],
                },
              ]}
              accessible={false}
            >
              ▾
            </Text>
          </Pressable>
        }
        tools={[
          { title: '附件', icon: '⊕', label: '添加附件', run: onOpenAttachSheet },
          {
            title: '技能',
            icon: '✦',
            label: showSlashTray ? '收起快捷技能' : '打开快捷技能',
            run: onToggleSlashTray,
          },
          ...(supportsTeachRurea
            ? [{ title: `教 ${displayName}`, icon: '✎', label: `教 ${displayName}`, run: onOpenTeachSheet }]
            : []),
        ]}
        onChangeText={onDraftChange}
        onAddAttachment={onOpenAttachSheet}
        onRemoveAttachment={onRemoveAttachment}
        onSend={onSend}
        onVoiceResult={onVoiceResult}
        onInstallPack={voiceCalls ? onInstallPack : undefined}
        onVoiceCall={voiceCalls && supportsCall ? onVoiceCall : undefined}
        focusRequest={composerFocus}
        onStop={onStop}
      />
    </View>
  );
}
