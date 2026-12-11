import { dot3 } from '../frames.ts';
import type { Vec2, Vec3, ViewFrame, WireView } from '../types.ts';
import type { ExtractedBrepFeature, ViewSelectionCandidate } from './types.ts';

const CANONICAL_ORDER: Record<string, number> = {
  FRONT: 1.0,
  TOP: 0.9,
  LEFT: 0.85,
  RIGHT: 0.8,
  BOTTOM: 0.65,
  REAR: 0.5,
};

export function projectPoint3DToView2D(pt: Vec3, frame: ViewFrame): Vec2 {
  const dx = pt[0] - frame.origin[0];
  const dy = pt[1] - frame.origin[1];
  const dz = pt[2] - frame.origin[2];
  return [
    dx * frame.right[0] + dy * frame.right[1] + dz * frame.right[2],
    dx * frame.up[0] + dy * frame.up[1] + dz * frame.up[2],
  ];
}

export function projectDir3DToView2D(dir: Vec3, frame: ViewFrame): Vec2 {
  return [
    dir[0] * frame.right[0] + dir[1] * frame.right[1] + dir[2] * frame.right[2],
    dir[0] * frame.up[0] + dir[1] * frame.up[1] + dir[2] * frame.up[2],
  ];
}

export function computeFeatureVisibilityInView(feature: ExtractedBrepFeature, view: WireView): {
  visibleCount: number;
  hiddenCount: number;
  hiddenRatio: number;
} {
  const faceSet = new Set(feature.faceIds);
  const featIds = new Set<string>([feature.id]);
  if (feature.originFeatureId) featIds.add(feature.originFeatureId);
  if (feature.coaxialGroupId) featIds.add(feature.coaxialGroupId);
  if (feature.pattern?.memberFeatureIds) {
    for (const mid of feature.pattern.memberFeatureIds) featIds.add(mid);
  }

  let visibleCount = 0;
  let hiddenCount = 0;
  for (const c of view.curves) {
    const prov = c.provenance;
    if (!prov) continue;
    const hitFace = prov.sourceFaceIds?.some((fid) => faceSet.has(fid));
    const hitFeat =
      (prov.featureId && featIds.has(prov.featureId)) ||
      prov.featureIds?.some((fid) => featIds.has(fid));
    if (hitFace || hitFeat) {
      if (c.visibility === 'VISIBLE') visibleCount++;
      else hiddenCount++;
    }
  }
  const total = visibleCount + hiddenCount;
  if (total === 0) {
    // Fallback to global view hidden ratio if provenance lacks direct face link
    const vAll = view.curves.filter((c) => c.visibility === 'VISIBLE').length;
    const hAll = view.curves.filter((c) => c.visibility === 'HIDDEN').length;
    const totAll = vAll + hAll;
    return {
      visibleCount: vAll > 0 ? 1 : 0,
      hiddenCount: 0,
      hiddenRatio: totAll > 0 ? hAll / totAll : 0.25,
    };
  }
  return {
    visibleCount,
    hiddenCount,
    hiddenRatio: hiddenCount / total,
  };
}

export type ViewIntent = 'axial_face' | 'profile_length' | 'internal_section' | 'planar_face' | 'chamfer_bevel';

/**
 * Part 13 — Automatic Best-View Selection:
 * Strict ISO priority:
 * 1) True-shape view (zero foreshortening)
 * 2) Fewest hidden lines (visible geometry preferred)
 * 3) Section view (for internal cavities, blind depths, internal steps)
 * 4) Canonical view hierarchy (FRONT > TOP > LEFT > RIGHT > BOTTOM > REAR)
 */
export function selectBestViewForFeature(
  feature: ExtractedBrepFeature,
  views: WireView[],
  intent: ViewIntent
): ViewSelectionCandidate | null {
  if (views.length === 0) return null;

  const ranked: ViewSelectionCandidate[] = [];
  for (const view of views) {
    const vd = view.frame.view_direction;
    let trueShapeScore = 0.5;
    if (intent === 'axial_face' && feature.axisDir) {
      // True circle occurs when axisDir is parallel to view_direction
      trueShapeScore = Math.abs(dot3(feature.axisDir, vd));
    } else if ((intent === 'profile_length' || intent === 'internal_section') && feature.axisDir) {
      // True length/depth occurs when axisDir is perpendicular to view_direction
      trueShapeScore = 1 - Math.abs(dot3(feature.axisDir, vd));
    } else if (intent === 'planar_face' && feature.planeNormal) {
      trueShapeScore = Math.abs(dot3(feature.planeNormal, vd));
    } else if (intent === 'chamfer_bevel' && feature.axisDir) {
      trueShapeScore = 1 - Math.abs(dot3(feature.axisDir, vd));
    }

    const vis = computeFeatureVisibilityInView(feature, view);
    const visibilityBonus = vis.visibleCount > 0 ? 1 - vis.hiddenRatio : 0.15 * (1 - vis.hiddenRatio);
    const sectionBonus =
      intent === 'internal_section'
        ? view.section
          ? 1.0
          : 0.2
        : view.section
          ? 0.45
          : 0.85;
    const baseKey = view.source_view ?? view.name;
    const canon = CANONICAL_ORDER[baseKey] ?? 0.6;

    // Priority weighting: True-shape (45) -> Visibility/No-hidden (30) -> Section match (18) -> Canonical (7)
    const totalScore =
      trueShapeScore * 45 +
      visibilityBonus * 30 +
      sectionBonus * 18 +
      canon * 7;

    let reason = `True-shape=${(trueShapeScore * 100).toFixed(0)}%, visibilità=${((1 - vis.hiddenRatio) * 100).toFixed(0)}%`;
    if (view.section && intent === 'internal_section') {
      reason = `Vista in sezione ${view.name}: geometria interna esposta senza linee nascoste`;
    } else if (intent === 'axial_face' && trueShapeScore > 0.96) {
      reason = `Vista frontale all'asse (${view.name}): vera forma circolare senza scorcio`;
    } else if (intent === 'profile_length' && trueShapeScore > 0.96) {
      reason = `Vista longitudinale (${view.name}): vera grandezza assiale/profondità`;
    }

    ranked.push({
      view,
      trueShapeScore,
      hiddenRatio: vis.hiddenRatio,
      visibleCurveCount: vis.visibleCount,
      isSection: Boolean(view.section),
      totalScore,
      reason,
    });
  }

  ranked.sort((a, b) => b.totalScore - a.totalScore);
  return ranked[0] ?? null;
}

export function getViewBounds2D(view: WireView): { minX: number; minY: number; maxX: number; maxY: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const c of view.curves) {
    for (const [x, y] of c.points) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (c.primitive?.type === 'circle') {
      const [cx, cy] = c.primitive.center;
      const r = c.primitive.radius;
      if (cx - r < minX) minX = cx - r;
      if (cx + r > maxX) maxX = cx + r;
      if (cy - r < minY) minY = cy - r;
      if (cy + r > maxY) maxY = cy + r;
    }
  }
  if (!Number.isFinite(minX)) return { minX: -10, minY: -10, maxX: 10, maxY: 10 };
  return { minX, minY, maxX, maxY };
}
