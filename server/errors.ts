/** Every expected failure. The code is a stable contract for clients and agents. */
export type ErrorCode =
  | 'VALIDATION' | 'UNAUTHENTICATED' | 'FORBIDDEN' | 'NOT_FOUND' | 'CONFLICT' | 'RATE_LIMITED'
  | 'ALLERGEN_BLOCKED' | 'DIET_BLOCKED' | 'RESTAURANT_CLOSED' | 'OUT_OF_DELIVERY_AREA'
  | 'CART_EMPTY' | 'CART_RESTAURANT_CONFLICT' | 'QUANTITY_LIMIT' | 'OVER_REQUESTED_LIMIT'
  | 'CONFIRMATION_INVALID' | 'CONFIRMATION_EXPIRED' | 'CONFIRMATION_USED' | 'CONFIRMATION_STALE'
  | 'SECOND_CONFIRMATION_REQUIRED' | 'NOT_CANCELLABLE';

const STATUS: Partial<Record<ErrorCode, number>> = {
  VALIDATION: 400, UNAUTHENTICATED: 401, FORBIDDEN: 403, NOT_FOUND: 404, RATE_LIMITED: 429,
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }

  get status(): number {
    return STATUS[this.code] ?? 409;
  }

  toJSON() {
    return { error: { code: this.code, message: this.message, ...this.details } };
  }
}
