import { analyzeBrepFeatures, type BrepAnalysisResult } from '../brepAnalysis.ts';
import type { RawMesh } from '../stepLoader.ts';
import type { AxialGroupRecord, Bounds6, FeatureRecord, PatternRecord, TeachingFrame, WireView } from '../types.ts';
import { extractBrepDimensionFeatures } from './brepFeatureExtractor.ts';
import { DatumSelectionEngine } from './DatumSelectionEngine.ts';
import { validateDimensionCompleteness } from './DimensionCompletenessValidator.ts';
import {
  applyDimensionPrecisionPolicy,
  DEFAULT_DIMENSION_PRECISION_POLICY,
} from './DimensionPrecisionPolicy.ts';
import { detectAndReduceRedundancies } from './DimensionRedundancyDetector.ts';
import { DimensionViewAssignmentEngine } from './DimensionViewAssignmentEngine.ts';
import { validateDrawingDimensions } from './DrawingDimensionValidator.ts';
import { runProfessionalAcceptanceTest } from './DrawingQualityAnalyzer.ts';
import {
  buildViewLayoutContextFromStrokes,
  optimizeDimensionPlacement,
} from './dimensionLayoutSolver.ts';
import { buildDimensionExplainRecords } from './dimensionInspector.ts';
import { generateFeatureCallouts, mergeRepeatedDimensions } from './FeatureCalloutEngine.ts';
import { stackDimensionBands } from './IsoDimensionSpacingEngine.ts';
import { generateAngularAndChamferDimensions } from './iso/AngularDimensionRules.ts';
import { generateHoleDimensions } from './iso/HoleDimensionRules.ts';
import { generateLinearDimensions } from './iso/LinearDimensionRules.ts';
import { generatePatternDimensions } from './iso/PatternDimensionRules.ts';
import { generateRadialAndCylinderDimensions } from './iso/RadialDimensionRules.ts';
import { generateSectionDimensions } from './iso/SectionDimensionRules.ts';
import { auditFeatureCompleteness, resolveRedundancyAndCompleteness } from './redundancySolver.ts';
import { SectionPreferredDimensionEngine } from './SectionPreferredDimensionEngine.ts';
import type {
  DimensionEngineOutput,
  DimensionPrecisionPolicyConfig,
  DimensionSpec,
  SheetDimensionPlacement,
} from './types.ts';

export interface RunDimensioningInput {
  views: WireView[];
  bounds: Bounds6;
  rawMesh?: RawMesh;
  analysis?: BrepAnalysisResult;
  features?: FeatureRecord[];
  axialGroups?: AxialGroupRecord[];
  patterns?: PatternRecord[];
  teachingFrame?: TeachingFrame;
  precisionPolicy?: Partial<DimensionPrecisionPolicyConfig>;
}

/**
 * IsoDimensioningEngine (Full 14-Module ISO 129 / ISO 5459 Automatic Dimensioning Architecture):
 * STEP -> B-Rep Features -> DatumSelectionEngine (A/B/C) -> Feature-Based ISO 129 Rules & FeatureCalloutEngine ->
 * DimensionRedundancyDetector -> SectionPreferredDimensionEngine -> DimensionViewAssignmentEngine (<= 40%/view) ->
 * DimensionPriorityEngine + IsoDimensionSpacingEngine (8mm + 7mm) -> DimensionPrecisionPolicy ->
 * DimensionLayoutSolver (Collision Graph) -> DimensionCompletenessValidator & DrawingQualityAnalyzer (<85 block).
 */
export function runIsoDimensioningEngine(input: RunDimensioningInput): DimensionEngineOutput {
  const { views, bounds, rawMesh } = input;
  const activePrecisionPolicy: DimensionPrecisionPolicyConfig = {
    ...DEFAULT_DIMENSION_PRECISION_POLICY,
    ...(input.precisionPolicy ?? {}),
  };

  const analysis =
    input.analysis ??
    (rawMesh ? analyzeBrepFeatures(rawMesh, views[0]?.tolerances, input.features ?? views[0]?.features ?? []) : undefined);

  const featuresAll = input.features ?? views[0]?.features ?? analysis?.features ?? [];
  const axialGroupsAll = input.axialGroups ?? views[0]?.axial_groups ?? analysis?.axialGroups ?? [];
  const patternsAll = input.patterns ?? views[0]?.patterns ?? [];

  // 1. Extract semantic B-Rep FeatureGraph
  const extractedFeatures = extractBrepDimensionFeatures({
    rawMesh,
    analysis,
    features: featuresAll,
    axialGroups: axialGroupsAll,
    patterns: patternsAll,
    teachingFrame: input.teachingFrame,
    bounds,
  });

  // 2. DatumSelectionEngine (ISO 5459 Datum A / B / C)
  const datumEngine = new DatumSelectionEngine();
  const datumSystem = datumEngine.selectDatums(
    analysis?.planarFaces ?? [],
    extractedFeatures,
    bounds,
    input.teachingFrame
  );

  // 3. Modular ISO 129 Rule Engine + FeatureCalloutEngine
  const collected: DimensionSpec[] = [];

  const linearDims = generateLinearDimensions(views, extractedFeatures, datumSystem, bounds);
  collected.push(...linearDims);

  const patternDims = generatePatternDimensions(views, extractedFeatures, datumSystem);
  collected.push(...patternDims);

  const groupedCallouts = generateFeatureCallouts(extractedFeatures, views, datumSystem);
  collected.push(...groupedCallouts.calloutDimensions);

  const holeDims = generateHoleDimensions(views, extractedFeatures, datumSystem, collected);
  for (const hd of holeDims) {
    if (hd.kind === 'HOLE_CALLOUT' && groupedCallouts.groupedFeatureIds.has(hd.featureId)) {
      continue;
    }
    collected.push(hd);
  }

  const radialDims = generateRadialAndCylinderDimensions(views, extractedFeatures, datumSystem, collected);
  collected.push(...radialDims);

  const angularDims = generateAngularAndChamferDimensions(views, extractedFeatures, collected);
  collected.push(...angularDims);

  const sectionDims = generateSectionDimensions(views, extractedFeatures, datumSystem, collected);
  collected.push(...sectionDims);

  // 4. Redundancy Elimination & Initial Completeness Synthesis
  const resolved = resolveRedundancyAndCompleteness(collected, extractedFeatures, views, datumSystem);

  // 5. FeatureCalloutEngine: Merge repeated identical callouts & compact dense dimensions
  const merged = mergeRepeatedDimensions(resolved.dimensions, extractedFeatures);

  // 6. DimensionRedundancyDetector: Strip remaining duplicate, derivable & unnecessary dims
  const redundancyReduced = detectAndReduceRedundancies(merged.dimensions);

  // 7. SectionPreferredDimensionEngine: Migrate internal depths/bores/countersinks to section views
  const sectionEngine = new SectionPreferredDimensionEngine();
  const sectionAware = sectionEngine.moveInternalDimensionsToSection(
    redundancyReduced.dimensions,
    extractedFeatures,
    views
  );

  // 8. DimensionViewAssignmentEngine: Route each dimension to a single bestView & enforce <=40% share cap
  const viewAssignmentEngine = new DimensionViewAssignmentEngine();
  const distributed = viewAssignmentEngine.distribute(
    sectionAware.dimensions,
    views,
    extractedFeatures,
    datumSystem,
    bounds
  );

  // 9. DimensionPriorityEngine + IsoDimensionSpacingEngine: Concentric stratification & 8mm + 7mm bands
  const stackedRaw = stackDimensionBands(distributed.dimensions);

  // 10. DimensionPrecisionPolicy: Enforce consistent rounding (default 1 dec, fillets 0 dec)
  const stackedDimensions = applyDimensionPrecisionPolicy(stackedRaw, activePrecisionPolicy);

  // 11. DimensionCompletenessValidator: Re-audit final feature DOF completeness
  const finalAudit = auditFeatureCompleteness(stackedDimensions, extractedFeatures, views, datumSystem);
  const completenessReport = validateDimensionCompleteness({
    features: extractedFeatures,
    dimensions: stackedDimensions,
    views,
    datumSystem,
  });

  // 12. DimensionLayoutSolver: Collision-graph placement optimization per view
  const previewPlacements: SheetDimensionPlacement[] = [];
  const dimsByView = new Map<string, DimensionSpec[]>();
  for (const d of stackedDimensions) {
    const vName = d.bestView ?? d.view;
    const arr = dimsByView.get(vName) ?? [];
    arr.push(d);
    dimsByView.set(vName, arr);
  }
  for (const view of views) {
    const vDims = dimsByView.get(view.name) ?? [];
    if (vDims.length === 0) continue;
    const ctx = buildViewLayoutContextFromStrokes(view, 1.0);
    const optResult = optimizeDimensionPlacement(vDims, ctx);
    for (const p of optResult.placements) {
      previewPlacements.push(p);
      const spec = vDims.find((d) => d.id === p.specId);
      if (spec) spec.scoreBreakdown = p.scoreBreakdown;
    }
  }

  // 13. DrawingDimensionValidator & DrawingQualityAnalyzer + AcceptanceReport
  const qualityReport = validateDrawingDimensions({
    features: extractedFeatures,
    dimensions: stackedDimensions,
    datumSystem,
    views,
    underDefinedIds: finalAudit.underDefinedIds,
    removedDuplicates:
      resolved.removedDuplicates +
      merged.mergedCount +
      redundancyReduced.report.duplicateDimensions.length,
    removedDerivable:
      resolved.removedDerivable + redundancyReduced.report.derivableDimensions.length,
    placements: previewPlacements,
  });

  const acceptance = runProfessionalAcceptanceTest({
    views,
    dimensions: stackedDimensions,
    features: extractedFeatures,
    datumSystem,
    placements: previewPlacements,
    qualityReport,
  });

  const { records: explainRecords, map: explainMap } = buildDimensionExplainRecords(
    stackedDimensions,
    previewPlacements
  );

  return {
    features: extractedFeatures,
    datumSystem,
    dimensions: stackedDimensions,
    viewResponsibilities: distributed.responsibilities,
    explainRecords,
    explainMap,
    qualityReport,
    precisionPolicy: activePrecisionPolicy,
    completenessReport,
    redundancyReport: redundancyReduced.report,
    qualityAnalysis: acceptance.qualityAnalysis,
    acceptanceReport: acceptance.acceptanceReport,
  };
}
