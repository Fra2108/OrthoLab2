import crypto from 'node:crypto';
import {
  ApiV2Error,
  VIEW_KINDS,
  type Accuracy,
  type Bounds6,
  type BoxAnimation,
  type CrossViewValidationResult,
  type EffectiveBackendKind,
  type FaceProjection,
  type FeatureRecord,
  type HealthResponse,
  type MeshData,
  type OrientationCandidate,
  type ProjectionQuality,
  type RuleDiagnosticRecord,
  type SheetExportResult,
  type SheetOptions,
  type StageSnapshot,
  type TeachingFrame,
  type ValidationStatus,
  type ViewKind,
  type WireView,
} from './types.ts';
import { canonicalViewFrame, frameKey, resolveFrame } from './frames.ts';
import { adviseOrientations } from './orientationAdvisor.ts';
import { computeTeachingBounds, triangulateInTeachingFrame, type RawMesh } from './stepLoader.ts';
import { boxAnimation, boxFromBounds, faceProjection } from './box.ts';
import { cuttingAnnotations, type SectionSpecInput } from './annotations.ts';
import {
  buildPaperScene,
  fitSheet,
  makeExportStageSnapshot,
  makeSheet,
  pdfExport,
  svgExport,
} from './export.ts';
import { deriveTolerances } from './tolerances.ts';
import { validateCrossViewConsistency } from './crossViewCheck.ts';
import type { RelevanceMode } from './relevance.ts';
import { buildCacheKey, ModelSession } from './session.ts';
import { OcctBackend, OCCT_ENGINE_VERSION } from './backend/occtBackend.ts';
import { MeshBackend } from './backend/meshBackend.ts';
import type { BackendImportResult, ProjectionBackend } from './backend/projectionBackend.ts';
import { buildSectionView, clipShapeToSectionMesh } from './section.ts';
import { classifyBrepCurve, classifyDraftEntitySemantic, inferCarrierKind } from './nextgen/semanticClassifier.ts';
import { validateFeatureConsistency } from './nextgen/featureConsistency.ts';
import { computeOverallQualityScore, computeViewQualityScore } from './nextgen/qualityScore.ts';
import { FeatureOwnershipGraph } from './nextgen/FeatureOwnershipGraph.ts';
import { runIsoDimensioningEngine } from './dimensioning/IsoDimensioningEngine.ts';
import type {
  AcceptanceReport,
  DatumSystemSpec,
  DimensionExplainRecord,
  DimensionQualityReport,
  ExtractedBrepFeature,
} from './dimensioning/types.ts';
import type {
  CurveExplainRecord,
  FeatureConsistencyReport,
  FeatureOwnershipGraphSummary,
  OverallQualityScore,
  SectionExplorerMode,
  VisibilityGraphReport,
} from './nextgen/types.ts';

export const ENGINE_VERSION = '5.0-rev3';
export const MAX_STEP_BYTES = 64 * 1024 * 1024;
export const MAX_BASE64_BYTES = 90 * 1024 * 1024;
export const MAX_STEP_FACES = 8000;

export const sharedOcctBackend = new OcctBackend();
export const sharedMeshBackend = new MeshBackend();

export async function getCadBackendHealth(): Promise<HealthResponse & { api_version: 'v2' }> {
  const occtStatus = await sharedOcctBackend.health();
  const stats = sharedOcctBackend.getStats();
  const cfg = sharedOcctBackend.getPoolConfig();
  return {
    api_version: 'v2',
    status: occtStatus,
    engine_version: ENGINE_VERSION,
    kernel: {
      active: occtStatus === 'UNAVAILABLE' ? 'MESH' : 'OCCT',
      occt: {
        status: occtStatus,
        version: OCCT_ENGINE_VERSION,
        workers_total: cfg.poolSize,
        workers_busy: stats.activeWorkers,
        queue_depth: stats.queuedTasks,
      },
      solidcore: {
        status: 'UNAVAILABLE',
        reason: 'BLOCKED: rustc/cargo toolchain not installed in container',
      },
      mesh: {
        status: 'READY',
      },
    },
    limits: {
      maxStepBytes: MAX_STEP_BYTES,
      maxFaces: MAX_STEP_FACES,
      workerTimeoutMs: cfg.defaultTimeoutMs,
    },
  };
}

export async function shutdownCadBackends(): Promise<void> {
  await sharedOcctBackend.shutdown();
}

export function validateStepPayload(cad: Record<string, unknown>): {
  filename: string;
  rawBytes: Buffer;
  modelId: string;
} {
  if (!cad || typeof cad !== 'object' || cad.format !== 'STEP') {
    throw new ApiV2Error('UNSUPPORTED_FORMAT', 'Only STEP is supported', 400);
  }
  const rawName = cad.filename !== undefined ? String(cad.filename) : 'model.step';
  if (
    rawName.includes('..') ||
    rawName.includes('/') ||
    rawName.includes('\\') ||
    /[\x00-\x1f]/.test(rawName)
  ) {
    throw new ApiV2Error('INVALID_REQUEST', 'Invalid CAD filename', 400);
  }
  const filename = (rawName.trim() || 'model.step').slice(0, 180);

  if (typeof cad.data_base64 !== 'string') {
    throw new ApiV2Error('INVALID_REQUEST', 'cad.data_base64 must be a base64 string', 400);
  }
  if (cad.data_base64.length === 0) {
    throw new ApiV2Error('INVALID_REQUEST', 'cad.data_base64 cannot be empty', 400);
  }
  if (cad.data_base64.length > MAX_BASE64_BYTES) {
    throw new ApiV2Error('PAYLOAD_TOO_LARGE', 'Encoded STEP payload exceeds 90 MiB limit', 413);
  }

  const clean = cad.data_base64.replace(/\s+/g, '');
  if (!clean.length || clean.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(clean)) {
    throw new ApiV2Error('INVALID_REQUEST', 'cad.data_base64 is not valid base64', 400);
  }

  const rawBytes = Buffer.from(clean, 'base64');
  if (!rawBytes.length || rawBytes.length > MAX_STEP_BYTES) {
    throw new ApiV2Error('CAD_IMPORT_FAILED', 'STEP must contain 1 byte to 64 MiB', 400);
  }
  const modelId = crypto.createHash('sha256').update(rawBytes).digest('hex');
  return { filename, rawBytes, modelId };
}

export function exportBox(bounds: Bounds6, options: Record<string, unknown> = {}): BoxAnimation {
  const marginMm = typeof options.margin_mm === 'number' ? options.margin_mm : 5;
  const marginRatio = typeof options.margin_ratio === 'number' ? options.margin_ratio : 0.05;
  const rearParent = options.rear_parent === 'RIGHT' ? 'RIGHT' : 'LEFT';
  return boxAnimation(boxFromBounds(bounds, marginMm, marginRatio), 120, rearParent);
}

function buildSheetWithAudit(
  views: WireView[],
  options: SheetOptions = {},
  title = 'OrthoLearn'
): { sheetResult: SheetExportResult; exportStage: StageSnapshot | null } {
  if (views.some((v) => v.quality === 'preview')) {
    throw new ApiV2Error('INVALID_REQUEST', 'Confirm Exact HLR before exporting');
  }
  const artifacts = options.artifacts ?? ['svg', 'pdf'];
  if (!Array.isArray(artifacts) || artifacts.some((a) => a !== 'svg' && a !== 'pdf')) {
    throw new ApiV2Error('INVALID_REQUEST', 'Artifacts must be svg and/or pdf');
  }

  const names = options.views ?? views.map((v) => v.name);
  if (!names.length || new Set(names).size !== names.length) {
    throw new ApiV2Error('INVALID_REQUEST', 'Select at least one unique view');
  }
  const available = new Set(views.map((v) => v.name));
  if (names.some((n) => !available.has(n))) {
    throw new ApiV2Error('INVALID_REQUEST', 'Requested view is not in this result');
  }

  const sectionSpecs: SectionSpecInput[] = [];
  for (const v of views) {
    for (const a of v.annotations ?? []) {
      if (names.includes(a.label)) {
        sectionSpecs.push({ view: a.section_view, offset_mm: a.depth_mm, label: a.label });
      }
    }
  }
  const sheetAnnotations = cuttingAnnotations(views, sectionSpecs, names);

  const selectedViews: WireView[] = views
    .filter((v) => names.includes(v.name))
    .map((v) => ({
      ...v,
      annotations: sheetAnnotations[v.name] ?? [],
      hatching: options.show_hatch === false ? [] : v.hatching,
    }));

  const fmt = options.format ?? 'A3';
  if (fmt !== 'A3' && fmt !== 'A4') {
    throw new ApiV2Error('INVALID_REQUEST', 'Sheet format must be A3 or A4');
  }
  const [width, height] = fmt === 'A3' ? [420, 297] : [297, 210];
  const replacements = options.section_replacements ?? {};
  if (typeof replacements !== 'object' || replacements === null || Array.isArray(replacements)) {
    throw new ApiV2Error('INVALID_REQUEST', 'Section replacements must be an object');
  }
  for (const [label, source] of Object.entries(replacements)) {
    const original = views.find((v) => v.name === label);
    if (!names.includes(label) || !original || !original.section || original.source_view !== source || names.includes(source)) {
      throw new ApiV2Error('INVALID_REQUEST', 'A replacement must identify a section and its omitted source view');
    }
  }

  const params = {
    width_mm: width,
    height_mm: height,
    show_hidden: options.show_hidden ?? true,
    show_centers: options.show_centers ?? true,
    show_hatch: options.show_hatch ?? true,
    show_dimensions: options.show_dimensions ?? true,
    render_profile: options.render_profile ?? 'diagnostic',
    title: String(title).slice(0, 180),
    metadata: options.metadata ?? {},
    hidden_by_view: options.hidden_by_view ?? {},
    section_replacements: replacements,
  };

  let sheet;
  try {
    if ((options.scale ?? 'fit') === 'fit') {
      sheet = fitSheet(selectedViews, options.fit_candidates ?? [5, 2, 1, 0.5, 0.25, 0.2, 0.1, 0.05], params);
    } else {
      sheet = makeSheet(selectedViews, { ...params, scale: Number(options.scale) });
    }
  } catch (err) {
    throw new ApiV2Error('SHEET_LAYOUT_FAILED', err instanceof Error ? err.message : String(err));
  }

  const scene = buildPaperScene(sheet);
  const svg = artifacts.includes('svg') ? svgExport(sheet, scene) : '';
  const pdfBuf = artifacts.includes('pdf') ? pdfExport(sheet, scene) : null;
  const exportStage = svg ? makeExportStageSnapshot(svg, scene) : null;

  return {
    sheetResult: {
      svg,
      pdf_base64: pdfBuf ? pdfBuf.toString('base64') : '',
      scale: sheet.scale,
      width_mm: width,
      height_mm: height,
      profile: sheet.profile,
      render_profile: sheet.render_profile ?? 'diagnostic',
      views: names,
      options,
    },
    exportStage,
  };
}

export function exportSheet(
  views: WireView[],
  options: SheetOptions = {},
  title = 'OrthoLearn'
): SheetExportResult {
  return buildSheetWithAudit(views, options, title).sheetResult;
}

export interface ExecuteTimings {
  total_ms: number;
  import_ms: number;
  prepare_ms: number;
  project_ms: number;
  section_ms: number;
  export_ms: number;
}

export interface ExecuteResult {
  api_version: 'v2';
  engine_version: string;
  model_id: string;
  filename: string;
  teaching_frame: TeachingFrame;
  bounds: Bounds6;
  mesh?: MeshData;
  section_mesh?: MeshData;
  section_preview?: WireView;
  section_request?: Record<string, unknown>;
  box?: BoxAnimation;
  preview?: WireView;
  face_projections?: Record<string, FaceProjection>;
  views?: WireView[];
  sheet?: SheetExportResult;
  orientation_candidates?: OrientationCandidate[];
  cross_view_check?: CrossViewValidationResult;
  diagnostics_summary?: RuleDiagnosticRecord[];
  line_policy?: string;
  notes?: string[];
  backend?: EffectiveBackendKind;
  effective_backend?: EffectiveBackendKind;
  geometry_accuracy?: Accuracy;
  fallback_reasons?: string[];
  uncertain_piece_count?: number;
  validation_status?: ValidationStatus;
  quality_report?: ProjectionQuality;
  stage_trace?: StageSnapshot[];
  timings?: ExecuteTimings;
  feature_consistency?: FeatureConsistencyReport;
  quality_scores?: OverallQualityScore;
  explain_map?: Record<string, CurveExplainRecord>;
  dimension_explain_map?: Record<string, DimensionExplainRecord>;
  dimension_quality?: DimensionQualityReport;
  acceptance_report?: AcceptanceReport;
  dimension_features?: ExtractedBrepFeature[];
  datum_system?: DatumSystemSpec;
  auto_export_blocked?: boolean;
  view_responsibilities?: import('./dimensioning/types.ts').ViewResponsibility[];
  ownership_graph?: FeatureOwnershipGraphSummary;
}

function buildExplainRecordsForView(
  view: WireView,
  ownershipGraph?: FeatureOwnershipGraph
): {
  records: CurveExplainRecord[];
  map: Record<string, CurveExplainRecord>;
} {
  const records: CurveExplainRecord[] = [];
  const map: Record<string, CurveExplainRecord> = {};
  const features = view.features ?? [];

  for (let i = 0; i < view.curves.length; i++) {
    const c = view.curves[i];
    const id = c.provenance?.curveId ?? `${view.name}_c_${i}`;
    const cls = classifyBrepCurve({ curve: c, features });
    const traced = ownershipGraph?.traceEntityToStep(id);
    const len = c.provenance?.arcLengthMm ?? 0;
    const featIds =
      traced && traced.featureIds.length > 0
        ? traced.featureIds
        : c.provenance?.featureIds ?? (c.provenance?.featureId ? [c.provenance.featureId] : []);
    const primaryFeat = featIds[0] ?? c.provenance?.featureId;
    const featKind =
      traced?.featureKinds[0] ??
      (primaryFeat ? features.find((f) => f.id === primaryFeat)?.kind : undefined);
    const sourceFaceIds =
      traced && traced.sourceFaceIds.length > 0
        ? traced.sourceFaceIds
        : (c.provenance?.sourceFaceIds ?? []).map((f) => `FACE #${f}`);

    const rec: CurveExplainRecord = {
      id,
      view: view.name,
      ...(traced?.sourceEdgeId
        ? { sourceEdgeId: traced.sourceEdgeId }
        : c.provenance?.sourceEdgeId !== undefined
          ? { sourceEdgeId: `EDGE #${c.provenance.sourceEdgeId}` }
          : {}),
      sourceFaceIds,
      ...(primaryFeat ? { featureId: primaryFeat } : {}),
      ...(featIds.length > 0 ? { featureIds: featIds } : {}),
      ...(featKind ? { featureKind: featKind } : {}),
      semanticClass: c.provenance?.nextGenSemantic ?? cls.semanticClass,
      carrierKind: c.provenance?.carrierKind ?? inferCarrierKind(c),
      visibility: c.visibility,
      lengthMm: Number(len.toFixed(2)),
      description: cls.reason,
    };
    records.push(rec);
    map[id] = rec;
  }

  for (let i = 0; i < view.drafting.length; i++) {
    const d = view.drafting[i];
    const id = `${view.name}_draft_${i}`;
    const traced = ownershipGraph?.traceEntityToStep(id);
    const semanticClass = classifyDraftEntitySemantic(d);
    const rec: CurveExplainRecord = {
      id,
      view: view.name,
      sourceFaceIds: [],
      ...(traced && traced.featureIds.length > 0
        ? { featureId: traced.featureIds[0], featureIds: traced.featureIds }
        : {}),
      ...(traced?.featureKinds[0] ? { featureKind: traced.featureKinds[0] } : {}),
      semanticClass,
      carrierKind: d.primitive?.type === 'circle' ? 'CIRCLE' : 'LINE',
      visibility: 'AUXILIARY',
      lengthMm: 0,
      description: `Elemento ausiliario ISO (${d.kind})`,
    };
    records.push(rec);
    map[id] = rec;
  }

  return { records, map };
}

function shouldFallbackToMesh(err: unknown): boolean {
  if (err instanceof ApiV2Error) {
    return err.code === 'UNAVAILABLE' || err.code === 'TIMEOUT' || err.code === 'OVERLOADED';
  }
  const msg = err instanceof Error ? err.message : String(err);
  return /worker exited|timed out|timeout|WASM|memory access out of bounds/i.test(msg);
}

export function summarizeQualityAcrossViews(
  views: WireView[],
  fallbackReasons: string[],
  unsupportedFaces: string[],
  mode: ProjectionQuality['mode'],
  crossCheckPassed?: boolean
): {
  effectiveBackend: EffectiveBackendKind;
  accuracy: Accuracy;
  uncertainPieceCount: number;
  validationStatus: ValidationStatus;
  qualityReport: ProjectionQuality;
} {
  const geomBackends = new Set<'SOLIDCORE' | 'OCCT' | 'MESH'>();
  const visBackends = new Set<'SOLIDCORE' | 'OCCT' | 'MESH'>();
  let analyticPieces = 0;
  let boundedPieces = 0;
  let sampledPieces = 0;
  let uncertainPieces = 0;
  let sawFail = crossCheckPassed === false;
  let sawInconclusive = false;
  let sawPass = false;

  for (const v of views) {
    if (v.quality_report) {
      if (v.quality_report.geometryBackend !== 'MIXED') geomBackends.add(v.quality_report.geometryBackend);
      if (v.quality_report.visibilityBackend !== 'MIXED') visBackends.add(v.quality_report.visibilityBackend);
      analyticPieces += v.quality_report.analyticPieces;
      boundedPieces += v.quality_report.boundedPieces;
      sampledPieces += v.quality_report.sampledPieces;
      uncertainPieces += v.quality_report.uncertainPieces;
    } else if (v.pieces) {
      for (const p of v.pieces) {
        geomBackends.add(p.geometryBackend);
        visBackends.add(p.visibilityBackend);
        if (p.accuracy.kind === 'ANALYTIC') analyticPieces++;
        else if (p.accuracy.kind === 'BOUNDED') boundedPieces++;
        else sampledPieces++;
        if (p.visibility === 'UNCERTAIN') uncertainPieces++;
      }
    }
    if (v.validation_status === 'FAIL') sawFail = true;
    else if (v.validation_status === 'INCONCLUSIVE') sawInconclusive = true;
    else if (v.validation_status === 'PASS') sawPass = true;
  }

  const pickEffective = (s: Set<'SOLIDCORE' | 'OCCT' | 'MESH'>): EffectiveBackendKind => {
    if (s.size === 0) return 'OCCT';
    if (s.size === 1) return s.values().next().value!;
    return 'MIXED';
  };

  const geometryBackend = pickEffective(geomBackends);
  const visibilityBackend = pickEffective(visBackends);
  const allSet = new Set([...geomBackends, ...visBackends]);
  const effectiveBackend = pickEffective(allSet);

  const validationStatus: ValidationStatus = sawFail
    ? 'FAIL'
    : sawInconclusive
      ? 'INCONCLUSIVE'
      : sawPass
        ? 'PASS'
        : 'NOT_RUN';

  const accuracy: Accuracy =
    geometryBackend === 'MESH' || geometryBackend === 'MIXED'
      ? { kind: 'SAMPLED' }
      : boundedPieces > 0
        ? { kind: 'BOUNDED', maxDeviationMm: 0.05 }
        : { kind: 'ANALYTIC' };

  const dedupFallbacks = Array.from(new Set(fallbackReasons));
  const qualityReport: ProjectionQuality = {
    backend: effectiveBackend,
    geometryBackend,
    visibilityBackend,
    engineVersion: effectiveBackend === 'MESH' ? sharedMeshBackend.version : OCCT_ENGINE_VERSION,
    mode,
    analyticPieces,
    boundedPieces,
    sampledPieces,
    uncertainPieces,
    fallbackReasons: dedupFallbacks,
    unsupportedFaces,
    validationStatus,
    validated: validationStatus === 'PASS' && effectiveBackend === 'OCCT',
  };

  return {
    effectiveBackend,
    accuracy,
    uncertainPieceCount: uncertainPieces,
    validationStatus,
    qualityReport,
  };
}

export async function executeCadJob(
  request: Record<string, unknown>,
  _rootDir: string,
  progress: (msg: string) => void = () => {},
  session: ModelSession = new ModelSession(),
  isCancelled: () => boolean = () => false,
  externalSignal?: AbortSignal
): Promise<ExecuteResult> {
  const tJob0 = performance.now();
  const timings: ExecuteTimings = {
    total_ms: 0,
    import_ms: 0,
    prepare_ms: 0,
    project_ms: 0,
    section_ms: 0,
    export_ms: 0,
  };

  if (!request || typeof request !== 'object' || request.api_version !== 'v2') {
    throw new ApiV2Error('INVALID_VERSION', 'api_version must be v2');
  }
  const operation = (request.operation as string | undefined) ?? 'project';
  if (!['import', 'preview', 'project', 'section'].includes(operation)) {
    throw new ApiV2Error('INVALID_REQUEST', 'Unknown operation');
  }
  const outputs = (request.outputs as Record<string, unknown> | undefined) ?? {};
  if (
    typeof outputs !== 'object' ||
    outputs === null ||
    Object.entries(outputs).some(([k, v]) => !['mesh', 'box_animation', 'sheet'].includes(k) || typeof v !== 'boolean')
  ) {
    throw new ApiV2Error('INVALID_REQUEST', 'Outputs must contain boolean mesh, box_animation or sheet flags');
  }

  const jobController = new AbortController();
  const onExternalAbort = () => jobController.abort();
  if (externalSignal) {
    if (externalSignal.aborted) jobController.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const checkCancelled = () => {
    if (isCancelled() || jobController.signal.aborted) {
      jobController.abort();
      throw new ApiV2Error('CANCELLED', 'Elaborazione annullata', 499);
    }
  };

  let releaseImportLease: () => void = () => {};

  try {
    checkCancelled();
    const cad = (request.cad as Record<string, unknown> | undefined) ?? {};
    const { filename, rawBytes, modelId } = validateStepPayload(cad);

    const forceMeshFallback =
      request.backend_mode === 'MESH_FALLBACK' || request.fallback_to_mesh === true;
    const fallbackReasons: string[] = [];

    // 1. Import step into primary backend (OCCT EXACT_FIRST, or MESH for explicit fallback / cached preview)
    progress('Importazione STEP');
    const tImp0 = performance.now();
    let activeBackend: ProjectionBackend = forceMeshFallback ? sharedMeshBackend : sharedOcctBackend;
    let importResult: BackendImportResult;
    let importCacheKey: string;

    if (operation === 'preview' && session.modelId === modelId && session.rawMesh) {
      // Fast path: reuse already-imported RawMesh for interactive orientation preview (<=2s)
      const meshKey = buildCacheKey({
        modelId,
        backendKind: 'MESH',
        backendVersion: sharedMeshBackend.version,
        opKey: 'import',
      });
      importCacheKey = meshKey;
      importResult = session.remember('backend_import', meshKey, () => {
        const handleId = sharedMeshBackend.registerRawMesh(`mesh_${modelId.slice(0, 12)}`, session.rawMesh!);
        return {
          handleId,
          rawMesh: session.rawMesh!,
          bounds: session.rawMesh!.bounds,
          units: 'mm' as const,
          sourceUnitDetected: 'MM',
          featureRecords: [],
          unsupportedFaces: [],
          bodyCount: session.rawMesh!.bodyCount,
          edgeIndex: [],
          importDurationMs: 0,
          backendKind: 'MESH' as const,
        };
      });
      activeBackend = sharedMeshBackend;
      fallbackReasons.push('preview_fast_mesh');
    } else if (forceMeshFallback) {
      fallbackReasons.push('explicit_mesh_fallback');
      importCacheKey = buildCacheKey({
        modelId,
        backendKind: 'MESH',
        backendVersion: sharedMeshBackend.version,
        opKey: 'import',
      });
      importResult = await session.rememberAsync(
        'backend_import',
        importCacheKey,
        (sig) => sharedMeshBackend.importStep(new Uint8Array(rawBytes), filename, { signal: sig }),
        {
          signal: jobController.signal,
          onEvict: (res) => sharedMeshBackend.release(res.handleId),
        }
      );
      activeBackend = sharedMeshBackend;
    } else {
      const occtKey = buildCacheKey({
        modelId,
        backendKind: 'OCCT',
        backendVersion: sharedOcctBackend.version,
        opKey: 'import',
      });
      try {
        importCacheKey = occtKey;
        importResult = await session.rememberAsync(
          'backend_import',
          occtKey,
          (sig) => sharedOcctBackend.importStep(new Uint8Array(rawBytes), filename, { signal: sig }),
          {
            signal: jobController.signal,
            onEvict: (res) => sharedOcctBackend.release(res.handleId),
          }
        );
        activeBackend = sharedOcctBackend;
      } catch (err) {
        if (err instanceof ApiV2Error && err.code === 'CANCELLED') throw err;
        if (!shouldFallbackToMesh(err)) {
          throw new ApiV2Error('CAD_IMPORT_FAILED', err instanceof Error ? err.message : String(err));
        }
        fallbackReasons.push(`occt_import_fallback:${err instanceof Error ? err.message : String(err)}`);
        const meshKey = buildCacheKey({
          modelId,
          backendKind: 'MESH',
          backendVersion: sharedMeshBackend.version,
          opKey: 'import',
        });
        importCacheKey = meshKey;
        importResult = await session.rememberAsync(
          'backend_import',
          meshKey,
          (sig) => sharedMeshBackend.importStep(new Uint8Array(rawBytes), filename, { signal: sig }),
          {
            signal: jobController.signal,
            onEvict: (res) => sharedMeshBackend.release(res.handleId),
          }
        );
        activeBackend = sharedMeshBackend;
      }
    }

    releaseImportLease = session.acquireLease('backend_import', importCacheKey);
    session.setRawMesh(modelId, importResult.rawMesh);
    timings.import_ms = Math.round(performance.now() - tImp0);

    checkCancelled();
    progress('Preparazione e orientamento del CAD');
    const rawMesh: RawMesh = importResult.rawMesh;
    const teaching = resolveFrame(rawMesh.bounds, (request.orientation as Record<string, unknown>) ?? {});
    const tfKey = frameKey(teaching);
    const boundsKey = buildCacheKey({
      modelId,
      backendKind: activeBackend.kind,
      backendVersion: activeBackend.version,
      opKey: `bounds|${tfKey}`,
    });
    const bounds = session.remember('bounds', boundsKey, () => computeTeachingBounds(rawMesh, teaching));
    const marginMm = typeof request.margin_mm === 'number' ? request.margin_mm : 5;
    const marginRatio = typeof request.margin_ratio === 'number' ? request.margin_ratio : 0.05;
    const rearParent = request.rear_parent === 'RIGHT' ? 'RIGHT' : 'LEFT';
    const box = boxFromBounds(bounds, marginMm, marginRatio);

    const result: ExecuteResult = {
      api_version: 'v2',
      engine_version: ENGINE_VERSION,
      model_id: modelId,
      filename,
      teaching_frame: teaching,
      bounds,
      backend: activeBackend.kind,
      effective_backend: activeBackend.kind,
      geometry_accuracy: activeBackend.kind === 'OCCT' ? { kind: 'ANALYTIC' } : { kind: 'SAMPLED' },
      fallback_reasons: [...fallbackReasons],
    };

    const relevanceMode: RelevanceMode = request.line_policy === 'raw' ? 'raw' : 'intelligent';
    const tol = deriveTolerances(
      'mm',
      rawMesh.deflectionMm ?? (activeBackend.kind === 'OCCT' ? 0.04 : 0.08),
      1,
      activeBackend.kind === 'OCCT' ? 'OCCT' : 'MESH'
    );

    if (operation === 'section') {
      checkCancelled();
      progress('Taglio del CAD sul piano di sezione');
      const sec = (request.section as Record<string, unknown>) ?? {};
      const viewName = String(sec.view ?? 'FRONT') as ViewKind;
      if (!VIEW_KINDS.includes(viewName)) throw new ApiV2Error('INVALID_REQUEST', 'Invalid section view');
      const frame = canonicalViewFrame(teaching, viewName);
      const offset = typeof sec.offset_mm === 'number' ? sec.offset_mm : 0;
      const sectionMode = (
        sec.mode === 'offset' || sec.mode === 'parallel' || sec.mode === 'aligned' ? sec.mode : 'single'
      ) as SectionExplorerMode;
      const stepOffsetMm = typeof sec.step_offset_mm === 'number' ? sec.step_offset_mm : 12;
      const angleDeg = typeof sec.angle_deg === 'number' ? sec.angle_deg : 35;
      const wantLive2D = sec.include_2d !== false;
      const tSec0 = performance.now();
      progress('Triangolazione del CAD sezionato');

      const secCacheKey = buildCacheKey({
        modelId,
        backendKind: activeBackend.kind,
        backendVersion: activeBackend.version,
        opKey: `section3d|${tfKey}|${viewName}|${offset}|${sectionMode}|${stepOffsetMm}|${angleDeg}|${wantLive2D ? 1 : 0}`,
      });
      const secRes = await session.rememberAsync(
        'section_mesh_res',
        secCacheKey,
        async (sig) => {
          if (sectionMode === 'parallel' || sectionMode === 'aligned') {
            const mesh3d = clipShapeToSectionMesh(rawMesh, teaching, frame, offset, {
              sectionMode,
              stepOffsetMm,
              angleDeg,
            });
            const secView = wantLive2D
              ? buildSectionView(rawMesh, frame, `SEZ_${sectionMode.toUpperCase()}`, offset, relevanceMode, tol, {
                  sectionMode,
                  stepOffsetMm,
                  angleDeg,
                })
              : undefined;
            return {
              sectionMesh: mesh3d,
              sectionPreview: secView,
              effectiveBackend: 'MESH' as const,
              accuracy: { kind: 'SAMPLED' as const },
              fallbackReasons: [] as string[],
            };
          }
          try {
            const res = await activeBackend.section(importResult.handleId, teaching, frame, offset, tol, {
              relevance: relevanceMode,
              signal: sig,
            });
            const secView: WireView | undefined = wantLive2D
              ? {
                  name: 'LIVE_SECTION',
                  frame,
                  curves: res.legacyCurves,
                  drafting: res.drafting ?? [],
                  hatching: res.hatching ?? [],
                  section: true,
                  source_view: viewName,
                  quality: 'exact',
                  cut_segments: res.cutSegments2D,
                  rib_exclude_polys: res.ribExcludePolys,
                  metrics: {
                    visible_count: res.legacyCurves.filter((c) => c.visibility === 'VISIBLE').length,
                    hidden_count: 0,
                    omitted_count: res.omittedCount ?? 0,
                  },
                  provenance: [],
                  features: res.features,
                  axial_groups: res.axialGroups,
                  tolerances: tol,
                  diagnostics: res.diagnostics,
                }
              : undefined;
            return {
              sectionMesh: res.sectionMesh,
              sectionPreview: secView,
              effectiveBackend: res.effectiveBackend,
              accuracy: res.accuracy,
              fallbackReasons: res.fallbackReasons,
            };
          } catch (err) {
            if (activeBackend.kind === 'OCCT' && shouldFallbackToMesh(err)) {
              const fbReason = `occt_section_fallback:${err instanceof Error ? err.message : String(err)}`;
              fallbackReasons.push(fbReason);
              const meshImp = await sharedMeshBackend.importStep(new Uint8Array(rawBytes), filename, { signal: sig });
              const res = await sharedMeshBackend.section(meshImp.handleId, teaching, frame, offset, tol, {
                relevance: relevanceMode,
                signal: sig,
              });
              const secView: WireView | undefined = wantLive2D
                ? {
                    name: 'LIVE_SECTION',
                    frame,
                    curves: res.legacyCurves,
                    drafting: res.drafting ?? [],
                    hatching: res.hatching ?? [],
                    section: true,
                    source_view: viewName,
                    quality: 'exact',
                    cut_segments: res.cutSegments2D,
                    metrics: { visible_count: res.legacyCurves.length, hidden_count: 0 },
                    provenance: [],
                    diagnostics: res.diagnostics,
                  }
                : undefined;
              return {
                sectionMesh: res.sectionMesh,
                sectionPreview: secView,
                effectiveBackend: res.effectiveBackend,
                accuracy: res.accuracy,
                fallbackReasons: res.fallbackReasons,
              };
            }
            throw err;
          }
        },
        { signal: jobController.signal }
      );
      timings.section_ms = Math.round(performance.now() - tSec0);
      timings.total_ms = Math.round(performance.now() - tJob0);
      result.section_mesh = secRes.sectionMesh;
      if (secRes.sectionPreview) result.section_preview = secRes.sectionPreview;
      result.section_request = sec;
      result.effective_backend = secRes.effectiveBackend;
      result.geometry_accuracy = secRes.accuracy;
      result.fallback_reasons = Array.from(new Set([...fallbackReasons, ...secRes.fallbackReasons]));
      result.timings = timings;
      return result;
    }

    if (outputs.mesh !== false) {
      progress('Triangolazione del CAD');
      const meshCacheKey = buildCacheKey({
        modelId,
        backendKind: activeBackend.kind,
        backendVersion: activeBackend.version,
        opKey: `display_mesh|${tfKey}`,
      });
      result.mesh = session.remember('mesh', meshCacheKey, () => triangulateInTeachingFrame(rawMesh, teaching));
    }
    if (outputs.box_animation !== false) {
      progress('Preparazione delle pose del box');
      result.box = boxAnimation(box, 120, rearParent);
    }

    if (operation === 'import') {
      progress('Analisi geometrica viste principali');
      const candKey = buildCacheKey({
        modelId,
        backendKind: activeBackend.kind,
        backendVersion: activeBackend.version,
        opKey: 'candidates',
      });
      result.orientation_candidates = session.remember('candidates', candKey, () =>
        adviseOrientations(rawMesh, rawMesh.bounds)
      );
      timings.total_ms = Math.round(performance.now() - tJob0);
      result.timings = timings;
      return result;
    }

    if (operation === 'preview') {
      checkCancelled();
      progress('Anteprima della proiezione FRONT');
      const frame = canonicalViewFrame(teaching, 'FRONT');
      const previewHandle =
        importResult.backendKind === 'MESH'
          ? importResult.handleId
          : sharedMeshBackend.registerRawMesh(`mesh_${modelId.slice(0, 12)}`, rawMesh);

      const prevKey = buildCacheKey({
        modelId,
        backendKind: 'MESH',
        backendVersion: sharedMeshBackend.version,
        opKey: `preview|${frameKey(frame)}|${relevanceMode}`,
      });
      const tProj0 = performance.now();
      const prevProj = await session.rememberAsync(
        'preview',
        prevKey,
        (sig) =>
          sharedMeshBackend.project(previewHandle, frame, 'FRONT', tol, {
            withDrafting: true,
            quality: 'preview',
            relevance: relevanceMode,
            signal: sig,
          }),
        { signal: jobController.signal }
      );
      timings.project_ms = Math.round(performance.now() - tProj0);
      timings.total_ms = Math.round(performance.now() - tJob0);

      const previewWire: WireView = {
        name: 'FRONT',
        frame,
        curves: prevProj.legacyCurves,
        drafting: prevProj.drafting ?? [],
        hatching: [],
        section: false,
        quality: 'preview',
        metrics: {
          visible_count: prevProj.legacyCurves.filter((c) => c.visibility === 'VISIBLE').length,
          hidden_count: prevProj.legacyCurves.filter((c) => c.visibility === 'HIDDEN').length,
          omitted_count: prevProj.omittedCounts?.omitted ?? 0,
        },
        provenance: [],
        pieces: prevProj.pieces,
        quality_report: prevProj.qualityReport,
        validation_status: prevProj.validationStatus,
        stage_trace: prevProj.stages,
        features: prevProj.features,
        axial_groups: prevProj.axialGroups,
        tolerances: tol,
        diagnostics: prevProj.diagnostics,
      };
      result.preview = previewWire;
      result.backend = 'MESH';
      result.effective_backend = 'MESH';
      result.geometry_accuracy = { kind: 'SAMPLED' };
      result.fallback_reasons = ['preview_fast_mesh'];
      result.uncertain_piece_count = 0;
      result.validation_status = prevProj.validationStatus ?? 'NOT_RUN';
      result.quality_report = prevProj.qualityReport;
      result.stage_trace = prevProj.stages;
      result.timings = timings;
      return result;
    }

    // operation === 'project' (EXACT_FIRST via OcctBackend with bounded concurrency)
    checkCancelled();
    const tPrep0 = performance.now();
    progress('Riconoscimento degli elementi geometrici');
    const prepKey = buildCacheKey({
      modelId,
      backendKind: activeBackend.kind,
      backendVersion: activeBackend.version,
      opKey: 'prepare',
    });
    await session.rememberAsync(
      'prepare',
      prepKey,
      (sig) => activeBackend.prepare(importResult.handleId, { signal: sig }),
      { signal: jobController.signal }
    );
    timings.prepare_ms = Math.round(performance.now() - tPrep0);

    const tProj0 = performance.now();
    const viewResults: Array<{ name: ViewKind; view: WireView; features: FeatureRecord[] }> = [];
    const batchSize = activeBackend.kind === 'OCCT' ? 2 : 6;

    for (let i = 0; i < VIEW_KINDS.length; i += batchSize) {
      checkCancelled();
      const batch = VIEW_KINDS.slice(i, i + batchSize);
      const batchOut = await Promise.all(
        batch.map(async (name) => {
          progress(`Proiezione esatta ${name}`);
          const frame = canonicalViewFrame(teaching, name);
          const vKey = buildCacheKey({
            modelId,
            backendKind: activeBackend.kind,
            backendVersion: activeBackend.version,
            opKey: `view|${frameKey(frame)}|${relevanceMode}`,
          });
          const proj = await session.rememberAsync(
            'views',
            vKey,
            async (sig) => {
              try {
                return await activeBackend.project(importResult.handleId, frame, name, tol, {
                  withDrafting: true,
                  quality: 'exact',
                  relevance: relevanceMode,
                  signal: sig,
                });
              } catch (err) {
                if (activeBackend.kind === 'OCCT' && shouldFallbackToMesh(err)) {
                  const fbReason = `occt_view_${name}_fallback:${err instanceof Error ? err.message : String(err)}`;
                  fallbackReasons.push(fbReason);
                  const meshHandle = sharedMeshBackend.registerRawMesh(`mesh_${modelId.slice(0, 12)}`, rawMesh);
                  return sharedMeshBackend.project(meshHandle, frame, name, tol, {
                    withDrafting: true,
                    quality: 'exact',
                    relevance: relevanceMode,
                    signal: sig,
                  });
                }
                throw err;
              }
            },
            { signal: jobController.signal }
          );

          const wire: WireView = {
            name,
            frame,
            curves: proj.legacyCurves,
            drafting: proj.drafting ?? [],
            hatching: [],
            section: false,
            quality: 'exact',
            metrics: {
              visible_count: proj.legacyCurves.filter((c) => c.visibility === 'VISIBLE').length,
              hidden_count: proj.legacyCurves.filter((c) => c.visibility === 'HIDDEN').length,
              omitted_count: proj.omittedCounts?.omitted ?? 0,
              omitted_visible_count: proj.omittedCounts?.omittedVis ?? 0,
              omitted_hidden_count: proj.omittedCounts?.omittedHid ?? 0,
            },
            provenance: [],
            pieces: proj.pieces,
            quality_report: proj.qualityReport,
            validation_status: proj.validationStatus,
            stage_trace: proj.stages,
            features: proj.features,
            axial_groups: proj.axialGroups,
            tolerances: tol,
            diagnostics: proj.diagnostics,
            orientation_ref: { source: 'teaching_frame', teaching_frame: teaching },
            ...(proj.visibilityReport ? { visibility_report: proj.visibilityReport } : {}),
            ...(proj.duplicateCount !== undefined ? { duplicate_count: proj.duplicateCount } : {}),
            ...(proj.unresolvedOverlapsCount !== undefined
              ? { unresolved_overlaps_count: proj.unresolvedOverlapsCount }
              : {}),
          };
          return { name, view: wire, features: proj.features ?? importResult.featureRecords };
        })
      );
      viewResults.push(...batchOut);
    }
    timings.project_ms = Math.round(performance.now() - tProj0);

    const views: WireView[] = viewResults.map((r) => r.view);
    const brepFeatures: FeatureRecord[] = viewResults[0]?.features ?? importResult.featureRecords;

    result.face_projections = {};
    for (const v of views) {
      result.face_projections[v.name] = faceProjection(v, box);
    }

    const reqSections = Array.isArray(request.sections) ? (request.sections as SectionSpecInput[]) : [];
    const canonicalNames = new Set(views.map((v) => v.name));
    const tSec0 = performance.now();
    for (const sec of reqSections) {
      checkCancelled();
      const name = sec.view;
      const label = String(sec.label ?? 'A-A');
      if (canonicalNames.has(label)) {
        throw new ApiV2Error('INVALID_REQUEST', 'Section label must be separate from canonical views');
      }
      const offset = typeof sec.offset_mm === 'number' ? sec.offset_mm : 0;
      progress(`Sezione ${label}`);
      const frame = canonicalViewFrame(teaching, name);
      const secKey = buildCacheKey({
        modelId,
        backendKind: activeBackend.kind,
        backendVersion: activeBackend.version,
        opKey: `sec2d|${frameKey(frame)}|${offset}|${relevanceMode}`,
      });
      const secRes = await session.rememberAsync(
        'views',
        secKey,
        async (sig) => {
          try {
            return await activeBackend.section(importResult.handleId, teaching, frame, offset, tol, {
              relevance: relevanceMode,
              signal: sig,
            });
          } catch (err) {
            if (activeBackend.kind === 'OCCT' && shouldFallbackToMesh(err)) {
              fallbackReasons.push(`occt_sec_${label}_fallback:${err instanceof Error ? err.message : String(err)}`);
              const meshHandle = sharedMeshBackend.registerRawMesh(`mesh_${modelId.slice(0, 12)}`, rawMesh);
              return sharedMeshBackend.section(meshHandle, teaching, frame, offset, tol, {
                relevance: relevanceMode,
                signal: sig,
              });
            }
            throw err;
          }
        },
        { signal: jobController.signal }
      );

      const secWire: WireView = {
        name: label,
        frame,
        curves: secRes.legacyCurves,
        drafting: secRes.drafting ?? [],
        hatching: secRes.hatching ?? [],
        section: true,
        source_view: name,
        quality: 'exact',
        cut_segments: secRes.cutSegments2D,
        rib_exclude_polys: secRes.ribExcludePolys,
        metrics: {
          visible_count: secRes.legacyCurves.filter((c) => c.visibility === 'VISIBLE').length,
          hidden_count: secRes.legacyCurves.filter((c) => c.visibility === 'HIDDEN').length,
          omitted_count: secRes.omittedCount ?? 0,
        },
        provenance: [],
        pieces: secRes.pieces,
        quality_report: secRes.qualityReport,
        validation_status: secRes.validationStatus,
        stage_trace: secRes.stages,
        features: secRes.features,
        axial_groups: secRes.axialGroups,
        tolerances: tol,
        diagnostics: secRes.diagnostics,
        ...(secRes.sectionTopology ? { section_topology: secRes.sectionTopology } : {}),
      };
      views.push(secWire);
    }
    timings.section_ms = Math.round(performance.now() - tSec0);

    const anns = cuttingAnnotations(views, reqSections);
    for (const v of views) {
      v.annotations = anns[v.name] ?? [];
    }

    const crossCheck = validateCrossViewConsistency(views, teaching, tol, brepFeatures);
    result.cross_view_check = crossCheck;

    // Next-Gen Parts 1, 5, 8, 9: Persistent FeatureOwnershipGraph, Feature Consistency, Quality Score & Explain Mode
    const brepAxialGroups = views[0]?.axial_groups ?? [];
    const ownershipGraph = new FeatureOwnershipGraph(modelId);
    ownershipGraph.registerFeatures(brepFeatures);
    ownershipGraph.registerEdgeIndex(importResult.edgeIndex);
    for (const v of views) {
      ownershipGraph.linkView(v, brepFeatures, brepAxialGroups, v.patterns ?? []);
    }

    const featureConsistency = validateFeatureConsistency(brepFeatures, brepAxialGroups, views, {
      patterns: views[0]?.patterns ?? [],
      ownershipGraph,
    });
    const enforceOwnershipScore = brepFeatures.length > 0 && activeBackend.kind === 'OCCT';
    const viewVisReports = new Map<string, VisibilityGraphReport>();
    const explainMap: Record<string, CurveExplainRecord> = {};
    for (const v of views) {
      if (v.visibility_report) viewVisReports.set(v.name, v.visibility_report);
      const exp = buildExplainRecordsForView(v, ownershipGraph);
      v.explain_records = exp.records;
      Object.assign(explainMap, exp.map);
      const ownStats = ownershipGraph.getViewOwnershipStats(v.name);
      v.quality_score = computeViewQualityScore(v, {
        visibilityReport: v.visibility_report,
        featureConsistency,
        duplicateCount: v.duplicate_count ?? 0,
        unresolvedOverlapsCount:
          v.unresolved_overlaps_count ?? v.visibility_report?.unresolvedOverlapsCount ?? 0,
        missingOwnershipCount: ownStats.missingOwnershipCount,
        enforceOwnershipScore,
      });
    }
    const dimOut = runIsoDimensioningEngine({
      views,
      bounds,
      rawMesh,
      features: brepFeatures,
      axialGroups: brepAxialGroups,
      patterns: views[0]?.patterns ?? [],
      teachingFrame: teaching,
    });
    for (const v of views) {
      v.dimension_specs = dimOut.dimensions.filter((d) => d.view === v.name);
    }

    const overallQuality = computeOverallQualityScore(views, featureConsistency, viewVisReports, {
      enforceOwnershipScore,
      dimensionQuality: dimOut.qualityReport,
    });
    result.ownership_graph = ownershipGraph.getStats();
    result.feature_consistency = featureConsistency;
    result.quality_scores = overallQuality;
    result.explain_map = explainMap;
    result.dimension_explain_map = dimOut.explainMap;
    result.dimension_quality = dimOut.qualityReport;
    result.acceptance_report = dimOut.acceptanceReport;
    result.dimension_features = dimOut.features;
    result.datum_system = dimOut.datumSystem;
    result.auto_export_blocked = Boolean(
      dimOut.qualityReport.autoExportBlocked || dimOut.acceptanceReport?.exportBlocked
    );
    result.view_responsibilities = dimOut.viewResponsibilities;

    result.diagnostics_summary = [
      ...views.flatMap((v) => v.diagnostics ?? []),
      ...crossCheck.diagnostics,
    ];
    result.views = views;

    const stageTrace: StageSnapshot[] = [...(views[0]?.stage_trace ?? [])];
    const reqSheet = (request.sheet as SheetOptions | undefined) ?? {};
    const qualityGateTriggered =
      Boolean(result.auto_export_blocked) &&
      (request.enforce_quality_gate === true ||
        request.auto_export === true ||
        reqSheet.enforce_quality_gate === true ||
        reqSheet.auto_export === true) &&
      !reqSheet.force_export;

    if (outputs.sheet !== false && !qualityGateTriggered) {
      const tExp0 = performance.now();
      progress('Composizione tavola ed export');
      const { sheetResult, exportStage } = buildSheetWithAudit(
        views,
        {
          ...reqSheet,
          datum_system: dimOut.datumSystem,
        },
        result.filename
      );
      sheetResult.dimension_quality = dimOut.qualityReport;
      sheetResult.acceptance_report = dimOut.acceptanceReport;
      sheetResult.auto_export_blocked = Boolean(result.auto_export_blocked);
      result.sheet = sheetResult;
      if (exportStage) stageTrace.push(exportStage);
      timings.export_ms = Math.round(performance.now() - tExp0);
    }

    const agg = summarizeQualityAcrossViews(
      views,
      fallbackReasons,
      importResult.unsupportedFaces.map((f) => `face:${f}`),
      forceMeshFallback ? 'FALLBACK' : 'EXACT_FIRST',
      crossCheck.passed
    );

    timings.total_ms = Math.round(performance.now() - tJob0);

    result.backend = agg.effectiveBackend;
    result.effective_backend = agg.effectiveBackend;
    result.geometry_accuracy = agg.accuracy;
    result.fallback_reasons = agg.qualityReport.fallbackReasons;
    result.uncertain_piece_count = agg.uncertainPieceCount;
    result.validation_status = agg.validationStatus;
    result.quality_report = agg.qualityReport;
    result.stage_trace = stageTrace;
    result.timings = timings;
    result.line_policy = relevanceMode === 'intelligent' ? 'intelligent_relevance_v1' : 'raw';
    result.notes = [
      'OrthoLearn STANDARD_V1',
      `Exact B-Rep HLR (${agg.effectiveBackend}) with 46-rule geometric, topological, and ISO drafting interpretation engine`,
    ];
    return result;
  } catch (err) {
    if (err instanceof ApiV2Error) throw err;
    throw new ApiV2Error('GEOMETRY_FAILED', err instanceof Error ? err.message : String(err));
  } finally {
    releaseImportLease();
    if (externalSignal) {
      externalSignal.removeEventListener('abort', onExternalAbort);
    }
  }
}
