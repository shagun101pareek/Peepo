import type { Request, Response } from 'express';
import { Router } from 'express';
import {
  GMAIL_SCOPE,
  GoogleApiError,
  LOGIN_SCOPES,
  OAuthStateError,
  gmailRedirectUri,
  issueOAuthState,
  loginRedirectUri,
  oauthStatesMatch,
  openOAuthState,
  type TokenKeyring,
} from '@peepo/core';
import type { Db } from '@peepo/db';
import {
  clearOAuthCookie,
  clearSessionCookie,
  oauthCookieName,
  readCookie,
  sessionCookieName,
  setOAuthCookie,
  setSessionCookie,
} from '../auth/cookies.ts';
import { OAuthFlowError } from '../auth/flow-error.ts';
import { createSession, resolveSession, revokeSession } from '../auth/sessions.ts';
import { AccountEmailConflict, upsertGoogleUser } from '../auth/users.ts';
import type { GoogleClient } from '../google/client.ts';
import { connectGmail, type MailboxDeps } from '../mailboxes/service.ts';

export interface AuthRouteDeps {
  db: Db;
  google: GoogleClient;
  tokenKeys: TokenKeyring;
  oauthSecret: Buffer;
  clientId: string;
  appOrigin: string;
  secure: boolean;
  logger: MailboxDeps['logger'];
  now: () => Date;
  /** Shared with mailbox routes so connect can start import. */
  mailboxDeps?: MailboxDeps;
}

/** Browser sign-in and sign-out. Failures redirect with a short code; they do not return Google's text. */
export function authRouter(deps: AuthRouteDeps): Router {
  const router = Router();

  router.get('/google/start', (_req, res, next) => {
    try {
      const issued = issueOAuthState({ purpose: 'login' }, deps.oauthSecret, deps.now().getTime());
      setOAuthCookie(res, deps.secure, issued.sealed);
      res.redirect(302, authorize(deps, issued, 'login'));
    } catch (err) {
      next(err);
    }
  });

  router.get('/google/callback', (req, res, next) => {
    void handleLoginCallback(deps, req, res).catch((err: unknown) => finishLogin(err, res, next));
  });

  router.post('/logout', (req, res, next) => {
    void revokeSession(
      { db: deps.db, now: deps.now },
      readCookie(req, sessionCookieName(deps.secure)),
    )
      .then(() => {
        clearSessionCookie(res, deps.secure);
        res.status(204).end();
      })
      .catch(next);
  });

  return router;
}

/** Gmail consent. Mounted under `/mailboxes` so the connect URL matches the architecture. */
export function gmailConnectRouter(deps: AuthRouteDeps): Router {
  const router = Router();
  const mailboxDeps: MailboxDeps = deps.mailboxDeps ?? {
    db: deps.db,
    google: deps.google,
    tokenKeys: deps.tokenKeys,
    logger: deps.logger,
    now: deps.now,
  };

  router.get('/gmail/connect', (req, res, next) => {
    void startGmailConnect(deps, req, res).catch(next);
  });

  router.get('/gmail/callback', (req, res, next) => {
    void handleGmailCallback(deps, mailboxDeps, req, res).catch((err: unknown) =>
      finishGmail(err, res, next),
    );
  });

  return router;
}

function authorize(
  deps: AuthRouteDeps,
  issued: { state: string; codeChallenge: string },
  purpose: 'login' | 'gmail',
): string {
  if (purpose === 'login') {
    return deps.google.authorizationUrl({
      clientId: deps.clientId,
      redirectUri: loginRedirectUri(deps.appOrigin),
      state: issued.state,
      codeChallenge: issued.codeChallenge,
      scopes: LOGIN_SCOPES,
      accessType: 'online',
      prompt: 'select_account',
    });
  }
  return deps.google.authorizationUrl({
    clientId: deps.clientId,
    redirectUri: gmailRedirectUri(deps.appOrigin),
    state: issued.state,
    codeChallenge: issued.codeChallenge,
    scopes: [GMAIL_SCOPE],
    accessType: 'offline',
    prompt: 'consent',
    includeGrantedScopes: true,
  });
}

async function handleLoginCallback(
  deps: AuthRouteDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const sealed = readCookie(req, oauthCookieName(deps.secure));
  clearOAuthCookie(res, deps.secure);
  if (queryValue(req.query['error']) === 'access_denied') throw new OAuthFlowError('denied');
  if (sealed === undefined) throw new OAuthFlowError('unavailable');
  const opened = openOAuthState(
    sealed,
    deps.oauthSecret,
    { purpose: 'login' },
    deps.now().getTime(),
  );
  const state = queryValue(req.query['state']);
  const code = queryValue(req.query['code']);
  if (state === undefined || code === undefined || !oauthStatesMatch(opened.state, state)) {
    throw new OAuthFlowError('unavailable');
  }
  const tokens = await deps.google.exchangeCode({
    code,
    codeVerifier: opened.codeVerifier,
    redirectUri: loginRedirectUri(deps.appOrigin),
  });
  if (tokens.idToken === null) throw new OAuthFlowError('unavailable');
  const identity = await deps.google.verifyIdToken(tokens.idToken);
  const user = await upsertGoogleUser(deps.db, identity);
  const session = await createSession({ db: deps.db, now: deps.now }, user.id);
  setSessionCookie(res, deps.secure, session.token);
  res.redirect(302, '/mailboxes');
}

async function startGmailConnect(deps: AuthRouteDeps, req: Request, res: Response): Promise<void> {
  const session = await resolveSession(
    { db: deps.db, now: deps.now },
    readCookie(req, sessionCookieName(deps.secure)),
  );
  if (session === undefined) {
    res.redirect(302, '/sign-in');
    return;
  }
  const issued = issueOAuthState(
    { purpose: 'gmail', userId: session.userId },
    deps.oauthSecret,
    deps.now().getTime(),
  );
  setOAuthCookie(res, deps.secure, issued.sealed);
  res.redirect(302, authorize(deps, issued, 'gmail'));
}

async function handleGmailCallback(
  deps: AuthRouteDeps,
  mailboxDeps: MailboxDeps,
  req: Request,
  res: Response,
): Promise<void> {
  const sealed = readCookie(req, oauthCookieName(deps.secure));
  clearOAuthCookie(res, deps.secure);
  const session = await resolveSession(
    { db: deps.db, now: deps.now },
    readCookie(req, sessionCookieName(deps.secure)),
  );
  if (session === undefined) {
    res.redirect(302, '/sign-in');
    return;
  }
  if (queryValue(req.query['error']) === 'access_denied') throw new OAuthFlowError('denied');
  if (sealed === undefined) throw new OAuthFlowError('unavailable');
  const opened = openOAuthState(
    sealed,
    deps.oauthSecret,
    { purpose: 'gmail', userId: session.userId },
    deps.now().getTime(),
  );
  const state = queryValue(req.query['state']);
  const code = queryValue(req.query['code']);
  if (state === undefined || code === undefined || !oauthStatesMatch(opened.state, state)) {
    throw new OAuthFlowError('unavailable');
  }
  const tokens = await deps.google.exchangeCode({
    code,
    codeVerifier: opened.codeVerifier,
    redirectUri: gmailRedirectUri(deps.appOrigin),
  });
  await connectGmail(mailboxDeps, session.userId, tokens);
  res.redirect(302, '/mailboxes');
}

function finishLogin(err: unknown, res: Response, next: (err: unknown) => void): void {
  if (res.headersSent) return;
  if (err instanceof AccountEmailConflict) {
    res.redirect(302, '/sign-in?error=account');
    return;
  }
  if (err instanceof OAuthFlowError) {
    res.redirect(302, `/sign-in?error=${err.code}`);
    return;
  }
  if (err instanceof GoogleApiError || err instanceof OAuthStateError) {
    res.redirect(302, '/sign-in?error=unavailable');
    return;
  }
  next(err);
}

function finishGmail(err: unknown, res: Response, next: (err: unknown) => void): void {
  if (res.headersSent) return;
  if (err instanceof OAuthFlowError) {
    res.redirect(302, `/mailboxes?error=${err.code}`);
    return;
  }
  if (err instanceof GoogleApiError || err instanceof OAuthStateError) {
    res.redirect(302, '/mailboxes?error=unavailable');
    return;
  }
  next(err);
}

function queryValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
