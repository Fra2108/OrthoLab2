import type { Bounds6, WireView } from '../types.ts';
import type {
  DatumSystemSpec,
  DimensionSpec,
  ExtractedBrepFeature,
  ViewResponsibility,
} from './types.ts';
import {
  assignDimensionToBestView,
  computeViewFitness,
  distributeDimensionsAcrossViews,
  reprojectDimensionToView,
} from './ViewResponsibilityEngine.ts';

export {
  assignDimensionToBestView,
  computeViewFitness,
  distributeDimensionsAcrossViews,
  reprojectDimensionToView,
};

export interface ViewAssignmentSummary {
  dimensions: DimensionSpec[];
  responsibilities: ViewResponsibility[];
  viewShares: Record<string, number>;
  maxShare: number;
  balanced: boolean;
}

/**
 * DimensionViewAssignmentEngine:
 * Enforces single-view ownership per dimension (`dimension.bestView`) with zero duplication
 * across views and <= 40% share cap per view on multi-view drawings:
 * - Diameters -> circular view (or longitudinal profile for stepped coaxial shafts)
 * - Radii -> clearest visible arc view
 * - PCD -> circular flange front view
 * - Hole patterns -> view normal to pattern axis
 * - Axial lengths -> longitudinal profile view
 * - Depths / counterbores / countersinks / pockets / slots / wall thicknesses -> section view
 * - Overall envelope -> primary view
 */
export class DimensionViewAssignmentEngine {
  assignDimensionToBestView(
    dimension: DimensionSpec,
    candidateViews: WireView[],
    context?: {
      features?: ExtractedBrepFeature[];
      datumSystem?: DatumSystemSpec;
      loadCounts?: Map<string, number>;
      maxAllowedPerView?: number;
    }
  ): DimensionSpec {
    return assignDimensionToBestView(dimension, candidateViews, context);
  }

  distribute(
    dimensions: DimensionSpec[],
    views: WireView[],
    features: ExtractedBrepFeature[],
    datumSystem?: DatumSystemSpec,
    bounds?: Bounds6
  ): ViewAssignmentSummary {
    const res = distributeDimensionsAcrossViews(dimensions, views, features, datumSystem, bounds);
    const multiView = views.length >= 3 && res.dimensions.length >= 5;
    return {
      ...res,
      balanced: !multiView || res.maxShare <= 0.405,
    };
  }
}
