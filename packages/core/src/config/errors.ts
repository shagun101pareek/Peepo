import { ERROR_HTTP_STATUS, type ErrorCode } from '@peepo/shared';

/**
 * An error that is safe to show to the client: its code, message and details go into the API
 * error envelope. Anything that is not an AppError becomes a generic 500 INTERNAL.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: unknown;

  constructor(code: ErrorCode, message: string, options?: { details?: unknown; cause?: unknown }) {
    super(message, options?.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.code = code;
    this.status = ERROR_HTTP_STATUS[code];
    this.details = options?.details;
  }
}

export const notFound = (message = 'Not found') => new AppError('NOT_FOUND', message);
export const forbidden = (message = 'Forbidden') => new AppError('FORBIDDEN', message);
export const unauthenticated = (message = 'Authentication required') =>
  new AppError('UNAUTHENTICATED', message);
export const conflict = (message: string, details?: unknown) =>
  new AppError('CONFLICT', message, { details });
export const validationError = (message: string, details?: unknown) =>
  new AppError('VALIDATION_ERROR', message, { details });
