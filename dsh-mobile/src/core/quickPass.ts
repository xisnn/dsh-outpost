import { NativeEventEmitter, Platform } from 'react-native';
import { getOutpostAgentNative } from './outpostBridge';

export type QuickPassScope = 'TASK_ONLY' | 'ALWAYS';

export interface QuickPassRuleDraft {
  id?: string;
  name: string;
  text?: string;
  resourceId?: string;
  context?: string;
  packageName?: string;
  cooldownMs: number;
  enabled: boolean;
}

export interface QuickPassRule extends QuickPassRuleDraft {
  id: string;
}

export interface QuickPassTrigger {
  timeMs: number;
  packageName: string;
  appName: string;
  ruleId: string;
  ruleName: string;
  text: string;
}

export interface QuickPassState {
  enabled: boolean;
  scope: QuickPassScope;
  todayCount: number;
  accessibilityConnected: boolean;
  templates: QuickPassRule[];
  customRules: QuickPassRule[];
  recent: QuickPassTrigger[];
  excludedPackages: string[];
  protectedPackages: string[];
  splashMemory: { packageName: string; ids: string[] }[];
}

interface QuickPassNative {
  getQuickPass(): Promise<QuickPassState>;
  updateQuickPass(enabled: boolean, scope: QuickPassScope): Promise<boolean>;
  upsertQuickPassRule(json: string): Promise<boolean>;
  setQuickPassRuleEnabled(id: string, enabled: boolean): Promise<boolean>;
  deleteQuickPassRule(id: string): Promise<boolean>;
  setQuickPassExcluded(packageName: string, excluded: boolean): Promise<boolean>;
  exportQuickPassRules(): Promise<string>;
  validateQuickPassRules(json: string): Promise<number>;
  importQuickPassRules(json: string): Promise<number>;
  clearQuickPassLog(): Promise<boolean>;
  clearQuickPassMemory(): Promise<boolean>;
}

function native(): QuickPassNative {
  const bridge = getOutpostAgentNative<QuickPassNative>();
  if (Platform.OS !== 'android' || !bridge?.getQuickPass) throw new Error('当前设备不支持快捷通过');
  return bridge;
}

export const quickPassClient = {
  get: async () => native().getQuickPass(),
  update: async (enabled: boolean, scope: QuickPassScope) => native().updateQuickPass(enabled, scope),
  saveRule: async (rule: QuickPassRuleDraft) => native().upsertQuickPassRule(JSON.stringify(rule)),
  toggleRule: async (id: string, enabled: boolean) => native().setQuickPassRuleEnabled(id, enabled),
  deleteRule: async (id: string) => native().deleteQuickPassRule(id),
  setExcluded: async (packageName: string, excluded: boolean) => native().setQuickPassExcluded(packageName, excluded),
  exportRules: async () => native().exportQuickPassRules(),
  validateRules: async (json: string) => native().validateQuickPassRules(json),
  importRules: async (json: string) => native().importQuickPassRules(json),
  clearLog: async () => native().clearQuickPassLog(),
  clearMemory: async () => native().clearQuickPassMemory(),
  subscribe(listener: () => void) {
    if (Platform.OS !== 'android' || typeof NativeEventEmitter !== 'function') return () => {};
    const subscription = new NativeEventEmitter().addListener('agentQuickPassChanged', listener);
    return () => subscription.remove();
  },
};

export function quickPassSummary(state: QuickPassState | null): string {
  if (!state) return '管理瞬态弹窗与引导';
  if (!state.enabled) return '已关闭';
  const scope = state.scope === 'ALWAYS' ? '全天候' : '仅任务期';
  return scope + ' · 今日 ' + state.todayCount + ' 次';
}
