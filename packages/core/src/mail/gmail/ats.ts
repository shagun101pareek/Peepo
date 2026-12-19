/**
 * Sender domains used in pass-A (high-signal) Gmail discovery.
 * Keep this list conservative; unusual ATS mail is still caught by pass B.
 */
export const ATS_SENDER_DOMAINS = [
  'greenhouse.io',
  'mail.greenhouse.io',
  'lever.co',
  'hire.lever.co',
  'myworkdayjobs.com',
  'myworkday.com',
  'ashbyhq.com',
  'smartrecruiters.com',
  'icims.com',
  'jobvite.com',
  'taleo.net',
  'successfactors.com',
  'workablemail.com',
  'breezy.hr',
  'recruitee.com',
  'personio.de',
  'teamtailor.com',
  'rippling.com',
  'greenhouse-mail.io',
] as const;
