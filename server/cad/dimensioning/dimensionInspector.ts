import type { WireView } from '../types.ts';
import { validateDrawingDimensions } from './DrawingDimensionValidator.ts';
import type {
  DatumSystemSpec,
  DimensionExplainRecord,
  DimensionQualityReport,
  DimensionSpec,
  ExtractedBrepFeature,
  SheetDimensionPlacement,
} from './types.ts';

/**
 * Explain Mode Record Builder for Dimensions:
 * Attaches feature origin, B-Rep source face/edge IDs, technical motivation, applied ISO rule,
 * chosen view rationale, and placement score breakdown to every dimension ID `dim:<id>`.
 */
export function buildDimensionExplainRecords(
  dimensions: DimensionSpec[],
  placements?: SheetDimensionPlacement[]
): {
  records: DimensionExplainRecord[];
  map: Record<string, DimensionExplainRecord>;
} {
  const placementById = new Map<string, SheetDimensionPlacement>();
  if (placements) {
    for (const p of placements) placementById.set(p.specId, p);
  }

  const records: DimensionExplainRecord[] = [];
  const map: Record<string, DimensionExplainRecord> = {};

  for (const d of dimensions) {
    const key = `dim:${d.id}`;
    const pl = placementById.get(d.id);
    const chosenView = d.bestView ?? d.view;
    const rec: DimensionExplainRecord = {
      id: key,
      view: chosenView,
      featureId: d.featureId,
      featureKind: d.featureKind,
      brepOrigin: {
        faceIds: d.sourceFaceIds.map((f) => `FACE #${f}`),
        edgeIds: d.sourceEdgeIds.map((e) => `EDGE #${e}`),
        ...(d.featureId ? { originFeatureId: d.featureId } : {}),
      },
      reason: d.reason,
      isoRule: d.isoRule,
      chosenView,
      chosenViewReason: d.chosenViewReason,
      valueText: d.displayText,
      kind: d.kind,
      ...(d.datumRefs ? { datumRefs: d.datumRefs } : {}),
      ...(pl?.scoreBreakdown
        ? { scoreBreakdown: pl.scoreBreakdown }
        : d.scoreBreakdown
          ? { scoreBreakdown: d.scoreBreakdown }
          : {}),
    };
    records.push(rec);
    map[key] = rec;
  }

  return { records, map };
}

/**
 * Dimension Auto Inspection & 0–100 Dimension Quality Score:
 * Delegates validation to DrawingDimensionValidator so inspectAndScoreDimensions
 * and validateDrawingDimensions remain 100% consistent.
 */
export function inspectAndScoreDimensions(input: {
  features: ExtractedBrepFeature[];
  dimensions: DimensionSpec[];
  datumSystem: DatumSystemSpec;
  views: WireView[];
  underDefinedIds: string[];
  removedDuplicates: number;
  removedDerivable: number;
  placements?: SheetDimensionPlacement[];
}): DimensionQualityReport {
  return validateDrawingDimensions(input);
}
