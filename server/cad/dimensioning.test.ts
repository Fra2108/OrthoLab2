import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BrepAnalysisResult, PlanarFaceSummary } from './brepAnalysis.ts';
import type { RawMesh } from './stepLoader.ts';
import type { AxialGroupRecord, Bounds6, FeatureRecord, ViewFrame, WireView } from './types.ts';
import { extractBrepDimensionFeatures } from './dimensioning/brepFeatureExtractor.ts';
import { selectBestViewForFeature } from './dimensioning/viewSelector.ts';
import { runIsoDimensioningEngine } from './dimensioning/IsoDimensioningEngine.ts';
import { solveViewDimensionLayout, buildViewLayoutContextFromStrokes } from './dimensioning/dimensionLayoutSolver.ts';
import { fitSheet, svgExport, pdfExport, buildPaperScene, auditExportedSvg } from './export.ts';
import { executeCadJob, sharedOcctBackend } from './facade.ts';
import { ModelSession } from './session.ts';
import {
  buildSyntheticSteppedShaft3Step,
  CORPUS_CATEGORIES,
  DRAWING_CORPUS,
} from './nextgen/DrawingCorpus.ts';
import { buildSyntheticFlangeStep } from './nextgen/benchmarkSuite.ts';
import { DrawingRegressionEngine } from './nextgen/DrawingRegressionEngine.ts';

const FRONT_FRAME: ViewFrame = {
  origin: [0, 0, 0],
  right: [1, 0, 0],
  up: [0, 0, 1],
  view_direction: [0, -1, 0],
};

const TOP_FRAME: ViewFrame = {
  origin: [0, 0, 0],
  right: [1, 0, 0],
  up: [0, 1, 0],
  view_direction: [0, 0, 1],
};

const RIGHT_FRAME: ViewFrame = {
  origin: [0, 0, 0],
  right: [0, 1, 0],
  up: [0, 0, 1],
  view_direction: [1, 0, 0],
};

function makeBoxWireView(name: string, frame: ViewFrame, w: number, h: number, extra: Partial<WireView> = {}): WireView {
  return {
    name,
    frame,
    curves: [
      {
        points: [
          [-w * 0.5, -h * 0.5],
          [w * 0.5, -h * 0.5],
          [w * 0.5, h * 0.5],
          [-w * 0.5, h * 0.5],
          [-w * 0.5, -h * 0.5],
        ],
        kind: 'OUTLINE',
        visibility: 'VISIBLE',
      },
    ],
    drafting: [],
    hatching: [],
    section: Boolean(extra.section),
    metrics: {},
    provenance: [],
    ...extra,
  };
}

function makePlanar(
  faceId: number,
  normal: [number, number, number],
  centroid: [number, number, number],
  area: number,
  min: [number, number, number],
  max: [number, number, number]
): PlanarFaceSummary {
  const dPlane = -(normal[0] * centroid[0] + normal[1] * centroid[1] + normal[2] * centroid[2]);
  return {
    faceId,
    bodyId: 0,
    normal,
    dPlane,
    centroid,
    area,
    minX: min[0],
    minY: min[1],
    minZ: min[2],
    maxX: max[0],
    maxY: max[1],
    maxZ: max[2],
    vertices: [centroid],
  };
}

test('Part 1, 5, 6, 7: B-Rep feature extractor identifies through/blind/cbore/csink/threaded holes, fillets, chamfers, and patterns', () => {
  const bounds: Bounds6 = [-60, -40, 0, 60, 40, 25];
  const planarFaces: PlanarFaceSummary[] = [
    makePlanar(1, [0, 0, -1], [0, 0, 0], 9600, [-60, -40, 0], [60, 40, 0]),
    makePlanar(2, [0, 0, 1], [0, 0, 25], 9000, [-60, -40, 25], [60, 40, 25]),
    makePlanar(3, [-1, 0, 0], [-60, 0, 12.5], 2000, [-60, -40, 0], [-60, 40, 25]),
    makePlanar(4, [0, -1, 0], [0, -40, 12.5], 3000, [-60, -40, 0], [60, -40, 25]),
    // Chamfer bevel strip 2 x 45 deg
    makePlanar(5, [0.7071, 0, 0.7071], [59, 0, 24], 80, [58, -40, 23], [60, 40, 25]),
    // Recessed pocket floor at z=15 inside bounds
    makePlanar(6, [0, 0, 1], [0, 0, 15], 320, [-10, -8, 15], [10, 8, 15]),
  ];

  const rawMesh: RawMesh = {
    positions: new Float64Array(0),
    indices: new Uint32Array(0),
    bounds,
    faces: [],
    faceBodyIds: [],
    bodyCount: 1,
    cylinders: [
      // Through hole Ø20 (z=0..25)
      { id: 'c_thru', faceIds: [10], axisPoint: [-35, 0, 0], axisDir: [0, 0, 1], radius: 10, sMin: 0, sMax: 25, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      // Blind hole Ø12 x 15 DEEP (z=10..25)
      { id: 'c_blind', faceIds: [11], axisPoint: [0, 25, 0], axisDir: [0, 0, 1], radius: 6, sMin: 10, sMax: 25, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      // Counterbore: Ø18 x 6 deep + Ø10 THRU (z=0..25)
      { id: 'c_cb_top', faceIds: [12], axisPoint: [35, 0, 0], axisDir: [0, 0, 1], radius: 9, sMin: 19, sMax: 25, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'c_cb_pil', faceIds: [13], axisPoint: [35, 0, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 19, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      // Threaded candidate M12x1.75 (tap drill Ø10.2 + 90-deg lead-in cone)
      { id: 'c_th', faceIds: [14], axisPoint: [0, -25, 0], axisDir: [0, 0, 1], radius: 5.1, sMin: 5, sMax: 24.1, sweepRad: Math.PI * 2, isFull: true, isBore: true },
    ],
    cones: [
      { id: 'cone_th', faceIds: [15], axisPoint: [0, -25, 0], axisDir: [0, 0, 1], rMin: 5.1, rMax: 6.0, sMin: 24.1, sMax: 25, sweepRad: Math.PI * 2, isFull: true, isBore: true },
    ],
  };

  const features: FeatureRecord[] = [
    { id: 'c_thru', kind: 'cylinder', faceIds: [10], bodyId: 'body_0', axisPoint: [-35, 0, 0], axisDir: [0, 0, 1], radius: 10, sMin: 0, sMax: 25, isFull: true, isBore: true, axialGroupId: 'ag_thru', confidence: 0.98 },
    { id: 'c_blind', kind: 'cylinder', faceIds: [11], bodyId: 'body_0', axisPoint: [0, 25, 0], axisDir: [0, 0, 1], radius: 6, sMin: 10, sMax: 25, isFull: true, isBore: true, axialGroupId: 'ag_blind', confidence: 0.98 },
    { id: 'c_cb_top', kind: 'cylinder', faceIds: [12], bodyId: 'body_0', axisPoint: [35, 0, 0], axisDir: [0, 0, 1], radius: 9, sMin: 19, sMax: 25, isFull: true, isBore: true, axialGroupId: 'ag_cb', confidence: 0.98 },
    { id: 'c_cb_pil', kind: 'cylinder', faceIds: [13], bodyId: 'body_0', axisPoint: [35, 0, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 19, isFull: true, isBore: true, axialGroupId: 'ag_cb', confidence: 0.98 },
    { id: 'c_th', kind: 'cylinder', faceIds: [14], bodyId: 'body_0', axisPoint: [0, -25, 0], axisDir: [0, 0, 1], radius: 5.1, sMin: 5, sMax: 24.1, isFull: true, isBore: true, axialGroupId: 'ag_th', confidence: 0.98 },
    { id: 'cone_th', kind: 'cone', faceIds: [15], bodyId: 'body_0', axisPoint: [0, -25, 0], axisDir: [0, 0, 1], radius: 6.0, sMin: 24.1, sMax: 25, isFull: true, isBore: true, axialGroupId: 'ag_th', confidence: 0.95 },
    { id: 'fil1', kind: 'fillet', faceIds: [20], bodyId: 'body_0', radius: 5, confidence: 0.9 },
    { id: 'fil2', kind: 'fillet', faceIds: [21], bodyId: 'body_0', radius: 5, confidence: 0.9 },
    { id: 'fil3', kind: 'fillet', faceIds: [22], bodyId: 'body_0', radius: 5, confidence: 0.9 },
    { id: 'fil4', kind: 'fillet', faceIds: [23], bodyId: 'body_0', radius: 5, confidence: 0.9 },
  ];

  const axialGroups: AxialGroupRecord[] = [
    { id: 'ag_thru', axisPoint: [-35, 0, 0], axisDir: [0, 0, 1], featureIds: ['c_thru'], radius: 10, isBore: true, physicalCount: 1, hasAirGap: false, maxGapMm: 0 },
    { id: 'ag_blind', axisPoint: [0, 25, 0], axisDir: [0, 0, 1], featureIds: ['c_blind'], radius: 6, isBore: true, physicalCount: 1, hasAirGap: false, maxGapMm: 0 },
    { id: 'ag_cb', axisPoint: [35, 0, 0], axisDir: [0, 0, 1], featureIds: ['c_cb_top', 'c_cb_pil'], radius: 5, isBore: true, physicalCount: 2, hasAirGap: false, maxGapMm: 0 },
    { id: 'ag_th', axisPoint: [0, -25, 0], axisDir: [0, 0, 1], featureIds: ['c_th', 'cone_th'], radius: 5.1, isBore: true, physicalCount: 2, hasAirGap: false, maxGapMm: 0 },
  ];

  const analysis: BrepAnalysisResult = {
    features,
    axialGroups,
    ribs: [],
    planarFaces,
    filletFaceIds: new Set([20, 21, 22, 23]),
    diagnostics: [],
  };

  const extracted = extractBrepDimensionFeatures({ rawMesh, analysis, features, axialGroups, bounds });
  const thru = extracted.find((f) => f.holeSubtype === 'through');
  const blind = extracted.find((f) => f.holeSubtype === 'blind');
  const cbore = extracted.find((f) => f.holeSubtype === 'counterbore');
  const thread = extracted.find((f) => f.holeSubtype === 'threaded');
  const fillet = extracted.find((f) => f.kind === 'fillet');
  const chamfer = extracted.find((f) => f.kind === 'chamfer');
  const pocket = extracted.find((f) => f.kind === 'pocket');

  assert.ok(thru && thru.diameterMm === 20);
  assert.ok(blind && blind.diameterMm === 12 && blind.depthMm === 15);
  assert.ok(cbore && cbore.counterbore?.diameterMm === 18 && cbore.counterbore?.depthMm === 6);
  assert.ok(thread && thread.threadSpec?.designation === 'M12x1.75');
  assert.ok(fillet && fillet.fillet?.count === 4 && fillet.fillet?.radiusMm === 5);
  assert.ok(chamfer && chamfer.chamfer?.angleDeg === 45);
  assert.ok(pocket && pocket.widthMm === 16 && pocket.lengthMm === 20 && pocket.depthMm === 10);

  // Run full IsoDimensioningEngine across FRONT, TOP, RIGHT and Section A-A
  const views: WireView[] = [
    makeBoxWireView('FRONT', FRONT_FRAME, 120, 25),
    makeBoxWireView('TOP', TOP_FRAME, 120, 80),
    makeBoxWireView('RIGHT', RIGHT_FRAME, 80, 25),
    makeBoxWireView('A-A', FRONT_FRAME, 120, 25, { section: true, source_view: 'FRONT' }),
  ];

  const out = runIsoDimensioningEngine({ views, bounds, rawMesh, analysis, features, axialGroups });
  assert.equal(out.datumSystem.datumA.letter, 'A');
  assert.ok(out.datumSystem.datumB?.letter === 'B');
  assert.equal(out.qualityReport.duplicateCount, 0, `Unexpected duplicate dims: ${out.qualityReport.warnings.join('; ')}`);
  assert.equal(out.qualityReport.underDefinedFeatureIds.length, 0, `Under-defined features: ${out.qualityReport.underDefinedFeatureIds.join(', ')}`);

  const texts = out.dimensions.map((d) => d.displayText);
  assert.ok(texts.some((t) => t.includes('\u00D820 THRU')), `Missing Ø20 THRU in ${texts.join(' | ')}`);
  assert.ok(texts.some((t) => t.includes('\u00D812')), `Missing Ø12 in ${texts.join(' | ')}`);
  assert.ok(texts.some((t) => t.includes('\u2334 \u00D818')), `Missing ⌴ Ø18 in ${texts.join(' | ')}`);
  assert.ok(texts.some((t) => t.includes('M12x1.75')), `Missing M12x1.75 in ${texts.join(' | ')}`);
  assert.ok(texts.some((t) => t.includes('4\u00D7 R5')), `Missing 4× R5 in ${texts.join(' | ')}`);
  assert.ok(out.dimensions.some((d) => d.view === 'A-A' && d.isSectionDimension), 'Missing internal section dimensions in A-A');
  assert.ok(out.dimensions.some((d) => d.view === 'A-A' && d.displayText === '15'), 'Expected blind depth 15 migrated to section A-A');
  assert.ok(Object.keys(out.explainMap).every((k) => k.startsWith('dim:')));

  // Without section view, external callouts must keep full DEEP and × 6 depths
  const outNoSec = runIsoDimensioningEngine({
    views: views.filter((v) => !v.section),
    bounds,
    rawMesh,
    analysis,
    features,
    axialGroups,
  });
  const noSecTexts = outNoSec.dimensions.map((d) => d.displayText);
  assert.ok(noSecTexts.some((t) => t.includes('\u00D812 \u00D7 15 DEEP')), `Missing Ø12 × 15 DEEP without section in ${noSecTexts.join(' | ')}`);
  assert.ok(noSecTexts.some((t) => t.includes('\u2334 \u00D818 \u00D7 6')), `Missing ⌴ Ø18 × 6 without section in ${noSecTexts.join(' | ')}`);
});

test('Part 8, 9, 10, 13, 14, 15: PCD Pattern, Ordinate >= 3 holes, Best-View Selection, and Layout Collision Avoidance', () => {
  const bounds: Bounds6 = [-50, -50, 0, 50, 50, 16];
  const planarFaces: PlanarFaceSummary[] = [
    makePlanar(1, [0, 0, -1], [0, 0, 0], 7800, [-50, -50, 0], [50, 50, 0]),
    makePlanar(2, [0, 0, 1], [0, 0, 16], 7800, [-50, -50, 16], [50, 50, 16]),
  ];

  // 4 bolt holes equispaced on PCD 80 + 3 inline dowel holes along X for Ordinate check
  const rawMesh: RawMesh = {
    positions: new Float64Array(0),
    indices: new Uint32Array(0),
    bounds,
    faces: [],
    faceBodyIds: [],
    bodyCount: 1,
    cylinders: [
      { id: 'h1', faceIds: [11], axisPoint: [40, 0, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'h2', faceIds: [12], axisPoint: [0, 40, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'h3', faceIds: [13], axisPoint: [-40, 0, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'h4', faceIds: [14], axisPoint: [0, -40, 0], axisDir: [0, 0, 1], radius: 5, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'd1', faceIds: [15], axisPoint: [-20, -10, 0], axisDir: [0, 0, 1], radius: 3, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'd2', faceIds: [16], axisPoint: [0, 10, 0], axisDir: [0, 0, 1], radius: 4, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
      { id: 'd3', faceIds: [17], axisPoint: [20, 22, 0], axisDir: [0, 0, 1], radius: 4.5, sMin: 0, sMax: 16, sweepRad: Math.PI * 2, isFull: true, isBore: true },
    ],
    cones: [],
  };

  const features: FeatureRecord[] = rawMesh.cylinders!.map((c, idx) => ({
    id: c.id!,
    kind: 'cylinder',
    faceIds: c.faceIds!,
    bodyId: 'body_0',
    axisPoint: c.axisPoint,
    axisDir: c.axisDir,
    radius: c.radius,
    sMin: 0,
    sMax: 16,
    isFull: true,
    isBore: true,
    axialGroupId: `ag_${idx}`,
    confidence: 0.99,
  }));

  const axialGroups: AxialGroupRecord[] = rawMesh.cylinders!.map((c, idx) => ({
    id: `ag_${idx}`,
    axisPoint: c.axisPoint,
    axisDir: c.axisDir,
    featureIds: [c.id!],
    radius: c.radius,
    isBore: true,
    physicalCount: 1,
    hasAirGap: false,
    maxGapMm: 0,
  }));

  const analysis: BrepAnalysisResult = {
    features,
    axialGroups,
    ribs: [],
    planarFaces,
    filletFaceIds: new Set(),
    diagnostics: [],
  };

  const views: WireView[] = [
    makeBoxWireView('FRONT', FRONT_FRAME, 100, 16),
    makeBoxWireView('TOP', TOP_FRAME, 100, 100),
    makeBoxWireView('RIGHT', RIGHT_FRAME, 100, 16),
  ];

  // Verify Best-View selection picks TOP (true circular face) for axial Z holes
  const extracted = extractBrepDimensionFeatures({ rawMesh, analysis, features, axialGroups, bounds });
  const pcdPat = extracted.find((f) => f.kind === 'pattern');
  assert.ok(pcdPat && pcdPat.pattern?.patternKind === 'CIRCULAR');
  const bestView = selectBestViewForFeature(pcdPat!, views, 'axial_face');
  assert.equal(bestView?.view.name, 'TOP');

  const out = runIsoDimensioningEngine({ views, bounds, rawMesh, analysis, features, axialGroups });
  const patCallout = out.dimensions.find((d) => d.kind === 'PATTERN_CALLOUT');
  assert.ok(patCallout && patCallout.displayText.includes('4\u00D7 \u00D810 EQ.SP. ON PCD 80'), `Got: ${patCallout?.displayText}`);
  assert.ok(out.dimensions.some((d) => d.kind === 'ORDINATE' && d.displayText === '0'), 'Expected Ordinate origin 0');
  assert.ok(out.dimensions.some((d) => d.kind === 'ORDINATE' && d.displayText.startsWith('X=')), 'Expected Ordinate X=...');

  // Verify Layout Solver avoids overlapping dimension labels AND keeps >= 4.0mm clearance from cutting-plane label A
  const topView = views[1];
  const topDims = out.dimensions.filter((d) => d.view === 'TOP');
  const ctx = buildViewLayoutContextFromStrokes(topView, 1.0, [[0, 60]], [{ minX: -55, minY: 58, maxX: 55, maxY: 62 }]);
  const placed = solveViewDimensionLayout(topDims, ctx);
  assert.ok(placed.length === topDims.length);
  for (const p of placed) {
    assert.ok(p.scoreBreakdown.totalScore > 0);
    for (const lbl of p.labels) {
      assert.ok(Math.hypot(lbl.x - 0, lbl.y - 60) >= 4.0, `Dim label collided with cutting-plane letter A at (${lbl.x}, ${lbl.y})`);
    }
  }
});

test('Parts 19 & 20: Real OCCT STEP integration on flange_4, stepped_shaft_3 (alberi), and Pezzo a L (supporti) with SVG/PDF export parity', async () => {
  const session = new ModelSession();
  try {
    // 1. Stepped coaxial shaft ('alberi')
    const shaftBytes = buildSyntheticSteppedShaft3Step();
    const shaftRes = await executeCadJob(
      {
        api_version: 'v2',
        operation: 'project',
        cad: { format: 'STEP', filename: 'shaft3.step', data_base64: Buffer.from(shaftBytes).toString('base64') },
        outputs: { mesh: false, box_animation: false, sheet: true },
      },
      process.cwd(),
      () => {},
      session
    );

    assert.ok(shaftRes.dimension_quality, 'Expected dimension_quality on shaft');
    assert.equal(shaftRes.dimension_quality!.duplicateCount, 0);
    assert.ok(shaftRes.dimension_quality!.totalDimensions >= 4);
    assert.ok(shaftRes.dimension_explain_map && Object.keys(shaftRes.dimension_explain_map).length >= 4);
    assert.ok(shaftRes.sheet && shaftRes.sheet.svg.includes('data-kind="DIMENSION"'));
    assert.ok(shaftRes.sheet && shaftRes.sheet.svg.includes('data-explain-id="dim:'));
    const pdfBuf = Buffer.from(shaftRes.sheet!.pdf_base64, 'base64');
    assert.equal(pdfBuf.subarray(0, 5).toString('ascii'), '%PDF-');
    const pdfText = pdfBuf.toString('latin1');
    assert.ok(pdfText.includes('0 1 -1 0 '), 'Expected rotated vertical dimension text in PDF');

    // Verify SVG 1:1 scene audit parity and monochrome technical profile
    const techSheet = fitSheet(shaftRes.views!, [5, 2, 1, 0.5, 0.25], {
      render_profile: 'technical',
      show_dimensions: true,
      width_mm: 420,
      height_mm: 297,
    });
    const scene = buildPaperScene(techSheet);
    const techSvg = svgExport(techSheet, scene);
    const audit = auditExportedSvg(techSvg, scene);
    assert.equal(audit.matchesExpectedStrokes, true, `SVG audit mismatch: ${JSON.stringify(audit)}`);
    assert.equal(techSvg.includes('#c0392b'), false);
    const techPdf = pdfExport(techSheet, scene);
    assert.equal(techPdf.subarray(0, 5).toString('ascii'), '%PDF-');

    // 2. Flange 4 PCD
    const flangeBytes = buildSyntheticFlangeStep(4);
    const flangeRes = await executeCadJob(
      {
        api_version: 'v2',
        operation: 'project',
        cad: { format: 'STEP', filename: 'flange4.step', data_base64: Buffer.from(flangeBytes).toString('base64') },
        outputs: { mesh: false, box_animation: false, sheet: true },
      },
      process.cwd(),
      () => {},
      session
    );
    const dimTexts = Object.values(flangeRes.dimension_explain_map ?? {}).map((r) => r.valueText);
    assert.ok(dimTexts.some((t) => t.includes('PCD')), `Expected PCD callout in flange4 dims: ${dimTexts.join(' | ')}`);
    assert.ok(flangeRes.dimension_quality!.score >= 70);

    // 3. Supporto a L ('supporti') from real dataset
    const pezzoLPath = path.resolve(process.cwd(), 'validation/dataset/Pezzo a L+.STEP');
    const pezzoBytes = await fs.readFile(pezzoLPath);
    const supportRes = await executeCadJob(
      {
        api_version: 'v2',
        operation: 'project',
        cad: { format: 'STEP', filename: 'Pezzo a L+.STEP', data_base64: pezzoBytes.toString('base64') },
        outputs: { mesh: false, box_animation: false, sheet: true },
      },
      process.cwd(),
      () => {},
      session
    );
    assert.ok(supportRes.dimension_quality!.totalDimensions >= 3);
    assert.equal(supportRes.dimension_quality!.duplicateCount, 0);

    // Verify DrawingCorpus covers all 8 categories including supporti & alberi and regression passes
    assert.equal(CORPUS_CATEGORIES.includes('supporti'), true);
    assert.equal(CORPUS_CATEGORIES.includes('alberi'), true);
    const newSubset = DRAWING_CORPUS.filter((e) => e.id === 'corpus_supporto_l' || e.id === 'corpus_albero_gradini_3');
    const reg = await new DrawingRegressionEngine().runRegression({ corpus: newSubset, includeExports: true });
    assert.equal(reg.totalCases, 2);
    for (const c of reg.cases) {
      assert.equal(c.passed, true, `Corpus case ${c.id} failed: ${c.failureReasons.join('; ')}`);
    }
  } finally {
    await sharedOcctBackend.shutdown();
  }
});

test('7-Module Dimensioning Architecture: ViewResponsibility, Spacing (8/15/22), Priority, Callouts, CollisionPenalty (+1000), SectionAware, and Quality Gate (<85)', async () => {
  const { assignDimensionPriority, sortDimensionsByPriority, layoutByPriorityBands } = await import(
    './dimensioning/DimensionPriorityEngine.ts'
  );
  const { computeDimensionOffset, stackDimensionBands } = await import(
    './dimensioning/IsoDimensionSpacingEngine.ts'
  );
  const { formatGroupedFeatureCalloutText, mergeRepeatedDimensions } = await import(
    './dimensioning/FeatureCalloutEngine.ts'
  );
  const { detectSectionPreferredDimensions, moveInternalDimensionsToSection } = await import(
    './dimensioning/SectionAwareDimensioning.ts'
  );
  const { distributeDimensionsAcrossViews } = await import('./dimensioning/ViewResponsibilityEngine.ts');
  const { computeLayoutPenalty, optimizeDimensionPlacement } = await import('./dimensioning/dimensionLayoutSolver.ts');
  const { validateDrawingDimensions } = await import('./dimensioning/DrawingDimensionValidator.ts');
  const { DimensionPriority } = await import('./dimensioning/types.ts');

  // 1. IsoDimensionSpacingEngine exact bands: 8mm, 15mm, 22mm, 29mm
  assert.equal(computeDimensionOffset(0), 8);
  assert.equal(computeDimensionOffset(1), 15);
  assert.equal(computeDimensionOffset(2), 22);
  assert.equal(computeDimensionOffset(3), 29);

  // 2. ComputeLayoutPenalty (+1000 per intersection)
  const pen = computeLayoutPenalty(
    { minX: 0, minY: 0, maxX: 10, maxY: 5 },
    [
      { minX: 5, minY: 2, maxX: 15, maxY: 8 },
      { minX: 8, minY: 0, maxX: 12, maxY: 4 },
      { minX: 50, minY: 50, maxX: 60, maxY: 60 },
    ]
  );
  assert.equal(pen, 2000);

  // 3. FeatureCalloutEngine compact callout formatting
  const holeFmt = formatGroupedFeatureCalloutText(
    {
      id: 'h_cb',
      kind: 'hole',
      holeSubtype: 'counterbore',
      faceIds: [1],
      edgeIds: [1],
      bodyId: 0,
      diameterMm: 12,
      counterbore: { diameterMm: 20, depthMm: 8, pilotDiameterMm: 12, pilotThrough: true },
      requiredDofs: ['diameter'],
      confidence: 0.95,
    },
    4,
    false
  );
  assert.equal(holeFmt.text, '4\u00D7 \u00D812 THRU\n\u2334 \u00D820 \u00D7 8');

  const csFmt = formatGroupedFeatureCalloutText(
    {
      id: 'h_cs',
      kind: 'hole',
      holeSubtype: 'countersink',
      faceIds: [2],
      edgeIds: [2],
      bodyId: 0,
      diameterMm: 12,
      countersink: { diameterMm: 22, angleDeg: 90, pilotDiameterMm: 12, pilotThrough: true },
      requiredDofs: ['diameter'],
      confidence: 0.95,
    },
    1,
    false
  );
  assert.equal(csFmt.text, '\u00D812 THRU\n\u2335 \u00D822 \u00D7 90\u00B0');

  // 4. DimensionPriorityEngine ordering + outermost LEVEL_1 overall band
  const sampleSpecs = [
    {
      id: 'd_overall',
      kind: 'LINEAR' as const,
      view: 'FRONT',
      featureId: 'env',
      featureKind: 'planar' as const,
      dofTag: 'overallX',
      semanticKey: 'envelope:X',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 100,
      displayText: '100',
      anchorA: [-50, -10] as [number, number],
      anchorB: [50, -10] as [number, number],
      orientation: 'HORIZ' as const,
      preferredSides: ['BOTTOM' as const],
      isoRule: 'ISO',
      reason: 'Overall',
      chosenViewReason: 'FRONT',
    },
    {
      id: 'd_detail',
      kind: 'FILLET_CALLOUT' as const,
      view: 'FRONT',
      featureId: 'f1',
      featureKind: 'fillet' as const,
      dofTag: 'radius',
      semanticKey: 'fillet:1',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 2,
      displayText: 'R2',
      anchorA: [0, 0] as [number, number],
      orientation: 'RADIAL' as const,
      preferredSides: ['LEADER_NE' as const],
      isoRule: 'ISO',
      reason: 'Fillet',
      chosenViewReason: 'FRONT',
    },
    {
      id: 'd_step',
      kind: 'BASELINE' as const,
      view: 'FRONT',
      featureId: 'f2',
      featureKind: 'planar' as const,
      dofTag: 'step',
      semanticKey: 'step:1',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 25,
      displayText: '25',
      anchorA: [-50, -10] as [number, number],
      anchorB: [-25, -10] as [number, number],
      orientation: 'HORIZ' as const,
      preferredSides: ['BOTTOM' as const],
      isoRule: 'ISO',
      reason: 'Step',
      chosenViewReason: 'FRONT',
    },
  ];
  assert.equal(assignDimensionPriority(sampleSpecs[0]).priority, DimensionPriority.OVERALL);
  assert.equal(assignDimensionPriority(sampleSpecs[1]).priority, DimensionPriority.DETAIL);
  assert.equal(assignDimensionPriority(sampleSpecs[2]).priority, DimensionPriority.FUNCTIONAL);
  const sorted = sortDimensionsByPriority(sampleSpecs);
  assert.equal(sorted[0].id, 'd_detail');
  assert.equal(sorted[1].id, 'd_step');
  assert.equal(sorted[2].id, 'd_overall');
  const banded = stackDimensionBands(layoutByPriorityBands([sampleSpecs[0], sampleSpecs[2]]));
  const stepBand = banded.find((d) => d.id === 'd_step')!;
  const overallBand = banded.find((d) => d.id === 'd_overall')!;
  assert.ok((overallBand.spacingOffsetMm ?? 0) > (stepBand.spacingOffsetMm ?? 0));

  // 5. ViewResponsibilityEngine balancing (max 40% share on 5-view assembly) + mergeRepeatedDimensions
  const views5: WireView[] = [
    makeBoxWireView('FRONT', FRONT_FRAME, 120, 40),
    makeBoxWireView('TOP', TOP_FRAME, 120, 80),
    makeBoxWireView('LEFT', RIGHT_FRAME, 80, 40),
    makeBoxWireView('RIGHT', RIGHT_FRAME, 80, 40),
    makeBoxWireView('A-A', FRONT_FRAME, 120, 40, { section: true, source_view: 'FRONT' }),
  ];
  const overloadedSpecs = Array.from({ length: 12 }, (_, idx) => ({
    id: `dim_${idx}`,
    kind: (idx === 0 ? 'LINEAR' : idx % 3 === 0 ? 'FILLET_CALLOUT' : 'DIAMETRAL') as any,
    view: 'FRONT',
    featureId: `f_${idx}`,
    featureKind: (idx % 3 === 0 ? 'fillet' : 'cylinder') as any,
    dofTag: idx === 0 ? 'overallX' : idx % 3 === 0 ? 'radius' : 'diameter',
    semanticKey: `sem_${idx}`,
    sourceFaceIds: [],
    sourceEdgeIds: [],
    valueMm: 20 + idx * 3,
    radiusMm: 10 + idx,
    displayText: idx % 3 === 0 ? `R${2 + idx}` : `\u00D8${20 + idx * 3}`,
    anchorA: [0, 0] as [number, number],
    anchorB: [20, 0] as [number, number],
    center2D: [0, 0] as [number, number],
    orientation: (idx === 0 ? 'HORIZ' : 'RADIAL') as any,
    preferredSides: ['BOTTOM' as const],
    isoRule: 'ISO',
    reason: 'Test',
    chosenViewReason: 'Test',
  }));
  const mergedOut = mergeRepeatedDimensions(overloadedSpecs, []);
  assert.ok(mergedOut.dimensions.length <= overloadedSpecs.length);
  const distOut = distributeDimensionsAcrossViews(overloadedSpecs, views5, []);
  assert.ok(distOut.maxShare <= 0.42, `Expected max view share <= 0.40..0.42, got ${distOut.maxShare}`);
  assert.ok(distOut.dimensions.every((d) => Boolean(d.bestView)));

  // 6. SectionAwareDimensioning + Collision-Graph Layout Optimizer + DrawingDimensionValidator gate <85
  const secPref = detectSectionPreferredDimensions(
    [
      {
        ...sampleSpecs[1],
        id: 'sec_d',
        dofTag: 'depth',
        isSectionDimension: true,
      },
    ],
    []
  );
  assert.equal(secPref.length, 1);
  const movedSec = moveInternalDimensionsToSection(
    [
      {
        ...sampleSpecs[1],
        id: 'ext_depth',
        dofTag: 'depth',
        view: 'FRONT',
      },
    ],
    [],
    views5
  );
  assert.equal(movedSec.movedCount, 1);
  assert.equal(movedSec.dimensions[0].view, 'A-A');

  const ctx = buildViewLayoutContextFromStrokes(views5[0], 1.0);
  const optRes = optimizeDimensionPlacement(
    [
      { ...sampleSpecs[0], view: 'FRONT' },
      { ...sampleSpecs[1], view: 'FRONT' },
    ],
    ctx
  );
  assert.equal(optRes.remainingCollisions, 0);
  assert.ok(optRes.placements.every((p) => p.scoreBreakdown.readabilityScore !== undefined));

  const badReport = validateDrawingDimensions({
    features: [
      {
        id: 'missing_1',
        kind: 'hole',
        faceIds: [1],
        edgeIds: [1],
        bodyId: 0,
        requiredDofs: ['diameter', 'posX', 'posY'],
        confidence: 0.9,
      },
      {
        id: 'missing_2',
        kind: 'hole',
        faceIds: [2],
        edgeIds: [2],
        bodyId: 0,
        requiredDofs: ['diameter', 'posX', 'posY'],
        confidence: 0.9,
      },
    ],
    dimensions: [overloadedSpecs[0]],
    datumSystem: {
      datumA: { letter: 'A', kind: 'plane', faceIds: [1], point3D: [0, 0, 0], normal3D: [0, 0, -1], reason: 'Base' },
      origin3D: [0, 0, 0],
      axes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
    },
    views: views5,
    underDefinedIds: ['missing_1', 'missing_2'],
    removedDuplicates: 0,
    placements: optRes.placements.map((p) => ({ ...p, collided: true, outOfBounds: true })),
  });
  assert.ok(badReport.score < 85, `Expected low score < 85, got ${badReport.score}`);
  assert.equal(badReport.autoExportBlocked, true);
});

test('Industrial 14-Point Dimensioning Upgrade: PrecisionPolicy, FeatureDimensioner, Callouts (6x R2, 8x M8), Completeness, Redundancy, DatumSelection, and DrawingQualityAnalyzer Acceptance', async () => {
  const { DimensionPrecisionPolicy, applyDimensionPrecisionPolicy } = await import(
    './dimensioning/DimensionPrecisionPolicy.ts'
  );
  const { dimensionFeature } = await import('./dimensioning/FeatureDimensioner.ts');
  const { FeatureCalloutEngine } = await import('./dimensioning/FeatureCalloutEngine.ts');
  const { DimensionViewAssignmentEngine } = await import(
    './dimensioning/DimensionViewAssignmentEngine.ts'
  );
  const { SectionPreferredDimensionEngine } = await import(
    './dimensioning/SectionPreferredDimensionEngine.ts'
  );
  const { DatumSelectionEngine } = await import('./dimensioning/DatumSelectionEngine.ts');
  const { DimensionCompletenessValidator } = await import(
    './dimensioning/DimensionCompletenessValidator.ts'
  );
  const { DimensionRedundancyDetector } = await import(
    './dimensioning/DimensionRedundancyDetector.ts'
  );
  const { DrawingQualityAnalyzer, runProfessionalAcceptanceTest } = await import(
    './dimensioning/DrawingQualityAnalyzer.ts'
  );

  // 1. DimensionPrecisionPolicy: eliminate noisy 2-decimal numbers, fillets 0 dec, default 1 dec
  const policy = new DimensionPrecisionPolicy();
  assert.equal(policy.format(68.07, 'linear'), '68.1');
  assert.equal(policy.format(91.91, 'linear'), '91.9');
  assert.equal(policy.format(117.63, 'pcd'), '117.6');
  assert.equal(policy.format(1.6, 'fillet'), '2');
  assert.equal(policy.format(20.02, 'diameter'), '20');

  const polished = applyDimensionPrecisionPolicy([
    {
      id: 'n1',
      kind: 'LINEAR',
      view: 'FRONT',
      featureId: 'env',
      featureKind: 'planar',
      dofTag: 'extent:X',
      semanticKey: 'envelope:X',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 68.07,
      displayText: '68.07',
      anchorA: [0, 0],
      anchorB: [68.07, 0],
      orientation: 'HORIZ',
      preferredSides: ['BOTTOM'],
      isoRule: 'ISO',
      reason: 'test',
      chosenViewReason: 'FRONT',
    },
    {
      id: 'n2',
      kind: 'FILLET_CALLOUT',
      view: 'FRONT',
      featureId: 'fil_a',
      featureKind: 'fillet',
      dofTag: 'radius',
      semanticKey: 'fillet:R1.6',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 1.6,
      displayText: '6\u00D7 R1.6',
      anchorA: [0, 0],
      orientation: 'RADIAL',
      preferredSides: ['LEADER_NE'],
      isoRule: 'ISO',
      reason: 'test',
      chosenViewReason: 'FRONT',
    },
  ]);
  assert.equal(polished[0].displayText, '68.1');
  assert.equal(polished[0].valueMm, 68.1);
  assert.equal(polished[1].displayText, '6\u00D7 R2');
  assert.equal(polished[1].valueMm, 2);

  // 2. FeatureCalloutEngine: 4x Ø12 THRU, 6x R2, 8x M8, 4x Ø10 EQ.SP. ON PCD 115
  const views4: WireView[] = [
    makeBoxWireView('FRONT', FRONT_FRAME, 140, 30),
    makeBoxWireView('TOP', TOP_FRAME, 140, 100),
    makeBoxWireView('RIGHT', RIGHT_FRAME, 100, 30),
    makeBoxWireView('A-A', FRONT_FRAME, 140, 30, { section: true, source_view: 'FRONT' }),
  ];
  const bounds: Bounds6 = [-70, -50, 0, 70, 50, 30];
  const datumSys = new DatumSelectionEngine().selectDatums(
    [makePlanar(1, [0, 0, -1], [0, 0, 0], 14000, [-70, -50, 0], [70, 50, 0])],
    [],
    bounds
  );
  assert.equal(datumSys.datumA.letter, 'A');

  const calloutEngine = new FeatureCalloutEngine();
  const holeThruFeats = Array.from({ length: 4 }, (_, i) => ({
    id: `ht_${i}`,
    kind: 'hole' as const,
    holeSubtype: 'through' as const,
    faceIds: [10 + i],
    edgeIds: [100 + i],
    bodyId: 0,
    axisDir: [0, 0, 1] as [number, number, number],
    center3D: [-40 + i * 20, 0, 15] as [number, number, number],
    diameterMm: 12,
    radiusMm: 6,
    requiredDofs: ['diameter'],
    confidence: 0.95,
  }));
  const threadedFeats = Array.from({ length: 8 }, (_, i) => ({
    id: `m8_${i}`,
    kind: 'hole' as const,
    holeSubtype: 'threaded' as const,
    faceIds: [20 + i],
    edgeIds: [200 + i],
    bodyId: 0,
    axisDir: [0, 0, 1] as [number, number, number],
    center3D: [-35 + i * 10, 20, 15] as [number, number, number],
    diameterMm: 6.8,
    threadSpec: { designation: 'M8', nominalMm: 8, pitchMm: 1.25 },
    requiredDofs: ['diameter'],
    confidence: 0.95,
  }));
  const filletFeats = Array.from({ length: 6 }, (_, i) => ({
    id: `fil_${i}`,
    kind: 'fillet' as const,
    faceIds: [30 + i],
    edgeIds: [300 + i],
    bodyId: 0,
    center3D: [i * 5, 0, 30] as [number, number, number],
    fillet: { radiusMm: 2, count: 1, groupedFeatureIds: [] },
    requiredDofs: ['radius'],
    confidence: 0.9,
  }));

  const groupedOut = calloutEngine.generateFeatureCallouts(
    [...holeThruFeats, ...threadedFeats, ...filletFeats],
    views4,
    datumSys
  );
  const calloutTexts = groupedOut.calloutDimensions.map((d) => d.displayText);
  assert.ok(calloutTexts.includes('4\u00D7 \u00D812 THRU'), `Missing 4× Ø12 THRU in ${calloutTexts.join(' | ')}`);
  assert.ok(calloutTexts.includes('8\u00D7 M8 THRU') || calloutTexts.includes('8\u00D7 M8'), `Missing 8× M8 in ${calloutTexts.join(' | ')}`);
  assert.ok(calloutTexts.includes('6\u00D7 R2'), `Missing 6× R2 in ${calloutTexts.join(' | ')}`);

  // 3. FeatureDimensioner + SectionPreferredDimensionEngine (countersink + slot)
  const csinkFeat = {
    id: 'hole_cs1',
    kind: 'hole' as const,
    holeSubtype: 'countersink' as const,
    faceIds: [40],
    edgeIds: [400],
    bodyId: 0,
    axisDir: [0, 0, 1] as [number, number, number],
    center3D: [0, 0, 15] as [number, number, number],
    diameterMm: 10,
    depthMm: 18,
    countersink: { diameterMm: 18, angleDeg: 90, pilotDiameterMm: 10, pilotThrough: false },
    requiredDofs: ['diameter', 'depth'],
    isInternal: true,
    confidence: 0.95,
  };
  const slotFeat = {
    id: 'slot_1',
    kind: 'slot' as const,
    faceIds: [41],
    edgeIds: [401],
    bodyId: 0,
    planeNormal: [0, 0, 1] as [number, number, number],
    center3D: [25, 0, 22] as [number, number, number],
    widthMm: 12,
    lengthMm: 36,
    depthMm: 8,
    requiredDofs: ['width', 'length', 'depth'],
    isInternal: true,
    confidence: 0.92,
  };
  const csDims = dimensionFeature(csinkFeat, { views: views4, datumSystem: datumSys, bounds });
  const slotDims = dimensionFeature(slotFeat, { views: views4, datumSystem: datumSys, bounds });
  assert.ok(csDims.some((d) => d.kind === 'SECTION_DIAMETER' && d.view === 'A-A'));
  assert.ok(slotDims.some((d) => d.dofTag === 'width') && slotDims.some((d) => d.dofTag === 'depth' && d.view === 'A-A'));

  const secEngine = new SectionPreferredDimensionEngine();
  const secPreferred = secEngine.detectSectionPreferredDimensions([...csDims, ...slotDims], [csinkFeat, slotFeat]);
  assert.ok(secPreferred.length >= 3);

  // 4. DimensionViewAssignmentEngine + DimensionRedundancyDetector + DimensionCompletenessValidator
  const viewAssign = new DimensionViewAssignmentEngine();
  const assignedHole = viewAssign.assignDimensionToBestView(
    csDims.find((d) => d.kind === 'HOLE_CALLOUT')!,
    views4,
    { features: [csinkFeat], datumSystem: datumSys }
  );
  assert.equal(assignedHole.bestView, 'TOP');
  const assignedSec = viewAssign.assignDimensionToBestView(
    csDims.find((d) => d.kind === 'SECTION_DIAMETER')!,
    views4,
    { features: [csinkFeat], datumSystem: datumSys }
  );
  assert.equal(assignedSec.bestView, 'A-A');

  const redDetector = new DimensionRedundancyDetector();
  const duplicated = [
    ...csDims,
    ...slotDims,
    { ...slotDims[0], id: 'dup_slot_w' },
    {
      id: 'micro_junk',
      kind: 'BASELINE' as const,
      view: 'TOP',
      featureId: 'slot_1',
      featureKind: 'slot' as const,
      dofTag: 'micro',
      semanticKey: 'slot:1:micro',
      sourceFaceIds: [],
      sourceEdgeIds: [],
      valueMm: 0.1,
      displayText: '0.1',
      anchorA: [0, 0] as [number, number],
      anchorB: [0.1, 0] as [number, number],
      orientation: 'HORIZ' as const,
      preferredSides: ['TOP' as const],
      isoRule: 'ISO',
      reason: 'micro',
      chosenViewReason: 'TOP',
    },
  ];
  const redOut = redDetector.detectAndReduce(duplicated);
  assert.equal(redOut.report.duplicateDimensions.length, 1);
  assert.equal(redOut.report.unnecessaryDimensions.length, 1);

  const compValidator = new DimensionCompletenessValidator();
  const compReport = compValidator.validate({
    features: [csinkFeat, slotFeat],
    dimensions: redOut.dimensions,
    views: views4,
    datumSystem: datumSys,
  });
  assert.equal(compReport.coverageScore, 100);
  assert.equal(compReport.missingFeatures.length, 0);

  // 5. DrawingQualityAnalyzer + runProfessionalAcceptanceTest pass (>= 85) & block (< 85)
  const goodAcc = runProfessionalAcceptanceTest({
    views: views4,
    dimensions: [
      ...redOut.dimensions,
      {
        id: 'env_x',
        kind: 'LINEAR',
        view: 'FRONT',
        bestView: 'FRONT',
        featureId: 'planar:env',
        featureKind: 'planar',
        dofTag: 'extent:X',
        semanticKey: 'envelope:X',
        sourceFaceIds: [],
        sourceEdgeIds: [],
        valueMm: 140,
        displayText: '140',
        anchorA: [-70, -15],
        anchorB: [70, -15],
        orientation: 'HORIZ',
        preferredSides: ['BOTTOM'],
        isoRule: 'ISO',
        reason: 'Overall X',
        chosenViewReason: 'FRONT',
      },
      {
        id: 'dat_a',
        kind: 'DATUM',
        view: 'FRONT',
        bestView: 'FRONT',
        featureId: 'datum:A',
        featureKind: 'planar',
        dofTag: 'datum:A',
        semanticKey: 'datum:A',
        sourceFaceIds: [1],
        sourceEdgeIds: [],
        displayText: 'A',
        anchorA: [0, -15],
        orientation: 'DATUM',
        datumLetter: 'A',
        preferredSides: ['BOTTOM'],
        isoRule: 'ISO 5459',
        reason: 'Datum A',
        chosenViewReason: 'FRONT',
      },
    ],
    features: [csinkFeat, slotFeat],
    datumSystem: datumSys,
  });
  assert.ok(goodAcc.acceptanceReport.overallScore >= 85, `Expected >= 85, got ${goodAcc.acceptanceReport.overallScore}`);
  assert.equal(goodAcc.acceptanceReport.passed, true);
  assert.equal(goodAcc.acceptanceReport.exportBlocked, false);

  const analyzer = new DrawingQualityAnalyzer();
  const blockedAnalysis = analyzer.analyze({
    views: views4,
    dimensions: [],
    features: [csinkFeat, slotFeat],
    datumSystem: datumSys,
  });
  assert.ok(blockedAnalysis.overallScore < 85);
  assert.equal(blockedAnalysis.exportBlocked, true);

  // 6. fitSheet prefers feature dimensions at 1:1 over bounding-only fallback at 2:1
  const cilPath = path.join(process.cwd(), 'public', 'samples', 'Cilindro+.STEP');
  const cilBytes = await fs.readFile(cilPath).catch(() => null);
  if (cilBytes) {
    const cilSession = new ModelSession();
    const cilRes = await executeCadJob(
      {
        api_version: 'v2',
        operation: 'project',
        cad: { format: 'STEP', filename: 'Cilindro+.STEP', data_base64: Buffer.from(cilBytes).toString('base64') },
        views: ['FRONT', 'RIGHT', 'LEFT'],
        render_profile: 'technical',
        sheet_options: { width_mm: 420, height_mm: 297, scale: 'fit' },
        outputs: { mesh: false, box_animation: false, sheet: true },
      },
      process.cwd(),
      () => {},
      cilSession
    );
    assert.ok((cilRes.sheet?.scale ?? 0) <= 1, `Expected fitSheet scale <= 1 to keep feature dims, got ${cilRes.sheet?.scale}`);
    assert.ok(
      /DEEP|45°/.test(cilRes.sheet?.svg ?? ''),
      'Expected fitSheet SVG to preserve ISO feature callouts instead of falling back to bounding-only'
    );
  }
});


