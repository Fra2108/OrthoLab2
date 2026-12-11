export type Vec2 = [number, number];
export type Vec3 = [number, number, number];
export type Bounds6 = [number, number, number, number, number, number];
export type ViewKind = 'FRONT' | 'REAR' | 'RIGHT' | 'LEFT' | 'TOP' | 'BOTTOM';
export type AppMode = 'model3d' | 'box' | 'sheet' | 'export';

export interface SampleModel {
  id: string;
  filename: string;
  orientation: {
    front: Vec3;
    up: Vec3;
    origin: Vec3;
  };
  sections?: Array<{ view: ViewKind; offset_mm?: number; label?: string }>;
  views?: ViewKind[];
  scale?: number;
}

export interface CadPayload {
  format: 'STEP';
  filename: string;
  data_base64: string;
}

export type CameraProjectionMode = 'perspective' | 'orthographic';
export type CameraPreset = 'isometric' | 'front' | 'top' | 'right' | 'left';

export interface OrientationCandidate {
  id: string;
  label: string;
  rationale: string;
  front: Vec3;
  up: Vec3;
  origin: Vec3;
  isCanonical: boolean;
  score: number;
  tags: string[];
}

export interface MeshFaceInfo {
  id: number;
  first_triangle: number;
  triangle_count: number;
  planar_normal: Vec3 | null;
  is_cap?: boolean;
}

export interface MeshData {
  coordinate_frame: 'TEACHING_FRAME';
  units: 'mm';
  positions: number[];
  indices: number[];
  faces: MeshFaceInfo[];
  bounds: Bounds6;
  deflection_mm: number;
}

export type CurvePrimitive =
  | { type: 'circle'; center: Vec2; radius: number }
  | { type: 'arc'; center: Vec2; radius: number; startAngle: number; endAngle: number; ccw: boolean }
  | {
      type: 'ellipse';
      center: Vec2;
      rx: number;
      ry: number;
      rotation: number;
      startAngle: number;
      endAngle: number;
      ccw: boolean;
      isFull: boolean;
    }
  | { type: 'spline'; closed: boolean };

export type BackendKind = 'SOLIDCORE' | 'OCCT' | 'MESH';
export type EffectiveBackendKind = BackendKind | 'MIXED';
export type ValidationStatus = 'NOT_RUN' | 'PASS' | 'FAIL' | 'INCONCLUSIVE';

export type Accuracy =
  | { kind: 'ANALYTIC' }
  | { kind: 'BOUNDED'; maxDeviationMm: number }
  | { kind: 'SAMPLED'; maxObservedDeviationMm?: number }
  | { kind: 'UNKNOWN'; reason: string };

export interface ProjectionQuality {
  backend: EffectiveBackendKind;
  geometryBackend: EffectiveBackendKind;
  visibilityBackend: EffectiveBackendKind;
  engineVersion: string;
  mode: 'EXACT_FIRST' | 'PREVIEW' | 'FALLBACK';
  analyticPieces: number;
  boundedPieces: number;
  sampledPieces: number;
  uncertainPieces: number;
  fallbackReasons: string[];
  unsupportedFaces: string[];
  validationStatus: ValidationStatus;
  validated: boolean;
}

export type SemanticCurveClass =
  | 'VISIBLE_SHARP_EDGE'
  | 'VISIBLE_OUTLINE'
  | 'VISIBLE_SILHOUETTE'
  | 'VISIBLE_THEORETICAL_INTERSECTION'
  | 'HIDDEN_SHARP_EDGE'
  | 'HIDDEN_SILHOUETTE'
  | 'TANGENT_EDGE'
  | 'TANGENT_FILLET'
  | 'SECTION_CUT'
  | 'AXIS'
  | 'CENTERMARK'
  | 'THEORETICAL_INTERSECTION'
  | 'AUXILIARY_AXIS';

export type CurveCarrierKind = 'LINE' | 'CIRCLE' | 'ARC' | 'ELLIPSE' | 'BSPLINE' | 'POLYLINE';
export type SectionExplorerMode = 'single' | 'offset' | 'parallel' | 'aligned';
export type RenderProfile = 'diagnostic' | 'technical' | 'didactic';

export interface CurveExplainRecord {
  id: string;
  view: string;
  sourceEdgeId?: string;
  sourceFaceIds: string[];
  featureId?: string;
  featureIds?: string[];
  featureKind?: string;
  semanticClass: SemanticCurveClass;
  carrierKind: CurveCarrierKind;
  visibility: 'VISIBLE' | 'HIDDEN' | 'AUXILIARY';
  lengthMm: number;
  description: string;
}

export interface FeatureConsistencyWarning {
  code:
    | 'HOLE_MISMATCH'
    | 'CYLINDER_MISMATCH'
    | 'FLANGE_MISMATCH'
    | 'PATTERN_MISMATCH'
    | 'BOSS_MISMATCH'
    | 'FILLET_MISMATCH'
    | 'PRE_PROJECTION_INVALID'
    | 'FEATURE_LOSS';
  severity: 'error' | 'warning';
  view: string;
  featureId: string;
  featureKind: string;
  detail: string;
  phase?: 'pre' | 'post';
}

export interface FeatureConsistencyReport {
  consistent: boolean;
  expectedFeaturesCount: number;
  verifiedFeaturesCount: number;
  warnings: FeatureConsistencyWarning[];
  coverageRatio: number;
  preProjectionWarningsCount?: number;
  postProjectionWarningsCount?: number;
}

export interface ViewQualityScore {
  view: string;
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  duplicateCount: number;
  lostFeatureCount: number;
  warningCount: number;
  hiddenConflictCount: number;
  visibilityConflictsCount: number;
  missingOwnershipCount?: number;
  unresolvedOverlapsCount?: number;
  ownershipCoverage?: number;
}

export interface OverallQualityScore {
  overall: number;
  grade: 'A' | 'B' | 'C' | 'D';
  views: ViewQualityScore[];
  summary: string;
}

export type BenchmarkCategory = 'CAT1_BASE' | 'CAT2_TANGENCIES' | 'CAT3_FLANGES' | 'CAT4_INDUSTRIAL';

export interface BenchmarkCaseSpec {
  id: string;
  name: string;
  category: BenchmarkCategory;
  source: 'dataset' | 'synthetic';
  datasetFile?: string;
  notes?: string;
}

export interface BenchmarkCaseResult {
  id: string;
  name: string;
  category: BenchmarkCategory;
  source: 'dataset' | 'synthetic';
  datasetFile?: string;
  passed: boolean;
  overallScore: number;
  viewScores: Record<string, number>;
  featureConsistencyOk: boolean;
  sectionTopologyOk: boolean;
  durationMs: number;
  notes: string;
}

export interface BenchmarkSuiteReport {
  executedAt: string;
  totalCases: number;
  passedCases: number;
  averageScore: number;
  categories: Record<BenchmarkCategory, { total: number; passed: number; avgScore: number }>;
  cases: BenchmarkCaseResult[];
}

export interface CurveData {
  points: Vec2[];
  kind: 'SHARP' | 'OUTLINE' | 'CUT' | 'TANGENT_FILLET';
  visibility: 'VISIBLE' | 'HIDDEN';
  uncertainty?: boolean;
  primitive?: CurvePrimitive;
  provenance?: {
    curveId?: string;
    nextGenSemantic?: SemanticCurveClass;
    carrierKind?: CurveCarrierKind;
  };
}

export interface DraftEntityData {
  kind: 'CENTERLINE' | 'CENTERMARK' | 'PITCH_CIRCLE' | 'SYMMETRY_AXIS' | 'HATCH';
  points: Vec2[];
  sources: string[];
  primitive?: CurvePrimitive;
}

export interface CuttingAnnotation {
  kind: 'CUTTING_PLANE';
  points: [Vec2, Vec2];
  direction: Vec2;
  label: string;
  section_view: ViewKind;
  depth_mm: number;
}

export interface WireView {
  name: string;
  frame: {
    origin: Vec3;
    right: Vec3;
    up: Vec3;
    view_direction: Vec3;
  };
  curves: CurveData[];
  drafting: DraftEntityData[];
  hatching: DraftEntityData[];
  section: boolean;
  source_view?: string;
  quality?: 'exact' | 'preview';
  annotations?: CuttingAnnotation[];
  quality_report?: ProjectionQuality;
  validation_status?: ValidationStatus;
  section_topology?: {
    valid: boolean;
    closedLoopsCount: number;
    holeIslandsCount: number;
    hatchConsistent: boolean;
    errorCodes?: Array<'SECTION_OPEN_LOOP' | 'SECTION_SELF_INTERSECTION' | 'SECTION_INVALID_REGION'>;
    warnings: string[];
  };
  quality_score?: ViewQualityScore;
  explain_records?: CurveExplainRecord[];
  metrics: Record<string, number>;
}

export interface FacePose {
  name: string;
  center: Vec3;
  right: Vec3;
  up: Vec3;
  normal: Vec3;
  width: number;
  height: number;
  parent: string | null;
}

export interface BoxAnimation {
  coordinate_frame: 'TEACHING_FRAME';
  units: 'mm';
  center: Vec3;
  half_extents: Vec3;
  rear_parent: 'LEFT' | 'RIGHT';
  frames: Array<Record<string, FacePose>>;
}

export interface Stroke {
  points: Vec2[];
  kind: string;
  visibility: string;
  primitive?: CurvePrimitive;
  explainId?: string;
  semanticClass?: SemanticCurveClass;
}

export interface FaceProjection {
  view: string;
  coordinate_frame: 'FACE_LOCAL';
  units: 'mm';
  scale: number;
  origin_offset: Vec2;
  width: number;
  height: number;
  bounds: [number, number, number, number] | null;
  strokes: Stroke[];
}

export interface SheetMetadata {
  title: string;
  drawingNumber: string;
  studentName: string;
  institution: string;
  date: string;
  status: string;
}

export interface SheetOptions {
  artifacts?: Array<'svg' | 'pdf'>;
  views?: string[];
  format?: 'A3' | 'A4';
  scale?: 'fit' | number;
  fit_candidates?: number[];
  show_hidden?: boolean;
  show_centers?: boolean;
  show_hatch?: boolean;
  show_dimensions?: boolean;
  render_profile?: RenderProfile;
  hidden_by_view?: Record<string, boolean>;
  section_replacements?: Record<string, string>;
  metadata?: Partial<SheetMetadata>;
  auto_export?: boolean;
  enforce_quality_gate?: boolean;
  force_export?: boolean;
}

export interface SheetExportResult {
  svg: string;
  pdf_base64: string;
  scale: number;
  width_mm: number;
  height_mm: number;
  profile: string;
  render_profile?: RenderProfile;
  views: string[];
  acceptance_report?: AcceptanceReport;
  auto_export_blocked?: boolean;
}

export type DimensionKind =
  | 'LINEAR'
  | 'RADIAL'
  | 'DIAMETRAL'
  | 'ANGULAR'
  | 'ORDINATE'
  | 'BASELINE'
  | 'HOLE_CALLOUT'
  | 'CHAMFER_CALLOUT'
  | 'FILLET_CALLOUT'
  | 'PATTERN_CALLOUT'
  | 'SECTION_LINEAR'
  | 'SECTION_DIAMETER'
  | 'DATUM';

export interface DimensionExplainRecord {
  id: string;
  view: string;
  featureId: string;
  featureKind: string;
  brepOrigin: {
    faceIds: string[];
    edgeIds: string[];
    originFeatureId?: string;
  };
  reason: string;
  isoRule: string;
  chosenView: string;
  chosenViewReason: string;
  valueText: string;
  kind: DimensionKind;
  datumRefs?: Array<'A' | 'B' | 'C'>;
  scoreBreakdown?: {
    visibilityScore: number;
    legibilityScore: number;
    readabilityScore?: number;
    distanceScore: number;
    collisionScore: number;
    totalScore: number;
    finalScore?: number;
  };
}

export interface ViewBalanceReport {
  maxViewShare: number;
  maxViewName: string;
  perViewCounts: Record<string, number>;
  balanced: boolean;
}

export interface DimensionQualityReport {
  score: number;
  grade: 'A' | 'B' | 'C' | 'D';
  completenessScore: number;
  legibilityScore: number;
  collisionScore: number;
  functionalCoverageScore: number;
  redundancyScore: number;
  dimensionCoverage: number;
  dimensionDensity: number;
  overlapCount: number;
  viewBalance: ViewBalanceReport;
  featureCoverage: number;
  autoExportBlocked: boolean;
  totalFeatures: number;
  fullyDefinedFeatures: number;
  underDefinedFeatureIds: string[];
  overDimensionedCount: number;
  duplicateCount: number;
  inconsistentCount: number;
  outOfSheetCount: number;
  collisionCount: number;
  totalDimensions: number;
  byKind: Record<string, number>;
  datumSummary: string;
  warnings: string[];
}

export interface AcceptanceReport {
  passed: boolean;
  exportBlocked: boolean;
  overrideApplied: boolean;
  overallScore: number;
  scores: {
    projectionScore: number;
    dimensionScore: number;
    layoutScore: number;
    readabilityScore: number;
    featureCoverage: number;
    overallScore: number;
  };
  completeness: {
    coverageScore: number;
    dimensionedCount: number;
    missingCount: number;
    incompleteCount: number;
    duplicateFeaturesCount: number;
  };
  redundancy: {
    duplicateCount: number;
    derivableCount: number;
    unnecessaryCount: number;
    totalRemoved: number;
  };
  layout: {
    resolvedCollisions: number;
    remainingCollisions: number;
    averageScore: number;
    maxViewShare: number;
  };
  blockers: string[];
  warnings: string[];
  timestamp: string;
}

export interface JobResult {
  api_version: 'v2';
  engine_version: string;
  model_id: string;
  filename: string;
  teaching_frame: {
    origin: Vec3;
    x_axis: Vec3;
    y_axis: Vec3;
    z_axis: Vec3;
  };
  bounds: Bounds6;
  mesh?: MeshData;
  section_mesh?: MeshData;
  section_preview?: WireView;
  box?: BoxAnimation;
  preview?: WireView;
  face_projections?: Record<string, FaceProjection>;
  views?: WireView[];
  sheet?: SheetExportResult;
  orientation_candidates?: OrientationCandidate[];
  backend?: EffectiveBackendKind;
  effective_backend?: EffectiveBackendKind;
  geometry_accuracy?: Accuracy;
  fallback_reasons?: string[];
  uncertain_piece_count?: number;
  validation_status?: ValidationStatus;
  quality_report?: ProjectionQuality;
  feature_consistency?: FeatureConsistencyReport;
  quality_scores?: OverallQualityScore;
  explain_map?: Record<string, CurveExplainRecord>;
  dimension_explain_map?: Record<string, DimensionExplainRecord>;
  dimension_quality?: DimensionQualityReport;
  acceptance_report?: AcceptanceReport;
  auto_export_blocked?: boolean;
  ownership_graph?: {
    modelId: string;
    totalFeatures: number;
    linkedFeatures: number;
    ownershipCoverageRatio: number;
  };
  timings?: Record<string, number>;
}

export interface OrientationState {
  plane?: 'XY' | 'XZ' | 'YZ';
  front?: Vec3;
  up?: Vec3;
  origin?: Vec3;
  rotations: Array<{ axis: 'X' | 'Y' | 'Z'; turn: 1 | -1 }>;
}
