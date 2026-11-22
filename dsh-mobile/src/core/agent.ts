import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export const AGENT_STREAM_EVENT = 'agentStream';

export interface AgentStreamEvent {
  runId: string | null;
  phase: AgentPhase;
  step: number;
  streamText: string | null;
}

export type AgentPhase =
  | 'idle'
  | 'queued'
  | 'preparing'
  | 'running'
  | 'waiting_user'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'interrupted';

export type AgentApprovalRisk = 'read' | 'write' | 'phone' | 'dangerous';

export interface AgentApproval {
  callId: string;
  toolName: string;
  digest: string;
  expiresAt?: number;
  reason: string;
  arguments: Record<string, unknown>;
  risk: AgentApprovalRisk;
  /** Live per-snapshot state; the top-level backgroundLost is step-boundary only. */
  backgroundLost: boolean;
}

export const APPROVAL_BACKGROUND_LOST_TEXT = '后台屏已断开，允许后不会执行工具。';

export function isApprovalAllowBlocked(approval: AgentApproval | null | undefined): boolean {
  return approval?.backgroundLost === true;
}

export interface AgentHandoff {
  reason: string;
}

export interface AgentRecovery {
  runId: string;
  phase: AgentPhase;
  reason: string | null;
  requiresReconciliation: boolean;
  goal: string | null;
  lastToolName: string | null;
  lastToolStatus: string | null;
  updatedAt: number;
}

export interface AgentMcpTool {
  name: string;
  qualifiedName: string;
  description: string;
  risk: AgentApprovalRisk;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

export interface AgentMcpNode {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  allowLanHttp: boolean;
  allowAutonomousRead: boolean;
  hasAuthToken: boolean;
  serverName: string | null;
  serverVersion: string | null;
  protocolVersion: string | null;
  lastStatus: 'idle' | 'online' | 'error' | string;
  lastError: string | null;
  lastLatencyMs: number | null;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
  tools: AgentMcpTool[];
}

export interface AgentMcpNodeSummary {
  totalNodes: number;
  enabledNodes: number;
  onlineNodes: number;
  activeToolCount: number;
}

export interface AgentMcpDiscoveryResult {
  ok: boolean;
  serverName: string | null;
  serverVersion: string | null;
  protocolVersion: string | null;
  latencyMs: number;
  toolCount: number;
  errorCode: string | null;
  message: string | null;
}

export interface AgentMcpTestResponse {
  ok: boolean;
  node: AgentMcpNode;
  discovery: AgentMcpDiscoveryResult;
}

export interface AgentSnapshot {
  supported: boolean;
  /** False only on a refused action; `parse` turns that into a thrown code. */
  ok: boolean;
  runId: string | null;
  goal?: string | null;
  phase: AgentPhase;
  step: number;
  paused: boolean;
  backgroundLost: boolean;
  streamText: string | null;
  backgroundDisplayId: number | null;
  events: AgentRunEvent[];
  text: string | null;
  error: string | null;
  output: string | null;
  pendingApproval: AgentApproval | null;
  pendingHandoff: AgentHandoff | null;
  queue: AgentQueuedTask[];
  recovery: AgentRecovery | null;
  remoteMcp?: AgentMcpNodeSummary;
}

export interface AgentQueuedTask {
  id: string;
  goal: string;
}

export interface AgentRunEvent {
  seq: number;
  type: 'tool_started' | 'tool_finished' | string;
  toolName: string | null;
  status: string | null;
  detail: string;
  argsPreview?: string | null;
  fullDetail?: string | null;
  durationMs?: number | null;
  at: number;
}

export interface AgentWorkspaceFile {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  updatedAt: number;
}

export interface AgentWorkspaceFileContent {
  path: string;
  content: string;
  size: number;
  updatedAt: number;
}

export type AgentSkillCategory = 'daily' | 'note' | 'phone' | 'custom';

export interface AgentSkill {
  id: string;
  slug: string;
  title: string;
  description: string;
  prompt: string;
  category: AgentSkillCategory;
  toolHints: string[];
  builtin: boolean;
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface AgentReminder {
  id: string;
  title: string;
  body: string;
  delaySeconds: number;
  createdAt: number;
  triggerAt: number;
  status: 'scheduled' | 'fired' | 'cancelled' | string;
  firedAt: number | null;
}

export interface AgentLocalToolResult {
  ok: boolean;
  toolName: string;
  status: string;
  content: string;
  latencyMs: number;
}

export interface AgentThreadMessage {
  role: 'user' | 'assistant';
  text: string;
  at: number;
}

export interface AgentHistoryItem {
  runId: string;
  goal: string | null;
  phase: AgentPhase;
  step?: number;
  reason: string | null;
  resultText: string | null;
  requiresReconciliation: boolean;
  reconciledAt?: number | null;
  lastToolName: string | null;
  lastToolStatus?: string | null;
  createdAt?: number;
  updatedAt: number;
  events?: AgentRunEvent[];
}

export type AgentMemoryKind = 'preference' | 'project' | 'fact';

export interface AgentMemoryEntry {
  id: string;
  key: string;
  value: string;
  kind?: AgentMemoryKind;
  pinned?: boolean;
  enabled?: boolean;
  revision?: number;
  createdAt: number;
  updatedAt: number;
}

export interface AgentMemoryBudget {
  maxChars: number;
  usedChars: number;
  totalEntries: number;
  enabledEntries: number;
  includedIds: string[];
  truncatedIds: string[];
  disabledIds: string[];
}

export interface AgentSessionSummary {
  id: string;
  title: string;
  messageCount: number;
  preview: string;
  createdAt: number;
  updatedAt: number;
}

export interface AgentSessionsState {
  activeSessionId: string;
  sessions: AgentSessionSummary[];
}

export interface AgentStorageStatus {
  schemaVersion: number;
  fromVersion: number;
  toVersion: number;
  status: 'up_to_date' | 'migrated' | 'downgrade_blocked' | 'failed' | string;
  downgradeBlocked: boolean;
  migratedAt?: number;
  backupPath?: string | null;
  quarantinedFiles: string[];
  warnings: string[];
  error?: string | null;
}

export interface PhoneCapabilities {
  supported: boolean;
  accessibilityEnabled: boolean;
  accessibilityConnected: boolean;
  overlayAllowed: boolean;
  screenLocked: boolean;
}

export interface BackgroundAutoStart {
  enabled: boolean;
}

export interface BackgroundDisplayStatus {
  supported: boolean;
  installed: boolean;
  shizukuRunning: boolean;
  permissionGranted: boolean;
  connected: boolean;
  displayId: number;
  frameAvailable: boolean;
  state: string;
  error: string | null;
}

export interface BackgroundShizukuOpenResult {
  opened: boolean;
  installed: boolean;
}

export type AgentProtocol =
  | 'OPENAI_COMPAT'
  | 'OPENAI_RESPONSES'
  | 'ANTHROPIC'
  | 'GEMINI';

export interface AgentModelSettings {
  supported: boolean;
  protocol: AgentProtocol;
  baseUrl: string;
  model: string;
  /** The key itself is never returned to JS; this only says one is stored. */
  hasKey: boolean;
}

export interface AgentConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  replyPreview?: string;
  errorCode?: string;
  message?: string;
}

interface NativeAgent {
  snapshot(): Promise<string>;
  startDemo(): Promise<string>;
  startCloud(goal: string): Promise<string>;
  decide(callId: string, digest: string, allow: boolean): Promise<string>;
  pause(): Promise<string>;
  resume(): Promise<string>;
  stop(): Promise<string>;
  resumeHandoff(): Promise<string>;
  dismissRecovery(): Promise<string>;
  acknowledgeRun(runId: string): Promise<string>;
  history(): Promise<string>;
  storageStatus(): Promise<string>;
  thread(): Promise<string>;
  sessions(): Promise<string>;
  createSession(title: string | null): Promise<string>;
  switchSession(sessionId: string): Promise<string>;
  renameSession(sessionId: string, title: string): Promise<string>;
  deleteSession(sessionId: string): Promise<string>;
  clearThread(): Promise<string>;
  getMemory(): Promise<string>;
  getMemoryBudget(): Promise<string>;
  saveMemory(id: string | null, key: string, value: string): Promise<string>;
  saveMemoryEntry(
    id: string | null,
    key: string,
    value: string,
    kind: AgentMemoryKind,
    pinned: boolean,
    enabled: boolean,
  ): Promise<string>;
  deleteMemory(id: string): Promise<boolean>;
  listMcpNodes(): Promise<string>;
  saveMcpNode(
    id: string | null,
    name: string,
    url: string,
    authToken: string | null,
    clearToken: boolean,
    enabled: boolean,
    allowLanHttp: boolean,
    allowAutonomousRead: boolean,
  ): Promise<string>;
  setMcpNodeEnabled(id: string, enabled: boolean): Promise<string>;
  deleteMcpNode(id: string): Promise<boolean>;
  testMcpNode(id: string): Promise<string>;
  listWorkspaceFiles(relativePath: string | null): Promise<string>;
  readWorkspaceFile(relativePath: string): Promise<string>;
  writeWorkspaceFile(relativePath: string, content: string): Promise<string>;
  deleteWorkspaceFile(relativePath: string): Promise<boolean>;
  listSkills(): Promise<string>;
  saveSkill(
    id: string | null,
    slug: string,
    title: string,
    description: string,
    prompt: string,
    category: AgentSkillCategory,
    toolHintsJson: string | null,
    enabled: boolean,
  ): Promise<string>;
  deleteSkill(id: string): Promise<boolean>;
  listReminders(): Promise<string>;
  scheduleReminder(title: string, body: string, delaySeconds: number): Promise<string>;
  cancelReminder(id: string): Promise<boolean>;
  runLocalToolDirect(toolName: string, argsJson: string | null): Promise<string>;
  getPhoneCapabilities(): Promise<string>;
  openAccessibilitySettings(): Promise<boolean>;
  openOverlaySettings(): Promise<boolean>;
  getModelSettings(): Promise<string>;
  saveModelSettings(
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ): Promise<string>;
  clearModelSettings(): Promise<string>;
  testModelConnection(
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ): Promise<string>;
  backgroundStatus(): Promise<string>;
  backgroundStart(): Promise<string>;
  backgroundLaunch(packageName: string): Promise<string>;
  backgroundStop(): Promise<string>;
  backgroundRetry(): Promise<string>;
  backgroundArm(): Promise<string>;
  backgroundOpenShizuku(): Promise<string>;
  backgroundFrame(): Promise<string | null>;
  getBackgroundAutoStart(): Promise<string>;
  setBackgroundAutoStart(enabled: boolean): Promise<string>;
}

function native(): NativeAgent {
  const bridge = NativeModules.OutpostAgent as NativeAgent | undefined;
  if (Platform.OS !== 'android' || !bridge) throw new Error('AGENT_UNSUPPORTED');
  return bridge;
}

const parse = (text: string): AgentSnapshot => {
  const parsed = JSON.parse(text) as AgentSnapshot & { code?: string };
  // Native reports a refused action as a resolved { ok: false, code } payload
  // rather than a rejected promise. Without this the caller would render it as
  // a valid snapshot and, for startCloud, discard the draft that was sent.
  if (parsed.ok === false) {
    const code = parsed.code ?? 'AGENT_ACTION_REFUSED';
    const err = new Error(code) as Error & { code?: string };
    err.code = code;
    throw err;
  }
  return parsed;
};
const parseSettings = (text: string): AgentModelSettings =>
  JSON.parse(text) as AgentModelSettings;

/** P6 client: native owns the run; this object only reads snapshots and answers approvals. */
export const agentClient = {
  snapshot: async () => parse(await native().snapshot()),
  startDemo: async () => parse(await native().startDemo()),
  startCloud: async (goal: string) => parse(await native().startCloud(goal)),
  decide: async (callId: string, digest: string, allow: boolean) =>
    parse(await native().decide(callId, digest, allow)),
  pause: async () => parse(await native().pause()),
  resume: async () => parse(await native().resume()),
  stop: async () => parse(await native().stop()),
  resumeHandoff: async () => parse(await native().resumeHandoff()),
  dismissRecovery: async () => parse(await native().dismissRecovery()),
  acknowledgeRun: async (runId: string) => parse(await native().acknowledgeRun(runId)),
  history: async () => JSON.parse(await native().history()) as AgentHistoryItem[],
  storageStatus: async () => JSON.parse(await native().storageStatus()) as AgentStorageStatus,
  thread: async () => JSON.parse(await native().thread()) as AgentThreadMessage[],
  sessions: async () => JSON.parse(await native().sessions()) as AgentSessionsState,
  createSession: async (title?: string | null) =>
    JSON.parse(await native().createSession(title ?? null)) as AgentSessionsState,
  switchSession: async (sessionId: string) =>
    JSON.parse(await native().switchSession(sessionId)) as AgentSessionsState,
  renameSession: async (sessionId: string, title: string) =>
    JSON.parse(await native().renameSession(sessionId, title)) as AgentSessionsState,
  deleteSession: async (sessionId: string) =>
    JSON.parse(await native().deleteSession(sessionId)) as AgentSessionsState,
  clearThread: async () => parse(await native().clearThread()),
  getMemory: async () => JSON.parse(await native().getMemory()) as AgentMemoryEntry[],
  getMemoryBudget: async () => JSON.parse(await native().getMemoryBudget()) as AgentMemoryBudget,
  saveMemory: async (id: string | null, key: string, value: string) =>
    JSON.parse(await native().saveMemory(id, key, value)) as AgentMemoryEntry,
  saveMemoryEntry: async (
    id: string | null,
    key: string,
    value: string,
    kind: AgentMemoryKind,
    pinned: boolean,
    enabled: boolean,
  ) =>
    JSON.parse(
      await native().saveMemoryEntry(id, key, value, kind, pinned, enabled),
    ) as AgentMemoryEntry,
  deleteMemory: async (id: string) => native().deleteMemory(id),
  listMcpNodes: async () => JSON.parse(await native().listMcpNodes()) as AgentMcpNode[],
  saveMcpNode: async (input: {
    id?: string | null;
    name: string;
    url: string;
    authToken?: string | null;
    clearToken?: boolean;
    enabled: boolean;
    allowLanHttp: boolean;
    allowAutonomousRead: boolean;
  }) =>
    JSON.parse(
      await native().saveMcpNode(
        input.id ?? null,
        input.name,
        input.url,
        input.authToken ?? null,
        Boolean(input.clearToken),
        input.enabled,
        input.allowLanHttp,
        input.allowAutonomousRead,
      ),
    ) as AgentMcpNode,
  setMcpNodeEnabled: async (id: string, enabled: boolean) =>
    JSON.parse(await native().setMcpNodeEnabled(id, enabled)) as AgentMcpNode,
  deleteMcpNode: async (id: string) => native().deleteMcpNode(id),
  testMcpNode: async (id: string) =>
    JSON.parse(await native().testMcpNode(id)) as AgentMcpTestResponse,
  listWorkspaceFiles: async (relativePath?: string | null) =>
    JSON.parse(await native().listWorkspaceFiles(relativePath ?? null)) as AgentWorkspaceFile[],
  readWorkspaceFile: async (relativePath: string) =>
    JSON.parse(await native().readWorkspaceFile(relativePath)) as AgentWorkspaceFileContent,
  writeWorkspaceFile: async (relativePath: string, content: string) =>
    JSON.parse(await native().writeWorkspaceFile(relativePath, content)) as AgentWorkspaceFileContent,
  deleteWorkspaceFile: async (relativePath: string) =>
    native().deleteWorkspaceFile(relativePath),
  listSkills: async () => JSON.parse(await native().listSkills()) as AgentSkill[],
  saveSkill: async (input: {
    id?: string | null;
    slug: string;
    title: string;
    description: string;
    prompt: string;
    category: AgentSkillCategory;
    toolHints?: string[];
    enabled: boolean;
  }) =>
    JSON.parse(
      await native().saveSkill(
        input.id ?? null,
        input.slug,
        input.title,
        input.description,
        input.prompt,
        input.category,
        input.toolHints ? JSON.stringify(input.toolHints) : null,
        input.enabled,
      ),
    ) as AgentSkill,
  deleteSkill: async (id: string) => native().deleteSkill(id),
  listReminders: async () => JSON.parse(await native().listReminders()) as AgentReminder[],
  scheduleReminder: async (title: string, body: string, delaySeconds: number) =>
    JSON.parse(await native().scheduleReminder(title, body, delaySeconds)) as AgentReminder,
  cancelReminder: async (id: string) => native().cancelReminder(id),
  runLocalToolDirect: async (toolName: string, args?: Record<string, unknown>) =>
    JSON.parse(
      await native().runLocalToolDirect(toolName, args ? JSON.stringify(args) : null),
    ) as AgentLocalToolResult,
  getPhoneCapabilities: async () =>
    JSON.parse(await native().getPhoneCapabilities()) as PhoneCapabilities,
  openAccessibilitySettings: async () => native().openAccessibilitySettings(),
  openOverlaySettings: async () => native().openOverlaySettings(),
  getModelSettings: async () => parseSettings(await native().getModelSettings()),
  saveModelSettings: async (
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ) => parseSettings(await native().saveModelSettings(protocol, baseUrl, model, apiKey)),
  clearModelSettings: async () => parseSettings(await native().clearModelSettings()),
  testModelConnection: async (
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ) =>
    JSON.parse(
      await native().testModelConnection(protocol, baseUrl, model, apiKey),
    ) as AgentConnectionTestResult,
  backgroundStatus: async () =>
    JSON.parse(await native().backgroundStatus()) as BackgroundDisplayStatus,
  backgroundStart: async () =>
    JSON.parse(await native().backgroundStart()) as BackgroundDisplayStatus,
  backgroundLaunch: async (packageName: string) =>
    JSON.parse(await native().backgroundLaunch(packageName)) as BackgroundDisplayStatus,
  backgroundStop: async () =>
    JSON.parse(await native().backgroundStop()) as BackgroundDisplayStatus,
  backgroundRetry: async () =>
    JSON.parse(await native().backgroundRetry()) as BackgroundDisplayStatus,
  backgroundArm: async () =>
    JSON.parse(await native().backgroundArm()) as BackgroundDisplayStatus,
  backgroundOpenShizuku: async () =>
    JSON.parse(await native().backgroundOpenShizuku()) as BackgroundShizukuOpenResult,
  backgroundFrame: async () => native().backgroundFrame(),
  getBackgroundAutoStart: async () =>
    JSON.parse(await native().getBackgroundAutoStart()) as BackgroundAutoStart,
  setBackgroundAutoStart: async (enabled: boolean) =>
    JSON.parse(await native().setBackgroundAutoStart(enabled)) as BackgroundAutoStart,
  subscribeStream: (listener: (event: AgentStreamEvent) => void): (() => void) => {
    const bridge = NativeModules.OutpostAgent as NativeAgent | undefined;
    if (Platform.OS !== 'android' || !bridge || typeof NativeEventEmitter !== 'function') {
      return () => undefined;
    }
    const emitter = new NativeEventEmitter(bridge as never);
    const subscription = emitter.addListener(AGENT_STREAM_EVENT, (raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        listener(JSON.parse(raw) as AgentStreamEvent);
      } catch {
        // Ignore malformed event payloads; snapshot polling remains authoritative.
      }
    });
    return () => subscription.remove();
  },
};

export const PROTOCOL_LABELS: Record<AgentProtocol, string> = {
  OPENAI_COMPAT: 'OpenAI 兼容',
  OPENAI_RESPONSES: 'OpenAI Responses',
  ANTHROPIC: 'Anthropic Messages',
  GEMINI: 'Google Gemini',
};

export const PROTOCOL_DEFAULT_BASE: Record<AgentProtocol, string> = {
  OPENAI_COMPAT: 'https://api.deepseek.com/v1',
  OPENAI_RESPONSES: 'https://api.openai.com/v1',
  ANTHROPIC: 'https://api.anthropic.com',
  GEMINI: 'https://generativelanguage.googleapis.com',
};
