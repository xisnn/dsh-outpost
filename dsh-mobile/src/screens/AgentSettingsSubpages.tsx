import React, { useEffect, useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { AgentScreenOffNotice } from '../components/AgentScreenOffNotice';
import { AppAccessPanel } from '../components/AppAccessPanel';
import { AssistantSettings } from '../components/AssistantSettings';
import { BrandSettingsPanel } from '../components/BrandSettingsPanel';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { PhoneHealthChecklist } from '../components/PhoneHealthChecklist';
import {
  DangerSwitchCard,
  SettingsCard,
  SettingsGroupTitle,
  SettingsRow,
} from '../components/SettingsRows';
import { SlideSegmented } from '../components/SlideSegmented';
import { SoulPersonaEditor } from '../components/SoulPersonaEditor';
import { SectionLabel } from '../components/ui';
import {
  PROTOCOL_LABELS,
  type AgentApprovalMode,
  type AgentProtocol,
  type PhoneCapabilities,
} from '../core/agent';
import { APPROVAL_MODE_OPTIONS, type HealthItemAction } from '../core/agentR4';
import { DANGEROUS_SWITCHES } from '../core/settingsDanger';
import { FOCUS_KEYS, type FocusKey } from '../core/settingsFocus';
import type { SettingsPageId } from '../core/settingsPages';
import { settingsText } from '../core/settingsStrings';
import {
  haptic,
  loadHapticIntensity,
  loadHapticPreference,
  setHapticEnabled,
  setHapticIntensity,
  type HapticIntensity,
} from '../design/haptics';
import { switchColors } from '../design/switchColors';
import { useTheme } from '../design/theme';
import type { ThemeMode } from '../design/tokens';
import {
  SettingsInsetRow,
  SettingsRowHighlight,
  type SettingsStyles,
} from './AgentSettingsStyles';

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string }> = [
  { value: 'warm', label: '暖白' },
  { value: 'light', label: '纯白' },
  { value: 'dark', label: '深色' },
  { value: 'system', label: '跟随系统' },
];

const HAPTIC_INTENSITY_OPTIONS: Array<{ value: HapticIntensity; label: string }> = [
  { value: 'gentle', label: '轻柔' },
  { value: 'standard', label: '标准' },
  { value: 'crisp', label: '清晰' },
];

export function SettingsPersonaPage({
  displayName,
  styles,
  onOpenMemory,
  onOpenPeople,
}: {
  displayName: string;
  styles: SettingsStyles;
  onOpenMemory: () => void;
  onOpenPeople: () => void;
}) {
  const tv = useTheme();
  return (
    <>
      <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
        <SettingsInsetRow
          icon="❖"
          title="记忆"
          accessibilityLabel={`打开 ${displayName} 记忆`}
          onPress={onOpenMemory}
          divider={false}
          styles={styles}
        />
        <SettingsInsetRow
          icon="◎"
          title="常聊对象"
          accessibilityLabel="打开常聊对象"
          onPress={onOpenPeople}
          divider
          styles={styles}
        />
      </View>
      <SoulPersonaEditor />
    </>
  );
}

export function SettingsAppearancePage({
  styles,
}: {
  styles: SettingsStyles;
}) {
  const tv = useTheme();
  const [hapticsEnabled, setHapticsEnabledState] = useState(true);
  const [hapticIntensity, setHapticIntensityState] = useState<HapticIntensity>('standard');

  useEffect(() => {
    let live = true;
    loadHapticPreference()
      .then(async (on) => {
        if (!live) return;
        setHapticsEnabledState(on);
        const intensity = await loadHapticIntensity();
        if (live) setHapticIntensityState(intensity);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);

  return (
    <>
      <BrandSettingsPanel focusKey={FOCUS_KEYS.BRAND} />

      <SectionLabel text="外观主题" />
      <View style={styles.card}>
        <SettingsRowHighlight focusKey={FOCUS_KEYS.THEME} />
        <SlideSegmented<ThemeMode>
          options={THEME_OPTIONS}
          value={tv.mode}
          onChange={(next) => tv.setMode(next)}
          accessibilityLabel="选择应用外观主题"
        />
        <Text style={styles.hint}>暖白柔和护眼，深色适配暗夜阅读。</Text>
      </View>

      <SectionLabel text="交互手感" />
      <View style={styles.card}>
        <View style={[styles.approvalHead, styles.focusRow]}>
          <SettingsRowHighlight focusKey={FOCUS_KEYS.HAPTICS} />
          <Text style={[styles.capTitle, { flex: 1 }]}>交互触感反馈</Text>
          <Switch
            value={hapticsEnabled}
            {...switchColors(tv.colors, hapticsEnabled)}
            accessibilityLabel="交互触感反馈"
            testID="agent-haptics-enabled"
            onValueChange={(next) => {
              setHapticsEnabledState(next);
              void setHapticEnabled(next).then(() => {
                if (next) haptic('tick');
              });
            }}
          />
        </View>
        {hapticsEnabled ? (
          <View style={[styles.focusRow, { gap: tv.space.sm }]}>
            <SettingsRowHighlight focusKey={FOCUS_KEYS.HAPTIC_INTENSITY} />
            <View style={styles.approvalHead}>
              <Text style={[styles.capSub, { flex: 1 }]}>震感档位</Text>
              <Pressable
                onPress={() => haptic('confirm')}
                accessibilityRole="button"
                accessibilityLabel="试震当前触感强度"
                style={[styles.effortChip, { minHeight: 44, justifyContent: 'center' }]}
              >
                <Text style={styles.effortChipText}>试一下</Text>
              </Pressable>
            </View>
            <SlideSegmented<HapticIntensity>
              options={HAPTIC_INTENSITY_OPTIONS}
              value={hapticIntensity}
              onChange={(next) => {
                setHapticIntensityState(next);
                void setHapticIntensity(next).then(() => haptic('confirm'));
              }}
              accessibilityLabel="选择触感反馈强度"
            />
          </View>
        ) : null}
        <Text style={styles.hint}>按机型马达手感调节震动强度。</Text>
      </View>
    </>
  );
}

export function SettingsSafetyPage({
  styles,
  approvalMode,
  allowWeChatFileTransfer,
  savingWeChatPermission,
  onChooseApprovalMode,
  onToggleWeChat,
  onOpenHistory,
  onOpenAccess,
}: {
  styles: SettingsStyles;
  approvalMode: AgentApprovalMode;
  allowWeChatFileTransfer: boolean;
  savingWeChatPermission: boolean;
  onChooseApprovalMode: (mode: AgentApprovalMode) => void;
  onToggleWeChat: (def: (typeof DANGEROUS_SWITCHES)[number] | undefined, allowed: boolean) => void;
  onOpenHistory: () => void;
  onOpenAccess: () => void;
}) {
  const tv = useTheme();
  return (
    <>
      <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
        <SettingsInsetRow
          icon="☷"
          title="应用访问与规则"
          accessibilityLabel="打开应用访问与规则"
          onPress={onOpenAccess}
          divider={false}
          styles={styles}
        />
        <SettingsInsetRow
          icon="◴"
          title="任务历史"
          accessibilityLabel="打开任务历史"
          onPress={onOpenHistory}
          divider
          styles={styles}
        />
      </View>
      <SectionLabel text="审批策略" />
      <View style={styles.card}>
        <SettingsRowHighlight focusKey={FOCUS_KEYS.APPROVAL_MODE} />
        <View style={styles.approvalList}>
          {APPROVAL_MODE_OPTIONS.map((option) => {
            const selected = approvalMode === option.value;
            return (
              <Pressable
                key={option.value}
                feedback="row"
                onPress={() => onChooseApprovalMode(option.value)}
                accessibilityRole="button"
                accessibilityLabel={`切换审批策略为 ${option.label}`}
                accessibilityState={{ selected }}
                style={[styles.approvalCard, selected ? styles.presetChipActive : null]}
              >
                <View style={styles.approvalHead}>
                  <View
                    style={[
                      styles.statusDot,
                      { backgroundColor: selected ? tv.colors.brand : tv.colors.textFaint },
                    ]}
                  />
                  <Text style={[styles.capTitle, selected ? styles.presetNameActive : null]}>
                    {option.label}
                  </Text>
                </View>
                <Text style={styles.capSub}>{option.summary}</Text>
              </Pressable>
            );
          })}
        </View>
        <Text style={styles.hint}>
          三档模式都永不执行真实付钱：支付/银行 App 与付款动作双层硬禁止，密码框永远禁填与脱敏，且绝不改写 Rurea 自身界面。检测到真敏感页面时，读取与页面内操作会被拒绝，可按返回键或打开其他安全应用离开。
        </Text>
        {approvalMode === 'full_access' ? (
          <Text style={[styles.hint, { color: tv.colors.danger }]}>
            完全访问已开启：外发、分享、删除等动作将不再逐次询问，请确认当前任务可信。如需收回，随时切回均衡或严格。
          </Text>
        ) : null}
      </View>
      {/* 危险开关：各自独立成卡 + 一条脚注 */}
      <DangerSwitchCard
        title={settingsText('danger.wechat.title')}
        footnote={settingsText('danger.wechat.footnote')}
        checked={allowWeChatFileTransfer}
        busy={savingWeChatPermission}
        focusKey={FOCUS_KEYS.WECHAT_TRANSFER}
        accessibilityLabel={settingsText('danger.wechat.title')}
        accessibilityHint={settingsText('danger.wechat.hint')}
        testID="agent-allow-wechat-file-transfer"
        onValueChange={(allowed) =>
          onToggleWeChat(
            DANGEROUS_SWITCHES.find((item) => item.id === 'wechatFileTransfer'),
            allowed,
          )
        }
      />
    </>
  );
}

export function SettingsAccessPage({
  styles,
  onOpenQuickPass,
  onOpenPlaybooks,
}: {
  styles: SettingsStyles;
  onOpenQuickPass: () => void;
  onOpenPlaybooks: () => void;
}) {
  const tv = useTheme();
  return (
    <>
      <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
        <SettingsInsetRow
          icon="✓"
          title="快捷通过"
          accessibilityLabel="管理快捷通过"
          onPress={onOpenQuickPass}
          divider={false}
          styles={styles}
        />
        <SettingsInsetRow
          icon="▤"
          title="应用手册"
          accessibilityLabel="打开应用手册"
          onPress={onOpenPlaybooks}
          divider
          styles={styles}
        />
      </View>
      <AppAccessPanel />
    </>
  );
}

export function SettingsPhonePage({
  styles,
  defaultAssistant,
  phone,
  phoneError,
  configured,
  modelLabel,
  protocol,
  healthFocusKeys,
  onOpenAccessibility,
  onOpenBackground,
  onHealthAction,
  onRefreshPhone,
}: {
  styles: SettingsStyles;
  defaultAssistant: boolean | null;
  phone: PhoneCapabilities | null;
  phoneError: string | null;
  configured: boolean;
  modelLabel: string;
  protocol: AgentProtocol;
  healthFocusKeys: { accessibility: FocusKey; battery: FocusKey };
  onOpenAccessibility: () => void;
  onOpenBackground: () => void;
  onHealthAction: (action: HealthItemAction) => void;
  onRefreshPhone: () => void;
}) {
  const tv = useTheme();
  return (
    <>
      <SettingsGroupTitle text={settingsText('group.phoneCommon')} />
      <SettingsCard style={{ marginTop: tv.space.md }}>
        <SettingsRow
          first
          icon="☷"
          title={settingsText('item.accessibility')}
          trailing="arrow"
          focusKey={FOCUS_KEYS.ACCESSIBILITY}
          onPress={onOpenAccessibility}
        />
        <SettingsRow
          icon="▣"
          title={settingsText('item.background')}
          trailing="arrow"
          onPress={onOpenBackground}
        />
        <AssistantSettings
          selected={defaultAssistant}
          focusKey={FOCUS_KEYS.ASSISTANT}
          first={false}
        />
      </SettingsCard>

      <SettingsGroupTitle text={settingsText('group.phonePreferences')} />
      <AppAccessPanel section="phone" />
      <AgentScreenOffNotice />
      {phoneError && <Text style={styles.inlineError}>{phoneError}</Text>}

      <SettingsGroupTitle text={settingsText('group.phoneDiagnostics')} />
      <PhoneHealthChecklist
        modelConfigured={configured}
        modelSummary={configured ? `${modelLabel} · ${PROTOCOL_LABELS[protocol]}` : null}
        phone={phone}
        onAction={onHealthAction}
        onRefresh={onRefreshPhone}
        focusKeys={healthFocusKeys}
      />
    </>
  );
}

export function SettingsAdvancedPage({
  styles,
  configured,
  modelName,
  appVersion,
  sandboxSummary,
  onOpenPacks,
  onOpenNodes,
  onOpenDemo,
  onOpenSandbox,
  onOpenMcpLog,
  onOpenBrowser,
  onOpenDiagnostics,
}: {
  styles: SettingsStyles;
  configured: boolean;
  modelName: string;
  appVersion: string;
  sandboxSummary: string;
  onOpenPacks: () => void;
  onOpenNodes: () => void;
  onOpenDemo: () => void;
  onOpenSandbox: () => void;
  onOpenMcpLog: () => void;
  onOpenBrowser: () => void;
  onOpenDiagnostics: () => void;
}) {
  const tv = useTheme();
  return (
    <>
      <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
        <SettingsInsetRow
          icon="▦"
          title="工具包"
          accessibilityLabel="打开工具包"
          onPress={onOpenPacks}
          divider={false}
          styles={styles}
        />
        <SettingsInsetRow
          icon="≡"
          title="MCP 调用日志"
          accessibilityLabel="打开 MCP 调用日志"
          onPress={onOpenMcpLog}
          divider
          styles={styles}
        />
      </View>

      <SectionLabel text="电脑协同与沙箱" />
      <View style={styles.card}>
        <View style={styles.capRow}>
          <View style={styles.capMain}>
            <Text style={styles.capTitle}>远程 MCP 服务</Text>
            <Text style={styles.capSub}>
              挂载电脑 MCP 节点，写操作仍逐次审批。
            </Text>
          </View>
          <Pressable
            onPress={onOpenNodes}
            accessibilityRole="button"
            accessibilityLabel="打开电脑节点与 MCP 管理"
            style={styles.softCardBtn}
          >
            <Text style={styles.softCardBtnText}>服务目录</Text>
          </Pressable>
        </View>
      </View>

      {__DEV__ && (
        <View style={[styles.card, { marginTop: tv.space.sm }]}>
          <View style={styles.capRow}>
            <View style={styles.capMain}>
              <Text style={styles.capTitle}>内核闭环与灵动岛自检</Text>
              <Text style={styles.capSub}>
                离线验证读写审批闭环与悬浮胶囊。
              </Text>
            </View>
            <Pressable
              onPress={onOpenDemo}
              accessibilityRole="button"
              accessibilityLabel="打开 Agent 内核自检"
              style={styles.softCardBtn}
            >
              <Text style={styles.softCardBtnText}>自检</Text>
            </Pressable>
          </View>
        </View>
      )}

      <View style={[styles.card, { marginTop: tv.space.sm }]}>
        <View style={styles.capRow}>
          <View style={styles.capMain}>
            <Text style={styles.capTitle}>Linux 沙箱 · {sandboxSummary}</Text>
            <Text style={styles.capSub}>
              内置离线 Alpine + Python 3 沙箱，开箱即用。
            </Text>
          </View>
          <Pressable
            onPress={onOpenSandbox}
            accessibilityRole="button"
            accessibilityLabel="打开本地 Linux 沙箱"
            style={styles.softCardBtn}
          >
            <Text style={styles.softCardBtnText}>打开管理页</Text>
          </Pressable>
        </View>
      </View>

      <SectionLabel text="浏览器工具" />
      <View style={styles.card}>
        <Text style={styles.capTitle}>内置后台浏览器</Text>
        <Text style={styles.hint}>受控浏览网页，支持登录接管与工作区联动。</Text>
        <View style={styles.refreshRow}>
          <Pressable
            onPress={onOpenBrowser}
            accessibilityRole="button"
            accessibilityLabel="打开内置后台浏览器"
            style={styles.softCardBtn}
          >
            <Text style={styles.softCardBtnText}>打开浏览器</Text>
          </Pressable>
        </View>
      </View>

      <Text style={styles.footnote}>
        当前状态：{configured ? `已配置（${modelName}）` : '尚未完成模型与 Key 配置'}。
      </Text>
      <View style={[styles.groupedCard, { marginTop: tv.space.md }]}>
        <SettingsRowHighlight focusKey={FOCUS_KEYS.DIAGNOSTICS} />
        <SettingsInsetRow
          icon="▣"
          title="副屏连接参数与诊断"
          accessibilityLabel="查看副屏连接参数与诊断"
          onPress={onOpenDiagnostics}
          divider={false}
          styles={styles}
        />
      </View>
      <Text style={styles.footnote}>界面版本 {appVersion}</Text>
    </>
  );
}

export function SettingsAboutPage({
  styles,
  appVersion,
}: {
  styles: SettingsStyles;
  appVersion: string;
}) {
  const tv = useTheme();
  return (
    <>
      <SettingsCard style={{ marginTop: tv.space.md }}>
        <SettingsRow
          first
          icon="ⓘ"
          title={settingsText('about.version')}
          trailing="value"
          value={appVersion}
          focusKey={FOCUS_KEYS.VERSION}
        />
      </SettingsCard>
      <Text style={styles.footnote}>界面版本 {appVersion}</Text>
    </>
  );
}
