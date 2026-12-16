import type { GoogleIdentity } from '@peepo/core';
import { Prisma, type Db } from '@peepo/db';

/** The Google account's email is already registered to a different Google subject. */
export class AccountEmailConflict extends Error {
  constructor() {
    super('Account email is already in use');
    this.name = 'AccountEmailConflict';
  }
}

/** Creates the user on first sign-in and refreshes profile fields after that. Accounts are never merged. */
export async function upsertGoogleUser(db: Db, identity: GoogleIdentity) {
  const data = {
    email: identity.email,
    name: identity.name,
    avatarUrl: identity.avatarUrl,
  };
  const existing = await db.user.findUnique({ where: { googleSubject: identity.sub } });
  try {
    if (existing) {
      return await db.user.update({ where: { id: existing.id }, data });
    }
    return await db.user.create({ data: { ...data, googleSubject: identity.sub } });
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw new AccountEmailConflict();
    }
    throw err;
  }
}
