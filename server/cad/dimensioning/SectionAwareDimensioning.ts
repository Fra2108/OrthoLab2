import { dot3 } from '../frames.ts';
import type { Vec2, WireView } from '../types.ts';
import { formatIsoValue, ISO_DEG, ISO_DIA, ISO_MUL } from './iso/formatters.ts';
import { ISO_CBORE_SYM, ISO_CSINK_SYM } from './FeatureCalloutEngine.ts';
import type { DimensionSpec, ExtractedBrepFeature } from './types.ts';
import { getViewBounds2D, projectPoint3DToView2D } from './viewSelector.ts';

function isInternalFeature(feat?: ExtractedBrepFeature): boolean {
  if (!feat) return false;
  if (feat.isInternal) return true;
  if (feat.kind === 'slot' || feat.kind === 'pocket') return true;
  if (feat.kind === 'hole' && feat.holeSubtype !== 'through') return true;
  return false;
}

/**
 * Detects dimensions that belong primarily in a section view:
 * - Blind hole depths, counterbore depths, countersink depths
 * - Internal pocket/slot depths and internal steps
 * - Residual wall thicknesses & internal diameters
 */
export function detectSectionPreferredDimensions(
  dimensions: DimensionSpec[],
  features: ExtractedBrepFeature[]
): DimensionSpec[] {
  const featById = new Map(features.map((f) => [f.id, f]));
  return dimensions.filter((d) => {
    if (d.kind === 'SECTION_LINEAR' || d.kind === 'SECTION_DIAMETER') return true;
    if (d.dofTag === 'depth' || d.dofTag === 'wallThickness') return true;
    if (d.dofTag === 'counterbore' || d.dofTag === 'countersink') return true;
    const feat = featById.get(d.featureId);
    if (d.kind === 'DIAMETRAL' && feat?.isInternal) return true;
    if (d.kind === 'HOLE_CALLOUT' && feat?.holeSubtype && feat.holeSubtype !== 'through') {
      // Depth/cbore/csink component belongs in section; through diameter stays in circular view
      return Boolean(feat.depthMm || feat.counterbore?.depthMm || feat.countersink);
    }
    if ((d.featureKind === 'pocket' || d.featureKind === 'slot') && isInternalFeature(feat) && d.dofTag === 'depth') {
      return true;
    }
    return false;
  });
}

function chooseBestSectionViewForFeature(
  feat: ExtractedBrepFeature | undefined,
  sectionViews: WireView[]
): WireView {
  if (sectionViews.length === 1 || !feat) return sectionViews[0];
  let best = sectionViews[0];
  let bestScore = -Infinity;
  for (const sv of sectionViews) {
    let score = 0;
    const axis = feat.axisDir ?? feat.planeNormal;
    if (axis) {
      // True longitudinal depth is visible when axisDir is perpendicular to section view_direction
      score += (1 - Math.abs(dot3(axis, sv.frame.view_direction))) * 100;
    }
    if (feat.center3D) {
      const p2 = projectPoint3DToView2D(feat.center3D, sv.frame);
      const vb = getViewBounds2D(sv);
      if (p2[0] >= vb.minX - 1 && p2[0] <= vb.maxX + 1 && p2[1] >= vb.minY - 1 && p2[1] <= vb.maxY + 1) {
        score += 20;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = sv;
    }
  }
  return best;
}

function stripDepthFromExternalCallout(dim: DimensionSpec, feat?: ExtractedBrepFeature): DimensionSpec {
  const qty = (dim.instanceCount ?? 1) > 1 ? `${dim.instanceCount}${ISO_MUL} ` : '';
  if (!feat) {
    const cleanText = dim.displayText
      .replace(/\s*[x×]\s*\d+(?:[.,]\d+)?\s*DEEP\b/gi, '')
      .trim();
    return cleanText === dim.displayText ? dim : { ...dim, displayText: cleanText };
  }
  if (feat.holeSubtype === 'counterbore' && feat.counterbore) {
    const cb = feat.counterbore;
    const pilotTail = cb.pilotThrough
      ? `${ISO_DIA}${formatIsoValue(cb.pilotDiameterMm)} THRU`
      : `${ISO_DIA}${formatIsoValue(cb.pilotDiameterMm)}`;
    return {
      ...dim,
      displayText: `${qty}${pilotTail}\n${ISO_CBORE_SYM} ${ISO_DIA}${formatIsoValue(cb.diameterMm)}`,
      reason: `Foro lamato ${ISO_DIA}${cb.pilotDiameterMm} (profondità trasferita in sezione)`,
    };
  }
  if (feat.holeSubtype === 'countersink' && feat.countersink) {
    const cs = feat.countersink;
    const pilotTail = cs.pilotThrough
      ? `${ISO_DIA}${formatIsoValue(cs.pilotDiameterMm)} THRU`
      : `${ISO_DIA}${formatIsoValue(cs.pilotDiameterMm)}`;
    return {
      ...dim,
      displayText: `${qty}${pilotTail}\n${ISO_CSINK_SYM} ${ISO_DIA}${formatIsoValue(cs.diameterMm)} ${ISO_MUL} ${Math.round(cs.angleDeg)}${ISO_DEG}`,
    };
  }
  if (feat.holeSubtype === 'threaded' && feat.threadSpec) {
    return {
      ...dim,
      displayText: `${qty}${feat.threadSpec.designation}`,
      reason: `Filettatura ${feat.threadSpec.designation} (profondità quotata in sezione)`,
    };
  }
  if (feat.holeSubtype === 'blind') {
    return {
      ...dim,
      displayText: `${qty}${ISO_DIA}${formatIsoValue(feat.diameterMm ?? dim.valueMm ?? 0)}`,
      reason: `Diametro foro cieco ${ISO_DIA}${feat.diameterMm} (profondità in vista sezionata)`,
    };
  }
  return dim;
}

/**
 * Migrates internal depths, blind/cbore depths, and internal cavities onto section views (`view.section === true`)
 * and forbids external depth callouts when a section view already exposes that depth.
 */
export function moveInternalDimensionsToSection(
  dimensions: DimensionSpec[],
  features: ExtractedBrepFeature[],
  views: WireView[]
): {
  dimensions: DimensionSpec[];
  movedCount: number;
  suppressedExternalCount: number;
} {
  const sectionViews = views.filter((v) => v.section);
  if (sectionViews.length === 0) {
    return { dimensions, movedCount: 0, suppressedExternalCount: 0 };
  }

  const sectionNames = new Set(sectionViews.map((v) => v.name));
  const featById = new Map(features.map((f) => [f.id, f]));

  // Track which features already have a dedicated section depth dimension
  const sectionDepthByFeat = new Map<string, DimensionSpec>();
  const sectionDepthValues = new Set<string>();
  for (const d of dimensions) {
    if (sectionNames.has(d.view) && (d.kind === 'SECTION_LINEAR' || d.dofTag === 'depth')) {
      sectionDepthByFeat.set(d.featureId, d);
      for (const sid of d.secondaryFeatureIds ?? []) sectionDepthByFeat.set(sid, d);
      if (d.valueMm !== undefined) sectionDepthValues.add(d.valueMm.toFixed(1));
    }
  }

  const out: DimensionSpec[] = [];
  let movedCount = 0;
  let suppressedExternalCount = 0;

  for (const dim of dimensions) {
    const feat = featById.get(dim.featureId);
    const inSection = sectionNames.has(dim.view);

    // Case 1: Dedicated depth / internal section dimension placed on an external view
    if (!inSection && (dim.kind === 'SECTION_LINEAR' || dim.kind === 'SECTION_DIAMETER' || dim.dofTag === 'depth')) {
      const existingSec = sectionDepthByFeat.get(dim.featureId);
      const valMatch = dim.valueMm !== undefined && sectionDepthValues.has(dim.valueMm.toFixed(1));
      if (existingSec || valMatch) {
        if (existingSec) {
          existingSec.secondaryFeatureIds = Array.from(
            new Set([...(existingSec.secondaryFeatureIds ?? []), dim.featureId])
          );
        }
        suppressedExternalCount++;
        continue;
      }

      // Migrate dimension to matching section view and re-project anchors accurately
      const targetSec = chooseBestSectionViewForFeature(feat, sectionViews);
      const vb = getViewBounds2D(targetSec);
      let anchorA: Vec2 = dim.anchorA;
      let anchorB: Vec2 | undefined = dim.anchorB;
      let orientation = dim.orientation;

      if (feat?.center3D && (dim.valueMm ?? feat.depthMm)) {
        const depthVal = dim.valueMm ?? feat.depthMm!;
        const p2 = projectPoint3DToView2D(feat.center3D, targetSec.frame);
        const dir = feat.axisDir ?? feat.planeNormal ?? [0, 0, 1];
        const isHoriz =
          Math.abs(dot3(dir, targetSec.frame.right)) >= Math.abs(dot3(dir, targetSec.frame.up));
        orientation = isHoriz ? 'HORIZ' : 'VERT';
        if (isHoriz) {
          const clampX = Math.max(vb.minX, Math.min(vb.maxX - depthVal, p2[0] - depthVal * 0.5));
          anchorA = [clampX, p2[1]];
          anchorB = [clampX + depthVal, p2[1]];
        } else {
          const clampY = Math.max(vb.minY + depthVal, Math.min(vb.maxY, p2[1] + depthVal * 0.5));
          anchorA = [p2[0], clampY];
          anchorB = [p2[0], clampY - depthVal];
        }
      }

      const migrated: DimensionSpec = {
        ...dim,
        kind: dim.kind === 'SECTION_DIAMETER' ? 'SECTION_DIAMETER' : 'SECTION_LINEAR',
        view: targetSec.name,
        bestView: targetSec.name,
        isSectionDimension: true,
        orientation: orientation === 'RADIAL' ? 'VERT' : orientation,
        displayText: dim.valueMm !== undefined ? formatIsoValue(dim.valueMm) : dim.displayText.replace(/^DP\s+/i, ''),
        anchorA,
        anchorB,
        preferredSides: orientation === 'HORIZ' ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'],
        chosenViewReason: `Sezione ${targetSec.name} espone direttamente profondità e dettagli interni senza linee nascoste`,
      };
      sectionDepthByFeat.set(migrated.featureId, migrated);
      if (migrated.valueMm !== undefined) sectionDepthValues.add(migrated.valueMm.toFixed(1));
      out.push(migrated);
      movedCount++;
      continue;
    }

    // Case 2: External HOLE_CALLOUT carrying "DEEP" when a section view exposes that feature's depth
    if (
      !inSection &&
      dim.kind === 'HOLE_CALLOUT' &&
      feat &&
      (feat.holeSubtype === 'blind' ||
        feat.holeSubtype === 'counterbore' ||
        feat.holeSubtype === 'countersink' ||
        feat.holeSubtype === 'threaded')
    ) {
      const targetSec = chooseBestSectionViewForFeature(feat, sectionViews);
      const axisVisibleInSection =
        !feat.axisDir || Math.abs(dot3(feat.axisDir, targetSec.frame.view_direction)) < 0.25;
      const hasSecDepth = sectionDepthByFeat.has(feat.id);

      if (axisVisibleInSection && (hasSecDepth || feat.depthMm !== undefined || feat.counterbore?.depthMm !== undefined)) {
        const cleanedCallout = stripDepthFromExternalCallout(dim, feat);
        out.push(cleanedCallout);

        // If no explicit section depth dimension exists yet for this blind/cbore feature, create one on targetSec
        if (!hasSecDepth) {
          const depthVal = feat.counterbore?.depthMm ?? feat.depthMm;
          if (depthVal && depthVal > 0.4 && !sectionDepthValues.has(depthVal.toFixed(1))) {
            const vb = getViewBounds2D(targetSec);
            const p2 = feat.center3D
              ? projectPoint3DToView2D(feat.center3D, targetSec.frame)
              : ([(vb.minX + vb.maxX) * 0.5, (vb.minY + vb.maxY) * 0.5] as Vec2);
            const isHoriz = feat.axisDir
              ? Math.abs(dot3(feat.axisDir, targetSec.frame.right)) >= Math.abs(dot3(feat.axisDir, targetSec.frame.up))
              : false;
            const secDepthDim: DimensionSpec = {
              id: `dim_sec_migrated_${feat.id}`,
              kind: 'SECTION_LINEAR',
              view: targetSec.name,
              bestView: targetSec.name,
              featureId: feat.id,
              secondaryFeatureIds: feat.groupedFeatureIds,
              featureKind: 'hole',
              dofTag: 'depth',
              semanticKey: `hole:${feat.id}:depth_sec`,
              sourceFaceIds: feat.faceIds,
              sourceEdgeIds: [],
              valueMm: depthVal,
              displayText: formatIsoValue(depthVal),
              anchorA: isHoriz ? [vb.minX, p2[1]] : [p2[0], vb.maxY],
              anchorB: isHoriz ? [vb.minX + depthVal, p2[1]] : [p2[0], vb.maxY - depthVal],
              orientation: isHoriz ? 'HORIZ' : 'VERT',
              preferredSides: isHoriz ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'],
              isSectionDimension: true,
              isoRule: 'ISO 129-1 / ISO 128-40 (Profondità trasferita in sezione senza duplicazione esterna)',
              reason: `Profondità (${formatIsoValue(depthVal)} mm) esposta nella sezione ${targetSec.name}`,
              chosenViewReason: `Sezione ${targetSec.name} evita quote di profondità su viste esterne`,
            };
            sectionDepthByFeat.set(feat.id, secDepthDim);
            sectionDepthValues.add(depthVal.toFixed(1));
            out.push(secDepthDim);
            movedCount++;
          }
        }
        continue;
      }
    }

    out.push(dim);
  }

  return { dimensions: out, movedCount, suppressedExternalCount };
}
