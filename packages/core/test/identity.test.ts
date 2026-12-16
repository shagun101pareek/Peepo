import { describe, expect, it } from 'vitest';
import { readGoogleIdentity } from '../src/index.ts';

const claims = {
  iss: 'https://accounts.google.com',
  sub: 'google-subject-1',
  email: 'Ada@Example.com',
  email_verified: true,
  name: 'Ada',
  picture: 'https://example.com/a.png',
};

describe('Google identity claims', () => {
  it('lowercases the email and keeps name and avatar', () => {
    expect(readGoogleIdentity(claims)).toEqual({
      sub: 'google-subject-1',
      email: 'ada@example.com',
      name: 'Ada',
      avatarUrl: 'https://example.com/a.png',
    });
  });

  it('rejects an unverified email, a foreign issuer, and a missing subject', () => {
    expect(readGoogleIdentity({ ...claims, email_verified: false })).toBeUndefined();
    expect(readGoogleIdentity({ ...claims, iss: 'https://evil.example' })).toBeUndefined();
    expect(readGoogleIdentity({ ...claims, sub: '' })).toBeUndefined();
    expect(readGoogleIdentity(undefined)).toBeUndefined();
  });
});
