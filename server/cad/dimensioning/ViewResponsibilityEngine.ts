import { dot3 } from '../frames.ts';
import type { Bounds6, Vec2, Vec3, WireView } from '../types.ts';
import type {
  DatumSystemSpec,
  DimensionSpec,
  ExtractedBrepFeature,
  ViewResponsibility,
} from './types.ts';
import {
  computeFeatureVisibilityInView,
  getViewBounds2D,
  projectPoint3DToView2D,
} from './viewSelector.ts';

export type { ViewResponsibility };

const CANONICAL_PRIORITY: Record<string, number> = {
  FRONT: 1.0,
  TOP: 0.92,
  LEFT: 0.86,
  RIGHT: 0.84,
  BOTTOM: 0.68,
  REAR: 0.56,
};

function envelopeAxisFromSemanticKey(key: string): Vec3 | null {
  if (key === 'envelope:X') return [1, 0, 0];
  if (key === 'envelope:Y') return [0, 1, 0];
  if (key === 'envelope:Z') return [0, 0, 1];
  return null;
}

/**
 * Evaluates view suitability (0..100) for a given dimension strictly implementing the 7 ISO ViewResponsibility rules:
 * 1) Cylindrical diameters -> view where cylinder appears circular (unless multi-stepped longitudinal profile)
 * 2) PCD -> flange circular front view
 * 3) Hole patterns -> view normal to pattern axis
 * 4) Axial lengths -> longitudinal profile view
 * 5) Depths -> section view
 * 6) Internal details -> section view
 * 7) Overall dimensions -> primary / orthogonal bounding views (no duplication across views)
 */
export function computeViewFitness(
  dimension: DimensionSpec,
  view: WireView,
  features: ExtractedBrepFeature[] = []
): number {
  const feat = features.find((f) => f.id === dimension.featureId);
  const vd = view.frame.view_direction;
  const isSection = Boolean(view.section);

  // Rule 5 & 6: Depths & internal details -> Section view strictly preferred when available
  if (
    dimension.isSectionDimension ||
    dimension.kind === 'SECTION_LINEAR' ||
    dimension.kind === 'SECTION_DIAMETER' ||
    dimension.dofTag === 'depth' ||
    dimension.dofTag === 'wallThickness'
  ) {
    let score = isSection ? 85 : 22;
    const axis = feat?.axisDir ?? feat?.planeNormal;
    if (axis) {
      // Longitudinal true depth requires axis perpendicular to view_direction
      const perp = 1 - Math.abs(dot3(axis, vd));
      if (perp < 0.75) return 0; // Cannot measure depth along viewing direction
      score += perp * 15;
    }
    return Number(Math.min(100, score).toFixed(1));
  }

  // Standard external dimensions shouldn't normally move onto section views unless already internal
  if (isSection && dimension.kind !== 'HOLE_CALLOUT') {
    return 12;
  }

  // Rule 2 & 3: PCD and Hole Patterns -> view normal to pattern axis (circular/true pattern plane)
  if (dimension.kind === 'PATTERN_CALLOUT' || (feat?.kind === 'pattern' && (dimension.dofTag === 'posX' || dimension.dofTag === 'posY' || dimension.dofTag === 'originX'))) {
    const axis = feat?.axisDir ?? [0, 0, 1];
    const align = Math.abs(dot3(axis, vd));
    if (align < 0.9) return 0; // Foreshortened view cannot show true PCD or pattern grid
    const vis = feat ? computeFeatureVisibilityInView(feat, view) : { hiddenRatio: 0.1, visibleCount: 1 };
    const canon = CANONICAL_PRIORITY[view.name] ?? 0.5;
    return Number((72 + align * 15 + (1 - vis.hiddenRatio) * 10 + canon * 3).toFixed(1));
  }

  // Rule 1: Cylindrical & Hole Diameters
  if (dimension.kind === 'HOLE_CALLOUT' || (dimension.kind === 'DIAMETRAL' && (feat?.kind === 'cylinder' || feat?.kind === 'boss' || feat?.kind === 'hole'))) {
    const axis = feat?.axisDir;
    if (axis) {
      const circularAlign = Math.abs(dot3(axis, vd));
      const profileAlign = 1 - circularAlign;
      const vis = feat ? computeFeatureVisibilityInView(feat, view) : { hiddenRatio: 0.15, visibleCount: 1 };
      if (dimension.kind === 'HOLE_CALLOUT') {
        if (circularAlign < 0.9) return 0;
        const canon = CANONICAL_PRIORITY[view.name] ?? 0.5;
        return Number((72 + circularAlign * 15 + (1 - vis.hiddenRatio) * 10 + canon * 3).toFixed(1));
      }
      // Check if coaxial stepped shaft with multiple diameters -> profile view is competitive or preferred
      const coaxialSiblings = features.filter((f) => f.coaxialGroupId && f.coaxialGroupId === feat?.coaxialGroupId);
      if (coaxialSiblings.length > 1) {
        if (profileAlign >= 0.9) {
          return Number((84 + profileAlign * 10 + (1 - vis.hiddenRatio) * 6).toFixed(1));
        }
        if (circularAlign >= 0.9) {
          return Number((74 + (1 - vis.hiddenRatio) * 10).toFixed(1));
        }
        return 0;
      }
      // Single cylinder / boss -> circular view strongly preferred, profile view valid alternative for load balancing
      if (circularAlign >= 0.9) {
        return Number((86 + (1 - vis.hiddenRatio) * 10 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 4).toFixed(1));
      }
      if (profileAlign >= 0.9) {
        return Number((72 + (1 - vis.hiddenRatio) * 10 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 4).toFixed(1));
      }
      return 0;
    }
  }

  // Pocket / Slot in-plane width & length -> planar true-shape view (planeNormal parallel to view_direction)
  if ((feat?.kind === 'pocket' || feat?.kind === 'slot') && (dimension.dofTag === 'width' || dimension.dofTag === 'length')) {
    if (feat.planeNormal) {
      const normalAlign = Math.abs(dot3(feat.planeNormal, vd));
      if (normalAlign < 0.88) return 0;
      return isSection ? 15 : Number((78 + normalAlign * 15).toFixed(1));
    }
    return isSection ? 15 : 75;
  }

  // Rule 4: Axial lengths (cylinder length, boss height, stepped shoulder baseline)
  if (
    dimension.dofTag === 'length' ||
    (dimension.kind === 'BASELINE' && (feat?.kind === 'cylinder' || feat?.kind === 'boss' || feat?.kind === 'planar'))
  ) {
    const dir = feat?.axisDir ?? feat?.planeNormal;
    if (dir) {
      const projRight = Math.abs(dot3(dir, view.frame.right));
      const projUp = Math.abs(dot3(dir, view.frame.up));
      const inPlane = Math.max(projRight, projUp);
      if (inPlane < 0.9) return 0; // Foreshortened!
      const vis = feat ? computeFeatureVisibilityInView(feat, view) : { hiddenRatio: 0.15, visibleCount: 1 };
      const profileBonus = feat?.kind === 'cylinder' || feat?.kind === 'boss' ? 12 : 6;
      const canon = CANONICAL_PRIORITY[view.name] ?? 0.5;
      return Number((65 + inPlane * 12 + profileBonus + (1 - vis.hiddenRatio) * 8 + canon * 3).toFixed(1));
    }
  }

  // Rule 7: Overall bounding dimensions (LINEAR envelope:X/Y/Z)
  if (dimension.kind === 'LINEAR') {
    const axis = envelopeAxisFromSemanticKey(dimension.semanticKey);
    if (axis) {
      const alongRight = Math.abs(dot3(axis, view.frame.right));
      const alongUp = Math.abs(dot3(axis, view.frame.up));
      if (Math.max(alongRight, alongUp) < 0.92) return 0;
      const primaryBias = view.name === 'FRONT' ? 12 : view.name === 'TOP' ? 8 : view.name === 'LEFT' || view.name === 'RIGHT' ? 7 : 3;
      return Number((78 + primaryBias).toFixed(1));
    }
    const vb = getViewBounds2D(view);
    const val = dimension.valueMm ?? 0;
    if (
      Math.abs((vb.maxX - vb.minX) - val) < 0.5 ||
      Math.abs((vb.maxY - vb.minY) - val) < 0.5
    ) {
      return 74;
    }
    return 0;
  }

  // Datum symbol placement requires edge-on plane or axial view
  if (dimension.kind === 'DATUM' && feat?.planeNormal) {
    const edgeOn = 1 - Math.abs(dot3(feat.planeNormal, vd));
    if (edgeOn < 0.9) return 0;
    return Number((75 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 15).toFixed(1));
  }
  if (dimension.kind === 'DATUM') {
    // Axis datum or generic datum
    if (dimension.datumLetter === 'B' && feat?.axisDir) {
      return Math.abs(dot3(feat.axisDir, vd)) > 0.92 ? 90 : 0;
    }
    return isSection ? 0 : 72;
  }

  // Fillets, Chamfers, Ordinates, Angular, Slot/Pocket width/length
  if (dimension.kind === 'ORDINATE' || dimension.dofTag === 'posX' || dimension.dofTag === 'posY') {
    const axis = feat?.axisDir;
    if (axis && Math.abs(dot3(axis, vd)) < 0.9) return 0;
    return isSection ? 0 : 76 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 10;
  }

  if (dimension.kind === 'FILLET_CALLOUT') {
    const hasArc = view.curves.some(
      (c) => c.visibility === 'VISIBLE' && (c.primitive?.type === 'arc' || c.kind === 'TANGENT_FILLET')
    );
    const vis = feat ? computeFeatureVisibilityInView(feat, view) : { hiddenRatio: 0.2, visibleCount: 1 };
    return isSection ? 10 : Number((55 + (hasArc ? 25 : 5) + (1 - vis.hiddenRatio) * 15).toFixed(1));
  }

  if (dimension.kind === 'CHAMFER_CALLOUT' || dimension.kind === 'ANGULAR') {
    const dir = feat?.axisDir ?? feat?.planeNormal;
    if (dir && Math.abs(dot3(dir, vd)) > 0.35 && dimension.kind === 'ANGULAR') return 0;
    const vis = feat ? computeFeatureVisibilityInView(feat, view) : { hiddenRatio: 0.2, visibleCount: 1 };
    return isSection ? 10 : Number((62 + (1 - vis.hiddenRatio) * 20 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 8).toFixed(1));
  }

  if ((feat?.kind === 'pocket' || feat?.kind === 'slot') && (dimension.dofTag === 'width' || dimension.dofTag === 'length')) {
    if (feat.planeNormal) {
      const normalAlign = Math.abs(dot3(feat.planeNormal, vd));
      if (normalAlign < 0.88) return 0;
      return isSection ? 15 : Number((75 + normalAlign * 15).toFixed(1));
    }
  }

  return isSection ? 10 : 60 + (CANONICAL_PRIORITY[view.name] ?? 0.5) * 10;
}

/**
 * Re-projects model-space 2D anchor points cleanly into `targetView.frame` when a dimension is
 * routed or balanced onto a different view.
 */
export function reprojectDimensionToView(
  dim: DimensionSpec,
  targetView: WireView,
  features: ExtractedBrepFeature[],
  datumSystem?: DatumSystemSpec
): DimensionSpec {
  if (dim.view === targetView.name) {
    return { ...dim, bestView: targetView.name };
  }

  const feat = features.find((f) => f.id === dim.featureId);
  const tvb = getViewBounds2D(targetView);
  let anchorA: Vec2 = dim.anchorA;
  let anchorB: Vec2 | undefined = dim.anchorB;
  let center2D: Vec2 | undefined = dim.center2D;
  let orientation = dim.orientation;
  let preferredSides = dim.preferredSides;

  if (dim.kind === 'LINEAR') {
    const axis = envelopeAxisFromSemanticKey(dim.semanticKey);
    const alignRight = axis ? Math.abs(dot3(axis, targetView.frame.right)) > 0.9 : Math.abs((tvb.maxX - tvb.minX) - (dim.valueMm ?? 0)) < 0.5;
    if (alignRight) {
      orientation = 'HORIZ';
      anchorA = [tvb.minX, tvb.minY];
      anchorB = [tvb.maxX, tvb.minY];
      preferredSides = ['BOTTOM', 'TOP'];
    } else {
      orientation = 'VERT';
      anchorA = [tvb.minX, tvb.minY];
      anchorB = [tvb.minX, tvb.maxY];
      preferredSides = ['LEFT', 'RIGHT'];
    }
  } else if (dim.kind === 'DATUM' && datumSystem) {
    const dat = [datumSystem.datumA, datumSystem.datumB, datumSystem.datumC].find(
      (d) => d && d.letter === dim.datumLetter
    );
    if (dat) {
      const pt2 = projectPoint3DToView2D(dat.point3D, targetView.frame);
      if (dat.kind === 'plane') {
        const nr = dot3(dat.normal3D, targetView.frame.right);
        const nu = dot3(dat.normal3D, targetView.frame.up);
        const side = Math.abs(nr) >= Math.abs(nu) ? (nr >= 0 ? 'RIGHT' : 'LEFT') : nu >= 0 ? 'TOP' : 'BOTTOM';
        preferredSides = [side];
        anchorA =
          side === 'BOTTOM'
            ? [Math.max(tvb.minX + 4, Math.min(tvb.maxX - 4, pt2[0])), tvb.minY]
            : side === 'TOP'
              ? [Math.max(tvb.minX + 4, Math.min(tvb.maxX - 4, pt2[0])), tvb.maxY]
              : side === 'LEFT'
                ? [tvb.minX, Math.max(tvb.minY + 4, Math.min(tvb.maxY - 4, pt2[1]))]
                : [tvb.maxX, Math.max(tvb.minY + 4, Math.min(tvb.maxY - 4, pt2[1]))];
      } else {
        anchorA = [Math.max(tvb.minX + 3, Math.min(tvb.maxX - 3, pt2[0])), tvb.maxY];
        preferredSides = ['TOP', 'BOTTOM'];
      }
    }
  } else if (feat?.center3D) {
    const c2 = projectPoint3DToView2D(feat.center3D, targetView.frame);
    if (dim.kind === 'FILLET_CALLOUT' || dim.kind === 'CHAMFER_CALLOUT' || dim.kind === 'HOLE_CALLOUT' || dim.kind === 'PATTERN_CALLOUT') {
      anchorA = c2;
      center2D = c2;
    } else if (dim.kind === 'DIAMETRAL' && feat.axisDir && dim.radiusMm) {
      const circular = Math.abs(dot3(feat.axisDir, targetView.frame.view_direction)) > 0.9;
      if (circular) {
        anchorA = c2;
        center2D = c2;
        anchorB = undefined;
        orientation = 'RADIAL';
        preferredSides = ['LEADER_NW', 'LEADER_NE', 'LEADER_SW', 'LEADER_SE'];
      } else {
        const isHorizAxis =
          Math.abs(dot3(feat.axisDir, targetView.frame.right)) >= Math.abs(dot3(feat.axisDir, targetView.frame.up));
        const r = dim.radiusMm;
        anchorA = isHorizAxis ? [c2[0], c2[1] - r] : [c2[0] - r, c2[1]];
        anchorB = isHorizAxis ? [c2[0], c2[1] + r] : [c2[0] + r, c2[1]];
        center2D = c2;
        orientation = isHorizAxis ? 'VERT' : 'HORIZ';
        preferredSides = isHorizAxis ? ['RIGHT', 'LEFT'] : ['TOP', 'BOTTOM'];
      }
    } else if (dim.kind === 'BASELINE' && feat.kind === 'planar' && feat.planeNormal && dim.valueMm !== undefined) {
      const alongRight = Math.abs(dot3(feat.planeNormal, targetView.frame.right)) > 0.9;
      if (alongRight) {
        orientation = 'HORIZ';
        anchorA = [tvb.minX, tvb.minY];
        anchorB = [Math.min(tvb.maxX, Math.max(tvb.minX, c2[0])), tvb.minY];
        preferredSides = ['BOTTOM', 'TOP'];
      } else {
        orientation = 'VERT';
        anchorA = [tvb.minX, tvb.minY];
        anchorB = [tvb.minX, Math.min(tvb.maxY, Math.max(tvb.minY, c2[1]))];
        preferredSides = ['LEFT', 'RIGHT'];
      }
    } else if ((dim.dofTag === 'length' || dim.dofTag === 'width') && dim.valueMm !== undefined) {
      const dir = feat.axisDir ?? [1, 0, 0];
      const isHoriz =
        Math.abs(dot3(dir, targetView.frame.right)) >= Math.abs(dot3(dir, targetView.frame.up));
      const half = dim.valueMm * 0.5;
      orientation = isHoriz ? 'HORIZ' : 'VERT';
      anchorA = isHoriz ? [c2[0] - half, c2[1]] : [c2[0], c2[1] - half];
      anchorB = isHoriz ? [c2[0] + half, c2[1]] : [c2[0], c2[1] + half];
      preferredSides = isHoriz ? ['BOTTOM', 'TOP'] : ['LEFT', 'RIGHT'];
    }
  }

  return {
    ...dim,
    view: targetView.name,
    bestView: targetView.name,
    anchorA,
    anchorB,
    center2D,
    orientation,
    preferredSides,
    chosenViewReason: `Vista ${targetView.name} selezionata per responsabilità di vista ISO e bilanciamento tavola`,
  };
}

/**
 * Assigns a single best view (`dimension.bestView`) to a dimension from candidateViews,
 * applying load penalties against views approaching the 40% share cap.
 */
export function assignDimensionToBestView(
  dimension: DimensionSpec,
  candidateViews: WireView[],
  context?: {
    features?: ExtractedBrepFeature[];
    datumSystem?: DatumSystemSpec;
    loadCounts?: Map<string, number>;
    maxAllowedPerView?: number;
  }
): DimensionSpec {
  if (candidateViews.length === 0) {
    return { ...dimension, bestView: dimension.view };
  }
  const features = context?.features ?? [];
  const loadCounts = context?.loadCounts;
  const maxAllowed = context?.maxAllowedPerView ?? Infinity;

  let bestView = candidateViews.find((v) => v.name === dimension.view) ?? candidateViews[0];
  let bestEffectiveScore = -Infinity;

  for (const v of candidateViews) {
    const rawFit = computeViewFitness(dimension, v, features);
    if (rawFit <= 0) continue;
    const count = loadCounts?.get(v.name) ?? 0;
    const overloadPenalty = count >= maxAllowed ? 35 + (count - maxAllowed) * 12 : count * 1.4;
    const eff = rawFit - overloadPenalty;
    if (eff > bestEffectiveScore) {
      bestEffectiveScore = eff;
      bestView = v;
    }
  }

  return reprojectDimensionToView(dimension, bestView, features, context?.datumSystem);
}

/**
 * Distributes all dimensions across FRONT, LEFT, RIGHT, TOP, BOTTOM, REAR, and SECTION views:
 * - Zero duplicate dimensions across views
 * - Enforces the 7 ViewResponsibility rules
 * - Balances views so no view exceeds 40% of total dimensions whenever >= 3 valid views exist
 */
export function distributeDimensionsAcrossViews(
  dimensions: DimensionSpec[],
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem?: DatumSystemSpec,
  _bounds?: Bounds6
): {
  dimensions: DimensionSpec[];
  responsibilities: ViewResponsibility[];
  viewShares: Record<string, number>;
  maxShare: number;
} {
  if (views.length === 0 || dimensions.length === 0) {
    return {
      dimensions: dimensions.map((d) => ({ ...d, bestView: d.view })),
      responsibilities: views.map((v) => ({ viewId: v.name, assignedDimensions: [] })),
      viewShares: {},
      maxShare: 0,
    };
  }

  const viewByName = new Map(views.map((v) => [v.name, v]));
  const total = dimensions.length;
  const multiViewEligible = views.length >= 3 && total >= 5;
  const maxAllowedPerView = multiViewEligible ? Math.max(2, Math.floor(total * 0.4)) : total;

  // Pass 1: Assign optimal rule-driven view with gentle load awareness (keeping section & overall stable first)
  const sortedForAssignment = [...dimensions].sort((a, b) => {
    const rank = (d: DimensionSpec) => {
      if (d.isSectionDimension || d.kind === 'SECTION_LINEAR' || d.kind === 'SECTION_DIAMETER') return 0;
      if (d.kind === 'PATTERN_CALLOUT' || d.kind === 'ORDINATE') return 1;
      if (d.kind === 'HOLE_CALLOUT') return 2;
      if (d.kind === 'LINEAR') return 3;
      if (d.kind === 'DATUM') return 4;
      return 5;
    };
    return rank(a) - rank(b);
  });

  const loadCounts = new Map<string, number>();
  const assignedById = new Map<string, DimensionSpec>();

  for (const dim of sortedForAssignment) {
    const assigned = assignDimensionToBestView(dim, views, {
      features,
      datumSystem,
      loadCounts,
      maxAllowedPerView,
    });
    assignedById.set(assigned.id, assigned);
    loadCounts.set(assigned.view, (loadCounts.get(assigned.view) ?? 0) + 1);
  }

  // Pass 2: Iterative rebalancing if any single view still exceeds 40% share
  if (multiViewEligible) {
    for (let iter = 0; iter < total * 2; iter++) {
      let overloadedView: string | null = null;
      let maxCount = 0;
      for (const [vName, cnt] of loadCounts.entries()) {
        if (cnt > maxAllowedPerView && cnt > maxCount) {
          maxCount = cnt;
          overloadedView = vName;
        }
      }
      if (!overloadedView) break;

      const dimsOnOverloaded = Array.from(assignedById.values()).filter(
        (d) => d.view === overloadedView
      );
      // Prefer moving movable dimensions (FILLET, CHAMFER, DIAMETRAL, BASELINE, LINEAR, DATUM, HOLE_CALLOUT) to underloaded valid views
      let bestMove: { dim: DimensionSpec; target: WireView; fitScore: number } | null = null;
      for (const dim of dimsOnOverloaded) {
        // Keep section dims inside section unless section itself is >40% and >1 section view exists
        const srcView = viewByName.get(overloadedView);
        if (srcView?.section && views.filter((v) => v.section).length === 1 && (dim.isSectionDimension || dim.kind === 'SECTION_LINEAR')) {
          continue;
        }
        // Keep ordinate axes grouped together on their plane view
        if (dim.kind === 'ORDINATE') continue;

        for (const cand of views) {
          if (cand.name === overloadedView) continue;
          const candCount = loadCounts.get(cand.name) ?? 0;
          if (candCount >= maxAllowedPerView) continue;
          const fit = computeViewFitness(dim, cand, features);
          if (fit < 52) continue;
          // Prefer empty/lighter canonical views (TOP, LEFT, RIGHT) before REAR/BOTTOM
          const balanceBonus = (maxAllowedPerView - candCount) * 6;
          const totalMoveScore = fit + balanceBonus;
          if (!bestMove || totalMoveScore > bestMove.fitScore) {
            bestMove = { dim, target: cand, fitScore: totalMoveScore };
          }
        }
      }

      if (!bestMove) break;
      const moved = reprojectDimensionToView(bestMove.dim, bestMove.target, features, datumSystem);
      assignedById.set(moved.id, moved);
      loadCounts.set(overloadedView, (loadCounts.get(overloadedView) ?? 1) - 1);
      loadCounts.set(bestMove.target.name, (loadCounts.get(bestMove.target.name) ?? 0) + 1);
    }
  }

  // Reorder back to original logical sequence, deduplicating any semanticKey cross-view collision strictly
  const finalDims: DimensionSpec[] = [];
  const seenSemantic = new Set<string>();
  for (const orig of dimensions) {
    const resolved = assignedById.get(orig.id) ?? { ...orig, bestView: orig.view };
    if (seenSemantic.has(resolved.semanticKey)) continue;
    seenSemantic.add(resolved.semanticKey);
    finalDims.push(resolved);
  }

  const perViewMap = new Map<string, string[]>();
  for (const v of views) perViewMap.set(v.name, []);
  for (const d of finalDims) {
    const list = perViewMap.get(d.view) ?? [];
    list.push(d.id);
    perViewMap.set(d.view, list);
  }

  const responsibilities: ViewResponsibility[] = Array.from(perViewMap.entries()).map(
    ([viewId, assignedDimensions]) => ({
      viewId,
      assignedDimensions,
    })
  );

  const viewShares: Record<string, number> = {};
  let maxShare = 0;
  const denom = Math.max(1, finalDims.length);
  for (const r of responsibilities) {
    const sh = r.assignedDimensions.length / denom;
    viewShares[r.viewId] = Number(sh.toFixed(4));
    if (sh > maxShare) maxShare = sh;
  }

  return {
    dimensions: finalDims,
    responsibilities,
    viewShares,
    maxShare: Number(maxShare.toFixed(4)),
  };
}
