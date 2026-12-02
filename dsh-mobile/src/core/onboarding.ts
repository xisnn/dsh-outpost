export const ONBOARDING_KEY = ['rurea', 'onboarding', 'v1'].join('.');
export const steps = ['welcome', 'model', 'phone'] as const;
export type OnboardingStep = typeof steps[number];
export type Progress = OnboardingStep | 'done';

export function resumeOnboarding(saved: string | null, configured: boolean, phoneReady: boolean): Progress {
  if (saved === 'done') return 'done';
  if (configured) return phoneReady ? 'done' : 'phone';
  return saved === 'model' || saved === 'phone' ? saved : 'welcome';
}
export function advanceOnboarding(step: OnboardingStep, defer = false): Progress {
  if (defer || step === 'phone') return 'done';
  return step === 'welcome' ? 'model' : 'phone';
}
export function greeting(hour: number): string {
  if (hour >= 5 && hour < 12) return '早上好';
  if (hour >= 12 && hour < 18) return '下午好';
  return '晚上好';
}
