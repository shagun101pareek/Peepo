import type { ExtractionV1 } from '@peepo/shared';
import { CREATION_CONFIDENCE, CREATION_ELIGIBLE } from './constants.ts';
import { normalizeCompany } from './normalize.ts';

/** A new application is created only from a strong, company-identified application email. */
export function canCreateApplication(extraction: ExtractionV1): boolean {
  return (
    extraction.isActualApplicationEmail &&
    CREATION_ELIGIBLE.has(extraction.category) &&
    normalizeCompany(extraction.company) !== null &&
    extraction.categoryConfidence >= CREATION_CONFIDENCE
  );
}
