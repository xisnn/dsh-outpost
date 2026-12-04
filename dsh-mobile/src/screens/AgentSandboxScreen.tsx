import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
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
        return `自检未通过（${testResult?.code ?? 'ERROR'}）`;
      },
    );
  }, [run]);

  const installed = status?.installed === true;
  const size = status?.usedBytes ?? status?.sizeBytes ?? 0;
  const sizeLabel = formatSandboxBytes(size);
  const timeout = status?.timeoutProfile ?? 'standard';
  const progressRatio = progress && progress.total > 0 ? Math.min(1, Math.max(0, progress.bytes / progress.total)) : null;

  return (
    <View style={styles.root}>
      <Header title="本地 Linux 沙箱" subtitle="免 Root · 按需扩展包" showBack />
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.hero}>
          <View style={[styles.statusDot, { backgroundColor: installed ? tv.colors.success : tv.colors.textTertiary }]} />
          <View style={styles.heroCopy}>
            <Text style={styles.title}>{installed ? '沙箱已就绪' : '尚未安装扩展包'}</Text>
            <Text style={styles.subtitle}>
              {installed ? '命令仅能看到受控的 /workspace，默认断网隔离' : '基础 APK 零内置 rootfs，按需下载或导入即可'}
            </Text>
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
        <View style={styles.card}>
          <View style={styles.row}>
            <View style={styles.grow}>
              <Text style={styles.label}>允许沙箱联网</Text>
              <Text style={styles.hint}>默认关闭；关闭时移除外联配置，无人模式始终禁止联网</Text>
            </View>
            <Switch
              value={status?.networkAllowed === true}
              {...switchColors(tv.colors, status?.networkAllowed === true)}
              onValueChange={(value) =>
                void run(value ? '开启联网' : '关闭联网', () => sandboxClient.setNetworkAllowed(value))
              }
              disabled={busy !== null}
            />
          </View>
          <Text style={[styles.label, styles.timeoutTitle]}>超时档位</Text>
          <View style={styles.timeoutList}>
            {TIMEOUTS.map((item) => {
              const selected = timeout === item.value;
              return (
                <Pressable
                  key={item.value}
                  disabled={busy !== null}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  onPress={() => void run('设置超时', () => sandboxClient.setTimeoutProfile(item.value))}
                  style={[styles.timeout, selected && styles.timeoutSelected]}
                >
                  <Text style={[styles.timeoutLabel, selected && styles.timeoutLabelSelected]}>{item.label}</Text>
                  <Text style={styles.hint}>{item.detail}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <SectionLabel text="自检与执行日志" />
        <View style={styles.card}>
          <Pressable
            disabled={busy !== null}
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
            logs.map((item, index) => (
              <View key={item.id ?? `${item.command}-${index}`} style={styles.log}>
                <Text style={styles.logCommand} numberOfLines={2}>
                  {item.command}
                </Text>
                <Text style={styles.hint}>
                  {item.errorCode
                    ? `${item.errorCode}`
                    : item.exitCode == null
                      ? '未完成'
                      : `退出码 ${item.exitCode}`}{' '}
                  · {item.durationMs ?? 0} ms
                </Text>
                {item.outputs?.length ? (
                  <Text style={styles.output} numberOfLines={2}>
                    产出：{item.outputs.join('、')}
                  </Text>
                ) : null}
              </View>
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors: C, space, radius, type, weight } = tv;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { padding: space.md, paddingBottom: space.xxxl },
    hero: { flexDirection: 'row', alignItems: 'center', gap: space.md, paddingVertical: space.md },
    statusDot: { width: 12, height: 12, borderRadius: 6 },
    heroCopy: { flex: 1 },
    title: { color: C.text, fontSize: type.xl, fontWeight: weight.semibold },
    subtitle: { color: C.textSecondary, fontSize: type.sm, marginTop: 4 },
    card: {
      backgroundColor: C.bgRaised,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      padding: space.md,
      gap: space.sm,
    },
    row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 44, gap: space.sm },
    grow: { flex: 1 },
    label: { color: C.text, fontSize: type.base, fontWeight: weight.medium },
    value: { color: C.textSecondary, fontSize: type.base },
    hint: { color: C.textSecondary, fontSize: type.sm, lineHeight: 20, marginTop: 2 },
    manifestBlock: { gap: space.xs, marginTop: space.xs },
    manifestInput: {
      minHeight: 48,
      maxHeight: 112,
      borderRadius: radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      backgroundColor: C.bg,
      color: C.text,
      paddingHorizontal: space.sm,
      paddingVertical: space.xs,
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
    primaryText: { color: C.onBrand, fontSize: type.base, fontWeight: weight.semibold },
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
    secondaryText: { color: C.text, fontSize: type.base, fontWeight: weight.medium },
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
    dangerText: { color: C.danger, fontSize: type.base, fontWeight: weight.semibold },
    timeoutTitle: { marginTop: space.sm },
    timeoutList: { gap: space.xs },
    timeout: {
      minHeight: 52,
      borderRadius: radius.md,
      padding: space.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    timeoutSelected: { borderColor: C.brand, backgroundColor: C.brandWash },
    timeoutLabel: { color: C.text, fontSize: type.base },
    timeoutLabelSelected: { color: C.brand, fontWeight: weight.semibold },
    error: { borderRadius: radius.md, padding: space.sm, backgroundColor: C.dangerWash, marginBottom: space.sm },
    errorText: { color: C.danger, fontSize: type.sm },
    notice: { borderRadius: radius.md, padding: space.sm, backgroundColor: C.brandWash, marginBottom: space.sm },
    noticeText: { color: C.text, fontSize: type.sm },
    log: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border, paddingTop: space.sm, marginTop: space.xs },
    logCommand: { color: C.text, fontFamily: 'monospace', fontSize: type.sm },
    output: { color: C.brand, fontSize: type.sm, marginTop: 2 },
  });
}
