import type { DimensionRedundancyReport, DimensionSpec } from './types.ts';

function appendSecondaryProvenance(host: DimensionSpec, removed: DimensionSpec): void {
  const merged = new Set([
    ...(host.secondaryFeatureIds ?? []),
    removed.featureId,
    ...(removed.secondaryFeatureIds ?? []),
  ]);
  merged.delete(host.featureId);
  if (merged.size > 0) {
    host.secondaryFeatureIds = Array.from(merged);
  }
}

/**
 * DimensionRedundancyDetector:
 * Identifies and eliminates:
 * 1) duplicateDimensions (same semanticKey, same cross-view envelope axis, or same linear span)
 * 2) derivableDimensions (algebraic chain closure: baseline == overall or A + B == Overall)
 * 3) unnecessaryDimensions (degenerate < 0.35mm micro-spans or duplicate radial/fillet values)
 */
export function detectAndReduceRedundancies(
  dimensions: DimensionSpec[]
): {
  dimensions: DimensionSpec[];
  report: DimensionRedundancyReport;
} {
  const duplicateDimensions: DimensionSpec[] = [];
  const derivableDimensions: DimensionSpec[] = [];
  const unnecessaryDimensions: DimensionSpec[] = [];

  const seenSemantic = new Map<string, DimensionSpec>();
  const keptPhase1: DimensionSpec[] = [];

  const priorityOrder = (d: DimensionSpec): number => {
    if (d.kind === 'DATUM') return 100;
    if (d.kind === 'PATTERN_CALLOUT') return 95;
    if (d.kind === 'HOLE_CALLOUT') return 90;
    if (d.kind === 'SECTION_DIAMETER' || d.kind === 'SECTION_LINEAR') return 85;
    if (d.kind === 'ORDINATE') return 80;
    if (d.kind === 'DIAMETRAL') return 75;
    if (d.kind === 'LINEAR') return 72;
    if (d.kind === 'FILLET_CALLOUT' || d.kind === 'CHAMFER_CALLOUT' || d.kind === 'ANGULAR') return 68;
    return 60;
  };

  const ordered = [...dimensions].sort((a, b) => priorityOrder(b) - priorityOrder(a));

  for (const dim of ordered) {
    // Unnecessary micro-dimensions (< 0.35mm) excluding datums & angles
    if (
      dim.kind !== 'DATUM' &&
      dim.kind !== 'ANGULAR' &&
      dim.kind !== 'ORDINATE' &&
      dim.valueMm !== undefined &&
      dim.valueMm < 0.35
    ) {
      unnecessaryDimensions.push(dim);
      continue;
    }

    // Exact semantic duplicate
    const prevSem = seenSemantic.get(dim.semanticKey);
    if (prevSem) {
      appendSecondaryProvenance(prevSem, dim);
      duplicateDimensions.push(dim);
      continue;
    }

    // Duplicate linear span on same view & orientation
    if (
      (dim.kind === 'LINEAR' || dim.kind === 'BASELINE' || dim.kind === 'SECTION_LINEAR') &&
      dim.valueMm !== undefined
    ) {
      const dupHost = keptPhase1.find(
        (k) =>
          (k.kind === 'LINEAR' || k.kind === 'BASELINE' || k.kind === 'SECTION_LINEAR') &&
          k.view === dim.view &&
          k.orientation === dim.orientation &&
          Math.abs((k.valueMm ?? -1) - dim.valueMm!) < 0.08
      );
      if (dupHost) {
        appendSecondaryProvenance(dupHost, dim);
        duplicateDimensions.push(dim);
        continue;
      }
    }

    seenSemantic.set(dim.semanticKey, dim);
    keptPhase1.push(dim);
  }

  // Phase 2: Algebraic chain closure detection (e.g. sum(chain steps) == overall on same view/orientation)
  const finalDims: DimensionSpec[] = [];
  const byViewOrient = new Map<string, DimensionSpec[]>();
  for (const d of keptPhase1) {
    if ((d.kind === 'LINEAR' || d.kind === 'BASELINE') && d.orientation && d.valueMm !== undefined) {
      const k = `${d.view}|${d.orientation}`;
      const arr = byViewOrient.get(k) ?? [];
      arr.push(d);
      byViewOrient.set(k, arr);
    }
  }

  const dropChainIds = new Set<string>();
  for (const group of byViewOrient.values()) {
    const overall = group.find((d) => d.kind === 'LINEAR' && d.semanticKey.startsWith('envelope:'));
    if (!overall || overall.valueMm === undefined) continue;

    const baselines = group.filter((d) => d.kind === 'BASELINE' && d.valueMm !== undefined);
    // Drop any baseline strictly equal to overall envelope
    for (const b of baselines) {
      if (Math.abs(b.valueMm! - overall.valueMm) < 0.15) {
        dropChainIds.add(b.id);
        derivableDimensions.push(b);
      }
    }

    // Detect closed chain (sum of non-baseline-origin steps == overall): drop the last closing step
    const activeSteps = baselines.filter((b) => !dropChainIds.has(b.id));
    if (activeSteps.length >= 2) {
      const sum = activeSteps.reduce((s, d) => s + (d.valueMm ?? 0), 0);
      // Only treat as over-constrained chain when steps explicitly chain end-to-end (not sharing anchorA datum)
      const sharesDatumAnchor = activeSteps.every(
        (b) => Math.hypot(b.anchorA[0] - activeSteps[0].anchorA[0], b.anchorA[1] - activeSteps[0].anchorA[1]) < 0.5
      );
      if (!sharesDatumAnchor && Math.abs(sum - overall.valueMm) < 0.25) {
        const closing = activeSteps[activeSteps.length - 1];
        dropChainIds.add(closing.id);
        derivableDimensions.push(closing);
      }
    }
  }

  for (const d of keptPhase1) {
    if (!dropChainIds.has(d.id)) {
      finalDims.push(d);
    }
  }

  const totalRemoved =
    duplicateDimensions.length + derivableDimensions.length + unnecessaryDimensions.length;
  const totalOriginal = dimensions.length;

  return {
    dimensions: finalDims,
    report: {
      duplicateDimensions,
      derivableDimensions,
      unnecessaryDimensions,
      totalOriginal,
      totalKept: finalDims.length,
      totalRemoved,
      reductionRatio: totalOriginal > 0 ? Number((totalRemoved / totalOriginal).toFixed(4)) : 0,
    },
  };
}

export class DimensionRedundancyDetector {
  detectAndReduce(dimensions: DimensionSpec[]) {
    return detectAndReduceRedundancies(dimensions);
  }
}
