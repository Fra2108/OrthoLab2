import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Box,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Crosshair,
  Cuboid,
  Download,
  FileCode,
  FileSpreadsheet,
  FileText,
  FlaskConical,
  Layers,
  Loader2,
  Maximize2,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  cancelJob,
  fetchAuthorizedExportBlob,
  fetchSampleStep,
  fetchSamples,
  generateBox,
  generateSheet,
  requestExportArtifact,
  startJob,
  triggerBlobDownload,
  waitForJobResult,
} from './api';
import { BenchmarkModal } from './components/BenchmarkModal';
import { CadViewport } from './components/CadViewport';
import { ExplainInspectorCard } from './components/ExplainInspectorCard';
import { FrontPreviewPanel } from './components/FrontPreviewPanel';
import { QualityScorePopover } from './components/QualityScorePopover';
import { SectionExplorerDock } from './components/SectionExplorerDock';
import { SheetPreview } from './components/SheetPreview';
import type {
  AppMode,
  CadPayload,
  CameraPreset,
  CameraProjectionMode,
  JobResult,
  OrientationCandidate,
  OrientationState,
  RenderProfile,
  SampleModel,
  SectionExplorerMode,
  SheetMetadata,
  Vec3,
  ViewKind,
  WireView,
} from './types';

const VIEW_LABELS: Record<string, string> = {
  FRONT: 'Fronte (Principale)',
  TOP: "Sopra (Dall'alto)",
  LEFT: 'Sinistra',
  RIGHT: 'Destra',
  BOTTOM: 'Sotto (Dal basso)',
  REAR: 'Dietro (Posteriore)',
};

const CHIP_LABELS: Record<string, string> = {
  FRONT: 'Fronte',
  TOP: 'Sopra',
  LEFT: 'Sinistra',
  RIGHT: 'Destra',
  BOTTOM: 'Sotto',
  REAR: 'Dietro',
};

const ALL_VIEW_ORDER: ViewKind[] = ['FRONT', 'TOP', 'LEFT', 'RIGHT', 'BOTTOM', 'REAR'];

const CAMERA_PRESETS: Array<{ id: CameraPreset; label: string }> = [
  { id: 'isometric', label: 'ISO' },
  { id: 'front', label: 'FRONTE' },
  { id: 'top', label: 'ALTO' },
  { id: 'right', label: 'DESTRA' },
  { id: 'left', label: 'SINISTRA' },
];

function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function formatScaleRatio(scale: number | null): string {
  if (!scale || !Number.isFinite(scale) || scale <= 0) return '—';
  return scale >= 1 ? `${Number(scale.toPrecision(3))}:1` : `1:${Number((1 / scale).toPrecision(3))}`;
}

function formatExportErrorMessage(raw: string): string {
  if (/does not fit/i.test(raw)) {
    return 'La scala selezionata non entra nel formato foglio scelto. Riduci la scala o scegli "Adatta al foglio" / formato A3.';
  }
  if (/Confirm Exact HLR/i.test(raw)) {
    return 'Conferma le proiezioni esatte (FRONT) prima di esportare.';
  }
  return raw;
}

export default function App() {
  const [samples, setSamples] = useState<SampleModel[]>([]);
  const [activeSampleId, setActiveSampleId] = useState<string>('');
  const [cadPayload, setCadPayload] = useState<CadPayload | null>(null);

  const [mode, setMode] = useState<AppMode>('model3d');
  const [importOpen, setImportOpen] = useState(false);
  const [manualOpen, setManualOpen] = useState(false);

  const [orientation, setOrientation] = useState<OrientationState>({ rotations: [] });
  const [candidates, setCandidates] = useState<OrientationCandidate[]>([]);
  const [activeCandidateIdx, setActiveCandidateIdx] = useState<number>(0);
  const [customFacePicked, setCustomFacePicked] = useState(false);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [exactJobId, setExactJobId] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [progressMsg, setProgressMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const [result, setResult] = useState<JobResult | null>(null);
  const [previewView, setPreviewView] = useState<WireView | null>(null);

  // 3D Viewport scene & camera controls
  const [showGrid, setShowGrid] = useState(true);
  const [showAxes, setShowAxes] = useState(true);
  const [show3dDimensions, setShow3dDimensions] = useState(true);
  const [showPlanes, setShowPlanes] = useState(false);
  const [showObject, setShowObject] = useState(true);
  const [cameraMode, setCameraMode] = useState<CameraProjectionMode>('perspective');
  const [activeCameraPreset, setActiveCameraPreset] = useState<CameraPreset>('isometric');
  const [cameraPresetSignal, setCameraPresetSignal] = useState<{ preset: CameraPreset; seq: number } | null>(null);
  const [resetSignal, setResetSignal] = useState(0);

  // Floating inspector panel states
  const [frontProposalOpen, setFrontProposalOpen] = useState(true);
  const [modelInspectorOpen, setModelInspectorOpen] = useState(false);
  const [boxInspectorOpen, setBoxInspectorOpen] = useState(true);
  const [sheetInspectorOpen, setSheetInspectorOpen] = useState(true);

  // Section 3D / 2D state (Part 11 Live Section Explorer)
  const [sectionExplorerOpen, setSectionExplorerOpen] = useState(false);
  const [sectionMode, setSectionMode] = useState<SectionExplorerMode>('single');
  const [sectionStepOffsetMm, setSectionStepOffsetMm] = useState(12);
  const [sectionAngleDeg, setSectionAngleDeg] = useState(35);
  const [sectionLiveSync, setSectionLiveSync] = useState(true);
  const [showSectionPlane, setShowSectionPlane] = useState(false);
  const [sectionViewKind, setSectionViewKind] = useState<ViewKind>('FRONT');
  const [sectionOffsetMm, setSectionOffsetMm] = useState(0);
  const [sectionMesh, setSectionMesh] = useState<JobResult['section_mesh'] | null>(null);
  const [sectionPreview, setSectionPreview] = useState<WireView | null>(null);
  const [showSectionMesh, setShowSectionMesh] = useState(false);
  const [addedSection, setAddedSection] = useState<{ view: ViewKind; offset_mm: number; label: string } | null>(null);

  // Projection Cube state
  const [boxProgress, setBoxProgress] = useState(0);
  const [boxPlaying, setBoxPlaying] = useState(false);
  const [rearParent, setRearParent] = useState<'LEFT' | 'RIGHT'>('LEFT');
  const [boxFaceOpacity, setBoxFaceOpacity] = useState(0.22);
  const [showProjectionRays, setShowProjectionRays] = useState(true);

  // Drawing Sheet & Export state (sheetZoom stays strictly invariant across view/scale toggles!)
  const [sheetFormat, setSheetFormat] = useState<'A3' | 'A4'>('A3');
  const [sheetScale, setSheetScale] = useState<'fit' | number>('fit');
  const [selectedViews, setSelectedViews] = useState<string[]>(['FRONT', 'TOP', 'LEFT', 'RIGHT']);
  const [showHidden, setShowHidden] = useState(true);
  const [showCenters, setShowCenters] = useState(true);
  const [showHatch, setShowHatch] = useState(true);
  const [showDimensions, setShowDimensions] = useState(true);
  const [renderProfile, setRenderProfile] = useState<RenderProfile>('diagnostic');
  const [explainMode, setExplainMode] = useState(false);
  const [selectedExplainId, setSelectedExplainId] = useState<string | null>(null);
  const [benchmarkOpen, setBenchmarkOpen] = useState(false);
  const [hiddenByView, setHiddenByView] = useState<Record<string, boolean>>({});
  const [replaceSourceWithSection, setReplaceSourceWithSection] = useState(false);
  const [cartiglioOpen, setCartiglioOpen] = useState(false);
  const [hiddenPerViewOpen, setHiddenPerViewOpen] = useState(false);

  const [exportFormat, setExportFormat] = useState<'svg' | 'pdf'>('svg');
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [readyExport, setReadyExport] = useState<{
    format: 'svg' | 'pdf';
    url: string;
    filename: string;
    svgText?: string;
  } | null>(null);
  const readyExportUrlRef = useRef<string | null>(null);
  const [svgCopied, setSvgCopied] = useState(false);
  const [sheetZoom, setSheetZoom] = useState(1);

  const [metadata, setMetadata] = useState<SheetMetadata>({
    title: '',
    drawingNumber: 'ORTHO-01',
    studentName: 'Studente Corso CAD',
    institution: 'Laboratorio di Disegno Tecnico Industriale',
    date: new Date().toISOString().slice(0, 10),
    status: 'BOZZA',
  });

  const [liveSheetSvg, setLiveSheetSvg] = useState('');
  const [liveSheetScale, setLiveSheetScale] = useState<number | null>(null);
  const [liveSheetSyncedKey, setLiveSheetSyncedKey] = useState('');

  const updateReadyExport = useCallback(
    (next: { format: 'svg' | 'pdf'; url: string; filename: string; svgText?: string } | null) => {
      if (readyExportUrlRef.current && readyExportUrlRef.current !== next?.url) {
        URL.revokeObjectURL(readyExportUrlRef.current);
      }
      readyExportUrlRef.current = next?.url ?? null;
      setSvgCopied(false);
      setReadyExport(next);
    },
    []
  );

  useEffect(() => {
    return () => {
      if (readyExportUrlRef.current) {
        URL.revokeObjectURL(readyExportUrlRef.current);
        readyExportUrlRef.current = null;
      }
    };
  }, []);

  const runJob = useCallback(
    async (payload: Record<string, unknown>, onDone: (res: JobResult, jobId: string) => void) => {
      if (abortRef.current) {
        abortRef.current.abort();
      }
      const controller = new AbortController();
      abortRef.current = controller;
      setIsBusy(true);
      setErrorMsg(null);
      setProgressMsg('Avvio motore CAD');

      try {
        const jobId = await startJob(payload);
        setActiveJobId(jobId);
        const res = await waitForJobResult(jobId, setProgressMsg, controller.signal);
        if (!controller.signal.aborted) {
          onDone(res, jobId);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg !== 'Elaborazione annullata') {
          setErrorMsg(msg);
        }
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setIsBusy(false);
          setActiveJobId(null);
        }
      }
    },
    []
  );

  const handleCancelJob = useCallback(async () => {
    if (abortRef.current) {
      abortRef.current.abort();
    }
    if (activeJobId) {
      await cancelJob(activeJobId).catch(() => {});
    }
    setIsBusy(false);
    setActiveJobId(null);
    setProgressMsg('');
  }, [activeJobId]);

  const requestOrientationPreview = useCallback(
    (cad: CadPayload, nextOrient: OrientationState, withMesh = true) => {
      runJob(
        {
          api_version: 'v2',
          operation: 'preview',
          cad,
          orientation: nextOrient,
          rear_parent: rearParent,
          outputs: { mesh: withMesh, box_animation: withMesh, sheet: false },
        },
        (prevRes) => {
          setResult((prev) => ({
            ...(prev ?? prevRes),
            ...prevRes,
            orientation_candidates: prev?.orientation_candidates ?? prevRes.orientation_candidates,
          }));
          if (prevRes.preview) setPreviewView(prevRes.preview);
        }
      );
    },
    [rearParent, runJob]
  );

  const loadModel = useCallback(
    async (
      cad: CadPayload,
      initOrientation: OrientationState | null,
      displayLabel: string,
      sampleDefaults?: SampleModel
    ) => {
      setCadPayload(cad);
      setActiveSampleId(displayLabel);
      setOrientation(initOrientation ?? { rotations: [] });
      setCandidates([]);
      setActiveCandidateIdx(0);
      setCustomFacePicked(false);
      setSectionMesh(null);
      setSectionPreview(null);
      setShowSectionMesh(false);
      setShowSectionPlane(false);
      setSelectedExplainId(null);
      const defSec = sampleDefaults?.sections?.[0];
      if (defSec) {
        setSectionViewKind(defSec.view);
        setSectionOffsetMm(defSec.offset_mm ?? 0);
        if (sampleDefaults.id === 'Componente valvola 1') {
          setAddedSection({
            view: defSec.view,
            offset_mm: defSec.offset_mm ?? 0,
            label: defSec.label ?? 'A-A',
          });
          setReplaceSourceWithSection(true);
        } else {
          setAddedSection(null);
          setReplaceSourceWithSection(false);
        }
      } else {
        setAddedSection(null);
        setReplaceSourceWithSection(false);
      }
      setExactJobId(null);
      setLiveSheetSvg('');
      setLiveSheetScale(null);
      setLiveSheetSyncedKey('');
      setPreviewView(null);
      setSelectedExplainId(null);
      setExportSuccess(null);
      setExportError(null);
      updateReadyExport(null);
      setMetadata((m) => ({
        ...m,
        title: displayLabel.toUpperCase(),
        drawingNumber: cad.filename,
      }));
      if (sampleDefaults?.views && sampleDefaults.views.length > 0) {
        setSelectedViews(sampleDefaults.views);
      } else {
        setSelectedViews(['FRONT', 'TOP', 'LEFT', 'RIGHT']);
      }

      await runJob(
        {
          api_version: 'v2',
          operation: 'import',
          cad,
          orientation: initOrientation ?? { rotations: [] },
          rear_parent: rearParent,
        },
        (res) => {
          const advised = res.orientation_candidates ?? [];
          setCandidates(advised);

          let chosenIdx = 0;
          let activeOrient: OrientationState = initOrientation ?? { rotations: [] };
          if (!initOrientation && advised.length > 0) {
            activeOrient = {
              front: advised[0].front,
              up: advised[0].up,
              origin: advised[0].origin,
              rotations: [],
            };
          } else if (initOrientation?.front && advised.length > 0) {
            const matchIdx = advised.findIndex((c) => dot3(c.front, initOrientation.front!) > 0.985);
            if (matchIdx >= 0) {
              chosenIdx = matchIdx;
            }
          }

          setActiveCandidateIdx(chosenIdx);
          setOrientation(activeOrient);
          setResult(res);
          setResetSignal((s) => s + 1);
          requestOrientationPreview(cad, activeOrient, !initOrientation && advised.length > 0);
        }
      );
    },
    [rearParent, requestOrientationPreview, runJob]
  );

  const selectSample = useCallback(
    async (sample: SampleModel) => {
      setImportOpen(false);
      try {
        const cad = await fetchSampleStep(sample.filename);
        await loadModel(
          cad,
          {
            front: sample.orientation.front,
            up: sample.orientation.up,
            origin: sample.orientation.origin,
            rotations: [],
          },
          sample.id,
          sample
        );
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    },
    [loadModel]
  );

  // Boot: load manifest samples and auto-import Cilindro+ (matching reference) or first sample
  useEffect(() => {
    let active = true;
    fetchSamples()
      .then((list) => {
        if (!active) return;
        setSamples(list);
        const preferred = list.find((s) => s.id === 'Cilindro+') ?? list[0];
        if (preferred) {
          selectSample(preferred);
        }
      })
      .catch((err) => {
        if (active) setErrorMsg(err instanceof Error ? err.message : String(err));
      });
    return () => {
      active = false;
    };
  }, [selectSample]);

  // Apply candidate view from intelligent 3D analyzer
  const handleSelectCandidate = useCallback(
    (idx: number) => {
      if (!cadPayload || candidates.length === 0) return;
      const wrapped = ((idx % candidates.length) + candidates.length) % candidates.length;
      const cand = candidates[wrapped];
      const nextOrient: OrientationState = {
        front: cand.front,
        up: cand.up,
        origin: cand.origin,
        rotations: [],
      };
      setActiveCandidateIdx(wrapped);
      setCustomFacePicked(false);
      setOrientation(nextOrient);
      setExactJobId(null);
      setSectionMesh(null);
      setShowSectionMesh(false);
      requestOrientationPreview(cadPayload, nextOrient, true);
    },
    [cadPayload, candidates, requestOrientationPreview]
  );

  // Pick a planar face directly on the 3D mesh
  const handlePickPlanarFace = useCallback(
    (normalInTeaching: Vec3) => {
      if (!cadPayload || !result) return;
      const tf = result.teaching_frame;
      const worldNormal: Vec3 = [
        normalInTeaching[0] * tf.x_axis[0] + normalInTeaching[1] * tf.y_axis[0] + normalInTeaching[2] * tf.z_axis[0],
        normalInTeaching[0] * tf.x_axis[1] + normalInTeaching[1] * tf.y_axis[1] + normalInTeaching[2] * tf.z_axis[1],
        normalInTeaching[0] * tf.x_axis[2] + normalInTeaching[1] * tf.y_axis[2] + normalInTeaching[2] * tf.z_axis[2],
      ];
      const next: OrientationState = {
        front: worldNormal,
        up: tf.y_axis,
        origin: tf.origin,
        rotations: [],
      };
      setCustomFacePicked(true);
      setOrientation(next);
      setExactJobId(null);
      requestOrientationPreview(cadPayload, next, true);
    },
    [cadPayload, requestOrientationPreview, result]
  );

  // Generate 6 Exact HLR Views + optional Section
  const runProject = useCallback(
    async (
      nextOrientation: OrientationState,
      sectionToInclude: { view: ViewKind; offset_mm: number; label: string } | null
    ) => {
      if (!cadPayload) return;
      const sections = sectionToInclude ? [sectionToInclude] : [];
      await runJob(
        {
          api_version: 'v2',
          operation: 'project',
          cad: cadPayload,
          orientation: nextOrientation,
          rear_parent: rearParent,
          sections,
          outputs: { mesh: true, box_animation: true, sheet: false },
        },
        (res, jobId) => {
          setResult((prev) => ({
            ...res,
            orientation_candidates: prev?.orientation_candidates ?? res.orientation_candidates,
          }));
          setExactJobId(jobId);
          const front = res.views?.find((v) => v.name === 'FRONT') ?? null;
          if (front) setPreviewView(front);
          if (sectionToInclude && !selectedViews.includes(sectionToInclude.label)) {
            setSelectedViews((prev) => [...prev, sectionToInclude.label]);
          }
        }
      );
    },
    [cadPayload, rearParent, runJob, selectedViews]
  );

  const handleConfirmProject = useCallback(() => {
    runProject(orientation, addedSection);
  }, [orientation, addedSection, runProject]);

  const handleGenerateSection3D = useCallback(async () => {
    if (!cadPayload) return;
    await runJob(
      {
        api_version: 'v2',
        operation: 'section',
        cad: cadPayload,
        orientation,
        section: {
          view: sectionViewKind,
          offset_mm: sectionOffsetMm,
          mode: sectionMode,
          step_offset_mm: sectionStepOffsetMm,
          angle_deg: sectionAngleDeg,
          include_2d: true,
        },
      },
      (res) => {
        if (res.section_mesh) {
          setSectionMesh(res.section_mesh);
          setShowSectionMesh(true);
        }
        if (res.section_preview) {
          setSectionPreview(res.section_preview);
        }
      }
    );
  }, [
    cadPayload,
    orientation,
    runJob,
    sectionAngleDeg,
    sectionMode,
    sectionOffsetMm,
    sectionStepOffsetMm,
    sectionViewKind,
  ]);

  // Live Section Explorer debounced 3D+2D synchronization
  useEffect(() => {
    if (mode !== 'model3d' || !sectionExplorerOpen || !sectionLiveSync || !cadPayload) return;
    const timer = window.setTimeout(() => {
      void handleGenerateSection3D();
    }, 200);
    return () => window.clearTimeout(timer);
  }, [
    mode,
    sectionExplorerOpen,
    sectionLiveSync,
    cadPayload,
    sectionViewKind,
    sectionOffsetMm,
    sectionMode,
    sectionStepOffsetMm,
    sectionAngleDeg,
    handleGenerateSection3D,
  ]);

  const handleAddSection2D = useCallback(async () => {
    const spec = { view: sectionViewKind, offset_mm: sectionOffsetMm, label: 'A-A' };
    setAddedSection(spec);
    await runProject(orientation, spec);
  }, [orientation, runProject, sectionOffsetMm, sectionViewKind]);

  // Animate projection box when playing
  useEffect(() => {
    if (!boxPlaying || mode !== 'box') return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = (now - last) / 1000;
      last = now;
      setBoxProgress((p) => {
        const next = p + dt * 0.35;
        if (next >= 1) {
          setBoxPlaying(false);
          return 1;
        }
        return next;
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [boxPlaying, mode]);

  // Recompute box animation on rear_parent change
  const handleRearParentChange = useCallback(
    async (rp: 'LEFT' | 'RIGHT') => {
      setRearParent(rp);
      if (exactJobId) {
        try {
          const box = await generateBox(exactJobId, { rear_parent: rp });
          setResult((prev) => (prev ? { ...prev, box } : prev));
        } catch {
          // ignore
        }
      }
    },
    [exactJobId]
  );

  const sheetOptions = useMemo(() => {
    const viewsToInclude = [...selectedViews];
    const replacements: Record<string, string> = {};
    if (addedSection && replaceSourceWithSection) {
      if (!viewsToInclude.includes(addedSection.label)) {
        viewsToInclude.push(addedSection.label);
      }
      const idx = viewsToInclude.indexOf(addedSection.view);
      if (idx >= 0) viewsToInclude.splice(idx, 1);
      replacements[addedSection.label] = addedSection.view;
    }
    return {
      artifacts: ['svg' as const],
      views: viewsToInclude,
      format: sheetFormat,
      scale: sheetScale,
      fit_candidates: [5, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05],
      show_hidden: showHidden,
      show_centers: showCenters,
      show_hatch: showHatch,
      show_dimensions: showDimensions,
      render_profile: renderProfile,
      hidden_by_view: hiddenByView,
      section_replacements: replacements,
      metadata,
    };
  }, [
    addedSection,
    hiddenByView,
    metadata,
    renderProfile,
    replaceSourceWithSection,
    selectedViews,
    sheetFormat,
    sheetScale,
    showCenters,
    showDimensions,
    showHatch,
    showHidden,
  ]);

  const sheetOptionsKey = useMemo(
    () => `${exactJobId ?? ''}::${JSON.stringify(sheetOptions)}`,
    [exactJobId, sheetOptions]
  );

  // Refresh sheet SVG whenever exactJobId or sheetOptions change (NEVER modifies sheetZoom!)
  useEffect(() => {
    if (!exactJobId || !result?.views) return;
    let active = true;
    generateSheet(exactJobId, sheetOptions)
      .then((res) => {
        if (!active) return;
        setLiveSheetSvg(res.svg);
        setLiveSheetScale(res.scale);
        setLiveSheetSyncedKey(sheetOptionsKey);
        setExportError(null);
      })
      .catch((err) => {
        if (active) {
          setLiveSheetSyncedKey('');
          setExportError(formatExportErrorMessage(err instanceof Error ? err.message : String(err)));
        }
      });
    return () => {
      active = false;
    };
  }, [exactJobId, result?.views, sheetOptions, sheetOptionsKey]);

  const handleExportDownload = useCallback(
    async (format: 'svg' | 'pdf', forceOverride = false) => {
      if (!exactJobId) {
        setExportError('Conferma le proiezioni esatte (FRONT) prima di esportare.');
        return;
      }
      setExportSuccess(null);
      setExportError(null);

      const gateBlocked = Boolean(
        result?.dimension_quality?.autoExportBlocked || result?.acceptance_report?.exportBlocked
      );
      if (gateBlocked && !forceOverride) {
        const blockerScore =
          result?.acceptance_report?.overallScore ?? result?.dimension_quality?.score ?? 0;
        setExportError(
          `Esportazione automatica bloccata: punteggio qualità ${blockerScore.toFixed(1)}/100 (< 85). Verifica i dettagli qualità o forza l'esportazione.`
        );
        return;
      }

      // Synchronous SVG download when current liveSheetSvg is already in sync (preserves iframe user gesture!)
      if (
        format === 'svg' &&
        liveSheetSvg &&
        liveSheetSyncedKey === sheetOptionsKey &&
        (!gateBlocked || forceOverride)
      ) {
        try {
          const rawName = cadPayload?.filename || activeSampleId || 'OrthoLearn';
          const stem = rawName.replace(/\.(step|stp)$/i, '').replace(/[^\w.-]+/g, '_').slice(0, 100) || 'OrthoLearn';
          const filename = `${stem}.svg`;
          const blob = new Blob([liveSheetSvg], { type: 'image/svg+xml;charset=utf-8' });
          const { objectUrl } = triggerBlobDownload(blob, filename);
          updateReadyExport({ format: 'svg', url: objectUrl, filename, svgText: liveSheetSvg });
          setExportSuccess(`Esportato ${filename}`);
          return;
        } catch {
          // Fall through to authorized server export fallback
        }
      }

      setIsExporting(true);
      try {
        const artifact = await requestExportArtifact(exactJobId, format, {
          ...sheetOptions,
          artifacts: [format],
          auto_export: !forceOverride,
          force_export: forceOverride,
        });
        const blob = await fetchAuthorizedExportBlob(artifact.url);
        const { objectUrl } = triggerBlobDownload(blob, artifact.filename);
        const svgText = format === 'svg' ? await blob.text() : undefined;
        updateReadyExport({ format, url: objectUrl, filename: artifact.filename, svgText });
        setExportSuccess(`Esportato ${artifact.filename}`);
      } catch (err) {
        setExportError(formatExportErrorMessage(err instanceof Error ? err.message : String(err)));
      } finally {
        setIsExporting(false);
      }
    },
    [
      activeSampleId,
      cadPayload?.filename,
      exactJobId,
      liveSheetSvg,
      liveSheetSyncedKey,
      result?.acceptance_report,
      result?.dimension_quality,
      sheetOptions,
      sheetOptionsKey,
      updateReadyExport,
    ]
  );

  const handleCopyExportSvg = useCallback(async () => {
    if (!readyExport?.svgText) return;
    try {
      await navigator.clipboard.writeText(readyExport.svgText);
      setSvgCopied(true);
      setTimeout(() => setSvgCopied(false), 2000);
    } catch {
      setExportError('Impossibile copiare automaticamente negli appunti.');
    }
  }, [readyExport?.svgText]);

  const handleLocalFileUpload = useCallback(
    (file: File | undefined) => {
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async () => {
        const buf = reader.result as ArrayBuffer;
        const bytes = new Uint8Array(buf);
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
          binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
        }
        const b64 = btoa(binary);
        setImportOpen(false);
        await loadModel(
          { format: 'STEP', filename: file.name, data_base64: b64 },
          null,
          file.name.replace(/\.(step|stp)$/i, '')
        );
      };
      reader.readAsArrayBuffer(file);
    },
    [loadModel]
  );

  const toggleViewSelection = (v: string) => {
    if (addedSection && replaceSourceWithSection) {
      if (v === addedSection.label) {
        setReplaceSourceWithSection(false);
        setSelectedViews((prev) => {
          const next = prev.filter((x) => x !== addedSection.label);
          return next.length > 0 ? next : [addedSection.view];
        });
        return;
      }
      if (v === addedSection.view) {
        setReplaceSourceWithSection(false);
        setSelectedViews((prev) => {
          const withView = prev.includes(v) ? prev : [...prev, v];
          return withView.includes(addedSection.label) ? withView : [...withView, addedSection.label];
        });
        return;
      }
    }
    setSelectedViews((prev) => {
      if (prev.includes(v)) {
        if (prev.length === 1) return prev;
        return prev.filter((x) => x !== v);
      }
      return [...prev, v];
    });
  };

  const boundsExtents = useMemo(() => {
    if (!result?.bounds) return { x: '—', y: '—', z: '—' };
    const b = result.bounds;
    return {
      x: `${(b[3] - b[0]).toFixed(2)} mm`,
      y: `${(b[4] - b[1]).toFixed(2)} mm`,
      z: `${(b[5] - b[2]).toFixed(2)} mm`,
    };
  }, [result?.bounds]);

  const projectionReady = Boolean(exactJobId && result?.views && result.views.length >= 6);
  const availableViewNames = useMemo(() => {
    const names = [...ALL_VIEW_ORDER] as string[];
    if (addedSection && !names.includes(addedSection.label)) {
      names.push(addedSection.label);
    }
    return names;
  }, [addedSection]);

  const activeCandidate = candidates[activeCandidateIdx] ?? null;

  const triggerCameraPreset = (preset: CameraPreset) => {
    setActiveCameraPreset(preset);
    setCameraPresetSignal((prev) => ({ preset, seq: (prev?.seq ?? 0) + 1 }));
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#f8fafc] text-slate-900">
      {/* Top Navigation Header */}
      <header className="z-30 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2 shadow-2xs">
        <div className="flex items-center gap-2.5">
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-md bg-[#0f172a] text-white">
              <Cuboid className="h-4 w-4 text-sky-400" />
            </div>
            <span className="text-sm font-bold tracking-tight text-slate-900">OrthoLearn</span>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setImportOpen((o) => !o)}
              className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100"
            >
              <span className="text-[11px] font-semibold text-slate-400">PART:</span>
              <span className="max-w-[160px] truncate font-semibold text-slate-800">
                {activeSampleId || 'Seleziona modello'}
              </span>
              {cadPayload && <span className="hidden text-slate-400 sm:inline">({cadPayload.filename})</span>}
              <ChevronDown className="h-3.5 w-3.5 text-slate-400" />
            </button>

            <button
              type="button"
              title="Importa file STEP"
              onClick={() => setImportOpen(true)}
              className="flex items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-700 hover:bg-sky-100"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Importa</span>
            </button>
          </div>
        </div>

        {/* Mode Switcher Tabs */}
        <nav className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          {(
            [
              ['model3d', '3D Model', Box],
              ['box', 'Projection Cube', Layers],
              ['sheet', 'Drawing sheet', FileSpreadsheet],
              ['export', 'Export Projection', Download],
            ] as const
          ).map(([id, label, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setMode(id)}
              className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                mode === id
                  ? 'bg-white text-slate-900 shadow-2xs ring-1 ring-slate-200/80'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span>{label}</span>
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setBenchmarkOpen(true)}
            className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <FlaskConical className="h-3.5 w-3.5 text-sky-600" />
            <span>Benchmark ISO</span>
          </button>
          <button
            type="button"
            title="Ripristina orientamento camera"
            onClick={() => setResetSignal((s) => s + 1)}
            className="rounded-md border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-50 hover:text-slate-900"
          >
            <RotateCcw className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setManualOpen(true)}
            className="flex items-center gap-1.5 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <BookOpen className="h-3.5 w-3.5" />
            <span>Manuale</span>
          </button>
        </div>
      </header>

      {/* Main Workspace */}
      <main className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {mode === 'model3d' || mode === 'box' ? (
          <div className="relative h-full w-full flex-1 bg-[#e6edf5]">
            {/* Full-Bleed WebGL Canvas */}
            <CadViewport
              mode={mode}
              modelId={result?.model_id ?? null}
              mesh={result?.mesh ?? null}
              sectionMesh={sectionMesh ?? null}
              showSectionMesh={showSectionMesh}
              box={result?.box ?? null}
              faceProjections={result?.face_projections ?? null}
              boxProgress={boxProgress}
              boxFaceOpacity={boxFaceOpacity}
              showProjectionRays={showProjectionRays}
              projectionReady={projectionReady}
              showGrid={showGrid}
              showAxes={showAxes}
              showDimensions={show3dDimensions}
              showPlanes={showPlanes}
              showObject={showObject}
              showSectionPlane={showSectionPlane}
              sectionViewKind={sectionViewKind}
              sectionOffsetMm={sectionOffsetMm}
              cameraMode={cameraMode}
              cameraPresetSignal={cameraPresetSignal}
              resetSignal={resetSignal}
              onPickPlanarFace={mode === 'model3d' ? handlePickPlanarFace : undefined}
            />

            {/* Floating Top-Left: Clean Scene Visibility Strip */}
            <div className="pointer-events-none absolute top-3 left-3 z-20 flex flex-col items-start gap-2">
              <div className="pointer-events-auto flex flex-wrap items-center gap-3 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs shadow-xs">
                {[
                  ['Griglia', showGrid, setShowGrid],
                  ['Assi', showAxes, setShowAxes],
                  ...(mode === 'model3d' ? [['Quote 3D', show3dDimensions, setShow3dDimensions] as const] : []),
                  ['Piani', showPlanes, setShowPlanes],
                  ['Oggetto', showObject, setShowObject],
                ].map(([label, val, setter]) => (
                  <label
                    key={label as string}
                    className="flex cursor-pointer items-center gap-1.5 whitespace-nowrap font-medium text-slate-700"
                  >
                    <input
                      type="checkbox"
                      checked={val as boolean}
                      onChange={(e) => (setter as (v: boolean) => void)(e.target.checked)}
                      className="h-3.5 w-3.5 rounded border-slate-300 accent-[#0284c7]"
                    />
                    <span>{label as string}</span>
                  </label>
                ))}
              </div>
            </div>

            {/* Floating Top-Right: Clean Camera Preset Buttons + Projection Toggle + Panel Trigger */}
            <div className="pointer-events-none absolute top-3 right-3 z-20 flex flex-wrap items-center justify-end gap-2">
              <div className="pointer-events-auto flex items-center gap-1.5">
                {CAMERA_PRESETS.map((p) => {
                  const isActive = activeCameraPreset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => triggerCameraPreset(p.id)}
                      className={`whitespace-nowrap rounded-lg border px-3 py-1.5 text-xs font-semibold tracking-wide shadow-xs transition-colors ${
                        isActive
                          ? 'border-sky-500 bg-sky-50 text-sky-700'
                          : 'border-slate-200/90 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900'
                      }`}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              <div className="pointer-events-auto flex items-center rounded-lg border border-slate-200/90 bg-white p-0.5 text-xs shadow-xs">
                <button
                  type="button"
                  onClick={() => setCameraMode('perspective')}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                    cameraMode === 'perspective' ? 'bg-[#0284c7] text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Prosp.
                </button>
                <button
                  type="button"
                  onClick={() => setCameraMode('orthographic')}
                  className={`whitespace-nowrap rounded-md px-2.5 py-1 font-medium transition-colors ${
                    cameraMode === 'orthographic' ? 'bg-[#0284c7] text-white' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Orto.
                </button>
              </div>

              {mode === 'model3d' ? (
                <button
                  type="button"
                  title={modelInspectorOpen ? 'Chiudi proprietà modello' : 'Apri proprietà modello'}
                  onClick={() => setModelInspectorOpen((o) => !o)}
                  className={`pointer-events-auto flex items-center gap-1.5 whitespace-nowrap rounded-lg border px-2.5 py-1.5 text-xs font-semibold shadow-xs transition-colors ${
                    modelInspectorOpen
                      ? 'border-sky-500 bg-sky-50 text-sky-700'
                      : 'border-slate-200/90 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>Proprietà</span>
                </button>
              ) : (
                <button
                  type="button"
                  title={boxInspectorOpen ? 'Comprimi pannello' : 'Espandi pannello'}
                  onClick={() => setBoxInspectorOpen((o) => !o)}
                  className="pointer-events-auto rounded-lg border border-slate-200/90 bg-white p-1.5 text-slate-600 shadow-xs hover:bg-slate-50 hover:text-slate-900"
                >
                  {boxInspectorOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
                </button>
              )}
            </div>

            {/* Busy / Error HUD Notice */}
            {(isBusy || errorMsg) && (
              <div className="pointer-events-auto absolute top-3 left-1/2 z-30 flex -translate-x-1/2 items-center gap-2 rounded-lg border border-sky-200 bg-white px-3 py-1.5 text-xs shadow-sm">
                {isBusy && (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-600" />
                    <span className="font-semibold text-slate-800">{progressMsg || 'Elaborazione...'}</span>
                    <button
                      type="button"
                      onClick={handleCancelJob}
                      className="ml-1 rounded border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-100"
                    >
                      Annulla
                    </button>
                  </>
                )}
                {!isBusy && errorMsg && (
                  <>
                    <span className="font-medium text-rose-700">{errorMsg}</span>
                    <button
                      type="button"
                      onClick={() => setErrorMsg(null)}
                      className="text-slate-400 hover:text-slate-600"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </>
                )}
              </div>
            )}

            {/* 3D MODEL MODE OVERLAYS */}
            {mode === 'model3d' && (
              <>
                {/* Floating Left: Compact Collapsible Intelligent FRONT Proposal Card */}
                <div className="pointer-events-auto absolute top-14 left-3 z-20">
                  {frontProposalOpen ? (
                    <div className="w-[276px] rounded-xl border border-slate-200/90 bg-white p-3 shadow-sm">
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5">
                          <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                          <span className="text-xs font-bold text-slate-900">FRONT · Vista Proposta</span>
                        </div>
                        <div className="flex items-center gap-1">
                          {customFacePicked ? (
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 ring-1 ring-amber-200">
                              3D
                            </span>
                          ) : activeCandidate ? (
                            <span
                              className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ring-1 ${
                                activeCandidate.isCanonical
                                  ? 'bg-sky-50 text-sky-700 ring-sky-200'
                                  : 'bg-indigo-50 text-indigo-700 ring-indigo-200'
                              }`}
                            >
                              {activeCandidateIdx + 1}/{candidates.length}
                            </span>
                          ) : null}
                          <button
                            type="button"
                            title="Riduci pannello FRONT"
                            onClick={() => setFrontProposalOpen(false)}
                            className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>

                      <FrontPreviewPanel view={previewView} compact />

                      {previewView && (
                        <div className="mt-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wide uppercase">
                          <span
                            className={
                              previewView.quality === 'preview' || previewView.quality_report?.mode === 'FALLBACK'
                                ? 'text-amber-600'
                                : 'text-emerald-600'
                            }
                          >
                            {previewView.quality === 'preview'
                              ? 'PREVIEW · MESH'
                              : previewView.quality_report?.mode === 'FALLBACK'
                                ? 'FALLBACK · MESH'
                                : `ESATTA · ${previewView.quality_report?.backend ?? result?.effective_backend ?? 'OCCT'}`}
                          </span>
                          {(previewView.validation_status ?? result?.validation_status) &&
                            (previewView.validation_status ?? result?.validation_status) !== 'NOT_RUN' && (
                              <span
                                className={
                                  (previewView.validation_status ?? result?.validation_status) === 'PASS'
                                    ? 'text-emerald-700'
                                    : 'text-amber-700'
                                }
                              >
                                {previewView.validation_status ?? result?.validation_status}
                              </span>
                            )}
                        </div>
                      )}

                      <div className="mt-2 min-h-[32px]">
                        <div className="text-xs font-semibold text-slate-800">
                          {customFacePicked
                            ? 'Faccia piana selezionata sul modello'
                            : activeCandidate?.label ?? 'Analisi geometrica in corso...'}
                        </div>
                        <div className="mt-0.5 text-[11px] leading-snug text-slate-500">
                          {customFacePicked
                            ? 'Orientamento impostato dalla normale cliccata in 3D.'
                            : activeCandidate?.rationale ?? 'Valutazione di simmetrie, fori e profili.'}
                        </div>
                      </div>

                      {candidates.length > 0 && (
                        <div className="mt-2 flex items-center justify-between gap-1 rounded-lg border border-slate-200 bg-slate-50 p-1">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSelectCandidate(activeCandidateIdx - 1)}
                            className="flex shrink-0 items-center gap-0.5 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            <span>Precedente</span>
                          </button>

                          <div className="flex min-w-0 flex-1 items-center justify-center gap-1 overflow-hidden px-1">
                            {candidates.map((c, idx) => (
                              <button
                                key={c.id}
                                type="button"
                                title={`${idx + 1}. ${c.label}`}
                                onClick={() => handleSelectCandidate(idx)}
                                className={`h-2 shrink-0 rounded-full transition-all ${
                                  !customFacePicked && idx === activeCandidateIdx
                                    ? 'w-3.5 bg-[#0284c7]'
                                    : c.isCanonical
                                      ? 'w-2 bg-slate-300 hover:bg-slate-400'
                                      : 'w-2 bg-indigo-300 hover:bg-indigo-400'
                                }`}
                              />
                            ))}
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleSelectCandidate(activeCandidateIdx + 1)}
                            className="flex shrink-0 items-center gap-0.5 rounded-md bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 ring-1 ring-slate-200 hover:bg-slate-100 disabled:opacity-50"
                          >
                            <span>Successiva</span>
                            <ChevronRight className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        disabled={!cadPayload || isBusy}
                        onClick={handleConfirmProject}
                        className="mt-2 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0f172a] px-3 py-2 text-xs font-semibold text-white shadow-xs hover:bg-slate-800 disabled:opacity-50"
                      >
                        {projectionReady && <Check className="h-3.5 w-3.5 text-emerald-400" />}
                        <span>Conferma FRONT e genera proiezioni</span>
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setFrontProposalOpen(true)}
                      className="flex items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-xs hover:bg-slate-50"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-sky-600" />
                      <span>Vista FRONT</span>
                      <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                    </button>
                  )}
                </div>

                {/* Collapsible Right Drawer: "Proprietà Modello 3D" (opens cleanly under top-right presets) */}
                {modelInspectorOpen && (
                  <div className="pointer-events-auto absolute top-14 right-3 z-20 w-72 rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
                    <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                      <div className="flex items-center gap-2">
                        <SlidersHorizontal className="h-4 w-4 text-sky-600" />
                        <h2 className="text-xs font-bold text-slate-900">Proprietà Modello 3D</h2>
                      </div>
                      <button
                        type="button"
                        onClick={() => setModelInspectorOpen(false)}
                        className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>

                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        <span>Dimensioni Inviluppo</span>
                        <span>TeachingFrame</span>
                      </div>
                      <div className="space-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 text-xs">
                        <div className="flex items-center justify-between">
                          <span className="text-slate-600">Estensione X:</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {boundsExtents.x}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-600">Estensione Y:</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {boundsExtents.y}
                          </span>
                        </div>
                        <div className="flex items-center justify-between">
                          <span className="text-slate-600">Estensione Z:</span>
                          <span className="font-mono font-semibold text-slate-900 tabular-nums">
                            {boundsExtents.z}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        <span>Piano di Sezione</span>
                        <span>Anteprima</span>
                      </div>
                      <label className="flex cursor-pointer items-center justify-between rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-800 hover:bg-slate-50">
                        <span>Anteprima piano di taglio</span>
                        <input
                          type="checkbox"
                          checked={showSectionPlane}
                          onChange={(e) => setShowSectionPlane(e.target.checked)}
                          className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                        />
                      </label>
                    </div>
                  </div>
                )}

                {/* Bottom-Left Navigation Hint (matches clean CAD viewport aesthetic) */}
                <div className="pointer-events-none absolute bottom-3 left-3 z-20 hidden rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 shadow-xs lg:block">
                  Trascina per ruotare · rotella/pinch per zoom · tasto destro o due dita per pan
                </div>

                {/* Bottom-Right Live Section Explorer Dock */}
                <SectionExplorerDock
                  open={sectionExplorerOpen}
                  onToggleOpen={() =>
                    setSectionExplorerOpen((o) => {
                      const next = !o;
                      if (next) setShowSectionPlane(true);
                      return next;
                    })
                  }
                  disabled={!cadPayload || isBusy}
                  bounds={result?.bounds}
                  viewKind={sectionViewKind}
                  onChangeViewKind={setSectionViewKind}
                  sectionMode={sectionMode}
                  onChangeSectionMode={setSectionMode}
                  offsetMm={sectionOffsetMm}
                  onChangeOffsetMm={setSectionOffsetMm}
                  stepOffsetMm={sectionStepOffsetMm}
                  onChangeStepOffsetMm={setSectionStepOffsetMm}
                  angleDeg={sectionAngleDeg}
                  onChangeAngleDeg={setSectionAngleDeg}
                  showSectionPlane={showSectionPlane}
                  onChangeShowSectionPlane={setShowSectionPlane}
                  liveSync={sectionLiveSync}
                  onChangeLiveSync={setSectionLiveSync}
                  sectionMesh={sectionMesh ?? null}
                  showSectionMesh={showSectionMesh}
                  onToggleShowSectionMesh={() => setShowSectionMesh((s) => !s)}
                  sectionPreview={sectionPreview}
                  onGenerateSection={handleGenerateSection3D}
                  onAddSection2D={handleAddSection2D}
                />
              </>
            )}

            {/* PROJECTION CUBE MODE OVERLAYS */}
            {mode === 'box' && (
              <>
                {/* Bottom-Left Axis Legend + Navigation Hint */}
                <div className="pointer-events-none absolute bottom-3 left-3 z-20 flex flex-wrap items-center gap-2">
                  <div className="pointer-events-auto flex items-center gap-3 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[11px] font-semibold text-slate-600 shadow-xs">
                    <span className="tracking-wider uppercase">Terna Assi:</span>
                    <span className="flex items-center gap-1 text-slate-800">
                      <span className="inline-block h-0.5 w-2.5 bg-red-600" /> X
                    </span>
                    <span className="flex items-center gap-1 text-slate-800">
                      <span className="inline-block h-0.5 w-2.5 bg-green-600" /> Y
                    </span>
                    <span className="flex items-center gap-1 text-slate-800">
                      <span className="inline-block h-0.5 w-2.5 bg-blue-600" /> Z
                    </span>
                  </div>
                  <div className="hidden rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 text-[11px] font-medium text-slate-600 shadow-xs xl:block">
                    Trascina per ruotare · rotella/pinch per zoom · tasto destro o due dita per pan
                  </div>
                </div>

                {/* Collapsible Projection Cube Inspector below Top-Right camera bar */}
                {boxInspectorOpen && (
                  <div className="pointer-events-auto absolute top-14 right-3 z-20 w-72 rounded-xl border border-slate-200/90 bg-white p-3.5 shadow-sm">
                    <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                      <SlidersHorizontal className="h-4 w-4 text-sky-600" />
                      <h2 className="text-xs font-bold text-slate-900">Projection Cube</h2>
                    </div>

                      {!projectionReady && (
                        <div className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-800">
                          Genera le proiezioni esatte per proiettare le viste sulle 6 facce.
                          <button
                            type="button"
                            disabled={!cadPayload || isBusy}
                            onClick={handleConfirmProject}
                            className="mt-2 w-full rounded bg-amber-600 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                          >
                            Genera proiezioni esatte
                          </button>
                        </div>
                      )}

                      <div className="mt-3">
                        <div className="mb-2 flex items-center justify-between text-[10px] font-semibold tracking-wider uppercase">
                          <span className="text-slate-400">Scatola di Vetro</span>
                          <span className="text-sky-600">Primo Diedro</span>
                        </div>

                        <div className="space-y-3 rounded-lg border border-slate-200 bg-slate-50/60 p-2.5">
                          {/* Unfold Progress */}
                          <div>
                            <div className="mb-1 flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-700">Unfold Progress:</span>
                              <span className="font-mono font-semibold text-sky-600 tabular-nums">
                                {Math.round(boxProgress * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0}
                              max={1}
                              step={0.01}
                              value={boxProgress}
                              onChange={(e) => {
                                setBoxPlaying(false);
                                setBoxProgress(Number(e.target.value));
                              }}
                              className="w-full accent-[#0284c7]"
                            />
                            <div className="mt-1.5 flex items-center gap-1">
                              {[
                                [0, '0% Chiuso'],
                                [0.5, '50%'],
                                [1, '100% Aperto'],
                              ].map(([val, lbl]) => {
                                const active = Math.abs(boxProgress - (val as number)) < 0.02;
                                return (
                                  <button
                                    key={lbl as string}
                                    type="button"
                                    onClick={() => {
                                      setBoxPlaying(false);
                                      setBoxProgress(val as number);
                                    }}
                                    className={`flex-1 whitespace-nowrap rounded border px-1.5 py-1 text-[11px] font-medium transition-colors ${
                                      active
                                        ? 'border-sky-600 bg-[#0284c7] text-white'
                                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                                    }`}
                                  >
                                    {lbl as string}
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          {/* Trasparenza Facce */}
                          <div>
                            <div className="mb-1 flex items-center justify-between text-xs">
                              <span className="font-medium text-slate-700">Trasparenza Facce:</span>
                              <span className="font-mono font-semibold text-slate-700 tabular-nums">
                                {Math.round(boxFaceOpacity * 100)}%
                              </span>
                            </div>
                            <input
                              type="range"
                              min={0.05}
                              max={0.85}
                              step={0.01}
                              value={boxFaceOpacity}
                              onChange={(e) => setBoxFaceOpacity(Number(e.target.value))}
                              className="w-full accent-slate-600"
                            />
                          </div>

                          {/* Raggi di Proiezione */}
                          <label className="flex cursor-pointer items-center justify-between text-xs font-medium text-slate-700">
                            <span>Raggi di Proiezione</span>
                            <input
                              type="checkbox"
                              checked={showProjectionRays}
                              onChange={(e) => setShowProjectionRays(e.target.checked)}
                              className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                            />
                          </label>

                          {/* Compact Animation + Hinge Controls */}
                          <div className="flex items-center justify-between gap-2 border-t border-slate-200/80 pt-2">
                            <button
                              type="button"
                              onClick={() => {
                                if (boxProgress >= 0.99) setBoxProgress(0);
                                setBoxPlaying((p) => !p);
                              }}
                              className="flex items-center gap-1.5 rounded-md bg-[#0f172a] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-slate-800"
                            >
                              {boxPlaying ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
                              <span>{boxPlaying ? 'Pausa' : 'Anima'}</span>
                            </button>

                            <div className="flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                              <span>REAR:</span>
                              {(['LEFT', 'RIGHT'] as const).map((rp) => (
                                <button
                                  key={rp}
                                  type="button"
                                  onClick={() => handleRearParentChange(rp)}
                                  className={`rounded border px-1.5 py-0.5 ${
                                    rearParent === rp
                                      ? 'border-sky-500 bg-sky-50 text-sky-700'
                                      : 'border-slate-200 bg-white text-slate-600'
                                  }`}
                                >
                                  {rp}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}
              </>
            )}
          </div>
        ) : (
          /* DRAWING SHEET & EXPORT WORKSPACE (matches image_2e1317cb.png & image_9fb71269.png) */
          <div className="engineering-grid relative flex min-h-0 flex-1 flex-col">
            {/* Sheet Top Toolbar */}
            <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-white px-4 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="flex items-center gap-1.5 font-semibold text-slate-800">
                  <FileSpreadsheet className="h-3.5 w-3.5 text-sky-600" />
                  <span>{mode === 'export' ? 'Esportazione tavola · primo diedro' : 'Tavola tecnica · primo diedro'}</span>
                </span>
                <span className="text-slate-300">|</span>
                <span className="text-[11px] font-semibold text-slate-400 uppercase">
                  Facce da rappresentare:
                </span>
                <div className="flex flex-wrap items-center gap-1">
                  {availableViewNames.map((v) => {
                    const active = selectedViews.includes(v);
                    return (
                      <button
                        key={v}
                        type="button"
                        onClick={() => toggleViewSelection(v)}
                        className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors ${
                          active
                            ? 'bg-[#0284c7] text-white'
                            : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {active ? '✓ ' : ''}
                        {CHIP_LABELS[v] ?? v}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex items-center gap-1.5 text-xs">
                <button
                  type="button"
                  onClick={() => setShowHidden((h) => !h)}
                  className={`rounded-md border px-2.5 py-1 font-medium ${
                    showHidden ? 'border-slate-300 bg-white text-slate-800' : 'border-slate-200 bg-slate-100 text-slate-400'
                  }`}
                >
                  Nascoste
                </button>
                <button
                  type="button"
                  onClick={() => setShowCenters((c) => !c)}
                  className={`rounded-md border px-2.5 py-1 font-medium ${
                    showCenters ? 'border-slate-300 bg-white text-slate-800' : 'border-slate-200 bg-slate-100 text-slate-400'
                  }`}
                >
                  Assi
                </button>
                <button
                  type="button"
                  onClick={() => setShowDimensions((d) => !d)}
                  className={`rounded-md border px-2.5 py-1 font-medium ${
                    showDimensions ? 'border-slate-300 bg-white text-slate-800' : 'border-slate-200 bg-slate-100 text-slate-400'
                  }`}
                >
                  Quote
                </button>

                <div
                  role="group"
                  aria-label="Profilo tavola"
                  className="ml-0.5 flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-medium"
                >
                  <button
                    type="button"
                    onClick={() => setRenderProfile('diagnostic')}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      renderProfile === 'diagnostic'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Diagnostico
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenderProfile('technical')}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      renderProfile === 'technical'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Tecnico
                  </button>
                  <button
                    type="button"
                    onClick={() => setRenderProfile('didactic')}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      renderProfile === 'didactic'
                        ? 'bg-white text-sky-700 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    Didattico
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!projectionReady}
                  onClick={() =>
                    setExplainMode((em) => {
                      const next = !em;
                      if (!next) setSelectedExplainId(null);
                      return next;
                    })
                  }
                  className={`flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                    explainMode
                      ? 'border-sky-500 bg-sky-50 text-sky-800'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Crosshair className="h-3.5 w-3.5" />
                  <span>Explain</span>
                </button>

                {projectionReady && (
                  <QualityScorePopover
                    qualityScores={result?.quality_scores}
                    featureConsistency={result?.feature_consistency}
                    dimensionQuality={result?.dimension_quality}
                    acceptanceReport={result?.acceptance_report}
                  />
                )}

                <div className="ml-1 flex items-center gap-1 rounded-md border border-slate-200 bg-white px-1.5 py-0.5">
                  <button
                    type="button"
                    aria-label="Riduci zoom tavola"
                    onClick={() =>
                      setSheetZoom((z) => Math.max(0.5, Number((z - (z > 1.75 ? 0.5 : 0.15)).toFixed(2))))
                    }
                    className="p-0.5 text-slate-600 hover:text-slate-900"
                  >
                    <ZoomOut className="h-3.5 w-3.5" />
                  </button>
                  <span className="w-11 text-center font-mono text-[11px] font-medium text-slate-700 tabular-nums">
                    {Math.round(sheetZoom * 100)}%
                  </span>
                  <button
                    type="button"
                    aria-label="Aumenta zoom tavola"
                    onClick={() =>
                      setSheetZoom((z) => Math.min(6, Number((z + (z >= 1.75 ? 0.5 : 0.15)).toFixed(2))))
                    }
                    className="p-0.5 text-slate-600 hover:text-slate-900"
                  >
                    <ZoomIn className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Ripristina zoom 100%"
                    onClick={() => setSheetZoom(1)}
                    className="p-0.5 text-slate-600 hover:text-slate-900"
                  >
                    <Maximize2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                <div
                  role="group"
                  aria-label="Formato esportazione"
                  className="ml-1 flex items-center rounded-md border border-slate-200 bg-slate-100 p-0.5 text-[11px] font-semibold"
                >
                  <button
                    type="button"
                    onClick={() => setExportFormat('svg')}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      exportFormat === 'svg'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    SVG
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportFormat('pdf')}
                    className={`rounded px-2 py-0.5 transition-colors ${
                      exportFormat === 'pdf'
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    PDF
                  </button>
                </div>

                <button
                  type="button"
                  disabled={!projectionReady || isExporting}
                  onClick={() => handleExportDownload(exportFormat)}
                  className="ml-0.5 flex items-center gap-1.5 rounded-md bg-[#0f172a] px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                >
                  {isExporting ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
                  <span>Esporta {exportFormat.toUpperCase()}</span>
                </button>
              </div>
            </div>

            {(exportError || readyExport) && (
              <div className="z-20 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-1.5 text-xs">
                {exportError ? (
                  <div className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-md border border-rose-200 bg-rose-50 px-3 py-1.5 text-rose-800">
                    <span>{exportError}</span>
                    <div className="flex items-center gap-2">
                      {(result?.dimension_quality?.autoExportBlocked ||
                        result?.acceptance_report?.exportBlocked) && (
                        <button
                          type="button"
                          onClick={() => handleExportDownload(exportFormat, true)}
                          className="rounded border border-rose-300 bg-white px-2.5 py-0.5 text-[11px] font-semibold text-rose-800 hover:bg-rose-100"
                        >
                          Forza esportazione
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Chiudi errore esportazione"
                        onClick={() => setExportError(null)}
                        className="rounded p-0.5 text-rose-500 hover:bg-rose-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : readyExport ? (
                  <div className="flex flex-1 flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-emerald-900">
                    <div className="flex items-center gap-2">
                      <Check className="h-3.5 w-3.5 text-emerald-600" />
                      <span className="font-semibold">Esportazione pronta: {readyExport.filename}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <a
                        href={readyExport.url}
                        download={readyExport.filename}
                        className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        <Download className="h-3 w-3" />
                        <span>Scarica {readyExport.filename}</span>
                      </a>
                      {readyExport.svgText && (
                        <button
                          type="button"
                          onClick={handleCopyExportSvg}
                          className="inline-flex items-center gap-1 rounded border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                        >
                          <Copy className="h-3 w-3" />
                          <span>{svgCopied ? 'Copiato!' : 'Copia SVG'}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        aria-label="Chiudi avviso esportazione"
                        onClick={() => updateReadyExport(null)}
                        className="rounded p-0.5 text-emerald-600 hover:bg-emerald-100"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ) : null}
              </div>
            )}

            {renderProfile === 'didactic' && projectionReady && (
              <div className="z-10 flex flex-wrap items-center gap-4 border-b border-slate-200 bg-slate-50/90 px-4 py-1.5 text-[11px] font-medium text-slate-700">
                <span className="font-bold tracking-wide text-slate-500 uppercase">Legenda Didattica:</span>
                {[
                  ['#0f172a', 'Spigoli vivi'],
                  ['#0284c7', 'Silhouette'],
                  ['#dc2626', 'Linee nascoste'],
                  ['#d97706', 'Raccordi tangenti'],
                  ['#059669', 'Assi e centri'],
                  ['#7c3aed', 'Sezioni e campiture'],
                ].map(([hex, label]) => (
                  <span key={label} className="flex items-center gap-1.5">
                    <span className="inline-block h-1 w-4 rounded-xs" style={{ backgroundColor: hex }} />
                    <span>{label}</span>
                  </span>
                ))}
              </div>
            )}

            {/* Sheet Preview Area (Side-by-side with floating right inspector so Sheet & Cartiglio stay 100% unobstructed) */}
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <div className="relative min-h-0 min-w-0 flex-1 overflow-auto">
                {!projectionReady ? (
                  <div className="flex h-full items-start justify-center p-10">
                    <div className="mt-6 flex flex-col items-center gap-3 rounded-xl border border-slate-200 bg-white px-8 py-6 text-center shadow-sm">
                      <p className="text-sm text-slate-600">
                        Scegli il riferimento nella vista 3D e conferma FRONT per generare le proiezioni esatte.
                      </p>
                      <button
                        type="button"
                        disabled={!cadPayload || isBusy}
                        onClick={handleConfirmProject}
                        className="rounded-lg bg-[#0f172a] px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                      >
                        Conferma FRONT e genera proiezioni
                      </button>
                    </div>
                  </div>
                ) : (
                  <SheetPreview
                    svg={liveSheetSvg}
                    zoom={sheetZoom}
                    explainMode={explainMode}
                    selectedExplainId={selectedExplainId}
                    onSelectCurve={(id) => setSelectedExplainId(id)}
                  />
                )}
              </div>

              {explainMode &&
                selectedExplainId &&
                (result?.explain_map?.[selectedExplainId] || result?.dimension_explain_map?.[selectedExplainId]) && (
                  <ExplainInspectorCard
                    record={result?.explain_map?.[selectedExplainId] ?? null}
                    dimensionRecord={result?.dimension_explain_map?.[selectedExplainId] ?? null}
                    onClose={() => setSelectedExplainId(null)}
                  />
                )}

              {/* Floating Right Inspector: Tavola di Disegno / Esportazione */}
              <div className="pointer-events-none z-20 flex shrink-0 items-start gap-2 p-3 pl-0">
                {sheetInspectorOpen && (
                  <div className="pointer-events-auto max-h-full w-80 overflow-y-auto rounded-xl border border-slate-200 bg-white p-3.5 shadow-md">
                    <div className="flex items-center gap-2 border-b border-slate-100 pb-2.5">
                      <SlidersHorizontal className="h-4 w-4 text-sky-600" />
                      <h2 className="text-xs font-bold text-slate-900">
                        {mode === 'export' ? 'Esporta Proiezioni Ortogonali' : 'Tavola di Disegno'}
                      </h2>
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setExportFormat('svg')}
                        className={`rounded-lg border p-2 text-left transition-colors ${
                          exportFormat === 'svg'
                            ? 'border-sky-500 bg-sky-50/70 ring-1 ring-sky-500'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                          <FileCode className="h-3.5 w-3.5 text-sky-600" />
                          <span>Vettoriale SVG</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-500">Per CAD / Vector</div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setExportFormat('pdf')}
                        className={`rounded-lg border p-2 text-left transition-colors ${
                          exportFormat === 'pdf'
                            ? 'border-sky-500 bg-sky-50/70 ring-1 ring-sky-500'
                            : 'border-slate-200 bg-white hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-1.5 text-xs font-bold text-slate-900">
                          <FileText className="h-3.5 w-3.5 text-sky-600" />
                          <span>Stampa PDF</span>
                        </div>
                        <div className="mt-0.5 text-[10px] text-slate-500">Tavola {sheetFormat}</div>
                      </button>
                    </div>

                    {/* FACCE RAPPRESENTATE */}
                    <div className="mt-3">
                      <div className="mb-1.5 flex items-center justify-between text-[10px] font-semibold tracking-wider uppercase">
                        <span className="text-slate-400">Facce Rappresentate</span>
                        <span className="text-sky-600">Primo Diedro</span>
                      </div>
                      <div className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                        {availableViewNames.map((v) => (
                          <label
                            key={v}
                            className="flex cursor-pointer items-center justify-between gap-2 text-slate-700"
                          >
                            <span>{v === 'A-A' ? 'Sezione A-A' : VIEW_LABELS[v] ?? v}</span>
                            <input
                              type="checkbox"
                              checked={selectedViews.includes(v)}
                              onChange={() => toggleViewSelection(v)}
                              className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                            />
                          </label>
                        ))}
                      </div>
                    </div>

                    {addedSection && (
                      <label className="mt-2.5 flex cursor-pointer items-center justify-between rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 text-xs font-medium text-sky-900">
                        <span>Sostituisci {addedSection.view} con {addedSection.label}</span>
                        <input
                          type="checkbox"
                          checked={replaceSourceWithSection}
                          onChange={(e) => setReplaceSourceWithSection(e.target.checked)}
                          className="h-4 w-4 rounded border-sky-300 accent-[#0284c7]"
                        />
                      </label>
                    )}

                    {/* Scala & Formato */}
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        <label className="flex items-center gap-1.5 text-slate-600">
                          <span>Scala</span>
                          <select
                            aria-label="Scala tavola"
                            value={String(sheetScale)}
                            onChange={(e) =>
                              setSheetScale(e.target.value === 'fit' ? 'fit' : Number(e.target.value))
                            }
                            className="rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-xs font-medium text-slate-800"
                          >
                            <option value="fit">Adatta al foglio</option>
                            <option value="5">5:1</option>
                            <option value="2">2:1</option>
                            <option value="1">1:1</option>
                            <option value="0.5">1:2</option>
                            <option value="0.25">1:4</option>
                            <option value="0.2">1:5</option>
                            <option value="0.1">1:10</option>
                            <option value="0.05">1:20</option>
                          </select>
                        </label>

                        <label className="flex items-center gap-1.5 text-slate-600">
                          <span>Formato</span>
                          <select
                            aria-label="Formato foglio"
                            value={sheetFormat}
                            onChange={(e) => setSheetFormat(e.target.value as 'A3' | 'A4')}
                            className="rounded border border-slate-200 bg-slate-50 px-1.5 py-1 text-xs font-medium text-slate-800"
                          >
                            <option value="A3">A3</option>
                            <option value="A4">A4</option>
                          </select>
                        </label>
                      </div>

                      <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                        <span>
                          Scala effettiva:{' '}
                          <strong className="font-mono text-slate-900 tabular-nums">
                            {formatScaleRatio(liveSheetScale)}
                          </strong>
                        </span>
                        <span className="text-[10px] text-slate-400">Layout adattivo</span>
                      </div>
                    </div>

                    {/* Cartiglio Accordion (matches image_9fb71269.png) */}
                    <div className="mt-2.5 rounded-lg border border-slate-200 bg-white">
                      <button
                        type="button"
                        onClick={() => setCartiglioOpen((o) => !o)}
                        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <span className="text-[10px] text-slate-500">{cartiglioOpen ? '▼' : '▶'}</span>
                        <span>Cartiglio</span>
                      </button>

                      {cartiglioOpen && (
                        <div className="space-y-2 border-t border-slate-100 p-2.5 text-xs">
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Titolo</label>
                            <input
                              type="text"
                              maxLength={80}
                              value={metadata.title}
                              onChange={(e) => setMetadata((m) => ({ ...m, title: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Numero disegno</label>
                            <input
                              type="text"
                              maxLength={45}
                              value={metadata.drawingNumber}
                              onChange={(e) => setMetadata((m) => ({ ...m, drawingNumber: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Studente</label>
                            <input
                              type="text"
                              maxLength={60}
                              value={metadata.studentName}
                              onChange={(e) => setMetadata((m) => ({ ...m, studentName: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Istituto</label>
                            <input
                              type="text"
                              maxLength={80}
                              value={metadata.institution}
                              onChange={(e) => setMetadata((m) => ({ ...m, institution: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Data</label>
                            <input
                              type="date"
                              value={metadata.date}
                              onChange={(e) => setMetadata((m) => ({ ...m, date: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] font-medium text-slate-500">Stato</label>
                            <input
                              type="text"
                              maxLength={20}
                              value={metadata.status}
                              onChange={(e) => setMetadata((m) => ({ ...m, status: e.target.value }))}
                              className="mt-0.5 w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs"
                            />
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Linee nascoste per vista Accordion (matches image_9fb71269.png) */}
                    <div className="mt-2.5 rounded-lg border border-slate-200 bg-white">
                      <button
                        type="button"
                        onClick={() => setHiddenPerViewOpen((o) => !o)}
                        className="flex w-full items-center gap-1.5 px-2.5 py-2 text-left text-xs font-semibold text-slate-800 hover:bg-slate-50"
                      >
                        <span className="text-[10px] text-slate-500">{hiddenPerViewOpen ? '▼' : '▶'}</span>
                        <span>Linee nascoste per vista</span>
                      </button>

                      {hiddenPerViewOpen && (
                        <div className="space-y-1.5 border-t border-slate-100 p-2.5 text-xs">
                          {availableViewNames.map((v) => {
                            const hiddenOn = hiddenByView[v] ?? showHidden;
                            return (
                              <label
                                key={v}
                                className="flex cursor-pointer items-center justify-between gap-2 text-slate-700"
                              >
                                <span>{v === 'A-A' ? 'Sezione A-A' : VIEW_LABELS[v] ?? v}</span>
                                <input
                                  type="checkbox"
                                  checked={hiddenOn}
                                  onChange={(e) =>
                                    setHiddenByView((prev) => ({ ...prev, [v]: e.target.checked }))
                                  }
                                  className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                                />
                              </label>
                            );
                          })}
                        </div>
                      )}
                    </div>

                    {/* STANDARD LINEE */}
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-2.5 text-xs">
                      <div className="mb-1.5 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Standard Linee STANDARD_V1:
                      </div>
                      <div className="space-y-1.5">
                        <label className="flex cursor-pointer items-center justify-between text-slate-700">
                          <span>Spigoli Nascosti (Tratteggio)</span>
                          <input
                            type="checkbox"
                            checked={showHidden}
                            onChange={(e) => setShowHidden(e.target.checked)}
                            className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                          />
                        </label>
                        <label className="flex cursor-pointer items-center justify-between text-slate-700">
                          <span>Assi di Simmetria (Misti)</span>
                          <input
                            type="checkbox"
                            checked={showCenters}
                            onChange={(e) => setShowCenters(e.target.checked)}
                            className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                          />
                        </label>
                        <label className="flex cursor-pointer items-center justify-between text-slate-700">
                          <span>Quotatura automatica ISO 129 (mm)</span>
                          <input
                            type="checkbox"
                            checked={showDimensions}
                            onChange={(e) => setShowDimensions(e.target.checked)}
                            className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                          />
                        </label>
                        {addedSection && (
                          <label className="flex cursor-pointer items-center justify-between text-slate-700">
                            <span>Tratteggio Sezione 45°</span>
                            <input
                              type="checkbox"
                              checked={showHatch}
                              onChange={(e) => setShowHatch(e.target.checked)}
                              className="h-4 w-4 rounded border-slate-300 accent-[#0284c7]"
                            />
                          </label>
                        )}
                      </div>
                    </div>

                    {exportError && (
                      <div className="mt-2.5 rounded-lg border border-rose-200 bg-rose-50 p-2 text-[11px] text-rose-700">
                        {exportError}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={!projectionReady || isExporting}
                      onClick={() => handleExportDownload(exportFormat)}
                      className="mt-3 flex w-full items-center justify-center gap-1.5 rounded-lg bg-[#0f172a] px-3 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
                    >
                      {isExporting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-sky-400" />
                      ) : (
                        <Check className="h-3.5 w-3.5 text-emerald-400" />
                      )}
                      <span>{exportSuccess ?? `Esporta ${exportFormat.toUpperCase()}`}</span>
                    </button>
                  </div>
                )}

                <button
                  type="button"
                  title={sheetInspectorOpen ? 'Comprimi pannello' : 'Espandi pannello'}
                  onClick={() => setSheetInspectorOpen((o) => !o)}
                  className="rounded-lg border border-slate-200 bg-white p-2 text-slate-600 shadow-sm hover:bg-slate-50 hover:text-slate-900"
                >
                  {sheetInspectorOpen ? <PanelRightClose className="h-4 w-4" /> : <PanelRightOpen className="h-4 w-4" />}
                </button>
              </div>
            </div>
          </div>
        )}
      </main>

      {/* Import STEP / Sample Modal */}
      {importOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h3 className="text-sm font-bold text-slate-900">Importa Modello STEP</h3>
              <button
                type="button"
                onClick={() => setImportOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 p-4">
              <div>
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                  Dataset Didattico (9 Modelli STEP)
                </div>
                <div className="grid max-h-64 grid-cols-1 gap-1.5 overflow-y-auto sm:grid-cols-2">
                  {samples.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      onClick={() => selectSample(s)}
                      className={`flex flex-col items-start rounded-lg border px-3 py-2 text-left transition-colors ${
                        activeSampleId === s.id
                          ? 'border-sky-500 bg-sky-50'
                          : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      <span className="text-xs font-semibold text-slate-900">{s.id}</span>
                      <span className="text-[10px] text-slate-500">{s.filename}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="border-t border-slate-200 pt-3">
                <div className="mb-2 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                  Carica File STEP Locale (.step / .stp)
                </div>
                <label className="flex cursor-pointer items-center justify-center gap-2 rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 px-4 py-4 text-xs font-medium text-slate-600 hover:border-sky-400 hover:bg-sky-50/40">
                  <Upload className="h-4 w-4 text-sky-600" />
                  <span>Seleziona un file STEP dal computer</span>
                  <input
                    type="file"
                    accept=".step,.stp,.STEP,.STP"
                    className="hidden"
                    onChange={(e) => handleLocalFileUpload(e.target.files?.[0])}
                  />
                </label>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Manual Modal */}
      {manualOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
              <h3 className="text-sm font-bold text-slate-900">Manuale — Metodo del Primo Diedro</h3>
              <button
                type="button"
                onClick={() => setManualOpen(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-3 p-4 text-xs leading-relaxed text-slate-600">
              <p>
                <strong>1. Analisi Vista Principale (3D Model):</strong> Il motore geometrico propone in automatico le
                viste principali ordinate per chiarezza e leggibilità (incluse viste non canoniche per superfici o fori
                inclinati). Scorri le proposte con <em>Precedente / Successiva</em> oppure clicca una faccia piana sul
                modello 3D, poi premi <em>Conferma FRONT e genera proiezioni</em>.
              </p>
              <p>
                <strong>2. Cubo di Proiezione (Projection Cube):</strong> Visualizza il ribaltamento delle sei facce
                nel metodo europeo del primo diedro, regola la trasparenza delle facce vetrate e attiva i raggi di
                proiezione.
              </p>
              <p>
                <strong>3. Sezioni 3D e 2D:</strong> Applica un piano di sezione al solido con chiusura geometrica
                delle superfici tagliate e genera la sezione 2D <em>A-A</em> con tratteggio normalizzato a 45°.
              </p>
              <p>
                <strong>4. Tavola Adattiva ed Export:</strong> L&apos;impaginazione adattiva calcola automaticamente la
                disposizione ottimale e la scala normalizzata senza alterare lo zoom della vista; personalizza
                cartiglio, linee nascoste ed esporta in SVG o PDF.
              </p>
            </div>
          </div>
        </div>
      )}
      {/* Industrial Benchmark Modal (Part 7) */}
      <BenchmarkModal open={benchmarkOpen} onClose={() => setBenchmarkOpen(false)} />
    </div>
  );
}
