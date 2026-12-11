import type { WireView } from '../types.ts';
import type {
  DatumSystemSpec,
  DimensionQualityReport,
  DimensionSpec,
  ExtractedBrepFeature,
  SheetDimensionPlacement,
  ViewBalanceReport,
} from './types.ts';

function scoreToGrade(score: number): 'A' | 'B' | 'C' | 'D' {
  if (score >= 92) return 'A';
  if (score >= 82) return 'B';
  if (score >= 68) return 'C';
  return 'D';
}

export interface ValidateDrawingDimensionsInput {
  features: ExtractedBrepFeature[];
  dimensions: DimensionSpec[];
  datumSystem: DatumSystemSpec;
  views: WireView[];
  underDefinedIds: string[];
  removedDuplicates: number;
  removedDerivable?: number;
  placements?: SheetDimensionPlacement[];
}

/**
 * DrawingDimensionValidator:
 * Validates complete ISO 129 dimensioning quality across coverage, density, collisions,
 * cross-view consistency, and per-view load balance (max 40% share cap),
 * and enforces the automated export quality gate (`score < 85/100` -> `autoExportBlocked: true`).
 */
export function validateDrawingDimensions(
  input: ValidateDrawingDimensionsInput
): DimensionQualityReport {
  const {
    features,
    dimensions,
    datumSystem,
    views,
    underDefinedIds,
    placements = [],
  } = input;

  const warnings: string[] = [];

  // 1. Check active remaining duplicates by semanticKey
  const keyCounts = new Map<string, number>();
  for (const d of dimensions) {
    keyCounts.set(d.semanticKey, (keyCounts.get(d.semanticKey) ?? 0) + 1);
  }
  const duplicateCount = Array.from(keyCounts.values())
    .filter((c) => c > 1)
    .reduce((s, c) => s + (c - 1), 0);
  if (duplicateCount > 0) {
    warnings.push(`Rilevate ${duplicateCount} quote duplicate residue`);
  }

  // 2. Check cross-view value consistency on matching overall spans
  let inconsistentCount = 0;
  const byValKey = new Map<string, number[]>();
  for (const d of dimensions) {
    if (d.kind === 'LINEAR' && d.valueMm !== undefined) {
      const arr = byValKey.get(d.semanticKey) ?? [];
      arr.push(d.valueMm);
      byValKey.set(d.semanticKey, arr);
    }
  }
  for (const vals of byValKey.values()) {
    if (vals.length >= 2 && Math.max(...vals) - Math.min(...vals) > 0.2) {
      inconsistentCount++;
    }
  }

  // 3. View distribution & 40% share balance check
  const perViewCounts: Record<string, number> = {};
  for (const v of views) perViewCounts[v.name] = 0;
  for (const d of dimensions) {
    const viewName = d.bestView ?? d.view;
    perViewCounts[viewName] = (perViewCounts[viewName] ?? 0) + 1;
  }

  let maxViewName = views[0]?.name ?? 'FRONT';
  let maxViewCount = 0;
  let viewsWithDims = 0;
  for (const [vName, cnt] of Object.entries(perViewCounts)) {
    if (cnt > 0) viewsWithDims++;
    if (cnt > maxViewCount) {
      maxViewCount = cnt;
      maxViewName = vName;
    }
  }
  const totalDimensions = dimensions.length;
  const maxViewShare = totalDimensions > 0 ? Number((maxViewCount / totalDimensions).toFixed(4)) : 0;
  const multiViewCheckActive = views.length >= 3 && totalDimensions >= 5;
  const balanced = !multiViewCheckActive || maxViewShare <= 0.405;

  if (!balanced) {
    warnings.push(
      `Vista ${maxViewName} concentra il ${Math.round(maxViewShare * 100)}% delle quote (massimo consigliato 40%)`
    );
  }

  const viewBalance: ViewBalanceReport = {
    maxViewShare,
    maxViewName,
    perViewCounts,
    balanced,
  };

  // 4. Collisions, overlaps & bounds audit
  const outOfSheetCount = placements.filter((p) => p.outOfBounds).length;
  const overlapCount = placements.filter((p) => p.collided).length;
  const collisionCount = overlapCount;
  if (outOfSheetCount > 0) {
    warnings.push(`${outOfSheetCount} quote prossime ai margini del foglio`);
  }
  if (overlapCount > 0) {
    warnings.push(`${overlapCount} sovrapposizioni residue tra etichette o geometria`);
  }
  if (underDefinedIds.length > 0) {
    warnings.push(`${underDefinedIds.length} feature sottoquotate`);
  }

  // 5. Coverage & density metrics
  const semanticFeatures = features.filter((f) => f.kind !== 'planar' && f.requiredDofs.length > 0);
  const totalFeatures = semanticFeatures.length;
  const fullyDefinedFeatures = Math.max(0, totalFeatures - underDefinedIds.length);
  const completenessRatio = totalFeatures > 0 ? fullyDefinedFeatures / totalFeatures : totalDimensions > 0 ? 1 : 0;
  const featureCoverage = Number((completenessRatio * 100).toFixed(1));
  const dimensionCoverage = featureCoverage;
  const dimensionDensity = Number((totalDimensions / Math.max(1, viewsWithDims)).toFixed(1));

  if (totalFeatures > 0 && featureCoverage < 95) {
    warnings.push(`Copertura feature B-Rep al ${featureCoverage.toFixed(1)}%`);
  }
  if (dimensionDensity > 18) {
    warnings.push(`Densità quote elevata (${dimensionDensity} quote per vista)`);
  }

  // 6. Weighted 0–100 score across 5 quality pillars
  const completenessScore = Number((completenessRatio * 30).toFixed(1));

  const avgPlacementLegibility =
    placements.length > 0
      ? placements.reduce(
          (s, p) => s + (p.scoreBreakdown.readabilityScore ?? p.scoreBreakdown.legibilityScore),
          0
        ) /
        placements.length /
        25
      : 0.94;
  const legibilityScore = Number((avgPlacementLegibility * 20).toFixed(1));

  const collisionPenalty = Math.min(20, overlapCount * 3.5 + outOfSheetCount * 4.5);
  const collisionScore = Number(Math.max(0, 20 - collisionPenalty).toFixed(1));

  const hasDatumA = Boolean(datumSystem.datumA);
  const hasDatumB = Boolean(datumSystem.datumB);
  const hasDatumDim = dimensions.some((d) => d.kind === 'DATUM');
  const hasSectionOrPatternOrOrd =
    !views.some((v) => v.section) ||
    dimensions.some((d) => d.isSectionDimension || d.kind === 'PATTERN_CALLOUT' || d.kind === 'ORDINATE');
  const functionalCoverageScore = Number(
    (
      (hasDatumA ? 5 : 0) +
      (hasDatumB ? 4 : 2) +
      (hasDatumDim ? 3 : 0) +
      (hasSectionOrPatternOrOrd ? 3 : 1.5)
    ).toFixed(1)
  );

  const balancePenalty = !balanced ? Math.min(4, Math.round((maxViewShare - 0.4) * 20)) : 0;
  const redundancyPenalty = Math.min(15, duplicateCount * 5 + inconsistentCount * 5 + balancePenalty);
  const redundancyScore = Number(Math.max(0, 15 - redundancyPenalty).toFixed(1));

  const totalScore = Number(
    Math.min(
      100,
      Math.max(0, completenessScore + legibilityScore + collisionScore + functionalCoverageScore + redundancyScore)
    ).toFixed(1)
  );

  const autoExportBlocked = totalScore < 85;
  if (autoExportBlocked) {
    warnings.push(
      `Punteggio quotatura (${totalScore.toFixed(1)}/100) sotto la soglia 85: esportazione automatica bloccata`
    );
  }

  const byKind: Record<string, number> = {};
  for (const d of dimensions) {
    byKind[d.kind] = (byKind[d.kind] ?? 0) + 1;
  }

  const datumLetters = [
    datumSystem.datumA?.letter,
    datumSystem.datumB?.letter,
    datumSystem.datumC?.letter,
  ].filter(Boolean);
  const datumSummary = `Datum ${datumLetters.join(' · ')} (${datumSystem.datumA.reason})`;

  return {
    score: totalScore,
    grade: scoreToGrade(totalScore),
    completenessScore,
    legibilityScore,
    collisionScore,
    functionalCoverageScore,
    redundancyScore,
    dimensionCoverage,
    dimensionDensity,
    overlapCount,
    viewBalance,
    featureCoverage,
    autoExportBlocked,
    totalFeatures,
    fullyDefinedFeatures,
    underDefinedFeatureIds: underDefinedIds,
    overDimensionedCount: duplicateCount,
    duplicateCount,
    inconsistentCount,
    outOfSheetCount,
    collisionCount,
    totalDimensions,
    byKind,
    datumSummary,
    warnings,
  };
}
