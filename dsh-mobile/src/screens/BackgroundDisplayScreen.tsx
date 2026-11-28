/**
 * 实验：后台虚拟屏（支持内置免 Shizuku 通道 + 外置 Shizuku 兼容）。
 *
 * 只负责展示/控制“副屏”这一层：内置无线调试配对与启动、Shizuku 权限、
 * 后台服务连接、displayId、打开设置/联系人、缩略帧。它不改变 P6 的主屏
 * Agent 路径；后台屏不可用时仍然可以使用前台聊天和审批。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SectionLabel } from '../components/ui';
import { useTheme } from '../design/theme';
import {
  agentClient,
  type BackgroundDisplayStatus,
} from '../core/agent';
import { requestOrOpenNotificationPermission } from '../core/agentCapabilities';
import {
  canStopBackgroundDisplay,
  isBackgroundFailureState,
} from '../core/agentRecovery';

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

export function BackgroundDisplayScreen() {
  const tv = useTheme();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [status, setStatus] = useState<BackgroundDisplayStatus>(EMPTY);
  const [frame, setFrame] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [autoStart, setAutoStart] = useState(false);
  const [savingKeepalive, setSavingKeepalive] = useState(false);
  const [pairCode, setPairCode] = useState('');
  const [pairPortInput, setPairPortInput] = useState('');
  const [connectPortInput, setConnectPortInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The 1s status poll carries its own error field; without a source tag it
  // also wipes whatever an action just reported.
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
      const explicitPort = parseOptionalPort(connectPortInput);
      const next = await agentClient.backgroundConnectBuiltin(explicitPort);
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
      const pairPort = parseOptionalPort(pairPortInput);
      let next = await agentClient.backgroundPairWireless(cleaned, pairPort);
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
      // Roll the switch back: leaving it on while the store rejected the write
      // tells the user auto-start is armed when it is not.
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

  const connected = status.connected && status.displayId > 0;
  const usable = connected && status.permissionGranted;
  const needsAuthorize = status.shizukuRunning && !status.permissionGranted && status.backend !== 'builtin';
  const startLabel = needsAuthorize ? '重新授权后台屏' : '启动后台屏';
  const connecting = ['starting', 'binding', 'retrying'].includes(status.state);
  const canStop = canStopBackgroundDisplay(status);
  const canRetry = isBackgroundFailureState(status.state) && !status.connected;
  const stopLabel = status.connected ? '停止并释放' : '取消连接';

  const backendLabel =
    status.backend === 'builtin'
      ? '内置免 Shizuku'
      : status.backend === 'shizuku'
        ? '外置 Shizuku'
        : '未就绪';
  const pairingPortLabel =
    status.pairingPort && status.pairingPort > 0
      ? `${status.pairingHost || '127.0.0.1'}:${status.pairingPort}`
      : status.discovering
        ? '正在扫描无线调试配对端口…'
        : '未扫描';
  const connectPortLabel =
    status.connectPort && status.connectPort > 0
      ? `${status.connectHost || '127.0.0.1'}:${status.connectPort}`
      : '未检测到（可开启无线调试或手填端口）';
  const keepaliveEnabled = status.tcpKeepaliveEnabled ?? true;
  const offlineReady = keepaliveEnabled && status.tcpKeepaliveActive === true;
  const wifiLabel = offlineReady
    ? '5G / 离线可用（本机 5555 保活已开启）'
    : status.wifiConnected
      ? '已连接 Wi-Fi（可直接无线调试）'
      : '未连接 Wi-Fi';
  const showWifiWarning = !connected && status.wifiConnected === false && !offlineReady;

  return (
    <View style={styles.root}>
      <Header title="后台屏（实验）" subtitle="免电脑通知栏配对 / 5G 离线保活" />
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.notice}>
          首次使用内置副屏时，请连接 Wi-Fi，点击「通知栏配对 · 打开无线调试设置」，在通知栏输入系统的 6 位配对码。
        </Text>

        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.label}>自动启动</Text>
            <Switch
              value={autoStart}
              onValueChange={(value) => void toggleAutoStart(value)}
              trackColor={{ false: tv.colors.borderStrong, true: tv.colors.accentDim }}
              thumbColor={autoStart ? tv.colors.accent : tv.colors.textTertiary}
              accessibilityLabel="自动启动后台屏"
            />
          </View>
          <Text style={styles.hint}>
            开启后，平时普通聊天不会启动副屏；只有当 Rurea 需要打开或操作手机应用时才按需唤醒副屏，并在聊天界面右上角弹出可隐藏、放大、缩小的悬浮小窗。
          </Text>
        </View>

        <SectionLabel text="内置免 Shizuku 通道" />
        <View style={styles.card}>
          {showWifiWarning ? (
            <View style={styles.wifiBanner}>
              <Text style={styles.wifiBannerTitle}>当前未连接 Wi-Fi（纯移动数据）</Text>
              <Text style={styles.wifiBannerBody}>
                {keepaliveEnabled
                  ? '请连接 Wi-Fi 或热点并开启「无线调试」。激活 5G 保活后，断开 Wi-Fi 也能启动副屏。'
                  : '5G 保活已关闭。请连接 Wi-Fi 或热点并开启「无线调试」，也可使用 Shizuku。'}
              </Text>
              <View style={styles.builtinRow}>
                <Pressable
                  onPress={() => void openWifi()}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="去连接 Wi-Fi"
                  style={[styles.primaryBtn, busy ? styles.muted : null]}
                >
                  <Text style={styles.primaryText}>去连接 Wi-Fi</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <Row
            styles={styles}
            label="网络条件"
            value={wifiLabel}
            good={Boolean(status.wifiConnected || offlineReady)}
          />
          <Row
            styles={styles}
            label="本地配对"
            value={status.builtinPaired ? '已完成（重启仍有效）' : '未配对（仅首次需输一次 6 位码）'}
            good={Boolean(status.builtinPaired)}
          />
          <View style={styles.row}>
            <Text style={[styles.label, styles.inputFlex]}>5G 离线副屏保活（本机 5555 端口）</Text>
            <Switch
              value={keepaliveEnabled}
              disabled={!status.supported || savingKeepalive}
              onValueChange={toggleTcpKeepalive}
              trackColor={{ false: tv.colors.borderStrong, true: tv.colors.accentDim }}
              thumbColor={keepaliveEnabled ? tv.colors.accent : tv.colors.textTertiary}
              accessibilityLabel="5G 离线副屏保活（本机 5555 端口）"
            />
          </View>
          <Text style={styles.hint}>
            开启后，离开 Wi-Fi 切到 5G 也能使用副屏。在公共 Wi-Fi 上，5555 端口可能被扫描，可随时关闭自动开启。
          </Text>
          {!keepaliveEnabled && status.tcpKeepaliveActive ? (
            <Text style={styles.wifiBannerBody}>
              已停止自动开启。当前周期已开启的端口会在重启手机或关闭无线调试后彻底关闭。
            </Text>
          ) : null}
          <Row
            styles={styles}
            label="5G 保活端口"
            value={status.tcpKeepaliveActive ? '仍在监听' : keepaliveEnabled ? '待激活' : '未检测到监听'}
            good={offlineReady}
          />
          <Row
            styles={styles}
            label="配对服务"
            value={pairingPortLabel}
            good={Boolean(status.pairingPort && status.pairingPort > 0)}
          />
          <Row
            styles={styles}
            label="调试端口"
            value={connectPortLabel}
            good={Boolean(status.builtinAvailable)}
          />

          <View style={styles.builtinRow}>
            <Pressable
              onPress={() => void openWirelessSettings()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="通知栏配对并打开无线调试设置"
              style={[
                !status.builtinPaired && !showWifiWarning ? styles.primaryBtn : styles.secondaryBtn,
                busy ? styles.muted : null,
              ]}
            >
              <Text
                style={
                  !status.builtinPaired && !showWifiWarning
                    ? styles.primaryText
                    : styles.secondaryText
                }
              >
                {status.builtinPaired ? '打开无线调试设置' : '通知栏配对 · 打开无线调试设置'}
              </Text>
            </Pressable>
            {status.pairingGuideActive ? (
              <Pressable
                onPress={() => void stopPairingGuide()}
                disabled={busy}
                accessibilityRole="button"
                accessibilityLabel="关闭配对通知"
                style={[styles.secondaryBtn, busy ? styles.muted : null]}
              >
                <Text style={styles.secondaryText}>关闭配对通知</Text>
              </Pressable>
            ) : null}
          </View>

          {status.pairingGuideActive ? (
            <Text style={styles.guideActiveHint}>
              通知栏配对已开启：请在系统「无线调试 → 使用配对码配对设备」弹窗出现时，直接下拉通知栏点「填入 6 位配对码」（切勿关闭弹窗切回本页）。
            </Text>
          ) : null}

          <Text style={styles.subLabel}>分屏 / 手动端口备用输入</Text>
          <View style={styles.inputRow}>
            <TextInput
              value={pairCode}
              onChangeText={setPairCode}
              placeholder="6 位无线调试配对码"
              placeholderTextColor={tv.colors.textFaint}
              keyboardType="number-pad"
              maxLength={6}
              accessibilityLabel="无线调试 6 位配对码"
              style={[styles.input, styles.inputFlex]}
            />
            <TextInput
              value={pairPortInput}
              onChangeText={setPairPortInput}
              placeholder={
                status.pairingPort && status.pairingPort > 0
                  ? `端口 ${status.pairingPort}`
                  : '配对端口（自动）'
              }
              placeholderTextColor={tv.colors.textFaint}
              keyboardType="number-pad"
              maxLength={5}
              accessibilityLabel="无线调试配对端口"
              style={[styles.input, styles.portInput]}
            />
          </View>

          <View style={styles.builtinRow}>
            <Pressable
              onPress={() => void pairWireless()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="完成无线调试配对"
              style={[styles.secondaryBtn, busy ? styles.muted : null]}
            >
              <Text style={styles.secondaryText}>完成配对</Text>
            </Pressable>
          </View>

          <View style={styles.inputRow}>
            <TextInput
              value={connectPortInput}
              onChangeText={setConnectPortInput}
              placeholder={
                status.connectPort && status.connectPort > 0
                  ? `连接端口 ${status.connectPort}`
                  : keepaliveEnabled ? '连接端口（自动 / 5555）' : '无线调试连接端口（自动）'
              }
              placeholderTextColor={tv.colors.textFaint}
              keyboardType="number-pad"
              maxLength={5}
              accessibilityLabel="无线调试连接端口"
              style={[styles.input, styles.inputFlex]}
            />
            <Pressable
              onPress={() => void connectBuiltin()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="免 Shizuku 启动"
              style={[styles.primaryBtn, busy ? styles.muted : null]}
            >
              <Text style={styles.primaryText}>{busy ? '连接中…' : '免 Shizuku 启动'}</Text>
            </Pressable>
          </View>
        </View>

        <SectionLabel text="状态" />
        <View style={styles.card}>
          <Row styles={styles} label="Android" value={status.supported ? '支持' : '需要 Android 12+'} />
          <Row
            styles={styles}
            label="当前通道"
            value={backendLabel}
            good={status.backend !== undefined && status.backend !== 'none'}
          />
          <Row
            styles={styles}
            label="Shizuku"
            value={!status.installed ? '未安装' : status.shizukuRunning ? '运行中' : '未运行'}
            good={status.shizukuRunning}
          />
          <Row styles={styles} label="权限" value={status.permissionGranted ? '已授权' : '未授权'} good={status.permissionGranted} />
          <Row styles={styles} label="后台服务" value={status.connected ? '已连接' : '未连接'} good={status.connected} />
          <Row styles={styles} label="displayId" value={status.displayId > 0 ? String(status.displayId) : '—'} />
          <Row styles={styles} label="画面" value={status.frameAvailable ? '有帧' : '暂无'} good={status.frameAvailable} />
          <Text style={styles.state}>状态：{status.state}</Text>
          {connecting ? (
            <View style={styles.progressRow}>
              <ActivityIndicator size="small" color={tv.colors.accent} />
              <Text style={styles.progressText}>
                {status.state === 'retrying' ? '后台屏连接已断开，正在自动重试…' : '正在启动后台屏守护服务…'}
              </Text>
            </View>
          ) : null}
          {needsAuthorize ? (
            <Text style={styles.error}>
              {status.state === 'permission_revoked'
                ? 'Shizuku 授权已被撤销。重新授权后会自动重建后台屏，不会切回主屏。'
                : '还没有 Shizuku 授权。点「重新授权后台屏」继续，或改用上方免 Shizuku 通道。'}
            </Text>
          ) : null}
          {error ? <Text style={styles.error}>{error}</Text> : null}
        </View>

        <SectionLabel text="控制" />
        <View style={styles.actions}>
          <Pressable
            onPress={() => void start()}
            disabled={busy}
            accessibilityRole="button"
            accessibilityLabel={startLabel}
            style={[styles.primaryBtn, busy ? styles.muted : null]}
          >
            <Text style={styles.primaryText}>{busy ? '处理中…' : startLabel}</Text>
          </Pressable>
          {canRetry ? (
            <Pressable
              onPress={() => void retry()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="重试连接后台屏"
              style={[styles.secondaryBtn, busy ? styles.muted : null]}
            >
              <Text style={styles.secondaryText}>重试连接</Text>
            </Pressable>
          ) : null}
          {status.installed && !status.shizukuRunning ? (
            <Pressable
              onPress={() => void openShizuku()}
              disabled={busy}
              accessibilityRole="button"
              accessibilityLabel="打开 Shizuku"
              style={[styles.secondaryBtn, busy ? styles.muted : null]}
            >
              <Text style={styles.secondaryText}>打开 Shizuku</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={() => void launch('com.android.settings')}
            disabled={busy || !usable}
            accessibilityRole="button"
            accessibilityLabel="在后台屏打开设置"
            style={[styles.secondaryBtn, busy || !usable ? styles.muted : null]}
          >
            <Text style={styles.secondaryText}>打开设置</Text>
          </Pressable>
          <Pressable
            onPress={() => void launch('com.android.contacts')}
            disabled={busy || !usable}
            accessibilityRole="button"
            accessibilityLabel="在后台屏打开联系人"
            style={[styles.secondaryBtn, busy || !usable ? styles.muted : null]}
          >
            <Text style={styles.secondaryText}>打开联系人</Text>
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

        <SectionLabel text="副屏预览" />
        <View style={styles.previewCard}>
          {frame ? (
            <Image
              source={{ uri: `data:image/png;base64,${frame}` }}
              style={styles.preview}
              resizeMode="contain"
              accessibilityLabel="后台屏实时预览"
            />
          ) : (
            <View style={styles.previewEmpty}>
              {status.connected ? (
                <ActivityIndicator color={tv.colors.accent} />
              ) : (
                <Text style={styles.previewEmptyText}>启动后显示副屏画面</Text>
              )}
            </View>
          )}
        </View>

        <SectionLabel text="准备（全程免电脑）" />
        <View style={styles.card}>
          <Text style={styles.hint}>1. 首次激活先连接任意 Wi-Fi（或手机热点），点上方「通知栏配对 · 打开无线调试设置」。</Text>
          <Text style={styles.hint}>2. 在系统「开发者选项 → 无线调试」开启开关并点「使用配对码配对设备」，保持弹窗不关，直接下拉通知栏填入 6 位配对码。</Text>
          <Text style={styles.hint}>3. Rurea 会完成配对并启动副屏。开启 5G 保活时，手机重启后需再连接一次 Wi-Fi 并开启无线调试以恢复保活。</Text>
          <Text style={styles.hint}>4. 小米 / 澎湃 OS 用户请同时开启开发者选项中的「USB 调试（安全设置）」，以允许副屏注入点击与输入。</Text>
          <Text style={styles.hint}>
            注意：后台屏未连接或授权失效时，前台管家与聊天功能照常可用，绝不会悄悄切回主屏抢占控制。
          </Text>
        </View>
      </ScrollView>
    </View>
  );
}

function Row({
  styles,
  label,
  value,
  good,
}: {
  styles: ReturnType<typeof makeStyles>;
  label: string;
  value: string;
  good?: boolean;
}) {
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
    content: { paddingBottom: tv.space.xxxl },
    notice: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.6,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.accentWash,
    },
    card: {
      marginHorizontal: tv.layout.screenPadding,
      padding: tv.space.md,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    row: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 4, gap: 12 },
    label: { color: C.textTertiary, fontSize: tv.type.xs },
    value: { color: C.textSecondary, fontSize: tv.type.xs, textAlign: 'right', flexShrink: 1 },
    good: { color: C.success },
    state: { color: C.textFaint, fontSize: tv.type.micro, marginTop: tv.space.sm },
    progressRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: tv.space.sm },
    progressText: { color: C.textSecondary, fontSize: tv.type.xs, flex: 1 },
    error: { color: C.danger, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5, marginTop: tv.space.sm },
    wifiBanner: {
      padding: tv.space.sm,
      marginBottom: tv.space.sm,
      borderRadius: tv.radius.sm,
      backgroundColor: C.accentWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
    },
    wifiBannerTitle: {
      color: C.text,
      fontSize: tv.type.xs,
      fontWeight: '600',
    },
    wifiBannerBody: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.55,
      marginTop: 4,
    },
    guideActiveHint: {
      color: C.accent,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginTop: tv.space.sm,
    },
    subLabel: {
      color: C.textFaint,
      fontSize: tv.type.micro,
      marginTop: tv.space.md,
    },
    builtinRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: tv.space.sm },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: tv.space.sm },
    input: {
      minHeight: 42,
      paddingHorizontal: 10,
      borderRadius: tv.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      backgroundColor: C.bg,
      color: C.text,
      fontSize: tv.type.xs,
    },
    inputFlex: { flex: 1 },
    portInput: { width: 120 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginHorizontal: tv.layout.screenPadding },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.sm,
      backgroundColor: C.accent,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: C.onAccent, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm },
    dangerBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.danger,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerText: { color: C.danger, fontSize: tv.type.sm },
    muted: { opacity: 0.5 },
    previewCard: {
      marginHorizontal: tv.layout.screenPadding,
      borderRadius: tv.radius.md,
      backgroundColor: '#000',
      overflow: 'hidden',
    },
    preview: { width: '100%', height: 360 },
    previewEmpty: { height: 220, alignItems: 'center', justifyContent: 'center' },
    previewEmptyText: { color: '#777', fontSize: tv.type.xs },
    hint: { color: C.textTertiary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.6, marginTop: 4 },
  });
}
