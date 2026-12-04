import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  NativeModules,
  Pressable,
  requireNativeComponent,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type DimensionValue,
} from 'react-native';
import { useTheme } from '../design/theme';
import { useDialog } from '../components/RureaDialog';
import { ThemedTextInput } from '../components/ThemedTextInput';
import { useNav } from '../nav/NavHost';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

type BrowserTab = {
  id: string;
  url: string;
  title: string;
  progress: number;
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
  const { colors } = useTheme();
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
        padding: 12,
        gap: 8,
        borderRadius: 12,
        backgroundColor: colors.warningWash,
      }}
    >
      <Text
        accessibilityRole="header"
        style={{ color: colors.text, fontSize: 17, fontWeight: '600' }}
      >
        需要你接管浏览器
      </Text>
      <Text numberOfLines={2} style={{ color: colors.textSecondary }}>
        {tab.title || '当前网页'}需要你亲自登录或验证身份。
      </Text>
      {error ? (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          {error}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="我来处理"
        onPress={() => void handover()}
        style={{
          alignSelf: 'flex-start',
          justifyContent: 'center',
          minWidth: 44,
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 10,
          backgroundColor: colors.brand,
        }}
      >
        <Text style={{ color: colors.onBrand, fontWeight: '600' }}>
          我来处理
        </Text>
      </Pressable>
    </View>
  );
}

export function BrowserScreen({ active = true, threadId = null }: { active?: boolean; threadId?: string | null }) {
  const tv = useTheme();
  const nav = useNav();
  const insets = useSafeAreaInsets();
  const dialog = useDialog();
  const state = useBrowserState(active, threadId);
  const [url, setUrl] = useState('');
  const styles = useMemo(() => makeStyles(tv), [tv]);
  const activeTab =
    state.tabs.find(tab => tab.id === state.activeTabId) ??
    state.tabs[0] ??
    null;

  useEffect(() => {
    setUrl(activeTab?.url ?? '');
  }, [activeTab?.id, activeTab?.url]);

  const command = useCallback(
    async (action: string, tabId = activeTab?.id, argument?: string) => {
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
    if (next) void command('open', activeTab?.id, next);
  };
  const takeover = activeTab?.takeover;
  return (
    <View
      style={[
        styles.root,
        { paddingTop: insets.top, paddingBottom: insets.bottom },
      ]}
    >
      <View style={styles.toolbar}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="返回上一页"
          onPress={nav.pop}
          style={styles.iconButton}
        >
          <Text style={styles.openButtonText}>返回</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="后退"
          disabled={!activeTab?.canGoBack}
          onPress={() => void command('back')}
          style={styles.iconButton}
        >
          <Text style={[styles.icon, !activeTab?.canGoBack && styles.disabled]}>
            ‹
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="前进"
          disabled={!activeTab?.canGoForward}
          onPress={() => void command('forward')}
          style={styles.iconButton}
        >
          <Text
            style={[styles.icon, !activeTab?.canGoForward && styles.disabled]}
          >
            ›
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="刷新"
          onPress={() => void command('reload')}
          style={styles.iconButton}
        >
          <Text style={styles.icon}>↻</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="清除登录态与缓存"
          onPress={clearSiteData}
          style={styles.iconButton}
        >
          <Text style={styles.icon}>⌫</Text>
        </Pressable>
      </View>
      <View style={styles.addressRow}>
        <Text
          accessibilityLabel="当前页面标题"
          numberOfLines={1}
          style={styles.title}
        >
          {activeTab?.title ?? '内置浏览器'}
        </Text>
        <Text
          accessibilityLabel="当前页面地址"
          numberOfLines={1}
          style={styles.url}
        >
          {activeTab?.url ?? '尚未打开页面'}
        </Text>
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
            <Text style={styles.takeoverTitle}>需要你接管浏览器</Text>
            <Text style={styles.takeoverHint}>
              请在前台完成登录、验证码或人机校验。
            </Text>
          </View>
          {takeover === 'required' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="我来处理"
              onPress={() => void command('takeover')}
              style={styles.primaryButton}
            >
              <Text style={styles.primaryButtonText}>我来处理</Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="处理好了，交还 Rurea"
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
          {state.tabs.map(tab => (
            <View
              key={tab.id}
              style={[styles.tab, tab.id === activeTab?.id && styles.tabActive]}
            >
              <Pressable
                accessibilityRole="tab"
                accessibilityState={{ selected: tab.id === activeTab?.id }}
                onPress={() => void command('select', tab.id)}
                style={styles.tabButton}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    styles.tabText,
                    tab.id === activeTab?.id && styles.tabTextActive,
                  ]}
                >
                  {tab.title || '新标签页'}
                </Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                style={styles.iconButton}
                onPress={() => void command('close', tab.id)}
                accessibilityLabel={'关闭 ' + (tab.title || '标签页')}
              >
                <Text style={styles.tabClose}>×</Text>
              </Pressable>
            </View>
          ))}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建标签页"
            onPress={() => void command('new_tab')}
            style={styles.newTab}
          >
            <Text style={styles.icon}>＋</Text>
          </Pressable>
        </ScrollView>
      </View>
      <View style={styles.addressInputRow}>
        <ThemedTextInput
          accessibilityLabel="网址"
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          onSubmitEditing={submitUrl}
          returnKeyType="go"
          value={url}
          onChangeText={setUrl}
          placeholder="输入网址"
          placeholderTextColor={tv.colors.textTertiary}
          style={styles.addressField}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开网址"
          onPress={submitUrl}
          style={styles.openButton}
        >
          <Text style={styles.openButtonText}>打开</Text>
        </Pressable>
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
          <Text style={styles.emptyTitle}>内置后台浏览器</Text>
          <Text style={styles.emptyHint}>
            从工具抽屉打开网页，登录状态会安全保存在设备上。
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建标签页"
            onPress={() => void command('new_tab')}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>新建标签页</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

function makeStyles(tv: ReturnType<typeof useTheme>) {
  const { colors: C, space: S, radius: R, type: T } = tv;
  return StyleSheet.create({
    root: { flex: 1, backgroundColor: C.bg },
    toolbar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: S.xs,
      paddingHorizontal: S.md,
      minHeight: 48,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    iconButton: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: R.sm,
    },
    icon: { color: C.text, fontSize: 24, lineHeight: 28, textAlign: 'center' },
    disabled: { color: C.textFaint, opacity: 0.55 },
    addressRow: { paddingHorizontal: S.lg, paddingTop: S.sm, gap: 3 },
    title: { color: C.text, fontSize: T.base, fontWeight: '600' },
    url: { color: C.textTertiary, fontSize: T.xs },
    progressTrack: { height: 2, backgroundColor: C.fillControl },
    progress: { height: 2, backgroundColor: C.brand },
    takeoverBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: S.md,
      padding: S.md,
      backgroundColor: C.warningWash,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.warning,
    },
    takeoverCopy: { flex: 1, gap: 2 },
    takeoverTitle: { color: C.warning, fontWeight: '700', fontSize: T.base },
    takeoverHint: { color: C.textSecondary, fontSize: T.xs, lineHeight: 16 },
    primaryButton: {
      minHeight: 44,
      paddingHorizontal: S.md,
      borderRadius: R.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.brand,
    },
    primaryButtonText: { color: C.onBrand, fontWeight: '700', fontSize: T.sm },
    tabRow: {
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    tabs: {
      paddingHorizontal: S.md,
      paddingVertical: S.xs,
      gap: S.xs,
      alignItems: 'center',
    },
    tab: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: S.sm,
      maxWidth: 190,
      minHeight: 44,
      paddingHorizontal: S.md,
      borderRadius: R.md,
      backgroundColor: C.fillControl,
    },
    tabActive: { backgroundColor: C.brandWash },
    tabButton: {
      minHeight: 44,
      minWidth: 44,
      flexShrink: 1,
      justifyContent: 'center',
    },
    tabText: { flexShrink: 1, color: C.textSecondary, fontSize: T.sm },
    tabTextActive: { color: C.brand, fontWeight: '600' },
    tabClose: {
      color: C.textTertiary,
      fontSize: T.lg,
      paddingHorizontal: S.xs,
    },
    newTab: {
      minWidth: 44,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
    },
    addressInputRow: {
      flexDirection: 'row',
      gap: S.sm,
      padding: S.md,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: C.border,
    },
    addressField: {
      flex: 1,
      minHeight: 44,
      paddingHorizontal: S.md,
      borderRadius: R.md,
      backgroundColor: C.fillControl,
      color: C.text,
      fontSize: T.sm,
    },
    openButton: {
      minHeight: 44,
      minWidth: 64,
      paddingHorizontal: S.md,
      borderRadius: R.md,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: C.brandWash,
    },
    openButtonText: { color: C.brand, fontSize: T.sm, fontWeight: '700' },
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
      padding: S.xl,
    },
    emptyTitle: { color: C.text, fontSize: T.xl, fontWeight: '700' },
    emptyHint: {
      color: C.textSecondary,
      fontSize: T.base,
      lineHeight: 23,
      textAlign: 'center',
      maxWidth: 320,
    },
  });
}

export default BrowserScreen;
