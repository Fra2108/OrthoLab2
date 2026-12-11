import { dot3 } from '../../frames.ts';
import type { Vec2, WireView } from '../../types.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from '../viewSelector.ts';
import { formatIsoValue, ISO_DIA, ISO_MUL } from './formatters.ts';

/**
 * Part 8 — PatternDimensionRules:
 * Automatically dimensions circular PCD patterns ("4x Ø10 EQUISPACED ON PCD 80")
 * and rectangular/linear hole grids ("4x Ø8", spacing pitches) without repeating individual hole Øs.
 */
export function generatePatternDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem: DatumSystemSpec
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  const patterns = features.filter((f) => f.kind === 'pattern' && f.pattern);
  if (patterns.length === 0 || views.length === 0) return out;

  for (const pat of patterns) {
    const p = pat.pattern!;
    const cand = selectBestViewForFeature(pat, views, 'axial_face');
    const chosenView = cand?.view ?? views[0];
    const center2 = pat.center3D
      ? projectPoint3DToView2D(pat.center3D, chosenView.frame)
      : ([0, 0] as Vec2);

    if (p.patternKind === 'CIRCULAR' && p.pcdDiameterMm !== undefined) {
      const dia = p.memberDiameterMm ?? pat.diameterMm ?? 8;
      const pcdR = p.pcdDiameterMm * 0.5;
      // Anchor leader onto first hole or upper-right pitch circle point
      const member = features.find((f) => f.id === p.memberFeatureIds[0]);
      const anchor2: Vec2 =
        member?.center3D
          ? projectPoint3DToView2D(member.center3D, chosenView.frame)
          : [center2[0] + pcdR * Math.SQRT1_2, center2[1] + pcdR * Math.SQRT1_2];

      const eqText = p.equispaced ? ' EQ.SP.' : '';
      const text = `${p.count}${ISO_MUL} ${ISO_DIA}${formatIsoValue(dia)}${eqText} ON PCD ${formatIsoValue(p.pcdDiameterMm)}`;

      out.push({
        id: `dim_pat_${pat.id}`,
        kind: 'PATTERN_CALLOUT',
        view: chosenView.name,
        featureId: pat.id,
        featureKind: 'pattern',
        dofTag: 'patternCallout',
        semanticKey: `pattern:${pat.id}:callout`,
        sourceFaceIds: pat.faceIds,
        sourceEdgeIds: [],
        valueMm: p.pcdDiameterMm,
        displayText: text,
        anchorA: anchor2,
        center2D: center2,
        radiusMm: pcdR,
        orientation: 'RADIAL',
        datumRefs: datumSystem.datumB ? ['A', 'B'] : ['A'],
        preferredSides: ['LEADER_NE', 'LEADER_SE', 'LEADER_NW', 'LEADER_SW'],
        isoRule: 'ISO 129-1 §4.6 / ISO 15786 (Pattern circolare su primitiva PCD)',
        reason: `Pattern circolare di ${p.count} fori Ø${dia} su circonferenza primitiva PCD ${p.pcdDiameterMm}`,
        chosenViewReason: cand?.reason ?? `Vista ${chosenView.name} espone il PCD in vera forma`,
      });
    } else {
      // Rectangular or Linear pattern
      const dia = p.memberDiameterMm ?? pat.diameterMm ?? 8;
      const memberHoles = p.memberFeatureIds
        .map((id) => features.find((f) => f.id === id))
        .filter((f): f is ExtractedBrepFeature => Boolean(f && f.center3D));
      const pts2 = memberHoles.map((h) => projectPoint3DToView2D(h.center3D!, chosenView.frame));
      const anchor2: Vec2 = pts2[0] ?? center2;

      out.push({
        id: `dim_pat_rect_${pat.id}`,
        kind: 'PATTERN_CALLOUT',
        view: chosenView.name,
        featureId: pat.id,
        featureKind: 'pattern',
        dofTag: 'patternCallout',
        semanticKey: `pattern:${pat.id}:callout`,
        sourceFaceIds: pat.faceIds,
        sourceEdgeIds: [],
        valueMm: dia,
        displayText: `${p.count}${ISO_MUL} ${ISO_DIA}${formatIsoValue(dia)} THRU`,
        anchorA: anchor2,
        center2D: anchor2,
        radiusMm: dia * 0.5,
        orientation: 'RADIAL',
        datumRefs: datumSystem.datumB ? ['A', 'B'] : ['A'],
        preferredSides: ['LEADER_NE', 'LEADER_NW', 'LEADER_SE', 'LEADER_SW'],
        isoRule: 'ISO 129-1 §4.6 (Pattern rettangolare/lineare ripetuto senza duplicazione)',
        reason: `Serie ${p.patternKind === 'RECTANGULAR' ? 'rettangolare' : 'lineare'} di ${p.count} fori Ø${dia}`,
        chosenViewReason: cand?.reason ?? `Vista ${chosenView.name} espone l'intera matrice fori`,
      });

      const vb = getViewBounds2D(chosenView);
      const xs = Array.from(new Set(pts2.map((q) => Math.round(q[0] * 10) / 10))).sort((a, b) => a - b);
      const ys = Array.from(new Set(pts2.map((q) => Math.round(q[1] * 10) / 10))).sort((a, b) => a - b);

      // Emit overall X span and datum X offset for the grid
      if (xs.length >= 2) {
        const spanX = Number((xs[xs.length - 1] - xs[0]).toFixed(2));
        out.push({
          id: `dim_pat_pitchX_${pat.id}`,
          kind: 'BASELINE',
          view: chosenView.name,
          featureId: pat.id,
          featureKind: 'pattern',
          dofTag: 'posX',
          semanticKey: `pattern:${pat.id}:spanX`,
          sourceFaceIds: pat.faceIds,
          sourceEdgeIds: [],
          valueMm: spanX,
          displayText: p.cols && p.cols > 2 ? `${p.cols - 1}${ISO_MUL} ${formatIsoValue(spanX / (p.cols - 1))}` : formatIsoValue(spanX),
          anchorA: [xs[0], ys[0] ?? center2[1]],
          anchorB: [xs[xs.length - 1], ys[0] ?? center2[1]],
          orientation: 'HORIZ',
          preferredSides: ['TOP', 'BOTTOM'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 §4.6 (Interasse X pattern fori)',
          reason: `Interasse orizzontale tra colonne del pattern (${spanX} mm)`,
          chosenViewReason: `Vista ${chosenView.name} mostra la vera distanza interasse X`,
        });
      }
      if (ys.length >= 2) {
        const spanY = Number((ys[ys.length - 1] - ys[0]).toFixed(2));
        out.push({
          id: `dim_pat_pitchY_${pat.id}`,
          kind: 'BASELINE',
          view: chosenView.name,
          featureId: pat.id,
          featureKind: 'pattern',
          dofTag: 'posY',
          semanticKey: `pattern:${pat.id}:spanY`,
          sourceFaceIds: pat.faceIds,
          sourceEdgeIds: [],
          valueMm: spanY,
          displayText: p.rows && p.rows > 2 ? `${p.rows - 1}${ISO_MUL} ${formatIsoValue(spanY / (p.rows - 1))}` : formatIsoValue(spanY),
          anchorA: [xs[0] ?? center2[0], ys[0]],
          anchorB: [xs[0] ?? center2[0], ys[ys.length - 1]],
          orientation: 'VERT',
          preferredSides: ['RIGHT', 'LEFT'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 §4.6 (Interasse Y pattern fori)',
          reason: `Interasse verticale tra righe del pattern (${spanY} mm)`,
          chosenViewReason: `Vista ${chosenView.name} mostra la vera distanza interasse Y`,
        });
      }

      // Origin offset from edge to first pattern hole
      if (xs.length >= 1 && Math.abs(xs[0] - vb.minX) > 0.6 && Math.abs(dot3(pat.axisDir ?? [0, 0, 1], chosenView.frame.view_direction)) > 0.9) {
        const offX = Number((xs[0] - vb.minX).toFixed(2));
        out.push({
          id: `dim_pat_offX_${pat.id}`,
          kind: 'BASELINE',
          view: chosenView.name,
          featureId: pat.id,
          featureKind: 'pattern',
          dofTag: 'originX',
          semanticKey: `pattern:${pat.id}:originX`,
          sourceFaceIds: pat.faceIds,
          sourceEdgeIds: [],
          valueMm: offX,
          displayText: formatIsoValue(offX),
          anchorA: [vb.minX, ys[0] ?? center2[1]],
          anchorB: [xs[0], ys[0] ?? center2[1]],
          orientation: 'HORIZ',
          preferredSides: ['TOP', 'BOTTOM'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 §5.2 (Posizionamento origine pattern dal riferimento)',
          reason: `Distanza del primo foro del pattern dal bordo di riferimento`,
          chosenViewReason: `Vista ${chosenView.name} fissa la posizione del pattern`,
        });
      }
    }
  }

  return out;
}
