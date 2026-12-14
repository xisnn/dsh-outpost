import type { AgentAttachment, AgentSkill } from './agent';
import { getOutpostAgentNative } from './outpostBridge';

export type TeachConditions = { startCondition: string; postCheck: string; stopCondition: string };
export type TeachState =
  | { phase: 'idle' | 'recording' | 'paused' }
  | { phase: 'review'; id: string; source: 'demonstrated'; goal: string; steps: (TeachConditions & { packageName: string; text: string; tool?: string })[] };

export type OverlayAction =
  | { route: 'teach' | 'attention' | 'compose' | 'arc_voice' | 'mini_apps' | 'voice_settings' | 'voice_permission' | 'people' }
  | { route: 'assistant'; text?: string }
  | { route: 'voice_draft' | 'voice_send'; text: string }
  | { route: 'tray_draft'; sessionId: string; text?: string; attachments: AgentAttachment[] };

type RureaR21Bridge = {
  teachRurea?(action: string, value: string | null, edits: string | null): Promise<string>;
  confirmOverlayDataNotice?(): void;
  takeRureaOverlayAction?(room: number, textRoom: number): Promise<string | null>;
};

const getBridge = () => getOutpostAgentNative<RureaR21Bridge>();

export const supportsTeachRurea = Boolean(getBridge()?.teachRurea);

async function teach<T>(action: string, value: string | null = null, edits: string | null = null): Promise<T> {
  const bridge = getBridge();
  if (!bridge?.teachRurea) throw new Error('此版本暂不支持示范学习');
  return JSON.parse(await bridge.teachRurea(action, value, edits)) as T;
}

export const rureaR21 = {
  teachState: () => teach<TeachState>('state'),
  startTeach: (goal: string) => teach<TeachState>('start', goal),
  finishTeach: () => teach<TeachState>('finish'),
  discardTeach: () => teach<TeachState>('discard'),
  saveTeach: (id: string, edits: (string | (TeachConditions & { text: string }) | null)[]) => teach<AgentSkill>('save', id, JSON.stringify(edits)),
  confirmOverlayDataNotice: () => getBridge()?.confirmOverlayDataNotice?.(),
  takeOverlayAction: async (room: number, textRoom: number): Promise<OverlayAction | null> => {
    const raw = await getBridge()?.takeRureaOverlayAction?.(room, textRoom);
    return raw ? JSON.parse(raw) as OverlayAction : null;
  },
};
