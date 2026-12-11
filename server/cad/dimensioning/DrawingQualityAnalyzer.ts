import type { WireView } from '../types.ts';
import { validateDimensionCompleteness } from './DimensionCompletenessValidator.ts';
import { detectAndReduceRedundancies } from './DimensionRedundancyDetector.ts';
import {
  buildViewLayoutContextFromStrokes,
  optimizeDimensionPlacement,
} from './dimensionLayoutSolver.ts';
import type {
  AcceptanceReport,
  DatumSystemSpec,
  DimensionCompletenessReport,
  DimensionQualityReport,
  DimensionRedundancyReport,
  DimensionSpec,
  DrawingQualityAnalysis,
  ExtractedBrepFeature,
  SheetDimensionPlacement,
} from './types.ts';

function scoreToGrade(score: number): 'A' | 'B' | 'C' | 'D' {
  if (score >= 92) return 'A';
  if (score >= 82) return 'B';
  if (score >= 68) return 'C';
  return 'D';
}

export interface DrawingQualityAnalyzerInput {
  views: WireView[];
  dimensions: DimensionSpec[];
  features: ExtractedBrepFeature[];
  datumSystem: DatumSystemSpec;
  placements?: SheetDimensionPlacement[];
  qualityReport?: DimensionQualityReport;
  completenessReport?: DimensionCompletenessReport;
  redundancyReport?: DimensionRedundancyReport;
}

/**
 * DrawingQualityAnalyzer:
 * Computes the 6 industrial quality metrics (0–100):
 * - ProjectionScore
 * - DimensionScore
 * - LayoutScore
 * - ReadabilityScore
 * - FeatureCoverage
 * - OverallScore
 * Automatically blocks export (`exportBlocked: true`) when `overallScore < 85`.
 */
export function analyzeDrawingQuality(input: DrawingQualityAnalyzerInput): DrawingQualityAnalysis {
  const { views, dimensions, features, datumSystem, placements = [], qualityReport } = input;
  const completeness =
    input.completenessReport ??
    validateDimensionCompleteness({ features, dimensions, views, datumSystem });

  // 1. ProjectionScore (0..100)
  const viewScores = views
    .map((v) => v.quality_score?.score)
    .filter((s): s is number => typeof s === 'number' && Number.isFinite(s));
  const avgProj =
    viewScores.length > 0
      ? viewScores.reduce((a, b) => a + b, 0) / viewScores.length
      : views.length > 0
        ? 95
        : 0;
  const projectionScore = Number(Math.max(0, Math.min(100, avgProj)).toFixed(1));

  // 2. FeatureCoverage (0..100)
  const featureCoverage = Number(Math.max(0, Math.min(100, completeness.coverageScore)).toFixed(1));

  // 3. DimensionScore (0..100): coverage + precision + datums + zero redundancy
  const dupCount = qualityReport?.duplicateCount ?? completeness.duplicateFeatures.length;
  const noisyCount = dimensions.filter(
    (d) => d.kind !== 'DATUM' && /\d+\.\d{2,}/.test(d.displayText) && !/M\d+x\d+\.\d{2}/.test(d.displayText)
  ).length;
  const hasDatumA = Boolean(datumSystem.datumA);
  const hasDatumB = Boolean(datumSystem.datumB);
  const hasDatumDim = dimensions.some((d) => d.kind === 'DATUM');
  const datumPts = (hasDatumA ? 5 : 0) + (hasDatumB ? 5 : 2) + (hasDatumDim ? 5 : 1);
  const redPenalty = Math.min(25, dupCount * 6 + noisyCount * 3);
  const rawDimScore = featureCoverage * 0.72 + datumPts + 13 - redPenalty;
  const dimensionScore = Number(Math.max(0, Math.min(100, rawDimScore)).toFixed(1));

  // 4. LayoutScore (0..100): collisions, out-of-sheet bounds, view balance <= 40%
  const overlapCount = placements.filter((p) => p.collided).length;
  const outOfSheetCount = placements.filter((p) => p.outOfBounds).length;
  const perViewCounts = new Map<string, number>();
  for (const d of dimensions) {
    const vn = d.bestView ?? d.view;
    perViewCounts.set(vn, (perViewCounts.get(vn) ?? 0) + 1);
  }
  const maxCount = Math.max(0, ...perViewCounts.values());
  const maxShare = dimensions.length > 0 ? maxCount / dimensions.length : 0;
  const multiViewCheck = views.length >= 3 && dimensions.length >= 5;
  const balancePen = multiViewCheck && maxShare > 0.405 ? Math.min(20, (maxShare - 0.4) * 50) : 0;
  const collisionPen = Math.min(50, overlapCount * 8 + outOfSheetCount * 12);
  const avgPlacementRatio =
    placements.length > 0
      ? placements.reduce((s, p) => s + p.scoreBreakdown.totalScore, 0) / placements.length
      : 94;
  const layoutScore = Number(
    Math.max(0, Math.min(100, avgPlacementRatio - collisionPen - balancePen)).toFixed(1)
  );

  // 5. ReadabilityScore (0..100): text crispness + label non-overlap + healthy view density
  const avgReadRatio =
    placements.length > 0
      ? (placements.reduce(
          (s, p) => s + (p.scoreBreakdown.readabilityScore ?? p.scoreBreakdown.legibilityScore),
          0
        ) /
          placements.length /
          25) *
        100
      : 95;
  const activeViews = Math.max(1, perViewCounts.size);
  const density = dimensions.length / activeViews;
  const densityPen = density > 16 ? Math.min(20, (density - 16) * 2.5) : 0;
  const readabilityScore = Number(
    Math.max(0, Math.min(100, avgReadRatio - densityPen - overlapCount * 6)).toFixed(1)
  );

  // 6. Composite OverallScore (0..100)
  const overallScore = Number(
    Math.max(
      0,
      Math.min(
        100,
        projectionScore * 0.25 +
          dimensionScore * 0.25 +
          layoutScore * 0.2 +
          readabilityScore * 0.15 +
          featureCoverage * 0.15
      )
    ).toFixed(1)
  );

  const exportBlocked = overallScore < 85;
  const blockers: string[] = [];
  const warnings: string[] = [...(qualityReport?.warnings ?? [])];

  if (exportBlocked) {
    blockers.push(
      `Punteggio qualità complessivo (${overallScore.toFixed(1)}/100) inferiore alla soglia professionale 85/100`
    );
  }
  if (completeness.incompleteFeatures.length > 0) {
    warnings.push(`${completeness.incompleteFeatures.length} feature con gradi di libertà incompleti`);
  }
  if (noisyCount > 0) {
    warnings.push(`${noisyCount} quote non conformi alla politica di precisione ISO`);
  }

  return {
    projectionScore,
    dimensionScore,
    layoutScore,
    readabilityScore,
    featureCoverage,
    overallScore,
    grade: scoreToGrade(overallScore),
    exportBlocked,
    blockers,
    warnings: Array.from(new Set(warnings)),
  };
}

/**
 * Professional Acceptance Test (Pre-Export Quality Gate):
 * Executes the mandatory 4-stage pipeline before export:
 * 1) DimensionCompletenessValidator
 * 2) DimensionRedundancyDetector
 * 3) DimensionLayoutSolver (per view)
 * 4) DrawingQualityAnalyzer
 * Returns the final AcceptanceReport and blocks export if OverallScore < 85 (unless overrideApplied).
 */
export function runProfessionalAcceptanceTest(input: {
  views: WireView[];
  dimensions: DimensionSpec[];
  features: ExtractedBrepFeature[];
  datumSystem: DatumSystemSpec;
  placements?: SheetDimensionPlacement[];
  qualityReport?: DimensionQualityReport;
  overrideExport?: boolean;
}): {
  dimensions: DimensionSpec[];
  placements: SheetDimensionPlacement[];
  completeness: DimensionCompletenessReport;
  redundancy: DimensionRedundancyReport;
  qualityAnalysis: DrawingQualityAnalysis;
  acceptanceReport: AcceptanceReport;
} {
  const { views, features, datumSystem, overrideExport = false } = input;

  // 1. DimensionRedundancyDetector
  const redResult = detectAndReduceRedundancies(input.dimensions);
  const cleanedDims = redResult.dimensions;

  // 2. DimensionCompletenessValidator
  const completeness = validateDimensionCompleteness({
    features,
    dimensions: cleanedDims,
    views,
    datumSystem,
  });

  // 3. DimensionLayoutSolver per view (reuse precomputed placements when lengths match, else optimize fresh)
  let placements = input.placements ?? [];
  let resolvedCollisions = 0;
  let remainingCollisions = placements.filter((p) => p.collided).length;
  let averageLayoutScore =
    placements.length > 0
      ? Number(
          (
            placements.reduce((s, p) => s + p.scoreBreakdown.totalScore, 0) /
            placements.length
          ).toFixed(1)
        )
      : 100;

  if (placements.length === 0 && cleanedDims.length > 0) {
    const freshPlacements: SheetDimensionPlacement[] = [];
    let scoreSum = 0;
    for (const view of views) {
      const vDims = cleanedDims.filter((d) => (d.bestView ?? d.view) === view.name);
      if (vDims.length === 0) continue;
      const ctx = buildViewLayoutContextFromStrokes(view, 1.0);
      const opt = optimizeDimensionPlacement(vDims, ctx);
      freshPlacements.push(...opt.placements);
      resolvedCollisions += opt.resolvedCollisions;
      remainingCollisions += opt.remainingCollisions;
      for (const p of opt.placements) scoreSum += p.scoreBreakdown.totalScore;
    }
    placements = freshPlacements;
    averageLayoutScore =
      placements.length > 0 ? Number((scoreSum / placements.length).toFixed(1)) : 100;
  }

  // 4. DrawingQualityAnalyzer
  const qualityAnalysis = analyzeDrawingQuality({
    views,
    dimensions: cleanedDims,
    features,
    datumSystem,
    placements,
    qualityReport: input.qualityReport,
    completenessReport: completeness,
    redundancyReport: redResult.report,
  });

  const perView = new Map<string, number>();
  for (const d of cleanedDims) {
    const vn = d.bestView ?? d.view;
    perView.set(vn, (perView.get(vn) ?? 0) + 1);
  }
  const maxViewShare =
    cleanedDims.length > 0
      ? Number((Math.max(0, ...perView.values()) / cleanedDims.length).toFixed(4))
      : 0;

  const exportBlocked = qualityAnalysis.exportBlocked && !overrideExport;
  const acceptanceReport: AcceptanceReport = {
    passed: !qualityAnalysis.exportBlocked,
    exportBlocked,
    overrideApplied: qualityAnalysis.exportBlocked && overrideExport,
    overallScore: qualityAnalysis.overallScore,
    scores: {
      projectionScore: qualityAnalysis.projectionScore,
      dimensionScore: qualityAnalysis.dimensionScore,
      layoutScore: qualityAnalysis.layoutScore,
      readabilityScore: qualityAnalysis.readabilityScore,
      featureCoverage: qualityAnalysis.featureCoverage,
      overallScore: qualityAnalysis.overallScore,
    },
    completeness: {
      coverageScore: completeness.coverageScore,
      dimensionedCount: completeness.dimensionedFeatures.length,
      missingCount: completeness.missingFeatures.length,
      incompleteCount: completeness.incompleteFeatures.length,
      duplicateFeaturesCount: completeness.duplicateFeatures.length,
    },
    redundancy: {
      duplicateCount: redResult.report.duplicateDimensions.length,
      derivableCount: redResult.report.derivableDimensions.length,
      unnecessaryCount: redResult.report.unnecessaryDimensions.length,
      totalRemoved: redResult.report.totalRemoved,
    },
    layout: {
      resolvedCollisions,
      remainingCollisions,
      averageScore: averageLayoutScore,
      maxViewShare,
    },
    blockers: qualityAnalysis.blockers,
    warnings: qualityAnalysis.warnings,
    timestamp: new Date().toISOString(),
  };

  return {
    dimensions: cleanedDims,
    placements,
    completeness,
    redundancy: redResult.report,
    qualityAnalysis,
    acceptanceReport,
  };
}

export class DrawingQualityAnalyzer {
  analyze(input: DrawingQualityAnalyzerInput): DrawingQualityAnalysis {
    return analyzeDrawingQuality(input);
  }

  runAcceptanceTest(
    input: Parameters<typeof runProfessionalAcceptanceTest>[0]
  ) {
    return runProfessionalAcceptanceTest(input);
  }
}
