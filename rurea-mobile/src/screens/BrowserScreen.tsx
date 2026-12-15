import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  NativeModules,
  requireNativeComponent,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
} from 'react-native';
import { MotionPressable as Pressable } from '../components/MotionPressable';
import { useTheme } from '../design/theme';
import { typography } from '../design/typography';
import { useDialog } from '../components/RureaDialog';
import { ThemedTextInput } from '../components/ThemedTextInput';
import { useNav } from '../nav/NavHost';
import { localConfiguration } from '../core/localConfiguration';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type BrowserTab = {
  id: string;
  url: string;
  title: string;
  progress: number;
  localArtifact?: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  takeover: 'required' | 'human' | null;
};

type BrowserState = { tabs: BrowserTab[]; activeTabId: string | null };
type BrowserNativeModule = {
  state(threadId: string | null): Promise<string>;
  command(
    threadId: string | null,
    action: string,
    tabId: string | null,
    argument: string | null,
  ): Promise<string>;
};
const NativeBrowserView =
  typeof requireNativeComponent === 'function'
    ? requireNativeComponent<{ tabId: string; dark: boolean; style?: object }>(
        'RureaBrowserView',
      )
    : View;
const browserNative = NativeModules?.RureaBrowser as
  BrowserNativeModule | undefined;
const EMPTY_STATE: BrowserState = { tabs: [], activeTabId: null };

function useBrowserState(active: boolean, threadId: string | null) {
  const [state, setState] = useState(EMPTY_STATE);
  useEffect(() => {
    if (!active || !browserNative) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    let previous = '';
    const refresh = async () => {
      try {
        const json = await browserNative.state(threadId);
        if (live && json !== previous) {
          setState(JSON.parse(json) as BrowserState);
          previous = json;
        }
      } finally {
        if (live) timer = setTimeout(() => void refresh().catch(() => {}), 750);
      }
    };
    void refresh().catch(() => {});
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [active, threadId]);
  return state;
}

export function BrowserTakeoverCard({
  active,
  onOpen,
  threadId = null,
}: {
  active: boolean;
  onOpen: () => void;
  threadId?: string | null;
}) {
  const tv = useTheme();
  const { colors } = tv;
  const state = useBrowserState(active, threadId);
  const tab = state.tabs.find(
    item => item.takeover === 'required' || item.takeover === 'human',
  );
  const [error, setError] = useState('');
  if (!active || !tab) return null;
  const handover = async () => {
    try {
      if (!browserNative) return;
      await browserNative.command(threadId, 'select', tab.id, null);
      await browserNative.command(threadId, 'takeover', tab.id, null);
      setError('');
      onOpen();
    } catch {
      setError('未能打开接管标签页，请重试。');
    }
  };
  return (
    <View
      style={{
        marginHorizontal: tv.layout.screenPadding,
        marginTop: tv.space.md,
        padding: tv.space.lg,
        gap: 10,
        borderRadius: tv.radius.lg + 2,
        backgroundColor: colors.surfaceElevated,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: colors.warning,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <View style={{ paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999, backgroundColor: colors.warningWash }}>
          <Text style={{ color: colors.warning, fontSize: 11, fontWeight: '700' }}>待接管</Text>
        </View>
        <Text
          accessibilityRole="header"
          style={{ flex: 1, color: colors.text, fontSize: 16, fontWeight: '700' }}
        >
          需要你接管浏览器
        </Text>
      </View>
      <Text numberOfLines={2} style={{ color: colors.textSecondary, fontSize: 13.5, lineHeight: 20 }}>
        {tab.title || '当前网页'}需要你亲自登录或验证身份。
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 13 }}>
          {error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="我来处理"
        feedback="button"
        onPress={() => void handover()}
        style={{
          alignSelf: 'flex-start',
          justifyContent: 'center',
          alignItems: 'center',
          minWidth: 44,
          minHeight: 44,
          paddingHorizontal: 18,
          borderRadius: 12,
          backgroundColor: colors.brand,
        }}
      >
        <Text style={{ color: colors.onBrand, fontWeight: '600', fontSize: 14 }}>
          我来处理
        </Text>
      </Pressable>
    </View>
  );
}

export function BrowserScreen({ active = true, threadId = null, artifactPath }: {
  active?: boolean; threadId?: string | null; artifactPath?: string;
}) {
  const tv = useTheme();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const dialog = useDialog();
  const state = useBrowserState(active, threadId);
  const [url, setUrl] = useState('');
  const openedArtifact = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !artifactPath || openedArtifact.current === artifactPath) return;
    openedArtifact.current = artifactPath;
    void localConfiguration.openHtmlOutput(artifactPath, threadId).catch(() => {
      dialog('无法预览 HTML', '请检查文件是否仍在产出列表中，以及文件大小是否超过 2 MB。');
    });
  }, [active, artifactPath, dialog, threadId]);
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const activeTab =
    state.tabs.find(tab => tab.id === state.activeTabId) ??
    state.tabs[0] ??
    null;

  useEffect(() => {
    setUrl(activeTab?.url ?? '');
  }, [activeTab?.id, activeTab?.url]);

  const command = useCallback(
    async (action: string, tabId: string | null | undefined = activeTab?.id, argument?: string) => {
      if (!browserNative) return false;
      try {
        await browserNative.command(threadId, action, tabId ?? null, argument ?? null);
        return true;
      } catch {
        dialog('浏览器操作失败', '请检查标签页或网址，然后重试。');
        return false;
      }
    },
    [activeTab?.id, dialog, threadId],
  );
  const clearSiteData = () =>
    dialog(
      '清除登录态与缓存',
      '将关闭此对话的浏览器标签页，退出其中的所有网站，并清除站点数据和缓存。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
          style: 'destructive',
          onPress: () => void command('clear_site_data'),
        },
      ],
    );
  const submitUrl = () => {
    const next = url.trim();
    if (next) void command('open', activeTab?.localArtifact ? null : activeTab?.id, next);
  };
  const takeover = activeTab?.takeover;
  return (
    <View
      style={[
        styles.root,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}
    >
      <View style={styles.topCapsuleBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回上一页"
          feedback="icon"
          onPress={nav.pop}
          style={styles.backButton}
        >
          <Text style={styles.backIcon}>‹</Text>
        </Pressable>
        <View style={styles.addressCapsule}>
          <Text
            accessibilityLabel="当前页面标题"
            numberOfLines={1}
            style={styles.title}
          >
            {activeTab?.title ?? '内置浏览器'}
          </Text>
          <ThemedTextInput
            accessibilityLabel="网址"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            onSubmitEditing={submitUrl}
            returnKeyType="go"
            value={url}
            onChangeText={setUrl}
            placeholder="输入网址或搜索"
            placeholderTextColor={tv.colors.textTertiary}
            style={styles.addressField}
          />
          <Text
            accessibilityLabel="当前页面地址"
            numberOfLines={1}
            style={styles.srUrl}
          >
            {activeTab?.localArtifact ? '本地 HTML' : activeTab?.url || '尚未打开页面'}
          </Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开网址"
          feedback="button"
          onPress={submitUrl}
          style={styles.openButton}
        >
          <Text style={styles.openButtonText}>前往</Text>
        </Pressable>
      </View>

      <View style={styles.progressTrack} accessibilityLabel="页面加载进度">
        <View
          style={[
            styles.progress,
            {
              width: (Math.max(0, Math.min(100, activeTab?.progress ?? 0)) +
                '%') as DimensionValue,
            },
          ]}
        />
      </View>

      {takeover ? (
        <View style={styles.takeoverBar} accessibilityRole="alert">
          <View style={styles.takeoverCopy}>
            <View style={styles.takeoverBadgeRow}>
              <View style={styles.takeoverDot} />
              <Text style={styles.takeoverTitle}>需要你接管浏览器</Text>
            </View>
            <Text style={styles.takeoverHint}>
              请在前台完成登录、验证码或人机校验。
            </Text>
          </View>
          {takeover === 'required' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="我来处理"
              feedback="button"
              onPress={() => void command('takeover')}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>我来处理</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="处理好了，交还 Rurea"
              feedback="button"
              onPress={() =>
                void command('handback').then(done => {
                  if (done) nav.pop();
                })
              }
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>处理好了，交还 Rurea</Text>
            </Pressable>
          )}
        </View>
      ) : null}

      <View style={styles.tabRow}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabs}
        >
          {state.tabs.map(tab => {
            const activeItem = tab.id === activeTab?.id;
            return (
              <View
                key={tab.id}
                style={[styles.tab, activeItem && styles.tabActive]}
              >
                <Pressable
                  accessibilityRole="tab"
                  accessibilityState={{ selected: activeItem }}
                  feedback="button"
                  onPress={() => void command('select', tab.id)}
                  style={styles.tabButton}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      styles.tabText,
                      activeItem && styles.tabTextActive,
                    ]}
                  >
                    {tab.title || '新标签页'}
                  </Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  feedback="icon"
                  style={styles.tabCloseBtn}
                  onPress={() => void command('close', tab.id)}
                  accessibilityLabel={'关闭 ' + (tab.title || '标签页')}
                >
                  <Text style={styles.tabClose}>×</Text>
                </Pressable>
              </View>
            );
          })}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建标签页"
            feedback="icon"
            onPress={() => void command('new_tab')}
            style={styles.newTab}
          >
            <Text style={styles.newTabIcon}>＋</Text>
          </Pressable>
        </ScrollView>
      </View>

      {activeTab ? (
        browserNative ? (
          <NativeBrowserView key={activeTab.id} tabId={activeTab.id} dark={tv.isDark} style={styles.webView} />
        ) : (
          <View style={styles.unavailable}>
            <Text style={styles.unavailableText}>浏览器内核正在启动</Text>
          </View>
        )
      ) : (
        <View style={styles.empty}>
          <View style={styles.emptyBadge}>
            <Text style={styles.emptyGlyph}>◎</Text>
          </View>
          <Text style={styles.emptyTitle}>内置后台浏览器</Text>
          <Text style={styles.emptyHint}>
            从工具抽屉打开网页，登录状态会安全保存在设备上，需要验证时可随时一键接管。
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建标签页"
            feedback="button"
            onPress={() => void command('new_tab')}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>新建标签页</Text>
          </Pressable>
        </View>
      )}

      <View style={styles.bottomBar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="后退"
          feedback="icon"
          disabled={!activeTab?.canGoBack}
          onPress={() => void command('back')}
          style={styles.navIconButton}
        >
          <Text style={[styles.icon, styles.navArrow, !activeTab?.canGoBack && styles.disabled]}>
            ‹
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="前进"
          feedback="icon"
          disabled={!activeTab?.canGoForward}
          onPress={() => void command('forward')}
          style={styles.navIconButton}
        >
          <Text
            style={[styles.icon, styles.navArrow, !activeTab?.canGoForward && styles.disabled]}
          >
            ›
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新"
          feedback="icon"
          onPress={() => void command('reload')}
          style={styles.navIconButton}
        >
          <Text style={styles.icon}>↻</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="清除登录态与缓存"
          feedback="icon"
          onPress={clearSiteData}
          style={styles.clearButton}
        >
          <Text style={styles.clearIcon}>清理</Text>
        </Pressable>
      </View>
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors: C, space: S, radius: R, type: T } = tv;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    topCapsuleBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: S.sm,
      paddingHorizontal: S.md,
      paddingVertical: S.sm,
      backgroundColor: C.bg,
    },
    backButton: {
      width: 44,
      height: 44,
      borderRadius: R.pill,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    backIcon: { color: C.brand, fontSize: 28, marginTop: -3 },
    addressCapsule: {
      flex: 1,
      minWidth: 0,
      minHeight: 46,
      paddingHorizontal: 14,
      paddingVertical: 5,
      borderRadius: R.lg,
      backgroundColor: C.surfaceElevated,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: C.borderStrong,
      justifyContent: 'center',
    },
    title: { color: C.text, fontSize: T.xs, fontWeight: '600' },
    addressField: {
      padding: 0,
      marginTop: 1,
      color: C.textSecondary,
      fontSize: T.xs,
      minHeight: 20,
    },
    srUrl: { height: 0, width: 0, opacity: 0 },
    openButton: {
      minHeight: 44,
      minWidth: 56,
      paddingHorizontal: 14,
      borderRadius: R.pill,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.brandWash,
    },
    openButtonText: { color: C.brand, fontSize: T.sm, fontWeight: '600' },
    progressTrack: { height: 2.5, backgroundColor: C.fillControl },
    progress: { height: 2.5, borderRadius: 2, backgroundColor: C.brand },
    takeoverBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: S.md,
      paddingHorizontal: S.lg,
      paddingVertical: S.md,
      backgroundColor: C.warningWash,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.warning,
    },
    takeoverCopy: { flex: 1, gap: 3 },
    takeoverBadgeRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    takeoverDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: C.warning },
    takeoverTitle: { color: C.warning, fontWeight: '700', fontSize: T.sm + 0.5 },
    takeoverHint: { color: C.textSecondary, fontSize: T.xs, lineHeight: 17 },
    primaryButton: {
      minHeight: 44,
      paddingHorizontal: 16,
      borderRadius: R.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.brand,
    },
    primaryButtonText: { color: C.onBrand, fontWeight: '600', fontSize: T.sm },
    tabRow: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
      backgroundColor: C.bgRaised,
    },
    tabs: {
      paddingHorizontal: S.md,
      paddingVertical: 6,
      gap: 6,
      alignItems: 'center',
    },
    tab: {
      flexDirection: 'row',
      alignItems: 'center',
      maxWidth: 200,
      minHeight: 44,
      paddingLeft: 12,
      paddingRight: 2,
      borderRadius: R.pill,
      backgroundColor: C.fillControl,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: 'transparent',
    },
    tabActive: {
      backgroundColor: C.brandWash,
      borderColor: C.accentDim,
    },
    tabButton: {
      minHeight: 44,
      minWidth: 44,
      flexShrink: 1,
      justifyContent: 'center',
    },
    tabText: { flexShrink: 1, color: C.textSecondary, fontSize: T.xs + 0.5, fontWeight: '500' },
    tabTextActive: { color: C.brand, fontWeight: '600' },
    tabCloseBtn: {
      width: 36,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    tabClose: {
      color: C.textTertiary,
      fontSize: 16,
      fontWeight: '600',
    },
    newTab: {
      width: 44,
      height: 44,
      borderRadius: R.pill,
      backgroundColor: C.fillControl,
      alignItems: 'center',
      justifyContent: 'center',
    },
    newTabIcon: { color: C.brand, fontSize: 18, fontWeight: '600' },
    webView: { flex: 1, backgroundColor: C.surfaceElevated },
    unavailable: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: S.xl,
    },
    unavailableText: { color: C.textSecondary, fontSize: T.base },
    empty: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: S.md,
      padding: S.xl + 4,
    },
    emptyBadge: {
      width: 56,
      height: 56,
      borderRadius: R.lg + 2,
      backgroundColor: C.brandWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    emptyGlyph: { color: C.brand, fontSize: 26 },
    emptyTitle: { ...typography.heading, color: C.text, textAlign: 'center' },
    emptyHint: {
      color: C.textSecondary,
      fontSize: T.sm,
      lineHeight: 22,
      textAlign: 'center',
      maxWidth: 310,
    },
    bottomBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-around',
      paddingHorizontal: S.lg,
      paddingVertical: 6,
      backgroundColor: C.bgRaised,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: C.border,
    },
    navIconButton: {
      minWidth: 48,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: R.pill,
    },
    // 后退/前进在空态下同为禁用态：用字重与明度一起降级，避免「‹ ›」被读成一对括号。
    icon: { color: C.text, fontSize: 24, lineHeight: 28, textAlign: 'center' },
    navArrow: { fontSize: 26, marginTop: -2 },
    clearButton: {
      minWidth: 52,
      minHeight: 44,
      paddingHorizontal: 12,
      borderRadius: R.pill,
      backgroundColor: C.dangerWash,
      alignItems: 'center',
      justifyContent: 'center',
    },
    clearIcon: { color: C.danger, fontSize: T.xs, fontWeight: '600', textAlign: 'center' },
    disabled: { color: C.textFaint, opacity: 0.42 },
  });
}

export default BrowserScreen;
