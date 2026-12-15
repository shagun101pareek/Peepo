import type { ErrorRequestHandler, RequestHandler, Response } from 'express';
import { AppError, notFound, toLoggableError } from '@peepo/core';
import type { ErrorEnvelope } from '@peepo/shared';
import { ZodError } from 'zod';

/** Errors thrown by Express's body parser carry a `type` and a 4xx `status`. */
interface BodyParserError extends Error {
  type: string;
  status: number;
}

function isBodyParserError(err: unknown): err is BodyParserError {
  return (
    err instanceof Error &&
    typeof (err as Partial<BodyParserError>).type === 'string' &&
    typeof (err as Partial<BodyParserError>).status === 'number'
  );
}

/** Converts anything thrown into an AppError that is safe to send to the client. */
export function toAppError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  if (err instanceof ZodError) {
    // Paths and messages only. Zod 4 issues do not carry the input value unless asked to.
    const details = err.issues.map((i) => ({ path: i.path.map(String), message: i.message }));
    return new AppError('VALIDATION_ERROR', 'Request validation failed', { details });
  }
  if (isBodyParserError(err)) {
    if (err.type === 'entity.too.large') {
      return new AppError('PAYLOAD_TOO_LARGE', 'Request body too large');
    }
    if (err.status >= 400 && err.status < 500) {
      return new AppError('VALIDATION_ERROR', 'Malformed request body');
    }
  }
  return new AppError('INTERNAL', 'Internal server error', { cause: err });
}

function send(res: Response, err: AppError): void {
  const body: ErrorEnvelope = { error: { code: err.code, message: err.message } };
  if (err.details !== undefined) body.error.details = err.details;
  res.status(err.status).json(body);
}

export const notFoundHandler: RequestHandler = (_req, _res, next) => {
  next(notFound('Route not found'));
};

/**
 * Central error handler: always answers with the error envelope (ARCHITECTURE.md §11).
 * Stack traces and internal messages are logged (through toLoggableError) and never sent.
 */
export const errorHandler: ErrorRequestHandler = (err, req, res, next) => {
  if (res.headersSent) {
    // Too late to send an envelope; let Express close the connection.
    next(err);
    return;
  }
  const appError = toAppError(err);
  if (appError.status >= 500) {
    req.log.error({ err: toLoggableError(err) }, 'request failed');
  }
  send(res, appError);
};
