import type { CorpusCategory, DrawingCorpusEntry } from './types.ts';
import { buildSyntheticFlangeStep } from './benchmarkSuite.ts';

export const CORPUS_CATEGORIES: readonly CorpusCategory[] = [
  'fori',
  'raccordi',
  'flange',
  'pattern',
  'valvole',
  'componenti_reali',
  'supporti',
  'alberi',
];

/**
 * Generates a valid ISO-10303-21 STEP AP214 closed MANIFOLD_SOLID_BREP for a rectangular plate
 * with rectangular or central cylindrical through-hole(s).
 */
export function buildSyntheticBlockWithHolesStep(
  width = 80,
  depth = 60,
  height = 16,
  holes: Array<{ cx: number; cy: number; r: number }> = [{ cx: 0, cy: 0, r: 10 }]
): Uint8Array {
  let idNum = 10;
  const nextId = () => `#${++idNum}`;
  const hw = width * 0.5;
  const hd = depth * 0.5;

  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('OrthoLearn Synthetic Plate ${holes.length}H'),'2;1');`,
    `FILE_NAME('plate_${holes.length}h.step','2026-01-01T00:00:00',('OrthoLearn'),('OrthoLearn'),'','','');`,
    `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));`,
    'ENDSEC;',
    'DATA;',
    `#1=APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3=PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4=PRODUCT('PLATE_${holes.length}','Plate_${holes.length}','',(#3));`,
    `#5=PRODUCT_DEFINITION_FORMATION('','',#4);`,
    `#6=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#7=PRODUCT_DEFINITION('design','',#5,#6);`,
    `#8=PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
    `#10=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));`,
  ];

  const unc = nextId();
  const repCtx = nextId();
  const ptOrigin = nextId();
  const dZ = nextId();
  const dX = nextId();
  const dY = nextId();
  const dNegX = nextId();
  const dNegY = nextId();
  const baseAxis = nextId();
  lines.push(
    `${unc}=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),#9,'distance_accuracy_value','confusion accuracy');`,
    `${repCtx}=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#9,#10))REPRESENTATION_CONTEXT('3D','3D'));`,
    `${ptOrigin}=CARTESIAN_POINT('',(0.,0.,0.));`,
    `${dZ}=DIRECTION('',(0.,0.,1.));`,
    `${dX}=DIRECTION('',(1.,0.,0.));`,
    `${dY}=DIRECTION('',(0.,1.,0.));`,
    `${dNegX}=DIRECTION('',(-1.,0.,0.));`,
    `${dNegY}=DIRECTION('',(0.,-1.,0.));`,
    `${baseAxis}=AXIS2_PLACEMENT_3D('',${ptOrigin},${dZ},${dX});`
  );

  // 8 box corner vertices: bottom (z=0): 0..3 CCW, top (z=height): 4..7 CCW
  const corners: Array<[number, number, number]> = [
    [-hw, -hd, 0],
    [hw, -hd, 0],
    [hw, hd, 0],
    [-hw, hd, 0],
    [-hw, -hd, height],
    [hw, -hd, height],
    [hw, hd, height],
    [-hw, hd, height],
  ];
  const verts = corners.map(([x, y, z]) => {
    const p = nextId();
    const v = nextId();
    lines.push(`${p}=CARTESIAN_POINT('',(${x.toFixed(4)},${y.toFixed(4)},${z.toFixed(4)}));`);
    lines.push(`${v}=VERTEX_POINT('',${p});`);
    return { p, v, xyz: [x, y, z] as [number, number, number] };
  });

  const makeLineEdge = (i0: number, i1: number) => {
    const a = verts[i0];
    const b = verts[i1];
    const dx = b.xyz[0] - a.xyz[0];
    const dy = b.xyz[1] - a.xyz[1];
    const dz = b.xyz[2] - a.xyz[2];
    const len = Math.hypot(dx, dy, dz);
    const dir = nextId();
    const vec = nextId();
    const ln = nextId();
    const ec = nextId();
    lines.push(
      `${dir}=DIRECTION('',(${(dx / len).toFixed(6)},${(dy / len).toFixed(6)},${(dz / len).toFixed(6)}));`,
      `${vec}=VECTOR('',${dir},1.);`,
      `${ln}=LINE('',${a.p},${vec});`,
      `${ec}=EDGE_CURVE('',${a.v},${b.v},${ln},.T.);`
    );
    return ec;
  };

  // Bottom edges (0-1, 1-2, 2-3, 3-0)
  const bEdges = [makeLineEdge(0, 1), makeLineEdge(1, 2), makeLineEdge(2, 3), makeLineEdge(3, 0)];
  // Top edges (4-5, 5-6, 6-7, 7-4)
  const tEdges = [makeLineEdge(4, 5), makeLineEdge(5, 6), makeLineEdge(6, 7), makeLineEdge(7, 4)];
  // Vertical edges (0-4, 1-5, 2-6, 3-7)
  const vEdges = [makeLineEdge(0, 4), makeLineEdge(1, 5), makeLineEdge(2, 6), makeLineEdge(3, 7)];

  const makeOrientedLoop = (pairs: Array<[string, boolean]>) => {
    const oIds = pairs.map(([ec, sense]) => {
      const oe = nextId();
      lines.push(`${oe}=ORIENTED_EDGE('',*,*,${ec},${sense ? '.T.' : '.F.'});`);
      return oe;
    });
    const lp = nextId();
    lines.push(`${lp}=EDGE_LOOP('',(${oIds.join(',')}));`);
    return lp;
  };

  const makePlanarSide = (pIdx: number, nDir: string, rDir: string, loop: string) => {
    const ax = nextId();
    const pl = nextId();
    const bnd = nextId();
    const fc = nextId();
    lines.push(
      `${ax}=AXIS2_PLACEMENT_3D('',${verts[pIdx].p},${nDir},${rDir});`,
      `${pl}=PLANE('',${ax});`,
      `${bnd}=FACE_OUTER_BOUND('',${loop},.T.);`,
      `${fc}=ADVANCED_FACE('',(${bnd}),${pl},.T.);`
    );
    return fc;
  };

  const faces: string[] = [];
  // 4 vertical side faces
  faces.push(makePlanarSide(0, dNegY, dX, makeOrientedLoop([[bEdges[0], true], [vEdges[1], true], [tEdges[0], false], [vEdges[0], false]])));
  faces.push(makePlanarSide(1, dX, dY, makeOrientedLoop([[bEdges[1], true], [vEdges[2], true], [tEdges[1], false], [vEdges[1], false]])));
  faces.push(makePlanarSide(2, dY, dNegX, makeOrientedLoop([[bEdges[2], true], [vEdges[3], true], [tEdges[2], false], [vEdges[2], false]])));
  faces.push(makePlanarSide(3, dNegX, dNegY, makeOrientedLoop([[bEdges[3], true], [vEdges[0], true], [tEdges[3], false], [vEdges[3], false]])));

  const botLoop = makeOrientedLoop([[bEdges[3], false], [bEdges[2], false], [bEdges[1], false], [bEdges[0], false]]);
  const topLoop = makeOrientedLoop([[tEdges[0], true], [tEdges[1], true], [tEdges[2], true], [tEdges[3], true]]);
  const botOuter = nextId();
  const topOuter = nextId();
  lines.push(
    `${botOuter}=FACE_OUTER_BOUND('',${botLoop},.T.);`,
    `${topOuter}=FACE_OUTER_BOUND('',${topLoop},.T.);`
  );
  const botBounds: string[] = [botOuter];
  const topBounds: string[] = [topOuter];

  const vZVec = nextId();
  lines.push(`${vZVec}=VECTOR('',${dZ},1.);`);

  for (const h of holes) {
    const makeCirc = (z: number, sense: boolean) => {
      const cPt = nextId();
      const cAx = nextId();
      const circ = nextId();
      const vPt = nextId();
      const vert = nextId();
      const ec = nextId();
      const oe = nextId();
      const lp = nextId();
      lines.push(
        `${cPt}=CARTESIAN_POINT('',(${h.cx.toFixed(4)},${h.cy.toFixed(4)},${z.toFixed(4)}));`,
        `${cAx}=AXIS2_PLACEMENT_3D('',${cPt},${dZ},${dX});`,
        `${circ}=CIRCLE('',${cAx},${h.r.toFixed(4)});`,
        `${vPt}=CARTESIAN_POINT('',(${(h.cx + h.r).toFixed(4)},${h.cy.toFixed(4)},${z.toFixed(4)}));`,
        `${vert}=VERTEX_POINT('',${vPt});`,
        `${ec}=EDGE_CURVE('',${vert},${vert},${circ},.T.);`,
        `${oe}=ORIENTED_EDGE('',*,*,${ec},${sense ? '.T.' : '.F.'});`,
        `${lp}=EDGE_LOOP('',(${oe}));`
      );
      return { cAx, vert, ec, lp };
    };
    const hb = makeCirc(0, true);
    const ht = makeCirc(height, false);
    const cylS = nextId();
    const sPt = nextId();
    const sLine = nextId();
    const sEdge = nextId();
    lines.push(
      `${cylS}=CYLINDRICAL_SURFACE('',${hb.cAx},${h.r.toFixed(4)});`,
      `${sPt}=CARTESIAN_POINT('',(${(h.cx + h.r).toFixed(4)},${h.cy.toFixed(4)},0.));`,
      `${sLine}=LINE('',${sPt},${vZVec});`,
      `${sEdge}=EDGE_CURVE('',${hb.vert},${ht.vert},${sLine},.T.);`
    );
    const cylLoop = makeOrientedLoop([[hb.ec, false], [sEdge, true], [ht.ec, true], [sEdge, false]]);
    const cylBnd = nextId();
    const cylFace = nextId();
    const bBnd = nextId();
    const tBnd = nextId();
    lines.push(
      `${cylBnd}=FACE_OUTER_BOUND('',${cylLoop},.T.);`,
      `${cylFace}=ADVANCED_FACE('',(${cylBnd}),${cylS},.F.);`,
      `${bBnd}=FACE_BOUND('',${hb.lp},.T.);`,
      `${tBnd}=FACE_BOUND('',${ht.lp},.T.);`
    );
    faces.push(cylFace);
    botBounds.push(bBnd);
    topBounds.push(tBnd);
  }

  const botAx = nextId();
  const topAx = nextId();
  const botPl = nextId();
  const topPl = nextId();
  const topPt = nextId();
  const botFc = nextId();
  const topFc = nextId();
  lines.push(
    `${topPt}=CARTESIAN_POINT('',(0.,0.,${height.toFixed(4)}));`,
    `${botAx}=AXIS2_PLACEMENT_3D('',${ptOrigin},${dZ},${dX});`,
    `${topAx}=AXIS2_PLACEMENT_3D('',${topPt},${dZ},${dX});`,
    `${botPl}=PLANE('',${botAx});`,
    `${topPl}=PLANE('',${topAx});`,
    `${botFc}=ADVANCED_FACE('',(${botBounds.join(',')}),${botPl},.F.);`,
    `${topFc}=ADVANCED_FACE('',(${topBounds.join(',')}),${topPl},.T.);`
  );
  faces.push(botFc, topFc);

  const shell = nextId();
  const solid = nextId();
  const brepRep = nextId();
  const shapeRep = nextId();
  lines.push(
    `${shell}=CLOSED_SHELL('',(${faces.join(',')}));`,
    `${solid}=MANIFOLD_SOLID_BREP('Plate_${holes.length}H',${shell});`,
    `${brepRep}=ADVANCED_BREP_SHAPE_REPRESENTATION('',(${baseAxis},${solid}),${repCtx});`,
    `${shapeRep}=SHAPE_DEFINITION_REPRESENTATION(#8,${brepRep});`,
    'ENDSEC;',
    'END-ISO-10303-21;'
  );
  return Buffer.from(lines.join('\n'), 'utf8');
}

/**
 * Generates a valid ISO-10303-21 STEP AP214 closed MANIFOLD_SOLID_BREP for a 3-stepped coaxial cylindrical shaft
 * (steps: R=14 z=0..28, R=22 z=28..72, R=16 z=72..100) with shared manifold edges.
 */
export function buildSyntheticSteppedShaft3Step(
  steps: Array<{ radius: number; length: number }> = [
    { radius: 14, length: 28 },
    { radius: 22, length: 44 },
    { radius: 16, length: 28 },
  ]
): Uint8Array {
  let idNum = 10;
  const nextId = () => `#${++idNum}`;
  const lines: string[] = [
    'ISO-10303-21;',
    'HEADER;',
    `FILE_DESCRIPTION(('OrthoLearn Synthetic Stepped Shaft'),'2;1');`,
    `FILE_NAME('stepped_shaft_3.step','2026-01-01T00:00:00',('OrthoLearn'),('OrthoLearn'),'','','');`,
    `FILE_SCHEMA(('AUTOMOTIVE_DESIGN { 1 0 10303 214 1 1 1 1 }'));`,
    'ENDSEC;',
    'DATA;',
    `#1=APPLICATION_CONTEXT('core data for automotive mechanical design processes');`,
    `#2=APPLICATION_PROTOCOL_DEFINITION('international standard','automotive_design',2000,#1);`,
    `#3=PRODUCT_CONTEXT('',#1,'mechanical');`,
    `#4=PRODUCT('SHAFT_3STEP','Shaft_3Step','',(#3));`,
    `#5=PRODUCT_DEFINITION_FORMATION('','',#4);`,
    `#6=PRODUCT_DEFINITION_CONTEXT('part definition',#1,'design');`,
    `#7=PRODUCT_DEFINITION('design','',#5,#6);`,
    `#8=PRODUCT_DEFINITION_SHAPE('','',#7);`,
    `#9=(LENGTH_UNIT()NAMED_UNIT(*)SI_UNIT(.MILLI.,.METRE.));`,
    `#10=(NAMED_UNIT(*)PLANE_ANGLE_UNIT()SI_UNIT($,.RADIAN.));`,
  ];

  const unc = nextId();
  const repCtx = nextId();
  const pt0 = nextId();
  const dZ = nextId();
  const dX = nextId();
  const vZ = nextId();
  const baseAx = nextId();
  lines.push(
    `${unc}=UNCERTAINTY_MEASURE_WITH_UNIT(LENGTH_MEASURE(1.E-06),#9,'distance_accuracy_value','confusion accuracy');`,
    `${repCtx}=(GEOMETRIC_REPRESENTATION_CONTEXT(3)GLOBAL_UNCERTAINTY_ASSIGNED_CONTEXT((${unc}))GLOBAL_UNIT_ASSIGNED_CONTEXT((#9,#10))REPRESENTATION_CONTEXT('3D','3D'));`,
    `${pt0}=CARTESIAN_POINT('',(0.,0.,0.));`,
    `${dZ}=DIRECTION('',(0.,0.,1.));`,
    `${dX}=DIRECTION('',(1.,0.,0.));`,
    `${vZ}=VECTOR('',${dZ},1.);`,
    `${baseAx}=AXIS2_PLACEMENT_3D('',${pt0},${dZ},${dX});`
  );

  const makeCirc = (z: number, r: number) => {
    const cPt = nextId();
    const cAx = nextId();
    const circ = nextId();
    const vPt = nextId();
    const vert = nextId();
    const ec = nextId();
    lines.push(
      `${cPt}=CARTESIAN_POINT('',(0.,0.,${z.toFixed(4)}));`,
      `${cAx}=AXIS2_PLACEMENT_3D('',${cPt},${dZ},${dX});`,
      `${circ}=CIRCLE('',${cAx},${r.toFixed(4)});`,
      `${vPt}=CARTESIAN_POINT('',(${r.toFixed(4)},0.,${z.toFixed(4)}));`,
      `${vert}=VERTEX_POINT('',${vPt});`,
      `${ec}=EDGE_CURVE('',${vert},${vert},${circ},.T.);`
    );
    return { cAx, vert, ec, z, r };
  };

  const makeSingleEdgeLoop = (ec: string, sense: boolean) => {
    const oe = nextId();
    const lp = nextId();
    lines.push(
      `${oe}=ORIENTED_EDGE('',*,*,${ec},${sense ? '.T.' : '.F.'});`,
      `${lp}=EDGE_LOOP('',(${oe}));`
    );
    return lp;
  };

  const faces: string[] = [];
  let zCur = 0;
  let prevTopRing: ReturnType<typeof makeCirc> | null = null;

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    const zNext = zCur + st.length;
    const botRing = makeCirc(zCur, st.radius);
    const topRing = makeCirc(zNext, st.radius);

    // Planar end or annular shoulder at zCur
    if (i === 0) {
      const botPl = nextId();
      const botLp = makeSingleEdgeLoop(botRing.ec, false);
      const botBnd = nextId();
      const botFc = nextId();
      lines.push(
        `${botPl}=PLANE('',${botRing.cAx});`,
        `${botBnd}=FACE_OUTER_BOUND('',${botLp},.T.);`,
        `${botFc}=ADVANCED_FACE('',(${botBnd}),${botPl},.F.);`
      );
      faces.push(botFc);
    } else if (prevTopRing) {
      const stepPl = nextId();
      lines.push(`${stepPl}=PLANE('',${botRing.cAx});`);
      if (st.radius > prevTopRing.r) {
        // Steps UP -> normal -Z (face sense .F.)
        const outLp = makeSingleEdgeLoop(botRing.ec, false);
        const inLp = makeSingleEdgeLoop(prevTopRing.ec, true);
        const bOuter = nextId();
        const bInner = nextId();
        const stepFc = nextId();
        lines.push(
          `${bOuter}=FACE_OUTER_BOUND('',${outLp},.T.);`,
          `${bInner}=FACE_BOUND('',${inLp},.T.);`,
          `${stepFc}=ADVANCED_FACE('',(${bOuter},${bInner}),${stepPl},.F.);`
        );
        faces.push(stepFc);
      } else {
        // Steps DOWN -> normal +Z (face sense .T.)
        const outLp = makeSingleEdgeLoop(prevTopRing.ec, true);
        const inLp = makeSingleEdgeLoop(botRing.ec, false);
        const bOuter = nextId();
        const bInner = nextId();
        const stepFc = nextId();
        lines.push(
          `${bOuter}=FACE_OUTER_BOUND('',${outLp},.T.);`,
          `${bInner}=FACE_BOUND('',${inLp},.T.);`,
          `${stepFc}=ADVANCED_FACE('',(${bOuter},${bInner}),${stepPl},.T.);`
        );
        faces.push(stepFc);
      }
    }

    // Cylindrical side face for this step
    const cylSurf = nextId();
    const sPt = nextId();
    const sLine = nextId();
    const sEdge = nextId();
    const oe1 = nextId();
    const oe2 = nextId();
    const oe3 = nextId();
    const oe4 = nextId();
    const cylLp = nextId();
    const cylBnd = nextId();
    const cylFc = nextId();
    lines.push(
      `${cylSurf}=CYLINDRICAL_SURFACE('',${botRing.cAx},${st.radius.toFixed(4)});`,
      `${sPt}=CARTESIAN_POINT('',(${st.radius.toFixed(4)},0.,${zCur.toFixed(4)}));`,
      `${sLine}=LINE('',${sPt},${vZ});`,
      `${sEdge}=EDGE_CURVE('',${botRing.vert},${topRing.vert},${sLine},.T.);`,
      `${oe1}=ORIENTED_EDGE('',*,*,${botRing.ec},.T.);`,
      `${oe2}=ORIENTED_EDGE('',*,*,${sEdge},.T.);`,
      `${oe3}=ORIENTED_EDGE('',*,*,${topRing.ec},.F.);`,
      `${oe4}=ORIENTED_EDGE('',*,*,${sEdge},.F.);`,
      `${cylLp}=EDGE_LOOP('',(${oe1},${oe2},${oe3},${oe4}));`,
      `${cylBnd}=FACE_OUTER_BOUND('',${cylLp},.T.);`,
      `${cylFc}=ADVANCED_FACE('',(${cylBnd}),${cylSurf},.T.);`
    );
    faces.push(cylFc);

    prevTopRing = topRing;
    zCur = zNext;
  }

  // Final top cap
  if (prevTopRing) {
    const topPl = nextId();
    const topLp = makeSingleEdgeLoop(prevTopRing.ec, true);
    const topBnd = nextId();
    const topFc = nextId();
    lines.push(
      `${topPl}=PLANE('',${prevTopRing.cAx});`,
      `${topBnd}=FACE_OUTER_BOUND('',${topLp},.T.);`,
      `${topFc}=ADVANCED_FACE('',(${topBnd}),${topPl},.T.);`
    );
    faces.push(topFc);
  }

  const shell = nextId();
  const solid = nextId();
  const brepRep = nextId();
  const shapeRep = nextId();
  lines.push(
    `${shell}=CLOSED_SHELL('',(${faces.join(',')}));`,
    `${solid}=MANIFOLD_SOLID_BREP('Shaft_3Step',${shell});`,
    `${brepRep}=ADVANCED_BREP_SHAPE_REPRESENTATION('',(${baseAx},${solid}),${repCtx});`,
    `${shapeRep}=SHAPE_DEFINITION_REPRESENTATION(#8,${brepRep});`,
    'ENDSEC;',
    'END-ISO-10303-21;'
  );
  return Buffer.from(lines.join('\n'), 'utf8');
}

export function buildSyntheticCorpusStep(
  builder: NonNullable<DrawingCorpusEntry['syntheticBuilder']>
): Uint8Array {
  switch (builder) {
    case 'flange_4':
      return buildSyntheticFlangeStep(4);
    case 'flange_6':
      return buildSyntheticFlangeStep(6);
    case 'flange_8':
      return buildSyntheticFlangeStep(8);
    case 'rect_pattern_4':
      return buildSyntheticBlockWithHolesStep(90, 70, 14, [
        { cx: -25, cy: -18, r: 5 },
        { cx: 25, cy: -18, r: 5 },
        { cx: 25, cy: 18, r: 5 },
        { cx: -25, cy: 18, r: 5 },
      ]);
    case 'stepped_shaft_fillet':
      return buildSyntheticFlangeStep(0, 32, 20, 4, 24);
    case 'through_hole_block':
      return buildSyntheticBlockWithHolesStep(60, 40, 20, [{ cx: 0, cy: 0, r: 9 }]);
    case 'stepped_shaft_3':
      return buildSyntheticSteppedShaft3Step();
  }
}

export const DRAWING_CORPUS: DrawingCorpusEntry[] = [
  {
    id: 'corpus_fori_pezzo_l',
    name: 'Staffa a L con foro passante',
    category: 'fori',
    source: 'dataset',
    datasetFile: 'Pezzo a L+.STEP',
    expectedCurveSignature: {
      minCurves: 12,
      maxCurves: 400,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.55,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 1,
      minHoles: 1,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT', 'TOP'], minStrokes: 10, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_fori_piastra_ciechi',
    name: 'Piastra con fori ciechi',
    category: 'fori',
    source: 'dataset',
    datasetFile: 'Piastra con fori ciechi+.STEP',
    expectedCurveSignature: {
      minCurves: 12,
      maxCurves: 500,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.7,
      maxSilhouetteRatio: 0.55,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 1,
      minHoles: 1,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT', 'TOP'], minStrokes: 10, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_fori_blocco_passante',
    name: 'Blocco parametrico con foro passante',
    category: 'fori',
    source: 'synthetic',
    syntheticBuilder: 'through_hole_block',
    expectedCurveSignature: {
      minCurves: 12,
      maxCurves: 250,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.6,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 1,
      minHoles: 1,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 8, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_raccordi_scala',
    name: 'Raccordo lineare a gradini (Scala)',
    category: 'raccordi',
    source: 'dataset',
    datasetFile: 'Scala+.STEP',
    expectedCurveSignature: {
      minCurves: 12,
      maxCurves: 400,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.5,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 0,
      minHoles: 0,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 10, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_raccordi_parallelepipedo',
    name: 'Blocco parallelepipedo con blend',
    category: 'raccordi',
    source: 'dataset',
    datasetFile: 'Parallelepipedo+.STEP',
    expectedCurveSignature: {
      minCurves: 10,
      maxCurves: 300,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.5,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 0,
      minHoles: 0,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 8, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_flangia_4',
    name: 'Flangia 4 fori su PCD',
    category: 'flange',
    source: 'synthetic',
    syntheticBuilder: 'flange_4',
    expectedCurveSignature: {
      minCurves: 18,
      maxCurves: 500,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.78,
      maxSilhouetteRatio: 0.75,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 4,
      minHoles: 4,
      minCylinders: 1,
      minPreservationRatio: 0.75,
      requirePatterns: true,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT', 'TOP'], minStrokes: 12, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_flangia_6',
    name: 'Flangia 6 fori su PCD',
    category: 'flange',
    source: 'synthetic',
    syntheticBuilder: 'flange_6',
    expectedCurveSignature: {
      minCurves: 22,
      maxCurves: 650,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.8,
      maxSilhouetteRatio: 0.75,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 6,
      minHoles: 6,
      minCylinders: 1,
      minPreservationRatio: 0.75,
      requirePatterns: true,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 14, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_pattern_rect_4',
    name: 'Piastra pattern rettangolare 4 fori',
    category: 'pattern',
    source: 'synthetic',
    syntheticBuilder: 'rect_pattern_4',
    expectedCurveSignature: {
      minCurves: 20,
      maxCurves: 400,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.6,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 4,
      minHoles: 4,
      minCylinders: 0,
      minPreservationRatio: 0.75,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 12, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_valvola_1',
    name: 'Corpo Valvola 1',
    category: 'valvole',
    source: 'dataset',
    datasetFile: 'Componente valvola 1.STEP',
    expectedCurveSignature: {
      minCurves: 24,
      maxCurves: 1600,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.7,
      maxSilhouetteRatio: 0.75,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 2,
      minHoles: 1,
      minCylinders: 1,
      minPreservationRatio: 0.7,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 16, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_valvola_2',
    name: 'Corpo Valvola 2',
    category: 'valvole',
    source: 'dataset',
    datasetFile: 'componente valvola 2.STEP',
    expectedCurveSignature: {
      minCurves: 24,
      maxCurves: 1800,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.7,
      maxSilhouetteRatio: 0.75,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 2,
      minHoles: 1,
      minCylinders: 1,
      minPreservationRatio: 0.7,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 16, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_reali_cilindro',
    name: 'Cilindro Ø40×60',
    category: 'componenti_reali',
    source: 'dataset',
    datasetFile: 'Cilindro+.STEP',
    expectedCurveSignature: {
      minCurves: 6,
      maxCurves: 180,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.78,
      maxSilhouetteRatio: 0.85,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 1,
      minHoles: 0,
      minCylinders: 1,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 6, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_reali_piano_inclinato',
    name: 'Componente con piano inclinato / cono',
    category: 'componenti_reali',
    source: 'dataset',
    datasetFile: 'pezzo con piano inclinato+.STEP',
    expectedCurveSignature: {
      minCurves: 10,
      maxCurves: 300,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.6,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 0,
      minHoles: 0,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT'], minStrokes: 8, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
  },
  {
    id: 'corpus_supporto_l',
    name: 'Supporto a L con foro funzionale',
    category: 'supporti',
    source: 'dataset',
    datasetFile: 'Pezzo a L+.STEP',
    expectedCurveSignature: {
      minCurves: 12,
      maxCurves: 400,
      minOwnershipRatio: 0.7,
      maxHiddenRatio: 0.65,
      maxSilhouetteRatio: 0.55,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 1,
      minHoles: 1,
      minCylinders: 0,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT', 'TOP'], minStrokes: 10, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
    expectedDimensionSpec: { minDimensions: 3, requireZeroDuplicates: true, requireDatums: true, minDimensionScore: 70 },
  },
  {
    id: 'corpus_albero_gradini_3',
    name: 'Albero a 3 gradini coassiali',
    category: 'alberi',
    source: 'synthetic',
    syntheticBuilder: 'stepped_shaft_3',
    expectedCurveSignature: {
      minCurves: 8,
      maxCurves: 350,
      minOwnershipRatio: 0.75,
      maxHiddenRatio: 0.7,
      maxSilhouetteRatio: 0.85,
      minViews: 6,
    },
    expectedFeatureSignature: {
      minFeatures: 3,
      minHoles: 0,
      minCylinders: 3,
      minPreservationRatio: 0.8,
    },
    expectedSvgSpec: { mustContainViews: ['FRONT', 'TOP'], minStrokes: 8, requireValidXml: true },
    expectedPdfSpec: { requirePdfHeader: true, minBytes: 400 },
    expectedDimensionSpec: { minDimensions: 4, requireZeroDuplicates: true, requireDatums: true, minDimensionScore: 70 },
  },
];
