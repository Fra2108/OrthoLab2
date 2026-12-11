import { layoutByPriorityBands, sortDimensionsByPriority } from './DimensionPriorityEngine.ts';
import type { DimensionSpec } from './types.ts';

export interface IsoSpacingConfig {
  firstBandMm: number;
  bandStepMm: number;
  minGapMm: number;
  contourOffsetMinMm: number;
  maxBands: number;
}

export const DEFAULT_ISO_SPACING_CONFIG: IsoSpacingConfig = {
  firstBandMm: 8,
  bandStepMm: 7,
  minGapMm: 2.0,
  contourOffsetMinMm: 8,
  maxBands: 6,
};

/**
 * ISO 129-1 concentric band offset calculation:
 * - Band 0 (1st dimension from contour): 8 mm
 * - Band 1 (2nd dimension): 15 mm (+7 mm)
 * - Band 2 (3rd dimension): 22 mm (+7 mm)
 * Never attaches dimensions directly onto geometry contours.
 */
export function computeDimensionOffset(
  bandIndex: number,
  config: IsoSpacingConfig = DEFAULT_ISO_SPACING_CONFIG
): number {
  const safeBand = Math.max(0, Math.min(config.maxBands, bandIndex));
  const raw = config.firstBandMm + safeBand * config.bandStepMm;
  return Number(Math.max(config.contourOffsetMinMm, raw).toFixed(2));
}

/**
 * Groups parallel linear/baseline/ordinate dimensions sharing the same view, orientation, and side bucket.
 */
export function groupParallelDimensions(dimensions: DimensionSpec[]): Map<string, DimensionSpec[]> {
  const groups = new Map<string, DimensionSpec[]>();
  for (const dim of dimensions) {
    if (dim.orientation !== 'HORIZ' && dim.orientation !== 'VERT') continue;
    if (dim.kind === 'DATUM' || dim.kind === 'ORDINATE') continue;
    const pref = dim.preferredSides[0] ?? (dim.orientation === 'HORIZ' ? 'BOTTOM' : 'LEFT');
    const normSide =
      dim.orientation === 'HORIZ'
        ? pref === 'TOP'
          ? 'TOP'
          : 'BOTTOM'
        : pref === 'RIGHT'
          ? 'RIGHT'
          : 'LEFT';
    const key = `${dim.view}|${dim.orientation}|${normSide}`;
    const arr = groups.get(key) ?? [];
    arr.push(dim);
    groups.set(key, arr);
  }
  return groups;
}

/**
 * Stacks parallel dimensions into concentric ISO 129 bands (8 mm, 15 mm, 22 mm, 29 mm...),
 * balancing TOP/BOTTOM or LEFT/RIGHT sides if > 2 parallel bands accumulate on one side
 * and strictly keeping LEVEL_1 OVERALL dimensions on the outermost band.
 */
export function stackDimensionBands(
  dimensions: DimensionSpec[],
  config: IsoSpacingConfig = DEFAULT_ISO_SPACING_CONFIG
): DimensionSpec[] {
  const prioritized = layoutByPriorityBands(dimensions);
  const groups = groupParallelDimensions(prioritized);

  // If a side group grows beyond 3 parallel lines and opposite side is empty/lighter, balance overflow smoothly
  const byViewOrient = new Map<string, DimensionSpec[]>();
  for (const dim of prioritized) {
    if (dim.orientation !== 'HORIZ' && dim.orientation !== 'VERT') continue;
    if (dim.kind === 'DATUM' || dim.kind === 'ORDINATE') continue;
    const k = `${dim.view}|${dim.orientation}`;
    const arr = byViewOrient.get(k) ?? [];
    arr.push(dim);
    byViewOrient.set(k, arr);
  }

  const updated = new Map<string, DimensionSpec>();
  for (const dim of prioritized) updated.set(dim.id, dim);

  for (const list of byViewOrient.values()) {
    if (list.length <= 2) continue;
    const sideA = list[0].orientation === 'HORIZ' ? 'BOTTOM' : 'LEFT';
    const sideB = list[0].orientation === 'HORIZ' ? 'TOP' : 'RIGHT';
    const onA: DimensionSpec[] = [];
    const onB: DimensionSpec[] = [];
    for (const d of sortDimensionsByPriority(list)) {
      const pref = d.preferredSides[0] ?? sideA;
      if (pref === sideB) onB.push(d);
      else onA.push(d);
    }
    // Balance only inner/functional dims when one side exceeds 3 tiers while opposite has < 2,
    // leaving OVERALL on primary side's outermost band
    if (onA.length > 3 && onB.length < 2) {
      const movable = onA.filter((d) => (d.priority ?? 2) < 3);
      while (onA.length > 3 && movable.length > 0) {
        const move = movable.shift()!;
        const idx = onA.findIndex((x) => x.id === move.id);
        if (idx >= 0) {
          onA.splice(idx, 1);
          const cloned: DimensionSpec = {
            ...move,
            preferredSides: [sideB, sideA],
          };
          onB.push(cloned);
        }
      }
    }
    for (const [sideArr, sideLabel] of [
      [onA, sideA],
      [onB, sideB],
    ] as const) {
      const ordered = sortDimensionsByPriority(sideArr);
      ordered.forEach((d, band) => {
        const offsetMm = computeDimensionOffset(band, config);
        updated.set(d.id, {
          ...d,
          preferredSides: d.preferredSides[0] === sideLabel ? d.preferredSides : [sideLabel, ...d.preferredSides.filter((s) => s !== sideLabel)],
          spacingBand: band,
          baselineTier: band,
          spacingOffsetMm: offsetMm,
        });
      });
    }
  }

  // Ensure remaining single/pair groups also get exact 8mm/15mm offsets
  for (const list of groups.values()) {
    if (list.length > 2) continue;
    const ordered = sortDimensionsByPriority(list);
    ordered.forEach((d, band) => {
      const cur = updated.get(d.id) ?? d;
      if (cur.spacingOffsetMm === undefined) {
        updated.set(d.id, {
          ...cur,
          spacingBand: cur.spacingBand ?? band,
          baselineTier: cur.baselineTier ?? band,
          spacingOffsetMm: computeDimensionOffset(cur.spacingBand ?? band, config),
        });
      }
    });
  }

  return prioritized.map((d) => updated.get(d.id) ?? d);
}
