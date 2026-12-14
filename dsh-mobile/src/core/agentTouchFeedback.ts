import { useEffect, useState } from 'react';
import { NativeEventEmitter, Platform } from 'react-native';
import { getOutpostAgentNative } from './outpostBridge';
import { mergeTouchFeedbackEvents, normalizeTouchFeedbackEvent, type AgentTouchFeedbackEvent } from './touchFeedback';

export function subscribeAgentTouchFeedback(listener: (event: AgentTouchFeedbackEvent) => void): () => void {
  const bridge = getOutpostAgentNative();
  if (Platform.OS !== 'android' || !bridge || typeof NativeEventEmitter !== 'function') return () => undefined;
  const subscription = new NativeEventEmitter(bridge as never).addListener('agentTouchFeedback', (raw: unknown) => {
    try { const event = normalizeTouchFeedbackEvent(typeof raw === 'string' ? JSON.parse(raw) : raw); if (event) listener(event); }
    catch { /* Malformed telemetry never affects tool execution. */ }
  });
  return () => subscription.remove();
}

export function useAgentTouchFeedback(displayId: number): AgentTouchFeedbackEvent[] {
  const [events, setEvents] = useState<AgentTouchFeedbackEvent[]>([]);
  useEffect(() => subscribeAgentTouchFeedback(event => {
    if (event.displayId === displayId) setEvents(current => mergeTouchFeedbackEvents(current, [event]));
  }), [displayId]);
  useEffect(() => {
    const timer = setInterval(() => setEvents(current => mergeTouchFeedbackEvents(current, [])), 120);
    return () => clearInterval(timer);
  }, []);
  return events;
}
