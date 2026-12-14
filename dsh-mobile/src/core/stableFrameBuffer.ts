export type FrameSlot = 0 | 1;

export interface StableFrameBuffer {
  slots: readonly [string | null, string | null];
  activeSlot: FrameSlot | null;
  pendingSlot: FrameSlot | null;
  queuedFrame: string | null;
}

export function stableFrameUri(frame: string): string {
  if (frame.startsWith('data:')) return frame;
  const mime = frame.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
  return `data:${mime};base64,${frame}`;
}

export function createStableFrameBuffer(): StableFrameBuffer {
  return { slots: [null, null], activeSlot: null, pendingSlot: null, queuedFrame: null };
}

function loadFrame(state: StableFrameBuffer, frame: string, slot: FrameSlot): StableFrameBuffer {
  const slots: [string | null, string | null] = [...state.slots];
  slots[slot] = frame;
  return { ...state, slots, pendingSlot: slot, queuedFrame: null };
}

export function receiveStableFrame(state: StableFrameBuffer, frame: string): StableFrameBuffer {
  if (state.activeSlot !== null && frame === state.slots[state.activeSlot]) {
    return { ...state, pendingSlot: null, queuedFrame: null };
  }
  if (state.pendingSlot === null) {
    return loadFrame(state, frame, state.activeSlot === 0 ? 1 : 0);
  }
  if (frame === state.slots[state.pendingSlot]) return { ...state, queuedFrame: null };
  if (frame === state.queuedFrame) return state;
  return { ...state, queuedFrame: frame };
}

export function completeStableFrame(state: StableFrameBuffer, slot: FrameSlot, frame: string): StableFrameBuffer {
  if (state.pendingSlot !== slot || state.slots[slot] !== frame) return state;
  const activated = { ...state, activeSlot: slot, pendingSlot: null };
  return state.queuedFrame === null ? activated : loadFrame(activated, state.queuedFrame, slot === 0 ? 1 : 0);
}

export function failStableFrame(state: StableFrameBuffer, slot: FrameSlot, frame: string): StableFrameBuffer {
  if (state.pendingSlot !== slot || state.slots[slot] !== frame) return state;
  const slots: [string | null, string | null] = [...state.slots];
  slots[slot] = null;
  const failed = { ...state, slots, pendingSlot: null };
  return state.queuedFrame === null
    ? { ...failed, queuedFrame: null }
    : loadFrame(failed, state.queuedFrame, state.activeSlot === 0 ? 1 : 0);
}
