import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';

export type SandboxTimeoutProfile = 'short' | 'standard' | 'long';

export interface SandboxPackStatus {
  installed: boolean;
  executionAvailable?: boolean;
  abi: string;
  id?: string | null;
  version?: string | null;
  sizeBytes: number;
  usedBytes?: number;
  maxSizeBytes?: number;
  networkAllowed: boolean;
  timeoutProfile: SandboxTimeoutProfile;
  paused?: boolean;
  manifestSource?: string | null;
  builtIn?: boolean;
  builtInError?: string | null;
  state?: string;
  code?: string | null;
  message?: string | null;
}

export interface SandboxExecutionLog {
  id?: string;
  command: string;
  exitCode?: number | null;
  durationMs?: number;
  createdAt?: number;
  outputCount?: number;
  errorCode?: string | null;
}

export interface SandboxSelfTestResult {
  ok: boolean;
  code: string;
  abi?: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  durationMs?: number;
}

export interface SandboxExecResponse {
  code: string;
  status: string;
  exitCode?: number | null;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  producedFiles?: string[];
}

export interface SandboxDownloadProgress {
  bytes: number;
  total: number;
}

type SandboxBridge = {
  sandboxOpenTerminal?: (palette: Record<string, string>, dark: boolean) => Promise<boolean>;
  sandboxStatus?: () => Promise<string>;
  sandboxConfigurePack?: (manifest: string) => Promise<string>;
  sandboxDownloadPack?: (manifest?: string) => Promise<string>;
  sandboxCancelDownload?: () => Promise<boolean | string>;
  sandboxImportPack?: (manifest?: string) => Promise<string>;
  sandboxImportPackUri?: (uri: string, manifest?: string) => Promise<string>;
  sandboxUninstallPack?: () => Promise<string>;
  sandboxResetBuiltIn?: () => Promise<string>;
  sandboxSetNetworkAllowed?: (enabled: boolean) => Promise<string>;
  sandboxSetTimeoutProfile?: (profile: SandboxTimeoutProfile) => Promise<string>;
  sandboxSelfTest?: () => Promise<string>;
  sandboxLogs?: () => Promise<string>;
  sandboxExec?: (command: string, timeoutMs: number, networkAllowed: boolean, unattended: boolean) => Promise<string>;
};

function bridge(): SandboxBridge {
  if (Platform.OS !== 'android') throw new Error('SANDBOX_UNSUPPORTED');
  const value = NativeModules.RureaSandbox as SandboxBridge | undefined;
  if (!value) throw new Error('SANDBOX_UNSUPPORTED');
  return value;
}

function parse<T>(raw: string | T): T {
  if (typeof raw !== 'string') return raw;
  return JSON.parse(raw) as T;
}

export const sandboxClient = {
  openTerminal: async (palette: Record<string, string>, dark: boolean) => {
    const fn = bridge().sandboxOpenTerminal;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return fn(palette, dark);
  },
  status: async (): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxStatus;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn());
  },
  configurePack: async (manifest: string): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxConfigurePack;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(manifest));
  },
  download: async (manifest?: string): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxDownloadPack;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(manifest));
  },
  cancelDownload: async (): Promise<boolean> => {
    const fn = bridge().sandboxCancelDownload;
    if (!fn) return false;
    const result = await fn();
    return typeof result === 'boolean' ? result : Boolean(parse<{ ok?: boolean }>(result).ok);
  },
  importPack: async (manifest?: string): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxImportPack;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(manifest));
  },
  importPackUri: async (uri: string, manifest?: string): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxImportPackUri;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(uri, manifest));
  },
  uninstall: async (): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxUninstallPack;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn());
  },
  resetBuiltIn: async (): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxResetBuiltIn ?? bridge().sandboxUninstallPack;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn());
  },
  setNetworkAllowed: async (enabled: boolean): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxSetNetworkAllowed;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(enabled));
  },
  setTimeoutProfile: async (profile: SandboxTimeoutProfile): Promise<SandboxPackStatus> => {
    const fn = bridge().sandboxSetTimeoutProfile;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxPackStatus>(await fn(profile));
  },
  selfTest: async (): Promise<SandboxSelfTestResult> => {
    const fn = bridge().sandboxSelfTest;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxSelfTestResult>(await fn());
  },
  logs: async (): Promise<SandboxExecutionLog[]> => {
    const fn = bridge().sandboxLogs;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxExecutionLog[]>(await fn());
  },
  exec: async (
    command: string,
    options?: { timeoutMs?: number; networkAllowed?: boolean; unattended?: boolean },
  ): Promise<SandboxExecResponse> => {
    const fn = bridge().sandboxExec;
    if (!fn) throw new Error('SANDBOX_UNSUPPORTED');
    return parse<SandboxExecResponse>(
      await fn(
        command,
        options?.timeoutMs ?? 30_000,
        options?.networkAllowed ?? false,
        options?.unattended ?? false,
      ),
    );
  },
  subscribeProgress: (listener: (progress: SandboxDownloadProgress) => void): (() => void) => {
    if (Platform.OS !== 'android' || !DeviceEventEmitter?.addListener) return () => {};
    const sub = DeviceEventEmitter.addListener('rureaSandboxProgress', (event: SandboxDownloadProgress) => {
      if (event && typeof event.bytes === 'number') listener(event);
    });
    return () => sub.remove();
  },
};
