/**
 * Rurea 模型与设置中心（Wave 3 模块化薄壳）：
 * - 首页精简至 12 行高频日常项，零子页重复入口；
 * - 模型/搜索页与各二级子页独立拆分到 `AgentSettingsModelPage` / `AgentSettingsSubpages`；
 * - 模型配置与连接状态通过 `agentStore` 单源同步。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppState,
  BackHandler,
  Keyboard,
  Platform,
  ScrollView,
  Text,
  View,
} from 'react-native';

import { Header } from '../components/Header';
import { LocalConfigurationPanel } from '../components/LocalConfigurationPanel';
import { PhoneDataPermissions } from '../components/PhoneDataPermissions';
import { useDialog } from '../components/RureaDialog';
import {
  SettingsCard,
  SettingsFocusContext,
  SettingsGroupTitle,
  SettingsRow,
  SettingsSearchField,
  SettingsSearchResultRow,
  SettingsStatusCard,
} from '../components/SettingsRows';
import { ToolPackPanel } from '../components/ToolPackPanel';
import {
  agentClient,
  supportsFloatingCapsule,
  type AgentApprovalMode,
  type AgentProtocol,
  type PhoneCapabilities,
} from '../core/agent';
import {
  requestOrOpenNotificationPermission,
  subscribeLivePhoneCapabilities,
} from '../core/agentCapabilities';
import { APPROVAL_MODE_OPTIONS, type HealthItemAction } from '../core/agentR4';
import { startAgentScreenPoll } from '../core/agentScreenRefresh';
import {
  setModelProfilesLocal,
  setModelSettingsLocal,
} from '../core/agentStore';
import { localConfiguration } from '../core/localConfiguration';
import { sandboxClient } from '../core/sandbox';
import { DANGEROUS_SWITCHES, dangerSwitchNeedsConfirm } from '../core/settingsDanger';
import {
  FOCUS_KEYS,
  FocusTargetHost,
  type FocusKey,
  type FocusTarget,
} from '../core/settingsFocus';
import type { SettingsPage } from '../core/settingsHealth';
import {
  HOME_ABOUT_ROW,
  HOME_GROUPS,
  HOME_MASTER_SWITCH,
  homeRowsOf,
  type HomeRowDef,
  type HomeRowState,
} from '../core/settingsHome';
import {
  settingsPageId,
  settingsPageTitle,
  settingsParent,
  settingsRequirementMet,
  settingsResolveVisiblePage,
  type SettingsPageId,
  type SettingsRequirement,
} from '../core/settingsPages';
import {
  backgroundDisplayIssue,
  buildPreconditions,
  statusCardProblem,
  type BackgroundIssue,
} from '../core/settingsPreflight';
import {
  availableSearchEntries,
  resolveSearchItems,
  searchSettings,
} from '../core/settingsSearch';
import { settingsText } from '../core/settingsStrings';
import { useDisplayName } from '../core/useBrand';
import { APP_VERSION as APP_VERSION_FROM_CORE } from '../core/version';
import { useTheme } from '../design/theme';
import { useNav } from '../nav/NavHost';
import { SettingsPageNavigator } from '../nav/SettingsPageNavigator';
import {
  AgentSettingsModelPage,
  type SettingsInitialModelBundle,
  type SettingsModelSummary,
} from './AgentSettingsModelPage';
import { makeSettingsStyles } from './AgentSettingsStyles';
import {
  SettingsAboutPage,
  SettingsAccessPage,
  SettingsAdvancedPage,
  SettingsAppearancePage,
  SettingsPersonaPage,
  SettingsPhonePage,
  SettingsSafetyPage,
} from './AgentSettingsSubpages';

const APP_VERSION: string = APP_VERSION_FROM_CORE;

export function AgentSettingsScreen({
  page,
  active = true,
  onModelVerified,
}: {
  page?: SettingsPage;
  active?: boolean;
  onModelVerified?: () => void;
}) {
  const showDialog = useDialog();
  const tv = useTheme();
  const nav = useNav();
  const displayName = useDisplayName();
  const styles = useMemo(() => makeSettingsStyles(tv), [tv]);

  // 设置内部的多层页面在这里走，不进导航栈：顶栏返回和系统返回键共用同一张 parent 表。
  const [currentPage, setPage] = useState<SettingsPageId>(settingsPageId(page) ?? 'home');
  const requestedPage = useRef(currentPage);
  const setCurrentPage = useCallback((target: SettingsPageId) => {
    requestedPage.current = target;
    setPage(target);
  }, []);

  const [searchQuery, setSearchQuery] = useState('');
  const focusHost = useRef(new FocusTargetHost()).current;
  const [focusRequest, setFocusRequest] = useState<FocusTarget | null>(null);
  const [paused, setPaused] = useState<boolean | null>(null);
  const [pauseBusy, setPauseBusy] = useState(false);

  const [initialModelBundle, setInitialModelBundle] = useState<SettingsInitialModelBundle | null>(null);
  const bundleRevision = useRef(0);
  const [modelReady, setModelReady] = useState<boolean | null>(null);
  const [modelSummary, setModelSummary] = useState<SettingsModelSummary>({
    ready: false,
    model: '',
    profileName: '默认方案',
    protocol: 'OPENAI_COMPAT',
  });

  const [approvalMode, setApprovalMode] = useState<AgentApprovalMode>('balanced');
  const [allowWeChatFileTransfer, setAllowWeChatFileTransfer] = useState(false);
  const [savingWeChatPermission, setSavingWeChatPermission] = useState(false);

  const [phone, setPhone] = useState<PhoneCapabilities | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [backgroundIssue, setBackgroundIssue] = useState<BackgroundIssue | null | undefined>(undefined);
  const [defaultAssistant, setDefaultAssistant] = useState<boolean | null>(null);
  const [sandboxSummary, setSandboxSummary] = useState<string>('内置');
  const phoneStatusRevision = useRef(0);

  useEffect(() => {
    if (!active) return;
    const isForeground = () => AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let backgroundSequence = 0;
    const refreshBackground = async (request: number) => {
      const sequence = ++backgroundSequence;
      const latest = () => request === phoneStatusRevision.current && sequence === backgroundSequence;
      try {
        const status = await agentClient.backgroundStatus();
        if (latest()) setBackgroundIssue(backgroundDisplayIssue(status));
      } catch {
        if (latest()) setBackgroundIssue(undefined);
      }
    };
    let stopPoll: (() => void) | undefined;
    const refresh = () => {
      if (!isForeground()) return;
      const request = ++phoneStatusRevision.current;
      const latest = () => request === phoneStatusRevision.current;
      void agentClient.isDefaultAssistant()
        .then((value) => { if (latest()) setDefaultAssistant(value); })
        .catch(() => { if (latest()) setDefaultAssistant(null); });
      if (currentPage !== 'home') return;
      stopPoll?.();
      void refreshBackground(request);
      stopPoll = startAgentScreenPoll(() => refreshBackground(request), 5_000, isForeground);
      void sandboxClient.status().then((status) => {
        if (!latest()) return;
        setSandboxSummary(status.installed ? (status.executionAvailable === false ? '已停用' : '已就绪') : '未安装');
      }).catch(() => undefined);
      void localConfiguration.paused().then((value) => { if (latest()) setPaused(value); }).catch(() => undefined);
    };
    refresh();
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
      else {
        phoneStatusRevision.current += 1;
        stopPoll?.();
      }
    });
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', refresh) : undefined;
    return () => {
      phoneStatusRevision.current += 1;
      stopPoll?.();
      appState.remove();
      focus?.remove();
    };
  }, [active, currentPage]);

  const load = useCallback(async () => {
    try {
      const [settings, profiles, searchCfg, stepCfg] = await Promise.all([
        agentClient.getModelSettings(),
        agentClient.listModelProfiles().catch(() => null),
        agentClient.getWebSearchSettings().catch(() => null),
        typeof agentClient.getAgentStepSettings === 'function'
          ? agentClient.getAgentStepSettings().catch(() => null)
          : Promise.resolve(null),
      ]);
      setModelSettingsLocal(settings);
      if (profiles) setModelProfilesLocal(profiles);
      const ready = settings.hasKey && Boolean(settings.model.trim());
      setModelReady(ready);
      setAllowWeChatFileTransfer(settings.allowWeChatFileTransfer === true);
      const activeProfile =
        profiles?.profiles.find((item) => item.id === profiles.activeProfileId) ??
        profiles?.profiles[0] ??
        null;
      setModelSummary({
        ready,
        model: activeProfile?.model ?? settings.model,
        profileName: activeProfile?.name ?? '默认方案',
        protocol: (activeProfile?.protocol ?? settings.protocol) as AgentProtocol,
        approvalMode: profiles?.approvalMode ?? settings.approvalMode,
      });
      if (profiles?.approvalMode) setApprovalMode(profiles.approvalMode);
      else if (settings.approvalMode) setApprovalMode(settings.approvalMode);

      const nextRev = ++bundleRevision.current;
      setInitialModelBundle({
        revision: nextRev,
        settings,
        profiles,
        searchCfg,
        stepCfg,
      });
    } catch {
      // Errors inside model form are surfaced when editing.
    }
  }, []);

  const loadPhone = useCallback(async () => {
    try {
      setPhone(await agentClient.getPhoneCapabilities());
      setPhoneError(null);
    } catch (failure) {
      setPhoneError(String((failure as Error)?.message ?? failure));
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    void load();
    return subscribeLivePhoneCapabilities({
      onUpdate: (cap) => {
        setPhone(cap);
        setPhoneError(null);
      },
      onError: (failure) => setPhoneError(String((failure as Error)?.message ?? failure)),
    });
  }, [load, active]);

  const chooseApprovalMode = useCallback(
    async (nextMode: AgentApprovalMode) => {
      const previousMode = approvalMode;
      setApprovalMode(nextMode);
      try {
        const next = await agentClient.setApprovalMode(nextMode);
        setModelProfilesLocal(next);
        setApprovalMode(next.approvalMode);
      } catch (failure) {
        setApprovalMode(previousMode);
        showDialog('审批策略', String((failure as Error)?.message ?? failure));
      }
    },
    [approvalMode, showDialog],
  );

  const toggleWeChatFileTransfer = useCallback(
    async (allowed: boolean) => {
      setSavingWeChatPermission(true);
      try {
        setAllowWeChatFileTransfer(await agentClient.setWeChatFileTransferAllowed(allowed));
      } catch (failure) {
        showDialog('安全设置', String((failure as Error)?.message ?? failure));
      } finally {
        setSavingWeChatPermission(false);
      }
    },
    [showDialog],
  );

  const openAccessibility = useCallback(() => {
    void agentClient.openAccessibilitySettings().catch((failure) => {
      setPhoneError(String((failure as Error)?.message ?? failure));
    });
  }, []);

  const openOverlay = useCallback(() => {
    void agentClient.openOverlaySettings().catch((failure) => {
      setPhoneError(String((failure as Error)?.message ?? failure));
    });
  }, []);

  const handleHealthAction = useCallback(
    (action: HealthItemAction) => {
      switch (action) {
        case 'openAccessibility':
          openAccessibility();
          break;
        case 'openOverlay':
          openOverlay();
          break;
        case 'openNotifications':
          void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled))
            .then(() => loadPhone())
            .catch((failure) => {
              setPhoneError(String((failure as Error)?.message ?? failure));
            });
          break;
        case 'openBattery':
          void agentClient.openBatteryOptimizationSettings().catch((failure) => {
            setPhoneError(String((failure as Error)?.message ?? failure));
          });
          break;
        default:
          break;
      }
    },
    [loadPhone, openAccessibility, openOverlay, phone?.notificationsEnabled],
  );

  // ── 门控：UI 显示条件和搜索索引共用这一份能力集合 ──────────────
  const have = useMemo(() => {
    const set = new Set<SettingsRequirement>();
    set.add('speech');
    if (phone?.phoneData) set.add('phoneData');
    if (supportsFloatingCapsule()) set.add('floatingCapsule');
    return set;
  }, [phone?.phoneData]);

  const visiblePage =
    currentPage === 'phoneData' && phone === null
      ? currentPage
      : settingsResolveVisiblePage(currentPage, have);
  useEffect(() => {
    if (visiblePage !== currentPage) setCurrentPage(visiblePage);
  }, [visiblePage, currentPage, setCurrentPage]);

  const goPage = useCallback(
    (target: SettingsPageId, focus?: FocusKey) => {
      focusHost.clear();
      setFocusRequest(null);
      Keyboard.dismiss();
      setCurrentPage(target === 'phoneData' && phone === null ? target : settingsResolveVisiblePage(target, have));
      if (focus) {
        focusHost.request(focus);
        setFocusRequest(focusHost.current);
      }
    },
    [focusHost, have, phone, setCurrentPage],
  );

  const latestPage = useCallback(
    () => (requestedPage.current === currentPage ? visiblePage : requestedPage.current),
    [currentPage, visiblePage],
  );

  const back = useCallback(() => {
    if (nav.isCurrent?.() === false) return;
    const source = latestPage();
    if (source === 'home') {
      if (searchQuery.length > 0) {
        setSearchQuery('');
        Keyboard.dismiss();
      } else {
        nav.pop();
      }
      return;
    }
    Keyboard.dismiss();
    focusHost.clear();
    setFocusRequest(null);
    setCurrentPage(settingsParent(source));
  }, [focusHost, latestPage, nav, searchQuery, setCurrentPage]);

  useEffect(() => {
    if (!active) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (nav.isCurrent?.() === false || (latestPage() === 'home' && searchQuery.length === 0)) return false;
      back();
      return true;
    });
    return () => sub.remove();
  }, [active, back, latestPage, nav, searchQuery]);

  const healthFocusKeys = useMemo(
    () => ({
      accessibility: FOCUS_KEYS.ACCESSIBILITY,
      battery: FOCUS_KEYS.BATTERY,
    }),
    [],
  );

  const openRow = useCallback(
    (row: HomeRowDef) => {
      if (row.target.kind === 'page') {
        goPage(row.target.page, row.target.focus);
        return;
      }
      nav.push(row.target.screen, row.target.params);
    },
    [goPage, nav],
  );

  const togglePaused = useCallback(
    async (value: boolean) => {
      setPauseBusy(true);
      try {
        setPaused(await localConfiguration.setPaused(value));
      } catch (failure) {
        showDialog('暂停设置', String((failure as Error)?.message ?? failure));
      } finally {
        setPauseBusy(false);
      }
    },
    [showDialog],
  );

  const enableDanger = useCallback(
    (def: (typeof DANGEROUS_SWITCHES)[number] | undefined, next: boolean, apply: (value: boolean) => void) => {
      if (next && dangerSwitchNeedsConfirm(def)) {
        showDialog(settingsText('danger.confirm.title'), settingsText('danger.confirm.body'), [
          { text: settingsText('danger.confirm.cancel'), style: 'cancel' },
          { text: settingsText('danger.confirm.ok'), onPress: () => apply(true) },
        ]);
        return;
      }
      apply(next);
    },
    [showDialog],
  );

  const handleModelSummaryChange = useCallback((summary: SettingsModelSummary) => {
    setModelSummary(summary);
    setModelReady(summary.ready);
    if (summary.approvalMode) setApprovalMode(summary.approvalMode);
  }, []);

  const approvalOption = APPROVAL_MODE_OPTIONS.find((option) => option.value === approvalMode);
  const approvalBadgeLabel = approvalOption?.label.split('（')[0] ?? '均衡模式';
  const rowStates: Record<string, HomeRowState> = useMemo(
    () => ({
      model: {
        value: modelReady ? modelSummary.model : settingsText('value.unset'),
        tone: modelReady ? 'neutral' : 'warn',
      },
      phone: { attention: defaultAssistant === false },
      safety: {
        capsule: {
          label: approvalBadgeLabel,
          tone: approvalMode === 'full_access' ? 'warn' : 'neutral',
        },
      },
      about: { value: APP_VERSION },
    }),
    [approvalBadgeLabel, approvalMode, defaultAssistant, modelReady, modelSummary.model],
  );

  const searchItems = useMemo(
    () => resolveSearchItems(availableSearchEntries(have), settingsText),
    [have],
  );
  const searchHits = useMemo(() => searchSettings(searchItems, searchQuery), [searchItems, searchQuery]);

  const preconditions = useMemo(
    () =>
      buildPreconditions({
        modelReady,
        sdkInt: typeof Platform.Version === 'number' ? Platform.Version : 0,
        backgroundIssue: backgroundIssue ?? null,
        accessibility:
          phone == null
            ? null
            : !phone.accessibilityEnabled
              ? 'off'
              : phone.accessibilityConnected
                ? 'on'
                : 'enabledNotRunning',
        notificationsEnabled: phone?.notificationsEnabled ?? null,
        notificationChannelMuted: null,
        focusMayLeak: phone?.accessibilityDiagnostic === 'ui_automation_conflict',
      }),
    [backgroundIssue, modelReady, phone],
  );
  const problem = statusCardProblem(preconditions);

  const renderHomeRow = (row: HomeRowDef, first: boolean) => {
    const state = rowStates[row.key];
    const title = settingsText(row.titleKey);
    return (
      <SettingsRow
        key={row.key}
        first={first}
        icon={row.icon}
        title={title}
        trailing={row.trailing}
        value={state?.value}
        tone={state?.tone}
        capsule={state?.capsule}
        attention={state?.attention}
        accessibilityLabel={title}
        onPress={row.trailing === 'switch' ? undefined : () => openRow(row)}
      />
    );
  };

  const fixProblem = useCallback(() => {
    if (!problem) return;
    const fix = problem.fix;
    if (fix.kind === 'page') {
      goPage(fix.page, fix.focus as FocusKey | undefined);
    } else if (fix.kind === 'screen') {
      nav.push(fix.screen, fix.params);
    } else if (fix.kind === 'native') {
      if (fix.action === 'openAccessibility') openAccessibility();
      else if (fix.action === 'openBattery') void agentClient.openBatteryOptimizationSettings().catch(() => undefined);
      else void requestOrOpenNotificationPermission(Boolean(phone?.notificationsEnabled)).catch(() => undefined);
    }
  }, [goPage, nav, openAccessibility, phone?.notificationsEnabled, problem]);

  const guided = Boolean(onModelVerified);
  const renderPage = (renderedPage: SettingsPageId) => {
    if (renderedPage === 'home') {
      const searching = searchQuery.trim().length > 0;
      return (
        <SettingsPageBody
          host={focusHost}
          header={<Header title={settingsPageTitle('home')} onBack={back} showBack={nav.canGoBack || searching} />}
          contentStyle={styles.content}
        >
          <SettingsSearchField
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={settingsText('search.placeholder')}
            accessibilityLabel={settingsText('search.placeholder')}
          />
          {searching ? (
            <SettingsCard>
              {searchHits.length === 0 ? (
                <Text style={[styles.hint, { paddingHorizontal: 16, paddingVertical: 12 }]}>
                  {settingsText('search.empty')}
                </Text>
              ) : (
                searchHits.map((hit) => (
                  <SettingsSearchResultRow
                    key={hit.item.entry.id}
                    title={hit.item.title}
                    path={hit.item.path}
                    titleRanges={hit.titleRanges}
                    pathRanges={hit.pathRanges}
                    onPress={() => {
                      const destination = hit.item.entry.destination;
                      if (destination.kind === 'page') goPage(destination.page, destination.focus);
                      else {
                        Keyboard.dismiss();
                        nav.push(destination.screen, destination.params);
                      }
                    }}
                  />
                ))
              )}
            </SettingsCard>
          ) : (
            <>
              <SettingsStatusCard
                ready={problem === null}
                readyLabel={settingsText(
                  modelReady === null || phone === null || phoneError || backgroundIssue === undefined
                    ? 'status.checking'
                    : 'status.ready',
                )}
                title={problem ? settingsText(problem.titleKey) : ''}
                detail={problem ? settingsText(problem.detailKey) : ''}
                fixLabel={settingsText('status.fix')}
                onFix={problem && problem.fix.kind !== 'none' ? fixProblem : undefined}
              />
              {HOME_GROUPS.map((group) => {
                const rows = homeRowsOf(group.id).filter((row) => settingsRequirementMet(row.requires, have));
                if (rows.length === 0) return null;
                return (
                  <React.Fragment key={group.id}>
                    <SettingsGroupTitle text={settingsText(group.titleKey)} />
                    <SettingsCard>
                      {rows.map((row, index) => renderHomeRow(row, index === 0))}
                    </SettingsCard>
                  </React.Fragment>
                );
              })}
              <SettingsCard>
                <SettingsRow
                  first
                  icon={HOME_MASTER_SWITCH.icon}
                  title={settingsText(HOME_MASTER_SWITCH.titleKey)}
                  trailing="switch"
                  checked={paused === true}
                  busy={pauseBusy || paused === null}
                  onValueChange={(value) => void togglePaused(value)}
                  accessibilityLabel={settingsText(HOME_MASTER_SWITCH.titleKey)}
                />
              </SettingsCard>
              <SettingsCard>
                {renderHomeRow(HOME_ABOUT_ROW, true)}
              </SettingsCard>
            </>
          )}
        </SettingsPageBody>
      );
    }

    return (
      <SettingsPageBody
        host={focusHost}
        request={renderedPage === visiblePage && active ? focusRequest : null}
        header={!guided && <Header title={settingsPageTitle(renderedPage)} onBack={back} />}
        contentStyle={styles.content}
      >
        {renderedPage === 'packs' && <ToolPackPanel />}
        {renderedPage === 'persona' && (
          <SettingsPersonaPage
            displayName={displayName}
            styles={styles}
            onOpenMemory={() => nav.push('AgentMemory')}
            onOpenPeople={() => nav.push('PeopleContext')}
          />
        )}
        {renderedPage === 'model' && (
          <AgentSettingsModelPage
            guided={guided}
            styles={styles}
            initialBundle={initialModelBundle}
            onModelVerified={onModelVerified}
            onSummaryChange={handleModelSummaryChange}
          />
        )}
        {renderedPage === 'appearance' && <SettingsAppearancePage styles={styles} />}
        {renderedPage === 'safety' && (
          <SettingsSafetyPage
            styles={styles}
            approvalMode={approvalMode}
            allowWeChatFileTransfer={allowWeChatFileTransfer}
            savingWeChatPermission={savingWeChatPermission}
            onChooseApprovalMode={(mode) => void chooseApprovalMode(mode)}
            onToggleWeChat={(def, allowed) =>
              enableDanger(def, allowed, (value) => void toggleWeChatFileTransfer(value))
            }
            onOpenHistory={() => nav.push('AgentHistory')}
            onOpenAccess={() => goPage('access')}
          />
        )}
        {renderedPage === 'access' && (
          <SettingsAccessPage
            styles={styles}
            onOpenQuickPass={() => nav.push('QuickPass')}
            onOpenPlaybooks={() => nav.push('AgentPlaybooks')}
          />
        )}
        {renderedPage === 'phone' && (
          <SettingsPhonePage
            styles={styles}
            defaultAssistant={defaultAssistant}
            phone={phone}
            phoneError={phoneError}
            configured={modelSummary.ready}
            modelLabel={modelSummary.profileName || modelSummary.model.trim()}
            protocol={modelSummary.protocol}
            healthFocusKeys={healthFocusKeys}
            onOpenAccessibility={openAccessibility}
            onOpenBackground={() => nav.push('BackgroundDisplay')}
            onHealthAction={handleHealthAction}
            onRefreshPhone={() => void loadPhone()}
          />
        )}
        {renderedPage === 'advanced' && (
          <SettingsAdvancedPage
            styles={styles}
            configured={modelSummary.ready}
            modelName={modelSummary.model.trim()}
            appVersion={APP_VERSION}
            sandboxSummary={sandboxSummary}
            onOpenPacks={() => goPage('packs')}
            onOpenNodes={() => nav.push('AgentNodes')}
            onOpenDemo={() => nav.push('AgentDemo')}
            onOpenSandbox={() => nav.push('AgentSandbox')}
            onOpenMcpLog={() => nav.push('McpCallLog')}
            onOpenBrowser={() => nav.push('Browser')}
            onOpenDiagnostics={() => nav.push('BackgroundDisplay', { diagnostics: true })}
          />
        )}
        {renderedPage === 'data' && (
          <LocalConfigurationPanel
            showPause={false}
            focusKeys={{ files: FOCUS_KEYS.OUTPUTS, backup: FOCUS_KEYS.BACKUP }}
          />
        )}
        {renderedPage === 'phoneData' && (
          <>
            <PhoneDataPermissions status={phone?.phoneData} refresh={loadPhone} />
            {phoneError && <Text style={styles.inlineError}>{phoneError}</Text>}
          </>
        )}
        {renderedPage === 'about' && (
          <SettingsAboutPage styles={styles} appVersion={APP_VERSION} />
        )}
      </SettingsPageBody>
    );
  };

  if (guided) return <View style={styles.root}>{renderPage(visiblePage)}</View>;
  return (
    <SettingsPageNavigator
      page={visiblePage}
      active={active}
      acceptsInput={() => requestedPage.current === currentPage}
    >
      {renderPage}
    </SettingsPageNavigator>
  );
}

function SettingsPageBody({
  host,
  request = null,
  header,
  contentStyle,
  children,
}: {
  host: FocusTargetHost;
  request?: FocusTarget | null;
  header: React.ReactNode;
  contentStyle: object;
  children: React.ReactNode;
}) {
  const scrollRef = useRef<ScrollView | null>(null);
  const contentRef = useRef<View>(null) as React.RefObject<View>;
  const context = useMemo(() => ({ host, scrollRef, contentRef, request }), [host, request]);
  return (
    <SettingsFocusContext.Provider value={context}>
      {header}
      <ScrollView
        ref={scrollRef}
        innerViewRef={contentRef}
        contentContainerStyle={contentStyle}
        keyboardShouldPersistTaps="handled"
      >
        {children}
      </ScrollView>
    </SettingsFocusContext.Provider>
  );
}
