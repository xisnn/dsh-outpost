import React, { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { AgentApprovalCard } from './AgentApprovalCard';
import { haptic } from '../design/haptics';
import {
  APPROVAL_BACKGROUND_LOST_TEXT,
  isApprovalAllowBlocked,
  type AgentApproval,
} from '../core/agent';
import {
  approvalRemainingMs,
  formatApprovalCountdown,
  isApprovalAllowDisabled,
  isApprovalExpired,
} from '../core/agentApproval';

const isAppForeground = () => AppState.currentState === 'active';

export function AgentApprovalPrompt({
  pending,
  active,
  busy,
  backgroundBusy,
  onDecide,
  onRetryBackground,
}: {
  pending: AgentApproval;
  active: boolean;
  busy: boolean;
  backgroundBusy: boolean;
  onDecide: (approval: AgentApproval, allow: boolean) => Promise<void>;
  onRetryBackground: () => Promise<void>;
}) {
  const [approvalNow, setApprovalNow] = useState(() => Date.now());
  const allowBlocked = isApprovalAllowBlocked(pending);

  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      if (!isAppForeground()) return;
      const now = Date.now();
      setApprovalNow(now);
      const remaining = approvalRemainingMs(pending, now);
      if (remaining) timer = setTimeout(tick, ((remaining - 1) % 1000) + 1);
    };
    tick();
    return () => clearTimeout(timer);
  }, [active, pending.expiresAt]);

  return (
    <AgentApprovalCard
      approval={pending}
      busy={busy}
      backgroundBusy={backgroundBusy}
      allowDisabled={isApprovalAllowDisabled(pending, approvalNow)}
      approvalExpired={isApprovalExpired(pending, approvalNow)}
      allowBlocked={allowBlocked}
      countdownText={formatApprovalCountdown(pending, approvalNow)}
      expiredWarningText="审批已超时失效，本次操作不会执行。"
      backgroundBlockedText={`${APPROVAL_BACKGROUND_LOST_TEXT}先重试后台屏，或拒绝这次操作。`}
      onAllow={() => { haptic('tap'); void onDecide(pending, true); }}
      onReject={() => { haptic('reject'); void onDecide(pending, false); }}
      onRetryBackground={allowBlocked ? () => void onRetryBackground() : undefined}
    />
  );
}
