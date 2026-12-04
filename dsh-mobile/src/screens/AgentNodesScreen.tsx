import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { switchColors } from '../design/switchColors';
/**
 * Rurea Phase R1 电脑节点与标准 MCP 管理页（CDS 编辑界面风格）：
 *
 * - 支持挂载一个或多个标准 Streamable HTTP MCP 服务端（局域网电脑 / Tailscale / HTTPS 远端）；
 * - Bearer Token 使用 Android Keystore AES/GCM 加密落盘，页面永不回显原文；
 * - Fail-closed 安全门：写/执行工具默认逐次人工审批；仅在工具明确声明 `readOnlyHint`
 *   且用户为该节点开启「只读免审批」后才允许自动查询。
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { readTextFromClipboard } from '../components/clipboard';
import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { ScanSheet } from '../components/ScanSheet';
import { SectionLabel } from '../components/ui';
import { useDisplayName } from '../core/useBrand';
import { useTheme } from '../design/theme';
import { useNav } from '../nav/NavHost';
import {
  agentClient,
  type AgentMcpNode,
  type AgentMcpTool,
  type AgentStorageStatus,
} from '../core/agent';
import {
  MCP_NODE_PRESETS,
  mcpEndpointAllowed,
  parseMcpNodePairingText,
  summarizeMcpNodes,
  type McpNodePreset,
} from '../core/agentMcp';
import { formatShortTime } from '../core/agentPersistence';

function toolRiskMeta(tool: AgentMcpTool): {
  label: string;
  tone: 'success' | 'warning' | 'danger';
} {
  if (tool.risk === 'dangerous' || tool.destructiveHint) {
    return { label: '高危 · 需审批', tone: 'danger' };
  }
  if (tool.risk === 'read') {
    return { label: '只读 · 免审批', tone: 'success' };
  }
  return { label: '需逐次审批', tone: 'warning' };
}

export function AgentNodesScreen({ active = true }: { active?: boolean }) {
  const showDialog = useDialog();
  const nav = useNav();
  const tv = useTheme();
  const displayName = useDisplayName();
  const insets = useSafeAreaInsets();
  const styles = useMemo(() => makeStyles(tv), [tv]);

  const [nodes, setNodes] = useState<AgentMcpNode[]>([]);
  const [storage, setStorage] = useState<AgentStorageStatus | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [hadSavedToken, setHadSavedToken] = useState(false);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [authToken, setAuthToken] = useState('');
  const [headersJson, setHeadersJson] = useState('');
  const [hasHeaders, setHasHeaders] = useState(false);
  const [showDraftToken, setShowDraftToken] = useState(false);
  const [clearToken, setClearToken] = useState(false);
  const [enabled, setEnabled] = useState(true);
  const [allowLanHttp, setAllowLanHttp] = useState(true);
  const [allowAutonomousRead, setAllowAutonomousRead] = useState(false);

  const [busy, setBusy] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [scanOpen, setScanOpen] = useState(false);
  const [expandedTools, setExpandedTools] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const downgradeBlocked = Boolean(storage?.downgradeBlocked);
  const summary = useMemo(() => summarizeMcpNodes(nodes), [nodes]);
  const keepSavedUrl = !url.trim() && nodes.some(node => node.id === editingId && node.hasUrlQuery);
  const urlCheck = useMemo(() => mcpEndpointAllowed(url, allowLanHttp), [url, allowLanHttp]);

  const applyImportedPairing = useCallback((rawText: string, sourceLabel: string) => {
    const parsed = parseMcpNodePairingText(rawText);
    if (!parsed) {
      setError('未识别到有效的 MCP 节点链接，或地址不满足安全要求（公网仅允许 HTTPS）');
      return;
    }
    setEditingId(null);
    setHeadersJson('');
    setHasHeaders(false);
    setHadSavedToken(false);
    setName(parsed.name || '我的电脑');
    setUrl(parsed.url);
    setAuthToken(parsed.authToken ?? '');
    setShowDraftToken(false);
    setClearToken(false);
    setEnabled(true);
    setAllowLanHttp(parsed.allowLanHttp);
    setAllowAutonomousRead(false);
    setError(null);
    setNotice(`✓ 已从${sourceLabel}填入节点信息，确认后点击「保存并发现工具」`);
    setFormOpen(true);
  }, []);

  const pasteFromClipboard = useCallback(async () => {
    const raw = await readTextFromClipboard();
    if (!raw.trim()) {
      setError('剪贴板为空，请先复制电脑终端里的导入链接或地址');
      return;
    }
    applyImportedPairing(raw, '剪贴板');
  }, [applyImportedPairing]);

  const load = useCallback(async () => {
    try {
      const [list, st] = await Promise.all([
        agentClient.listMcpNodes(),
        agentClient.storageStatus().catch(() => null),
      ]);
      setNodes(list);
      if (st) setStorage(st);
      setError(null);
    } catch (failure) {
      setError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const closeForm = useCallback(() => {
    setFormOpen(false);
    setAuthToken('');
    setHeadersJson('');
    setShowDraftToken(false);
  }, []);

  const openCreateForm = useCallback(() => {
    const preset = MCP_NODE_PRESETS[0];
    setEditingId(null);
    setHeadersJson('');
    setHasHeaders(false);
    setHadSavedToken(false);
    setName(preset.defaultName);
    setUrl('');
    setAuthToken('');
    setShowDraftToken(false);
    setClearToken(false);
    setEnabled(true);
    setAllowLanHttp(preset.allowLanHttp);
    setAllowAutonomousRead(false);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }, []);

  const openEditForm = useCallback((node: AgentMcpNode) => {
    setEditingId(node.id);
    setHeadersJson('');
    setHasHeaders(Boolean(node.hasCustomHeaders));
    setHadSavedToken(node.hasAuthToken);
    setName(node.name);
    setUrl(node.hasUrlQuery ? '' : node.url);
    setAuthToken('');
    setShowDraftToken(false);
    setClearToken(false);
    setEnabled(node.enabled);
    setAllowLanHttp(node.allowLanHttp);
    setAllowAutonomousRead(node.allowAutonomousRead);
    setError(null);
    setNotice(null);
    setFormOpen(true);
  }, []);

  const applyPreset = useCallback((preset: McpNodePreset) => {
    setAllowLanHttp(preset.allowLanHttp);
    if (!editingId && (!name.trim() || MCP_NODE_PRESETS.some((p) => p.defaultName === name.trim()))) {
      setName(preset.defaultName);
    }
    setError(null);
  }, [editingId, name]);

  const saveNode = useCallback(
    async (testAfterSave: boolean) => {
      if (downgradeBlocked) {
        setError('本机存储处于只读保护状态，无法修改 MCP 节点');
        return;
      }
      const cleanName = name.trim();
      const cleanUrl = url.trim();
      if (!cleanName) {
        setError('请填写节点名称');
        return;
      }
      if (!keepSavedUrl && !urlCheck.ok) {
        setError(urlCheck.reason ?? 'MCP 地址不合法');
        return;
      }
      setBusy(true);
      setError(null);
      setNotice(null);
      try {
        const savedNode = await agentClient.saveMcpNode({
          id: editingId,
          name: cleanName,
          url: cleanUrl,
          authToken: authToken.trim() || null,
          clearToken,
          headersJson: headersJson.trim() || null,
          enabled,
          allowLanHttp,
          allowAutonomousRead,
        });
        setFormOpen(false);
        setHeadersJson('');
        setAuthToken('');
        if (testAfterSave) {
          setTestingId(savedNode.id);
          const result = await agentClient.testMcpNode(savedNode.id);
          await load();
          setExpandedTools((prev) => ({ ...prev, [savedNode.id]: true }));
          if (result.ok) {
            setNotice(
              `✓ 已连接「${savedNode.name}」，发现 ${result.discovery.toolCount} 个工具 · ${result.discovery.latencyMs} ms`,
            );
          } else {
            setError(result.discovery.message || result.discovery.errorCode || '节点握手失败');
          }
        } else {
          await load();
          setNotice(`✓ 已保存节点「${savedNode.name}」`);
        }
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
        setTestingId(null);
      }
    },
    [
      allowAutonomousRead,
      allowLanHttp,
      authToken,
      clearToken,
      headersJson,
      downgradeBlocked,
      editingId,
      enabled,
      load,
      name,
      url,
      keepSavedUrl,
      urlCheck.ok,
      urlCheck.reason,
    ],
  );

  const runTest = useCallback(
    async (node: AgentMcpNode) => {
      if (busy || testingId) return;
      setTestingId(node.id);
      setError(null);
      setNotice(null);
      try {
        const result = await agentClient.testMcpNode(node.id);
        await load();
        if (result.ok) {
          setExpandedTools((prev) => ({ ...prev, [node.id]: true }));
          setNotice(
            `✓ 「${node.name}」已刷新，共 ${result.discovery.toolCount} 个可用工具（${result.discovery.latencyMs} ms）`,
          );
        } else {
          setError(`「${node.name}」连接失败：${result.discovery.message || result.discovery.errorCode || '未知错误'}`);
        }
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setTestingId(null);
      }
    },
    [busy, load, testingId],
  );

  const toggleEnabled = useCallback(
    async (node: AgentMcpNode, nextEnabled: boolean) => {
      if (downgradeBlocked || busy) return;
      setBusy(true);
      setError(null);
      try {
        await agentClient.setMcpNodeEnabled(node.id, nextEnabled);
        await load();
      } catch (failure) {
        setError(String((failure as Error)?.message ?? failure));
      } finally {
        setBusy(false);
      }
    },
    [busy, downgradeBlocked, load],
  );

  const confirmDelete = useCallback(
    (node: AgentMcpNode) => {
      if (downgradeBlocked || busy) return;
      showDialog(
        `删除节点「${node.name}」？`,
        '将同时移除本机 Keystore 中为该节点加密保存的 Bearer Token 与工具缓存。',
        [
          { text: '取消', style: 'cancel' },
          {
            text: '删除',
            style: 'destructive',
            onPress: () => {
              void (async () => {
                setBusy(true);
                setError(null);
                try {
                  await agentClient.deleteMcpNode(node.id);
                  if (editingId === node.id) setFormOpen(false);
                  await load();
                } catch (failure) {
                  setError(String((failure as Error)?.message ?? failure));
                } finally {
                  setBusy(false);
                }
              })();
            },
          },
        ],
      );
    },
    [showDialog, busy, downgradeBlocked, editingId, load],
  );

  return (
    <View style={styles.root}>
      <Header
        title="远程 MCP 服务"
        subtitle={displayName}
        right={
          <View style={styles.headerActions}>
            <Pressable
              onPress={() => setScanOpen(true)}
              disabled={downgradeBlocked}
              accessibilityRole="button"
              accessibilityLabel="扫码导入电脑节点"
              hitSlop={6}
              style={[styles.headerSoftBtn, downgradeBlocked ? styles.muted : null]}
            >
              <Text style={styles.headerSoftText}>扫码</Text>
            </Pressable>
            <Pressable
              onPress={formOpen ? closeForm : openCreateForm}
              disabled={downgradeBlocked}
              accessibilityRole="button"
              accessibilityLabel={formOpen ? '收起添加表单' : '添加电脑 MCP 节点'}
              hitSlop={6}
              style={[styles.headerBtn, downgradeBlocked ? styles.muted : null]}
            >
              <Text style={styles.headerBtnText}>{formOpen ? '收起' : '＋ 添加'}</Text>
            </Pressable>
          </View>
        }
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 16) + tv.space.xxxl },
        ]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.overviewCard}>
          <View style={styles.overviewHeader}>
            <View style={styles.overviewStatWrap}>
              <View
                style={[
                  styles.statusDot,
                  { backgroundColor: summary.ready ? tv.colors.success : tv.colors.textFaint },
                ]}
              />
              <Text style={styles.overviewTitle}>
                已启用 {summary.enabledNodes} / {summary.totalNodes} 个节点 · 已挂载{' '}
                {summary.activeToolCount} 个远端工具
              </Text>
            </View>
          </View>
          <Text style={styles.overviewSub}>
            Rurea 手机本地功能始终独立可用；接入电脑或远端 Streamable HTTP MCP 后，模型可在任务中按需调用电脑侧工作区与代码工具。所有远端写入与高危动作仍受逐次审批门保护。
          </Text>
          <View style={styles.quickImportRow}>
            <Pressable onPress={() => nav.push('McpCallLog')} accessibilityRole="button" style={styles.softBtn}>
              <Text style={styles.softBtnText}>MCP 调用日志</Text>
            </Pressable>
            <Pressable
              onPress={() => setScanOpen(true)}
              disabled={downgradeBlocked}
              accessibilityRole="button"
              accessibilityLabel="扫码导入电脑节点二维码"
              style={styles.softBtn}
            >
              <Text style={styles.softBtnText}>扫码导入二维码</Text>
            </Pressable>
            <Pressable
              onPress={() => void pasteFromClipboard()}
              disabled={downgradeBlocked}
              accessibilityRole="button"
              accessibilityLabel="从剪贴板导入节点链接"
              style={styles.softBtn}
            >
              <Text style={styles.softBtnText}>粘贴导入链接</Text>
            </Pressable>
          </View>
        </View>

        {error ? <Text style={styles.errorBanner}>{error}</Text> : null}
        {notice ? <Text style={styles.noticeBanner}>{notice}</Text> : null}

        {formOpen ? (
          <>
            <SectionLabel text={editingId ? '编辑 MCP 节点' : '新增 MCP 节点'} />
            <View style={styles.card}>
              <View style={styles.formImportRow}>
                <Text style={[styles.fieldLabel, styles.tokenLabelFlush]}>快速导入</Text>
                <View style={styles.formImportBtns}>
                  <Pressable
                    onPress={() => setScanOpen(true)}
                    accessibilityRole="button"
                    accessibilityLabel="扫码填入节点参数"
                    style={styles.inlineLinkBtn}
                  >
                    <Text style={styles.inlineLinkText}>扫码填入</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void pasteFromClipboard()}
                    accessibilityRole="button"
                    accessibilityLabel="粘贴导入链接到表单"
                    style={styles.inlineLinkBtn}
                  >
                    <Text style={styles.inlineLinkText}>粘贴链接</Text>
                  </Pressable>
                </View>
              </View>
              {!editingId && <>
                <Text style={styles.fieldLabel}>服务目录</Text>
                <View style={styles.presetRow}>{[
                  { name: '技术文档检索', url: 'https://learn.microsoft.com/api/mcp' },
                  { name: '本机工作区', url: 'http://127.0.0.1:3095/mcp' },
                ].map(item => <Pressable key={item.url} style={styles.softBtn} accessibilityRole="button"
                  onPress={() => { setUrl(item.url); setName(item.name); setAllowLanHttp(false);
                    setAuthToken(''); setHeadersJson(''); setAllowAutonomousRead(false); }}>
                  <Text style={styles.softBtnText}>{item.name}</Text>
                </Pressable>)}</View>
              </>}
              <Text style={styles.fieldLabel}>连接场景预设</Text>
              <View style={styles.presetRow}>
                {MCP_NODE_PRESETS.map((preset) => {
                  const selected = allowLanHttp === preset.allowLanHttp;
                  return (
                    <Pressable
                      key={preset.id}
                      onPress={() => applyPreset(preset)}
                      accessibilityRole="button"
                      accessibilityLabel={`选择预设 ${preset.name}`}
                      style={[styles.presetChip, selected ? styles.presetChipActive : null]}
                    >
                      <Text style={[styles.presetName, selected ? styles.presetNameActive : null]}>
                        {preset.name}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>

              <Text style={styles.fieldLabel}>节点名称</Text>
              <TextInput
                style={styles.input}
                value={name}
                onChangeText={setName}
                placeholder="例如：我的电脑 / MacBook / 实验室主机"
                placeholderTextColor={tv.colors.textFaint}
                maxLength={40}
                accessibilityLabel="MCP 节点名称"
              />

              <Text style={styles.fieldLabel}>Streamable HTTP 端点 URL</Text>
              <TextInput
                style={[styles.input, styles.monoInput]}
                value={url}
                onChangeText={setUrl}
                placeholder={keepSavedUrl ? "留空保留原端点，输入完整地址可替换" : "http://192.168.1.20:3095/mcp 或 https://mcp.example.com/mcp"}
                placeholderTextColor={tv.colors.textFaint}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="MCP 端点 URL"
              />
              {url.trim().length > 0 && !urlCheck.ok ? (
                <Text style={styles.inlineWarn}>{urlCheck.reason}</Text>
              ) : null}

              <View style={styles.tokenHeaderRow}>
                <Text style={[styles.fieldLabel, styles.tokenLabelFlush]}>
                  Bearer Token（可选）
                </Text>
                <Text style={[styles.tokenState, hadSavedToken && !clearToken ? styles.tokenStateSaved : null]}>
                  {clearToken
                    ? '保存时将清除已存 Token'
                    : hadSavedToken
                      ? '已加密保存在 Keystore'
                      : '未配置（若服务端需要再填）'}
                </Text>
              </View>
              <View style={styles.keyInputWrap}>
                <TextInput
                  style={styles.keyInput}
                  value={authToken}
                  onChangeText={(next) => {
                    setAuthToken(next);
                    if (next.trim().length > 0) setClearToken(false);
                  }}
                  placeholder={hadSavedToken ? '留空沿用已存 Token；输入新值则覆盖' : '可选，不填则无鉴权请求头'}
                  placeholderTextColor={tv.colors.textFaint}
                  autoCapitalize="none"
                  autoCorrect={false}
                  secureTextEntry={!showDraftToken}
                  accessibilityLabel="MCP Bearer Token"
                />
                {authToken.length > 0 ? (
                  <Pressable
                    onPress={() => setShowDraftToken((prev) => !prev)}
                    accessibilityRole="button"
                    accessibilityLabel={showDraftToken ? '隐藏输入中的 Token' : '显示输入中的 Token'}
                    style={styles.eyeBtn}
                  >
                    <Text style={styles.eyeText}>{showDraftToken ? '隐藏' : '显示'}</Text>
                  </Pressable>
                ) : null}
              </View>
              {hadSavedToken && authToken.trim().length === 0 ? (
                <Pressable
                  onPress={() => setClearToken((prev) => !prev)}
                  accessibilityRole="button"
                  accessibilityLabel="切换是否清除已保存 Token"
                  style={styles.clearTokenToggle}
                >
                  <Text style={styles.clearTokenText}>
                    {clearToken ? '✓ 保存时清除已存 Token（点击撤销）' : '如需移除旧 Token，点此标记清除'}
                  </Text>
                </Pressable>
              ) : null}

              <Text style={styles.fieldLabel}>自定义请求头（可选）</Text>
              <Text style={styles.switchHint}>{hasHeaders ? '已加密保存。留空沿用，输入 {} 清除。' : '填写 JSON 对象，如 {"X-Team":"mobile"}，请求头使用可打印 ASCII 字符。'}</Text>
              <TextInput value={headersJson} onChangeText={setHeadersJson} secureTextEntry
                style={styles.input} autoCapitalize="none" autoCorrect={false} maxLength={8192}
                accessibilityLabel="自定义请求头 JSON" placeholder='{"X-Team":"mobile"}' />
              <View style={styles.switchList}>
                <View style={styles.switchRow}>
                  <View style={styles.switchTextWrap}>
                    <Text style={styles.switchTitle}>启用该节点</Text>
                    <Text style={styles.switchHint}>开启后会在云端对话运行前自动挂载其发现的工具</Text>
                  </View>
                  <Switch accessibilityLabel="启用该节点" hitSlop={8} value={enabled} {...switchColors(tv.colors, enabled)} onValueChange={setEnabled} />
                </View>

                <View style={styles.switchRow}>
                  <View style={styles.switchTextWrap}>
                    <Text style={styles.switchTitle}>允许局域网 / Tailscale 明文 HTTP</Text>
                    <Text style={styles.switchHint}>仅限内网私有 IP 与 *.local；公网域名仍强制 HTTPS</Text>
                  </View>
                  <Switch accessibilityLabel="允许局域网或 Tailscale 明文 HTTP" hitSlop={8} value={allowLanHttp} {...switchColors(tv.colors, allowLanHttp)} onValueChange={setAllowLanHttp} />
                </View>

                <View style={styles.switchRow}>
                  <View style={styles.switchTextWrap}>
                    <Text style={styles.switchTitle}>只读工具免审批</Text>
                    <Text style={styles.switchHint}>
                      仅对服务端声明 readOnlyHint 且非高危的工具生效；默认关闭，更安全
                    </Text>
                  </View>
                  <Switch accessibilityLabel="只读工具免审批" hitSlop={8} value={allowAutonomousRead} {...switchColors(tv.colors, allowAutonomousRead)} onValueChange={setAllowAutonomousRead} />
                </View>
              </View>

              <View style={styles.formActions}>
                <Pressable
                  onPress={() => void saveNode(true)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="保存并测试 MCP 节点"
                  style={[styles.primaryBtn, busy ? styles.muted : null]}
                >
                  <Text style={styles.primaryText}>{busy ? '连接中…' : '保存并发现工具'}</Text>
                </Pressable>
                <Pressable
                  onPress={() => void saveNode(false)}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="仅保存 MCP 节点"
                  style={[styles.secondaryBtn, busy ? styles.muted : null]}
                >
                  <Text style={styles.secondaryText}>仅保存</Text>
                </Pressable>
                <Pressable
                  onPress={closeForm}
                  disabled={busy}
                  accessibilityRole="button"
                  accessibilityLabel="取消编辑节点"
                  style={styles.secondaryBtn}
                >
                  <Text style={styles.secondaryText}>取消</Text>
                </Pressable>
              </View>
            </View>
          </>
        ) : null}

        <SectionLabel text="已配置节点" />

        {nodes.length === 0 ? (
          <View style={styles.emptyCard}>
            <Text style={styles.emptyTitle}>尚未添加任何电脑或 MCP 节点</Text>
            <Text style={styles.emptyBody}>
              在电脑上启动任意支持 MCP Streamable HTTP（POST /mcp）的服务后，点击右上角「＋ 添加」填入地址，即可让手机端的 Rurea 直接查看电脑仓库、跑测试或协助处理任务。
            </Text>
            <View style={styles.quickImportRow}>
              <Pressable
                onPress={() => setScanOpen(true)}
                disabled={downgradeBlocked}
                accessibilityRole="button"
                accessibilityLabel="扫码添加第一个电脑节点"
                style={styles.primaryBtn}
              >
                <Text style={styles.primaryText}>扫码添加节点</Text>
              </Pressable>
              <Pressable
                onPress={openCreateForm}
                disabled={downgradeBlocked}
                accessibilityRole="button"
                accessibilityLabel="立即添加第一个 MCP 节点"
                style={styles.secondaryBtn}
              >
                <Text style={styles.secondaryText}>手动填写</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          nodes.map((node) => {
            const isTesting = testingId === node.id;
            const toolsExpanded = Boolean(expandedTools[node.id]);
            const statusColor =
              !node.enabled
                ? tv.colors.textFaint
                : node.lastStatus === 'online'
                  ? tv.colors.success
                  : node.lastStatus === 'error'
                    ? tv.colors.danger
                    : tv.colors.warning;
            const statusLabel = !node.enabled
              ? '已停用'
              : node.lastStatus === 'online'
                ? `在线 · ${node.tools.length} 个工具`
                : node.lastStatus === 'error'
                  ? '连接异常'
                  : '待测试同步';

            return (
              <View key={node.id} style={styles.nodeCard}>
                <View style={styles.nodeTopRow}>
                  <View style={styles.nodeIdentity}>
                    <View style={styles.nodeTitleRow}>
                      <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
                      <Text style={styles.nodeName} numberOfLines={1}>
                        {node.name}
                      </Text>
                    </View>
                    <Text style={styles.nodeUrl} numberOfLines={1}>
                      {node.url}
                    </Text>
                  </View>
                  <Switch
                    accessibilityLabel={`启用节点 ${node.name}`}
                    value={node.enabled} {...switchColors(tv.colors, node.enabled)}
                    disabled={busy || downgradeBlocked}
                    onValueChange={(next) => void toggleEnabled(node, next)}
                  />
                </View>

                <View style={styles.badgeRow}>
                  <View style={styles.badgeChip}>
                    <Text style={styles.badgeText}>{statusLabel}</Text>
                  </View>
                  {node.lastLatencyMs ? (
                    <View style={styles.badgeChip}>
                      <Text style={[styles.badgeText, styles.tabular]}>
                        {node.lastLatencyMs} ms
                      </Text>
                    </View>
                  ) : null}
                  {node.hasAuthToken ? (
                    <View style={styles.badgeChip}>
                      <Text style={styles.badgeText}>Keystore 鉴权</Text>
                    </View>
                  ) : null}
                  {node.allowAutonomousRead ? (
                    <View style={[styles.badgeChip, styles.badgeBrand]}>
                      <Text style={[styles.badgeText, styles.badgeBrandText]}>只读免审批</Text>
                    </View>
                  ) : null}
                </View>

                {node.serverName ? (
                  <Text style={styles.serverMeta}>
                    服务端：{node.serverName}
                    {node.serverVersion ? ` v${node.serverVersion}` : ''}
                    {node.lastSyncedAt ? ` · 更新于 ${formatShortTime(node.lastSyncedAt)}` : ''}
                  </Text>
                ) : null}

                {node.lastError ? (
                  <Text style={styles.nodeError} numberOfLines={3}>
                    最近错误：{node.lastError}
                  </Text>
                ) : null}

                <View style={styles.nodeActions}>
                  <Pressable
                    onPress={() => void runTest(node)}
                    disabled={busy || Boolean(testingId)}
                    accessibilityRole="button"
                    accessibilityLabel={`测试节点 ${node.name}`}
                    style={[styles.softBtn, isTesting ? styles.muted : null]}
                  >
                    <Text style={styles.softBtnText}>
                      {isTesting ? '探测中…' : '测试并刷新'}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() =>
                      setExpandedTools((prev) => ({ ...prev, [node.id]: !prev[node.id] }))
                    }
                    accessibilityRole="button"
                    accessibilityLabel={`${toolsExpanded ? '收起' : '查看'} ${node.name} 的工具列表`}
                    style={styles.softBtn}
                  >
                    <Text style={styles.softBtnText}>
                      {toolsExpanded ? '收起工具' : `工具 (${node.tools.length})`}
                    </Text>
                  </Pressable>
                  <Pressable
                    onPress={() => openEditForm(node)}
                    disabled={busy || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={`编辑节点 ${node.name}`}
                    style={styles.softBtn}
                  >
                    <Text style={styles.softBtnText}>编辑</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => confirmDelete(node)}
                    disabled={busy || downgradeBlocked}
                    accessibilityRole="button"
                    accessibilityLabel={`删除节点 ${node.name}`}
                    style={styles.dangerSoftBtn}
                  >
                    <Text style={styles.dangerSoftText}>删除</Text>
                  </Pressable>
                </View>

                {toolsExpanded ? (
                  <View style={styles.toolsList}>
                    {node.tools.length === 0 ? (
                      <Text style={styles.toolsEmpty}>
                        尚未缓存工具列表，点击「测试并刷新」向服务端发起 tools/list 发现。
                      </Text>
                    ) : (
                      node.tools.map((tool) => {
                        const risk = toolRiskMeta(tool);
                        const badgeBg =
                          risk.tone === 'success'
                            ? tv.colors.successWash
                            : risk.tone === 'danger'
                              ? tv.colors.dangerWash
                              : tv.colors.warningWash;
                        const badgeColor =
                          risk.tone === 'success'
                            ? tv.colors.success
                            : risk.tone === 'danger'
                              ? tv.colors.danger
                              : tv.colors.warning;
                        return (
                          <View key={tool.qualifiedName} style={styles.toolItem}>
                            <View style={styles.toolTop}>
                              <Text style={styles.toolName} numberOfLines={1}>
                                {tool.name}
                              </Text>
                              <View style={[styles.riskBadge, { backgroundColor: badgeBg }]}>
                                <Text style={[styles.riskBadgeText, { color: badgeColor }]}>
                                  {risk.label}
                                </Text>
                              </View>
                            </View>
                            {tool.description ? (
                              <Text style={styles.toolDesc} numberOfLines={2}>
                                {tool.description}
                              </Text>
                            ) : null}
                          </View>
                        );
                      })
                    )}
                  </View>
                ) : null}
              </View>
            );
          })
        )}
      </ScrollView>

      <ScanSheet
        visible={scanOpen}
        title="扫码导入电脑节点"
        subtitle="Rurea MCP · 加密保存 Token，写操作仍逐次审批"
        onClose={() => setScanOpen(false)}
        onScanned={(text) => {
          setScanOpen(false);
          applyImportedPairing(text, '二维码');
        }}
      />
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    content: { paddingBottom: tv.space.xxxl },
    headerActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    headerSoftBtn: {
      minHeight: 44,
      paddingHorizontal: 10,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerSoftText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
    headerBtn: {
      minHeight: 44,
      paddingHorizontal: 11,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerBtnText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600' },
    quickImportRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 4 },
    formImportRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingBottom: 6,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    formImportBtns: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    inlineLinkBtn: { minHeight: 44, justifyContent: 'center' },
    inlineLinkText: { color: C.brand, fontSize: tv.type.xs, fontWeight: '600' },
    overviewCard: {
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 6,
    },
    overviewHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    overviewStatWrap: { flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1 },
    statusDot: { width: 8, height: 8, borderRadius: 4 },
    overviewTitle: {
      color: C.text,
      fontSize: tv.type.sm,
      fontWeight: '600',
      fontVariant: ['tabular-nums'],
      flexShrink: 1,
    },
    overviewSub: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.5 },
    errorBanner: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.5,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.sm,
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.dangerWash,
    },
    noticeBanner: {
      color: C.success,
      fontSize: tv.type.xs,
      fontWeight: '600',
      lineHeight: tv.type.xs * 1.5,
      marginHorizontal: tv.layout.screenPadding,
      marginTop: tv.space.sm,
      padding: tv.space.sm + 2,
      borderRadius: tv.radius.md,
      backgroundColor: C.successWash,
    },
    card: {
      marginHorizontal: tv.layout.screenPadding,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
    },
    fieldLabel: {
      color: C.textTertiary,
      fontSize: tv.type.micro,
      fontWeight: '600',
      marginTop: tv.space.md,
      marginBottom: 6,
    },
    tokenLabelFlush: { marginTop: 0, marginBottom: 0 },
    presetRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    presetChip: {
      minHeight: 44, justifyContent: 'center',
      paddingHorizontal: 11,
      paddingVertical: 7,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    presetChipActive: { backgroundColor: C.brandWash },
    presetName: { color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '500' },
    presetNameActive: { color: C.brand, fontWeight: '600' },
    input: {
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    monoInput: { fontFamily: 'monospace', fontSize: tv.type.xs + 0.5 },
    inlineWarn: {
      color: C.warning,
      fontSize: tv.type.xs,
      marginTop: 6,
      lineHeight: tv.type.xs * 1.45,
    },
    tokenHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: tv.space.md,
      marginBottom: 6,
      gap: 8,
    },
    tokenState: { color: C.textTertiary, fontSize: tv.type.micro },
    tokenStateSaved: { color: C.success, fontWeight: '600' },
    keyInputWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: C.bg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      borderRadius: tv.radius.sm,
    },
    keyInput: {
      flex: 1,
      color: C.text,
      fontSize: tv.type.sm,
      paddingHorizontal: tv.space.md,
      paddingVertical: Platform.OS === 'ios' ? 11 : 9,
    },
    eyeBtn: { paddingHorizontal: 12, minHeight: 44, justifyContent: 'center' },
    eyeText: { color: C.accentBright, fontSize: tv.type.xs, fontWeight: '600' },
    clearTokenToggle: { minHeight: 44, justifyContent: 'center', marginTop: 6, alignSelf: 'flex-start' },
    clearTokenText: { color: C.warning, fontSize: tv.type.xs },
    switchList: { marginTop: tv.space.md, gap: 10 },
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 10,
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    switchTextWrap: { flex: 1 },
    switchTitle: { color: C.text, fontSize: tv.type.xs + 0.5, fontWeight: '600' },
    switchHint: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, marginTop: 2, lineHeight: 16 },
    formActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: tv.space.lg },
    primaryBtn: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
      alignSelf: 'flex-start',
    },
    primaryText: { color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600' },
    secondaryBtn: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: C.text, fontSize: tv.type.sm, fontWeight: '500' },
    emptyCard: {
      marginHorizontal: tv.layout.screenPadding,
      padding: tv.space.lg,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 10,
    },
    emptyTitle: { color: C.text, fontSize: tv.type.base, fontWeight: '600' },
    emptyBody: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.55 },
    nodeCard: {
      marginHorizontal: tv.layout.screenPadding,
      marginBottom: tv.space.md,
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      gap: 8,
    },
    nodeTopRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
    nodeIdentity: { flex: 1, minWidth: 0 },
    nodeTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    nodeName: { color: C.text, fontSize: tv.type.base, fontWeight: '600', flexShrink: 1 },
    nodeUrl: { color: C.textTertiary, fontSize: tv.type.micro + 0.5, fontFamily: 'monospace', marginTop: 3 },
    badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    badgeChip: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
    },
    badgeText: { color: C.textSecondary, fontSize: tv.type.micro, fontWeight: '500' },
    badgeBrand: { backgroundColor: C.brandWash },
    badgeBrandText: { color: C.brand, fontWeight: '600' },
    tabular: { fontVariant: ['tabular-nums'] },
    serverMeta: { color: C.textTertiary, fontSize: tv.type.micro + 0.5 },
    nodeError: {
      color: C.danger,
      fontSize: tv.type.xs,
      lineHeight: tv.type.xs * 1.45,
      backgroundColor: C.dangerWash,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: tv.radius.sm,
    },
    nodeActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 2 },
    softBtn: {
      minHeight: 44,
      paddingHorizontal: 11,
      borderRadius: tv.radius.sm,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    softBtnText: { color: C.text, fontSize: tv.type.xs, fontWeight: '500' },
    dangerSoftBtn: {
      minHeight: 44,
      paddingHorizontal: 11,
      borderRadius: tv.radius.sm,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerSoftText: { color: C.danger, fontSize: tv.type.xs, fontWeight: '500' },
    toolsList: {
      marginTop: 6,
      paddingTop: 8,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
      gap: 8,
    },
    toolsEmpty: { color: C.textTertiary, fontSize: tv.type.xs },
    toolItem: {
      padding: 10,
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      gap: 4,
    },
    toolTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
    toolName: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '600',
      fontFamily: 'monospace',
      flex: 1,
    },
    riskBadge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: tv.radius.pill },
    riskBadgeText: { fontSize: tv.type.micro, fontWeight: '600' },
    toolDesc: { color: C.textSecondary, fontSize: tv.type.xs, lineHeight: tv.type.xs * 1.4 },
    muted: { opacity: 0.55 },
  });
}
