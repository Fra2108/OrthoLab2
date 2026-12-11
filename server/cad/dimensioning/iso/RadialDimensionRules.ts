import { dot3 } from '../../frames.ts';
import type { Vec2, WireView } from '../../types.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from '../viewSelector.ts';
import { formatDiameter, formatIsoValue, formatRadius } from './formatters.ts';

/**
 * Part 6 & 7 — RadialDimensionRules:
 * - Dimensions external cylinders & bosses (Ø + height/length, deduplicating coaxial steps cleanly)
 * - Dimensions grouped fillets (R5, 4x R5, R10) on true-shape circular/arc views
 */
export function generateRadialAndCylinderDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem: DatumSystemSpec,
  existingDims: DimensionSpec[]
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  if (views.length === 0) return out;

  const cyls = features.filter((f) => f.kind === 'cylinder' || f.kind === 'boss');
  const fillets = features.filter((f) => f.kind === 'fillet' && f.fillet);

  // Track overall spans already dimensioned to avoid repeating overall shaft length or overall cylinder OD
  const existingKeys = new Set(existingDims.map((d) => d.semanticKey));

  // Group coaxial external cylinders so stepped shafts get crisp baseline step lengths
  const cylByGroup = new Map<string, ExtractedBrepFeature[]>();
  for (const c of cyls) {
    const gid = c.coaxialGroupId ?? c.id;
    const arr = cylByGroup.get(gid) ?? [];
    arr.push(c);
    cylByGroup.set(gid, arr);
  }

  for (const [, group] of cylByGroup.entries()) {
    // Sort steps descending by diameter
    const sorted = [...group].sort((a, b) => (b.diameterMm ?? 0) - (a.diameterMm ?? 0));
    for (const cyl of sorted) {
      const dia = cyl.diameterMm ?? 0;
      if (dia < 0.5) continue;

      // Choose longitudinal profile view if available (true ISO practice for stepped shafts / cylinders),
      // or circular axial view when diameter wasn't already emitted
      const profCand = selectBestViewForFeature(cyl, views, 'profile_length');
      const axialCand = selectBestViewForFeature(cyl, views, 'axial_face');
      const useProfile =
        profCand &&
        (profCand.trueShapeScore > 0.9 || sorted.length > 1) &&
        !(cyl.kind === 'boss' && axialCand && axialCand.trueShapeScore > 0.95);

      const chosen = useProfile ? profCand! : axialCand ?? profCand;
      if (!chosen) continue;

      const v = chosen.view;
      const semKeyDia = `cyl:${cyl.id}:diameter`;
      const center2 = cyl.center3D ? projectPoint3DToView2D(cyl.center3D, v.frame) : ([0, 0] as Vec2);

      // Avoid emitting duplicate Ø on same feature
      if (!existingKeys.has(semKeyDia)) {
        existingKeys.add(semKeyDia);
        if (useProfile && cyl.axisDir) {
          // Longitudinal view: dimension across opposing generator lines perpendicular to projected axis
          const isHorizAxis = Math.abs(dot3(cyl.axisDir, v.frame.right)) >= Math.abs(dot3(cyl.axisDir, v.frame.up));
          const r = dia * 0.5;
          const aPt: Vec2 = isHorizAxis ? [center2[0], center2[1] - r] : [center2[0] - r, center2[1]];
          const bPt: Vec2 = isHorizAxis ? [center2[0], center2[1] + r] : [center2[0] + r, center2[1]];
          out.push({
            id: `dim_cyl_dia_${cyl.id}`,
            kind: 'DIAMETRAL',
            view: v.name,
            featureId: cyl.id,
            featureKind: cyl.kind,
            dofTag: 'diameter',
            semanticKey: semKeyDia,
            sourceFaceIds: cyl.faceIds,
            sourceEdgeIds: [],
            valueMm: dia,
            displayText: formatDiameter(dia),
            anchorA: aPt,
            anchorB: bPt,
            center2D: center2,
            radiusMm: r,
            orientation: isHorizAxis ? 'VERT' : 'HORIZ',
            datumRefs: datumSystem.datumB ? ['B'] : ['A'],
            preferredSides: isHorizAxis ? ['RIGHT', 'LEFT'] : ['TOP', 'BOTTOM'],
            baselineTier: sorted.length > 1 ? 1 : 2,
            isoRule: 'ISO 129-1 §4.4 (Diametro esterno su vista longitudinale / assiale)',
            reason: `Diametro ${cyl.kind === 'boss' ? 'mozzo/boss' : 'cilindro'} Ø${dia}`,
            chosenViewReason: chosen.reason,
          });
        } else {
          const r = dia * 0.5;
          out.push({
            id: `dim_cyl_dia_${cyl.id}`,
            kind: 'DIAMETRAL',
            view: v.name,
            featureId: cyl.id,
            featureKind: cyl.kind,
            dofTag: 'diameter',
            semanticKey: semKeyDia,
            sourceFaceIds: cyl.faceIds,
            sourceEdgeIds: [],
            valueMm: dia,
            displayText: formatDiameter(dia),
            anchorA: center2,
            center2D: center2,
            radiusMm: r,
            orientation: 'RADIAL',
            preferredSides: ['LEADER_NW', 'LEADER_NE', 'LEADER_SW', 'LEADER_SE'],
            isoRule: 'ISO 129-1 §4.4 (Diametro esterno su vista frontale circolare)',
            reason: `Diametro ${cyl.kind === 'boss' ? 'mozzo/boss' : 'cilindro'} Ø${dia}`,
            chosenViewReason: chosen.reason,
          });
        }
      }

      // Length / height of cylinder or boss step if distinct from overall view bounding envelope
      if (cyl.lengthMm !== undefined && cyl.lengthMm > 0.5 && profCand) {
        const pv = profCand.view;
        const vb = getViewBounds2D(pv);
        const isHorizAxis = cyl.axisDir
          ? Math.abs(dot3(cyl.axisDir, pv.frame.right)) >= Math.abs(dot3(cyl.axisDir, pv.frame.up))
          : true;
        const envSpan = isHorizAxis ? vb.maxX - vb.minX : vb.maxY - vb.minY;
        const matchesEnvelope = Math.abs(cyl.lengthMm - envSpan) < 0.4;
        const expectedOrient = isHorizAxis ? 'HORIZ' : 'VERT';
        const envAlreadyEmitted = existingDims.some(
          (d) =>
            d.kind === 'LINEAR' &&
            d.view === pv.name &&
            d.orientation === expectedOrient &&
            Math.abs((d.valueMm ?? 0) - cyl.lengthMm!) < 0.4
        );
        if (!matchesEnvelope && !envAlreadyEmitted) {
          const pCenter = cyl.center3D ? projectPoint3DToView2D(cyl.center3D, pv.frame) : ([0, 0] as Vec2);
          const halfL = cyl.lengthMm * 0.5;
          out.push({
            id: `dim_cyl_len_${cyl.id}`,
            kind: 'BASELINE',
            view: pv.name,
            featureId: cyl.id,
            featureKind: cyl.kind,
            dofTag: 'length',
            semanticKey: `cyl:${cyl.id}:length`,
            sourceFaceIds: cyl.faceIds,
            sourceEdgeIds: [],
            valueMm: cyl.lengthMm,
            displayText: formatIsoValue(cyl.lengthMm),
            anchorA: isHorizAxis ? [pCenter[0] - halfL, pCenter[1]] : [pCenter[0], pCenter[1] - halfL],
            anchorB: isHorizAxis ? [pCenter[0] + halfL, pCenter[1]] : [pCenter[0], pCenter[1] + halfL],
            orientation: isHorizAxis ? 'HORIZ' : 'VERT',
            datumRefs: ['A'],
            preferredSides: isHorizAxis ? ['BOTTOM', 'TOP'] : ['LEFT', 'RIGHT'],
            baselineTier: 1,
            isoRule: 'ISO 129-1 §5.2 (Lunghezza gradino cilindrico / sporgenza mozzo)',
            reason: `Lunghezza assiale ${cyl.kind === 'boss' ? 'sporgenza' : 'tratto cilindrico'} (${cyl.lengthMm} mm)`,
            chosenViewReason: profCand.reason,
          });
        }
      }
    }
  }

  // Grouped Fillets (R5, 4x R5, R10)
  for (const fil of fillets) {
    const fInfo = fil.fillet!;
    if (fInfo.radiusMm < 0.4) continue;
    const semKeyFil = `fillet:R${fInfo.radiusMm.toFixed(1)}`;
    if (existingKeys.has(semKeyFil)) continue;
    existingKeys.add(semKeyFil);

    // Pick view where fillet arc appears sharpest and least occluded
    const nonSecViews = views.filter((v) => !v.section);
    const chosenView =
      nonSecViews.find((v) =>
        v.curves.some(
          (c) =>
            c.visibility === 'VISIBLE' &&
            c.primitive?.type === 'arc' &&
            Math.abs(c.primitive.radius - fInfo.radiusMm) < 0.3
        )
      ) ??
      selectBestViewForFeature(fil, nonSecViews.length > 0 ? nonSecViews : views, 'axial_face')?.view ??
      views[0];

    // Anchor on actual matching arc in chosenView if available
    const arcCurve = chosenView.curves.find(
      (c) =>
        c.visibility === 'VISIBLE' &&
        (c.primitive?.type === 'arc' || c.kind === 'TANGENT_FILLET') &&
        c.points.length > 0
    );
    let anchor2: Vec2 = fil.center3D ? projectPoint3DToView2D(fil.center3D, chosenView.frame) : [0, 0];
    let center2 = anchor2;
    if (arcCurve?.primitive?.type === 'arc') {
      const midAng = (arcCurve.primitive.startAngle + arcCurve.primitive.endAngle) * 0.5;
      center2 = arcCurve.primitive.center;
      anchor2 = [
        center2[0] + arcCurve.primitive.radius * Math.cos(midAng),
        center2[1] + arcCurve.primitive.radius * Math.sin(midAng),
      ];
    } else if (arcCurve && arcCurve.points.length > 0) {
      anchor2 = arcCurve.points[Math.floor(arcCurve.points.length * 0.5)];
    }

    out.push({
      id: `dim_fillet_${fil.id}`,
      kind: 'FILLET_CALLOUT',
      view: chosenView.name,
      featureId: fil.id,
      featureKind: 'fillet',
      dofTag: 'radius',
      semanticKey: `fillet:R${fInfo.radiusMm.toFixed(1)}`,
      sourceFaceIds: fil.faceIds,
      sourceEdgeIds: [],
      valueMm: fInfo.radiusMm,
      displayText: formatRadius(fInfo.radiusMm, fInfo.count),
      anchorA: anchor2,
      center2D: center2,
      radiusMm: fInfo.radiusMm,
      orientation: 'RADIAL',
      preferredSides: ['LEADER_NE', 'LEADER_SE', 'LEADER_NW', 'LEADER_SW'],
      isoRule: 'ISO 129-1 §4.3 (Raggio di raccordo raggruppato per raggi uguali)',
      reason:
        fInfo.count > 1
          ? `${fInfo.count} raccordi identici di raggio R${fInfo.radiusMm}`
          : `Raccordo di raggio R${fInfo.radiusMm}`,
      chosenViewReason: `Vista ${chosenView.name} espone l'arco di raccordo in vera grandezza`,
    });
  }

  return out;
}
