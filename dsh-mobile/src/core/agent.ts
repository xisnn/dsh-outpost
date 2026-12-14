import { NativeEventEmitter, PermissionsAndroid, Platform } from 'react-native';
import { getOutpostAgentNative } from './outpostBridge';

export const AGENT_STREAM_EVENT = 'agentStream';
export const AGENT_CAPABILITIES_EVENT = 'agentCapabilitiesChanged';

export type AgentThinkingEffort = 'auto' | 'off' | 'low' | 'medium' | 'high';

export type AgentApprovalMode = 'strict' | 'balanced' | 'full_access';

export type AgentWebSearchMode = 'auto' | 'ask' | 'off';

export type AgentWebSearchProvider = 'free_auto' | 'bocha' | 'tavily' | 'brave' | 'searxng';

export interface AgentStepSettings {
  maxSteps: number;
}

export interface WelcomeSuggestionCard {
  id: string;
  icon: string;
  badge: string;
  title: string;
  reason: string;
  ctaLabel: string;
  prompt: string;
  sourceTopic: string;
}

export interface WelcomeCachePayload {
  isBuddy: boolean;
  personaTone: 'warm' | 'direct' | 'lively' | 'analytical';
  greetings: Record<'morning' | 'afternoon' | 'evening' | 'night', string>;
  subtitle: string;
  hasMemory: boolean;
  collapsedTitle: string;
  collapsedPreview: string;
  cards: WelcomeSuggestionCard[];
  rotation: number;
  generatedAt: number;
}

export interface SoulPersona {
  enabled: boolean;
  text: string;
  limit: number;
  templates: Record<string, string>;
}

export interface AgentWebSearchSettings {
  mode: AgentWebSearchMode;
  provider: AgentWebSearchProvider;
  customBaseUrl: string;
  allowPrivateSearxngHttp: boolean;
  hasKey: boolean;
}

export interface AgentWebSearchTestResult {
  ok: boolean;
  latencyMs: number;
  providerUsed?: string;
  resultCount?: number;
  preview?: string | null;
  errorCode?: string | null;
  message?: string | null;
}

export interface AgentTokenUsage {
  attempts?: number;
  usageReports?: number;
  missingReports?: number;
  cacheReadReports?: number;
  cacheMissingReports?: number;
  invalidReports?: number;
  cachedInputTokens?: number;
  cacheCreationInputTokens?: number;
  measuredInputTokens?: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface AgentModelProfile {
  id: string;
  name: string;
  protocol: AgentProtocol;
  baseUrl: string;
  model: string;
  enabledModels?: string[];
  availableModels?: string[];
  thinkingEffort: AgentThinkingEffort;
  contextWindow?: number;
  explicitContextWindow?: number | null;
  hasKey: boolean;
  hasCustomHeaders?: boolean;
  updatedAt?: number;
}

export interface AgentCatalogModel {
  id: string;
  displayName?: string | null;
}

export interface AgentModelCatalogResult {
  ok: boolean;
  models: AgentCatalogModel[];
  latencyMs: number;
  errorCode?: string | null;
  message?: string | null;
}

export interface AgentRunCheckpoint {
  step: number;
  modelName?: string | null;
  profileId?: string | null;
  summaryLines: string[];
  inputTokens?: number;
  outputTokens?: number;
  compactionCount?: number;
  savedAt?: number;
}

export interface AgentCompactResult {
  ok: boolean;
  compactedTurns: number;
  usedModel: boolean;
  summaryChars: number;
  sessions: AgentSessionsState;
}

export interface AgentModelProfilesState {
  supported: boolean;
  activeProfileId: string;
  thinkingEffort: AgentThinkingEffort;
  approvalMode: AgentApprovalMode;
  webSearchMode?: AgentWebSearchMode;
  profiles: AgentModelProfile[];
}

export interface AgentPendingSkillLaunch {
  slug: string | null;
  prompt: string;
  capturedAt: number;
}

export interface AgentStreamEvent {
  threadId?: string;
  runId: string | null;
  phase: AgentPhase;
  step: number;
  threadChanged?: boolean;
  batchEvent?: AgentRunEvent;
  progressEvent?: AgentRunEvent;
  deliverables?: AgentDeliverable[];
  streamText: string | null;
  thinkingText?: string | null;
  thinkingLive?: boolean;
  thinkingMs?: number | null;
  usage?: AgentTokenUsage | null;
  compactionNotice?: string | null;
  retryNotice?: string | null;
}

export type AgentPhase =
  | 'idle'
  | 'queued'
  | 'preparing'
  | 'running'
  | 'waiting_user'
  | 'waiting_phone_seat'
  | 'stopping'
  | 'completed'
  | 'failed'
  | 'interrupted';

export type AgentApprovalRisk = 'read' | 'write' | 'phone' | 'dangerous';

export interface AgentApproval {
  fileDiff?: { path: string; added?: number; removed?: number; note?: string; lines: import('./toolDiff').DiffLine[] };
  callId: string;
  toolName: string;
  digest: string;
  expiresAt?: number;
  reason: string;
  code?: string;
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
  browserTabId?: string | null;
  reason: string;
  /** R17: true when the run uses the built-in secondary display. */
  background?: boolean;
  /** R17 takeover stage: waiting (offer move-to-main) or handed_over (user on main). */
  stage?: 'waiting' | 'handed_over';
  taskId?: number;
  packageName?: string | null;
  inBackgroundDisplay?: boolean;
  moveSupported?: boolean;
  problem?:
    | 'MOVE_TO_MAIN_UNSUPPORTED'
    | 'MOVE_TO_MAIN_FAILED'
    | 'MOVE_BACK_FAILED'
    | 'TASK_GONE'
    | null;
}

export interface AgentRecovery {
  runId: string;
  phase: AgentPhase;
  step?: number;
  reason: string | null;
  requiresReconciliation: boolean;
  resumable?: boolean;
  goal: string | null;
  lastToolName: string | null;
  lastToolStatus: string | null;
  updatedAt: number;
  checkpoint?: AgentRunCheckpoint | null;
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

export interface McpCallLogEntry {
  time: number;
  service: string;
  tool: string;
  status: 'OK' | 'DENIED' | 'ERROR';
  durationMs?: number;
}

export interface AgentMcpNode {
  hasUrlQuery?: boolean;
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  allowLanHttp: boolean;
  allowAutonomousRead: boolean;
  hasAuthToken: boolean;
  hasCustomHeaders?: boolean;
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
  dataBrief?: DataBrief;
  threadId?: string;
  holderThreadId?: string | null;
  holderThreadTitle?: string | null;
  pendingSteers?: Array<{ id: string; text: string; attachments?: AgentAttachment[] }>;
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
  thinkingText?: string | null;
  thinkingLive?: boolean;
  thinkingMs?: number | null;
  usage?: AgentTokenUsage | null;
  thinkingEffort?: AgentThinkingEffort;
  approvalMode?: AgentApprovalMode;
  webSearchMode?: AgentWebSearchMode;
  compactionNotice?: string | null;
  retryNotice?: string | null;
  contextWindowTokens?: number | null;
  estimatedContextTokens?: number | null;
  backgroundDisplayId: number | null;
  events: AgentRunEvent[];
  deliverables?: AgentDeliverable[];
  text: string | null;
  error: string | null;
  output: string | null;
  pendingApproval: AgentApproval | null;
  pendingHandoff: AgentHandoff | null;
  queue: AgentQueuedTask[];
  withdrawn?: AgentQueuedTask;
  recovery: AgentRecovery | null;
  remoteMcp?: AgentMcpNodeSummary;
}

export interface AgentQueuedTask {
  scheduled?: boolean;
  id: string;
  goal: string;
  attachments?: AgentAttachment[];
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
export type AgentSkillScope = 'global' | 'buddy';

export interface AgentSkillPreview {
  skill: AgentSkill;
  markdown: string;
  files: string[];
}

export interface SkillImportPreview {
  token: string;
  name: string;
  description: string;
  files: string[];
  markdown: string;
}

export interface AgentSkill {
  source?: 'demonstrated';
  format?: 'legacy' | 'standard';
  name?: string;
  metadata?: Record<string, string>;
  scope?: AgentSkillScope;
  buddyId?: string | null;
  files?: string[];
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
  skillSlug?: string | null;
  skillPrompt?: string | null;
  repeatDaily?: boolean;
  dailyHour?: number | null;
  dailyMinute?: number | null;
}

export type AgentTaskSchedule =
  | { type: 'once'; at: number }
  | { type: 'daily'; time: string; zone?: string }
  | { type: 'weekly'; time: string; zone?: string; weekdays: number[] }
  | { type: 'interval'; intervalMinutes: number; anchorAt?: number };

export interface AgentScheduledCondition {
  workspacePath?: string | null;
  publicUrl?: string | null;
  jsonField?: string | null;
  operator: 'above' | 'below' | 'contains' | 'changed';
  operand: string;
  cooldownMinutes: number;
  maxNotificationsPerDay: number;
}

export interface AgentScheduledTask {
  id: string;
  title: string;
  goal: string;
  kind: 'task' | 'reminder';
  threadId: string | null;
  schedule: AgentTaskSchedule;
  condition?: AgentScheduledCondition;
  enabled: boolean;
  nextRunAt: number | null;
  pending?: { id: string; dueAt: number; startedAt: number | null };
  lastRunAt: number | null;
  lastOutcome: string | null;
  lastSummary: string | null;
  lastObservedValue: string | null;
  lastNotifiedAt: number | null;
  notifiedTodayCount: number;
}

export interface AgentLocalToolResult {
  ok: boolean;
  toolName: string;
  status: string;
  content: string;
  latencyMs: number;
}

export interface AgentAttachment {
  id: string;
  kind: 'image' | 'file';
  name: string;
  mimeType: string;
  sizeBytes: number;
  localPath: string;
  uri: string;
  width?: number;
  height?: number;
  pageCount?: number;
  workspacePath?: string;
  screenSourcePackage?: string;
  screenSummary?: string;
}

export interface AgentPdfPage {
  page: number;
  width: number;
  height: number;
  uri: string;
}

export interface AgentPdfRenderResult {
  ok: boolean;
  pageCount: number;
  renderedCount: number;
  pages: AgentPdfPage[];
}

export interface AgentDeliverable {
  relativePath: string;
  name: string;
  kind: 'docx' | 'xlsx' | 'pptx' | 'pdf' | 'file';
  sizeBytes: number;
  summary: string;
  pageCount?: number;
  pageSize?: 'A4' | 'Letter';
}

export interface AgentPptSlideOutline {
  index: number;
  title: string;
  items: string[];
  tableRows: string[][];
  imageCount: number;
  notes: string;
}

export interface AgentPptOutline {
  slideCount: number;
  truncated: boolean;
  slides: AgentPptSlideOutline[];
}

export interface AgentDocumentSaveResult {
  name: string;
  location: string;
  uri: string;
}

export interface MemoryReview {scope: string; idle: boolean; pending: string[]; last: string[]; canUndo: boolean}
export type PackMode = 'always' | 'catalog' | 'off';
export interface ToolPack {id: string; label: string; mode: PackMode}

export interface ChatHit {sessionId: string; anchor: string; role: string; title: string; snippet: string; at: number}

export interface AgentThreadMessage {
  childId?: string;
  anchor?: string;
  dataBrief?: DataBrief;
  miniApps?: import('./miniApps').MiniAppSummary[];
  steerStatus?: 'applied' | 'forwarded';
  role: 'user' | 'assistant' | 'voice_marker';
  text: string;
  at: number;
  attachments?: AgentAttachment[];
  deliverables?: AgentDeliverable[];
  runId?: string;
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
  resumable?: boolean;
  lastToolName: string | null;
  lastToolStatus?: string | null;
  createdAt?: number;
  updatedAt: number;
  checkpoint?: AgentRunCheckpoint | null;
  events?: AgentRunEvent[];
  deliverables?: AgentDeliverable[];
}

export type AgentMemoryKind = 'preference' | 'project' | 'fact';

export interface AgentMemoryEntry {
  scope?: 'global' | 'project';
  project?: string;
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
  project?: string;
  sessionId?: string;
  maxChars: number;
  usedChars: number;
  totalEntries: number;
  enabledEntries: number;
  includedIds: string[];
  truncatedIds: string[];
  disabledIds: string[];
}

export interface AgentAppCatalogRow {
  packageName: string;
  label: string;
  category: string;
  summary: string;
  keywords: string[];
  source: 'builtin' | 'learned' | 'user' | null;
  paymentRestricted: boolean;
  updatedAt: number;
  hasPlaybook: boolean;
}

export interface AgentPlaybookRule {
  name: string; startCondition: string; target: string; resourceId: string; context: string;
  postCheck: string; postGone: string; postPackage: string; stopCondition: string;
  idempotencyCheck: string; retryCondition: string; evidenceId: string;
}

export interface AgentAppPlaybook {
  packageName: string;
  appName: string;
  appVersion?: string | null;
  summary: string;
  entryHints: string[];
  pitfalls: string[];
  shortcuts: string[];
  keywords: string[];
  steps?: AgentPlaybookRule[];
  pinned: boolean;
  stale: boolean;
  source: 'builtin' | 'auto' | 'user';
  updatedAt: number;
}

export interface AgentAppPlaybookInput {
  packageName: string;
  summary: string;
  entryHints?: string[];
  pitfalls?: string[];
  keywords?: string[];
  shortcuts?: string[];
  steps?: AgentPlaybookRule[];
}

export interface AgentAppPlaybookLearning {
  id: string;
  packageName: string;
  appName: string;
  phase: 'connecting' | 'exploring' | 'saving' | 'stopping' | 'stopped' | 'completed' | 'failed';
  step: number;
  maxSteps: number;
  error: string | null;
}

export interface AgentSessionSummary {
  cacheUsage?: {
    measuredInputTokens: number;
    cachedInputTokens?: number;
    cacheCreationInputTokens?: number;
    cacheReadReports?: number;
    cacheMissingReports?: number;
    attempts?: number;
    usageReports?: number;
    missingReports?: number;
    invalidReports?: number;
    legacy?: boolean;
  };
  buddyId?: string;
  parentId?: string;
  avatar?: string;
  lastBeat?: number;
  systemInbox?: boolean;
  excludeFromMemory?: boolean;
  runPhase?: AgentPhase;
  id: string;
  title: string;
  messageCount: number;
  preview: string;
  compactedCount?: number;
  compactedSummaryPreview?: string | null;
  estimatedTokens?: number;
  preferredProfileId?: string | null;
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
  phoneData?: {calendarRead: boolean; calendarWrite: boolean; contacts: boolean; images: boolean; selectedImages: boolean};
  supported: boolean;
  accessibilityEnabled: boolean;
  accessibilityConnected: boolean;
  accessibilityShortcutOnly?: boolean;
  accessibilityDiagnostic?:
    | 'ui_automation_conflict'
    | 'rebind_required'
    | 'shortcut_only'
    | string
    | null;
  overlayAllowed: boolean;
  screenLocked: boolean;
  notificationsEnabled?: boolean;
  ignoringBatteryOptimizations?: boolean;
}

export interface BackgroundAutoStart {
  enabled: boolean;
}

export interface BackgroundDisplayStatus {
  accessibilityRepairStatus?: string;
  accessibilityRepairAttempts?: number;
  supported: boolean;
  installed: boolean;
  shizukuRunning: boolean;
  permissionGranted: boolean;
  connected: boolean;
  displayId: number;
  frameAvailable: boolean;
  state: string;
  error: string | null;
  backend?: 'builtin' | 'shizuku' | 'none';
  builtinAvailable?: boolean;
  builtinPaired?: boolean;
  pairingPort?: number;
  pairingHost?: string;
  connectPort?: number;
  connectHost?: string;
  discovering?: boolean;
  wifiConnected?: boolean;
  tcpKeepaliveEnabled?: boolean;
  tcpKeepaliveActive?: boolean;
  pairingGuideActive?: boolean;
  wirelessDebugging?: boolean;
  notificationsEnabled?: boolean;
}

export interface WirelessPairingSettingsResult {
  opened: boolean;
  guideShown?: boolean;
}

export interface BackgroundShizukuOpenResult {
  opened: boolean;
  installed: boolean;
}

/** R17.2: result of preparing a jump into a sensitive system authorization entry. */
export interface SystemAuthPreparation {
  action: 'proceed' | 'released' | 'blocked';
  displayIdBefore: number;
  displayIdAfter: number;
  running: boolean;
  hint: string;
}

/** R17: live location of a task (displayId 0 = main display). */
export interface BackgroundTaskInfo {
  taskId: number;
  displayId: number;
  packageName: string | null;
  backgroundDisplayId: number;
  topBackgroundTaskId: number;
}

export interface BackgroundSpillDecision {
  verdict: 'PULL_BACK' | 'LEAVE_FOR_USER' | 'IGNORE';
  taskId: number;
  package: string | null;
  at: number;
  moveResult?: string;
  displayAfter?: number;
}

export interface BackgroundForegroundApp {
  displayId: number;
  packageName: string | null;
  label: string | null;
}

export interface BackgroundAudioState {
  supported: boolean;
  muted: boolean;
  packageName: string | null;
}

export interface BackgroundDirectInputResult {
  ok: boolean;
  code: string;
  message: string;
}

export interface BackgroundSpillStatus {
  lastDecision: BackgroundSpillDecision | null;
  recentDecisions?: BackgroundSpillDecision[];
  systemDialogOnBackground: {
    package: string;
    taskId: number;
    displayId: number;
    at: number;
  } | null;
}

export type AgentProtocol =
  | 'OPENAI_COMPAT'
  | 'OPENAI_RESPONSES'
  | 'ANTHROPIC'
  | 'GEMINI';

export interface AgentModelSettings {
  allowWeChatFileTransfer?: boolean;
  supported: boolean;
  protocol: AgentProtocol;
  baseUrl: string;
  model: string;
  /** The key itself is never returned to JS; this only says one is stored. */
  hasKey: boolean;
  activeProfileId?: string;
  thinkingEffort?: AgentThinkingEffort;
  approvalMode?: AgentApprovalMode;
  webSearchMode?: AgentWebSearchMode;
  contextWindow?: number;
  explicitContextWindow?: number | null;
}

export type BriefSource = 'CALENDAR' | 'CONTACTS' | 'GALLERY' | 'FILES' | 'APP' | 'BROWSER';
export interface DataBrief {
  taskId: string;
  phase: 'waiting' | 'reading' | 'completed' | 'failed' | 'stopped' | 'interrupted';
  sources: BriefSource[];
  fields: Record<BriefSource, string>;
  counts: Partial<Record<BriefSource, number>>;
  sent: BriefSource[];
  period: string;
  range: string;
  processor: string;
  destination: string;
  attachedFiles: number;
  attachedScreens: number;
}

export interface AgentConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  vision?: 'supported' | 'unsupported' | 'unknown';
  tools?: 'supported' | 'unsupported' | 'unknown';
  errorCode?: string;
  message?: string;
}

interface NativeAgent {
  answerDataBrief(threadId: string, taskId: string, allow: boolean, args: string): Promise<string>;
  startInThread(threadId: string, goal: string, attachments: string | null, steerId: string | null): Promise<string>;
  decideInThread(threadId: string, runId: string, callId: string, digest: string, allow: boolean): Promise<string>;
  controlThread(threadId: string, runId: string, action: string): Promise<string>;
  steer(goal: string, runId: string): Promise<string>;
  withdrawQueuedMessage(threadId: string, itemId: string): Promise<string>;
  promoteQueuedToSteer(threadId: string, itemId: string): Promise<string>;
  withdrawThreadSteer(threadId: string, itemId: string): Promise<string>;
  withdrawSteer(id: string): Promise<string>;
  snapshot(): Promise<string>;
  startDemo(): Promise<string>;
  startCloud(goal: string): Promise<string>;
  startCloudWithAttachments(goal: string, attachmentsJson: string | null): Promise<string>;
  stageAgentAttachments(itemsJson: string): Promise<string>;
  removeStagedAgentAttachment(id: string): Promise<boolean>;
  renderAgentPdfPages(localPath: string, maxPages: number): Promise<string>;
  decide(callId: string, digest: string, allow: boolean): Promise<string>;
  pause(): Promise<string>;
  resume(): Promise<string>;
  stop(): Promise<string>;
  resumeHandoff(): Promise<string>;
  handoffTakeOver(): Promise<string>;
  handoffHandBack(): Promise<string>;
  handoffFinishedMyself(): Promise<string>;
  handoffSkip(): Promise<string>;
  handoffResetDisplay(): Promise<string>;
  handoffPauseToMain(): Promise<string>;
  prepareSystemAuthorization(): Promise<string>;
  backgroundTaskInfo(taskId: number): Promise<string>;
  backgroundSpillStatus(): Promise<string>;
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
  deleteThreadMessage(index: number, role: string, at: number, sessionId: string): Promise<string>;
  clearThread(): Promise<string>;
  bindMemoryProject(id: string, name: string): Promise<boolean>;
  saveScopedMemory(id: string | null, key: string, value: string, kind: AgentMemoryKind, pinned: boolean, enabled: boolean,
    scope: string, project: string | null): Promise<string>;
  getMemory(): Promise<string>;
  reviewMemory(session: string, action: string): Promise<string>;
  officePreview(path: string, page: number): Promise<string>;
  searchChat(query: string): Promise<string>;
  chatAnchor(session: string, anchor: string): Promise<string>;
  toolPacks(): Promise<string>;
  setToolPack(id: string, mode: PackMode): Promise<string>;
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
  listAppCatalog(query: string | null): Promise<AgentAppCatalogRow[]>;
  listAppPlaybooks(): Promise<AgentAppPlaybook[]>;
  getAppPlaybookIcon(packageName: string): Promise<string | null>;
  startAppPlaybookLearning(packageName: string): Promise<AgentAppPlaybookLearning>;
  appPlaybookLearningStatus(): Promise<AgentAppPlaybookLearning | null>;
  stopAppPlaybookLearning(id: string): Promise<AgentAppPlaybookLearning | null>;
  saveAppPlaybook(payload: AgentAppPlaybookInput): Promise<AgentAppPlaybook>;
  deleteAppPlaybook(packageName: string): Promise<boolean>;
  setAppPlaybookPinned(packageName: string, pinned: boolean): Promise<AgentAppPlaybook>;
  listMcpCalls(): Promise<string>;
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
    headersJson: string | null,
  ): Promise<string>;
  setMcpNodeEnabled(id: string, enabled: boolean): Promise<string>;
  deleteMcpNode(id: string): Promise<boolean>;
  testMcpNode(id: string): Promise<string>;
  listWorkspaceFiles(relativePath: string | null): Promise<string>;
  readWorkspaceFile(relativePath: string): Promise<string>;
  readWorkspaceDocument(relativePath: string): Promise<string>;
  readWorkspacePptOutline(relativePath: string): Promise<string>;
  renderWorkspacePdfPages(relativePath: string, maxPages: number, startPage: number): Promise<string>;
  saveWorkspaceDocument(relativePath: string): Promise<string>;
  shareWorkspaceDocument(relativePath: string): Promise<void>;
  openWorkspaceDocument(relativePath: string): Promise<void>;
  writeWorkspaceFile(relativePath: string, content: string): Promise<string>;
  deleteWorkspaceFile(relativePath: string): Promise<boolean>;
  listSkills(): Promise<string>;
  listSkillsForBuddy(buddyId: string | null): Promise<string>;
  previewSkill(id: string): Promise<string>;
  previewSkillFile(uri: string): Promise<string>;
  previewSkillUrl(url: string): Promise<string>;
  installPreparedSkill(token: string, scope: AgentSkillScope, buddyId: string | null): Promise<string>;
  setSkillEnabled(id: string, enabled: boolean): Promise<string>;
  setSkillScope(id: string, scope: AgentSkillScope, buddyId: string | null): Promise<string>;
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
  manageScheduledTasks(op: string, input: string): Promise<string>;
  scheduleReminder(title: string, body: string, delaySeconds: number): Promise<string>;
  cancelReminder(id: string): Promise<boolean>;
  runLocalToolDirect(toolName: string, argsJson: string | null): Promise<string>;
  getPhoneCapabilities(): Promise<string>;
  isDefaultAssistant(): Promise<boolean>;
  openAssistantSettings(): Promise<void>;
  openAccessibilitySettings(): Promise<boolean>;
  openOverlaySettings(): Promise<boolean>;
  setOverlayTheme?(mode: string, brand: string): Promise<boolean>;
  openNotificationSettings(): Promise<boolean>;
  getRunKeepScreenOn(): Promise<boolean>;
  setRunKeepScreenOn(value: boolean): Promise<boolean>;
  isIgnoringBatteryOptimizations(): Promise<boolean>;
  openBatteryOptimizationSettings(): Promise<boolean>;
  getModelSettings(): Promise<string>;
  getAgentStepSettings(): Promise<string>;
  setAgentMaxSteps(value: number): Promise<string>;
  saveModelSettings(
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ): Promise<string>;
  clearModelSettings(): Promise<string>;
  listModelProfiles(): Promise<string>;
  saveModelProfile(
    id: string | null,
    name: string,
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
    clearKey: boolean,
    thinkingEffort: AgentThinkingEffort | null,
    activate: boolean,
  ): Promise<string>;
  selectModelProfile(id: string): Promise<string>;
  setProfileContextWindow(id: string, contextWindow: number): Promise<string>;
  deleteModelProfile(id: string): Promise<string>;
  saveModelProfileV2(payloadJson: string, apiKey: string | null, customHeaders: string | null): Promise<string>;
  selectProfileModel(id: string, model: string): Promise<string>;
  setProfileEnabledModels(id: string, enabledJson: string, availableJson: string | null): Promise<string>;
  fetchModelCatalog(
    profileId: string | null,
    protocol: AgentProtocol,
    baseUrl: string,
    apiKey: string | null,
    customHeaders: string | null,
  ): Promise<string>;
  setThinkingEffort(effort: AgentThinkingEffort): Promise<string>;
  setApprovalMode(mode: AgentApprovalMode): Promise<string>;
  setWeChatFileTransferAllowed(allowed: boolean): Promise<boolean>;
  setWebSearchMode(mode: AgentWebSearchMode): Promise<string>;
  getWebSearchSettings(): Promise<string>;
  saveWebSearchSettings(
    mode: AgentWebSearchMode,
    provider: AgentWebSearchProvider,
    customBaseUrl: string | null,
    apiKey: string | null,
    clearKey: boolean,
    allowPrivateSearxngHttp: boolean,
  ): Promise<string>;
  testWebSearch(
    provider: AgentWebSearchProvider,
    customBaseUrl: string | null,
    apiKey: string | null,
    allowPrivateSearxngHttp: boolean,
    query: string | null,
  ): Promise<string>;
  resumeRun(runId: string): Promise<string>;
  compactSession(): Promise<string>;
  setSessionProfile(sessionId: string, profileId: string | null): Promise<string>;
  scheduleSkillRoutine(
    skillSlug: string,
    title: string,
    prompt: string,
    delaySeconds: number,
    repeatDaily: boolean,
    dailyHour: number,
    dailyMinute: number,
  ): Promise<string>;
  consumePendingSkillLaunch(): Promise<string>;
  testModelConnection(
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ): Promise<string>;
  backgroundStatus(): Promise<string>;
  setBackgroundTcpKeepalive(enabled: boolean): Promise<string>;
  backgroundStart(): Promise<string>;
  backgroundLaunch(packageName: string): Promise<string>;
  backgroundStop(): Promise<string>;
  backgroundRetry(): Promise<string>;
  backgroundArm(): Promise<string>;
  backgroundOpenShizuku(): Promise<string>;
  backgroundStartDiscovery(): Promise<string>;
  backgroundStopDiscovery(): Promise<string>;
  backgroundStartPairingGuide(): Promise<string>;
  backgroundStopPairingGuide(): Promise<string>;
  backgroundPairWireless(pairCode: string, port: number): Promise<string>;
  backgroundConnectBuiltin(port: number): Promise<string>;
  openWirelessDebuggingSettings(): Promise<string>;
  openWifiSettings(): Promise<string>;
  backgroundFrame(): Promise<string | null>;
  backgroundForegroundApp?(): Promise<string>;
  backgroundAudioState?(): Promise<string>;
  backgroundSetAudioMuted?(muted: boolean): Promise<string>;
  backgroundInjectTap?(normalizedX: number, normalizedY: number, displayId: number): Promise<string>;
  backgroundInjectSwipe?(
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
    displayId: number,
  ): Promise<string>;
  backgroundInjectKey?(key: string, displayId: number): Promise<string>;
  buddyAction(session: string | null, action: string, input: string): Promise<string>;
  chooseBuddyTree(id: string): Promise<boolean>;
  chooseBuddyAvatar(id: string | null): Promise<string | null>;
  scopedOutputs(id: string): Promise<string>;
  getSoulPersona(): Promise<string>;
  saveSoulPersona(enabled: boolean, text: string): Promise<boolean>;
  chooseSoulDocument(text: string | null): Promise<string | boolean | null>;
  getBackgroundAutoStart(): Promise<string>;
  setBackgroundAutoStart(enabled: boolean): Promise<string>;
}

function native(): NativeAgent {
  const bridge = getOutpostAgentNative<NativeAgent>();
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

type ThreadControl = 'stop' | 'resumeHandoff' | 'handoffTakeOver' | 'handoffHandBack' | 'handoffFinishedMyself'
  | 'handoffSkip' | 'handoffResetDisplay' | 'handoffPauseToMain';

async function controlRun(action: ThreadControl, owner?: AgentSnapshot | null) {
  const bridge = native();
  return parse(owner?.threadId && owner.runId
    ? await bridge.controlThread(owner.threadId, owner.runId, action)
    : await bridge[action]());
}

/** P6 client: native owns the run; this object only reads snapshots and answers approvals. */
export function supportsFloatingCapsule(): boolean {
  return typeof getOutpostAgentNative<{ setFloatingCapsule?: unknown }>()?.setFloatingCapsule === 'function';
}

export const agentClient = {
  startInThread: async (threadId: string, goal: string, files: readonly AgentAttachment[], steerId?: string) =>
    parse(await native().startInThread(threadId, goal, files.length ? JSON.stringify(files) : null, steerId ?? null)),
  steer: async (goal: string, runId: string) => parse(await native().steer(goal, runId)),
  editQueuedMessage: async (threadId: string, itemId: string) => parse(await native().withdrawQueuedMessage(threadId, itemId)),
  promoteQueuedToSteer: async (threadId: string, itemId: string) => parse(await native().promoteQueuedToSteer(threadId, itemId)),
  withdrawThreadSteer: async (threadId: string, itemId: string) => parse(await native().withdrawThreadSteer(threadId, itemId)),
  withdrawSteer: async (id: string) => parse(await native().withdrawSteer(id)),
  snapshot: async () => parse(await native().snapshot()),
  startDemo: async () => parse(await native().startDemo()),
  startCloud: async (goal: string) => parse(await native().startCloud(goal)),
  startCloudWithAttachments: async (goal: string, attachments: readonly AgentAttachment[]) =>
    parse(
      await native().startCloudWithAttachments(
        goal,
        attachments.length > 0 ? JSON.stringify(attachments) : null,
      ),
    ),
  stageAttachments: async (
    items: Array<{ uri: string; name: string; size?: number; mime?: string; kind?: 'image' | 'file' }>,
  ) => JSON.parse(await native().stageAgentAttachments(JSON.stringify(items))) as AgentAttachment[],
  answerDataBrief: async (threadId: string, taskId: string, allow: boolean, args: object) =>
    parse(await native().answerDataBrief(threadId, taskId, allow, JSON.stringify(args))),
  removeStagedAttachment: async (id: string) => native().removeStagedAgentAttachment(id),
  renderPdfPages: async (localPath: string, maxPages = 15) =>
    JSON.parse(await native().renderAgentPdfPages(localPath, maxPages)) as AgentPdfRenderResult,
  decide: async (callId: string, digest: string, allow: boolean, owner?: AgentSnapshot | null) =>
    parse(owner?.threadId && owner.runId
      ? await native().decideInThread(owner.threadId, owner.runId, callId, digest, allow)
      : await native().decide(callId, digest, allow)),
  pause: async () => parse(await native().pause()),
  resume: async () => parse(await native().resume()),
  stop: (owner?: AgentSnapshot | null) => controlRun('stop', owner),
  resumeHandoff: (owner?: AgentSnapshot | null) => controlRun('resumeHandoff', owner),
  handoffTakeOver: (owner?: AgentSnapshot | null) => controlRun('handoffTakeOver', owner),
  handoffHandBack: (owner?: AgentSnapshot | null) => controlRun('handoffHandBack', owner),
  handoffFinishedMyself: (owner?: AgentSnapshot | null) => controlRun('handoffFinishedMyself', owner),
  handoffSkip: (owner?: AgentSnapshot | null) => controlRun('handoffSkip', owner),
  handoffResetDisplay: (owner?: AgentSnapshot | null) => controlRun('handoffResetDisplay', owner),
  handoffPauseToMain: (owner?: AgentSnapshot | null) => controlRun('handoffPauseToMain', owner),
  prepareSystemAuthorization: async () =>
    JSON.parse(await native().prepareSystemAuthorization()) as SystemAuthPreparation,
  backgroundTaskInfo: async (taskId: number) =>
    JSON.parse(await native().backgroundTaskInfo(taskId)) as BackgroundTaskInfo,
  backgroundSpillStatus: async () =>
    JSON.parse(await native().backgroundSpillStatus()) as BackgroundSpillStatus,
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
  deleteThreadMessage: async (index: number, role: AgentThreadMessage['role'], at: number, sessionId: string) =>
    JSON.parse(await native().deleteThreadMessage(index, role, at, sessionId)) as AgentThreadMessage[],
  clearThread: async () => parse(await native().clearThread()),
  bindMemoryProject: (id: string, name: string) => native().bindMemoryProject(id, name),
  getMemory: async (session?: string) => session
    ? (JSON.parse(await native().buddyAction(session, 'entries', '{}')).entries as AgentMemoryEntry[])
    : JSON.parse(await native().getMemory()) as AgentMemoryEntry[],
  reviewMemory: async (id: string, action: string) => JSON.parse(await native().reviewMemory(id, action)) as MemoryReview,
  officePreview: async (path: string, page: number) => JSON.parse(await native().officePreview(path, page)) as {pages: number; ink: number; image: string},
  searchChat: async (query: string) => JSON.parse(await native().searchChat(query)) as ChatHit[],
  chatAnchor: async (id: string, anchor: string) => JSON.parse(await native().chatAnchor(id, anchor)) as AgentThreadMessage[],
  toolPacks: async () => JSON.parse(await native().toolPacks()) as ToolPack[],
  setToolPack: async (id: string, mode: PackMode) => JSON.parse(await native().setToolPack(id, mode)) as ToolPack[],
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
    scope?: AgentMemoryEntry['scope'],
    project?: string,
    session?: string,
  ) =>
    JSON.parse(
      session ? await native().buddyAction(session, 'saveEntry', JSON.stringify({id, key, value, kind, pinned, enabled, scope, project})) :
      scope ? await native().saveScopedMemory(id, key, value, kind, pinned, enabled, scope, project ?? null) : await native().saveMemoryEntry(id, key, value, kind, pinned, enabled),
    ) as AgentMemoryEntry,
  deleteMemory: async (id: string, session?: string) => session
    ? Boolean(JSON.parse(await native().buddyAction(session, 'removeEntry', JSON.stringify({id}))).deleted)
    : native().deleteMemory(id),
  listAppCatalog: async (query: string | null = null) => native().listAppCatalog(query),
  listAppPlaybooks: async () => native().listAppPlaybooks(),
  getAppPlaybookIcon: async (packageName: string) => native().getAppPlaybookIcon(packageName),
  startAppPlaybookLearning: async (packageName: string) => native().startAppPlaybookLearning(packageName),
  appPlaybookLearningStatus: async () => native().appPlaybookLearningStatus(),
  stopAppPlaybookLearning: async (id: string) => native().stopAppPlaybookLearning(id),
  saveAppPlaybook: async (payload: AgentAppPlaybookInput) => native().saveAppPlaybook(payload),
  deleteAppPlaybook: async (packageName: string) => native().deleteAppPlaybook(packageName),
  setAppPlaybookPinned: async (packageName: string, pinned: boolean) =>
    native().setAppPlaybookPinned(packageName, pinned),
  listMcpCalls: async () => JSON.parse(await native().listMcpCalls()) as McpCallLogEntry[],
  listMcpNodes: async () => JSON.parse(await native().listMcpNodes()) as AgentMcpNode[],
  saveMcpNode: async (input: {
    id?: string | null;
    name: string;
    url: string;
    authToken?: string | null;
    clearToken?: boolean;
    headersJson?: string | null;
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
        input.headersJson ?? null,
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
  readWorkspaceDocument: async (relativePath: string) => native().readWorkspaceDocument(relativePath),
  readWorkspacePptOutline: async (relativePath: string) =>
    JSON.parse(await native().readWorkspacePptOutline(relativePath)) as AgentPptOutline,
  renderWorkspacePdfPages: async (relativePath: string, maxPages: number, startPage: number) =>
    JSON.parse(await native().renderWorkspacePdfPages(relativePath, maxPages, startPage)) as AgentPdfRenderResult,
  saveWorkspaceDocument: async (relativePath: string): Promise<AgentDocumentSaveResult> => {
    const bridge = native();
    if (Number(Platform.Version) < 29) {
      const granted = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.WRITE_EXTERNAL_STORAGE);
      if (granted !== PermissionsAndroid.RESULTS.GRANTED) {
        throw new Error('需要存储权限才能保存到「下载」');
      }
    }
    return JSON.parse(await bridge.saveWorkspaceDocument(relativePath)) as AgentDocumentSaveResult;
  },
  shareWorkspaceDocument: async (relativePath: string) => native().shareWorkspaceDocument(relativePath),
  openWorkspaceDocument: async (relativePath: string) => native().openWorkspaceDocument(relativePath),
  writeWorkspaceFile: async (relativePath: string, content: string) =>
    JSON.parse(await native().writeWorkspaceFile(relativePath, content)) as AgentWorkspaceFileContent,
  deleteWorkspaceFile: async (relativePath: string) =>
    native().deleteWorkspaceFile(relativePath),
  listSkills: async () => JSON.parse(await native().listSkills()) as AgentSkill[],
  listSkillsForBuddy: async (buddyId?: string | null) =>
    JSON.parse(await native().listSkillsForBuddy(buddyId ?? null)) as AgentSkill[],
  previewSkill: async (id: string) =>
    JSON.parse(await native().previewSkill(id)) as AgentSkillPreview,
  previewSkillFile: async (uri: string) =>
    JSON.parse(await native().previewSkillFile(uri)) as SkillImportPreview,
  previewSkillUrl: async (url: string) =>
    JSON.parse(await native().previewSkillUrl(url)) as SkillImportPreview,
  installPreparedSkill: async (token: string, scope: AgentSkillScope, buddyId?: string) =>
    JSON.parse(await native().installPreparedSkill(token, scope, buddyId ?? null)) as AgentSkill,
  setSkillEnabled: async (id: string, enabled: boolean) =>
    JSON.parse(await native().setSkillEnabled(id, enabled)) as AgentSkill,
  setSkillScope: async (id: string, scope: AgentSkillScope, buddyId?: string) =>
    JSON.parse(await native().setSkillScope(id, scope, buddyId ?? null)) as AgentSkill,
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
  quietHours: async (input?: { enabled: boolean; start: string; end: string }): Promise<{ enabled: boolean; start: string; end: string }> =>
    JSON.parse(await native().manageScheduledTasks(input ? 'saveQuietHours' : 'quietHours', JSON.stringify(input ?? {}))),
  listScheduledTasks: async (): Promise<AgentScheduledTask[]> =>
    JSON.parse(await native().manageScheduledTasks('list', '{}')).tasks,
  updateScheduledTask: async (
    op: 'create' | 'edit' | 'pause' | 'resume' | 'runNow' | 'delete',
    input: { id?: string; title?: string; goal?: string; kind?: AgentScheduledTask['kind'];
      schedule?: AgentTaskSchedule; condition?: AgentScheduledCondition | null },
  ): Promise<AgentScheduledTask> => JSON.parse(await native().manageScheduledTasks(op, JSON.stringify(input))).task,
  scheduleReminder: async (title: string, body: string, delaySeconds: number) =>
    JSON.parse(await native().scheduleReminder(title, body, delaySeconds)) as AgentReminder,
  cancelReminder: async (id: string) => native().cancelReminder(id),
  runLocalToolDirect: async (toolName: string, args?: Record<string, unknown>) =>
    JSON.parse(
      await native().runLocalToolDirect(toolName, args ? JSON.stringify(args) : null),
    ) as AgentLocalToolResult,
  isDefaultAssistant: async () => native().isDefaultAssistant(),
  openAssistantSettings: async () => native().openAssistantSettings(),
  getPhoneCapabilities: async () =>
    JSON.parse(await native().getPhoneCapabilities()) as PhoneCapabilities,
  openAccessibilitySettings: async () => native().openAccessibilitySettings(),
  openOverlaySettings: async () => native().openOverlaySettings(),
  setOverlayTheme: async (mode: string, brand: string) => {
    const mod = getOutpostAgentNative<Partial<NativeAgent>>();
    if (mod && typeof mod.setOverlayTheme === 'function') {
      return mod.setOverlayTheme(mode, brand);
    }
    return false;
  },
  openNotificationSettings: async () => native().openNotificationSettings(),
  getRunKeepScreenOn: () => native().getRunKeepScreenOn(),
  setRunKeepScreenOn: (value: boolean) => native().setRunKeepScreenOn(value),
  isIgnoringBatteryOptimizations: () => native().isIgnoringBatteryOptimizations(),
  openBatteryOptimizationSettings: async () => native().openBatteryOptimizationSettings(),
  getModelSettings: async () => parseSettings(await native().getModelSettings()),
  getAgentStepSettings: async () => JSON.parse(await native().getAgentStepSettings()) as AgentStepSettings,
  setAgentMaxSteps: async (value: number) => JSON.parse(await native().setAgentMaxSteps(value)) as AgentStepSettings,
  saveModelSettings: async (
    protocol: AgentProtocol,
    baseUrl: string,
    model: string,
    apiKey: string | null,
  ) => parseSettings(await native().saveModelSettings(protocol, baseUrl, model, apiKey)),
  clearModelSettings: async () => parseSettings(await native().clearModelSettings()),
  listModelProfiles: async () =>
    JSON.parse(await native().listModelProfiles()) as AgentModelProfilesState,
  saveModelProfile: async (input: {
    id?: string | null;
    name: string;
    protocol: AgentProtocol;
    baseUrl: string;
    model: string;
    apiKey?: string | null;
    clearKey?: boolean;
    thinkingEffort?: AgentThinkingEffort | null;
    activate?: boolean;
  }) =>
    JSON.parse(
      await native().saveModelProfile(
        input.id ?? null,
        input.name,
        input.protocol,
        input.baseUrl,
        input.model,
        input.apiKey ?? null,
        Boolean(input.clearKey),
        input.thinkingEffort ?? 'auto',
        input.activate ?? true,
      ),
    ) as AgentModelProfilesState,
  selectModelProfile: async (id: string) =>
    JSON.parse(await native().selectModelProfile(id)) as AgentModelProfilesState,
  saveModelProfileV2: async (input: {
    id?: string | null;
    name: string;
    protocol: AgentProtocol;
    baseUrl: string;
    model: string;
    apiKey?: string | null;
    clearKey?: boolean;
    customHeaders?: string | null;
    clearHeaders?: boolean;
    thinkingEffort?: AgentThinkingEffort | null;
    activate?: boolean;
    enabledModels?: string[];
    availableModels?: string[];
  }) =>
    JSON.parse(
      await native().saveModelProfileV2(
        JSON.stringify({
          id: input.id ?? null,
          name: input.name,
          protocol: input.protocol,
          baseUrl: input.baseUrl,
          model: input.model,
          clearKey: Boolean(input.clearKey),
          clearHeaders: Boolean(input.clearHeaders),
          thinkingEffort: input.thinkingEffort ?? 'auto',
          activate: input.activate ?? true,
          ...(input.enabledModels ? { enabledModels: input.enabledModels } : {}),
          ...(input.availableModels ? { availableModels: input.availableModels } : {}),
        }),
        input.apiKey ?? null,
        input.customHeaders ?? null,
      ),
    ) as AgentModelProfilesState,
  selectProfileModel: async (id: string, model: string) =>
    JSON.parse(await native().selectProfileModel(id, model)) as AgentModelProfilesState,
  setProfileEnabledModels: async (
    id: string,
    enabledModels: string[],
    availableModels?: string[],
  ) =>
    JSON.parse(
      await native().setProfileEnabledModels(
        id,
        JSON.stringify(enabledModels),
        availableModels ? JSON.stringify(availableModels) : null,
      ),
    ) as AgentModelProfilesState,
  fetchModelCatalog: async (input: {
    profileId?: string | null;
    protocol: AgentProtocol;
    baseUrl: string;
    apiKey?: string | null;
    customHeaders?: string | null;
  }) =>
    JSON.parse(
      await native().fetchModelCatalog(
        input.profileId ?? null,
        input.protocol,
        input.baseUrl,
        input.apiKey ?? null,
        input.customHeaders ?? null,
      ),
    ) as AgentModelCatalogResult,
  setProfileContextWindow: async (id: string, contextWindow: number | null) =>
    JSON.parse(
      await native().setProfileContextWindow(id, contextWindow ?? 0),
    ) as AgentModelProfilesState,
  deleteModelProfile: async (id: string) =>
    JSON.parse(await native().deleteModelProfile(id)) as AgentModelProfilesState,
  setThinkingEffort: async (effort: AgentThinkingEffort) =>
    JSON.parse(await native().setThinkingEffort(effort)) as AgentModelProfilesState,
  setApprovalMode: async (mode: AgentApprovalMode) =>
    JSON.parse(await native().setApprovalMode(mode)) as AgentModelProfilesState,
  setWeChatFileTransferAllowed: (allowed: boolean) => native().setWeChatFileTransferAllowed(allowed),
  setWebSearchMode: async (mode: AgentWebSearchMode) =>
    JSON.parse(await native().setWebSearchMode(mode)) as AgentModelProfilesState,
  getWebSearchSettings: async () =>
    JSON.parse(await native().getWebSearchSettings()) as AgentWebSearchSettings,
  saveWebSearchSettings: async (input: {
    mode: AgentWebSearchMode;
    provider: AgentWebSearchProvider;
    customBaseUrl?: string | null;
    apiKey?: string | null;
    clearKey?: boolean;
    allowPrivateSearxngHttp?: boolean;
  }) =>
    JSON.parse(
      await native().saveWebSearchSettings(
        input.mode,
        input.provider,
        input.customBaseUrl ?? null,
        input.apiKey ?? null,
        Boolean(input.clearKey),
        Boolean(input.allowPrivateSearxngHttp),
      ),
    ) as AgentWebSearchSettings,
  testWebSearch: async (input: {
    provider: AgentWebSearchProvider;
    customBaseUrl?: string | null;
    apiKey?: string | null;
    allowPrivateSearxngHttp?: boolean;
    query?: string | null;
  }) =>
    JSON.parse(
      await native().testWebSearch(
        input.provider,
        input.customBaseUrl ?? null,
        input.apiKey ?? null,
        Boolean(input.allowPrivateSearxngHttp),
        input.query ?? null,
      ),
    ) as AgentWebSearchTestResult,
  resumeRun: async (runId: string) => parse(await native().resumeRun(runId)),
  compactSession: async () =>
    JSON.parse(await native().compactSession()) as AgentCompactResult,
  setSessionProfile: async (sessionId: string, profileId: string | null) =>
    JSON.parse(await native().setSessionProfile(sessionId, profileId)) as AgentSessionsState,
  scheduleSkillRoutine: async (input: {
    skillSlug: string;
    title: string;
    prompt: string;
    delaySeconds?: number | null;
    repeatDaily?: boolean;
    dailyHour?: number | null;
    dailyMinute?: number | null;
  }) =>
    JSON.parse(
      await native().scheduleSkillRoutine(
        input.skillSlug,
        input.title,
        input.prompt,
        input.delaySeconds ?? -1,
        Boolean(input.repeatDaily),
        input.dailyHour ?? -1,
        input.dailyMinute ?? -1,
      ),
    ) as AgentReminder,
  consumePendingSkillLaunch: async (): Promise<AgentPendingSkillLaunch | null> => {
    const raw = await native().consumePendingSkillLaunch();
    if (!raw) return null;
    return JSON.parse(raw) as AgentPendingSkillLaunch;
  },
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
  setBackgroundTcpKeepalive: async (enabled: boolean) =>
    JSON.parse(await native().setBackgroundTcpKeepalive(enabled)) as BackgroundDisplayStatus,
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
  backgroundStartDiscovery: async () =>
    JSON.parse(await native().backgroundStartDiscovery()) as BackgroundDisplayStatus,
  backgroundStopDiscovery: async () =>
    JSON.parse(await native().backgroundStopDiscovery()) as BackgroundDisplayStatus,
  backgroundStartPairingGuide: async () =>
    JSON.parse(await native().backgroundStartPairingGuide()) as BackgroundDisplayStatus,
  backgroundStopPairingGuide: async () =>
    JSON.parse(await native().backgroundStopPairingGuide()) as BackgroundDisplayStatus,
  backgroundPairWireless: async (pairCode: string, port = -1) =>
    JSON.parse(await native().backgroundPairWireless(pairCode, port)) as BackgroundDisplayStatus,
  backgroundConnectBuiltin: async (port = -1) =>
    JSON.parse(await native().backgroundConnectBuiltin(port)) as BackgroundDisplayStatus,
  openWirelessDebuggingSettings: async () =>
    JSON.parse(await native().openWirelessDebuggingSettings()) as WirelessPairingSettingsResult,
  openWifiSettings: async () =>
    JSON.parse(await native().openWifiSettings()) as { opened: boolean },
  backgroundFrame: async () => native().backgroundFrame(),
  backgroundForegroundApp: async (): Promise<BackgroundForegroundApp> => {
    const fn = native().backgroundForegroundApp;
    if (!fn) return { displayId: -1, packageName: null, label: null };
    return JSON.parse(await fn()) as BackgroundForegroundApp;
  },
  backgroundAudioState: async (): Promise<BackgroundAudioState> => {
    const fn = native().backgroundAudioState;
    if (!fn) return { supported: false, muted: false, packageName: null };
    return JSON.parse(await fn()) as BackgroundAudioState;
  },
  backgroundSetAudioMuted: async (muted: boolean): Promise<BackgroundAudioState> => {
    const fn = native().backgroundSetAudioMuted;
    if (!fn) return { supported: false, muted: false, packageName: null };
    return JSON.parse(await fn(muted)) as BackgroundAudioState;
  },
  backgroundInjectTap: async (normalizedX: number, normalizedY: number, displayId: number): Promise<BackgroundDirectInputResult> => {
    const fn = native().backgroundInjectTap;
    if (!fn) return { ok: false, code: 'UNSUPPORTED', message: '当前版本不支持直接点击注入。' };
    return JSON.parse(await fn(normalizedX, normalizedY, displayId)) as BackgroundDirectInputResult;
  },
  backgroundInjectSwipe: async (
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
    displayId: number,
  ): Promise<BackgroundDirectInputResult> => {
    const fn = native().backgroundInjectSwipe;
    if (!fn) return { ok: false, code: 'UNSUPPORTED', message: '当前版本不支持直接滑动注入。' };
    return JSON.parse(await fn(fromX, fromY, toX, toY, durationMs, displayId)) as BackgroundDirectInputResult;
  },
  backgroundInjectKey: async (key: 'back', displayId: number): Promise<BackgroundDirectInputResult> => {
    const fn = native().backgroundInjectKey;
    if (!fn) return { ok: false, code: 'UNSUPPORTED', message: '当前版本不支持直接按键注入。' };
    return JSON.parse(await fn(key, displayId)) as BackgroundDirectInputResult;
  },
  buddy: async <T,>(session: string | null, action: string, input: object = {}): Promise<T> =>
    JSON.parse(await native().buddyAction(session, action, JSON.stringify(input))) as T,
  getWelcomeCache: async (sessionId: string | null, refresh = false): Promise<WelcomeCachePayload> =>
    JSON.parse(
      await native().buddyAction(sessionId, 'welcomeCache', JSON.stringify({ refresh })),
    ) as WelcomeCachePayload,
  chooseBuddyTree: (id: string) => native().chooseBuddyTree(id),
  chooseBuddyAvatar: (id: string | null) => native().chooseBuddyAvatar(id),
  scopedOutputs: async (id: string): Promise<AgentDeliverable[]> => JSON.parse(await native().scopedOutputs(id)),
  getSoulPersona: async (): Promise<SoulPersona> => JSON.parse(await native().getSoulPersona()),
  saveSoulPersona: (enabled: boolean, text: string) => native().saveSoulPersona(enabled, text),
  chooseSoulDocument: (text: string | null) => native().chooseSoulDocument(text),
  getBackgroundAutoStart: async () =>
    JSON.parse(await native().getBackgroundAutoStart()) as BackgroundAutoStart,
  setBackgroundAutoStart: async (enabled: boolean) =>
    JSON.parse(await native().setBackgroundAutoStart(enabled)) as BackgroundAutoStart,
  subscribeStream: (listener: (event: AgentStreamEvent) => void): (() => void) => {
    const bridge = getOutpostAgentNative<NativeAgent>();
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
  subscribePhoneCapabilities: (listener: (capabilities: PhoneCapabilities) => void): (() => void) => {
    if (Platform.OS !== 'android' || typeof NativeEventEmitter !== 'function') {
      return () => undefined;
    }
    const emitter = new NativeEventEmitter();
    const subscription = emitter.addListener(AGENT_CAPABILITIES_EVENT, (raw: unknown) => {
      if (typeof raw !== 'string') return;
      try {
        listener(JSON.parse(raw) as PhoneCapabilities);
      } catch {
        // Ignore malformed payloads; explicit getPhoneCapabilities fetches remain authoritative.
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
