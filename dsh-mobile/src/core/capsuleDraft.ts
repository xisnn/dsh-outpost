import type { AgentAttachment } from './agent';

/** A capture stays paired with its summary when a user removes or sends attachments. */
export function mergeCapsuleAttachments(current: readonly AgentAttachment[], incoming: readonly AgentAttachment[]) {
  const ids = new Set(current.map(item => item.id));
  return [...current, ...incoming.filter(item => !ids.has(item.id))];
}
