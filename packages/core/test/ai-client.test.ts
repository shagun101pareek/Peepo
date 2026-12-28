import { describe, expect, it } from 'vitest';
import {
  AiClientError,
  DEFAULT_FAKE_TRIAGE,
  createAiClient,
  createFakeAiClient,
  createOpenAiClient,
  type ExtractInput,
} from '../src/index.ts';

const TRIAGE_OK = {
  isRecruitment: true,
  category: 'INTERVIEW_INVITATION',
  language: 'en',
  confidence: 0.91,
};

const EXTRACT_OK = {
  category: 'INTERVIEW_INVITATION',
  categoryConfidence: 0.93,
  isActualApplicationEmail: true,
  company: 'Acme',
  jobTitle: 'Software Engineer',
  jobReqId: 'REQ-1042',
  location: null,
  employmentType: null,
  applicationDate: '2026-05-20',
  applicationSource: null,
  applicationUrl: 'https://jobs.acme.example/apply/1042',
  salaryText: null,
  recruiter: { name: 'Jane Doe', email: 'jane.doe@acme.example' },
  assessment: null,
  interview: { startsAt: '2026-06-15T14:00:00.000Z', format: 'VIDEO', round: null },
  nextSteps: null,
  instructions: null,
};

const EXTRACT_INPUT: ExtractInput = {
  from: 'Acme Recruiting <jobs@acme.example>',
  to: 'ada@example.com',
  subject: 'Interview invitation from Acme',
  snippet: 'Please join us',
  receivedAt: new Date('2026-06-01T12:00:00.000Z'),
  timeZone: 'UTC',
  bodyText:
    'Acme would like to interview you for REQ-1042. https://jobs.acme.example/apply/1042 jane.doe@acme.example',
  calendar: null,
};

function jsonResponse(status: number, json: unknown): Response {
  return new Response(JSON.stringify(json ?? null), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function completion(content: unknown, extra: Record<string, unknown> = {}): unknown {
  return {
    choices: [
      {
        message: {
          content: typeof content === 'string' ? content : JSON.stringify(content),
          ...extra,
        },
      },
    ],
  };
}

describe('OpenAI adapter', () => {
  it('returns validated triage and extraction from Structured Outputs', async () => {
    const bodies: unknown[] = [];
    const client = createOpenAiClient({
      apiKey: 'sk-test-key-value',
      fetch: async (_input, init) => {
        const raw = typeof init?.body === 'string' ? init.body : '{}';
        bodies.push(JSON.parse(raw));
        const payload = bodies.length === 1 ? TRIAGE_OK : EXTRACT_OK;
        return jsonResponse(200, completion(payload));
      },
    });

    await expect(
      client.triage({ from: 'jobs@acme.example', subject: 'Interview', snippet: 'Join us' }),
    ).resolves.toEqual(TRIAGE_OK);
    await expect(client.extract(EXTRACT_INPUT)).resolves.toMatchObject({
      company: 'Acme',
      jobReqId: 'REQ-1042',
    });

    expect(bodies[0]).toMatchObject({
      model: 'gpt-5-nano',
      response_format: { type: 'json_schema', json_schema: { name: 'triage_v1', strict: true } },
    });
    expect(bodies[1]).toMatchObject({
      model: 'gpt-5-mini',
      response_format: { type: 'json_schema', json_schema: { name: 'extract_v1', strict: true } },
    });
  });

  it('rejects malformed, empty and refused model responses without echoing content', async () => {
    const secret = 'SECRET_MODEL_OUTPUT_SHOULD_NOT_LEAK';
    const cases: Array<{ json: unknown; kind: AiClientError['kind'] }> = [
      { json: completion('{not-json'), kind: 'malformed' },
      { json: completion(''), kind: 'empty' },
      { json: { choices: [] }, kind: 'empty' },
      { json: completion(secret, { refusal: 'I cannot help with that' }), kind: 'refused' },
      { json: completion({ category: 'NOPE' }), kind: 'invalid' },
    ];

    for (const item of cases) {
      const client = createOpenAiClient({
        apiKey: 'sk-test-key-value',
        fetch: async () => jsonResponse(200, item.json),
      });
      await expect(
        client.triage({ from: null, subject: secret, snippet: secret }),
      ).rejects.toMatchObject({ kind: item.kind, message: 'AI request failed' });
      try {
        await client.triage({ from: null, subject: secret, snippet: secret });
      } catch (err) {
        expect(String(err)).not.toContain(secret);
        expect(JSON.stringify(err)).not.toContain(secret);
        expect(JSON.stringify(err)).not.toContain('sk-test-key-value');
      }
    }
  });

  it('classifies provider HTTP and network failures', async () => {
    const rateLimited = createOpenAiClient({
      apiKey: 'sk-test-key-value',
      fetch: async () => jsonResponse(429, { error: { message: 'slow down' } }),
    });
    await expect(
      rateLimited.triage({ from: null, subject: 'x', snippet: 'y' }),
    ).rejects.toMatchObject({ kind: 'rate_limited', status: 429 });

    const unavailable = createOpenAiClient({
      apiKey: 'sk-test-key-value',
      fetch: async () => jsonResponse(503, { error: { message: 'down' } }),
    });
    await expect(unavailable.extract(EXTRACT_INPUT)).rejects.toMatchObject({
      kind: 'transient',
      status: 503,
    });

    const network = createOpenAiClient({
      apiKey: 'sk-test-key-value',
      fetch: async () => {
        throw new Error('socket hang up');
      },
    });
    await expect(network.triage({ from: null, subject: 'x', snippet: 'y' })).rejects.toMatchObject({
      kind: 'transient',
      status: 0,
    });
  });
});

describe('AI client factory and fake provider', () => {
  it('requires an API key when OpenAI is selected', () => {
    expect(() => createAiClient({ provider: 'openai' })).toThrow(AiClientError);
    expect(() => createOpenAiClient({ apiKey: '   ' })).toThrow(AiClientError);
  });

  it('runs the fake provider without a key and still validates output', async () => {
    const client = createAiClient({ provider: 'fake' });
    await expect(
      client.triage({ from: null, subject: 'Hello', snippet: 'World' }),
    ).resolves.toEqual(DEFAULT_FAKE_TRIAGE);

    const programmed = createFakeAiClient({
      triage: TRIAGE_OK,
      extract: EXTRACT_OK,
    });
    await expect(
      programmed.triage({ from: 'jobs@acme.example', subject: 'Interview', snippet: 'Join' }),
    ).resolves.toEqual(TRIAGE_OK);
    await expect(programmed.extract(EXTRACT_INPUT)).resolves.toMatchObject({ company: 'Acme' });
  });

  it('rejects malformed fake output through the shared schemas', async () => {
    const client = createFakeAiClient({ triage: { isRecruitment: true } });
    await expect(client.triage({ from: null, subject: 'x', snippet: 'y' })).rejects.toMatchObject({
      kind: 'invalid',
    });
  });
});
