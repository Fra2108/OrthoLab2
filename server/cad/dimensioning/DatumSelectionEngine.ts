import type { PlanarFaceSummary } from '../brepAnalysis.ts';
import type { Bounds6, TeachingFrame } from '../types.ts';
import { selectIsoDatumSystem } from './datumSelector.ts';
import type {
  DatumLetter,
  DatumSystemSpec,
  ExtractedBrepFeature,
} from './types.ts';

export { selectIsoDatumSystem };

export function getDatumReferencesForFeature(
  feature: ExtractedBrepFeature,
  datumSystem: DatumSystemSpec
): DatumLetter[] {
  const refs: DatumLetter[] = ['A'];
  if (
    datumSystem.datumB &&
    feature.id !== datumSystem.datumB.featureId &&
    (feature.kind === 'hole' || feature.kind === 'pattern' || feature.kind === 'cylinder' || feature.kind === 'boss')
  ) {
    refs.push('B');
  }
  if (
    datumSystem.datumC &&
    feature.id !== datumSystem.datumC.featureId &&
    (feature.kind === 'hole' || feature.kind === 'slot' || feature.kind === 'pocket')
  ) {
    refs.push('C');
  }
  return refs;
}

/**
 * DatumSelectionEngine (ISO 5459):
 * Selects primary plane (`DATUM A`), secondary orthogonal plane / primary bore axis (`DATUM B`),
 * and tertiary plane / indexing axis (`DATUM C`) for datum-referenced dimensioning.
 */
export class DatumSelectionEngine {
  selectDatums(
    planarFaces: PlanarFaceSummary[],
    features: ExtractedBrepFeature[],
    bounds: Bounds6,
    teachingFrame?: TeachingFrame
  ): DatumSystemSpec {
    return selectIsoDatumSystem(planarFaces, features, bounds, teachingFrame);
  }

  getReferencesForFeature(
    feature: ExtractedBrepFeature,
    datumSystem: DatumSystemSpec
  ): DatumLetter[] {
    return getDatumReferencesForFeature(feature, datumSystem);
  }
}
