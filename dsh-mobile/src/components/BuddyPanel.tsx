import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {Platform, ScrollView, StyleSheet, Switch, Text, View} from 'react-native';
import {agentClient, type AgentSessionsState, type AgentSessionSummary} from '../core/agent';
import {nativeBridge} from '../core/brand';
import {switchColors} from '../design/switchColors';
import { HIG_ACTION_ROW } from '../design/higLayout';
import {useTheme} from '../design/theme';
import {BuddyAvatar, builtinAvatars} from './BuddyAvatar';
import {MotionModal, SheetPanel, SheetScrim} from './MotionModal';
import {MotionPressable} from './MotionPressable';
import {SlideSegmented} from './SlideSegmented';
import {SoulPersonaEditor} from './SoulPersonaEditor';
import {ThemedTextInput} from './ThemedTextInput';

interface Card {
  title: string;
  body: string;
  pin: string;
}
interface Settings {
  global?: boolean;
  enabled?: boolean;
  dream?: boolean;
  interval?: number;
  cooldown?: number;
  near?: number;
  far?: number;
  bonus?: number;
  cap?: number;
}
interface Memory {
  cards: Card[];
  summary: string;
  canUndo: boolean;
  settings: Settings;
  mount?: string;
}

const pace = [
  ['interval', '掷骰间隔（分钟）', 120],
  ['cooldown', '搭话冷却（分钟）', 720],
  ['near', '刚聊过的概率（%）', 5],
  ['far', '一天未聊的概率（%）', 25],
  ['bonus', '每次未中加成（%）', 2],
  ['cap', '累计加成上限（%）', 20],
] as const;

const emptyCard: Card = {title: '', body: '', pin: ''};
export type BuddyTab = '档案' | '主题记忆' | '主动搭话' | '派活' | '删除';

export function BuddyPanel({
  session,
  creating,
  initial,
  onClose,
  onSessions,
  onDispatch,
}: {
  session: AgentSessionSummary | null;
  creating?: boolean;
  initial: BuddyTab;
  onClose: () => void;
  onSessions: (state: AgentSessionsState) => void;
  onDispatch: () => void;
}) {
  const tv = useTheme();
  const c = tv.colors;
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const id = session?.id ?? null;
  const buddy = Boolean(session?.buddyId);
  const [tab, setTab] = useState<BuddyTab>(initial);
  const [name, setName] = useState(creating ? '' : session?.title ?? '');
  const [avatar, setAvatar] = useState(creating ? 'rurea' : session?.avatar ?? 'rurea');
  const [persona, setPersona] = useState(false);
  const [data, setData] = useState<Memory>();
  const [card, setCard] = useState<Card | null>(null);
  const [goal, setGoal] = useState('');
  const [draftPace, setDraftPace] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');

  const reload = useCallback(async () => {
    const next = await agentClient.buddy<Memory>(id, 'state');
    setData(next);
    setDraftPace(
      Object.fromEntries(pace.map(([key, , fallback]) => [key, String(next.settings[key] ?? fallback)])),
    );
  }, [id]);

  useEffect(() => {
    if (!creating) void reload().catch(e => setNotice(String(e.message)));
  }, [creating, reload]);

  const work = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setNotice('');
    try {
      await fn();
    } catch (e) {
      setNotice(String((e as Error).message));
    } finally {
      setBusy(false);
    }
  };

  const button = (
    label: string,
    run: () => void,
    opts: {selected?: boolean; primary?: boolean; danger?: boolean; full?: boolean} = {},
  ) => {
    const {selected = false, primary = false, danger = false, full = false} = opts;
    const bg = primary
      ? c.brand
      : danger
        ? c.dangerWash
        : selected
          ? c.brandWash
          : c.fillControl;
    const ink = primary ? c.onBrand : danger ? c.danger : selected ? c.brand : c.text;
    const borderColor = selected ? c.brand : primary ? c.brand : c.border;
    return (
      <MotionPressable
        key={label}
        accessibilityLabel={label}
        accessibilityRole="button"
        accessibilityState={{selected, disabled: busy}}
        disabled={busy}
        onPress={run}
        style={[
          styles.btn,
          full ? styles.btnFull : null,
          {backgroundColor: bg, borderColor, opacity: busy ? 0.5 : 1},
        ]}
      >
        <Text style={[styles.btnText, {color: ink}]}>{label}</Text>
      </MotionPressable>
    );
  };

  const field = (
    label: string,
    value: string,
    change: (s: string) => void,
    lines = false,
    numeric = false,
  ) => (
    <View key={label} style={styles.fieldWrap}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <ThemedTextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={change}
        editable={!busy}
        multiline={lines}
        keyboardType={numeric ? 'number-pad' : 'default'}
        textAlignVertical={lines ? 'top' : 'center'}
        placeholderTextColor={c.textFaint}
        style={[styles.input, lines ? styles.inputMulti : null]}
      />
    </View>
  );

  const configure = (input: Settings) =>
    void work(async () => {
      await agentClient.buddy(id, 'configure', input);
      await reload();
    });

  const toggleRow = (key: 'enabled' | 'global' | 'dream', label: string, hint: string) => {
    const on = Boolean(data?.settings[key]);
    return (
      <View key={key} style={styles.switchRow}>
        <View style={styles.switchBody}>
          <Text style={styles.switchTitle}>{label}</Text>
          <Text style={styles.hint}>{hint}</Text>
        </View>
        <Switch
          value={on}
          disabled={busy}
          {...switchColors(c, on)}
          accessibilityLabel={label + (on ? ' · 开' : ' · 关')}
          onValueChange={next => configure({[key]: next})}
        />
      </View>
    );
  };

  const tidy = (op: string) =>
    void work(async () => {
      const result = await agentClient.buddy<Memory & {notice?: string}>(id, op);
      await reload();
      setNotice(result.notice ?? result.summary);
    });

  const remove = (keep: boolean) =>
    void work(async () => {
      onSessions(await agentClient.buddy<AgentSessionsState>(id, 'delete', {keep}));
      onClose();
    });

  const beat = (roll: string) =>
    void work(async () => {
      const r = await agentClient.buddy<{result: string; requests: number; notified?: boolean}>(
        id,
        'beat',
        {roll},
      );
      const names: Record<string, string> = {
        disabled: '开关已关闭',
        quiet: '处于安静时段',
        cooldown: '仍在冷却',
        miss: '未掷中',
        sent: '已发到主线',
        no_safe_text: '没有可发送的纯文本',
        model_unavailable: '请先配置模型',
        cancelled: '已取消',
      };
      setNotice(
        (names[r.result] ?? r.result) +
          ' · 模型请求 ' +
          r.requests +
          (r.result === 'sent' ? (r.notified ? ' · 已通知' : ' · 系统通知未开启') : ''),
      );
    });

  const tabs: BuddyTab[] = buddy ? ['档案', '主题记忆', '主动搭话', '派活'] : ['主题记忆', '主动搭话'];

  return (
    <MotionModal visible transparent sheet statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop} accessibilityViewIsModal onAccessibilityEscape={onClose}>
        <SheetScrim color={c.scrim} />
        <MotionPressable feedback="none" style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <SheetPanel style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            {buddy || creating ? <BuddyAvatar value={avatar} size={38} /> : null}
            <Text accessibilityRole="header" style={styles.title} numberOfLines={1}>
              {creating ? '新建伙伴' : buddy ? name : '普通对话设置'}
            </Text>
            <MotionPressable
              accessibilityLabel="关闭"
              accessibilityRole="button"
              onPress={onClose}
              style={styles.closeCircle}
            >
              <Text style={styles.closeText}>✕</Text>
            </MotionPressable>
          </View>

          {!creating && tab !== '删除' && (
            <SlideSegmented<BuddyTab>
              compact
              options={tabs.map(t => ({value: t, label: t}))}
              value={tab}
              onChange={next => {
                setTab(next);
                setNotice('');
              }}
              accessibilityLabel="伙伴设置分区"
            />
          )}

          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.body}>
            {tab === '档案' && (
              <>
                <View style={styles.sectionCard}>
                  {field('伙伴名称', name, setName)}
                  <Text style={styles.fieldLabel}>伙伴头像</Text>
                  <View style={styles.group}>
                    <BuddyAvatar value={avatar} size={42} />
                    {builtinAvatars.map(item => (
                      <MotionPressable
                        key={item.id}
                        accessibilityRole="button"
                        accessibilityLabel={`选择${item.label}头像`}
                        accessibilityState={{selected: avatar === item.id, disabled: busy}}
                        disabled={busy}
                        onPress={() => setAvatar(item.id)}
                        style={[styles.avatarChoice, avatar === item.id ? styles.avatarChoiceSelected : null]}
                      >
                        <BuddyAvatar value={item.id} size={34} />
                        <Text style={styles.avatarChoiceLabel}>{item.label}</Text>
                      </MotionPressable>
                    ))}
                    {(creating || id) &&
                      button('相册头像', () =>
                        void work(async () => {
                          const uri = creating
                            ? await nativeBridge.pickBrandIcon()
                            : await agentClient.chooseBuddyAvatar(id!);
                          if (uri) setAvatar(uri);
                        }),
                      )}
                  </View>
                  <View style={styles.formActions}>
                    {button(
                      creating ? '创建伙伴' : '保存档案',
                      () =>
                        void work(async () => {
                          const result = await agentClient.buddy<AgentSessionsState>(
                            id,
                            creating ? 'create' : 'edit',
                            {name, avatar},
                          );
                          onSessions(result);
                          onClose();
                        }),
                      {primary: true},
                    )}
                  </View>
                </View>

                {!creating && id && (
                  <>
                    <View style={styles.sectionCard}>
                      <View style={styles.cardHeaderRow}>
                        <Text style={styles.cardTitle}>独立人格</Text>
                        {button(persona ? '收起编辑器' : '编辑人格', () => setPersona(!persona), {
                          selected: persona,
                        })}
                      </View>
                      {persona && <SoulPersonaEditor session={id} />}
                    </View>

                    <View style={styles.sectionCard}>
                      <Text style={styles.cardTitle}>工作区与授权目录</Text>
                      <Text style={styles.hint}>
                        手机目录{data?.mount ? ' · ' + data.mount : ' · 使用伙伴私有工作区'}
                      </Text>
                      <View style={styles.group}>
                        {button(data?.mount ? '更换授权目录' : '挂载手机目录', () =>
                          void work(async () => {
                            await agentClient.chooseBuddyTree(id);
                            await reload();
                          }),
                        )}
                        {data?.mount &&
                          button('解绑目录', () =>
                            void work(async () => {
                              await agentClient.buddy(id, 'unmount');
                              await reload();
                            }),
                          )}
                      </View>
                    </View>

                    {button('删除伙伴', () => setTab('删除'), {danger: true, full: true})}
                  </>
                )}
              </>
            )}

            {tab === '删除' && (
              <View style={styles.sectionCard}>
                <Text style={styles.cardTitle}>删除「{name}」？</Text>
                <Text style={styles.bodyText}>
                  删除「{name}」会移除主线、子任务、人格和记忆。请选择产出文件的去向。手机授权目录中的原文件会保留。
                </Text>
                <View style={styles.stack}>
                  {button('保留产出文件到公共文件库', () => remove(true), {full: true})}
                  {button('连同工作区一并彻底清理', () => remove(false), {danger: true, full: true})}
                  {button('取消', () => setTab('档案'), {full: true})}
                </View>
              </View>
            )}

            {tab === '主题记忆' && (
              <>
                <View style={styles.sectionCard}>
                  {toggleRow('dream', '闲时做梦', '空闲时自动沉淀与去重对话事实，并预生成空会话建议卡')}
                  <View style={styles.formActions}>
                    {data?.canUndo && button('撤销上次整理', () => tidy('undo'))}
                    {button('立即整理', () => tidy('dream'), {primary: true})}
                  </View>
                  {!!data?.summary && <Text style={styles.hint}>{data.summary}</Text>}
                </View>

                <View style={styles.sectionCard}>
                  <View style={styles.cardHeaderRow}>
                    <Text style={styles.cardTitle}>主题卡（{data?.cards.length ?? 0}）</Text>
                    {button('新建主题卡', () => setCard({...emptyCard}))}
                  </View>
                  <View style={styles.group}>
                    {data?.cards.map(item =>
                      button(item.title + '.md', () => setCard({...item}), {
                        selected: card?.title === item.title,
                      }),
                    )}
                  </View>
                  {card && (
                    <View style={styles.editorBox}>
                      {field('主题名称', card.title, title => setCard({...card, title}))}
                      {field('Markdown 正文', card.body, body => setCard({...card, body}), true)}
                      {field('置顶偏好（选填）', card.pin, pin => setCard({...card, pin}))}
                      <View style={styles.formActions}>
                        {button(
                          '保存主题卡',
                          () =>
                            void work(async () => {
                              await agentClient.buddy(id, 'card', card);
                              await reload();
                              setCard(null);
                            }),
                          {primary: true},
                        )}
                      </View>
                    </View>
                  )}
                </View>
              </>
            )}

            {tab === '主动搭话' && (
              <>
                <View style={styles.sectionCard}>
                  {toggleRow('global', '全局主动搭话', '关闭后所有伙伴的本地心跳均保持静默，0 Token 消耗')}
                  {buddy &&
                    toggleRow('enabled', '此伙伴主动搭话', '按设定节奏本地掷骰，仅掷中时发起一句纯文本问候')}
                </View>
                {buddy && (
                  <>
                    <View style={styles.sectionCard}>
                      <Text style={styles.cardTitle}>搭话节奏参数</Text>
                      {pace.map(([key, label]) =>
                        field(
                          label,
                          draftPace[key] ?? '',
                          v => setDraftPace({...draftPace, [key]: v}),
                          false,
                          true,
                        ),
                      )}
                      <View style={styles.formActions}>
                        {button(
                          '保存搭话节奏',
                          () =>
                            configure(
                              Object.fromEntries(pace.map(([key]) => [key, Number(draftPace[key])])),
                            ),
                          {primary: true},
                        )}
                      </View>
                    </View>
                    <View style={styles.sectionCard}>
                      <Text style={styles.cardTitle}>演练测试</Text>
                      <Text style={styles.hint}>
                        演练使用当前开关、安静时段与冷却设置。掷中后会实际发送一句搭话。
                      </Text>
                      <View style={styles.group}>
                        {button('试掷高点数', () => beat('high'))}
                        {button('试掷低点数', () => beat('low'))}
                      </View>
                    </View>
                  </>
                )}
              </>
            )}

            {tab === '派活' && (
              <View style={styles.sectionCard}>
                <Text style={styles.cardTitle}>派到后台独立执行</Text>
                <Text style={styles.hint}>
                  派活后会在后台独立子任务中推进，完成后自动将摘要与产出文件回传至主线。
                </Text>
                {field('后台任务说明', goal, setGoal, true)}
                {button(
                  '派到后台执行',
                  () =>
                    void work(async () => {
                      await agentClient.buddy(id, 'dispatch', {goal});
                      onDispatch();
                      onClose();
                    }),
                  {primary: true, full: true},
                )}
              </View>
            )}

            {!!notice && (
              <View style={styles.noticePill}>
                <Text accessibilityLiveRegion="polite" style={styles.noticeText}>
                  {notice}
                </Text>
              </View>
            )}
          </ScrollView>
        </SheetPanel>
      </View>
    </MotionModal>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const c = tv.colors;
  return StyleSheet.create({
    backdrop: {flex: 1, justifyContent: 'flex-end'},
    sheet: {
      maxHeight: '90%',
      backgroundColor: c.surfaceElevated,
      paddingHorizontal: tv.space.lg,
      paddingTop: tv.space.sm + 2,
      paddingBottom: tv.space.xl + 4,
      borderTopLeftRadius: tv.radius.xl + 4,
      borderTopRightRadius: tv.radius.xl + 4,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: tv.space.md,
    },
    handle: {
      alignSelf: 'center',
      width: 36,
      height: 4,
      borderRadius: 2,
      backgroundColor: c.borderStrong,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
    },
    title: {
      flex: 1,
      color: c.text,
      fontFamily: Platform.OS === 'ios' ? 'Georgia' : 'serif',
      fontSize: tv.type.xl,
      fontWeight: '700',
    },
    closeCircle: {
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: c.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeText: {color: c.textSecondary, fontSize: 15, fontWeight: '700'},
    body: {gap: tv.space.md, paddingBottom: tv.space.lg},
    sectionCard: {
      padding: tv.space.md,
      borderRadius: tv.radius.lg,
      backgroundColor: c.bgRaised,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      gap: 10,
    },
    cardHeaderRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 8,
    },
    cardTitle: {color: c.text, fontSize: tv.type.sm + 0.5, fontWeight: '700'},
    bodyText: {color: c.text, fontSize: tv.type.sm, lineHeight: 21},
    hint: {color: c.textSecondary, fontSize: tv.type.xs, lineHeight: 18},
    group: {flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8},
    avatarChoice: {
      minWidth: 86,
      minHeight: 58,
      paddingHorizontal: 8,
      paddingVertical: 6,
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      backgroundColor: c.fillControl,
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
    },
    avatarChoiceSelected: {borderColor: c.brand, backgroundColor: c.brandWash},
    avatarChoiceLabel: {color: c.text, fontSize: tv.type.xs, fontWeight: '600'},
    formActions: {...HIG_ACTION_ROW},
    stack: {gap: 8},
    fieldWrap: {gap: 5},
    fieldLabel: {color: c.textSecondary, fontSize: tv.type.xs, fontWeight: '600'},
    input: {
      minHeight: 44,
      color: c.text,
      backgroundColor: c.bg,
      borderColor: c.borderStrong,
      borderWidth: StyleSheet.hairlineWidth,
      borderRadius: tv.radius.md,
      paddingHorizontal: 12,
      paddingVertical: 9,
      fontSize: tv.type.sm,
    },
    inputMulti: {minHeight: 104, textAlignVertical: 'top'},
    btn: {
      minHeight: 44,
      justifyContent: 'center',
      alignItems: 'center',
      borderRadius: tv.radius.md,
      borderWidth: StyleSheet.hairlineWidth,
      paddingHorizontal: 14,
    },
    btnFull: {width: '100%'},
    btnText: {fontSize: tv.type.sm, fontWeight: '600'},
    switchRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: 12,
    },
    switchBody: {flex: 1, gap: 2},
    switchTitle: {color: c.text, fontSize: tv.type.sm, fontWeight: '600'},
    editorBox: {
      marginTop: 4,
      paddingTop: 10,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: c.border,
      gap: 10,
    },
    noticePill: {
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderRadius: tv.radius.md,
      backgroundColor: c.brandWash,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.accentDim,
    },
    noticeText: {color: c.brand, fontSize: tv.type.xs + 0.5, fontWeight: '600', lineHeight: 19},
  });
}
