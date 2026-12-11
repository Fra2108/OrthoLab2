import { dot3 } from '../../frames.ts';
import type { Vec2, WireView } from '../../types.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { getViewBounds2D, projectPoint3DToView2D } from '../viewSelector.ts';
import { formatDiameter, formatIsoValue } from './formatters.ts';

/**
 * Part 12 — SectionDimensionRules:
 * Emits clean internal dimensions ONLY inside section views (`view.section === true`):
 * - internal bore step diameters (counterbores, coaxial bore steps)
 * - blind hole depths
 * - internal pockets & slots (width, depth)
 * - wall thicknesses between internal cavities and outer skin
 */
export function generateSectionDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem: DatumSystemSpec,
  existingDims: DimensionSpec[]
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  const sectionViews = views.filter((v) => v.section);
  if (sectionViews.length === 0) return out;

  const existingKeys = new Set(existingDims.map((d) => d.semanticKey));
  const seenSecVals = new Map<string, DimensionSpec>();
  const pushDedup = (spec: DimensionSpec) => {
    const valKey = `${spec.view}|${spec.orientation ?? ''}|${(spec.valueMm ?? 0).toFixed(1)}`;
    const prev = seenSecVals.get(valKey);
    if (prev) {
      prev.secondaryFeatureIds = Array.from(new Set([...(prev.secondaryFeatureIds ?? []), spec.featureId]));
      return;
    }
    seenSecVals.set(valKey, spec);
    out.push(spec);
  };

  for (const secView of sectionViews) {
    const vb = getViewBounds2D(secView);

    // 1. Internal bores visible longitudinally in section
    const sectionBores = features.filter(
      (f) =>
        f.kind === 'hole' &&
        f.axisDir &&
        f.center3D &&
        Math.abs(dot3(f.axisDir, secView.frame.view_direction)) < 0.2
    );

    for (const bore of sectionBores) {
      const p2 = projectPoint3DToView2D(bore.center3D!, secView.frame);
      const isHorizAxis = Math.abs(dot3(bore.axisDir!, secView.frame.right)) >= Math.abs(dot3(bore.axisDir!, secView.frame.up));

      // Counterbore depth / pilot diameter inside section view
      if (bore.holeSubtype === 'counterbore' && bore.counterbore) {
        const cb = bore.counterbore;
        const semKey = `sec:${bore.id}:cbore_depth`;
        if (!existingKeys.has(semKey) && cb.depthMm > 0.3) {
          existingKeys.add(semKey);
          const r = cb.diameterMm * 0.5;
          pushDedup({
            id: `dim_sec_cbore_dia_${bore.id}`,
            kind: 'SECTION_DIAMETER',
            view: secView.name,
            featureId: bore.id,
            featureKind: 'hole',
            dofTag: 'counterbore',
            semanticKey: `hole:${bore.id}:cbore_sec`,
            sourceFaceIds: bore.faceIds,
            sourceEdgeIds: [],
            valueMm: cb.diameterMm,
            displayText: formatDiameter(cb.diameterMm),
            anchorA: isHorizAxis ? [p2[0], p2[1] - r] : [p2[0] - r, p2[1]],
            anchorB: isHorizAxis ? [p2[0], p2[1] + r] : [p2[0] + r, p2[1]],
            orientation: isHorizAxis ? 'VERT' : 'HORIZ',
            preferredSides: isHorizAxis ? ['RIGHT', 'LEFT'] : ['TOP', 'BOTTOM'],
            isSectionDimension: true,
            isoRule: 'ISO 129-1 / ISO 128-40 (Quota diametro lamatura in sezione senza linee nascoste)',
            reason: `Diametro lamatura interna Ø${cb.diameterMm} esposto in sezione ${secView.name}`,
            chosenViewReason: `Sezione ${secView.name} seziona longitudinalmente il foro lamato`,
          });

          pushDedup({
            id: `dim_sec_cbore_depth_${bore.id}`,
            kind: 'SECTION_LINEAR',
            view: secView.name,
            featureId: bore.id,
            featureKind: 'hole',
            dofTag: 'depth',
            semanticKey: semKey,
            sourceFaceIds: bore.faceIds,
            sourceEdgeIds: [],
            valueMm: cb.depthMm,
            displayText: formatIsoValue(cb.depthMm),
            anchorA: isHorizAxis ? [vb.minX, p2[1]] : [p2[0], vb.maxY],
            anchorB: isHorizAxis ? [vb.minX + cb.depthMm, p2[1]] : [p2[0], vb.maxY - cb.depthMm],
            orientation: isHorizAxis ? 'HORIZ' : 'VERT',
            preferredSides: isHorizAxis ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'],
            isSectionDimension: true,
            isoRule: 'ISO 129-1 §4.5 (Profondita interna lamatura in vista sezionata)',
            reason: `Profondita lamatura (${cb.depthMm} mm) misurata direttamente in sezione`,
            chosenViewReason: `Sezione ${secView.name} espone il fondo piano della lamatura`,
          });
        }
      } else if (bore.holeSubtype === 'countersink' && bore.countersink) {
        const cs = bore.countersink;
        const semKey = `sec:${bore.id}:csink_dia`;
        if (!existingKeys.has(semKey)) {
          existingKeys.add(semKey);
          const r = cs.diameterMm * 0.5;
          pushDedup({
            id: `dim_sec_csink_dia_${bore.id}`,
            kind: 'SECTION_DIAMETER',
            view: secView.name,
            featureId: bore.id,
            featureKind: 'hole',
            dofTag: 'countersink',
            semanticKey: semKey,
            sourceFaceIds: bore.faceIds,
            sourceEdgeIds: [],
            valueMm: cs.diameterMm,
            angleDeg: cs.angleDeg,
            displayText: formatDiameter(cs.diameterMm),
            anchorA: isHorizAxis ? [p2[0], p2[1] - r] : [p2[0] - r, p2[1]],
            anchorB: isHorizAxis ? [p2[0], p2[1] + r] : [p2[0] + r, p2[1]],
            orientation: isHorizAxis ? 'VERT' : 'HORIZ',
            preferredSides: isHorizAxis ? ['RIGHT', 'LEFT'] : ['TOP', 'BOTTOM'],
            isSectionDimension: true,
            isoRule: 'ISO 129-1 / ISO 128-40 (Svasatura esposta in sezione senza linee nascoste)',
            reason: `Diametro svasatura interna Ø${cs.diameterMm} × ${Math.round(cs.angleDeg)}° in sezione ${secView.name}`,
            chosenViewReason: `Sezione ${secView.name} espone il profilo conico della svasatura`,
          });
        }
        if (bore.depthMm !== undefined && bore.depthMm > 0.3) {
          const dKey = `sec:${bore.id}:csink_depth`;
          if (!existingKeys.has(dKey)) {
            existingKeys.add(dKey);
            pushDedup({
              id: `dim_sec_csink_depth_${bore.id}`,
              kind: 'SECTION_LINEAR',
              view: secView.name,
              featureId: bore.id,
              featureKind: 'hole',
              dofTag: 'depth',
              semanticKey: dKey,
              sourceFaceIds: bore.faceIds,
              sourceEdgeIds: [],
              valueMm: bore.depthMm,
              displayText: formatIsoValue(bore.depthMm),
              anchorA: isHorizAxis ? [vb.minX, p2[1]] : [p2[0], vb.maxY],
              anchorB: isHorizAxis ? [vb.minX + bore.depthMm, p2[1]] : [p2[0], vb.maxY - bore.depthMm],
              orientation: isHorizAxis ? 'HORIZ' : 'VERT',
              preferredSides: isHorizAxis ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'],
              isSectionDimension: true,
              isoRule: 'ISO 129-1 §4.5 (Profondità foro svasato in vista sezionata)',
              reason: `Profondità foro svasato (${bore.depthMm} mm) misurata in sezione`,
              chosenViewReason: `Sezione ${secView.name} mostra la profondità reale senza scorcio`,
            });
          }
        }
      } else if (bore.holeSubtype === 'blind' && bore.depthMm !== undefined && bore.depthMm > 0.3) {
        const semKey = `hole:${bore.id}:depth`;
        if (!existingKeys.has(semKey)) {
          existingKeys.add(semKey);
          pushDedup({
            id: `dim_sec_blind_depth_${bore.id}`,
            kind: 'SECTION_LINEAR',
            view: secView.name,
            featureId: bore.id,
            featureKind: 'hole',
            dofTag: 'depth',
            semanticKey: semKey,
            sourceFaceIds: bore.faceIds,
            sourceEdgeIds: [],
            valueMm: bore.depthMm,
            displayText: formatIsoValue(bore.depthMm),
            anchorA: isHorizAxis ? [vb.minX, p2[1]] : [p2[0], vb.maxY],
            anchorB: isHorizAxis ? [vb.minX + bore.depthMm, p2[1]] : [p2[0], vb.maxY - bore.depthMm],
            orientation: isHorizAxis ? 'HORIZ' : 'VERT',
            preferredSides: isHorizAxis ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'],
            isSectionDimension: true,
            isoRule: 'ISO 129-1 (Profondita foro cieco in sezione)',
            reason: `Profondita foro cieco (${bore.depthMm} mm) quotata sul taglio di sezione`,
            chosenViewReason: `Sezione ${secView.name} rende visibile il fondo del foro cieco`,
          });
        }

        // Remaining wall thickness beneath blind hole
        const wallRem = (isHorizAxis ? vb.maxX - vb.minX : vb.maxY - vb.minY) - bore.depthMm;
        if (wallRem >= 1.5 && wallRem <= 35) {
          pushDedup({
            id: `dim_sec_wall_${bore.id}`,
            kind: 'SECTION_LINEAR',
            view: secView.name,
            featureId: bore.id,
            featureKind: 'hole',
            dofTag: 'wallThickness',
            semanticKey: `sec:${bore.id}:wall`,
            sourceFaceIds: bore.faceIds,
            sourceEdgeIds: [],
            valueMm: Number(wallRem.toFixed(2)),
            displayText: formatIsoValue(wallRem),
            anchorA: isHorizAxis ? [vb.minX + bore.depthMm, p2[1]] : [p2[0], vb.minY],
            anchorB: isHorizAxis ? [vb.maxX, p2[1]] : [p2[0], vb.minY + wallRem],
            orientation: isHorizAxis ? 'HORIZ' : 'VERT',
            datumRefs: ['A'],
            preferredSides: isHorizAxis ? ['BOTTOM'] : ['LEFT', 'RIGHT'],
            isSectionDimension: true,
            isoRule: 'ISO 129-1 (Spessore parete residua in sezione)',
            reason: `Spessore parete resistente (${formatIsoValue(wallRem)} mm) in sezione`,
            chosenViewReason: `Sezione ${secView.name} mostra la sezione piena residua`,
          });
        }
      }
    }

    // 2. Internal pockets & slots visible in section
    const internalCavities = features.filter((f) => f.kind === 'pocket' || f.kind === 'slot');
    for (const cav of internalCavities) {
      if (!cav.center3D || !cav.depthMm || cav.depthMm < 0.4) continue;
      const p2 = projectPoint3DToView2D(cav.center3D, secView.frame);
      const isHorizFloor = cav.planeNormal
        ? Math.abs(dot3(cav.planeNormal, secView.frame.up)) >= Math.abs(dot3(cav.planeNormal, secView.frame.right))
        : true;
      const semKey = `${cav.kind}:${cav.id}:depth`;
      if (!existingKeys.has(semKey)) {
        existingKeys.add(semKey);
        pushDedup({
          id: `dim_sec_cav_depth_${cav.id}`,
          kind: 'SECTION_LINEAR',
          view: secView.name,
          featureId: cav.id,
          featureKind: cav.kind,
          dofTag: 'depth',
          semanticKey: semKey,
          sourceFaceIds: cav.faceIds,
          sourceEdgeIds: [],
          valueMm: cav.depthMm,
          displayText: formatIsoValue(cav.depthMm),
          anchorA: isHorizFloor ? [p2[0], vb.maxY] : [vb.minX, p2[1]],
          anchorB: isHorizFloor ? [p2[0], vb.maxY - cav.depthMm] : [vb.minX + cav.depthMm, p2[1]],
          orientation: isHorizFloor ? 'VERT' : 'HORIZ',
          preferredSides: isHorizFloor ? ['RIGHT', 'LEFT'] : ['TOP', 'BOTTOM'],
          isSectionDimension: true,
          isoRule: 'ISO 129-1 / ISO 128-40 (Profondita cava/asola interna in sezione)',
          reason: `Profondita ${cav.kind === 'slot' ? 'scanalatura' : 'tasca'} interna (${cav.depthMm} mm)`,
          chosenViewReason: `Sezione ${secView.name} espone il fondo della cavita`,
        });
      }
    }
  }

  return out;
}
