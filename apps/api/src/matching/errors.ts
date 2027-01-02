import { AppError, conflict, notFound, validationError } from '@peepo/core';
import { MatchPersistError } from '@peepo/db';

export function toMatchingAppError(err: unknown): never {
  if (!(err instanceof MatchPersistError)) throw err;
  switch (err.code) {
    case 'review_not_found':
    case 'application_not_found':
    case 'event_not_found':
    case 'email_not_found':
    case 'user_not_found':
      throw notFound(err.message);
    case 'review_resolved':
    case 'review_event_conflict':
    case 'application_merged':
    case 'invalid_merge':
    case 'invalid_move':
    case 'event_voided':
      throw conflict(err.message);
    case 'missing_company':
    case 'invalid_extraction':
    case 'invalid_review':
    case 'invalid_category':
      throw validationError(err.message);
    case 'tenant_mismatch':
      throw notFound(err.message);
    default:
      throw new AppError('INTERNAL', 'Internal server error', { cause: err });
  }
}
