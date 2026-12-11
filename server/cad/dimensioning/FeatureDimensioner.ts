import type { Bounds6, WireView } from '../types.ts';
import { generateFeatureCallouts } from './FeatureCalloutEngine.ts';
import { generateAngularAndChamferDimensions } from './iso/AngularDimensionRules.ts';
import { generateHoleDimensions } from './iso/HoleDimensionRules.ts';
import { generateLinearDimensions } from './iso/LinearDimensionRules.ts';
import { generatePatternDimensions } from './iso/PatternDimensionRules.ts';
import { generateRadialAndCylinderDimensions } from './iso/RadialDimensionRules.ts';
import { generateSectionDimensions } from './iso/SectionDimensionRules.ts';
import { formatIsoValue } from './iso/formatters.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from './types.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from './viewSelector.ts';

export interface FeatureDimensionContext {
  views: WireView[];
  allFeatures?: ExtractedBrepFeature[];
  datumSystem: DatumSystemSpec;
  bounds: Bounds6;
  existingDimensions?: DimensionSpec[];
}

/**
 * Feature-Based Dimensioning Engine (`dimensionFeature()`):
 * Always dimensions the semantic B-Rep Feature (never raw unlinked curves):
 * - HoleFeature (`hole`)
 * - CylinderFeature (`cylinder`)
 * - BossFeature (`boss`)
 * - PatternFeature (`pattern`)
 * - FilletFeature (`fillet`)
 * - ChamferFeature (`chamfer`)
 * - PocketFeature (`pocket`)
 * - SlotFeature (`slot`)
 * - PlanarFeature (`planar`)
 */
export function dimensionFeature(
  feature: ExtractedBrepFeature,
  context: FeatureDimensionContext
): DimensionSpec[] {
  const { views, datumSystem, bounds, existingDimensions = [] } = context;
  const featureSubset = context.allFeatures?.length ? context.allFeatures : [feature];
  if (views.length === 0) return [];

  switch (feature.kind) {
    case 'hole': {
      const grouped = generateFeatureCallouts([feature], views, datumSystem);
      const holeDims = generateHoleDimensions(views, [feature], datumSystem, existingDimensions).filter(
        (d) => !(d.kind === 'HOLE_CALLOUT' && grouped.groupedFeatureIds.has(d.featureId))
      );
      const secDims = generateSectionDimensions(views, [feature], datumSystem, [
        ...existingDimensions,
        ...grouped.calloutDimensions,
        ...holeDims,
      ]);
      return [...grouped.calloutDimensions, ...holeDims, ...secDims];
    }

    case 'cylinder':
    case 'boss': {
      const coaxialSiblings = feature.coaxialGroupId
        ? featureSubset.filter((f) => f.coaxialGroupId === feature.coaxialGroupId)
        : [feature];
      return generateRadialAndCylinderDimensions(views, coaxialSiblings, datumSystem, existingDimensions).filter(
        (d) => d.featureId === feature.id
      );
    }

    case 'pattern':
      return generatePatternDimensions(views, [feature, ...featureSubset.filter((f) => f.coveredByPatternId === feature.id)], datumSystem);

    case 'fillet': {
      const grouped = generateFeatureCallouts([feature], views, datumSystem);
      if (grouped.calloutDimensions.length > 0) return grouped.calloutDimensions;
      return generateRadialAndCylinderDimensions(views, [feature], datumSystem, existingDimensions);
    }

    case 'chamfer': {
      const grouped = generateFeatureCallouts([feature], views, datumSystem);
      if (grouped.calloutDimensions.length > 0) return grouped.calloutDimensions;
      return generateAngularAndChamferDimensions(views, [feature]);
    }

    case 'pocket':
    case 'slot': {
      const out: DimensionSpec[] = [];
      const orthoViews = views.filter((v) => !v.section);
      const sectionViews = views.filter((v) => v.section);
      const cand = selectBestViewForFeature(feature, orthoViews.length > 0 ? orthoViews : views, 'planar_face');
      const cavView = cand?.view ?? views[0];
      const p2 = feature.center3D ? projectPoint3DToView2D(feature.center3D, cavView.frame) : ([0, 0] as [number, number]);

      if (feature.widthMm && feature.widthMm > 0.4) {
        const hw = feature.widthMm * 0.5;
        out.push({
          id: `dim_${feature.id}_width`,
          kind: 'BASELINE',
          view: cavView.name,
          bestView: cavView.name,
          featureId: feature.id,
          featureKind: feature.kind,
          dofTag: 'width',
          semanticKey: `${feature.kind}:${feature.id}:width`,
          sourceFaceIds: feature.faceIds,
          sourceEdgeIds: feature.edgeIds,
          valueMm: feature.widthMm,
          displayText: formatIsoValue(feature.widthMm),
          anchorA: [p2[0] - hw, p2[1]],
          anchorB: [p2[0] + hw, p2[1]],
          orientation: 'HORIZ',
          preferredSides: ['TOP', 'BOTTOM'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 (Larghezza cava/tasca)',
          reason: `Larghezza ${feature.kind === 'slot' ? 'scanalatura' : 'tasca'} (${formatIsoValue(feature.widthMm)} mm)`,
          chosenViewReason: `Vista ${cavView.name} espone il contorno della cavita in vera forma`,
        });
      }

      if (feature.lengthMm && feature.lengthMm > 0.4) {
        const hl = feature.lengthMm * 0.5;
        out.push({
          id: `dim_${feature.id}_length`,
          kind: 'BASELINE',
          view: cavView.name,
          bestView: cavView.name,
          featureId: feature.id,
          featureKind: feature.kind,
          dofTag: 'length',
          semanticKey: `${feature.kind}:${feature.id}:length`,
          sourceFaceIds: feature.faceIds,
          sourceEdgeIds: feature.edgeIds,
          valueMm: feature.lengthMm,
          displayText: formatIsoValue(feature.lengthMm),
          anchorA: [p2[0], p2[1] - hl],
          anchorB: [p2[0], p2[1] + hl],
          orientation: 'VERT',
          preferredSides: ['RIGHT', 'LEFT'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 (Lunghezza cava/tasca)',
          reason: `Lunghezza ${feature.kind === 'slot' ? 'scanalatura' : 'tasca'} (${formatIsoValue(feature.lengthMm)} mm)`,
          chosenViewReason: `Vista ${cavView.name} espone l'estensione della cavita in vera forma`,
        });
      }

      const secDims = generateSectionDimensions(views, [feature], datumSystem, existingDimensions);
      if (secDims.length > 0) {
        out.push(...secDims);
      } else if (feature.depthMm && feature.depthMm > 0.4) {
        const depthView =
          (sectionViews.length > 0
            ? selectBestViewForFeature(feature, sectionViews, 'internal_section')?.view
            : selectBestViewForFeature(feature, orthoViews, 'profile_length')?.view) ?? cavView;
        const vb = getViewBounds2D(depthView);
        const dp = feature.center3D ? projectPoint3DToView2D(feature.center3D, depthView.frame) : [vb.minX + 4, vb.minY + 4];
        const isSec = Boolean(depthView.section);
        out.push({
          id: `dim_${feature.id}_depth`,
          kind: 'SECTION_LINEAR',
          view: depthView.name,
          bestView: depthView.name,
          featureId: feature.id,
          featureKind: feature.kind,
          dofTag: 'depth',
          semanticKey: `${feature.kind}:${feature.id}:depth`,
          sourceFaceIds: feature.faceIds,
          sourceEdgeIds: feature.edgeIds,
          valueMm: feature.depthMm,
          displayText: isSec ? formatIsoValue(feature.depthMm) : `DP ${formatIsoValue(feature.depthMm)}`,
          anchorA: isSec ? [dp[0], vb.maxY] : [vb.minX + 4, vb.minY + 4],
          anchorB: isSec ? [dp[0], vb.maxY - feature.depthMm] : undefined,
          center2D: isSec ? undefined : [vb.minX + 4, vb.minY + 4],
          orientation: isSec ? 'VERT' : 'RADIAL',
          preferredSides: isSec ? ['RIGHT', 'LEFT'] : ['LEADER_NE', 'LEADER_SE'],
          isSectionDimension: isSec,
          isoRule: 'ISO 129-1 (Profondità cava/tasca)',
          reason: `Profondità ${feature.kind} (${formatIsoValue(feature.depthMm)} mm)`,
          chosenViewReason: `Vista ${depthView.name} completa il terzo grado di libertà`,
        });
      }
      return out;
    }

    case 'planar': {
      const linearDims = generateLinearDimensions(views, [feature], datumSystem, bounds).filter(
        (d) => d.featureId === feature.id
      );
      const angDims = generateAngularAndChamferDimensions(views, [feature]).filter(
        (d) => d.featureId === feature.id
      );
      return [...linearDims, ...angDims];
    }
  }
}

export class FeatureDimensioner {
  dimensionFeature(feature: ExtractedBrepFeature, context: FeatureDimensionContext): DimensionSpec[] {
    return dimensionFeature(feature, context);
  }
}
