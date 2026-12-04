import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { switchColors } from '../design/switchColors';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Image,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { AgentTouchFeedbackOverlay } from '../components/AgentTouchFeedbackOverlay';
import { BackgroundScreenFullscreenModal } from '../components/BackgroundScreenFullscreenModal';
import { useAgentTouchFeedback } from '../core/agentTouchFeedback';
import { useTheme } from '../design/theme';
import {
  agentClient,
  type AgentSessionSummary,
  type BackgroundDisplayStatus,
  type BackgroundForegroundApp,
} from '../core/agent';
import { requestOrOpenNotificationPermission } from '../core/agentCapabilities';
import { canStopBackgroundDisplay, isBackgroundFailureState } from '../core/agentRecovery';

const EMPTY: BackgroundDisplayStatus = {
  supported: false,
  installed: false,
  shizukuRunning: false,
  permissionGranted: false,
  connected: false,
  displayId: -1,
  frameAvailable: false,
  state: 'idle',
  error: null,
  backend: 'none',
  builtinAvailable: false,
  builtinPaired: false,
  pairingPort: -1,
  pairingHost: '',
  connectPort: -1,
  connectHost: '',
  discovering: false,
  wifiConnected: true,
  tcpKeepaliveActive: false,
  pairingGuideActive: false,
  notificationsEnabled: true,
};

const failureText = (failure: unknown): string => String((failure as Error)?.message ?? failure);

function parseOptionalPort(raw: string): number {
  const digits = raw.replace(/\D+/g, '');
  if (!digits) return -1;
  const parsed = Number.parseInt(digits, 10);
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535 ? parsed : -1;
}
function RunPowerPreferences() {
  const showDialog = useDialog();
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [battery, setBattery] = useState<boolean | null>(null);
  const [keepScreen, setKeepScreen] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    const refreshPower = () => {
      void agentClient.isIgnoringBatteryOptimizations().then(value => { if (live) setBattery(value); }).catch(() => {});
      void agentClient.getRunKeepScreenOn().then(value => { if (live) setKeepScreen(value); }).catch(() => {});
    };
    refreshPower();
    const sub = AppState.addEventListener('change', value => { if (value === 'active') refreshPower(); });
    return () => { live = false; sub.remove(); };
  }, []);
  return <>
    <Pressable style={styles.preferenceRow} accessibilityRole="button" onPress={() => void agentClient.openBatteryOptimizationSettings().catch(e => showDialog('电池设置', String(e)))}>
      <View style={styles.preferenceText}><Text style={styles.preferenceTitle}>后台保活（电池无限制）</Text>
        <Text style={styles.preferenceBody}>{battery === null ? '检查中' : battery ? '已放行' : '去系统设置放行'} ›</Text>
        <Text style={styles.preferenceBody}>小米 HyperOS 和 vivo 手机还可在最近任务里给 Rurea 加锁，避免一键清理时被关闭。</Text></View>
    </Pressable>
    <View style={styles.preferenceRow}><Text style={[styles.preferenceTitle, styles.preferenceText]}>任务运行期间保持屏幕常亮</Text>
      <Switch accessibilityLabel="任务运行期间保持屏幕常亮" value={keepScreen === true} {...switchColors(tv.colors, keepScreen === true)} disabled={keepScreen === null}
        onValueChange={value => void agentClient.setRunKeepScreenOn(value).then(setKeepScreen).catch(e => showDialog('常亮设置', String(e)))} /></View>
  </>;
}

export function BackgroundDisplayScreen({ diagnostics = false, embedded = false, guideOnly = false, phoneReady = false, initialFullscreen = false, onFinish }: {
  diagnostics?: boolean; embedded?: boolean; guideOnly?: boolean; phoneReady?: boolean; initialFullscreen?: boolean; onFinish?: () => void;
} = {}) {
  const [previewSize, setPreviewSize] = useState({ width: 0, height: 0 });
  const showDialog = useDialog();
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [status, setStatus] = useState<BackgroundDisplayStatus>(EMPTY);
  const [frame, setFrame] = useState<string | null>(null);
  const [frameAspect, setFrameAspect] = useState(0.52);
  const [previewExpanded, setPreviewExpanded] = useState(true);
  const [fullscreenOpen, setFullscreenOpen] = useState(initialFullscreen);
  const [foregroundApp, setForegroundApp] = useState<BackgroundForegroundApp | null>(null);
  const [activeTasks, setActiveTasks] = useState<AgentSessionSummary[]>([]);
  const [busy, setBusy] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [savingKeepalive, setSavingKeepalive] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [pairPortInput, setPairPortInput] = useState('');
  const [connectPortInput, setConnectPortInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [authNotice, setAuthNotice] = useState<string | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(diagnostics);
  const errorSource = useRef<'read' | 'action' | 'pairing' | null>(null);

  const refresh = useCallback(async () => {
    try {
      const next = await agentClient.backgroundStatus();
      setStatus(next);
      const pairingRecovered = errorSource.current === 'pairing' && !next.error &&
        next.backend === 'builtin' && next.connected && next.displayId > 0;
      const pendingActionError = errorSource.current === 'action' || errorSource.current === 'pairing';
      if (pairingRecovered || !pendingActionError) {
        errorSource.current = next.error ? 'read' : null;
        setError(next.error ?? null);
      }
    } catch (failure) {
      errorSource.current = 'read';
      setError(failureText(failure));
    }
  }, []);

  useEffect(() => {
    void agentClient.getBackgroundAutoStart()
      .then((value) => setAutoStart(value.enabled))
      .catch(() => undefined);
    void agentClient.backgroundStartDiscovery().catch(() => undefined);
    return () => {
      void agentClient.backgroundStopDiscovery().catch(() => undefined);
    };
  }, []);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      await refresh();
      if (!stopped) timer = setTimeout(tick, 1000);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [refresh]);

  useEffect(() => {
    if (!status.connected) {
      setFrame(null);
      return;
    }
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      if (stopped) return;
      try {
        const next = await agentClient.backgroundFrame();
        if (!stopped && next) setFrame(next);
      } catch {
        // The status poll reports connection errors; a dropped frame is harmless.
      }
      if (!stopped) timer = setTimeout(tick, 700);
    };
    void tick();
    return () => {
      stopped = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [status.connected]);

  useEffect(() => {
    let live = true;
    const loadMeta = async () => {
      if (typeof agentClient.sessions === 'function') {
        try {
          const list = await agentClient.sessions();
          if (live && list?.sessions) {
            setActiveTasks(
              list.sessions.filter(
                (s: AgentSessionSummary) =>
                  s.runPhase === 'running' ||
                  s.runPhase === 'stopping' ||
                  s.runPhase === 'waiting_user' ||
                  s.runPhase === 'waiting_phone_seat',
              ),
            );
          }
        } catch {
          // Optional overview metadata
        }
      }
      if (status.connected && status.displayId > 0 && typeof agentClient.backgroundForegroundApp === 'function') {
        try {
          const fg = await agentClient.backgroundForegroundApp();
          if (live) setForegroundApp(fg);
        } catch {
          // Optional foreground app label
        }
      } else if (live) {
        setForegroundApp(null);
      }
    };
    void loadMeta();
    const timer = setInterval(() => void loadMeta(), 2500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [status.connected, status.displayId]);

  const start = useCallback(async () => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.backgroundStart());
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const connectBuiltin = useCallback(async () => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      const next = await agentClient.backgroundConnectBuiltin(parseOptionalPort(connectPortInput));
      setStatus(next);
      if (next.error) {
        errorSource.current = 'action';
        setError(next.error);
      }
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, [connectPortInput]);

  const pairWireless = useCallback(async () => {
    const cleaned = pairCode.replace(/\D+/g, '');
    if (cleaned.length !== 6) {
      errorSource.current = 'pairing';
      setError('请输入系统无线调试弹窗里的 6 位数字配对码');
      return;
    }
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      let next = await agentClient.backgroundPairWireless(cleaned, parseOptionalPort(pairPortInput));
      setStatus(next);
      setPairCode('');
      const connectPort = parseOptionalPort(connectPortInput);
      if (next.builtinPaired && (next.connectPort && next.connectPort > 0 || connectPort > 0) && !next.connected) {
        next = await agentClient.backgroundConnectBuiltin(connectPort);
        setStatus(next);
      }
      if (next.error) {
        errorSource.current = 'pairing';
        setError(next.error);
      }
    } catch (failure) {
      errorSource.current = 'pairing';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, [pairCode, pairPortInput, connectPortInput]);

  const openWirelessSettings = useCallback(async () => {
    errorSource.current = null;
    setError(null);
    try {
      const prep = await agentClient.prepareSystemAuthorization().catch(() => null);
      if (prep?.action === 'blocked') {
        errorSource.current = 'action';
        setError(prep.hint || '请先停止当前任务，再进行系统授权/更新');
        return;
      }
      setAuthNotice(prep?.action === 'released' ? prep.hint : null);
      if (status.notificationsEnabled === false) {
        await requestOrOpenNotificationPermission(false).catch(() => undefined);
      }
      const guideStatus = await agentClient.backgroundStartPairingGuide().catch(() => null);
      if (guideStatus) setStatus(guideStatus);
      await agentClient.backgroundStartDiscovery().catch(() => undefined);
      const result = await agentClient.openWirelessDebuggingSettings();
      if (!result.opened) {
        errorSource.current = 'action';
        setError('无法直接跳转无线调试页，请在系统「设置 → 开发者选项 → 无线调试」开启');
      }
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    }
  }, [status.notificationsEnabled]);

  const stopPairingGuide = useCallback(async () => {
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.backgroundStopPairingGuide());
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    }
  }, []);

  const openWifi = useCallback(async () => {
    errorSource.current = null;
    setError(null);
    try {
      const result = await agentClient.openWifiSettings();
      if (!result.opened) {
        errorSource.current = 'action';
        setError('无法弹出 Wi-Fi 面板，请从顶部状态栏开启 Wi-Fi');
      }
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    }
  }, []);

  const launch = useCallback(async (packageName: string) => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.backgroundLaunch(packageName));
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const toggleAutoStart = useCallback(async (next: boolean) => {
    setAutoStart(next);
    errorSource.current = null;
    setError(null);
    try {
      await agentClient.setBackgroundAutoStart(next);
    } catch (failure) {
      setAutoStart(!next);
      errorSource.current = 'action';
      setError(failureText(failure));
    }
  }, []);

  const toggleTcpKeepalive = useCallback(async (enabled: boolean) => {
    setSavingKeepalive(true);
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.setBackgroundTcpKeepalive(enabled));
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setSavingKeepalive(false);
    }
  }, []);

  const retry = useCallback(async () => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.backgroundRetry());
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const stop = useCallback(async () => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      setStatus(await agentClient.backgroundStop());
      setFrame(null);
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const openShizuku = useCallback(async () => {
    setBusy(true);
    errorSource.current = null;
    setError(null);
    try {
      const result = await agentClient.backgroundOpenShizuku();
      if (!result.opened) {
        errorSource.current = 'action';
        setError(result.installed ? '未能打开 Shizuku' : '未安装 Shizuku');
      }
    } catch (failure) {
      errorSource.current = 'action';
      setError(failureText(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  const touchEvents = useAgentTouchFeedback(status.displayId);
  const connected = status.connected && status.displayId > 0;
  const usable = connected && status.permissionGranted;
  const needsAuthorize = status.shizukuRunning && !status.permissionGranted && status.backend !== 'builtin';
  const startLabel = needsAuthorize ? '重新授权后台虚拟屏' : '唤醒后台虚拟屏';
  const connecting = ['starting', 'binding', 'retrying'].includes(status.state);
  const canStop = canStopBackgroundDisplay(status);
  const canRetry = isBackgroundFailureState(status.state) && !status.connected;
  const stopLabel = status.connected ? '停止并释放' : '取消连接';
  const backendLabel = status.backend === 'builtin'
    ? '内置免 Shizuku'
    : status.backend === 'shizuku' ? '外置 Shizuku' : '未就绪';
  const pairingPortLabel = status.pairingPort && status.pairingPort > 0
    ? `${status.pairingHost || '127.0.0.1'}:${status.pairingPort}`
    : status.discovering ? '正在扫描无线调试配对端口…' : '未扫描';
  const connectPortLabel = status.connectPort && status.connectPort > 0
    ? `${status.connectHost || '127.0.0.1'}:${status.connectPort}`
    : '未检测到（可开启无线调试或手填端口）';
  const keepaliveEnabled = status.tcpKeepaliveEnabled ?? true;
  const offlineReady = keepaliveEnabled && status.tcpKeepaliveActive === true;
  const showWifiWarning = !connected && status.wifiConnected === false && !offlineReady;
  const needsAttention = Boolean(error || needsAuthorize);

  const [manualStep, setManualStep] = useState(0);
  const paired = Boolean(status.builtinPaired || status.connected);
  const detected = paired ? 2 : status.wirelessDebugging ? 1 : 0;
  const current = Math.max(manualStep, detected);
  const guideItems = [
    ['打开无线调试', '连接 Wi-Fi，在「开发者选项」里打开「无线调试」。找不到开发者选项时，在「关于手机」里连续点版本号。'],
    ['输入 6 位配对码', '点「使用配对码配对设备」。保留系统弹窗，下拉通知栏，在 Rurea 的通知里输入 6 位配对码。'],
    ['打开无障碍开关', '在系统无障碍设置里选择 Rurea，打开「使用 Rurea」。需要代点或读屏时再开启也可以。'],
  ];
  const wizard = <View style={styles.card}>
    <Text style={styles.heroTitle}>手机操作向导</Text>
    {guideItems.map(([title, body], i) => {
      const confirmed = i === 2 ? phoneReady : i < detected;
      const expanded = !confirmed && current === i;
      return <View key={title} style={styles.steps}>
        <Text style={styles.stepTitle}>{confirmed ? '✓' : i + 1}  {title}</Text>
        {expanded && <>
          <Text style={styles.stepBody}>{body}</Text>
          <Pressable accessibilityRole="button" accessibilityLabel={i === 2 ? '打开无障碍设置' : '开始通知栏配对并打开无线调试'}
            style={styles.primaryBtn} onPress={() => i === 2 ? void agentClient.openAccessibilitySettings().catch(e => setError(failureText(e))) : void openWirelessSettings()}>
            <Text style={styles.primaryText}>{i === 2 ? '打开无障碍设置' : '打开无线调试设置'}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.secondaryBtn} onPress={() => setManualStep(i + 1)}>
            <Text style={styles.secondaryText}>我已打开，下一步</Text>
          </Pressable>
        </>}
      </View>;
    })}
    {onFinish && (current >= 3 || (current >= 2 && phoneReady)) && <Pressable accessibilityRole="button" style={styles.primaryBtn} onPress={onFinish}><Text style={styles.primaryText}>进入对话</Text></Pressable>}
    {!onFinish && current >= 3 && !paired && <Pressable accessibilityRole="button" style={styles.secondaryBtn} onPress={() => setManualStep(0)}><Text style={styles.secondaryText}>重新查看配对步骤</Text></Pressable>}
  </View>;
  const renderError = error ? (
    <View style={styles.errorBox} accessibilityLiveRegion="polite">
      <Text style={styles.error}>这一步没有完成，可以重试或查看诊断。</Text>
      <Pressable
        onPress={() => setAdvancedOpen(true)}
        accessibilityRole="button"
        accessibilityLabel="展开高级选项与诊断"
        style={styles.errorAction}
      >
        <Text style={styles.errorActionText}>查看诊断与排障</Text>
      </Pressable>
    </View>
  ) : null;

  if (guideOnly) return <ScrollView contentContainerStyle={styles.content}>{wizard}{error && <Text style={styles.error}>暂时无法打开，请在系统设置中手动操作。</Text>}</ScrollView>;
  const Container = embedded ? View : ScrollView;
  return (
    <View style={styles.root}>
      {!embedded && <Header title="后台副屏" subtitle="无线配对与后台小窗" />}
      <Container {...(embedded ? {} : { contentContainerStyle: styles.content })}>
        {authNotice ? (
          <View style={styles.card}>
            <Text style={styles.hint}>{authNotice}</Text>
          </View>
        ) : null}
        {!paired ? (
          <>{wizard}{renderError}</>
        ) : (
          <View style={styles.card}>
            <View style={styles.heroStatusRow}>
              <View style={[styles.statusBadge, connected ? styles.successBadge : styles.brandBadge]}>
                <View style={[styles.statusDot, { backgroundColor: connected ? tv.colors.success : tv.colors.brand }]} />
                <Text style={[styles.statusBadgeText, { color: connected ? tv.colors.success : tv.colors.brand }]}>
                  {connected
                    ? '后台副屏运行中'
                    : needsAuthorize ? '需要重新授权' : '已配对 · 待命中'}
                </Text>
              </View>
              {offlineReady ? <Text style={styles.lightTag}>移动数据可用</Text> : null}
            </View>
            <Text style={styles.heroTitle}>{connected ? '副屏此刻，清晰可见' : '随时唤醒你的第二块屏幕'}</Text>
            <Text style={styles.heroBody}>
              {connected
                ? foregroundApp?.label
                  ? `正在使用「${foregroundApp.label}」· 独立运行于后台屏，不占用当前聊天。`
                  : '应用运行在独立后台屏，不占用当前聊天画面。'
                : '配对凭据已保存，轻点即可连接。'}
            </Text>
            {activeTasks.length > 0 ? (
              <View style={styles.taskSummaryList}>
                {activeTasks.map((task) => {
                  const needsYou = task.runPhase === 'waiting_user' || task.runPhase === 'waiting_phone_seat';
                  return (
                    <View key={task.id} style={styles.taskSummaryRow}>
                      <View
                        style={[
                          styles.statusDot,
                          { backgroundColor: needsYou ? tv.colors.warning : tv.colors.success },
                        ]}
                      />
                      <Text style={styles.taskSummaryTitle} numberOfLines={1}>
                        {task.title}
                      </Text>
                      <Text
                        style={[
                          styles.taskSummaryPhase,
                          needsYou ? { color: tv.colors.warning } : null,
                        ]}
                      >
                        {needsYou ? '等你处理' : '进行中'}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}
            {(status.accessibilityRepairStatus === 'USER_CONFIRMATION' || status.accessibilityRepairStatus === 'GAVE_UP') && (
              <Pressable accessibilityRole="button" onPress={() => void agentClient.openAccessibilitySettings().catch(e => showDialog("无障碍设置", String(e)))} style={styles.secondaryBtn}>
                <Text style={styles.secondaryText}>无障碍需要确认，打开 Android 设置</Text>
              </Pressable>
            )}
            {connected ? (
              <>
                <View style={styles.previewToolbar}>
                  <Pressable
                    onPress={() => setPreviewExpanded((open) => !open)}
                    accessibilityRole="button"
                    accessibilityLabel={previewExpanded ? '收起实时画面预览' : '展开实时画面预览'}
                    style={styles.previewToggleBtn}
                  >
                    <Text style={styles.previewToggleText}>
                      {previewExpanded ? '收起画面' : '看画面'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => setFullscreenOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel="全屏缩放与操控后台屏"
                    style={styles.fullscreenEntryBtn}
                  >
                    <Text style={styles.fullscreenEntryText}>全屏查看 (1–6×)</Text>
                  </Pressable>
                </View>
                {previewExpanded ? (
                  <Pressable
                    onPress={() => setFullscreenOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel="轻点实时预览进入全屏 1 到 6 倍缩放查看"
                    style={styles.previewCard}
                    onLayout={event => setPreviewSize({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })}
                  >
                    {frame ? (
                      <Image
                        source={{ uri: `data:image/png;base64,${frame}` }}
                        style={[styles.preview, frameAspect > 1 ? styles.previewLandscape : null]}
                        resizeMode="contain"
                        accessibilityLabel="后台虚拟屏实时预览"
                        onLoad={event => {
                          const source = event.nativeEvent.source;
                          if (source.width > 0 && source.height > 0) setFrameAspect(source.width / source.height);
                        }}
                      />
                    ) : (
                      <View style={styles.previewEmpty}>
                        <ActivityIndicator color={tv.colors.brand} />
                        <Text style={styles.previewEmptyText}>画面接入中…</Text>
                      </View>
                    )}
                    <AgentTouchFeedbackOverlay events={touchEvents} width={previewSize.width} height={previewSize.height} />
                  </Pressable>
                ) : null}
                <View style={styles.controlRow}>
                  <Pressable
                    onPress={() => void launch('com.android.settings')}
                    disabled={busy || !usable}
                    accessibilityRole="button"
                    accessibilityLabel="在副屏打开设置"
                    style={[styles.secondaryBtn, busy || !usable ? styles.muted : null]}
                  >
                    <Text style={styles.secondaryText}>在副屏打开设置</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void launch('com.android.contacts')}
                    disabled={busy || !usable}
                    accessibilityRole="button"
                    accessibilityLabel="在副屏打开联系人"
                    style={[styles.secondaryBtn, busy || !usable ? styles.muted : null]}
                  >
                    <Text style={styles.secondaryText}>在副屏打开联系人</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void stop()}
                    disabled={busy || !canStop}
                    accessibilityRole="button"
                    accessibilityLabel={stopLabel}
                    style={[styles.dangerBtn, busy || !canStop ? styles.muted : null]}
                  >
                    <Text style={styles.dangerText}>{stopLabel}</Text>
                  </Pressable>
                </View>
              </>
            ) : (
              <Pressable
                onPress={() => void start()}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel={startLabel}
                style={[styles.primaryBtn, styles.fullButton, busy ? styles.muted : null]}
              >
                <Text style={styles.primaryText}>{busy ? '正在唤醒…' : startLabel}</Text>
              </Pressable>
            )}
            {connecting ? (
              <View style={styles.progressRow}>
                <ActivityIndicator size="small" color={tv.colors.brand} />
                <Text style={styles.progressText}>{status.state === 'retrying' ? '连接已断开，正在自动重试…' : '正在启动后台守护服务…'}</Text>
              </View>
            ) : null}
            {needsAuthorize ? <Text style={styles.error}>后台副屏需要重新授权，请按系统提示确认。</Text> : null}
            {renderError}
            {canRetry ? (
              <Pressable onPress={() => void retry()} disabled={busy} accessibilityRole="button" accessibilityLabel="重试连接后台屏" style={[styles.secondaryBtn, styles.retryButton, busy ? styles.muted : null]}>
                <Text style={styles.secondaryText}>重试连接</Text>
              </Pressable>
            ) : null}
          </View>
        )}

        <View style={styles.card}>
          <Text style={styles.sectionTitle}>日常偏好</Text>
          <RunPowerPreferences />
          <View style={styles.preferenceRow}>
            <View style={styles.preferenceText}>
              <Text style={styles.preferenceTitle}>按需自动唤醒</Text>
              <Text style={styles.preferenceBody}>纯聊天不启动副屏，仅在 Rurea 需要操作手机应用时拉起，并在聊天页右下角浮出小窗。</Text>
            </View>
            <Switch value={autoStart} {...switchColors(tv.colors, autoStart)} disabled={busy} onValueChange={(value) => void toggleAutoStart(value)} accessibilityLabel="按需自动唤醒后台虚拟屏" />
          </View>
          <View style={styles.divider} />
          <View style={styles.preferenceRow}>
            <View style={styles.preferenceText}>
              <Text style={styles.preferenceTitle}>离开 Wi-Fi 后继续使用</Text>
              <Text style={styles.preferenceBody}>离开 Wi-Fi 也能使用副屏。同一公共网络上的其他设备可能发现此连接，可随时关闭。</Text>
            </View>
            <Switch value={keepaliveEnabled} {...switchColors(tv.colors, keepaliveEnabled)} disabled={!status.supported || savingKeepalive} onValueChange={toggleTcpKeepalive} accessibilityLabel="离开 Wi-Fi 后继续使用副屏" />
          </View>
          {!keepaliveEnabled && status.tcpKeepaliveActive ? <Text style={styles.portNotice}>已停止自动开启。已有连接会在重启手机或关闭无线调试后彻底关闭。</Text> : null}
        </View>

        {showWifiWarning ? (
          <View style={styles.wifiBanner}>
            <Text style={styles.wifiBannerTitle}>当前仅使用移动数据</Text>
            <Text style={styles.wifiBannerBody}>{keepaliveEnabled ? '请连接 Wi-Fi 或热点并开启无线调试，激活后断开 Wi-Fi 也能启动副屏。' : '移动数据连接已关闭，请连接 Wi-Fi 或热点并开启无线调试。'}</Text>
            <Pressable onPress={() => void openWifi()} disabled={busy} accessibilityRole="button" accessibilityLabel="去连接 Wi-Fi" style={[styles.secondaryBtn, styles.wifiButton, busy ? styles.muted : null]}>
              <Text style={styles.secondaryText}>去连接 Wi-Fi</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={[styles.card, styles.advancedCard]}>
          <Pressable onPress={() => setAdvancedOpen((open) => !open)} accessibilityRole="button" accessibilityLabel={advancedOpen ? '收起高级选项与诊断' : '展开高级选项与诊断'} accessibilityState={{ expanded: advancedOpen }} style={styles.advancedToggle}>
            <View style={styles.advancedHeading}>
              <Text style={styles.sectionTitle}>高级选项与诊断</Text>
              <Text style={styles.advancedSubtitle}>{needsAttention ? '有需要处理的问题' : '手动配对、连接与底层状态'}</Text>
            </View>
            <Text style={[styles.chevron, advancedOpen ? styles.chevronOpen : null]}>⌄</Text>
          </Pressable>
          {advancedOpen ? (
            <View style={styles.advancedContent}>
              <Text style={styles.advancedSectionTitle}>手动配对与连接</Text>
              <Text style={styles.hint}>分屏时可直接输入系统弹窗中的信息；通常优先使用通知栏配对。</Text>
              <View style={styles.inputRow}>
                <TextInput value={pairCode} onChangeText={setPairCode} placeholder="6 位配对码" placeholderTextColor={tv.colors.textFaint} keyboardType="number-pad" maxLength={6} accessibilityLabel="无线调试 6 位配对码" style={[styles.input, styles.inputFlex]} />
                <TextInput value={pairPortInput} onChangeText={setPairPortInput} placeholder={(status.pairingPort ?? -1) > 0 ? `端口 ${status.pairingPort}` : '配对端口（自动）'} placeholderTextColor={tv.colors.textFaint} keyboardType="number-pad" maxLength={5} accessibilityLabel="无线调试配对端口" style={[styles.input, styles.portInput]} />
              </View>
              <View style={styles.advancedActions}>
                <Pressable onPress={() => void pairWireless()} disabled={busy} accessibilityRole="button" accessibilityLabel="完成无线调试配对" style={[styles.secondaryBtn, busy ? styles.muted : null]}><Text style={styles.secondaryText}>完成配对</Text></Pressable>
                <Pressable onPress={() => void openWirelessSettings()} disabled={busy} accessibilityRole="button" accessibilityLabel="打开无线调试设置" style={[styles.secondaryBtn, busy ? styles.muted : null]}><Text style={styles.secondaryText}>打开无线调试设置</Text></Pressable>
                {status.pairingGuideActive ? <Pressable onPress={() => void stopPairingGuide()} disabled={busy} accessibilityRole="button" accessibilityLabel="关闭配对通知" style={[styles.secondaryBtn, busy ? styles.muted : null]}><Text style={styles.secondaryText}>关闭配对通知</Text></Pressable> : null}
              </View>
              <View style={styles.inputRow}>
                <TextInput value={connectPortInput} onChangeText={setConnectPortInput} placeholder={(status.connectPort ?? -1) > 0 ? `连接端口 ${status.connectPort}` : keepaliveEnabled ? '连接端口（自动 / 5555）' : '无线调试连接端口（自动）'} placeholderTextColor={tv.colors.textFaint} keyboardType="number-pad" maxLength={5} accessibilityLabel="无线调试连接端口" style={[styles.input, styles.inputFlex]} />
                <Pressable onPress={() => void connectBuiltin()} disabled={busy} accessibilityRole="button" accessibilityLabel="使用指定端口连接后台虚拟屏" style={[styles.secondaryBtn, busy ? styles.muted : null]}><Text style={styles.secondaryText}>{busy ? '连接中…' : '自定义连接'}</Text></Pressable>
              </View>
              <Text style={styles.advancedSectionTitle}>底层诊断</Text>
              {error && <Text style={styles.error}>{error}</Text>}
              <Row styles={styles} label="Android" value={status.supported ? '支持' : '需要 Android 12+'} />
              <Row styles={styles} label="当前通道" value={backendLabel} good={status.backend !== 'none'} />
              <Row styles={styles} label="Shizuku" value={!status.installed ? '未安装' : status.shizukuRunning ? '运行中' : '未运行'} good={status.shizukuRunning} />
              <Row styles={styles} label="权限" value={status.permissionGranted ? '已授权' : '未授权'} good={status.permissionGranted} />
              <Row styles={styles} label="后台服务" value={status.connected ? '已连接' : '未连接'} good={status.connected} />
              <Row styles={styles} label="displayId" value={status.displayId > 0 ? String(status.displayId) : '—'} />
              <Row styles={styles} label="画面" value={status.frameAvailable ? '有帧' : '暂无'} good={status.frameAvailable} />
              <Row styles={styles} label="state" value={status.state} />
              <Row styles={styles} label="配对服务" value={pairingPortLabel} />
              <Row styles={styles} label="调试端口" value={connectPortLabel} good={status.builtinAvailable} />
              <Row styles={styles} label="5G 保活端口（本机 5555）" value={status.tcpKeepaliveActive ? '仍在监听' : keepaliveEnabled ? '待激活' : '未检测到监听'} good={offlineReady} />
              <Text style={styles.advancedSectionTitle}>兼容与准备</Text>
              {status.installed && !status.shizukuRunning ? <Pressable onPress={() => void openShizuku()} disabled={busy} accessibilityRole="button" accessibilityLabel="打开外置 Shizuku" style={[styles.secondaryBtn, styles.shizukuButton, busy ? styles.muted : null]}><Text style={styles.secondaryText}>打开外置 Shizuku</Text></Pressable> : null}
              <Text style={styles.hint}>1. 首次激活先连接 Wi-Fi 或热点，使用通知栏完成一次配对。</Text>
              <Text style={styles.hint}>2. Rurea 会完成配对并启动副屏。开启 5G 保活时，手机重启后需再连接一次 Wi-Fi 并开启无线调试以恢复保活。</Text>
              <Text style={styles.hint}>3. 小米 / 澎湃 OS 请同时开启「USB 调试（安全设置）」，以允许副屏注入点击与输入。</Text>
              <Text style={styles.hint}>4. 系统授权让位：跳转无线调试、无障碍等系统敏感页前，Rurea 会自动暂停空闲副屏，避免小米/澎湃 OS 把「USB 安装确认 / 权限授权」弹窗路由到看不见的副屏；任务进行中会提示先停止。Rurea 绝不会自动点击或绕过任何系统确认弹窗。</Text>
              <Text style={styles.hint}>后台屏未连接或授权失效时，聊天与常用功能照常可用，绝不会悄悄切回主屏抢占控制。</Text>
            </View>
          ) : null}
        </View>
      </Container>
      {fullscreenOpen ? (
        <BackgroundScreenFullscreenModal
          visible={fullscreenOpen}
          connected={connected}
          displayId={status.displayId}
          frame={frame}
          foregroundLabel={foregroundApp?.label ?? null}
          onClose={() => setFullscreenOpen(false)}
        />
      ) : null}
    </View>
  );
}

function Row({ styles, label, value, good }: { styles: ReturnType<typeof makeStyles>; label: string; value: string; good?: boolean }) {
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, good ? styles.good : null]}>{value}</Text>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { padding: tv.layout.screenPadding, paddingTop: tv.space.md, paddingBottom: tv.space.xxxl, gap: tv.space.lg },
    card: { padding: tv.space.lg, borderRadius: tv.radius.xl, backgroundColor: C.surfaceElevated, borderWidth: StyleSheet.hairlineWidth, borderColor: C.border },
    eyebrow: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600', letterSpacing: 0.5 },
    heroTitle: { color: C.text, fontSize: tv.type.xl, lineHeight: tv.type.xl * 1.4, fontWeight: '600', marginTop: tv.space.sm },
    heroBody: { color: C.textSecondary, fontSize: tv.type.sm, lineHeight: tv.type.sm * 1.6, marginTop: tv.space.xs },
    steps: { gap: tv.space.lg, marginTop: tv.space.xl, marginBottom: tv.space.xl },
    step: { flexDirection: 'row', alignItems: 'flex-start', gap: tv.space.md },
    stepNumber: { width: 26, height: 26, borderRadius: 13, backgroundColor: C.brandWash, alignItems: 'center', justifyContent: 'center' },
    stepNumberText: { color: C.brand, fontSize: tv.type.sm, fontWeight: '700' },
    stepText: { flex: 1 },
    stepTitle: { color: C.text, fontSize: tv.type.base, fontWeight: '600', lineHeight: tv.type.base * 1.5 },
    stepBody: { color: C.textSecondary, fontSize: tv.type.sm, lineHeight: tv.type.sm * 1.55, marginTop: 2 },
    primaryBtn: { minHeight: 48, paddingHorizontal: 18, paddingVertical: 10, borderRadius: tv.radius.pill, backgroundColor: C.brand, alignItems: 'center', justifyContent: 'center' },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600', textAlign: 'center' },
    fullButton: { alignSelf: 'stretch' },
    secondaryBtn: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 9, borderRadius: tv.radius.pill, backgroundColor: C.fillControl, alignItems: 'center', justifyContent: 'center' },
    secondaryText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500', textAlign: 'center' },
    dangerBtn: { minHeight: 44, paddingHorizontal: 14, paddingVertical: 9, borderRadius: tv.radius.pill, backgroundColor: C.dangerWash, alignItems: 'center', justifyContent: 'center' },
    dangerText: { color: C.danger, fontSize: tv.type.xs, fontWeight: '500' },
    muted: { opacity: 0.45 },
    heroStatusRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: tv.space.sm },
    statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, paddingVertical: 6, borderRadius: tv.radius.pill },
    successBadge: { backgroundColor: C.successWash },
    brandBadge: { backgroundColor: C.brandWash },
    statusDot: { width: 6, height: 6, borderRadius: 3 },
    statusBadgeText: { fontSize: tv.type.xs, fontWeight: '600' },
    lightTag: { color: C.textTertiary, fontSize: tv.type.xs, paddingHorizontal: 8, paddingVertical: 5 },
    taskSummaryList: { marginTop: tv.space.md, gap: 6 },
    taskSummaryRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 11, paddingVertical: 8, borderRadius: tv.radius.md, backgroundColor: C.bgRaised },
    taskSummaryTitle: { flex: 1, color: C.text, fontSize: tv.type.xs, fontWeight: '600' },
    taskSummaryPhase: { color: C.success, fontSize: tv.type.micro, fontWeight: '600' },
    previewToolbar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: tv.space.md, gap: tv.space.sm },
    previewToggleBtn: { minHeight: 40, paddingHorizontal: 12, borderRadius: tv.radius.pill, backgroundColor: C.fillControl, justifyContent: 'center' },
    previewToggleText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600' },
    fullscreenEntryBtn: { minHeight: 40, paddingHorizontal: 14, borderRadius: tv.radius.pill, backgroundColor: C.brandWash, justifyContent: 'center' },
    fullscreenEntryText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600' },
    previewCard: { marginTop: tv.space.sm, height: 260, paddingVertical: 8, borderRadius: tv.radius.lg, backgroundColor: C.bgOverlay, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' },
    preview: { width: '100%', height: '100%' },
    previewLandscape: { maxHeight: 220 },
    previewEmpty: { height: 190, alignItems: 'center', justifyContent: 'center', gap: tv.space.sm },
    previewEmptyText: { color: C.textTertiary, fontSize: tv.type.xs },
    controlRow: { flexDirection: 'row', flexWrap: 'wrap', gap: tv.space.sm, marginTop: tv.space.md },
    progressRow: { flexDirection: 'row', alignItems: 'center', gap: tv.space.sm, marginTop: tv.space.md },
    progressText: { color: C.textSecondary, fontSize: tv.type.xs, flex: 1 },
    guideActiveHint: { color: C.brand, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.55, marginTop: tv.space.md },
    errorBox: { marginTop: tv.space.md, padding: tv.space.md, borderRadius: tv.radius.md, backgroundColor: C.dangerWash },
    error: { color: C.danger, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.55, marginTop: tv.space.sm },
    errorAction: { marginTop: tv.space.sm, alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
    errorActionText: { color: C.danger, fontSize: tv.type.xs, fontWeight: '600', textDecorationLine: 'underline' },
    retryButton: { alignSelf: 'flex-start', marginTop: tv.space.md },
    sectionTitle: { color: C.text, fontSize: tv.type.base, fontWeight: '600' },
    preferenceRow: { flexDirection: 'row', alignItems: 'center', gap: tv.space.md },
    preferenceText: { flex: 1 },
    preferenceTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600', lineHeight: tv.type.sm * 1.5 },
    preferenceBody: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.65, marginTop: tv.space.xs },
    divider: { height: StyleSheet.hairlineWidth, backgroundColor: C.border, marginVertical: tv.space.lg },
    portNotice: { color: C.warning, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.55, marginTop: tv.space.sm },
    wifiBanner: { padding: tv.space.lg, borderRadius: tv.radius.lg, backgroundColor: C.brandWash },
    wifiBannerTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600' },
    wifiBannerBody: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.6, marginTop: tv.space.xs },
    wifiButton: { alignSelf: 'flex-start', marginTop: tv.space.md },
    advancedCard: { paddingVertical: tv.space.sm },
    advancedToggle: { minHeight: 64, flexDirection: 'row', alignItems: 'center', gap: tv.space.md, paddingVertical: tv.space.sm },
    advancedHeading: { flex: 1 },
    advancedSubtitle: { color: C.textTertiary, fontSize: tv.type.xs, marginTop: tv.space.xs },
    chevron: { color: C.textTertiary, fontSize: tv.type.xl, lineHeight: tv.type.xl },
    chevronOpen: { transform: [{ rotate: '180deg' }] },
    advancedContent: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border, paddingTop: tv.space.md, paddingBottom: tv.space.sm },
    advancedSectionTitle: { color: C.text, fontSize: tv.type.sm, fontWeight: '600', marginTop: tv.space.md, marginBottom: tv.space.sm },
    hint: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.65, marginTop: tv.space.sm },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: tv.space.sm, marginTop: tv.space.sm },
    input: { minHeight: 44, paddingHorizontal: tv.space.md, borderRadius: tv.radius.md, borderWidth: StyleSheet.hairlineWidth, borderColor: C.borderStrong, backgroundColor: C.bg, color: C.text, fontSize: tv.type.xs },
    inputFlex: { flex: 1 },
    portInput: { width: 132 },
    advancedActions: { flexDirection: 'row', flexWrap: 'wrap', gap: tv.space.sm, marginTop: tv.space.sm },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 6, gap: tv.space.md },
    label: { color: C.textTertiary, fontSize: tv.type.xs },
    value: { color: C.textSecondary, fontSize: tv.type.xs, textAlign: 'right', flexShrink: 1 },
    good: { color: C.success },
    shizukuButton: { alignSelf: 'flex-start', marginBottom: tv.space.sm },
  });
}
