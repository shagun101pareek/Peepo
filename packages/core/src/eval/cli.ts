import { createAiClient } from '../ai/factory.ts';
import { AiClientError } from '../ai/errors.ts';
import { createReplayAiClient } from './replay.ts';
import { formatEvalReport, runEvaluation } from './run.ts';

function argValue(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  if (index === -1) return undefined;
  return process.argv[index + 1];
}

function resolveProvider(): 'fake' | 'openai' {
  const raw = argValue('--provider') ?? process.env['EVAL_PROVIDER'] ?? 'fake';
  if (raw === 'fake' || raw === 'openai') return raw;
  throw new Error('EVAL_PROVIDER must be fake or openai');
}

async function main(): Promise<void> {
  const provider = resolveProvider();
  if (provider === 'openai') {
    const apiKey = process.env['OPENAI_API_KEY']?.trim() ?? '';
    if (apiKey.length === 0) {
      throw new AiClientError('config');
    }
  }

  const client =
    provider === 'fake'
      ? createReplayAiClient()
      : createAiClient({
          provider: 'openai',
          apiKey: process.env['OPENAI_API_KEY'],
          baseUrl: process.env['OPENAI_BASE_URL'],
          triageModel: process.env['OPENAI_TRIAGE_MODEL'],
          extractModel: process.env['OPENAI_EXTRACT_MODEL'],
        });

  const report = await runEvaluation({ client, provider });
  process.stdout.write(formatEvalReport(report));
  if (report.fixtureCount < 100) {
    process.stderr.write('evaluation needs at least 100 fixtures\n');
    process.exitCode = 1;
  }
  if (
    provider === 'fake' &&
    (report.failures.length > 0 || report.triage.recruitmentRecall !== 1)
  ) {
    process.stderr.write('offline fake evaluation missed labeled fixtures\n');
    process.exitCode = 1;
  }
}

main().catch((err: unknown) => {
  const code = err instanceof AiClientError ? err.kind : 'eval_failed';
  process.stderr.write(`evaluation failed: ${code}\n`);
  process.exitCode = 1;
});
