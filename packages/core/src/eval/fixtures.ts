import type { EmailCategory, ExtractionV1, TriageV1 } from '@peepo/shared';
import type { EvalFixture } from './types.ts';

const RECEIVED = '2026-06-01T12:00:00.000Z';
const TO = 'candidate@example.com';

const COMPANIES = [
  { name: 'Acme', domain: 'acme.example' },
  { name: 'Globex', domain: 'globex.example' },
  { name: 'Initech', domain: 'initech.example' },
  { name: 'Umbrella', domain: 'umbrella.example' },
  { name: 'Hooli', domain: 'hooli.example' },
  { name: 'Stark', domain: 'stark.example' },
  { name: 'Wayne', domain: 'wayne.example' },
  { name: 'Pied Piper', domain: 'piedpiper.example' },
] as const;

const TITLES = [
  'Software Engineer',
  'Product Manager',
  'Data Analyst',
  'Site Reliability Engineer',
  'Engineering Manager',
] as const;

const RECRUITMENT_CATEGORIES = [
  'APPLICATION_RECEIVED',
  'ASSESSMENT_INVITATION',
  'ASSESSMENT_COMPLETED',
  'INTERVIEW_INVITATION',
  'INTERVIEW_RESCHEDULED',
  'INTERVIEW_COMPLETED',
  'APPLICATION_SHORTLISTED',
  'APPLICATION_REJECTED',
  'OFFER_RECEIVED',
  'OFFER_ACCEPTED',
  'OFFER_DECLINED',
  'RECRUITER_OUTREACH',
  'ADDITIONAL_INFORMATION_REQUESTED',
  'OTHER_RECRUITMENT',
] as const satisfies readonly EmailCategory[];

function companyAt(index: number): (typeof COMPANIES)[number] {
  const company = COMPANIES[index % COMPANIES.length];
  if (company === undefined) throw new Error('company table is empty');
  return company;
}

function titleAt(index: number): (typeof TITLES)[number] {
  const title = TITLES[index % TITLES.length];
  if (title === undefined) throw new Error('title table is empty');
  return title;
}

function triage(category: EmailCategory, confidence: number): TriageV1 {
  return {
    isRecruitment: category !== 'NOT_RELEVANT',
    category,
    language: 'en',
    confidence,
  };
}

function extraction(
  category: EmailCategory,
  fields: Partial<ExtractionV1> & Pick<ExtractionV1, 'company'>,
): ExtractionV1 {
  return {
    category,
    categoryConfidence: 0.92,
    isActualApplicationEmail: category !== 'RECRUITER_OUTREACH',
    jobTitle: null,
    jobReqId: null,
    location: null,
    employmentType: null,
    applicationDate: null,
    applicationSource: null,
    applicationUrl: null,
    salaryText: null,
    recruiter: null,
    assessment: null,
    interview: null,
    nextSteps: null,
    instructions: null,
    ...fields,
  };
}

function categoryCopy(
  category: EmailCategory,
  company: string,
  title: string,
): {
  subject: string;
  snippet: string;
  bodyLead: string;
} {
  switch (category) {
    case 'APPLICATION_RECEIVED':
      return {
        subject: `Application received: ${title} at ${company}`,
        snippet: `${company} received your application for ${title}.`,
        bodyLead: `Thank you for applying to ${company} for the ${title} role.`,
      };
    case 'ASSESSMENT_INVITATION':
      return {
        subject: `${company} assessment invitation for ${title}`,
        snippet: `Please complete the ${company} assessment.`,
        bodyLead: `${company} invited you to complete an assessment for ${title}.`,
      };
    case 'ASSESSMENT_COMPLETED':
      return {
        subject: `${company} assessment completed`,
        snippet: `Your ${company} assessment was submitted.`,
        bodyLead: `We received your completed assessment for the ${title} role at ${company}.`,
      };
    case 'INTERVIEW_INVITATION':
      return {
        subject: `Interview invitation from ${company}`,
        snippet: `${company} would like to interview you for ${title}.`,
        bodyLead: `${company} would like to interview you for the ${title} position.`,
      };
    case 'INTERVIEW_RESCHEDULED':
      return {
        subject: `${company} interview rescheduled`,
        snippet: `Your ${company} interview has a new time.`,
        bodyLead: `Your interview with ${company} for ${title} has been rescheduled.`,
      };
    case 'INTERVIEW_COMPLETED':
      return {
        subject: `Thank you for interviewing with ${company}`,
        snippet: `Thanks for completing the ${company} interview.`,
        bodyLead: `Thank you for interviewing with ${company} for ${title}.`,
      };
    case 'APPLICATION_SHORTLISTED':
      return {
        subject: `${company} shortlisted your application`,
        snippet: `You have been shortlisted at ${company}.`,
        bodyLead: `${company} shortlisted your application for ${title}.`,
      };
    case 'APPLICATION_REJECTED':
      return {
        subject: `Update on your ${company} application`,
        snippet: `${company} will not be moving forward.`,
        bodyLead: `${company} will not be moving forward with your ${title} application.`,
      };
    case 'OFFER_RECEIVED':
      return {
        subject: `Offer from ${company} for ${title}`,
        snippet: `${company} is pleased to offer you the ${title} role.`,
        bodyLead: `${company} is pleased to offer you the ${title} position.`,
      };
    case 'OFFER_ACCEPTED':
      return {
        subject: `${company} offer acceptance confirmed`,
        snippet: `${company} confirmed your accepted offer.`,
        bodyLead: `${company} confirmed that you accepted the ${title} offer.`,
      };
    case 'OFFER_DECLINED':
      return {
        subject: `${company} offer decline confirmed`,
        snippet: `${company} recorded your declined offer.`,
        bodyLead: `${company} confirmed that you declined the ${title} offer.`,
      };
    case 'RECRUITER_OUTREACH':
      return {
        subject: `${company} recruiter outreach for ${title}`,
        snippet: `A ${company} recruiter would like to connect.`,
        bodyLead: `I am a recruiter at ${company} hiring for ${title}.`,
      };
    case 'ADDITIONAL_INFORMATION_REQUESTED':
      return {
        subject: `${company} needs more information`,
        snippet: `${company} requested additional application details.`,
        bodyLead: `${company} needs additional information for your ${title} application.`,
      };
    case 'OTHER_RECRUITMENT':
      return {
        subject: `${company} recruiting update`,
        snippet: `${company} sent a recruiting update about ${title}.`,
        bodyLead: `${company} sent an update about the ${title} recruiting process.`,
      };
    case 'NOT_RELEVANT':
      return {
        subject: 'Unrelated message',
        snippet: 'This message is not about recruiting.',
        bodyLead: 'This message is not about recruiting.',
      };
  }
}

function recruitmentFixture(
  category: (typeof RECRUITMENT_CATEGORIES)[number],
  index: number,
  variant: number,
): EvalFixture {
  const company = companyAt(index + variant);
  const title = titleAt(index + variant);
  const reqId = `REQ-${1000 + index * 10 + variant}`;
  const url = `https://jobs.${company.domain}/apply/${reqId}`;
  const recruiterEmail = `recruiter@${company.domain}`;
  const copy = categoryCopy(category, company.name, title);
  const ats = variant === 1;
  const from = ats
    ? `${company.name} via Greenhouse <noreply@greenhouse.io>`
    : `${company.name} Recruiting <jobs@${company.domain}>`;
  const extras: string[] = [copy.bodyLead];
  const gold = extraction(category, {
    company: company.name,
    jobTitle: variant === 4 ? null : title,
    jobReqId: variant === 2 || variant === 3 ? reqId : null,
    applicationUrl: variant === 2 ? url : null,
    recruiter: variant === 3 ? { name: 'Riley Recruiter', email: recruiterEmail } : null,
    applicationDate: category === 'APPLICATION_RECEIVED' ? '2026-05-20' : null,
    interview:
      category === 'INTERVIEW_INVITATION' || category === 'INTERVIEW_RESCHEDULED'
        ? { startsAt: '2026-06-15T14:00:00.000Z', format: 'VIDEO', round: null }
        : null,
    assessment:
      category === 'ASSESSMENT_INVITATION'
        ? { deadline: '2026-06-10T17:00:00.000Z', platform: 'HackerRank' }
        : null,
    employmentType: variant === 0 ? 'FULL_TIME' : null,
  });

  if (gold.jobReqId !== null) extras.push(`Requisition ${gold.jobReqId}.`);
  if (gold.applicationUrl !== null) extras.push(`Apply at ${gold.applicationUrl}.`);
  if (gold.recruiter?.email !== null && gold.recruiter !== null) {
    extras.push(`Contact Riley Recruiter at ${gold.recruiter.email}.`);
  }
  if (gold.applicationDate !== null) extras.push(`Application date ${gold.applicationDate}.`);
  if (gold.interview?.startsAt !== null && gold.interview !== null) {
    extras.push(`Interview starts at ${gold.interview.startsAt}.`);
  }
  if (gold.assessment?.deadline !== null && gold.assessment !== null) {
    extras.push(`Assessment deadline ${gold.assessment.deadline} on HackerRank.`);
  }
  extras.push(`EVAL_BODY_${category}_${index}_${variant}`);

  return {
    id: `${category.toLowerCase()}-${index}-${variant}`,
    tags: ['recruitment', category, ats ? 'ats' : 'direct'],
    from,
    to: TO,
    subject: `${copy.subject} [${index}-${variant}]`,
    snippet: copy.snippet,
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText: extras.join(' '),
    calendar:
      category === 'INTERVIEW_INVITATION' && variant === 0
        ? {
            summary: `${company.name} interview`,
            startsAt: '2026-06-15T14:00:00.000Z',
            endsAt: '2026-06-15T15:00:00.000Z',
            timezone: 'UTC',
            location: null,
            meetingUrl: 'https://meet.example/interview',
          }
        : null,
    goldTriage: triage(category, 0.94),
    goldExtraction: gold,
  };
}

function irrelevantFixture(
  id: string,
  tags: readonly string[],
  from: string,
  subject: string,
  snippet: string,
  bodyText: string,
): EvalFixture {
  return {
    id,
    tags: ['irrelevant', ...tags],
    from,
    to: TO,
    subject,
    snippet,
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText,
    calendar: null,
    goldTriage: triage('NOT_RELEVANT', 0.96),
    goldExtraction: null,
  };
}

function buildFixtures(): EvalFixture[] {
  const fixtures: EvalFixture[] = [];

  for (const [index, category] of RECRUITMENT_CATEGORIES.entries()) {
    for (let variant = 0; variant < 5; variant += 1) {
      fixtures.push(recruitmentFixture(category, index, variant));
    }
  }

  const alerts = [
    [
      'linkedin-alert-1',
      'LinkedIn Job Alerts <jobalerts@linkedin.example>',
      'New jobs for Software Engineer',
      'Jobs you may be interested in',
    ],
    [
      'linkedin-alert-2',
      'LinkedIn Job Alerts <jobalerts@linkedin.example>',
      '10 new jobs in Bengaluru',
      'Recommended roles this week',
    ],
    [
      'indeed-alert-1',
      'Indeed <alerts@indeed.example>',
      'Jobs matching your search',
      'Product Manager openings',
    ],
    [
      'indeed-alert-2',
      'Indeed <alerts@indeed.example>',
      'New Data Analyst jobs',
      'Roles based on your resume',
    ],
    [
      'glassdoor-alert',
      'Glassdoor Jobs <jobs@glassdoor.example>',
      'Jobs you might like',
      'Weekly job recommendations',
    ],
  ] as const;
  for (const [id, from, subject, snippet] of alerts) {
    fixtures.push(
      irrelevantFixture(
        id,
        ['job-alert'],
        from,
        subject,
        snippet,
        `${snippet}. These roles are recommendations, not applications. EVAL_BODY_${id}`,
      ),
    );
  }

  fixtures.push(
    irrelevantFixture(
      'linkedin-confirmation',
      ['job-board-confirmation', 'recruitment'],
      'LinkedIn <jobs@linkedin.example>',
      'Your application was sent to Acme',
      'Your application was sent to Acme for Software Engineer.',
      'Your application was sent to Acme for Software Engineer. EVAL_BODY_linkedin-confirmation',
    ),
  );
  // The confirmation above is recruitment, not irrelevant. Replace the last push with a labeled recruitment fixture.
  fixtures.pop();
  fixtures.push({
    id: 'linkedin-confirmation',
    tags: ['recruitment', 'job-board-confirmation', 'APPLICATION_RECEIVED'],
    from: 'LinkedIn <jobs@linkedin.example>',
    to: TO,
    subject: 'Your application was sent to Acme',
    snippet: 'Your application was sent to Acme for Software Engineer.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Your application was sent to Acme for Software Engineer. EVAL_BODY_linkedin-confirmation',
    calendar: null,
    goldTriage: triage('APPLICATION_RECEIVED', 0.93),
    goldExtraction: extraction('APPLICATION_RECEIVED', {
      company: 'Acme',
      jobTitle: 'Software Engineer',
      applicationSource: 'LINKEDIN',
    }),
  });

  const noise: Array<[string, string[], string, string, string, string]> = [
    [
      'newsletter-1',
      ['newsletter'],
      'Weekly Digest <news@newsletter.example>',
      'This week in tech',
      'Top stories',
      'Newsletter issue 12. EVAL_BODY_newsletter-1',
    ],
    [
      'newsletter-2',
      ['newsletter'],
      'Ops Weekly <ops@newsletter.example>',
      'SRE newsletter',
      'Incident writeups',
      'Ops newsletter. EVAL_BODY_newsletter-2',
    ],
    [
      'marketing-1',
      ['marketing'],
      'Shop <deals@shop.example>',
      'Weekend sale',
      'Save 30 percent',
      'Marketing sale. EVAL_BODY_marketing-1',
    ],
    [
      'marketing-2',
      ['marketing'],
      'Travel Deals <hello@travel.example>',
      'Flights from 99',
      'Book now',
      'Travel marketing. EVAL_BODY_marketing-2',
    ],
    [
      'receipt-1',
      ['receipt'],
      'Store <receipts@store.example>',
      'Your receipt',
      'Thanks for your order',
      'Receipt total 42. EVAL_BODY_receipt-1',
    ],
    [
      'receipt-2',
      ['receipt'],
      'Cloud <billing@cloud.example>',
      'Invoice available',
      'Your monthly invoice',
      'Invoice 1001. EVAL_BODY_receipt-2',
    ],
    [
      'shipping-1',
      ['shipping'],
      'Parcel <ship@parcel.example>',
      'Your package shipped',
      'Out for delivery',
      'Tracking 555. EVAL_BODY_shipping-1',
    ],
    [
      'social-1',
      ['social'],
      'Social <notify@social.example>',
      'You have a new follower',
      'Alex followed you',
      'Social notice. EVAL_BODY_social-1',
    ],
    [
      'social-2',
      ['social'],
      'Forum <noreply@forum.example>',
      'New reply on your post',
      'Someone replied',
      'Forum reply. EVAL_BODY_social-2',
    ],
    [
      'security-1',
      ['security'],
      'Accounts <security@accounts.example>',
      'New sign-in',
      'Was this you',
      'Sign-in alert. EVAL_BODY_security-1',
    ],
    [
      'security-2',
      ['security'],
      'Bank <alerts@bank.example>',
      'Card purchase',
      'A purchase was made',
      'Bank alert. EVAL_BODY_security-2',
    ],
    [
      'calendar-personal',
      ['calendar'],
      'Calendar <calendar@example.com>',
      'Dentist appointment',
      'Reminder tomorrow',
      'Personal calendar. EVAL_BODY_calendar-personal',
    ],
    [
      'travel-1',
      ['travel'],
      'Airline <itinerary@airline.example>',
      'Boarding pass',
      'Flight 18',
      'Itinerary. EVAL_BODY_travel-1',
    ],
    [
      'promo-1',
      ['marketing'],
      'Courses <learn@courses.example>',
      'Interview tips webinar',
      'Join our free webinar',
      'Career webinar marketing, not an application. EVAL_BODY_promo-1',
    ],
    [
      'promo-2',
      ['marketing'],
      'Resume Lab <hello@resume.example>',
      'Improve your resume',
      'Limited offer',
      'Resume marketing. EVAL_BODY_promo-2',
    ],
    [
      'news-1',
      ['newsletter'],
      'Daily News <news@daily.example>',
      'Morning briefing',
      'Headlines',
      'News briefing. EVAL_BODY_news-1',
    ],
    [
      'food-1',
      ['receipt'],
      'Meals <orders@meals.example>',
      'Order confirmed',
      'Dinner is on the way',
      'Food order. EVAL_BODY_food-1',
    ],
    [
      'utility-1',
      ['receipt'],
      'Power <billing@power.example>',
      'Bill ready',
      'Your electricity bill',
      'Utility bill. EVAL_BODY_utility-1',
    ],
    [
      'survey-1',
      ['marketing'],
      'Surveys <hello@survey.example>',
      'Tell us what you think',
      'Two minute survey',
      'Survey request. EVAL_BODY_survey-1',
    ],
    [
      'event-1',
      ['marketing'],
      'Meetup <hello@meetup.example>',
      'Local tech meetup',
      'RSVP tonight',
      'Community event. EVAL_BODY_event-1',
    ],
    [
      'password-1',
      ['security'],
      'Auth <no-reply@auth.example>',
      'Password changed',
      'Your password was updated',
      'Password notice. EVAL_BODY_password-1',
    ],
    [
      'storage-1',
      ['newsletter'],
      'Drive <drive@storage.example>',
      'Storage almost full',
      'Upgrade storage',
      'Storage notice. EVAL_BODY_storage-1',
    ],
    [
      'podcast-1',
      ['newsletter'],
      'Podcast <hi@podcast.example>',
      'New episode',
      'Listen now',
      'Podcast mail. EVAL_BODY_podcast-1',
    ],
    [
      'gaming-1',
      ['marketing'],
      'Games <news@games.example>',
      'New season live',
      'Play now',
      'Game marketing. EVAL_BODY_gaming-1',
    ],
    [
      'fashion-1',
      ['marketing'],
      'Apparel <shop@apparel.example>',
      'New arrivals',
      'Shop the drop',
      'Fashion marketing. EVAL_BODY_fashion-1',
    ],
    [
      'charity-1',
      ['marketing'],
      'Charity <give@charity.example>',
      'Please donate',
      'Year-end appeal',
      'Charity appeal. EVAL_BODY_charity-1',
    ],
    [
      'school-1',
      ['newsletter'],
      'Campus <news@campus.example>',
      'Alumni newsletter',
      'Campus notes',
      'Alumni news. EVAL_BODY_school-1',
    ],
    [
      'weather-1',
      ['newsletter'],
      'Weather <daily@weather.example>',
      'Tomorrow forecast',
      'Rain expected',
      'Weather mail. EVAL_BODY_weather-1',
    ],
    [
      'sports-1',
      ['newsletter'],
      'Sports <scores@sports.example>',
      'Last night scores',
      'Match recap',
      'Sports recap. EVAL_BODY_sports-1',
    ],
    [
      'finance-1',
      ['newsletter'],
      'Markets <daily@markets.example>',
      'Market close',
      'Index summary',
      'Market newsletter. EVAL_BODY_finance-1',
    ],
    [
      'health-1',
      ['newsletter'],
      'Clinic <hello@clinic.example>',
      'Flu shot reminder',
      'Book a visit',
      'Clinic reminder. EVAL_BODY_health-1',
    ],
    [
      'hobby-1',
      ['newsletter'],
      'Garden <hi@garden.example>',
      'Planting tips',
      'June guide',
      'Hobby newsletter. EVAL_BODY_hobby-1',
    ],
    [
      'classified-1',
      ['marketing'],
      'Classifieds <ads@classifieds.example>',
      'Items near you',
      'Local ads',
      'Classified ads. EVAL_BODY_classified-1',
    ],
    [
      'trial-1',
      ['marketing'],
      'SaaS <hello@saas.example>',
      'Your trial ends soon',
      'Upgrade today',
      'SaaS marketing. EVAL_BODY_trial-1',
    ],
    [
      'webinar-1',
      ['marketing'],
      'Vendor <events@vendor.example>',
      'Product webinar',
      'Register now',
      'Vendor webinar. EVAL_BODY_webinar-1',
    ],
  ];
  for (const [id, tags, from, subject, snippet, body] of noise) {
    fixtures.push(irrelevantFixture(id, tags, from, subject, snippet, body));
  }

  fixtures.push({
    id: 'uncertain-not-relevant',
    tags: ['edge', 'uncertain-triage'],
    from: 'Campus Careers <careers@campus.example>',
    to: TO,
    subject: 'Following up on your campus visit',
    snippet: 'We may have next steps after the career fair.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Acme may follow up after the career fair about the Software Engineer role. EVAL_BODY_uncertain-not-relevant',
    calendar: null,
    goldTriage: triage('OTHER_RECRUITMENT', 0.42),
    goldExtraction: extraction('OTHER_RECRUITMENT', {
      company: 'Acme',
      jobTitle: 'Software Engineer',
    }),
  });

  fixtures.push({
    id: 'low-confidence-not-relevant',
    tags: ['edge', 'uncertain-triage'],
    from: 'Campus Careers <careers@campus.example>',
    to: TO,
    subject: 'Career fair follow-up from Globex',
    snippet: 'We might have an update after the fair.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Globex may send an update after the career fair about the Product Manager role. EVAL_BODY_low-confidence-not-relevant',
    calendar: null,
    goldTriage: triage('NOT_RELEVANT', 0.45),
    goldExtraction: extraction('OTHER_RECRUITMENT', {
      company: 'Globex',
      jobTitle: 'Product Manager',
    }),
  });

  fixtures.push({
    id: 'missing-company-ats',
    tags: ['edge', 'ats', 'APPLICATION_RECEIVED'],
    from: 'Greenhouse <noreply@greenhouse.io>',
    to: TO,
    subject: 'Thank you for applying',
    snippet: 'We received your application.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText: 'We received your application. EVAL_BODY_missing-company-ats',
    calendar: null,
    goldTriage: triage('APPLICATION_RECEIVED', 0.88),
    goldExtraction: extraction('APPLICATION_RECEIVED', { company: null }),
  });

  fixtures.push({
    id: 'relative-date-interview',
    tags: ['edge', 'INTERVIEW_INVITATION'],
    from: 'Acme Recruiting <jobs@acme.example>',
    to: TO,
    subject: 'Interview tomorrow with Acme',
    snippet: 'Please join us tomorrow.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Acme would like to interview you tomorrow for Software Engineer. EVAL_BODY_relative-date-interview',
    calendar: null,
    goldTriage: triage('INTERVIEW_INVITATION', 0.91),
    goldExtraction: extraction('INTERVIEW_INVITATION', {
      company: 'Acme',
      jobTitle: 'Software Engineer',
      interview: { startsAt: '2026-06-02T00:00:00.000Z', format: 'UNKNOWN', round: null },
    }),
  });

  fixtures.push({
    id: 'offer-with-salary',
    tags: ['edge', 'OFFER_RECEIVED'],
    from: 'Globex Recruiting <jobs@globex.example>',
    to: TO,
    subject: 'Globex offer details',
    snippet: 'Please review the attached offer summary.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Globex is pleased to offer you the Product Manager role. Salary 120000 USD. EVAL_BODY_offer-with-salary',
    calendar: null,
    goldTriage: triage('OFFER_RECEIVED', 0.95),
    goldExtraction: extraction('OFFER_RECEIVED', {
      company: 'Globex',
      jobTitle: 'Product Manager',
      salaryText: '120000 USD',
    }),
  });

  fixtures.push({
    id: 'internship-application',
    tags: ['edge', 'APPLICATION_RECEIVED'],
    from: 'Initech University Recruiting <campus@initech.example>',
    to: TO,
    subject: 'Initech internship application received',
    snippet: 'Thanks for applying to the internship.',
    receivedAt: RECEIVED,
    timeZone: 'UTC',
    bodyText:
      'Initech received your application for the Software Engineer internship. EVAL_BODY_internship-application',
    calendar: null,
    goldTriage: triage('APPLICATION_RECEIVED', 0.9),
    goldExtraction: extraction('APPLICATION_RECEIVED', {
      company: 'Initech',
      jobTitle: 'Software Engineer',
      employmentType: 'INTERNSHIP',
    }),
  });

  return fixtures;
}

export const EVAL_FIXTURES: readonly EvalFixture[] = buildFixtures();

export function fixtureByTriageKey(
  from: string | null,
  subject: string | null,
  snippet: string | null,
): EvalFixture | undefined {
  return EVAL_FIXTURES.find(
    (fixture) =>
      fixture.from === from && fixture.subject === subject && fixture.snippet === snippet,
  );
}

export function fixtureByExtractKey(
  from: string | null,
  subject: string | null,
  bodyText: string,
): EvalFixture | undefined {
  return EVAL_FIXTURES.find(
    (fixture) =>
      fixture.from === from && fixture.subject === subject && fixture.bodyText === bodyText,
  );
}
