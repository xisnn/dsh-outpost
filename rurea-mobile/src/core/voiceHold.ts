export type VoiceHoldZone = 'idle' | 'listening' | 'release_to_send' | 'release_to_cancel';
export type VoiceHoldRelease = 'fill_draft' | 'send' | 'cancel';

export const VOICE_SEND_DISTANCE = 56;
export const VOICE_CANCEL_DISTANCE = 136;

export function voiceHoldZone(startY: number, currentY: number): VoiceHoldZone {
  const rise = startY - currentY;
  if (rise >= VOICE_CANCEL_DISTANCE) return 'release_to_cancel';
  if (rise >= VOICE_SEND_DISTANCE) return 'release_to_send';
  return 'listening';
}

export function releaseVoiceHold(zone: VoiceHoldZone): VoiceHoldRelease {
  if (zone === 'release_to_send') return 'send';
  if (zone === 'listening') return 'fill_draft';
  return 'cancel';
}

export function appendVoiceTranscript(draft: string, transcript: string, maxLength: number): string {
  const text = transcript.trim();
  if (!text) return draft;
  const separator = draft && !/\s$/.test(draft) ? ' ' : '';
  return (draft + separator + text).slice(0, maxLength).replace(/[\uD800-\uDBFF]$/, '');
}
