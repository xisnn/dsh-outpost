import {getOutpostAgentNative} from './outpostBridge';

export interface MiniAppSummary {
  id: string;
  name: string;
  icon: string;
  description: string;
  version: number;
}
export interface MiniAppData {
  kv: Record<string, unknown>;
  records: Array<{id: string; at: number; value: unknown}>;
}

interface MiniAppNative {
  manageMiniApp(op: string, id: string): Promise<string>;
  transferMiniApp(id: string | null): Promise<string | null>;
}

const native = (): MiniAppNative => getOutpostAgentNative<MiniAppNative>()!;

export const miniApps = {
  list: async (): Promise<MiniAppSummary[]> => JSON.parse(await native().manageMiniApp('list', '')),
  data: async (id: string): Promise<MiniAppData> => JSON.parse(await native().manageMiniApp('data', id)),
  change: (op: 'clear' | 'delete', id: string): Promise<string> => native().manageMiniApp(op, id),
  transfer: (id: string | null): Promise<string | null> => native().transferMiniApp(id),
};
