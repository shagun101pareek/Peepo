import { ExtractionV1, TriageV1 } from '@peepo/shared';
import { z } from 'zod';

/**
 * JSON Schema for OpenAI Structured Outputs, generated from the shared Zod contracts.
 * Date fields are loosened to strings so relative phrases can reach date validation.
 */
export function triageJsonSchema(): Record<string, unknown> {
  return structuredSchema(TriageV1);
}

export function extractionJsonSchema(): Record<string, unknown> {
  const schema = structuredSchema(ExtractionV1);
  loosenDateFields(schema);
  return schema;
}

function structuredSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json['$schema'];
  return json;
}

function loosenDateFields(schema: Record<string, unknown>): void {
  const properties = schema['properties'];
  if (!isRecord(properties)) return;
  properties['applicationDate'] = nullableString();
  loosenNested(properties['assessment'], 'deadline');
  loosenNested(properties['interview'], 'startsAt');
}

function loosenNested(node: unknown, field: string): void {
  if (!isRecord(node) || !Array.isArray(node['anyOf'])) return;
  for (const option of node['anyOf']) {
    if (!isRecord(option) || !isRecord(option['properties'])) continue;
    option['properties'][field] = nullableString();
  }
}

function nullableString(): Record<string, unknown> {
  return { type: ['string', 'null'] };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
