import { dot3 } from '../../frames.ts';
import type { Vec2, WireView } from '../../types.ts';
import type { DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from '../viewSelector.ts';
import { formatChamfer, ISO_DEG } from './formatters.ts';

/**
 * Part 7 — AngularDimensionRules:
 * - Chamfer callouts (2 x 45°, 3 x 30°, grouped N× C x A°)
 * - Angled / inclined planar faces relative to primary datum planes
 */
export function generateAngularAndChamferDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  existingDims: DimensionSpec[] = []
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  if (views.length === 0) return out;

  const existingKeys = new Set(existingDims.map((d) => d.semanticKey));
  const nonSec = views.filter((v) => !v.section);
  const candidateViews = nonSec.length > 0 ? nonSec : views;

  // 1. Chamfer callouts
  const chamfers = features.filter((f) => f.kind === 'chamfer' && f.chamfer);
  for (const ch of chamfers) {
    const info = ch.chamfer!;
    const semKey = `chamfer:${info.distanceMm.toFixed(1)}x${info.angleDeg}`;
    if (existingKeys.has(semKey)) continue;
    existingKeys.add(semKey);
    const cand = selectBestViewForFeature(ch, candidateViews, 'chamfer_bevel');
    const chosen = cand?.view ?? candidateViews[0];
    const anchor2: Vec2 = ch.center3D ? projectPoint3DToView2D(ch.center3D, chosen.frame) : [0, 0];

    out.push({
      id: `dim_chamfer_${ch.id}`,
      kind: 'CHAMFER_CALLOUT',
      view: chosen.name,
      featureId: ch.id,
      featureKind: 'chamfer',
      dofTag: 'chamfer',
      semanticKey: semKey,
      sourceFaceIds: ch.faceIds,
      sourceEdgeIds: [],
      valueMm: info.distanceMm,
      angleDeg: info.angleDeg,
      displayText: formatChamfer(info.distanceMm, info.angleDeg, info.count),
      anchorA: anchor2,
      center2D: anchor2,
      orientation: 'RADIAL',
      preferredSides: ['LEADER_NE', 'LEADER_NW', 'LEADER_SE', 'LEADER_SW'],
      isoRule: 'ISO 129-1 §4.8 (Quotatura smussi per lato e semiangolo)',
      reason:
        info.count > 1
          ? `${info.count} smussi uguali ${info.distanceMm} x ${info.angleDeg}°`
          : `Smusso ${info.distanceMm} x ${info.angleDeg}°`,
      chosenViewReason: cand?.reason ?? `Vista ${chosen.name} mostra il profilo inclinato dello smusso`,
    });
  }

  // 2. Non-orthogonal large inclined planes (e.g. "pezzo con piano inclinato+.STEP")
  const chamferFaceSet = new Set<number>(chamfers.flatMap((c) => c.faceIds));
  const angledPlanes = features.filter((f) => {
    if (f.kind !== 'planar' || !f.planeNormal || !f.planeAreaMm2 || f.planeAreaMm2 < 120) return false;
    if (chamferFaceSet.has(f.faceIds[0])) return false;
    const maxAxisDot = Math.max(
      Math.abs(f.planeNormal[0]),
      Math.abs(f.planeNormal[1]),
      Math.abs(f.planeNormal[2])
    );
    return maxAxisDot > 0.12 && maxAxisDot < 0.96;
  });

  const emittedAngles = new Set<string>();
  for (const ap of angledPlanes) {
    // Find view where angled plane projects edge-on (planeNormal perpendicular to view_direction)
    const edgeOnView = candidateViews.find(
      (v) => Math.abs(dot3(ap.planeNormal!, v.frame.view_direction)) < 0.08
    );
    if (!edgeOnView) continue;

    const nr = dot3(ap.planeNormal!, edgeOnView.frame.right);
    const nu = dot3(ap.planeNormal!, edgeOnView.frame.up);
    const angleDeg = Math.round((Math.atan2(Math.abs(nr), Math.abs(nu)) * 180) / Math.PI);
    if (angleDeg < 5 || angleDeg > 85) continue;

    const key = `ang:${edgeOnView.name}:${angleDeg}`;
    if (emittedAngles.has(key)) continue;
    emittedAngles.add(key);

    const p2 = ap.center3D ? projectPoint3DToView2D(ap.center3D, edgeOnView.frame) : ([0, 0] as Vec2);
    const vb = getViewBounds2D(edgeOnView);
    const anchor: Vec2 = [
      Math.max(vb.minX + 2, Math.min(vb.maxX - 2, p2[0])),
      Math.max(vb.minY + 2, Math.min(vb.maxY - 2, p2[1])),
    ];

    out.push({
      id: `dim_angle_${ap.id}`,
      kind: 'ANGULAR',
      view: edgeOnView.name,
      featureId: ap.id,
      featureKind: 'planar',
      dofTag: `angle:${angleDeg}`,
      semanticKey: key,
      sourceFaceIds: ap.faceIds,
      sourceEdgeIds: [],
      angleDeg,
      displayText: `${angleDeg}${ISO_DEG}`,
      anchorA: anchor,
      center2D: anchor,
      orientation: 'ANGULAR',
      preferredSides: ['LEADER_NE', 'LEADER_NW'],
      isoRule: 'ISO 129-1 §4.7 (Quotatura angolare di superfici inclinate)',
      reason: `Inclinazione piano inclinato a ${angleDeg}° rispetto al riferimento orizzontale`,
      chosenViewReason: `Vista ${edgeOnView.name} proietta la faccia inclinata di scorcio nullo (di taglio)`,
    });
  }

  return out;
}
