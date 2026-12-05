import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useDialog } from '../components/RureaDialog';
import { ThemedTextInput } from '../components/ThemedTextInput';
import { SectionLabel } from '../components/ui';
import { useTheme } from '../design/theme';
import { switchColors } from '../design/switchColors';
import {
  sandboxClient,
  type SandboxDownloadProgress,
  type SandboxExecutionLog,
  type SandboxPackStatus,
  type SandboxSelfTestResult,
  type SandboxTimeoutProfile,
} from '../core/sandbox';

const TIMEOUTS: Array<{ value: SandboxTimeoutProfile; label: string; detail: string }> = [
  { value: 'short', label: '短（30 秒）', detail: '适合快速检查与小脚本' },
  { value: 'standard', label: '标准（2 分钟）', detail: '默认执行上限' },
  { value: 'long', label: '长（10 分钟）', detail: '适合生成与转换任务' },
];

export function formatSandboxBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function readableError(error: unknown): string {
  const message = String((error as Error)?.message ?? error);
  if (message.includes('SANDBOX_NOT_INSTALLED')) return '扩展包尚未安装。请按需下载或从本地文件导入。';
  if (message.includes('SANDBOX_UNSUPPORTED')) return '当前设备不支持本地 Linux 沙箱。';
  if (message.includes('PACK_SHA256_MISMATCH')) return '扩展包 SHA-256 校验未通过，已拒绝安装并清空临时文件。';
  if (message.includes('Zip-Slip')) return '扩展包包含非法路径，已拦截并清理。';
  if (message.includes('PACK_DOWNLOAD_CANCELLED')) return '已取消扩展包下载。';
  if (message.includes('SANDBOX_IMPORT_CANCELLED')) return '已取消本地包导入。';
  if (message.includes('SANDBOX_MANIFEST_REQUIRED')) return '请先输入扩展包清单地址或 JSON，再开始下载或导入。';
  if (message.includes('RUREA_PAUSED')) return 'Rurea 当前处于暂停状态，沙箱执行已暂停。';
  return message;
}

export function AgentSandboxScreen({ active = true }: { active?: boolean }) {
  const tv = useTheme();
  const showDialog = useDialog();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [status, setStatus] = useState<SandboxPackStatus | null>(null);
  const [logs, setLogs] = useState<SandboxExecutionLog[]>([]);
  const [manifestInput, setManifestInput] = useState('');
  const [progress, setProgress] = useState<SandboxDownloadProgress | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const [next, recent] = await Promise.all([
        sandboxClient.status(),
        sandboxClient.logs().catch(() => []),
      ]);
      setStatus(next);
      setLogs(recent.slice(0, 10));
      if (next.manifestSource) {
        setManifestInput((current) => (current.trim().length > 0 ? current : next.manifestSource ?? ''));
      }
      setError(null);
    } catch (failure) {
      setError(readableError(failure));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    return sandboxClient.subscribeProgress((next) => setProgress(next));
  }, [active, load]);

  const run = useCallback(
    async (label: string, action: () => Promise<unknown>, formatNotice?: (result: unknown) => string) => {
      setBusy(label);
      setError(null);
      setNotice(null);
      try {
        const result = await action();
        if (result && typeof result === 'object' && 'installed' in result) {
          setStatus(result as SandboxPackStatus);
        }
        setNotice(formatNotice ? formatNotice(result) : `${label}已完成`);
        await load();
      } catch (failure) {
        setError(readableError(failure));
      } finally {
        setBusy(null);
        setProgress(null);
      }
    },
    [load],
  );

  const uninstall = useCallback(() => {
    showDialog('卸载本地 Linux 沙箱', '这会删除扩展包、临时文件和执行日志，磁盘占用将归零。', [
      { text: '取消', style: 'cancel' },
      { text: '彻底卸载', style: 'destructive', onPress: () => void run('卸载', sandboxClient.uninstall) },
    ]);
  }, [run, showDialog]);

  const handleDownload = useCallback(() => {
    const trimmed = manifestInput.trim();
    void run('下载', () => sandboxClient.download(trimmed || undefined));
  }, [manifestInput, run]);

  const handleImport = useCallback(() => {
    const trimmed = manifestInput.trim();
    void run('导入', () => sandboxClient.importPack(trimmed || undefined));
  }, [manifestInput, run]);

  const handleSaveManifest = useCallback(() => {
    const trimmed = manifestInput.trim();
    if (!trimmed) {
      setError('请先输入扩展包清单地址或 JSON。');
      return;
    }
    void run('保存清单', () => sandboxClient.configurePack(trimmed));
  }, [manifestInput, run]);

  const handleSelfTest = useCallback(() => {
    void run(
      '自检',
      sandboxClient.selfTest,
      (res) => {
        const testResult = res as SandboxSelfTestResult;
        if (testResult?.ok) return `自检通过（${testResult.abi ?? '沙箱'} · ${testResult.durationMs ?? 0} ms）`;
        if (testResult?.code === 'SANDBOX_NOT_INSTALLED') return '扩展包尚未安装（SANDBOX_NOT_INSTALLED）';
        if (testResult?.code === 'SANDBOX_ISOLATION_UNAVAILABLE') return '原生自检或扩展包检查未通过，命令执行已关闭。';
        return `自检未通过（${testResult?.code ?? 'ERROR'}）`;
      },
    );
  }, [run]);

  const installed = status?.installed === true;
  const blocked = installed && status?.executionAvailable === false;
  const size = status?.usedBytes ?? status?.sizeBytes ?? 0;
  const sizeLabel = formatSandboxBytes(size);
  const timeout = status?.timeoutProfile ?? 'standard';
  const networkEnabled = status?.networkAllowed === true;
  const networkSwitch = switchColors(tv.colors, networkEnabled);
  const progressRatio = progress && progress.total > 0 ? Math.min(1, Math.max(0, progress.bytes / progress.total)) : null;

  return (
    <View style={styles.root}>
      <Header title="本地 Linux 沙箱" subtitle="免 Root · 按需扩展包" showBack />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={[styles.heroCard, installed && styles.heroCardReady]}>
          <View style={styles.heroTop}>
            <View style={[styles.statusBadge, { backgroundColor: installed ? tv.colors.successWash : tv.colors.fillControl }]}>
              <View style={[styles.statusDot, { backgroundColor: installed ? tv.colors.success : tv.colors.textTertiary }]} />
              <Text style={[styles.statusBadgeText, { color: installed ? tv.colors.success : tv.colors.textSecondary }]}>
                {installed ? (blocked ? '扩展包已安装，执行已停用' : '沙箱已就绪') : '尚未安装扩展包'}
              </Text>
            </View>
            {status?.version ? (
              <View style={styles.metricPill}>
                <Text style={styles.metricText}>v{status.version}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.subtitle}>
            {blocked ? '原生自检或扩展包检查未通过，命令执行已关闭。' : installed ? '脚本在当前会话的 /workspace 处理数据。默认由内核阻止 IP 联网，超时回收子进程。' : '按需下载或导入 Linux 扩展包即可运行受控脚本。'}
          </Text>
          <View style={styles.heroMetrics}>
            <View style={styles.metricPill}>
              <Text style={styles.metricText}>ABI · {status?.abi ?? '检测中'}</Text>
            </View>
            <View style={styles.metricPill}>
              <Text style={styles.metricText}>占用 · {sizeLabel}</Text>
            </View>
          </View>
        </View>

        {error ? (
          <View style={styles.error}>
            <Text style={styles.errorText}>{error}</Text>
          </View>
        ) : null}
        {notice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        <Pressable accessibilityRole="button" accessibilityLabel="打开沙箱终端" style={[styles.primaryButton, styles.terminalButton]}
          onPress={() => {
            setError(null);
            if (status?.paused) { setError('Rurea 已暂停。恢复运行后即可打开终端。'); return; }
            if (!installed) { setError('请先在下方下载或导入扩展包，再打开终端。'); return; }
            if (blocked) { setError('请先运行下方的沙箱自检。'); return; }
            void sandboxClient.openTerminal({ bg: tv.colors.bg, card: tv.colors.bgCard, ink: tv.colors.text,
              secondary: tv.colors.textSecondary, brand: tv.colors.brand }, tv.isDark).catch(e => setError(readableError(e)));
          }}><Text style={styles.primaryText}>打开沙箱终端</Text></Pressable>
        <SectionLabel text="扩展包" />
        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={styles.label}>设备 ABI</Text>
            <Text style={styles.value}>{status?.abi ?? '检测中'}</Text>
          </View>
          <View style={styles.row}>
            <Text style={styles.label}>已用磁盘空间</Text>
            <Text style={styles.value}>{sizeLabel}</Text>
          </View>
          {status?.version ? (
            <View style={styles.row}>
              <Text style={styles.label}>版本</Text>
              <Text style={styles.value}>{status.version}</Text>
            </View>
          ) : null}

          <View style={styles.manifestBlock}>
            <Text style={styles.hint}>扩展包清单地址或 JSON（含 ABI 与 SHA-256 校验）</Text>
            <ThemedTextInput
              value={manifestInput}
              onChangeText={setManifestInput}
              placeholder="输入清单 URL 或 JSON"
              placeholderTextColor={tv.colors.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              style={styles.manifestInput}
            />
          </View>

          {busy === '下载' && progress ? (
            <View style={styles.progressBox}>
              <Text style={styles.hint}>
                正在下载校验：{formatSandboxBytes(progress.bytes)} / {formatSandboxBytes(progress.total)}
                {progressRatio != null ? `（${Math.round(progressRatio * 100)}%）` : ''}
              </Text>
              <View style={styles.progressTrack}>
                <View style={[styles.progressFill, { width: `${Math.round((progressRatio ?? 0.2) * 100)}%` }]} />
              </View>
            </View>
          ) : null}

          <View style={styles.actions}>
            <Pressable
              disabled={busy !== null}
              accessibilityRole="button"
              accessibilityLabel="按需下载"
              onPress={handleDownload}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryText}>{busy === '下载' ? '下载中…' : '按需下载'}</Text>
            </Pressable>
            <Pressable
              disabled={busy !== null}
              accessibilityRole="button"
              accessibilityLabel="从文件导入"
              onPress={handleImport}
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryText}>{busy === '导入' ? '导入中…' : '从文件导入'}</Text>
            </Pressable>
          </View>

          <View style={styles.actions}>
            <Pressable
              disabled={busy !== null}
              accessibilityRole="button"
              accessibilityLabel="保存清单配置"
              onPress={handleSaveManifest}
              style={styles.secondaryFlex}
            >
              <Text style={styles.secondaryText}>{busy === '保存清单' ? '保存中…' : '保存清单配置'}</Text>
            </Pressable>
            {busy === '下载' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="取消下载"
                onPress={() => void sandboxClient.cancelDownload()}
                style={styles.dangerFlex}
              >
                <Text style={styles.dangerText}>取消下载</Text>
              </Pressable>
            ) : null}
          </View>

          {installed ? (
            <Pressable
              disabled={busy !== null}
              accessibilityRole="button"
              accessibilityLabel="一键彻底卸载"
              onPress={uninstall}
              style={styles.dangerButton}
            >
              <Text style={styles.dangerText}>{busy === '卸载' ? '卸载中…' : '一键彻底卸载'}</Text>
            </Pressable>
          ) : null}
        </View>

        <SectionLabel text="执行护栏" />
        <Text style={[styles.hint, styles.guardHint]}>执行器与主应用共用 Android UID，PRoot 负责路径隔离。请只运行来源可信的脚本与扩展包，恶意原生程序可能突破这层隔离。</Text>
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.grow}>
              <Text style={styles.label}>允许沙箱联网</Text>
              <Text style={styles.hint}>默认关闭；关闭时移除外联配置，无人模式始终禁止联网</Text>
            </View>
            <Pressable accessibilityRole="switch" accessibilityState={{ checked: networkEnabled }}
              accessibilityLabel="允许沙箱联网"
              style={styles.switchTarget} disabled={busy !== null}
              onPress={() => void run(networkEnabled ? '关闭联网' : '开启联网', () => sandboxClient.setNetworkAllowed(!networkEnabled))}>
              <View style={[styles.switchTrack, { backgroundColor: networkEnabled ? networkSwitch.trackColor.true : networkSwitch.trackColor.false,
                alignItems: networkEnabled ? 'flex-end' : 'flex-start' }]}>
                <View style={[styles.switchThumb, { backgroundColor: networkSwitch.thumbColor }]} />
              </View>
            </Pressable>
          </View>
          <Text style={[styles.label, styles.timeoutTitle]}>超时档位</Text>
          <View style={styles.timeoutList}>
            {TIMEOUTS.map((item) => {
              const selected = timeout === item.value;
              return (
                <Pressable
                  key={item.value}
                  disabled={busy !== null}
                  feedback="button"
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => void run('设置超时', () => sandboxClient.setTimeoutProfile(item.value))}
                  style={[styles.timeout, selected && styles.timeoutSelected]}
                >
                  <View style={styles.timeoutHead}>
                    <View style={[styles.radioRing, selected && styles.radioRingSelected]}>
                      {selected ? <View style={styles.radioDot} /> : null}
                    </View>
                    <View style={styles.grow}>
                      <Text style={[styles.timeoutLabel, selected && styles.timeoutLabelSelected]}>{item.label}</Text>
                      <Text style={styles.hint}>{item.detail}</Text>
                    </View>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        <SectionLabel text="自检与执行日志" />
        <View style={styles.card}>
          <Pressable
            disabled={busy !== null}
            feedback="button"
            accessibilityRole="button"
            accessibilityLabel="一键自检"
            onPress={handleSelfTest}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryText}>{busy === '自检' ? '自检中…' : '一键自检'}</Text>
          </Pressable>
          {logs.length === 0 ? (
            <Text style={styles.hint}>暂无执行记录</Text>
          ) : (
            logs.map((item, index) => {
              const ok = !item.errorCode && item.exitCode === 0;
              const isTimeout = item.errorCode === 'SANDBOX_TIMEOUT';
              const toneBg = ok ? tv.colors.successWash : isTimeout ? tv.colors.warningWash : tv.colors.dangerWash;
              const toneInk = ok ? tv.colors.success : isTimeout ? tv.colors.warning : tv.colors.danger;
              const statusText = item.errorCode
                ? item.errorCode
                : item.exitCode == null
                  ? '未完成'
                  : `退出码 ${item.exitCode}`;
              return (
                <View key={item.id ?? `${item.command}-${index}`} style={styles.log}>
                  <Text style={styles.logCommand} numberOfLines={2}>
                    $ {item.command}
                  </Text>
                  <View style={styles.logMetaRow}>
                    <View style={[styles.logPill, { backgroundColor: toneBg }]}>
                      <Text style={[styles.logPillText, { color: toneInk }]}>{statusText}</Text>
                    </View>
                    <View style={styles.metricPill}>
                      <Text style={styles.metricText}>{item.durationMs ?? 0} ms</Text>
                    </View>
                  </View>
                  {item.outputs?.length ? (
                    <Text style={styles.output} numberOfLines={2}>
                      产出：{item.outputs.join('、')}
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors: C, space, radius, type, weight, layout } = tv;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingTop: space.md, paddingBottom: space.xxxl },
    terminalButton: { marginHorizontal: layout.screenPadding, marginTop: space.sm, flexGrow: 0 },
    guardHint: { marginHorizontal: layout.screenPadding, marginBottom: space.sm },
    switchTarget: { minWidth: 50, minHeight: 44, alignItems: 'center', justifyContent: 'center' },
    switchTrack: { width: 40, height: 24, padding: 3, borderRadius: radius.pill },
    switchThumb: { width: 18, height: 18, borderRadius: radius.pill },
    heroCard: {
      marginHorizontal: layout.screenPadding,
      padding: space.lg,
      borderRadius: radius.lg + 2,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: space.sm,
    },
    heroCardReady: { borderColor: C.success },
    heroTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm },
    statusBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 7,
      paddingHorizontal: 11,
      paddingVertical: 5,
      borderRadius: radius.pill,
    },
    statusDot: { width: 8, height: 8, borderRadius: 4 },
    statusBadgeText: { fontSize: type.sm, fontWeight: weight.semibold },
    heroMetrics: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
    metricPill: {
      paddingHorizontal: 9,
      paddingVertical: 3,
      borderRadius: radius.pill,
      backgroundColor: C.fillControl,
    },
    metricText: { color: C.textSecondary, fontSize: type.xs, fontWeight: weight.medium, fontVariant: ['tabular-nums'] },
    subtitle: { color: C.textSecondary, fontSize: type.sm, lineHeight: 20 },
    card: {
      marginHorizontal: layout.screenPadding,
      backgroundColor: C.surfaceElevated,
      borderRadius: radius.lg + 2,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: space.lg,
      gap: space.sm + 2,
    },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: space.sm },
    grow: { flex: 1 },
    label: { color: C.text, fontSize: type.base - 0.5, fontWeight: weight.semibold },
    value: { color: C.textSecondary, fontSize: type.sm, fontVariant: ['tabular-nums'] },
    hint: { color: C.textSecondary, fontSize: type.xs + 0.5, lineHeight: 19, marginTop: 2 },
    manifestBlock: { gap: space.xs, marginTop: space.xs },
    manifestInput: {
      minHeight: 48,
      maxHeight: 112,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      backgroundColor: C.bg,
      color: C.text,
      paddingHorizontal: space.md,
      paddingVertical: space.sm,
      fontSize: type.sm,
      fontFamily: 'monospace',
    },
    progressBox: { gap: space.xs },
    progressTrack: { height: 6, borderRadius: 3, backgroundColor: C.fillControl, overflow: 'hidden' },
    progressFill: { height: 6, borderRadius: 3, backgroundColor: C.brand },
    actions: { flexDirection: 'row', gap: space.sm, marginTop: space.xs },
    primaryButton: {
      flex: 1,
      minHeight: 46,
      borderRadius: radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.sm,
    },
    primaryText: { color: C.onBrand, fontSize: type.sm + 0.5, fontWeight: weight.semibold },
    secondaryButton: {
      minHeight: 46,
      borderRadius: radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.md,
    },
    secondaryFlex: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.sm,
    },
    secondaryText: { color: C.text, fontSize: type.sm + 0.5, fontWeight: weight.medium },
    dangerButton: {
      minHeight: 46,
      borderRadius: radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.md,
    },
    dangerFlex: {
      flex: 1,
      minHeight: 44,
      borderRadius: radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.sm,
    },
    dangerText: { color: C.danger, fontSize: type.sm + 0.5, fontWeight: weight.semibold },
    timeoutTitle: { marginTop: space.sm },
    timeoutList: { gap: space.sm },
    timeout: {
      minHeight: 54,
      borderRadius: radius.md,
      padding: space.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bgRaised,
    },
    timeoutSelected: { borderColor: C.brand, backgroundColor: C.brandWash },
    timeoutHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    radioRing: {
      width: 18,
      height: 18,
      borderRadius: 9,
      borderWidth: 1.5,
      borderColor: C.borderStrong,
      alignItems: 'center',
      justifyContent: 'center',
    },
    radioRingSelected: { borderColor: C.brand },
    radioDot: { width: 9, height: 9, borderRadius: 4.5, backgroundColor: C.brand },
    timeoutLabel: { color: C.text, fontSize: type.sm + 0.5, fontWeight: weight.medium },
    timeoutLabelSelected: { color: C.brand, fontWeight: weight.semibold },
    error: {
      marginHorizontal: layout.screenPadding,
      marginTop: space.md,
      borderRadius: radius.md,
      padding: space.md,
      backgroundColor: C.dangerWash,
    },
    errorText: { color: C.danger, fontSize: type.sm, lineHeight: 20, fontWeight: weight.medium },
    notice: {
      marginHorizontal: layout.screenPadding,
      marginTop: space.md,
      borderRadius: radius.md,
      padding: space.md,
      backgroundColor: C.brandWash,
    },
    noticeText: { color: C.brand, fontSize: type.sm, lineHeight: 20, fontWeight: weight.medium },
    log: {
      borderRadius: radius.md,
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: space.md,
      gap: 6,
    },
    logCommand: { color: C.text, fontFamily: 'monospace', fontSize: type.xs + 0.5, lineHeight: 18 },
    logMetaRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 },
    logPill: { paddingHorizontal: 8, paddingVertical: 2.5, borderRadius: radius.pill },
    logPillText: { fontSize: type.micro, fontWeight: weight.semibold, fontFamily: 'monospace' },
    output: { color: C.brand, fontSize: type.xs + 0.5, fontWeight: weight.medium },
  });
}
