export type CallState = 'Idle' | 'Connecting' | 'Listening' | 'Thinking' | 'Speaking' | 'Ended' | 'Error';
export interface VoiceSnapshot {
  id: number; state: CallState; muted: boolean; speaker: boolean; elapsed: number; level: number;
  partial: string; spokenLine?: string; captions: string[]; status: string; sessionId: string;
}
export function callActive(state: CallState) { return ['Connecting', 'Listening', 'Thinking', 'Speaking'].includes(state); }
export function showsCallButton(available: boolean, text: string, attachments: number, sending: boolean) {
  return available && !text.trim() && attachments === 0 && !sending;
}
export function callTime(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return [Math.floor(seconds / 60), seconds % 60].map(value => String(value).padStart(2, '0')).join(':');
}
export const callLabels: Record<CallState, string> = {
  Idle: '准备通话', Connecting: '正在连接', Listening: '正在聆听', Thinking: '正在思考', Speaking: '正在播报', Ended: '通话结束', Error: '通话暂不可用',
};
