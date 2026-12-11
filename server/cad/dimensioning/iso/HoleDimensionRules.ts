import { dot3 } from '../../frames.ts';
import type { Vec2, WireView } from '../../types.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { formatGroupedFeatureCalloutText } from '../FeatureCalloutEngine.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from '../viewSelector.ts';
import { formatIsoValue } from './formatters.ts';

function formatHoleCallout(hole: ExtractedBrepFeature): { text: string; rule: string; reason: string } {
  return formatGroupedFeatureCalloutText(hole, hole.instanceCount ?? 1, false);
}

/**
 * Part 5 — HoleDimensionRules:
 * Dimensions every standalone HoleFeature (through, blind, counterbore, countersink, threaded)
 * with its callout AND X/Y position baseline coordinates (unless already covered by Pattern / Ordinate).
 */
export function generateHoleDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem: DatumSystemSpec,
  existingDims: DimensionSpec[]
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  const holes = features.filter((f) => f.kind === 'hole' && (f.diameterMm ?? 0) > 0);
  if (holes.length === 0 || views.length === 0) return out;

  for (const hole of holes) {
    // Member holes of a PatternFeature get their Ø and count from PatternDimensionRules!
    if (hole.coveredByPatternId) continue;

    // Best view showing the circular face in true shape
    const axialCand = selectBestViewForFeature(hole, views, 'axial_face');
    const chosenView = axialCand?.view ?? views[0];
    const hasOrdinateX = existingDims.some(
      (d) => d.kind === 'ORDINATE' && d.orientation === 'HORIZ' && d.view === chosenView.name
    );
    const hasOrdinateY = existingDims.some(
      (d) => d.kind === 'ORDINATE' && d.orientation === 'VERT' && d.view === chosenView.name
    );
    const center2 = hole.center3D
      ? projectPoint3DToView2D(hole.center3D, chosenView.frame)
      : ([0, 0] as Vec2);
    const radius = hole.radiusMm ?? (hole.diameterMm ?? 10) * 0.5;
    const callout = formatHoleCallout(hole);

    out.push({
      id: `dim_hole_dia_${hole.id}`,
      kind: 'HOLE_CALLOUT',
      view: chosenView.name,
      featureId: hole.id,
      featureKind: 'hole',
      dofTag: 'diameter',
      semanticKey: `hole:${hole.id}:diameter`,
      sourceFaceIds: hole.faceIds,
      sourceEdgeIds: hole.edgeIds,
      valueMm: hole.diameterMm,
      displayText: callout.text,
      anchorA: center2,
      center2D: center2,
      radiusMm: radius,
      orientation: 'RADIAL',
      datumRefs: datumSystem.datumB ? ['A', 'B'] : ['A'],
      preferredSides: ['LEADER_NE', 'LEADER_NW', 'LEADER_SE', 'LEADER_SW'],
      isoRule: callout.rule,
      reason: callout.reason,
      chosenViewReason: axialCand?.reason ?? `Vista ${chosenView.name}`,
    });

    // Position X and Y relative to Datum / bounding edge if not already dimensioned by Ordinate
    const vb = getViewBounds2D(chosenView);
    const dxFromLeft = Math.abs(center2[0] - vb.minX);
    const dyFromBottom = Math.abs(center2[1] - vb.minY);
    const centerSnapX = Math.abs(center2[0] - (vb.minX + vb.maxX) * 0.5) < 0.25;
    const centerSnapY = Math.abs(center2[1] - (vb.minY + vb.maxY) * 0.5) < 0.25;

    // Check if hole sits on the centerline / Datum B axis in this view (coaxial bore -> symmetry fixes center without redundant half-width X/Y)
    const isCenteredX = centerSnapX && (hole.axisDir ? Math.abs(dot3(hole.axisDir, chosenView.frame.view_direction)) > 0.94 : false);
    const isCenteredY = centerSnapY && (hole.axisDir ? Math.abs(dot3(hole.axisDir, chosenView.frame.view_direction)) > 0.94 : false);
    const isCoaxialWithDatumB =
      datumSystem.datumB?.kind === 'axis' && datumSystem.datumB.featureId === hole.id;

    if (!hasOrdinateX && dxFromLeft > 0.5 && !((isCoaxialWithDatumB || isCenteredX) && centerSnapX)) {
      out.push({
        id: `dim_hole_posX_${hole.id}`,
        kind: 'BASELINE',
        view: chosenView.name,
        featureId: hole.id,
        featureKind: 'hole',
        dofTag: 'posX',
        semanticKey: `hole:${hole.id}:posX`,
        sourceFaceIds: hole.faceIds,
        sourceEdgeIds: [],
        valueMm: Number(dxFromLeft.toFixed(2)),
        displayText: formatIsoValue(dxFromLeft),
        anchorA: [vb.minX, center2[1]],
        anchorB: center2,
        orientation: 'HORIZ',
        datumRefs: datumSystem.datumB ? ['B'] : ['A'],
        preferredSides: ['TOP', 'BOTTOM'],
        baselineTier: 1,
        isoRule: 'ISO 129-1 §5.2 (Quota di posizione X centro foro da riferimento)',
        reason: `Distanza asse foro ${hole.id} dal riferimento sinistro`,
        chosenViewReason: `Vista ${chosenView.name} espone il centro del foro senza scorcio`,
      });
    }

    if (!hasOrdinateY && dyFromBottom > 0.5 && !((isCoaxialWithDatumB || isCenteredY) && centerSnapY)) {
      out.push({
        id: `dim_hole_posY_${hole.id}`,
        kind: 'BASELINE',
        view: chosenView.name,
        featureId: hole.id,
        featureKind: 'hole',
        dofTag: 'posY',
        semanticKey: `hole:${hole.id}:posY`,
        sourceFaceIds: hole.faceIds,
        sourceEdgeIds: [],
        valueMm: Number(dyFromBottom.toFixed(2)),
        displayText: formatIsoValue(dyFromBottom),
        anchorA: [center2[0], vb.minY],
        anchorB: center2,
        orientation: 'VERT',
        datumRefs: datumSystem.datumC ? ['C'] : ['A'],
        preferredSides: ['RIGHT', 'LEFT'],
        baselineTier: 1,
        isoRule: 'ISO 129-1 §5.2 (Quota di posizione Y centro foro da riferimento)',
        reason: `Distanza asse foro ${hole.id} dal riferimento inferiore`,
        chosenViewReason: `Vista ${chosenView.name} espone il centro del foro senza scorcio`,
      });
    }

    // If blind hole / counterbore and a non-section profile view exists when no section view is present,
    // note depth in section or profile if needed
    if (
      (hole.holeSubtype === 'blind' || hole.holeSubtype === 'counterbore') &&
      hole.depthMm !== undefined
    ) {
      const hasSection = views.some((v) => v.section);
      if (!hasSection && hole.axisDir) {
        const profCand = selectBestViewForFeature(hole, views, 'profile_length');
        if (profCand && Math.abs(dot3(hole.axisDir, profCand.view.frame.view_direction)) < 0.2) {
          // Depth already carried in callout (Ø20 x 35 DEEP); mark depth DOF satisfied cleanly
        }
      }
    }
  }

  return out;
}
