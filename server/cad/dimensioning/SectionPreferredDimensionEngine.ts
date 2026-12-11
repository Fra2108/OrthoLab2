import type { WireView } from '../types.ts';
import {
  detectSectionPreferredDimensions,
  moveInternalDimensionsToSection,
} from './SectionAwareDimensioning.ts';
import type { DimensionSpec, ExtractedBrepFeature } from './types.ts';

export { detectSectionPreferredDimensions, moveInternalDimensionsToSection };

/**
 * SectionPreferredDimensionEngine:
 * Automatically detects and moves internal dimensions into section views:
 * - blind holes (`fori ciechi`)
 * - counterbores (`lamature`)
 * - countersinks (`svasature`)
 * - pockets & slots (`sedi e cave`)
 * - internal wall thicknesses (`spessori interni`)
 * - internal diameters (`diametri interni`)
 */
export class SectionPreferredDimensionEngine {
  detectSectionPreferredDimensions(
    dimensions: DimensionSpec[],
    features: ExtractedBrepFeature[]
  ): DimensionSpec[] {
    return detectSectionPreferredDimensions(dimensions, features);
  }

  moveInternalDimensionsToSection(
    dimensions: DimensionSpec[],
    features: ExtractedBrepFeature[],
    views: WireView[]
  ) {
    return moveInternalDimensionsToSection(dimensions, features, views);
  }
}
