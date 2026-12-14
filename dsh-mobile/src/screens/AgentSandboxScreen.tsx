import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useDialog } from '../components/RureaDialog';
import { ThemedTextInput } from '../components/ThemedTextInput';
import { SectionLabel } from '../components/ui';
import { HIG_ACTION_ROW } from '../design/higLayout';
import { useTheme } from '../design/theme';
import {
  sandboxClient,
  type SandboxDownloadProgress,
  type SandboxExecutionLog,
  type SandboxPackStatus,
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
  if (message.includes('SANDBOX_MANIFEST_REQUIRED')) return '请先在上方填入含预期 SHA-256 的扩展包清单地址或 JSON。';
  if (message.includes('RUREA_PAUSED')) return 'Rurea 当前处于暂停状态，沙箱执行已暂停。';
  return message;
}

type SandboxFeedback = { tone: 'error' | 'notice'; text: string };
type PackBusyKind = 'import' | 'download' | 'save' | 'uninstall' | null;

export function AgentSandboxScreen({ active = true }: { active?: boolean }) {
  const tv = useTheme();
  const showDialog = useDialog();
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const [status, setStatus] = useState<SandboxPackStatus | null>(null);
  const [logs, setLogs] = useState<SandboxExecutionLog[]>([]);
  const [manifestInput, setManifestInput] = useState('');
  const [progress, setProgress] = useState<SandboxDownloadProgress | null>(null);
  const [packBusy, setPackBusy] = useState<PackBusyKind>(null);
  const [selfTestBusy, setSelfTestBusy] = useState(false);
  const [terminalError, setTerminalError] = useState<string | null>(null);
  const [packFeedback, setPackFeedback] = useState<SandboxFeedback | null>(null);
  const [timeoutError, setTimeoutError] = useState<string | null>(null);
  const [selfTestFeedback, setSelfTestFeedback] = useState<SandboxFeedback | null>(null);
  const [manifestAttention, setManifestAttention] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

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
    } catch (failure) {
      setPackFeedback({ tone: 'error', text: readableError(failure) });
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    return sandboxClient.subscribeProgress((next) => setProgress(next));
  }, [active, load]);

  const runPackAction = useCallback(
    async (
      kind: Exclude<PackBusyKind, null>,
      label: string,
      action: () => Promise<unknown>,
      formatNotice?: (result: unknown) => string,
    ) => {
      setPackBusy(kind);
      setManifestAttention(false);
      try {
        const result = await action();
        if (result && typeof result === 'object' && 'installed' in result) {
          setStatus(result as SandboxPackStatus);
        }
        setPackFeedback({ tone: 'notice', text: formatNotice ? formatNotice(result) : `${label}已完成` });
        await load();
      } catch (failure) {
        setPackFeedback({ tone: 'error', text: readableError(failure) });
      } finally {
        setPackBusy(null);
        setProgress(null);
      }
    },
    [load],
  );

  const uninstall = useCallback(() => {
    showDialog('卸载本地 Linux 沙箱', '这会删除扩展包、临时文件和执行日志，磁盘占用将归零。', [
      { text: '取消', style: 'cancel' },
      { text: '彻底卸载', style: 'destructive', onPress: () => void runPackAction('uninstall', '卸载', sandboxClient.uninstall) },
    ]);
  }, [runPackAction, showDialog]);

  const installed = status?.installed === true;

  const resetEnvironment = useCallback(() => {
    showDialog(
      installed ? '重置沙箱环境' : '恢复内置沙箱环境',
      '恢复内置 Alpine + Python 3 默认环境并清理临时执行文件。',
      [
        { text: '取消', style: 'cancel' },
        { text: installed ? '重置' : '恢复', style: 'destructive', onPress: () => void runPackAction('uninstall', '重置环境', sandboxClient.resetBuiltIn) },
      ],
    );
  }, [installed, runPackAction, showDialog]);

  const effectiveManifest = manifestInput.trim() || status?.manifestSource?.trim() || '';

  const handleDownload = useCallback(() => {
    const trimmed = manifestInput.trim();
    if (!effectiveManifest) {
      setManifestAttention(true);
      setPackFeedback({ tone: 'error', text: '按需下载需先在上方填入扩展包清单地址或 JSON（含 SHA-256 校验）。' });
      return;
    }
    void runPackAction('download', '下载', () => sandboxClient.download(trimmed || undefined));
  }, [effectiveManifest, manifestInput, runPackAction]);

  const handleImport = useCallback(() => {
    const trimmed = manifestInput.trim();
    if (!effectiveManifest) {
      setManifestAttention(true);
      setPackFeedback({ tone: 'error', text: '从文件导入需先在上方填入扩展包清单（含预期 SHA-256 校验），再选择本地压缩包。' });
      return;
    }
    void runPackAction('import', '导入', () => sandboxClient.importPack(trimmed || undefined));
  }, [effectiveManifest, manifestInput, runPackAction]);

  const handleSaveManifest = useCallback(() => {
    const trimmed = manifestInput.trim();
    if (!trimmed) {
      setManifestAttention(true);
      setPackFeedback({ tone: 'error', text: '请先输入扩展包清单地址或 JSON。' });
      return;
    }
    void runPackAction('save', '保存清单', () => sandboxClient.configurePack(trimmed));
  }, [manifestInput, runPackAction]);

  const selectTimeoutProfile = useCallback(
    (nextProfile: SandboxTimeoutProfile) => {
      if (status?.timeoutProfile === nextProfile) return;
      const previousProfile = status?.timeoutProfile ?? 'standard';
      setTimeoutError(null);
      // 乐观更新选中态：不触发整页 busy 置灰，也不在顶部插删横幅导致 ScrollView 跳动。
      setStatus((prev) => (prev ? { ...prev, timeoutProfile: nextProfile } : prev));
      void sandboxClient
        .setTimeoutProfile(nextProfile)
        .then((next) => {
          setStatus(next);
        })
        .catch((failure) => {
          setStatus((prev) => (prev ? { ...prev, timeoutProfile: previousProfile } : prev));
          setTimeoutError(readableError(failure));
        });
    },
    [status?.timeoutProfile],
  );

  const handleSelfTest = useCallback(() => {
    if (selfTestBusy) return;
    setSelfTestBusy(true);
    void (async () => {
      try {
        const testResult = await sandboxClient.selfTest();
        const text = testResult?.ok
          ? `自检通过（${testResult.abi ?? '沙箱'} · ${testResult.durationMs ?? 0} ms）`
          : testResult?.code === 'SANDBOX_NOT_INSTALLED'
            ? '扩展包尚未安装（SANDBOX_NOT_INSTALLED）'
            : testResult?.code === 'SANDBOX_ISOLATION_UNAVAILABLE'
              ? '原生自检或扩展包检查未通过，命令执行已关闭。'
              : `自检未通过（${testResult?.code ?? 'ERROR'}）`;
        setSelfTestFeedback({ tone: testResult?.ok ? 'notice' : 'error', text });
        await load();
      } catch (failure) {
        setSelfTestFeedback({ tone: 'error', text: readableError(failure) });
      } finally {
        setSelfTestBusy(false);
      }
    })();
  }, [load, selfTestBusy]);

  const blocked = installed && status?.executionAvailable === false;
  const size = status?.usedBytes ?? status?.sizeBytes ?? 0;
  const sizeLabel = formatSandboxBytes(size);
  const timeout = status?.timeoutProfile ?? 'standard';
  const progressRatio = progress && progress.total > 0 ? Math.min(1, Math.max(0, progress.bytes / progress.total)) : null;

  return (
    <View style={styles.root}>
      <Header title="本地 Linux 沙箱" showBack />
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
            {blocked ? '原生自检或扩展包检查未通过，命令执行已关闭。' : installed ? '内置 Alpine + Python 3 离线环境。脚本在 /workspace 运行，由内核阻止联网并超时回收。' : '按需下载或导入 Linux 扩展包即可运行受控脚本。'}
          </Text>
          <View style={styles.heroMetrics}>
            <View style={styles.metricPill}>
              <Text style={styles.metricText}>ABI · {status?.abi ?? '检测中'}</Text>
            </View>
            <View style={styles.metricPill}>
              <Text style={styles.metricText}>占用 · {sizeLabel}</Text>
            </View>
          </View>
          <View style={styles.heroActionRow}>
            <Text style={styles.hint}>{installed ? '内置环境已自动校验，开箱即用' : '可一键恢复内置环境，或在高级中导入'}</Text>
            <Pressable
              disabled={packBusy !== null}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel={installed ? '重置环境' : '恢复内置环境'}
              onPress={resetEnvironment}
              style={styles.resetButton}
            >
              <Text style={styles.resetText}>{installed ? '重置环境' : '恢复内置环境'}</Text>
            </Pressable>
          </View>
        </View>

        <Pressable accessibilityRole="button" accessibilityLabel="打开沙箱终端" style={[styles.primaryButton, styles.terminalButton]}
          onPress={() => {
            setTerminalError(null);
            if (status?.paused) { setTerminalError('Rurea 已暂停。恢复运行后即可打开终端。'); return; }
            if (!installed) { setTerminalError('请先在下方下载或导入扩展包，再打开终端。'); return; }
            if (blocked) { setTerminalError('请先运行下方的沙箱自检。'); return; }
            void sandboxClient.openTerminal({ bg: tv.colors.bg, card: tv.colors.surfaceElevated, ink: tv.colors.text,
              secondary: tv.colors.textSecondary, brand: tv.colors.brand, onBrand: tv.colors.onBrand, danger: tv.colors.danger }, tv.isDark).catch(e => setTerminalError(readableError(e)));
          }}><Text style={styles.primaryText}>打开沙箱终端</Text></Pressable>
        {terminalError ? (
          <View style={styles.error}>
            <Text style={styles.errorText}>{terminalError}</Text>
          </View>
        ) : null}
        <SectionLabel text="超时档位" />
        <View style={styles.card}>
          <Text style={styles.hint}>执行时间上限会立即保存</Text>
          {timeoutError ? <View style={styles.inlineError}><Text style={styles.errorText}>{timeoutError}</Text></View> : null}
          <View style={styles.timeoutList}>
            {TIMEOUTS.map((item) => {
              const selected = timeout === item.value;
              return (
                <Pressable key={item.value} feedback="button" accessibilityRole="radio" accessibilityState={{ selected }} onPress={() => selectTimeoutProfile(item.value)} style={[styles.timeout, selected && styles.timeoutSelected]}>
                  <View style={styles.timeoutHead}>
                    <View style={[styles.radioRing, selected && styles.radioRingSelected]}>{selected ? <View style={styles.radioDot} /> : null}</View>
                    <View style={styles.grow}><Text style={[styles.timeoutLabel, selected && styles.timeoutLabelSelected]}>{item.label}</Text><Text style={styles.hint}>{item.detail}</Text></View>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </View>

        <SectionLabel text="最近执行记录" />
        <View style={styles.card}>
          {logs.length === 0 ? <Text style={styles.hint}>暂无执行记录</Text> : logs.slice(0, 3).map((item, index, arr) => (
            <View key={item.id ?? `${item.command}-${index}`} style={[styles.recentRow, index === arr.length - 1 && styles.recentRowLast]}>
              <Text style={styles.logCommand} numberOfLines={1}>{item.command}</Text>
              <Text style={styles.value}>{item.errorCode ?? (item.exitCode === 0 ? '完成' : '未完成')}</Text>
            </View>
          ))}
        </View>

        <Pressable
          feedback="button"
          accessibilityRole="button"
          accessibilityLabel={advancedOpen ? '高级 ▾' : '高级 ▸'}
          accessibilityState={{ expanded: advancedOpen }}
          onPress={() => setAdvancedOpen((open) => !open)}
          style={styles.advancedToggle}
        >
          <Text style={styles.advancedToggleText}>{advancedOpen ? '高级 ▾' : '高级 ▸'}</Text>
          <Text style={styles.hint}>{advancedOpen ? '清单、导入、自检与卸载' : '自定义清单、本地导入、自检与卸载'}</Text>
        </Pressable>
        <View
          accessibilityElementsHidden={!advancedOpen}
          importantForAccessibility={advancedOpen ? 'auto' : 'no-hide-descendants'}
          style={!advancedOpen ? styles.advancedHidden : undefined}
        >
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
              onChangeText={(next) => {
                setManifestInput(next);
                if (manifestAttention && next.trim().length > 0) setManifestAttention(false);
              }}
              placeholder="输入清单 URL 或 JSON"
              placeholderTextColor={tv.colors.textTertiary}
              autoCapitalize="none"
              autoCorrect={false}
              multiline
              style={[styles.manifestInput, manifestAttention ? styles.manifestInputAttention : null]}
            />
          </View>

          {packFeedback ? (
            <View style={packFeedback.tone === 'error' ? styles.inlineError : styles.inlineNotice}>
              <Text style={packFeedback.tone === 'error' ? styles.errorText : styles.noticeText}>
                {packFeedback.text}
              </Text>
            </View>
          ) : null}

          {packBusy === 'download' && progress ? (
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
              disabled={packBusy !== null}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel="从文件导入"
              onPress={handleImport}
              style={styles.secondaryActionButton}
            >
              <Text style={styles.secondaryText} numberOfLines={1}>
                {packBusy === 'import' ? '导入中…' : '从文件导入'}
              </Text>
            </Pressable>
            <Pressable
              disabled={packBusy !== null}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel="按需下载"
              onPress={handleDownload}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryText} numberOfLines={1}>
                {packBusy === 'download' ? '下载中…' : '按需下载'}
              </Text>
            </Pressable>
          </View>

          <View style={styles.actions}>
            {packBusy === 'download' ? (
              <Pressable
                feedback="button"
                accessibilityRole="button"
                accessibilityLabel="取消下载"
                onPress={() => void sandboxClient.cancelDownload()}
                style={styles.dangerFlex}
              >
                <Text style={styles.dangerText}>取消下载</Text>
              </Pressable>
            ) : null}
            <Pressable
              disabled={packBusy !== null}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel="保存清单配置"
              onPress={handleSaveManifest}
              style={styles.secondaryFlex}
            >
              <Text style={styles.secondaryText}>{packBusy === 'save' ? '保存中…' : '保存清单配置'}</Text>
            </Pressable>
          </View>

          {installed ? (
            <Pressable
              disabled={packBusy !== null}
              feedback="button"
              accessibilityRole="button"
              accessibilityLabel="一键彻底卸载"
              onPress={uninstall}
              style={styles.dangerButton}
            >
              <Text style={styles.dangerText}>{packBusy === 'uninstall' ? '卸载中…' : '一键彻底卸载'}</Text>
            </Pressable>
          ) : null}
        </View>

        <SectionLabel text="执行护栏" />
        <Text style={[styles.hint, styles.guardHint]}>执行器与主应用共用 Android UID，PRoot 负责路径隔离。请只运行来源可信的脚本与扩展包，恶意原生程序可能突破这层隔离。</Text>
        <View style={styles.card}>
          <Text style={styles.label}>网络隔离</Text>
          <Text style={styles.hint}>沙箱仅支持离线运行，内核会阻止 IPv4 和 IPv6 连接。</Text>
        </View>

        <SectionLabel text="自检与执行日志" />
        <View style={styles.card}>
          <Pressable
            disabled={selfTestBusy}
            feedback="button"
            accessibilityRole="button"
            accessibilityLabel="一键自检"
            onPress={handleSelfTest}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryText}>{selfTestBusy ? '自检中…' : '一键自检'}</Text>
          </Pressable>
          {selfTestFeedback ? (
            <View style={selfTestFeedback.tone === 'error' ? styles.inlineError : styles.inlineNotice}>
              <Text style={selfTestFeedback.tone === 'error' ? styles.errorText : styles.noticeText}>
                {selfTestFeedback.text}
              </Text>
            </View>
          ) : null}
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
                  {(item.outputCount ?? 0) > 0 ? (
                    <Text style={styles.output} numberOfLines={2}>
                      产出 {item.outputCount} 个文件
                    </Text>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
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
    heroActionRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, marginTop: space.xs },
    resetButton: { minHeight: 44, borderRadius: radius.md, paddingHorizontal: space.md, justifyContent: 'center', backgroundColor: C.fillControl },
    resetText: { color: C.textSecondary, fontSize: type.xs + 0.5, fontWeight: weight.semibold },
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
    manifestInputAttention: {
      borderWidth: 1.2,
      borderColor: C.warning,
    },
    inlineError: {
      borderRadius: radius.md,
      paddingHorizontal: space.md,
      paddingVertical: space.sm + 2,
      backgroundColor: C.dangerWash,
    },
    inlineNotice: {
      borderRadius: radius.md,
      paddingHorizontal: space.md,
      paddingVertical: space.sm + 2,
      backgroundColor: C.brandWash,
    },
    progressBox: { gap: space.xs },
    progressTrack: { height: 6, borderRadius: 3, backgroundColor: C.fillControl, overflow: 'hidden' },
    progressFill: { height: 6, borderRadius: 3, backgroundColor: C.brand },
    actions: { ...HIG_ACTION_ROW, marginTop: space.xs },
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
    secondaryActionButton: {
      flex: 1,
      minHeight: 46,
      borderRadius: radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: space.sm,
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
    recentRow: { minHeight: 40, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
    recentRowLast: { borderBottomWidth: 0 },
    advancedToggle: { marginHorizontal: layout.screenPadding, marginTop: space.sm, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: space.sm, paddingHorizontal: space.md, borderRadius: radius.md },
    advancedToggleText: { color: C.text, fontSize: type.sm + 0.5, fontWeight: weight.semibold },
    advancedHidden: { display: 'none' },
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
