import React, { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { AgentStreamingBubble } from './AgentStreamingBubble';
import {
  advanceRevealedLength,
  safeSlice,
  TYPEWRITER_TICK_MS,
  type StreamingBubbleState,
} from '../core/agentStream';

const isAppForeground = () => AppState.currentState === 'active';

export function AgentStreamingReply({
  bubble,
  latestEventSummary,
  active,
  stopDisabled,
  reduceMotion,
  avatarValue,
  settledLabel,
  onStop,
  onAdvance,
}: {
  bubble: StreamingBubbleState;
  latestEventSummary: string | null;
  active: boolean;
  stopDisabled: boolean;
  reduceMotion: boolean;
  avatarValue?: string;
  settledLabel?: string;
  onStop: () => void;
  onAdvance: () => void;
}) {
  const targetLen = bubble.targetText.length;
  const instantReveal = reduceMotion || bubble.mode === 'settling' || bubble.mode === 'stopping';
  const [revealedLen, setRevealedLen] = useState(() => advanceRevealedLength(0, targetLen, instantReveal));
  const text = instantReveal ? bubble.targetText : safeSlice(bubble.targetText, revealedLen);

  useEffect(() => {
    if (instantReveal || revealedLen > targetLen) {
      setRevealedLen(targetLen);
      return;
    }
    if (!active || revealedLen === targetLen) return;
    const timer = setTimeout(() => {
      if (isAppForeground()) {
        setRevealedLen((current) => advanceRevealedLength(current, targetLen, false));
      }
    }, TYPEWRITER_TICK_MS);
    return () => clearTimeout(timer);
  }, [active, instantReveal, revealedLen, targetLen]);

  useEffect(() => {
    if (active && text.length > 0) onAdvance();
  }, [active, onAdvance, text.length]);

  if (bubble.mode === 'hidden') return null;
  const statusLabel =
    bubble.mode === 'settling' && settledLabel
      ? settledLabel
      : latestEventSummary && bubble.mode === 'working'
        ? `${bubble.statusLabel} · ${latestEventSummary}`
        : bubble.statusLabel;
  return (
    <AgentStreamingBubble
      mode={bubble.mode}
      statusLabel={statusLabel}
      text={text}
      showCursor={bubble.showCursor}
      canStop={bubble.canStop}
      stopDisabled={stopDisabled}
      reduceMotion={reduceMotion || !active}
      avatarValue={avatarValue}
      onStop={onStop}
    />
  );
}
