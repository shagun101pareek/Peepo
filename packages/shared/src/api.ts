import { z } from 'zod';

/** Machine-readable error codes and the HTTP status each one maps to (ARCHITECTURE.md §11). */
export const ERROR_HTTP_STATUS = {
  VALIDATION_ERROR: 400,
  UNAUTHENTICATED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  PAYLOAD_TOO_LARGE: 413,
  RATE_LIMITED: 429,
  INTERNAL: 500,
  SERVICE_UNAVAILABLE: 503,
} as const;

export type ErrorCode = keyof typeof ERROR_HTTP_STATUS;
export const ErrorCode = z.enum(Object.keys(ERROR_HTTP_STATUS) as [ErrorCode, ...ErrorCode[]]);

export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.unknown().optional(),
  }),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelope>;

export const PaginationQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().min(1).max(512).optional(),
});
export type PaginationQuery = z.infer<typeof PaginationQuery>;

export function paginated<T extends z.ZodType>(item: T) {
  return z.object({
    items: z.array(item),
    nextCursor: z.string().nullable(),
  });
}

export const ResolveReviewRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('ATTACH'), applicationId: z.uuid() }).strict(),
  z.object({ action: z.literal('CREATE') }).strict(),
  z.object({ action: z.literal('DISMISS') }).strict(),
]);
export type ResolveReviewRequest = z.infer<typeof ResolveReviewRequest>;

export const MergeApplicationRequest = z
  .object({
    sourceApplicationId: z.uuid(),
  })
  .strict();
export type MergeApplicationRequest = z.infer<typeof MergeApplicationRequest>;

export const MoveEventRequest = z
  .object({
    targetApplicationId: z.uuid().nullable(),
  })
  .strict();
export type MoveEventRequest = z.infer<typeof MoveEventRequest>;

export const ReviewListQuery = z
  .object({
    status: z.enum(['PENDING', 'ATTACHED', 'CREATED_NEW', 'DISMISSED']).default('PENDING'),
  })
  .strict();
export type ReviewListQuery = z.infer<typeof ReviewListQuery>;

/** GET /api/v1/meta: deployment identity, used to verify the same-origin proxy path. */
export const MetaResponse = z.object({
  service: z.literal('api'),
  version: z.string().min(1),
  commit: z.string().nullable(),
});
export type MetaResponse = z.infer<typeof MetaResponse>;
