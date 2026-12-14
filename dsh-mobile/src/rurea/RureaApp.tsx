/**
 * Rurea agent-first shell (A2 decoupling).
 *
 * The phone agent is the primary surface; the legacy dsh client lives behind a
 * single entry (AgentSettings → "dsh 客户端", showDshEntry). This shell hosts the
 * Agent* screens with ONLY theme + motion + navigation + the OutpostAgent bridge
 * — no DshConnection / Store / pairing / credential machinery. The Agent* screens
 * are useApp()-free (verified), and the native agent core talks to cloud models
 * directly, so the agent runs fully independent of the dsh gateway.
 *
 * Both index.js and index.rurea.js register this shell.
 */
import 'react-native-gesture-handler';
import React, { useCallback, useEffect, useState } from 'react';
import { StatusBar } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { ThemeProvider, useTheme } from '../design/theme';
import { DialogProvider } from '../components/RureaDialog';
import { MotionProvider } from '../design/motion';
import { themeLabels, type ThemeMode } from '../design/tokens';
import { localConfiguration } from '../core/localConfiguration';
import { hydrateBrand } from '../core/brand';
import { agentClient } from '../core/agent';
import { resolveSplashStatusBar } from '../core/brandSplash';
import { NavHost, type Screen } from '../nav/NavHost';
import { RureaSplashOverlay } from './RureaSplashOverlay';
import { CallBanner } from './CallBanner';
import type { WorkspaceTab } from '../screens/AgentWorkspaceScreen';
import { DocumentViewerHost } from '../components/DocumentViewerHost';
import { AgentButlerScreen } from '../screens/AgentButlerScreen';
import { settingsPage } from '../core/settingsHealth';

const THEME_KEY = 'rurea_theme_v1';

function readThemeMode(raw: string | null): ThemeMode {
  return raw && raw in themeLabels ? (raw as ThemeMode) : 'warm';
}

function ThemeHydrator({ onReady }: { onReady: () => void }) {
  const { setMode } = useTheme();
  useEffect(() => {
    let cancelled = false;
    // Brand identity and the appearance mode are independent; both must land
    // before the splash dismisses so the first frame is already on-brand.
    Promise.all([
      hydrateBrand().catch(() => {}),
      AsyncStorage.getItem(THEME_KEY)
        .then((v) => {
          if (!cancelled && v && v in themeLabels) {
            return setMode(readThemeMode(v));
          }
        })
        .then(() => { if (!cancelled) return localConfiguration.applyAppearance(setMode); }),
    ])
      .catch(() => {})
      .finally(() => {
        if (!cancelled) onReady();
      });
    return () => {
      cancelled = true;
    };
  }, [onReady, setMode]);
  return null;
}

function renderScreen(screen: Screen, active: boolean) {
  switch (screen.name) {
    case 'SpeechSettings': {
      const {SpeechSettingsScreen} = require('./SpeechSettingsScreen') as typeof import('./SpeechSettingsScreen');
      return <SpeechSettingsScreen active={active} />;
    }
    case 'VoiceCall': {
      const {VoiceCallScreen} = require('./VoiceCallScreen') as typeof import('./VoiceCallScreen');
      return <VoiceCallScreen focused={active} />;
    }
    case 'AgentSettings': {
      const {AgentSettingsScreen} = require('../screens/AgentSettingsScreen') as typeof import('../screens/AgentSettingsScreen');
      // showDshEntry: the single legacy-dsh entry, only in the Rurea context.
      return <AgentSettingsScreen showDshEntry page={settingsPage(screen.params?.page)} active={active} />;
    }
    case 'AgentMemory': {
      const {AgentMemoryScreen} = require('../screens/AgentMemoryScreen') as typeof import('../screens/AgentMemoryScreen');
      return <AgentMemoryScreen active={active} />;
    }
    case 'PeopleContext': {
      const {PeopleContextScreen} = require('../screens/PeopleContextScreen') as typeof import('../screens/PeopleContextScreen');
      return <PeopleContextScreen active={active} />;
    }
    case 'AgentPlaybooks': {
      const { AgentPlaybooksScreen } = require('../screens/AgentPlaybooksScreen') as typeof import('../screens/AgentPlaybooksScreen');
      return <AgentPlaybooksScreen active={active} />;
    }
    case 'QuickPass': {
      const { QuickPassScreen } = require('../screens/QuickPassScreen') as typeof import('../screens/QuickPassScreen');
      return <QuickPassScreen active={active} />;
    }
    case 'AgentHistory': {
      const {AgentHistoryScreen} = require('../screens/AgentHistoryScreen') as typeof import('../screens/AgentHistoryScreen');
      return <AgentHistoryScreen active={active} />;
    }
    case 'McpCallLog': {
      const { McpCallLogScreen } = require('../screens/McpCallLogScreen') as typeof import('../screens/McpCallLogScreen');
      return <McpCallLogScreen active={active} />;
    }
    case 'AgentNodes': {
      const {AgentNodesScreen} = require('../screens/AgentNodesScreen') as typeof import('../screens/AgentNodesScreen');
      return <AgentNodesScreen active={active} />;
    }
    case 'AgentSandbox': {
      const { AgentSandboxScreen } = require('../screens/AgentSandboxScreen') as typeof import('../screens/AgentSandboxScreen');
      return <AgentSandboxScreen active={active} />;
    }
    case 'MiniApps':
    case 'MiniAppRunner': {
      const {MiniAppsScreen, MiniAppRunner} = require('../screens/MiniAppsScreen') as typeof import('../screens/MiniAppsScreen');
      return screen.name === 'MiniApps' ? <MiniAppsScreen active={active} /> :
        <MiniAppRunner id={String(screen.params?.id)} title={String(screen.params?.title ?? '小工具')} />;
    }
    case 'AgentWorkspace': {
      const {AgentWorkspaceScreen} = require('../screens/AgentWorkspaceScreen') as typeof import('../screens/AgentWorkspaceScreen');
      return (
        <AgentWorkspaceScreen
          active={active}
          initialTab={(screen.params?.initialTab as WorkspaceTab | undefined) ?? 'files'}
          manageAllSkills={screen.params?.manageAllSkills !== false}
        />
      );
    }
    case 'BackgroundDisplay': {
      const {BackgroundDisplayScreen} = require('../screens/BackgroundDisplayScreen') as typeof import('../screens/BackgroundDisplayScreen');
      return (
        <BackgroundDisplayScreen
          diagnostics={screen.params?.diagnostics === true}
          initialFullscreen={screen.params?.initialFullscreen === true}
        />
      );
    }
    case 'Browser': {
      const {BrowserScreen} = require('../screens/BrowserScreen') as typeof import('../screens/BrowserScreen');
      return <BrowserScreen active={active} threadId={screen.params?.threadId as string | undefined} />;
    }
    case 'AgentDemo': {
      const {AgentDemoScreen} = require('../screens/AgentDemoScreen') as typeof import('../screens/AgentDemoScreen');
      return <AgentDemoScreen active={active} />;
    }
    case 'DshClient': {
      // Evaluate the legacy client on first entry. Metro caches the loaded module.
      const { default: DshApp } = require('../App') as typeof import('../App');
      return <DshApp />;
    }
    default:
      return <AgentButlerScreen active={active} voiceCalls />;
  }
}

function ThemedStatusBar({ splashActive }: { splashActive: boolean }) {
  const tv = useTheme();
  const statusBar = resolveSplashStatusBar({
    splashActive,
    brand: tv.brand,
    isDark: tv.isDark,
    themeBg: tv.colors.bg,
  });
  useEffect(() => {
    void agentClient.setOverlayTheme(tv.resolvedMode).catch(() => {});
  }, [tv.resolvedMode, tv.brand]);
  return (
    <StatusBar
      barStyle={statusBar.barStyle}
      backgroundColor={statusBar.backgroundColor}
    />
  );
}

export default function RureaApp() {
  const [showSplash, setShowSplash] = useState(true);
  const [themeHydrated, setThemeHydrated] = useState(false);
  const handleHydrated = useCallback(() => setThemeHydrated(true), []);
  const handleSplashFinished = useCallback(() => setShowSplash(false), []);
  const onThemeChange = useCallback((m: ThemeMode) => {
    return AsyncStorage.setItem(THEME_KEY, m);
  }, []);
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider initial="warm" onChange={onThemeChange}>
          <MotionProvider>
            <DialogProvider>
              <ThemeHydrator onReady={handleHydrated} />
              <ThemedStatusBar splashActive={showSplash} />
              <NavHost initial={{ name: 'AgentButler' }} render={renderScreen} rootIsList={false} header={<CallBanner />} />
              {/* R26.3：悬浮光晕文档查看器 + 跨对话共用小书架的唯一宿主 */}
              <DocumentViewerHost />
              {showSplash ? (
                <RureaSplashOverlay ready={themeHydrated} onFinished={handleSplashFinished} />
              ) : null}
            </DialogProvider>
          </MotionProvider>
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
