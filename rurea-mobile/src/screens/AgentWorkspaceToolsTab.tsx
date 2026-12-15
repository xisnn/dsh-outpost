import React, { useCallback, useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { AgentHealthChecklistCard } from '../components/AgentHealthChecklistCard';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { copyTextToClipboard } from '../components/clipboard';
import { useTheme } from '../design/theme';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type AgentLocalToolResult,
  type AgentModelSettings,
  type BackgroundDisplayStatus,
  type PhoneCapabilities,
} from '../core/agent';
import {
  requestOrOpenNotificationPermission,
  subscribeLivePhoneCapabilities,
} from '../core/agentCapabilities';
import type { HealthItemAction } from '../core/agentR4';
import type { WorkspaceStyles } from './AgentWorkspaceStyles';

export function AgentWorkspaceToolsTab({
  active,
  styles,
  onError,
  onToast,
}: {
  active: boolean;
  styles: WorkspaceStyles;
  onError: (message: string | null) => void;
  onToast: (message: string) => void;
}) {
  const tv = useTheme();
  const nav = useNav();
  const [clipInput, setClipInput] = useState('Rurea 手机工作台剪贴板测试');
  const [webQueryInput, setWebQueryInput] = useState('今天人工智能最新进展');
  const [webUrlInput, setWebUrlInput] = useState('https://kotlinlang.org');
  const [toolBusy, setToolBusy] = useState(false);
  const [toolResult, setToolResult] = useState<AgentLocalToolResult | null>(null);
  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [modelSettings, setModelSettings] = useState<AgentModelSettings | null>(null);
  const [backgroundStatus, setBackgroundStatus] = useState<BackgroundDisplayStatus | null>(null);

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
    void loadHealthState();
    return subscribeLivePhoneCapabilities({
      onUpdate: (cap) => setPhone(cap),
      onForeground: () => {
        void loadHealthState();
      },
    });
  }, [active, loadHealthState]);

  const handleHealthAction = useCallback(
    (action: HealthItemAction) => {
      switch (action) {
        case 'openModelSettings':
          nav.push('AgentSettings');
          break;
        case 'openAccessibility':
          void agentClient.openAccessibilitySettings().catch((f) => onError(String(f)));
          break;
        case 'openOverlay':
          void agentClient.openOverlaySettings().catch((f) => onError(String(f)));
          break;
        case 'openNotifications':
          void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled))
            .then(() => loadHealthState())
            .catch((f) => onError(String(f)));
          break;
        case 'openBattery':
          void agentClient.openBatteryOptimizationSettings().catch((f) => onError(String(f)));
          break;
        default:
          nav.push('BackgroundDisplay');
          break;
      }
    },
    [loadHealthState, nav, onError, phone?.notificationsEnabled],
  );

  const runDirectTool = useCallback(
    async (toolName: string, args?: Record<string, unknown>) => {
      setToolBusy(true);
      try {
        const res = await agentClient.runLocalToolDirect(toolName, args);
        setToolResult(res);
        onError(null);
      } catch (failure) {
        onError(String((failure as Error)?.message ?? failure));
      } finally {
        setToolBusy(false);
      }
    },
    [onError],
  );

  return (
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
            onPress={() => void runDirectTool('phone_clipboard_write', { text: clipInput })}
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
            onPress={() => void runDirectTool('web_search', { query: webQueryInput, count: 3 })}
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
            onPress={() => void runDirectTool('web_fetch', { url: webUrlInput, maxChars: 4000 })}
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
                  onToast('已复制返回内容');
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
  );
}
