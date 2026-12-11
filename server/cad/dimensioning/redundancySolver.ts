import { dot3 } from '../frames.ts';
import type { WireView } from '../types.ts';
import type {
  DatumSystemSpec,
  DimensionSpec,
  ExtractedBrepFeature,
  FeatureDofAudit,
} from './types.ts';
import { getViewBounds2D, projectPoint3DToView2D, selectBestViewForFeature } from './viewSelector.ts';
import { formatIsoValue } from './iso/formatters.ts';

function canonicalSemanticAlias(d: DimensionSpec): string {
  if (d.semanticKey.startsWith('envelope:')) return d.semanticKey;
  if (d.semanticKey.startsWith('fillet:')) return d.semanticKey;
  if (d.semanticKey.startsWith('chamfer:')) return d.semanticKey;
  if (d.semanticKey.startsWith('pattern:')) return d.semanticKey;
  if (d.semanticKey.startsWith('datum:')) return d.semanticKey;
  return d.semanticKey;
}

/**
 * Parts 3 & 4 — Redundancy Elimination & Completeness Verification:
 * 1) Synthesizes missing cavity width/length/depth DOFs on the true-shape view (planar_face / section) rather than dumping onto FRONT
 * 2) Deduplicates identical semantic keys and cross-view duplicate overall spans
 * 3) Removes algebraically derivable chain-closure dimensions
 * 4) Audits every semantic B-Rep feature for complete DOFs (PCD, patterns, holes, bosses, pockets)
 */
export function resolveRedundancyAndCompleteness(
  rawDimensions: DimensionSpec[],
  features: ExtractedBrepFeature[],
  views: WireView[],
  datumSystem: DatumSystemSpec
): {
  dimensions: DimensionSpec[];
  removedDuplicates: number;
  removedDerivable: number;
  audits: FeatureDofAudit[];
  underDefinedIds: string[];
} {
  const seenKeys = new Map<string, DimensionSpec>();
  const kept: DimensionSpec[] = [];
  let removedDuplicates = 0;
  let removedDerivable = 0;

  const priorityWeight = (d: DimensionSpec): number => {
    if (d.kind === 'DATUM') return 100;
    if (d.kind === 'PATTERN_CALLOUT') return 95;
    if (d.kind === 'HOLE_CALLOUT') return 90;
    if (d.kind === 'SECTION_DIAMETER' || d.kind === 'SECTION_LINEAR') return 85;
    if (d.kind === 'ORDINATE') return 80;
    if (d.kind === 'DIAMETRAL') return 75;
    if (d.kind === 'FILLET_CALLOUT' || d.kind === 'CHAMFER_CALLOUT' || d.kind === 'ANGULAR') return 70;
    if (d.kind === 'BASELINE') return 60;
    return 50;
  };

  const sorted = [...rawDimensions].sort((a, b) => priorityWeight(b) - priorityWeight(a));

  const orthoViews = views.filter((v) => !v.section);
  const sectionViews = views.filter((v) => v.section);
  const fallbackView = orthoViews[0] ?? views[0];

  if (fallbackView) {
    for (const feat of features) {
      if (feat.kind !== 'slot' && feat.kind !== 'pocket') continue;
      // Pick the true-shape planar view for width/length instead of forcing onto FRONT
      const planarCand = selectBestViewForFeature(
        feat,
        orthoViews.length > 0 ? orthoViews : views,
        'planar_face'
      );
      const cavView = planarCand?.view ?? fallbackView;

      const alreadyWidth = sorted.some((d) => d.featureId === feat.id && d.dofTag === 'width');
      if (feat.widthMm && !alreadyWidth) {
        const p2 = feat.center3D ? projectPoint3DToView2D(feat.center3D, cavView.frame) : [0, 0];
        const halfW = feat.widthMm * 0.5;
        sorted.push({
          id: `dim_${feat.id}_width`,
          kind: 'BASELINE',
          view: cavView.name,
          bestView: cavView.name,
          featureId: feat.id,
          featureKind: feat.kind,
          dofTag: 'width',
          semanticKey: `${feat.kind}:${feat.id}:width`,
          sourceFaceIds: feat.faceIds,
          sourceEdgeIds: [],
          valueMm: feat.widthMm,
          displayText: formatIsoValue(feat.widthMm),
          anchorA: [p2[0] - halfW, p2[1]],
          anchorB: [p2[0] + halfW, p2[1]],
          orientation: 'HORIZ',
          preferredSides: ['TOP', 'BOTTOM'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 (Larghezza cava/tasca)',
          reason: `Larghezza ${feat.kind === 'slot' ? 'scanalatura/asola' : 'tasca'} (${feat.widthMm} mm)`,
          chosenViewReason: `Vista ${cavView.name} espone il contorno della cavita in vera forma`,
        });
      }
      const alreadyLength = sorted.some((d) => d.featureId === feat.id && d.dofTag === 'length');
      if (feat.lengthMm && !alreadyLength) {
        const p2 = feat.center3D ? projectPoint3DToView2D(feat.center3D, cavView.frame) : [0, 0];
        const halfL = feat.lengthMm * 0.5;
        sorted.push({
          id: `dim_${feat.id}_length`,
          kind: 'BASELINE',
          view: cavView.name,
          bestView: cavView.name,
          featureId: feat.id,
          featureKind: feat.kind,
          dofTag: 'length',
          semanticKey: `${feat.kind}:${feat.id}:length`,
          sourceFaceIds: feat.faceIds,
          sourceEdgeIds: [],
          valueMm: feat.lengthMm,
          displayText: formatIsoValue(feat.lengthMm),
          anchorA: [p2[0], p2[1] - halfL],
          anchorB: [p2[0], p2[1] + halfL],
          orientation: 'VERT',
          preferredSides: ['RIGHT', 'LEFT'],
          baselineTier: 1,
          isoRule: 'ISO 129-1 (Lunghezza cava/tasca)',
          reason: `Lunghezza ${feat.kind === 'slot' ? 'scanalatura/asola' : 'tasca'} (${feat.lengthMm} mm)`,
          chosenViewReason: `Vista ${cavView.name} espone l'estensione della cavita in vera forma`,
        });
      }
      const alreadyDepth = sorted.some((d) => d.featureId === feat.id && d.dofTag === 'depth');
      if (feat.depthMm && !alreadyDepth) {
        // Prefer section view for cavity depth if available; otherwise profile view
        const secCand = sectionViews.length > 0
          ? selectBestViewForFeature(feat, sectionViews, 'internal_section')
          : selectBestViewForFeature(feat, orthoViews, 'profile_length');
        const depthView = secCand?.view ?? cavView;
        const vb = getViewBounds2D(depthView);
        const p2 = feat.center3D ? projectPoint3DToView2D(feat.center3D, depthView.frame) : [vb.minX + 4, vb.minY + 4];
        const isSection = Boolean(depthView.section);
        sorted.push({
          id: `dim_${feat.id}_depth_note`,
          kind: 'SECTION_LINEAR',
          view: depthView.name,
          bestView: depthView.name,
          featureId: feat.id,
          featureKind: feat.kind,
          dofTag: 'depth',
          semanticKey: `${feat.kind}:${feat.id}:depth`,
          sourceFaceIds: feat.faceIds,
          sourceEdgeIds: [],
          valueMm: feat.depthMm,
          displayText: isSection ? formatIsoValue(feat.depthMm) : `DP ${formatIsoValue(feat.depthMm)}`,
          anchorA: isSection ? [p2[0], vb.maxY] : [vb.minX + 4, vb.minY + 4],
          anchorB: isSection ? [p2[0], vb.maxY - feat.depthMm] : undefined,
          center2D: isSection ? undefined : [vb.minX + 4, vb.minY + 4],
          orientation: isSection ? 'VERT' : 'RADIAL',
          preferredSides: isSection ? ['RIGHT', 'LEFT'] : ['LEADER_NE', 'LEADER_SE'],
          isSectionDimension: isSection,
          isoRule: 'ISO 129-1 (Profondita cava/tasca)',
          reason: `Profondita cava (${feat.depthMm} mm)`,
          chosenViewReason: isSection
            ? `Sezione ${depthView.name} espone la profondita interna senza linee nascoste`
            : `Vista ${depthView.name} completa il terzo grado di liberta della cava`,
        });
      }
    }
    sorted.sort((a, b) => priorityWeight(b) - priorityWeight(a));
  }

  for (const dim of sorted) {
    const alias = canonicalSemanticAlias(dim);
    if (seenKeys.has(alias)) {
      removedDuplicates++;
      continue;
    }

    if (
      (dim.kind === 'LINEAR' || dim.kind === 'BASELINE' || dim.kind === 'SECTION_LINEAR') &&
      dim.valueMm !== undefined
    ) {
      const dupHost = kept.find(
        (k) =>
          (k.kind === 'LINEAR' || k.kind === 'BASELINE' || k.kind === 'SECTION_LINEAR') &&
          k.view === dim.view &&
          k.orientation === dim.orientation &&
          Math.abs((k.valueMm ?? -1) - dim.valueMm!) < 0.08
      );
      if (dupHost) {
        dupHost.secondaryFeatureIds = Array.from(
          new Set([...(dupHost.secondaryFeatureIds ?? []), dim.featureId, ...(dim.secondaryFeatureIds ?? [])])
        );
        removedDuplicates++;
        continue;
      }
    }

    seenKeys.set(alias, dim);
    kept.push(dim);
  }

  // Algebraic chain closure guard per (view, orientation)
  const finalDims: DimensionSpec[] = [];
  for (const d of kept) {
    if (d.kind === 'BASELINE' && d.valueMm !== undefined) {
      const env = kept.find(
        (k) =>
          k.kind === 'LINEAR' &&
          k.view === d.view &&
          k.orientation === d.orientation &&
          k.valueMm !== undefined
      );
      if (env && Math.abs(d.valueMm - env.valueMm!) < 0.15) {
        removedDerivable++;
        continue;
      }
    }
    finalDims.push(d);
  }

  const auditRes = auditFeatureCompleteness(finalDims, features, views, datumSystem);
  return {
    dimensions: finalDims,
    removedDuplicates,
    removedDerivable,
    audits: auditRes.audits,
    underDefinedIds: auditRes.underDefinedIds,
  };
}

/**
 * Reusable DOF completeness audit run both after redundancy pruning and after
 * FeatureCalloutEngine / SectionAwareDimensioning / ViewResponsibilityEngine transforms.
 */
export function auditFeatureCompleteness(
  finalDims: DimensionSpec[],
  features: ExtractedBrepFeature[],
  views: WireView[],
  datumSystem: DatumSystemSpec
): {
  audits: FeatureDofAudit[];
  underDefinedIds: string[];
} {
  const audits: FeatureDofAudit[] = [];
  const underDefinedIds: string[] = [];

  const matchesFeature = (d: DimensionSpec, featId: string): boolean =>
    d.featureId === featId || (d.secondaryFeatureIds?.includes(featId) ?? false);

  const featureHasDof = (feat: ExtractedBrepFeature, dof: string): boolean => {
    // Pattern members inherit diameter & position from owning pattern
    if (feat.coveredByPatternId && (dof === 'diameter' || dof === 'posX' || dof === 'posY' || dof === 'depth')) {
      if (finalDims.some((d) => matchesFeature(d, feat.coveredByPatternId!))) return true;
    }

    // Grouped identical features covered by another representative's callout + secondaryFeatureIds
    if (feat.kind === 'pattern') {
      if (
        (dof === 'pcd' || dof === 'patternCount' || dof === 'memberDiameter') &&
        finalDims.some((d) => matchesFeature(d, feat.id) && d.kind === 'PATTERN_CALLOUT')
      ) {
        return true;
      }
      if ((dof === 'posX' || dof === 'posY') && finalDims.some((d) => matchesFeature(d, feat.id) && (d.dofTag === dof || d.dofTag === 'originX'))) {
        return true;
      }
    }

    if (
      dof === 'depth' &&
      ((feat.kind === 'hole' &&
        (feat.holeSubtype === 'blind' ||
          feat.holeSubtype === 'threaded' ||
          feat.holeSubtype === 'counterbore' ||
          feat.holeSubtype === 'countersink')) ||
        feat.kind === 'pocket' ||
        feat.kind === 'slot')
    ) {
      return finalDims.some(
        (d) =>
          matchesFeature(d, feat.id) &&
          (d.dofTag === 'depth' || d.dofTag === 'diameter' || d.kind === 'SECTION_LINEAR')
      );
    }

    if ((dof === 'width' || dof === 'length') && (feat.kind === 'pocket' || feat.kind === 'slot')) {
      if (
        finalDims.some(
          (d) =>
            matchesFeature(d, feat.id) &&
            (d.dofTag === dof ||
              (d.kind === 'BASELINE' &&
                (d.featureKind === 'pocket' || d.featureKind === 'slot') &&
                (d.secondaryFeatureIds?.includes(feat.id) ||
                  (feat.widthMm !== undefined && feat.lengthMm !== undefined && Math.abs(feat.widthMm - feat.lengthMm) < 0.3))))
        )
      ) {
        return true;
      }
    }

    if (dof === 'counterbore' && feat.kind === 'hole') {
      return finalDims.some(
        (d) => matchesFeature(d, feat.id) && (d.dofTag === 'counterbore' || d.dofTag === 'diameter')
      );
    }

    if ((dof === 'posX' || dof === 'posY') && feat.kind === 'hole' && feat.center3D) {
      if (datumSystem.datumB?.kind === 'axis' && datumSystem.datumB.featureId === feat.id) {
        return true;
      }
      const onDiaDim = finalDims.find((d) => matchesFeature(d, feat.id) && d.kind === 'HOLE_CALLOUT');
      const v = onDiaDim ? views.find((vw) => vw.name === onDiaDim.view) : undefined;
      if (v) {
        const vb = getViewBounds2D(v);
        const p2 = projectPoint3DToView2D(feat.center3D, v.frame);
        if (dof === 'posX' && Math.abs(p2[0] - (vb.minX + vb.maxX) * 0.5) < 0.25) return true;
        if (dof === 'posY' && Math.abs(p2[1] - (vb.minY + vb.maxY) * 0.5) < 0.25) return true;
      }
    }

    // Cylinder/boss length is satisfied if ANY overall LINEAR/BASELINE/SECTION_LINEAR along axisDir covers its length
    if (
      dof === 'length' &&
      (feat.kind === 'cylinder' || feat.kind === 'boss') &&
      feat.lengthMm !== undefined &&
      feat.axisDir
    ) {
      const coveredByAligned = finalDims.some((d) => {
        if (
          d.kind !== 'LINEAR' &&
          d.kind !== 'BASELINE' &&
          d.kind !== 'SECTION_LINEAR'
        ) {
          return false;
        }
        if (d.valueMm === undefined || Math.abs(d.valueMm - feat.lengthMm!) >= 0.45) return false;
        const v = views.find((vw) => vw.name === d.view);
        if (!v) return false;
        if (d.orientation === 'HORIZ') return Math.abs(dot3(feat.axisDir!, v.frame.right)) > 0.85;
        if (d.orientation === 'VERT') return Math.abs(dot3(feat.axisDir!, v.frame.up)) > 0.85;
        return false;
      });
      if (coveredByAligned) return true;
    }

    return finalDims.some(
      (d) =>
        matchesFeature(d, feat.id) &&
        (d.dofTag === dof ||
          (d.kind === 'HOLE_CALLOUT' && dof === 'diameter') ||
          (d.kind === 'FILLET_CALLOUT' && dof === 'radius') ||
          (d.kind === 'CHAMFER_CALLOUT' && dof === 'chamfer'))
    );
  };

  for (const feat of features) {
    if (feat.kind === 'planar' || feat.requiredDofs.length === 0) continue;

    const satisfiedDofs = feat.requiredDofs.filter((dof) => featureHasDof(feat, dof));
    const missingDofs = feat.requiredDofs.filter((dof) => !featureHasDof(feat, dof));
    const fullyDefined = missingDofs.length === 0;
    if (!fullyDefined) underDefinedIds.push(feat.id);

    audits.push({
      featureId: feat.id,
      featureKind: feat.kind,
      requiredDofs: feat.requiredDofs,
      satisfiedDofs,
      missingDofs,
      fullyDefined,
    });
  }

  return { audits, underDefinedIds };
}
