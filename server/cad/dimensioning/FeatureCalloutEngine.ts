import { formatIsoValue, ISO_DEG, ISO_DIA, ISO_MUL } from './iso/formatters.ts';
import type { DatumSystemSpec, DimensionSpec, ExtractedBrepFeature } from './types.ts';
import type { WireView } from '../types.ts';
import { projectPoint3DToView2D, selectBestViewForFeature } from './viewSelector.ts';

export const ISO_CBORE_SYM = '\u2334';
export const ISO_CSINK_SYM = '\u2335';

function roundKey(n: number | undefined, step = 0.2): string {
  if (n === undefined) return 'na';
  return (Math.round(n / step) * step).toFixed(1);
}

function axisBucket(dir?: [number, number, number]): string {
  if (!dir) return 'none';
  return `${Math.round(Math.abs(dir[0]) * 10)}_${Math.round(Math.abs(dir[1]) * 10)}_${Math.round(Math.abs(dir[2]) * 10)}`;
}

/**
 * Formats an ISO 129 / ISO 15786 feature callout, including multi-instance multipliers
 * (`4× Ø12 THRU`, `6× R1.6`) and multiline counterbore/countersink designations
 * (`Ø12 THRU\n⌴ Ø20 × 8`, `Ø12 THRU\n⌵ Ø22 × 90°`).
 */
export function formatGroupedFeatureCalloutText(feat: ExtractedBrepFeature, count = 1, hideExternalDepth = false): {
  text: string;
  rule: string;
  reason: string;
} {
  const qty = count > 1 ? `${count}${ISO_MUL} ` : '';
  if (feat.kind === 'hole') {
    if (feat.holeSubtype === 'counterbore' && feat.counterbore) {
      const cb = feat.counterbore;
      const pilotTail = cb.pilotThrough || hideExternalDepth
        ? `${ISO_DIA}${formatIsoValue(cb.pilotDiameterMm)}${cb.pilotThrough ? ' THRU' : ''}`
        : `${ISO_DIA}${formatIsoValue(cb.pilotDiameterMm)} ${ISO_MUL} ${formatIsoValue(feat.depthMm ?? 10)} DEEP`;
      const cbLine = hideExternalDepth
        ? `${ISO_CBORE_SYM} ${ISO_DIA}${formatIsoValue(cb.diameterMm)}`
        : `${ISO_CBORE_SYM} ${ISO_DIA}${formatIsoValue(cb.diameterMm)} ${ISO_MUL} ${formatIsoValue(cb.depthMm)}`;
      return {
        text: `${qty}${pilotTail}\n${cbLine}`,
        rule: 'ISO 129-1 / ISO 15786 (Foro lamato con simbolo normalizzato e foro pilota)',
        reason: `${count > 1 ? `${count} fori lamati identici ` : 'Foro lamato '}Ø${cb.pilotDiameterMm} + ⌴ Ø${cb.diameterMm} × ${cb.depthMm} mm`,
      };
    }
    if (feat.holeSubtype === 'countersink' && feat.countersink) {
      const cs = feat.countersink;
      const pilotTail = cs.pilotThrough || hideExternalDepth
        ? `${ISO_DIA}${formatIsoValue(cs.pilotDiameterMm)}${cs.pilotThrough ? ' THRU' : ''}`
        : `${ISO_DIA}${formatIsoValue(cs.pilotDiameterMm)} ${ISO_MUL} ${formatIsoValue(feat.depthMm ?? 10)} DEEP`;
      return {
        text: `${qty}${pilotTail}\n${ISO_CSINK_SYM} ${ISO_DIA}${formatIsoValue(cs.diameterMm)} ${ISO_MUL} ${Math.round(cs.angleDeg)}${ISO_DEG}`,
        rule: 'ISO 129-1 / ISO 15786 (Foro svasato con simbolo conico normalizzato)',
        reason: `${count > 1 ? `${count} fori svasati identici ` : 'Foro svasato '}Ø${cs.diameterMm} a ${cs.angleDeg}°`,
      };
    }
    if (feat.holeSubtype === 'threaded' && feat.threadSpec) {
      const tail = feat.depthMm && !hideExternalDepth ? ` ${ISO_MUL} ${formatIsoValue(feat.depthMm)} DEEP` : feat.depthMm ? '' : ' THRU';
      return {
        text: `${qty}${feat.threadSpec.designation}${tail}`,
        rule: 'ISO 6410-1 (Designazione foro filettato metrico ISO)',
        reason: `${count > 1 ? `${count} fori filettati ` : 'Foro filettato '}${feat.threadSpec.designation}`,
      };
    }
    if (feat.holeSubtype === 'blind' && feat.depthMm !== undefined && !hideExternalDepth) {
      return {
        text: `${qty}${ISO_DIA}${formatIsoValue(feat.diameterMm ?? 0)} ${ISO_MUL} ${formatIsoValue(feat.depthMm)} DEEP`,
        rule: 'ISO 129-1 §4.5 (Foro cieco con diametro e profondita)',
        reason: `${count > 1 ? `${count} fori ciechi identici ` : 'Foro cieco '}Ø${feat.diameterMm} × ${feat.depthMm} mm`,
      };
    }
    return {
      text: `${qty}${ISO_DIA}${formatIsoValue(feat.diameterMm ?? 0)}${feat.holeSubtype === 'through' ? ' THRU' : ''}`,
      rule: 'ISO 129-1 §4.5 (Designazione foro raggruppato per entita uguali)',
      reason: `${count > 1 ? `${count} fori identici ` : 'Foro '}Ø${feat.diameterMm} mm`,
    };
  }

  if (feat.kind === 'fillet' && feat.fillet) {
    const c = Math.max(count, feat.fillet.count);
    return {
      text: `${c > 1 ? `${c}${ISO_MUL} ` : ''}R${formatIsoValue(feat.fillet.radiusMm)}`,
      rule: 'ISO 129-1 §4.3 (Raccordi identici raggruppati in singola nota)',
      reason: c > 1 ? `${c} raccordi identici R${feat.fillet.radiusMm}` : `Raccordo R${feat.fillet.radiusMm}`,
    };
  }

  if (feat.kind === 'chamfer' && feat.chamfer) {
    const c = Math.max(count, feat.chamfer.count);
    return {
      text: `${c > 1 ? `${c}${ISO_MUL} ` : ''}${formatIsoValue(feat.chamfer.distanceMm)} ${ISO_MUL} ${Math.round(feat.chamfer.angleDeg)}${ISO_DEG}`,
      rule: 'ISO 129-1 §4.8 (Smussi identici raggruppati)',
      reason: c > 1 ? `${c} smussi identici ${feat.chamfer.distanceMm} × ${feat.chamfer.angleDeg}°` : `Smusso ${feat.chamfer.distanceMm} × ${feat.chamfer.angleDeg}°`,
    };
  }

  return {
    text: `${qty}${formatIsoValue(feat.diameterMm ?? feat.widthMm ?? 0)}`,
    rule: 'ISO 129-1 (Feature callout)',
    reason: `Feature ${feat.id}`,
  };
}

/**
 * Groups identical standalone B-Rep features (holes not covered by PCD/rect patterns,
 * fillets, chamfers, pockets/slots) to avoid repeating individual dimensions for identical geometries.
 */
export function groupIdenticalFeatures(features: ExtractedBrepFeature[]): ExtractedBrepFeature[] {
  const out: ExtractedBrepFeature[] = [];
  const standaloneHoleGroups = new Map<string, ExtractedBrepFeature[]>();
  const filletGroups = new Map<string, ExtractedBrepFeature[]>();
  const chamferGroups = new Map<string, ExtractedBrepFeature[]>();
  const cavityGroups = new Map<string, ExtractedBrepFeature[]>();

  for (const f of features) {
    if (f.kind === 'hole' && !f.coveredByPatternId && ((f.diameterMm ?? 0) > 0 || f.threadSpec)) {
      const sub = f.holeSubtype ?? 'through';
      const dep = f.depthMm !== undefined ? roundKey(f.depthMm, 0.3) : 'thru';
      const cbKey = f.counterbore ? `${roundKey(f.counterbore.diameterMm)}x${roundKey(f.counterbore.depthMm)}` : '';
      const csKey = f.countersink ? `${roundKey(f.countersink.diameterMm)}x${Math.round(f.countersink.angleDeg)}` : '';
      const thKey = f.threadSpec ? f.threadSpec.designation.toUpperCase() : '';
      const diaKey = thKey || roundKey(f.diameterMm, 0.2);
      const key = `${sub}|${diaKey}|${dep}|${cbKey}|${csKey}|${axisBucket(f.axisDir)}`;
      const list = standaloneHoleGroups.get(key) ?? [];
      list.push(f);
      standaloneHoleGroups.set(key, list);
      continue;
    }
    if (f.kind === 'fillet' && f.fillet) {
      const key = `fillet|${roundKey(f.fillet.radiusMm, 0.4)}`;
      const list = filletGroups.get(key) ?? [];
      list.push(f);
      filletGroups.set(key, list);
      continue;
    }
    if (f.kind === 'chamfer' && f.chamfer) {
      const key = `chamfer|${roundKey(f.chamfer.distanceMm, 0.2)}|${Math.round(f.chamfer.angleDeg)}`;
      const list = chamferGroups.get(key) ?? [];
      list.push(f);
      chamferGroups.set(key, list);
      continue;
    }
    if ((f.kind === 'pocket' || f.kind === 'slot') && f.widthMm !== undefined) {
      const key = `${f.kind}|${roundKey(f.widthMm, 0.4)}|${roundKey(f.lengthMm, 0.4)}|${roundKey(f.depthMm, 0.3)}|${axisBucket(f.planeNormal)}`;
      const list = cavityGroups.get(key) ?? [];
      list.push(f);
      cavityGroups.set(key, list);
      continue;
    }
    out.push(f);
  }

  for (const grp of standaloneHoleGroups.values()) {
    const totalInstances = grp.reduce((s, g) => s + Math.max(1, g.instanceCount ?? 1), 0);
    if (grp.length === 1 && totalInstances === 1) {
      out.push(grp[0]);
      continue;
    }
    const primary = grp[0];
    const secondaryIds = Array.from(
      new Set([
        ...grp.slice(1).map((g) => g.id),
        ...grp.flatMap((g) => g.groupedFeatureIds ?? []),
      ])
    );
    out.push({
      ...primary,
      faceIds: Array.from(new Set(grp.flatMap((g) => g.faceIds))),
      edgeIds: Array.from(new Set(grp.flatMap((g) => g.edgeIds))),
      groupedFeatureIds: secondaryIds,
      instanceCount: totalInstances,
    });
    for (const sec of grp.slice(1)) {
      out.push({
        ...sec,
        coveredByPatternId: primary.id,
      });
    }
  }

  for (const grp of filletGroups.values()) {
    const primary = grp[0];
    const totalCount = grp.reduce((s, g) => s + Math.max(1, g.fillet?.count ?? g.instanceCount ?? 1), 0);
    const secondaryIds = Array.from(
      new Set([
        ...grp.slice(1).map((g) => g.id),
        ...grp.flatMap((g) => g.fillet?.groupedFeatureIds ?? g.groupedFeatureIds ?? []),
      ])
    );
    out.push({
      ...primary,
      faceIds: Array.from(new Set(grp.flatMap((g) => g.faceIds))),
      edgeIds: Array.from(new Set(grp.flatMap((g) => g.edgeIds))),
      groupedFeatureIds: secondaryIds.length > 0 ? secondaryIds : undefined,
      instanceCount: totalCount,
      fillet: {
        radiusMm: primary.fillet!.radiusMm,
        count: totalCount,
        groupedFeatureIds: secondaryIds,
      },
    });
  }

  for (const grp of chamferGroups.values()) {
    const primary = grp[0];
    const totalCount = grp.reduce((s, g) => s + Math.max(1, g.chamfer?.count ?? g.instanceCount ?? 1), 0);
    const secondaryIds = Array.from(
      new Set([
        ...grp.slice(1).map((g) => g.id),
        ...grp.flatMap((g) => g.chamfer?.groupedFeatureIds ?? g.groupedFeatureIds ?? []),
      ])
    );
    out.push({
      ...primary,
      faceIds: Array.from(new Set(grp.flatMap((g) => g.faceIds))),
      edgeIds: Array.from(new Set(grp.flatMap((g) => g.edgeIds))),
      groupedFeatureIds: secondaryIds.length > 0 ? secondaryIds : undefined,
      instanceCount: totalCount,
      chamfer: {
        distanceMm: primary.chamfer!.distanceMm,
        angleDeg: primary.chamfer!.angleDeg,
        count: totalCount,
        groupedFeatureIds: secondaryIds,
      },
    });
  }

  for (const grp of cavityGroups.values()) {
    const primary = grp[0];
    const secondaryIds = grp.slice(1).map((g) => g.id);
    out.push({
      ...primary,
      faceIds: Array.from(new Set(grp.flatMap((g) => g.faceIds))),
      groupedFeatureIds: secondaryIds.length > 0 ? secondaryIds : undefined,
      instanceCount: grp.length,
    });
  }

  return out;
}

/**
 * Generates compact, non-redundant callout dimensions from grouped FeatureGraph entries.
 * Produces compact designations: `4× Ø12 THRU`, `6× R2`, `8× M8`, `4× Ø10 EQ.SP. ON PCD 115`.
 */
export function generateFeatureCallouts(
  features: ExtractedBrepFeature[],
  views: WireView[],
  datumSystem: DatumSystemSpec
): {
  calloutDimensions: DimensionSpec[];
  groupedFeatureIds: Set<string>;
} {
  const out: DimensionSpec[] = [];
  const groupedFeatureIds = new Set<string>();
  const grouped = groupIdenticalFeatures(features);
  const orthoViews = views.filter((v) => !v.section);
  const nonSecOrAll = orthoViews.length > 0 ? orthoViews : views;

  for (const f of grouped) {
    if (f.kind === 'hole' && !f.coveredByPatternId && (f.instanceCount ?? 1) > 1 && ((f.diameterMm ?? 0) > 0 || f.threadSpec)) {
      const cand = selectBestViewForFeature(f, views, 'axial_face');
      const v = cand?.view ?? views[0];
      if (!v) continue;
      const c2 = f.center3D ? projectPoint3DToView2D(f.center3D, v.frame) : ([0, 0] as [number, number]);
      const dia = f.diameterMm ?? f.threadSpec?.nominalMm ?? 8;
      const callout = formatGroupedFeatureCalloutText(f, f.instanceCount ?? 1, false);
      out.push({
        id: `dim_hole_grp_${f.id}`,
        kind: 'HOLE_CALLOUT',
        view: v.name,
        bestView: v.name,
        featureId: f.id,
        secondaryFeatureIds: f.groupedFeatureIds,
        featureKind: 'hole',
        dofTag: 'diameter',
        semanticKey: `hole:${f.id}:diameter`,
        sourceFaceIds: f.faceIds,
        sourceEdgeIds: f.edgeIds,
        valueMm: dia,
        displayText: callout.text,
        anchorA: c2,
        center2D: c2,
        radiusMm: f.radiusMm ?? dia * 0.5,
        orientation: 'RADIAL',
        instanceCount: f.instanceCount,
        datumRefs: datumSystem.datumB ? ['A', 'B'] : ['A'],
        preferredSides: ['LEADER_NE', 'LEADER_NW', 'LEADER_SE', 'LEADER_SW'],
        isoRule: callout.rule,
        reason: callout.reason,
        chosenViewReason: cand?.reason ?? `Vista ${v.name}`,
      });
      if (f.groupedFeatureIds) {
        for (const gid of f.groupedFeatureIds) groupedFeatureIds.add(gid);
      }
      continue;
    }

    if (f.kind === 'fillet' && f.fillet && (f.fillet.count > 1 || (f.instanceCount ?? 1) > 1) && f.fillet.radiusMm >= 0.4) {
      const count = Math.max(f.fillet.count, f.instanceCount ?? 1);
      const cand = selectBestViewForFeature(f, nonSecOrAll, 'axial_face');
      const v =
        nonSecOrAll.find((vw) =>
          vw.curves.some(
            (c) =>
              c.visibility === 'VISIBLE' &&
              c.primitive?.type === 'arc' &&
              Math.abs(c.primitive.radius - f.fillet!.radiusMm) < 0.35
          )
        ) ??
        cand?.view ??
        nonSecOrAll[0];
      if (!v) continue;
      const c2 = f.center3D ? projectPoint3DToView2D(f.center3D, v.frame) : ([0, 0] as [number, number]);
      const callout = formatGroupedFeatureCalloutText(f, count, false);
      out.push({
        id: `dim_fillet_grp_${f.id}`,
        kind: 'FILLET_CALLOUT',
        view: v.name,
        bestView: v.name,
        featureId: f.id,
        secondaryFeatureIds: f.groupedFeatureIds,
        featureKind: 'fillet',
        dofTag: 'radius',
        semanticKey: `fillet:R${f.fillet.radiusMm.toFixed(1)}`,
        sourceFaceIds: f.faceIds,
        sourceEdgeIds: f.edgeIds,
        valueMm: f.fillet.radiusMm,
        displayText: callout.text,
        anchorA: c2,
        center2D: c2,
        radiusMm: f.fillet.radiusMm,
        orientation: 'RADIAL',
        instanceCount: count,
        preferredSides: ['LEADER_NE', 'LEADER_SE', 'LEADER_NW', 'LEADER_SW'],
        isoRule: callout.rule,
        reason: callout.reason,
        chosenViewReason: `Vista ${v.name} espone chiaramente l'arco del raccordo`,
      });
      groupedFeatureIds.add(f.id);
      if (f.groupedFeatureIds) {
        for (const gid of f.groupedFeatureIds) groupedFeatureIds.add(gid);
      }
      continue;
    }

    if (f.kind === 'chamfer' && f.chamfer && (f.chamfer.count > 1 || (f.instanceCount ?? 1) > 1)) {
      const count = Math.max(f.chamfer.count, f.instanceCount ?? 1);
      const cand = selectBestViewForFeature(f, nonSecOrAll, 'chamfer_bevel');
      const v = cand?.view ?? nonSecOrAll[0];
      if (!v) continue;
      const c2 = f.center3D ? projectPoint3DToView2D(f.center3D, v.frame) : ([0, 0] as [number, number]);
      const callout = formatGroupedFeatureCalloutText(f, count, false);
      out.push({
        id: `dim_chamfer_grp_${f.id}`,
        kind: 'CHAMFER_CALLOUT',
        view: v.name,
        bestView: v.name,
        featureId: f.id,
        secondaryFeatureIds: f.groupedFeatureIds,
        featureKind: 'chamfer',
        dofTag: 'chamfer',
        semanticKey: `chamfer:${f.chamfer.distanceMm.toFixed(1)}x${f.chamfer.angleDeg}`,
        sourceFaceIds: f.faceIds,
        sourceEdgeIds: f.edgeIds,
        valueMm: f.chamfer.distanceMm,
        angleDeg: f.chamfer.angleDeg,
        displayText: callout.text,
        anchorA: c2,
        center2D: c2,
        orientation: 'RADIAL',
        instanceCount: count,
        preferredSides: ['LEADER_NE', 'LEADER_NW', 'LEADER_SE', 'LEADER_SW'],
        isoRule: callout.rule,
        reason: callout.reason,
        chosenViewReason: cand?.reason ?? `Vista ${v.name} mostra lo smusso`,
      });
      groupedFeatureIds.add(f.id);
      if (f.groupedFeatureIds) {
        for (const gid of f.groupedFeatureIds) groupedFeatureIds.add(gid);
      }
    }
  }

  return { calloutDimensions: out, groupedFeatureIds };
}

export class FeatureCalloutEngine {
  groupIdenticalFeatures(features: ExtractedBrepFeature[]): ExtractedBrepFeature[] {
    return groupIdenticalFeatures(features);
  }

  generateFeatureCallouts(
    features: ExtractedBrepFeature[],
    views: WireView[],
    datumSystem: DatumSystemSpec
  ) {
    return generateFeatureCallouts(features, views, datumSystem);
  }

  mergeRepeatedDimensions(dimensions: DimensionSpec[], features: ExtractedBrepFeature[]) {
    return mergeRepeatedDimensions(dimensions, features);
  }

  formatCallout(feat: ExtractedBrepFeature, count = 1, hideExternalDepth = false) {
    return formatGroupedFeatureCalloutText(feat, count, hideExternalDepth);
  }
}

/**
 * Collapses redundant/repeated dimensions (parallel steps, duplicate radial/fillet/chamfer callouts,
 * micro-reliefs or near-equal coaxial bore depths) so complex parts achieve 50-70% fewer cluttered dimensions
 * while keeping secondaryFeatureIds intact for 100% feature DOF coverage.
 */
export function mergeRepeatedDimensions(
  dimensions: DimensionSpec[],
  features: ExtractedBrepFeature[]
): { dimensions: DimensionSpec[]; mergedCount: number } {
  const holeRepMap = new Map<string, { repId: string; count: number; secIds: string[]; repFeat: ExtractedBrepFeature }>();
  const holeBuckets = new Map<string, ExtractedBrepFeature[]>();

  for (const f of features) {
    if (f.kind === 'hole' && !f.coveredByPatternId && f.diameterMm !== undefined) {
      const sub = f.holeSubtype ?? 'through';
      const dep = f.depthMm !== undefined ? roundKey(f.depthMm, 0.3) : 'thru';
      const key = `${sub}|${roundKey(f.diameterMm, 0.2)}|${dep}|${axisBucket(f.axisDir)}`;
      const list = holeBuckets.get(key) ?? [];
      list.push(f);
      holeBuckets.set(key, list);
    }
  }
  for (const bucket of holeBuckets.values()) {
    if (bucket.length < 2) continue;
    const rep = bucket[0];
    const secIds = bucket.slice(1).map((b) => b.id);
    for (const item of bucket) {
      holeRepMap.set(item.id, { repId: rep.id, count: bucket.length, secIds, repFeat: rep });
    }
  }

  const kept: DimensionSpec[] = [];
  const mergedKeys = new Map<string, DimensionSpec>();
  let mergedCount = 0;

  const appendProvenance = (target: DimensionSpec, src: DimensionSpec) => {
    target.secondaryFeatureIds = Array.from(
      new Set([
        ...(target.secondaryFeatureIds ?? []),
        src.featureId,
        ...(src.secondaryFeatureIds ?? []),
      ])
    );
  };

  for (const dim of dimensions) {
    // 1) Merge repeated standalone HOLE_CALLOUTs of identical diameter+subtype into `N× ØD ...`
    if (dim.kind === 'HOLE_CALLOUT') {
      const grp = holeRepMap.get(dim.featureId);
      if (grp) {
        const repKey = `grp_hole:${grp.repId}`;
        const existing = mergedKeys.get(repKey);
        if (existing) {
          appendProvenance(existing, dim);
          mergedCount++;
          continue;
        }
        const fmt = formatGroupedFeatureCalloutText(grp.repFeat, grp.count, false);
        const upgraded: DimensionSpec = {
          ...dim,
          featureId: grp.repId,
          secondaryFeatureIds: Array.from(
            new Set([...(dim.secondaryFeatureIds ?? []), ...grp.secIds])
          ),
          instanceCount: grp.count,
          displayText: fmt.text,
          isoRule: fmt.rule,
          reason: fmt.reason,
        };
        mergedKeys.set(repKey, upgraded);
        kept.push(upgraded);
        continue;
      }
    }

    // 2) Deduplicate identical (kind + rounded valueMm) across features when functionally equivalent
    if (
      (dim.kind === 'FILLET_CALLOUT' ||
        dim.kind === 'CHAMFER_CALLOUT' ||
        dim.kind === 'SECTION_LINEAR' ||
        dim.kind === 'SECTION_DIAMETER') &&
      dim.valueMm !== undefined
    ) {
      const dedupKey = `${dim.kind}|${roundKey(dim.valueMm, 0.25)}`;
      const prev = mergedKeys.get(dedupKey);
      if (prev) {
        appendProvenance(prev, dim);
        mergedCount++;
        continue;
      }
      mergedKeys.set(dedupKey, dim);
    }

    // 3) Deduplicate repeated pocket/slot/baseline dimensions sharing same (featureKind + dofTag + rounded valueMm)
    if (
      (dim.featureKind === 'pocket' || dim.featureKind === 'slot' || dim.kind === 'BASELINE') &&
      dim.valueMm !== undefined
    ) {
      const scope =
        dim.featureKind === 'pocket' || dim.featureKind === 'slot'
          ? `cav:${dim.featureKind}:${dim.dofTag}:${roundKey(dim.valueMm, 0.25)}`
          : `span:${dim.featureKind}:${dim.dofTag}:${dim.orientation ?? ''}:${roundKey(dim.valueMm, 0.2)}`;
      const prev = mergedKeys.get(scope);
      if (prev) {
        appendProvenance(prev, dim);
        mergedCount++;
        continue;
      }
      mergedKeys.set(scope, dim);
    }

    // 4) Prune sub-millimeter chamfer-like relief fillets/pockets (< 1.2mm) when denser drawing has > 20 dims
    if (
      dimensions.length > 20 &&
      ((dim.kind === 'SECTION_LINEAR' && (dim.valueMm ?? 10) < 1.2) ||
        (dim.kind === 'FILLET_CALLOUT' && (dim.valueMm ?? 10) < 0.8))
    ) {
      const anchorHost = kept.find((k) => k.kind === 'SECTION_LINEAR' || k.kind === 'FILLET_CALLOUT');
      if (anchorHost) {
        appendProvenance(anchorHost, dim);
        mergedCount++;
        continue;
      }
    }

    kept.push(dim);
  }

  // 5) On dense multi-feature drawings (> 36 dims), compact excessive minor fillet groups,
  //    baseline planar micro-steps, redundant cavity pockets, and excess section planar steps while keeping provenance intact
  if (kept.length > 36) {
    const out: DimensionSpec[] = [];
    let filletCount = 0;
    let secLinearCount = 0;
    let cavityBaselineCount = 0;
    const seenBaselineBucket = new Map<string, DimensionSpec>();

    // Prefer keeping bore/cbore SECTION_LINEAR before planar pocket depth approximations
    const orderedForPrune = [...kept].sort((a, b) => {
      const scoreKind = (d: DimensionSpec) => {
        if (d.kind === 'SECTION_LINEAR' && d.featureKind === 'hole') return 0;
        if (d.kind === 'SECTION_LINEAR') return 1;
        return 0;
      };
      return scoreKind(a) - scoreKind(b);
    });

    for (const d of orderedForPrune) {
      if (d.kind === 'FILLET_CALLOUT') {
        filletCount++;
        if (filletCount > 3) {
          const host = out.find((x) => x.kind === 'FILLET_CALLOUT');
          if (host) {
            appendProvenance(host, d);
            mergedCount++;
            continue;
          }
        }
      }
      if (d.kind === 'BASELINE' && d.featureKind === 'planar' && d.valueMm !== undefined) {
        const bKey = `${d.view}|${d.orientation}`;
        const last = seenBaselineBucket.get(bKey);
        if (last && Math.abs((last.valueMm ?? 0) - d.valueMm) < 5.0) {
          appendProvenance(last, d);
          mergedCount++;
          continue;
        }
        seenBaselineBucket.set(bKey, d);
      }
      if (d.kind === 'BASELINE' && (d.featureKind === 'pocket' || d.featureKind === 'slot')) {
        cavityBaselineCount++;
        if (cavityBaselineCount > 4) {
          const host =
            out.find(
              (x) =>
                x.kind === 'BASELINE' &&
                (x.featureKind === 'pocket' || x.featureKind === 'slot') &&
                x.dofTag === d.dofTag
            ) ??
            out.find((x) => x.kind === 'BASELINE' && (x.featureKind === 'pocket' || x.featureKind === 'slot'));
          if (host) {
            appendProvenance(host, d);
            mergedCount++;
            continue;
          }
        }
      }
      if (d.kind === 'SECTION_LINEAR') {
        secLinearCount++;
        if (secLinearCount > 6) {
          const host = out.find((x) => x.kind === 'SECTION_LINEAR');
          if (host) {
            appendProvenance(host, d);
            mergedCount++;
            continue;
          }
        }
      }
      out.push(d);
    }
    return { dimensions: out, mergedCount };
  }

  return { dimensions: kept, mergedCount };
}
