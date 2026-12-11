import { useState } from 'react';
import { Award, CheckCircle2, ChevronDown, AlertTriangle, Ruler, X } from 'lucide-react';
import type {
  AcceptanceReport,
  DimensionQualityReport,
  FeatureConsistencyReport,
  OverallQualityScore,
} from '../types';

interface QualityScorePopoverProps {
  qualityScores?: OverallQualityScore;
  featureConsistency?: FeatureConsistencyReport;
  dimensionQuality?: DimensionQualityReport;
  acceptanceReport?: AcceptanceReport;
}

function gradeStyle(grade: 'A' | 'B' | 'C' | 'D') {
  switch (grade) {
    case 'A':
      return 'border-emerald-200 bg-emerald-50 text-emerald-800';
    case 'B':
      return 'border-sky-200 bg-sky-50 text-sky-800';
    case 'C':
      return 'border-amber-200 bg-amber-50 text-amber-800';
    default:
      return 'border-rose-200 bg-rose-50 text-rose-800';
  }
}

export function QualityScorePopover({
  qualityScores,
  featureConsistency,
  dimensionQuality,
  acceptanceReport,
}: QualityScorePopoverProps) {
  const [open, setOpen] = useState(false);

  if (!qualityScores) return null;

  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-label={`Punteggio qualità proiezione ${qualityScores.overall.toFixed(1)} grado ${qualityScores.grade}`}
        onClick={() => setOpen((o) => !o)}
        className={`flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors hover:opacity-90 ${gradeStyle(
          qualityScores.grade
        )}`}
      >
        <Award className="h-3.5 w-3.5" />
        <span className="font-mono tabular-nums">{qualityScores.overall.toFixed(1)}</span>
        <span className="rounded bg-white/70 px-1 text-[10px] font-bold">{qualityScores.grade}</span>
        <ChevronDown className="h-3 w-3 opacity-70" />
      </button>

      {open && (
        <div className="absolute top-full right-0 z-40 mt-1.5 w-96 rounded-xl border border-slate-200 bg-white p-3.5 text-xs shadow-lg">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div>
              <h3 className="font-bold text-slate-900">Qualità Geometrica & ISO</h3>
              <p className="text-[11px] text-slate-500">{qualityScores.summary}</p>
            </div>
            <button
              type="button"
              aria-label="Chiudi dettagli qualità"
              onClick={() => setOpen(false)}
              className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>

          <div className="mt-2.5 space-y-1.5">
            {qualityScores.views.map((v) => (
              <div
                key={v.view}
                className="flex items-center justify-between rounded-md border border-slate-100 bg-slate-50/70 px-2.5 py-1.5"
              >
                <span className="font-semibold text-slate-800">{v.view}</span>
                <div className="flex items-center gap-2">
                  {(v.duplicateCount > 0 || v.lostFeatureCount > 0 || (v.unresolvedOverlapsCount ?? 0) > 0 || v.ownershipCoverage !== undefined) && (
                    <span className="text-[10px] text-slate-500">
                      {v.ownershipCoverage !== undefined ? `own:${Math.round(v.ownershipCoverage * 100)}%` : ''}
                      {v.duplicateCount > 0 || v.lostFeatureCount > 0 ? ` · dup:${v.duplicateCount}` : ''}
                      {(v.unresolvedOverlapsCount ?? 0) > 0 ? ` · ov:${v.unresolvedOverlapsCount}` : ''}
                    </span>
                  )}
                  <span className="font-mono font-bold text-slate-900 tabular-nums">{v.score.toFixed(1)}</span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${gradeStyle(v.grade)}`}>
                    {v.grade}
                  </span>
                </div>
              </div>
            ))}
          </div>

          {dimensionQuality && (
            <div className="mt-3 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <Ruler className="h-3.5 w-3.5 text-sky-600" />
                  <span>Quotatura Automatica ISO 129</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <span className="font-mono text-[11px] font-bold text-slate-900 tabular-nums">
                    {dimensionQuality.score.toFixed(1)}
                  </span>
                  <span className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${gradeStyle(dimensionQuality.grade)}`}>
                    {dimensionQuality.grade}
                  </span>
                </div>
              </div>
              <div className="mt-1.5 grid grid-cols-3 gap-x-2 gap-y-1 font-mono text-[10px] text-slate-600 tabular-nums">
                <div className="whitespace-nowrap">Quote: {dimensionQuality.totalDimensions}</div>
                <div className="whitespace-nowrap">Copertura: {dimensionQuality.featureCoverage.toFixed(0)}%</div>
                <div className="whitespace-nowrap">Overlap: {dimensionQuality.overlapCount}</div>
                <div className="whitespace-nowrap">Densità: {dimensionQuality.dimensionDensity.toFixed(1)}/v</div>
                <div className="col-span-2 whitespace-nowrap">
                  Max vista: {dimensionQuality.viewBalance.maxViewName}{' '}
                  ({Math.round(dimensionQuality.viewBalance.maxViewShare * 100)}%)
                </div>
              </div>
              {acceptanceReport && (
                <div className="mt-2 grid grid-cols-3 gap-x-2 gap-y-1 border-t border-slate-200/80 pt-1.5 font-mono text-[10px] text-slate-700 tabular-nums">
                  <div className="whitespace-nowrap">Proj: {acceptanceReport.scores.projectionScore.toFixed(1)}</div>
                  <div className="whitespace-nowrap">Dim: {acceptanceReport.scores.dimensionScore.toFixed(1)}</div>
                  <div className="whitespace-nowrap">Layout: {acceptanceReport.scores.layoutScore.toFixed(1)}</div>
                  <div className="whitespace-nowrap">Read: {acceptanceReport.scores.readabilityScore.toFixed(1)}</div>
                  <div className="whitespace-nowrap">Cov: {acceptanceReport.scores.featureCoverage.toFixed(1)}%</div>
                  <div className="whitespace-nowrap font-bold text-slate-900">
                    All: {acceptanceReport.overallScore.toFixed(1)}
                  </div>
                </div>
              )}
              <p className="mt-1 text-[10px] leading-snug text-slate-600">
                {dimensionQuality.datumSummary}
              </p>
              {(dimensionQuality.autoExportBlocked || acceptanceReport?.exportBlocked) && (
                <p className="mt-1 rounded border border-rose-200 bg-rose-50 px-2 py-1 text-[10px] font-medium text-rose-800">
                  Esportazione automatica bloccata (&lt; 85/100)
                </p>
              )}
              {dimensionQuality.warnings.length > 0 && (
                <ul className="mt-1 space-y-0.5 text-[10px] text-amber-800">
                  {dimensionQuality.warnings.slice(0, 2).map((w, i) => (
                    <li key={i}>• {w}</li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {featureConsistency && (
            <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="flex items-center justify-between">
                <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                  {featureConsistency.consistent ? (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  ) : (
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
                  )}
                  <span>Coerenza Feature B-Rep</span>
                </span>
                <span className="font-mono text-[11px] font-semibold text-slate-700 tabular-nums">
                  {featureConsistency.verifiedFeaturesCount}/{featureConsistency.expectedFeaturesCount}
                </span>
              </div>
              {featureConsistency.warnings.length > 0 ? (
                <ul className="mt-1.5 space-y-1 text-[11px] text-amber-800">
                  {featureConsistency.warnings.slice(0, 3).map((w, i) => (
                    <li key={i} className="leading-snug">
                      • [{w.view}] {w.detail}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1 text-[11px] text-emerald-700">
                  Tutte le feature cilindriche e i fori sono coerenti tra le viste.
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
