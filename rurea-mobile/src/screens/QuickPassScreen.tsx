import { CollapsibleDrawer } from '../components/CollapsibleDrawer';
import { ThemedTextInput as TextInput } from '../components/ThemedTextInput';
import { useDialog } from '../components/RureaDialog';
import { switchColors } from '../design/switchColors';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';

import { Header } from '../components/Header';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { SlideSegmented, type SegmentOption } from '../components/SlideSegmented';
import { copyTextToClipboard, readTextFromClipboard } from '../components/clipboard';
import { agentClient } from '../core/agent';
import { quickPassClient, type QuickPassRule, type QuickPassScope, type QuickPassState } from '../core/quickPass';
import { HIG_ACTION_ROW, HIG_GROUP_RADIUS, HIG_INSET_MARGIN } from '../design/higLayout';
import { useTheme } from '../design/theme';

const scopes: SegmentOption<QuickPassScope>[] = [
  { value: 'TASK_ONLY', label: '仅任务期（推荐）' }, { value: 'ALWAYS', label: '全天候' },
];
const targetTypes: SegmentOption<'text' | 'resourceId'>[] = [
  { value: 'text', label: '精确文字' }, { value: 'resourceId', label: '精确资源 ID' },
];
const descriptions: Record<string, string> = {
  generic_skip: '匹配极短的「跳过」按钮和倒计时。',
  generic_update_later: '页面出现版本更新提示时，选择「暂不更新」或「以后再说」。',
  generic_youth_notice: '页面出现青少年保护或护眼模式提示时，选择「我知道了」。',
};

function ruleDraft(rule?: QuickPassRule) {
  const targetType: 'text' | 'resourceId' = rule?.resourceId ? 'resourceId' : 'text';
  return {
    id: rule?.id, name: rule?.name ?? '', targetType,
    target: rule?.text ?? rule?.resourceId ?? '', context: rule?.context ?? '',
    packageName: rule?.packageName ?? '', cooldown: String(rule?.cooldownMs ?? 1800), enabled: rule?.enabled ?? true,
  };
}

export function QuickPassScreen({ active = true }: { active?: boolean }) {
  const showDialog = useDialog();
  const theme = useTheme();
  const styles = useMemo(() => makeStyles(theme), [theme]);
  const { colors } = theme;
  const [state, setState] = useState<QuickPassState | null>(null);
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const saving = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<ReturnType<typeof ruleDraft> | null>(null);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [jsonMode, setJsonMode] = useState<'import' | 'export' | null>(null);
  const [json, setJson] = useState('');
  const [jsonFeedback, setJsonFeedback] = useState<{ text: string; failed?: boolean } | null>(null);
  const [packageInput, setPackageInput] = useState('');
  const [showProtected, setShowProtected] = useState(false);

  useEffect(() => {
    if (!active) return;
    let current = true;
    let requested = 0;
    const refresh = () => {
      const request = ++requested;
      void quickPassClient.get().then(
        (next) => { if (current && request === requested) setState(next); },
        (failure) => { if (current && request === requested) setError(failure.message ?? String(failure)); },
      );
    };
    refresh();
    const unsubscribe = quickPassClient.subscribe(refresh);
    const unsubscribeCapabilities = agentClient.subscribePhoneCapabilities(refresh);
    const appState = AppState.addEventListener('change', (next) => { if (next === 'active') refresh(); });
    return () => { current = false; unsubscribe(); unsubscribeCapabilities(); appState.remove(); };
  }, [active, revision]);

  async function perform(action: () => Promise<unknown>, onFailure: (reason: string) => void = setError) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    setError(null);
    try {
      await action();
      setRevision((value) => value + 1);
    } catch (failure) {
      onFailure((failure as Error)?.message ?? String(failure));
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }

  function saveDraft() {
    if (!draft) return;
    setDraftError(null);
    void perform(async () => {
      await quickPassClient.saveRule({
        id: draft.id, name: draft.name.trim(), [draft.targetType]: draft.target.trim(),
        context: draft.context.trim() || undefined, packageName: draft.packageName.trim() || undefined,
        cooldownMs: Number(draft.cooldown), enabled: draft.enabled,
      });
      setDraft(null);
    }, setDraftError);
  }

  function action(label: string, onPress: () => void, options: { primary?: boolean; danger?: boolean; id?: string; disabled?: boolean } = {}) {
    const disabled = busy || !!options.disabled;
    return <Pressable accessibilityRole="button" accessibilityLabel={options.id ?? label} feedback="button" disabled={disabled}
      onPress={onPress} style={[styles.button, options.primary && styles.primary, options.danger && styles.dangerFill, disabled && styles.disabled]}>
      <Text style={[styles.buttonText, options.primary && styles.primaryText, options.danger && styles.danger]}>{label}</Text>
    </Pressable>;
  }

  function toggle(label: string, value: boolean, onValueChange: (next: boolean) => void) {
    return <Switch accessibilityLabel={label} accessibilityRole="switch" value={value} {...switchColors(colors, value)} onValueChange={onValueChange}
      disabled={busy} />;
  }

  function input(label: string, value: string, change: (next: string) => void, maxLength: number, placeholder?: string, numeric = false) {
    return <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput accessibilityLabel={label} value={value} onChangeText={change} maxLength={maxLength}
        autoCapitalize="none" autoCorrect={false} placeholder={placeholder} placeholderTextColor={colors.textSecondary}
        keyboardType={numeric ? 'number-pad' : 'default'} style={styles.input} />
    </View>;
  }

  function editRule(rule?: QuickPassRule) {
    setDraftError(null);
    setDraft(ruleDraft(rule));
  }

  return <View style={styles.root}>
    <Header title="快捷通过" />
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      {error ? <Text accessibilityRole="alert" style={styles.danger}>{error}</Text> : null}
      {!state && !error ? <ActivityIndicator color={colors.accent} /> : null}
      {!state && error ? action('重试', () => { setError(null); setRevision((value) => value + 1); }) : null}
      {state ? <>
        <View style={[styles.card, styles.hero]}>
          <View style={styles.row}>
            <View style={styles.flex}>
              <Text style={styles.title}>自动处理瞬态弹窗</Text>
              <Text style={styles.body}>减少重复点击，避免任务被弹窗打断。全部处理在本机完成。</Text>
            </View>
            {toggle('启用快捷通过', state.enabled, (enabled) => void perform(() => quickPassClient.update(enabled, state.scope)))}
          </View>
          <View pointerEvents={busy ? 'none' : 'auto'}>
            <SlideSegmented options={scopes} value={state.scope} accessibilityLabel="快捷通过作用域"
              onChange={(scope) => void perform(() => quickPassClient.update(state.enabled, scope))} />
          </View>
          <Text style={styles.body}>{state.scope === 'TASK_ONLY' ? '只在 Rurea 运行任务或副屏学习期间生效。' : '日常使用和运行任务时，主屏与副屏都可生效。'}</Text>
          <Text style={styles.count}>今日自动通过 {state.todayCount} 次</Text>
          {state.accessibilityConnected ? null : <View style={styles.field}>
            <Text style={styles.body}>启用无障碍服务后，快捷通过才能处理按钮。</Text>
            {action('开启无障碍服务', () => void perform(() => agentClient.openAccessibilitySettings()))}
          </View>}
          <Text style={styles.body}>支付和银行应用、密码与验证码页面，以及授权、发送或交易按钮始终受保护。</Text>
        </View>

        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={[styles.title, styles.flex]}>已记住的跳过按钮</Text>
            {action('清除记忆', () => showDialog('清除跳过按钮记忆？', '下次遇到这些按钮时会重新学习。', [
              { text: '取消', style: 'cancel' },
              { text: '清除', style: 'destructive', onPress: () => void perform(() => quickPassClient.clearMemory()) },
            ]), { danger: true, disabled: !state.splashMemory?.length })}
          </View>
          {state.splashMemory?.length ? state.splashMemory.map(({ packageName, ids }) => <View key={packageName} style={styles.item}>
            <Text style={styles.label}>{packageName}</Text>
            {ids.map((id) => <Text key={id} selectable style={styles.body}>{id}</Text>)}
          </View>) : <Text style={styles.body}>尚未记住跳过按钮</Text>}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>通用引导模板</Text>
          {state.templates.map((rule) => <View key={rule.id} style={[styles.row, styles.item]}>
            <View style={styles.flex}>
              <Text style={styles.label}>{rule.name}</Text>
              <Text style={styles.body}>{descriptions[rule.id]}</Text>
            </View>
            {toggle(rule.name, rule.enabled, (enabled) => void perform(() => quickPassClient.toggleRule(rule.id, enabled)))}
          </View>)}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>自定义规则</Text>
          <View style={styles.actions}>
            {action('新增规则', () => editRule(), { primary: true })}
            {action('导出 JSON', () => void perform(async () => {
              setJson(await quickPassClient.exportRules());
              setJsonFeedback(null);
              setJsonMode('export');
            }))}
            {action('导入 JSON', () => { setJson(''); setJsonFeedback(null); setJsonMode('import'); })}
          </View>
          {draft ? <View style={styles.item}>
            <Text style={styles.label}>{draft.id ? '编辑规则' : '新增规则'}</Text>
            {input('规则名称', draft.name, (name) => setDraft({ ...draft, name }), 48)}
            <SlideSegmented options={targetTypes} value={draft.targetType} accessibilityLabel="目标匹配方式"
              onChange={(targetType) => setDraft({ ...draft, targetType, target: '' })} />
            {input(draft.targetType === 'text' ? '目标文字' : '目标资源 ID', draft.target,
              (target) => setDraft({ ...draft, target }), draft.targetType === 'text' ? 32 : 240,
              draft.targetType === 'resourceId' ? 'package:id/name' : undefined)}
            {input('同屏语境（可选）', draft.context, (context) => setDraft({ ...draft, context }), 64)}
            {input('限定应用包名（可选）', draft.packageName, (packageName) => setDraft({ ...draft, packageName }), 180)}
            {input('冷却时间（毫秒）', draft.cooldown, (cooldown) => setDraft({ ...draft, cooldown }), 6, '1500–120000', true)}
            <View style={styles.row}>
              <Text style={[styles.label, styles.flex]}>启用规则</Text>
              {toggle('启用新规则', draft.enabled, (enabled) => setDraft({ ...draft, enabled }))}
            </View>
            {draftError ? <Text accessibilityRole="alert" style={styles.danger}>{draftError}</Text> : null}
            <View style={styles.formActions}>
              {action('取消编辑', () => setDraft(null))}
              {action('保存规则', saveDraft, { primary: true, disabled: !draft.name.trim() || !draft.target.trim() })}
            </View>
          </View> : null}
          {jsonMode ? <View style={styles.item}>
            <Text style={styles.label}>{jsonMode === 'export' ? '自定义规则 JSON' : '粘贴版本化规则包'}</Text>
            {jsonMode === 'export' ? <Text selectable style={styles.json}>{json}</Text> :
              <TextInput accessibilityLabel="规则 JSON" value={json} onChangeText={(value) => { setJson(value); setJsonFeedback(null); }}
                multiline autoCapitalize="none" autoCorrect={false} maxLength={128000} style={[styles.input, styles.jsonInput]} />}
            {jsonFeedback ? <Text accessibilityRole="alert" style={jsonFeedback.failed ? styles.danger : styles.count}>{jsonFeedback.text}</Text> : null}
            <View style={styles.formActions}>
              {action('关闭 JSON 面板', () => setJsonMode(null))}
              {jsonMode === 'export' ? action('复制 JSON', () => {
                const copied = copyTextToClipboard(json);
                setJsonFeedback({ text: copied ? '已复制' : '复制失败', failed: !copied });
              }, { primary: true }) : <>
                {action('从剪贴板粘贴', () => void perform(async () => {
                  setJson(await readTextFromClipboard());
                  setJsonFeedback(null);
                }))}
                {action('校验并导入', () => void perform(async () => {
                  const imported = await quickPassClient.importRules(json);
                  setJsonFeedback({ text: '导入成功 · ' + imported + ' 条规则' });
                }, (reason) => setJsonFeedback({ text: reason, failed: true })), { primary: true, disabled: !json.trim() })}
              </>}
            </View>
          </View> : null}
          {state.customRules.length === 0 ? <Text style={styles.body}>暂无自定义规则</Text> : null}
          {state.customRules.map((rule) => <View key={rule.id} style={styles.item}>
            <View style={styles.row}>
              <View style={styles.flex}>
                <Text style={styles.label}>{rule.name}</Text>
                <Text style={styles.body}>{[rule.text ?? rule.resourceId, rule.context, rule.packageName].filter(Boolean).join(' · ')}</Text>
              </View>
              {toggle('启用规则 ' + rule.name, rule.enabled, (enabled) => void perform(() => quickPassClient.toggleRule(rule.id, enabled)))}
            </View>
            <View style={styles.actions}>
              {action('编辑', () => editRule(rule), { id: '编辑规则 ' + rule.name })}
              {action('删除', () => showDialog('删除规则', rule.name, [
                { text: '取消', style: 'cancel' },
                { text: '删除', style: 'destructive', onPress: () => void perform(() => quickPassClient.deleteRule(rule.id)) },
              ]), { id: '删除规则 ' + rule.name, danger: true })}
            </View>
          </View>)}
        </View>

        <View style={styles.card}>
          <View style={styles.row}>
            <Text style={[styles.title, styles.flex]}>最近触发记录</Text>
            {state.recent.length > 0 ? action('清空记录', () => showDialog('清空触发记录', '同时清零今日计数。', [
              { text: '取消', style: 'cancel' },
              { text: '清空', style: 'destructive', onPress: () => void perform(() => quickPassClient.clearLog()) },
            ])) : null}
          </View>
          {state.recent.length === 0 ? <Text style={styles.body}>暂无触发记录</Text> : null}
          {state.recent.map((item, index) => {
            const rule = state.templates.concat(state.customRules).find((entry) => entry.id === item.ruleId);
            const excluded = state.excludedPackages.includes(item.packageName);
            return <View key={item.timeMs + '-' + index} style={styles.item}>
              <Text style={styles.label}>{item.appName} · {item.ruleName}</Text>
              <Text style={styles.body}>{item.text} · {new Date(item.timeMs).toLocaleString()}</Text>
              <Text style={styles.body}>{item.packageName}</Text>
              <View style={styles.actions}>
                {action(excluded ? '已排除此应用' : '排除此应用',
                  () => void perform(() => quickPassClient.setExcluded(item.packageName, true)), { disabled: excluded })}
                {action(rule?.enabled ? '停用该规则' : '规则已停用',
                  () => void perform(() => quickPassClient.toggleRule(item.ruleId, false)), { disabled: !rule?.enabled })}
              </View>
            </View>;
          })}
        </View>

        <View style={styles.card}>
          <Text style={styles.title}>排除应用</Text>
          <Text style={styles.body}>Rurea、系统界面及支付和银行应用始终排除。</Text>
          {input('应用包名', packageInput, setPackageInput, 180)}
          {action('添加排除应用', () => void perform(async () => {
            await quickPassClient.setExcluded(packageInput.trim(), true);
            setPackageInput('');
          }), { disabled: !packageInput.trim() })}
          {state.excludedPackages.map((pkg) => <View key={pkg} style={[styles.row, styles.item]}>
            <Text style={[styles.body, styles.flex]}>{pkg}</Text>
            {action('移除', () => void perform(() => quickPassClient.setExcluded(pkg, false)), { id: '移除排除应用 ' + pkg })}
          </View>)}
          <CollapsibleDrawer open={showProtected} onToggle={() => setShowProtected(!showProtected)}
            title={showProtected ? '收起系统排除项' : '查看系统排除项'} style={styles.protectedDrawer}>
            <Text style={[styles.body, styles.protectedList]}>{state.protectedPackages.join('\n') || '暂无系统排除项'}</Text>
          </CollapsibleDrawer>
        </View>
      </> : null}
    </ScrollView>
  </View>;
}

function makeStyles({ colors, layout, radius, space, type, weight }: ReturnType<typeof useTheme>) {
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.bg },
    content: { padding: HIG_INSET_MARGIN, paddingBottom: space.xxxl, gap: space.md },
    protectedDrawer: { marginHorizontal: -space.lg, marginBottom: -space.lg },
    protectedList: { paddingHorizontal: space.lg, paddingBottom: space.lg },
    card: { overflow: 'hidden', backgroundColor: colors.surfaceElevated, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth,
      borderRadius: HIG_GROUP_RADIUS, padding: space.lg, gap: space.md },
    hero: { borderColor: colors.brand },
    row: { flexDirection: 'row', alignItems: 'center', gap: space.sm },
    flex: { flex: 1, gap: space.xs },
    title: { color: colors.text, fontSize: type.lg - 1, fontWeight: weight.semibold },
    label: { color: colors.text, fontSize: type.base - 0.5, fontWeight: weight.semibold },
    body: { color: colors.textSecondary, fontSize: type.sm, lineHeight: type.sm * type.lineHeight },
    count: { color: colors.brand, fontSize: type.sm + 0.5, fontWeight: weight.semibold, fontVariant: ['tabular-nums'] },
    danger: { color: colors.danger, fontSize: type.sm, fontWeight: weight.semibold },
    field: { gap: space.xs },
    item: { borderTopColor: colors.border, borderTopWidth: StyleSheet.hairlineWidth, paddingTop: space.md, gap: space.sm },
    input: { color: colors.text, backgroundColor: colors.bg, borderColor: colors.borderStrong,
      borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md, fontSize: type.sm + 0.5,
      minHeight: 46, paddingHorizontal: space.md, paddingVertical: space.sm },
    json: { color: colors.text, fontSize: type.xs + 0.5, fontFamily: 'monospace', backgroundColor: colors.bg, borderColor: colors.border, borderWidth: StyleSheet.hairlineWidth, padding: space.md, borderRadius: radius.md },
    jsonInput: { minHeight: 96, textAlignVertical: 'top', fontFamily: 'monospace' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: space.sm },
    formActions: { ...HIG_ACTION_ROW },
    button: { alignSelf: 'flex-start', justifyContent: 'center', alignItems: 'center', minHeight: 44, paddingHorizontal: 14,
      backgroundColor: colors.fillControl, borderRadius: radius.md },
    buttonText: { color: colors.text, fontSize: type.sm, fontWeight: weight.semibold },
    primary: { backgroundColor: colors.brand },
    primaryText: { color: colors.onBrand },
    dangerFill: { backgroundColor: colors.dangerWash },
    disabled: { opacity: 0.45 },
  });
}
