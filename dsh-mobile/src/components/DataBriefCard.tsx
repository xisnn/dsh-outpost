import React, {useMemo, useState} from 'react';
import {StyleSheet, Text, View} from 'react-native';
import {agentClient, type AgentSnapshot, type BriefSource, type DataBrief} from '../core/agent';
import type {PickedFile} from '../core/picker';
import {useTheme} from '../design/theme';
import type {AgentButlerStyles} from './AgentButlerStyles';
import {MotionPressable as Pressable} from './MotionPressable';
import {ThemedTextInput} from './ThemedTextInput';

const names: Record<BriefSource, string> = {
  CALENDAR: '日历',
  CONTACTS: '联系人',
  GALLERY: '相册',
  FILES: '选定文件',
  APP: '已获准 App',
  BROWSER: '内置浏览器',
};

export function DataBriefCard({
  card,
  styles,
  threadId,
  onDecision,
}: {
  card: DataBrief;
  styles: AgentButlerStyles;
  threadId?: string;
  onDecision?: (state: AgentSnapshot) => void;
}) {
  const tv = useTheme();
  const s = useMemo(() => makeLocalStyles(tv), [tv]);
  const [sources, setSources] = useState(card.sources);
  const [period, setPeriod] = useState(card.period);
  const [keyword, setKeyword] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const waiting = !!onDecision && card.phase === 'waiting';
  const reading = !!onDecision && card.phase === 'reading';

  const choose = (
    label: string,
    action: () => void,
    opts: {selected?: boolean; tone?: 'primary' | 'danger' | 'neutral'} = {},
  ) => {
    const {selected = false, tone = 'neutral'} = opts;
    const btnStyle =
      tone === 'primary'
        ? s.primaryPill
        : tone === 'danger'
          ? s.dangerPill
          : selected
            ? s.selectedPill
            : s.neutralPill;
    const textStyle =
      tone === 'primary'
        ? s.primaryPillText
        : tone === 'danger'
          ? s.dangerPillText
          : selected
            ? s.selectedPillText
            : s.neutralPillText;
    return (
      <Pressable
        key={label}
        accessibilityRole="button"
        accessibilityState={{selected, disabled: busy}}
        disabled={busy}
        style={[btnStyle, busy ? s.muted : null]}
        onPress={action}
      >
        <Text style={textStyle}>{label}</Text>
      </Pressable>
    );
  };

  async function submit(allow: boolean) {
    if (!threadId || !onDecision || busy) return;
    setBusy(true);
    setError('');
    try {
      onDecision(
        await agentClient.answerDataBrief(threadId, card.taskId, allow, {
          sources,
          period,
          keyword,
          files,
        }),
      );
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const visible = waiting ? sources : card.sources;
  const badgeBg = waiting
    ? tv.colors.warningWash
    : reading
      ? tv.colors.brandWash
      : tv.colors.successWash;
  const badgeColor = waiting
    ? tv.colors.warning
    : reading
      ? tv.colors.brand
      : tv.colors.success;

  return (
    <View style={[styles.systemCard, s.card]}>
      <View style={s.headRow}>
        <Text style={styles.systemTitle}>
          {waiting ? '确认本次数据范围' : reading ? '正在生成本地简报' : '透明读取回执'}
        </Text>
        <View style={[s.phaseBadge, {backgroundColor: badgeBg}]}>
          <Text style={[s.phaseBadgeText, {color: badgeColor}]}>
            {waiting ? '待授权' : reading ? '读取中' : '已完成'}
          </Text>
        </View>
      </View>

      {waiting && (
        <View style={s.pillRow}>
          {(Object.keys(names) as BriefSource[]).map(src =>
            choose(
              names[src],
              () =>
                setSources(current =>
                  current.includes(src) ? current.filter(v => v !== src) : [...current, src],
                ),
              {selected: sources.includes(src)},
            ),
          )}
        </View>
      )}

      <View style={s.detailBox}>
        {visible.map((src, idx) => (
          <View key={src} style={[s.detailRow, idx > 0 ? s.detailSep : null]}>
            <Text style={s.detailSource}>{names[src]}</Text>
            <Text style={s.detailFields}>
              {card.fields[src]}
              {waiting ? '' : ' · 已读 ' + (card.counts[src] ?? 0) + ' 条'}
            </Text>
          </View>
        ))}
      </View>

      {waiting && sources.includes('CONTACTS') && (
        <ThemedTextInput
          accessibilityLabel="联系人匹配词"
          placeholder="姓名或号码"
          placeholderTextColor={tv.colors.textFaint}
          value={keyword}
          onChangeText={setKeyword}
          style={s.input}
        />
      )}

      {waiting && sources.includes('FILES') && (
        <View style={s.inlineGroup}>
          {choose('选择本次资料', () => {
            void import('../core/picker')
              .then(picker => picker.pickAttachments('files', 'open'))
              .then(v => {
                if (v.length) setFiles(v);
              })
              .catch(() => setError('文件选择失败'));
          })}
          <Text style={styles.systemHint}>
            已选 {card.attachedFiles + files.length} 份
            {files.length ? ' · ' + files.map(f => f.name).join('、') : ''}
          </Text>
        </View>
      )}

      {waiting && sources.includes('APP') && (
        <Text style={styles.systemHint}>
          使用发送任务时一并选中的 {card.attachedScreens} 份屏幕摘要
        </Text>
      )}
      {waiting && sources.includes('BROWSER') && (
        <Text style={styles.systemHint}>使用本对话内置浏览器当前选定的页面</Text>
      )}

      {waiting && (sources.includes('CALENDAR') || sources.includes('GALLERY')) ? (
        <View style={s.inlineGroup}>
          <Text style={s.metaLabel}>时间范围（日历和相册）</Text>
          <View style={s.pillRow}>
            {Object.entries({today: '今天', yesterday: '昨天', week: '近七天'}).map(([v, label]) =>
              choose(label, () => setPeriod(v), {selected: period === v}),
            )}
          </View>
        </View>
      ) : (
        <Text style={s.metaLine}>时间范围 · {waiting ? '本次选取' : card.range}</Text>
      )}

      <View style={s.metaGrid}>
        <Text style={s.metaLine}>处理位置 · {card.processor}</Text>
        <Text style={s.metaLine}>结果去向 · {card.destination}</Text>
        {!waiting && (
          <View style={s.sentRow}>
            <Text style={s.metaLabel}>实际发往模型</Text>
            <View
              style={[
                s.phaseBadge,
                {backgroundColor: card.sent.length === 0 ? tv.colors.successWash : tv.colors.brandWash},
              ]}
            >
              <Text
                style={[
                  s.phaseBadgeText,
                  {color: card.sent.length === 0 ? tv.colors.success : tv.colors.brand},
                ]}
              >
                {card.sent.map(src => names[src]).join('、') || '无（纯本地）'}
              </Text>
            </View>
          </View>
        )}
      </View>

      {error ? (
        <Text accessibilityLiveRegion="polite" style={s.errorText}>
          {error}
        </Text>
      ) : null}

      {(waiting || reading) && (
        <View style={s.actionRow}>
          {waiting && choose('同意本次读取', () => void submit(true), {tone: 'primary'})}
          {choose(waiting ? '拒绝读取' : '撤销本次授权', () => void submit(false), {tone: 'danger'})}
        </View>
      )}
    </View>
  );
}

function makeLocalStyles(tv: ReturnType<typeof useTheme>) {
  const C = tv.colors;
  return StyleSheet.create({
    card: {
      gap: 10,
      borderRadius: tv.radius.lg,
    },
    headRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    phaseBadge: {
      paddingHorizontal: 9,
      paddingVertical: 3.5,
      borderRadius: tv.radius.pill,
    },
    phaseBadgeText: {
      fontSize: tv.type.micro + 0.5,
      fontWeight: '700',
    },
    pillRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 7,
    },
    actionRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: 8,
      marginTop: 2,
    },
    detailBox: {
      borderRadius: tv.radius.md,
      backgroundColor: C.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      paddingHorizontal: 12,
      paddingVertical: 6,
    },
    detailRow: {
      paddingVertical: 6,
      gap: 2,
    },
    detailSep: {
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    detailSource: {
      color: C.text,
      fontSize: tv.type.xs + 0.5,
      fontWeight: '700',
    },
    detailFields: {
      color: C.textSecondary,
      fontSize: tv.type.xs,
      lineHeight: 18,
    },
    inlineGroup: {gap: 6},
    metaGrid: {gap: 4},
    metaLabel: {color: C.textSecondary, fontSize: tv.type.xs, fontWeight: '600'},
    metaLine: {color: C.textSecondary, fontSize: tv.type.xs, lineHeight: 18},
    sentRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
      marginTop: 2,
    },
    input: {
      minHeight: 44,
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      backgroundColor: C.bg,
      color: C.text,
      paddingHorizontal: 12,
      fontSize: tv.type.sm,
    },
    primaryPill: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: tv.radius.md,
      backgroundColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryPillText: {color: C.onBrand, fontSize: tv.type.sm, fontWeight: '600'},
    dangerPill: {
      minHeight: 44,
      paddingHorizontal: 14,
      borderRadius: tv.radius.md,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    dangerPillText: {color: C.danger, fontSize: tv.type.sm, fontWeight: '600'},
    selectedPill: {
      minHeight: 40,
      paddingHorizontal: 12,
      borderRadius: tv.radius.pill,
      backgroundColor: C.brandWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.brand,
      alignItems: 'center',
      justifyContent: 'center',
    },
    selectedPillText: {color: C.brand, fontSize: tv.type.xs + 0.5, fontWeight: '600'},
    neutralPill: {
      minHeight: 40,
      paddingHorizontal: 12,
      borderRadius: tv.radius.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    neutralPillText: {color: C.text, fontSize: tv.type.xs + 0.5, fontWeight: '500'},
    errorText: {color: C.danger, fontSize: tv.type.xs},
    muted: {opacity: 0.5},
  });
}
