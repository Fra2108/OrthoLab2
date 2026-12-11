import type { WireView } from '../types.ts';
import { auditFeatureCompleteness } from './redundancySolver.ts';
import type {
  DatumSystemSpec,
  DimensionCompletenessReport,
  DimensionSpec,
  ExtractedBrepFeature,
} from './types.ts';

/**
 * DimensionCompletenessValidator:
 * Verifies complete DOF coverage across all semantic B-Rep features (holes, cylinders,
 * bosses, patterns, fillets, chamfers, pockets, slots), returning:
 * - dimensionedFeatures
 * - missingFeatures
 * - duplicateFeatures
 * - incompleteFeatures
 * - coverageScore (0..100)
 */
export function validateDimensionCompleteness(input: {
  features: ExtractedBrepFeature[];
  dimensions: DimensionSpec[];
  views: WireView[];
  datumSystem: DatumSystemSpec;
}): DimensionCompletenessReport {
  const { features, dimensions, views, datumSystem } = input;
  const { audits } = auditFeatureCompleteness(dimensions, features, views, datumSystem);

  const dimensionedFeatures: string[] = [];
  const missingFeatures: string[] = [];
  const incompleteFeatures: DimensionCompletenessReport['incompleteFeatures'] = [];

  // Detect duplicate (featureId, dofTag) assignments across active dimensions
  const seenFeatDof = new Map<string, number>();
  for (const d of dimensions) {
    if (d.kind === 'DATUM') continue;
    const key = `${d.featureId}::${d.dofTag}`;
    seenFeatDof.set(key, (seenFeatDof.get(key) ?? 0) + 1);
  }
  const duplicateFeatureSet = new Set<string>();
  for (const [k, cnt] of seenFeatDof.entries()) {
    if (cnt > 1) {
      duplicateFeatureSet.add(k.split('::')[0]);
    }
  }

  let totalRequiredDofs = 0;
  let totalSatisfiedDofs = 0;

  for (const audit of audits) {
    totalRequiredDofs += audit.requiredDofs.length;
    totalSatisfiedDofs += audit.satisfiedDofs.length;

    if (audit.fullyDefined) {
      dimensionedFeatures.push(audit.featureId);
    } else {
      incompleteFeatures.push({
        featureId: audit.featureId,
        featureKind: audit.featureKind,
        missingDofs: audit.missingDofs,
      });
      if (audit.satisfiedDofs.length === 0) {
        missingFeatures.push(audit.featureId);
      }
    }
  }

  const coverageScore =
    totalRequiredDofs > 0
      ? Number(((totalSatisfiedDofs / totalRequiredDofs) * 100).toFixed(1))
      : dimensions.length > 0
        ? 100
        : 0;

  return {
    dimensionedFeatures,
    missingFeatures,
    duplicateFeatures: Array.from(duplicateFeatureSet),
    incompleteFeatures,
    audits,
    totalFeatures: audits.length,
    coverageScore,
  };
}

export class DimensionCompletenessValidator {
  validate(input: {
    features: ExtractedBrepFeature[];
    dimensions: DimensionSpec[];
    views: WireView[];
    datumSystem: DatumSystemSpec;
  }): DimensionCompletenessReport {
    return validateDimensionCompleteness(input);
  }
}
