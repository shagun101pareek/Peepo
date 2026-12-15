import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Logger } from '@peepo/core';
import { pinoHttp } from 'pino-http';

export const REQUEST_ID_HEADER = 'X-Request-Id';

/** Paths without the query string. OAuth `code`/`state` and any future tokens arrive in queries. */
function pathOnly(url: string | undefined): string {
  if (url === undefined) return '';
  const q = url.indexOf('?');
  return q === -1 ? url : url.slice(0, q);
}

/**
 * Assigns a request id and logs one line per request.
 *
 * The id is always generated here. An incoming X-Request-Id is ignored: a client-chosen id
 * could collide with another request's or be used to inject misleading log entries.
 * The id is returned in the X-Request-Id response header so users can quote it in bug reports.
 *
 * The request log contains method, path (no query string) and status only. Headers (cookies,
 * Authorization) and bodies never reach the log.
 */
export function requestContext(logger: Logger) {
  return pinoHttp({
    logger,
    genReqId: (_req: IncomingMessage, res: ServerResponse) => {
      const id = randomUUID();
      res.setHeader(REQUEST_ID_HEADER, id);
      return id;
    },
    // Railway probes /health/live constantly; logging it would drown everything else.
    autoLogging: { ignore: (req) => pathOnly(req.url) === '/health/live' },
    customLogLevel: (_req, res, err) => {
      if (err !== undefined || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    serializers: {
      req: (req: { id: unknown; method: string; url: string }) => ({
        id: req.id,
        method: req.method,
        path: pathOnly(req.url),
      }),
      res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
    },
    wrapSerializers: false,
  });
}
