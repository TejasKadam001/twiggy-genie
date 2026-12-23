/** Above this total, one "yes" is not enough. Fixed by the brief. */
export const HIGH_VALUE_LIMIT = 2000;

export type StepUpReason = 'above_2000' | 'over_budget';

export function stepUpReasons(total: number, budget: number | null): StepUpReason[] {
  const reasons: StepUpReason[] = [];
  if (total > HIGH_VALUE_LIMIT) reasons.push('above_2000');
  if (budget !== null && total > budget) reasons.push('over_budget');
  return reasons;
}

export const rupees = (amount: number): string => `₹${amount.toLocaleString('en-IN')}`;

export function explainStepUp(reasons: readonly StepUpReason[], total: number, budget: number | null): string {
  const parts: string[] = [];
  if (reasons.includes('above_2000')) parts.push(`above the ${rupees(HIGH_VALUE_LIMIT)} limit`);
  if (reasons.includes('over_budget') && budget !== null) parts.push(`over the ${rupees(budget)} budget`);
  return `${rupees(total)} is ${parts.join(' and ')}`;
}
