import { DimensionPriority, type DimensionSpec, type PriorityLevel } from './types.ts';

export { DimensionPriority };

/**
 * Classifies each dimension into SolidWorks / ISO 129 concentric priority bands:
 * - LEVEL_1 (OVERALL): Global bounding envelope dimensions (outermost band)
 * - LEVEL_2 (FUNCTIONAL): Main diameters, hole/PCD patterns, functional steps & positions (middle band)
 * - LEVEL_3 (DETAIL): Fillets, chamfers, small detail edges (innermost band)
 */
export function assignDimensionPriority(dim: DimensionSpec): DimensionSpec {
  let priority: DimensionPriority;
  let priorityLevel: PriorityLevel;

  if (dim.kind === 'LINEAR' && dim.semanticKey.startsWith('envelope:')) {
    priority = DimensionPriority.OVERALL;
    priorityLevel = 'LEVEL_1';
  } else if (
    dim.kind === 'FILLET_CALLOUT' ||
    dim.kind === 'CHAMFER_CALLOUT' ||
    dim.kind === 'ANGULAR'
  ) {
    priority = DimensionPriority.DETAIL;
    priorityLevel = 'LEVEL_3';
  } else if (
    dim.kind === 'BASELINE' &&
    (dim.featureKind === 'slot' || dim.featureKind === 'pocket') &&
    (dim.valueMm ?? 999) < 30
  ) {
    priority = DimensionPriority.DETAIL;
    priorityLevel = 'LEVEL_3';
  } else {
    priority = DimensionPriority.FUNCTIONAL;
    priorityLevel = 'LEVEL_2';
  }

  return {
    ...dim,
    priority,
    priorityLevel,
  };
}

/**
 * Sorts dimensions from innermost band (DETAIL = 1) -> intermediate (FUNCTIONAL = 2) -> outermost (OVERALL = 3),
 * and within each band by smaller physical span first so extension lines never cross outer dimension lines.
 */
export function sortDimensionsByPriority(dimensions: DimensionSpec[]): DimensionSpec[] {
  return [...dimensions]
    .map((d) => (d.priority !== undefined ? d : assignDimensionPriority(d)))
    .sort((a, b) => {
      const pa = a.priority ?? DimensionPriority.FUNCTIONAL;
      const pb = b.priority ?? DimensionPriority.FUNCTIONAL;
      if (pa !== pb) return pa - pb;
      return (a.valueMm ?? 0) - (b.valueMm ?? 0);
    });
}

function sideGroupKey(dim: DimensionSpec): string {
  const pref = dim.preferredSides[0] ?? 'BOTTOM';
  if (dim.orientation === 'HORIZ') return `${dim.view}:HORIZ:${pref === 'TOP' ? 'TOP' : 'BOTTOM'}`;
  if (dim.orientation === 'VERT') return `${dim.view}:VERT:${pref === 'RIGHT' ? 'RIGHT' : 'LEFT'}`;
  return `${dim.view}:RADIAL:${pref}`;
}

/**
 * Assigns concentric priority-stratified spacingBand & baselineTier per (view, side):
 * - LEVEL_3 (DETAIL) -> innermost bands (0..)
 * - LEVEL_2 (FUNCTIONAL) -> intermediate bands after any DETAIL on same side
 * - LEVEL_1 (OVERALL) -> strictly outermost band after all FUNCTIONAL/DETAIL on same side
 */
export function layoutByPriorityBands(dimensions: DimensionSpec[]): DimensionSpec[] {
  const classified = dimensions.map((d) => assignDimensionPriority(d));
  const groups = new Map<string, DimensionSpec[]>();

  for (const d of classified) {
    if (d.kind === 'DATUM') continue;
    const key = sideGroupKey(d);
    const list = groups.get(key) ?? [];
    list.push(d);
    groups.set(key, list);
  }

  const bandById = new Map<string, number>();
  for (const list of groups.values()) {
    const sorted = sortDimensionsByPriority(list);
    for (let idx = 0; idx < sorted.length; idx++) {
      bandById.set(sorted[idx].id, idx);
    }
  }

  return classified.map((d) => {
    const band = bandById.get(d.id);
    if (band === undefined) return d;
    return {
      ...d,
      spacingBand: band,
      baselineTier: band,
    };
  });
}
