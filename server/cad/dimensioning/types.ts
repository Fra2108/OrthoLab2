import type { Bounds6, CurveData, FeatureRecord, PatternRecord, Vec2, Vec3, WireView } from '../types.ts';

export const DimensionPriority = {
  OVERALL: 3,
  FUNCTIONAL: 2,
  DETAIL: 1,
} as const;

export type DimensionPriority = (typeof DimensionPriority)[keyof typeof DimensionPriority];

export type PriorityLevel = 'LEVEL_1' | 'LEVEL_2' | 'LEVEL_3';

export interface ViewResponsibility {
  viewId: string;
  assignedDimensions: string[];
}

export type SemanticFeatureKind =
  | 'hole'
  | 'cylinder'
  | 'slot'
  | 'fillet'
  | 'chamfer'
  | 'boss'
  | 'pocket'
  | 'pattern'
  | 'planar';

export type HoleSubtype = 'through' | 'blind' | 'counterbore' | 'countersink' | 'threaded';

export interface ExtractedBrepFeature {
  id: string;
  kind: SemanticFeatureKind;
  faceIds: number[];
  edgeIds: number[];
  bodyId: number;
  originFeatureId?: string;
  coaxialGroupId?: string;
  axisPoint?: Vec3;
  axisDir?: Vec3;
  center3D?: Vec3;
  planeNormal?: Vec3;
  planeAreaMm2?: number;
  bounds3D?: Bounds6;
  radiusMm?: number;
  diameterMm?: number;
  depthMm?: number;
  lengthMm?: number;
  widthMm?: number;
  holeSubtype?: HoleSubtype;
  counterbore?: {
    diameterMm: number;
    depthMm: number;
    pilotDiameterMm: number;
    pilotThrough: boolean;
  };
  countersink?: {
    diameterMm: number;
    angleDeg: number;
    pilotDiameterMm: number;
    pilotThrough: boolean;
  };
  threadSpec?: {
    designation: string;
    nominalMm: number;
    pitchMm: number;
  };
  chamfer?: {
    distanceMm: number;
    angleDeg: number;
    count: number;
    groupedFeatureIds: string[];
  };
  fillet?: {
    radiusMm: number;
    count: number;
    groupedFeatureIds: string[];
  };
  pattern?: {
    patternKind: 'CIRCULAR' | 'RECTANGULAR' | 'LINEAR';
    count: number;
    pcdDiameterMm?: number;
    pitchXMm?: number;
    pitchYMm?: number;
    rows?: number;
    cols?: number;
    memberFeatureIds: string[];
    memberDiameterMm?: number;
    equispaced?: boolean;
  };
  /** Degrees of freedom required for fully defined status */
  requiredDofs: string[];
  coveredByPatternId?: string;
  groupedFeatureIds?: string[];
  instanceCount?: number;
  isInternal?: boolean;
  confidence: number;
}

export type DatumLetter = 'A' | 'B' | 'C';

export interface DatumTargetSpec {
  letter: DatumLetter;
  kind: 'plane' | 'axis';
  faceIds: number[];
  featureId?: string;
  point3D: Vec3;
  normal3D: Vec3;
  areaMm2?: number;
  reason: string;
}

export interface DatumSystemSpec {
  datumA: DatumTargetSpec;
  datumB?: DatumTargetSpec;
  datumC?: DatumTargetSpec;
  origin3D: Vec3;
  axes: {
    x: Vec3;
    y: Vec3;
    z: Vec3;
  };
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

export type PlacementSide =
  | 'TOP'
  | 'BOTTOM'
  | 'LEFT'
  | 'RIGHT'
  | 'LEADER_NE'
  | 'LEADER_NW'
  | 'LEADER_SE'
  | 'LEADER_SW'
  | 'INTERIOR';

export interface PlacementScoreBreakdown {
  visibilityScore: number;
  legibilityScore: number;
  readabilityScore?: number;
  distanceScore: number;
  collisionScore: number;
  totalScore: number;
  finalScore?: number;
}

export interface DimensionSpec {
  id: string;
  kind: DimensionKind;
  view: string;
  bestView?: string;
  featureId: string;
  secondaryFeatureIds?: string[];
  featureKind: SemanticFeatureKind;
  dofTag: string;
  semanticKey: string;
  sourceFaceIds: number[];
  sourceEdgeIds: number[];
  valueMm?: number;
  angleDeg?: number;
  displayText: string;
  /** Model-space 2D anchor points in the chosen view's projection plane */
  anchorA: Vec2;
  anchorB?: Vec2;
  center2D?: Vec2;
  radiusMm?: number;
  axis2D?: Vec2;
  orientation?: 'HORIZ' | 'VERT' | 'ALIGNED' | 'RADIAL' | 'ANGULAR' | 'DATUM';
  ordinateOriginValue?: number;
  datumLetter?: DatumLetter;
  datumRefs?: DatumLetter[];
  preferredSides: PlacementSide[];
  baselineTier?: number;
  priority?: DimensionPriority;
  priorityLevel?: PriorityLevel;
  spacingBand?: number;
  spacingOffsetMm?: number;
  instanceCount?: number;
  isoRule: string;
  reason: string;
  chosenViewReason: string;
  isSectionDimension?: boolean;
  isDerived?: boolean;
  dedupGroupKey?: string;
  scoreBreakdown?: PlacementScoreBreakdown;
}

export interface DimensionExplainRecord {
  id: string;
  view: string;
  featureId: string;
  featureKind: SemanticFeatureKind;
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
  datumRefs?: DatumLetter[];
  scoreBreakdown?: PlacementScoreBreakdown;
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

export interface SheetDimensionPlacement {
  specId: string;
  view: string;
  side: PlacementSide;
  tier: number;
  spacingBand?: number;
  offsetMm?: number;
  scoreBreakdown: PlacementScoreBreakdown;
  strokes: Array<{
    points: Vec2[];
    kind: 'DIMENSION' | 'DIMENSION_ARROW' | 'DATUM_SYMBOL';
    visibility: 'VISIBLE';
    explainId: string;
  }>;
  labels: Array<{
    x: number;
    y: number;
    text: string;
    rotDeg: number;
    explainId: string;
    fontSizeMm: number;
  }>;
  occupiedBoxes: Array<{ minX: number; minY: number; maxX: number; maxY: number }>;
  collided: boolean;
  outOfBounds: boolean;
}

export interface DimensionPlacementCandidate extends SheetDimensionPlacement {
  spacingBand: number;
  offsetMm: number;
}

export interface DimensionLayoutResult {
  placements: SheetDimensionPlacement[];
  resolvedCollisions: number;
  remainingCollisions: number;
  averageScore: number;
}

export interface DimensionEngineOutput {
  features: ExtractedBrepFeature[];
  datumSystem: DatumSystemSpec;
  dimensions: DimensionSpec[];
  viewResponsibilities?: ViewResponsibility[];
  explainRecords: DimensionExplainRecord[];
  explainMap: Record<string, DimensionExplainRecord>;
  qualityReport: DimensionQualityReport;
  precisionPolicy?: DimensionPrecisionPolicyConfig;
  completenessReport?: DimensionCompletenessReport;
  redundancyReport?: DimensionRedundancyReport;
  qualityAnalysis?: DrawingQualityAnalysis;
  acceptanceReport?: AcceptanceReport;
}

export type PrecisionCategory =
  | 'default'
  | 'linear'
  | 'diameter'
  | 'fillet'
  | 'pcd'
  | 'chamfer'
  | 'angle';

export interface DimensionPrecisionPolicyConfig {
  defaultDecimals: number;
  linearDecimals: number;
  diameterDecimals: number;
  filletDecimals: number;
  pcdDecimals: number;
  chamferDecimals: number;
  angleDecimals: number;
  wholeSnapThresholdMm: number;
}

export interface DimensionCompletenessReport {
  dimensionedFeatures: string[];
  missingFeatures: string[];
  duplicateFeatures: string[];
  incompleteFeatures: Array<{
    featureId: string;
    featureKind: SemanticFeatureKind;
    missingDofs: string[];
  }>;
  audits: FeatureDofAudit[];
  totalFeatures: number;
  coverageScore: number;
}

export interface DimensionRedundancyReport {
  duplicateDimensions: DimensionSpec[];
  derivableDimensions: DimensionSpec[];
  unnecessaryDimensions: DimensionSpec[];
  totalOriginal: number;
  totalKept: number;
  totalRemoved: number;
  reductionRatio: number;
}

export interface DrawingQualityAnalysis {
  projectionScore: number;
  dimensionScore: number;
  layoutScore: number;
  readabilityScore: number;
  featureCoverage: number;
  overallScore: number;
  grade: 'A' | 'B' | 'C' | 'D';
  exportBlocked: boolean;
  blockers: string[];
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

export interface ViewSelectionCandidate {
  view: WireView;
  trueShapeScore: number;
  hiddenRatio: number;
  visibleCurveCount: number;
  isSection: boolean;
  totalScore: number;
  reason: string;
}

export interface FeatureDofAudit {
  featureId: string;
  featureKind: SemanticFeatureKind;
  requiredDofs: string[];
  satisfiedDofs: string[];
  missingDofs: string[];
  fullyDefined: boolean;
}

export interface RawPatternSource {
  patterns: PatternRecord[];
  features: FeatureRecord[];
  curves: CurveData[];
}
