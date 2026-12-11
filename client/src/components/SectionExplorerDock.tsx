import { ChevronDown, ChevronUp, Eye, Layers, Scissors } from 'lucide-react';
import { FrontPreviewPanel } from './FrontPreviewPanel';
import type { Bounds6, MeshData, SectionExplorerMode, ViewKind, WireView } from '../types';

interface SectionExplorerDockProps {
  open: boolean;
  onToggleOpen: () => void;
  disabled: boolean;
  bounds?: Bounds6;
  viewKind: ViewKind;
  onChangeViewKind: (v: ViewKind) => void;
  sectionMode: SectionExplorerMode;
  onChangeSectionMode: (m: SectionExplorerMode) => void;
  offsetMm: number;
  onChangeOffsetMm: (v: number) => void;
  stepOffsetMm: number;
  onChangeStepOffsetMm: (v: number) => void;
  angleDeg: number;
  onChangeAngleDeg: (v: number) => void;
  showSectionPlane: boolean;
  onChangeShowSectionPlane: (b: boolean) => void;
  liveSync: boolean;
  onChangeLiveSync: (b: boolean) => void;
  sectionMesh: MeshData | null;
  showSectionMesh: boolean;
  onToggleShowSectionMesh: () => void;
  sectionPreview: WireView | null;
  onGenerateSection: () => void;
  onAddSection2D: () => void;
}

const VIEW_OPTIONS: ViewKind[] = ['FRONT', 'TOP', 'LEFT', 'RIGHT', 'BOTTOM', 'REAR'];

const MODE_LABELS: Array<{ id: SectionExplorerMode; label: string }> = [
  { id: 'single', label: 'Piano singolo' },
  { id: 'offset', label: 'Piano offset' },
  { id: 'parallel', label: 'Piani paralleli' },
  { id: 'aligned', label: 'Sezione allineata' },
];

export function SectionExplorerDock({
  open,
  onToggleOpen,
  disabled,
  bounds,
  viewKind,
  onChangeViewKind,
  sectionMode,
  onChangeSectionMode,
  offsetMm,
  onChangeOffsetMm,
  stepOffsetMm,
  onChangeStepOffsetMm,
  angleDeg,
  onChangeAngleDeg,
  showSectionPlane,
  onChangeShowSectionPlane,
  liveSync,
  onChangeLiveSync,
  sectionMesh,
  showSectionMesh,
  onToggleShowSectionMesh,
  sectionPreview,
  onGenerateSection,
  onAddSection2D,
}: SectionExplorerDockProps) {
  const halfSpan = bounds
    ? Math.max(
        15,
        Math.round(
          Math.max(
            bounds[3] - bounds[0],
            bounds[4] - bounds[1],
            bounds[5] - bounds[2]
          ) * 0.55
        )
      )
    : 60;

  return (
    <div className="pointer-events-auto absolute right-3 bottom-3 z-20 flex flex-col items-end gap-2">
      {open && (
        <section
          aria-label="Live Section Explorer"
          className="w-[340px] rounded-xl border border-slate-200/90 bg-white p-3 text-xs shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-1.5 font-bold text-slate-900">
              <Layers className="h-3.5 w-3.5 text-sky-600" />
              <span>Live Section Explorer</span>
            </div>
            <div className="flex items-center gap-1.5">
              <label className="flex cursor-pointer items-center gap-1 text-[11px] font-medium text-slate-600">
                <input
                  type="checkbox"
                  checked={liveSync}
                  onChange={(e) => onChangeLiveSync(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0284c7]"
                />
                <span>Live 3D+2D</span>
              </label>
              <button
                type="button"
                aria-label="Comprimi Live Section Explorer"
                onClick={onToggleOpen}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="mt-2.5 grid grid-cols-2 gap-1.5">
            {MODE_LABELS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => onChangeSectionMode(m.id)}
                className={`rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors ${
                  sectionMode === m.id
                    ? 'border-sky-500 bg-sky-50 text-sky-800'
                    : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                {m.label}
              </button>
            ))}
          </div>

          <div className="mt-2.5 space-y-2 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <label className="flex items-center gap-1.5 font-medium text-slate-700">
                <span>Offset</span>
                <span className="font-mono font-bold text-sky-700 tabular-nums">{offsetMm} mm</span>
              </label>
              <input
                type="number"
                step="1"
                aria-label="Offset sezione numerico mm"
                value={offsetMm}
                onChange={(e) => onChangeOffsetMm(Number(e.target.value) || 0)}
                className="w-16 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-xs text-slate-900 tabular-nums"
              />
            </div>
            <input
              type="range"
              min={-halfSpan}
              max={halfSpan}
              step={1}
              aria-label="Slider offset sezione"
              value={Math.max(-halfSpan, Math.min(halfSpan, offsetMm))}
              onChange={(e) => onChangeOffsetMm(Number(e.target.value))}
              className="h-1.5 w-full cursor-pointer accent-[#0284c7]"
            />

            {sectionMode === 'parallel' && (
              <label className="flex items-center justify-between pt-1 text-[11px] text-slate-700">
                <span>Gradino piani paralleli (mm)</span>
                <input
                  type="number"
                  step="1"
                  aria-label="Gradino piani paralleli mm"
                  value={stepOffsetMm}
                  onChange={(e) => onChangeStepOffsetMm(Number(e.target.value) || 0)}
                  className="w-16 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-xs"
                />
              </label>
            )}

            {sectionMode === 'aligned' && (
              <label className="flex items-center justify-between pt-1 text-[11px] text-slate-700">
                <span>Angolo sezione allineata (°)</span>
                <input
                  type="number"
                  step="5"
                  min={5}
                  max={85}
                  aria-label="Angolo sezione allineata gradi"
                  value={angleDeg}
                  onChange={(e) => onChangeAngleDeg(Number(e.target.value) || 35)}
                  className="w-16 rounded border border-slate-200 bg-white px-1.5 py-0.5 text-right font-mono text-xs"
                />
              </label>
            )}
          </div>

          <div className="mt-2.5">
            <div className="mb-1 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
              <span>Sezione 2D Live</span>
              <span>{sectionPreview ? `${sectionPreview.curves.length} curve` : 'In attesa'}</span>
            </div>
            <FrontPreviewPanel view={sectionPreview} compact />
          </div>
        </section>
      )}

      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs shadow-sm">
        <button
          type="button"
          onClick={onToggleOpen}
          className="flex items-center gap-1.5 font-semibold text-slate-800 hover:text-sky-700"
        >
          <Scissors className="h-3.5 w-3.5 text-sky-600" />
          <span className="whitespace-nowrap">Sezione CAD</span>
          {open ? <ChevronDown className="h-3.5 w-3.5 text-slate-400" /> : <ChevronUp className="h-3.5 w-3.5 text-slate-400" />}
        </button>

        <select
          aria-label="Vista di sezione"
          value={viewKind}
          onChange={(e) => onChangeViewKind(e.target.value as ViewKind)}
          className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-xs font-medium text-slate-800"
        >
          {VIEW_OPTIONS.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>

        <label className="flex items-center gap-1 text-slate-500">
          <span>Offset</span>
          <input
            type="number"
            step="1"
            aria-label="Offset sezione mm"
            value={offsetMm}
            onChange={(e) => onChangeOffsetMm(Number(e.target.value) || 0)}
            className="w-14 rounded-md border border-slate-200 bg-white px-1.5 py-1 font-mono text-xs text-slate-900 tabular-nums"
          />
          <span>mm</span>
        </label>

        <label className="flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-slate-50 px-2 py-1 font-medium text-slate-700 hover:bg-slate-100">
          <input
            type="checkbox"
            checked={showSectionPlane}
            onChange={(e) => onChangeShowSectionPlane(e.target.checked)}
            className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0284c7]"
          />
          <span>Piano</span>
        </label>

        <button
          type="button"
          disabled={disabled}
          onClick={onGenerateSection}
          className="whitespace-nowrap rounded-md border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50"
        >
          Genera CAD sezionato
        </button>

        {sectionMesh && (
          <button
            type="button"
            onClick={onToggleShowSectionMesh}
            className="flex items-center gap-1 whitespace-nowrap rounded-md border border-sky-300 bg-sky-50 px-2.5 py-1 font-semibold text-sky-800 hover:bg-sky-100"
          >
            <Eye className="h-3 w-3" />
            <span>{showSectionMesh ? 'Mostra originale' : 'Mostra sezionato'}</span>
          </button>
        )}

        <button
          type="button"
          disabled={disabled}
          onClick={onAddSection2D}
          className="whitespace-nowrap rounded-md bg-[#0284c7] px-2.5 py-1 font-semibold text-white hover:bg-sky-700 disabled:opacity-50"
        >
          Aggiungi sezione A-A alla tavola
        </button>
      </div>
    </div>
  );
}
