import { parentPort, isMainThread } from 'node:worker_threads';
import initOC from 'replicad-opencascadejs';
import type {
  Accuracy,
  Bounds6,
  Curve2D,
  FeatureRecord,
  MeshData,
  MeshFaceInfo,
  ProjectedPiece,
  Semantic,
  SourceRef,
  TeachingFrame,
  Vec2,
  Vec3,
  ViewFrame,
  Visibility,
} from '../types.ts';
import type { ConeFeature, CylinderFeature, RawMesh } from '../stepLoader.ts';
import { extractConeFeatures } from '../stepLoader.ts';
import { add3, cross3, dirWorldToTeaching, dot3, mul3, norm3, sub3, worldToTeaching } from '../frames.ts';
import { curve2DLength, evalCurve2D, normalizeAngle0to2Pi, sampleCurve2D } from '../geometry/exactCurve.ts';
import { deterministicId } from '../geometry/sourceProvenance.ts';
import { reconstructClosedLoops2D } from '../sectionCap.ts';
import type { CutPolygon2D, SourceEdgeDescriptor } from './projectionBackend.ts';

interface StoredModel {
  handleId: string;
  shape: any;
  bounds: Bounds6;
  rawMesh: RawMesh;
  edgeIndex: SourceEdgeDescriptor[];
  featureRecords: FeatureRecord[];
  unsupportedFaces: number[];
  sourceUnitDetected: string;
}

let ocInstancePromise: Promise<any> | null = null;
const models = new Map<string, StoredModel>();
let handleSeq = 0;

async function getOc(): Promise<any> {
  if (!ocInstancePromise) {
    ocInstancePromise = initOC();
  }
  return ocInstancePromise;
}

function safeDelete(obj: any): void {
  try {
    if (obj && typeof obj.delete === 'function' && (!obj.isDeleted || !obj.isDeleted())) {
      obj.delete();
    }
  } catch {
    // ignore WASM double-delete
  }
}

function canonicalDir(d: Vec3): Vec3 {
  const len = norm3(d);
  if (len <= 1e-12) return [0, 0, 1];
  let u: Vec3 = [d[0] / len, d[1] / len, d[2] / len];
  if (
    u[0] < -1e-6 ||
    (Math.abs(u[0]) <= 1e-6 && u[1] < -1e-6) ||
    (Math.abs(u[0]) <= 1e-6 && Math.abs(u[1]) <= 1e-6 && u[2] < 0)
  ) {
    u = [-u[0], -u[1], -u[2]];
  }
  return u;
}

function detectStepUnitString(bytes: Uint8Array): string {
  const headerSlice = Buffer.from(bytes.subarray(0, Math.min(bytes.length, 32768))).toString('latin1').toUpperCase();
  if (headerSlice.includes("'INCH'") || headerSlice.includes('"INCH"')) return 'INCH';
  if (headerSlice.includes("'FOOT'") || headerSlice.includes("'FEET'")) return 'FOOT';
  if (headerSlice.includes('.CENTI.') || headerSlice.includes('CENTIMETRE')) return 'CENTIMETRE';
  if (headerSlice.includes('.MILLI.') || headerSlice.includes('MILLIMETRE')) return 'MILLIMETRE';
  if (headerSlice.includes('.METRE.')) return 'METRE';
  return 'UNKNOWN';
}

function quant3Key(p: Vec3): string {
  return `${Math.round(p[0] * 2000)},${Math.round(p[1] * 2000)},${Math.round(p[2] * 2000)}`;
}

function edgeEndKey(a: Vec3, b: Vec3): string {
  const ka = quant3Key(a);
  const kb = quant3Key(b);
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`;
}

function proj2D(p: Vec3, vf: ViewFrame): Vec2 {
  const d = sub3(p, vf.origin);
  return [dot3(d, vf.right), dot3(d, vf.up)];
}

function extractTriangulationAndBrep(
  oc: any,
  shape: any,
  deflMm: number
): {
  rawMesh: RawMesh;
  bounds: Bounds6;
  featureRecords: FeatureRecord[];
  unsupportedFaces: number[];
  edgeIndex: SourceEdgeDescriptor[];
} {
  const box = new oc.Bnd_Box();
  oc.BRepBndLib.Add(shape, box, false);
  let bounds: Bounds6 = [0, 0, 0, 0, 0, 0];
  try {
    const cmin = box.CornerMin();
    const cmax = box.CornerMax();
    bounds = [cmin.X(), cmin.Y(), cmin.Z(), cmax.X(), cmax.Y(), cmax.Z()];
    safeDelete(cmin);
    safeDelete(cmax);
  } finally {
    safeDelete(box);
  }

  const maxSpan = Math.max(bounds[3] - bounds[0], bounds[4] - bounds[1], bounds[5] - bounds[2], 1);
  const effDefl = Math.max(0.015, Math.min(0.18, deflMm > 0 ? deflMm : maxSpan * 0.0008));

  const mesher = new oc.BRepMesh_IncrementalMesh(shape, effDefl, false, 0.45, false);
  safeDelete(mesher);

  const posList: number[] = [];
  const idxList: number[] = [];
  const faces: Array<{ first: number; last: number }> = [];
  const faceBodyIds: number[] = [];
  const coneFaceIndices: number[] = [];
  const unsupportedFaces: number[] = [];
  const featureRecords: FeatureRecord[] = [];
  const rawCylinders: Array<CylinderFeature & { angles: number[]; faceIds: number[] }> = [];

  // Map each TopoDS_Face hash/index using solids first, then free faces
  interface FaceEntry {
    face: any;
    bodyId: number;
  }
  const faceEntries: FaceEntry[] = [];
  const seenFaces: any[] = [];
  const addUniqueFace = (face: any, bodyId: number): boolean => {
    for (let i = 0; i < seenFaces.length; i++) {
      if (face.IsSame(seenFaces[i])) return false;
    }
    seenFaces.push(face);
    faceEntries.push({ face, bodyId });
    return true;
  };

  let bodyCount = 0;
  const solidExp = new oc.TopExp_Explorer(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_SOLID,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE
  );
  try {
    while (solidExp.More()) {
      const solid = solidExp.Current();
      const bid = bodyCount++;
      const fExp = new oc.TopExp_Explorer(
        solid,
        oc.TopAbs_ShapeEnum.TopAbs_FACE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      );
      try {
        while (fExp.More()) {
          const face = oc.TopoDS.Face(fExp.Current());
          if (!addUniqueFace(face, bid)) safeDelete(face);
          fExp.Next();
        }
      } finally {
        safeDelete(fExp);
      }
      safeDelete(solid);
      solidExp.Next();
    }
  } finally {
    safeDelete(solidExp);
  }

  // Fallback for open shells / free faces not inside any TopAbs_SOLID
  const freeExp = new oc.TopExp_Explorer(
    shape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE
  );
  try {
    while (freeExp.More()) {
      const face = oc.TopoDS.Face(freeExp.Current());
      if (!addUniqueFace(face, Math.max(0, bodyCount === 0 ? 0 : bodyCount))) {
        safeDelete(face);
      } else if (bodyCount === 0) {
        bodyCount = 1;
      }
      freeExp.Next();
    }
  } finally {
    safeDelete(freeExp);
  }

  const edgeAccum = new Map<
    string,
    { p0: Vec3; p1: Vec3; pMid: Vec3; curveType: string; faceIds: Set<number> }
  >();

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (let fid = 0; fid < faceEntries.length; fid++) {
    const { face, bodyId } = faceEntries[fid];
    const loc = new oc.TopLoc_Location();
    let tri: any = null;
    try {
      tri = oc.BRep_Tool.Triangulation(face, loc, 0);
      const triFirst = idxList.length / 3;
      const faceVerts: Vec3[] = [];
      let faceNormalSample: Vec3 | null = null;
      let faceCentroidSample: Vec3 | null = null;

      if (tri && tri.NbNodes() > 0 && tri.NbTriangles() > 0) {
        const nbN = tri.NbNodes();
        const nbT = tri.NbTriangles();
        const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
        const trsf = loc.Transformation();
        const isIdentity = loc.IsIdentity();
        const baseV = posList.length / 3;

        for (let i = 1; i <= nbN; i++) {
          const p = tri.Node(i);
          if (!isIdentity) p.Transform(trsf);
          const x = p.X(),
            y = p.Y(),
            z = p.Z();
          safeDelete(p);
          posList.push(x, y, z);
          faceVerts.push([x, y, z]);
          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (z < minZ) minZ = z;
          if (x > maxX) maxX = x;
          if (y > maxY) maxY = y;
          if (z > maxZ) maxZ = z;
        }
        safeDelete(trsf);

        for (let t = 1; t <= nbT; t++) {
          const triangle = tri.Triangle(t);
          const n0 = triangle.Value(1) - 1;
          const n1 = triangle.Value(2) - 1;
          const n2 = triangle.Value(3) - 1;
          safeDelete(triangle);
          if (reversed) {
            idxList.push(baseV + n0, baseV + n2, baseV + n1);
          } else {
            idxList.push(baseV + n0, baseV + n1, baseV + n2);
          }
          if (!faceNormalSample && n0 < faceVerts.length && n1 < faceVerts.length && n2 < faceVerts.length) {
            const a = faceVerts[n0];
            const b = reversed ? faceVerts[n2] : faceVerts[n1];
            const c = reversed ? faceVerts[n1] : faceVerts[n2];
            const cr = cross3(sub3(b, a), sub3(c, a));
            const len = norm3(cr);
            if (len > 1e-10) {
              faceNormalSample = [cr[0] / len, cr[1] / len, cr[2] / len];
              faceCentroidSample = [(a[0] + b[0] + c[0]) / 3, (a[1] + b[1] + c[1]) / 3, (a[2] + b[2] + c[2]) / 3];
            }
          }
        }
        const triLast = idxList.length / 3 - 1;
        faces.push({ first: triFirst, last: triLast });
        faceBodyIds.push(bodyId);
      } else {
        faces.push({ first: triFirst, last: triFirst - 1 });
        faceBodyIds.push(bodyId);
        unsupportedFaces.push(fid);
      }

      // Inspect analytical B-Rep surface descriptor
      const surf = new oc.BRepAdaptor_Surface(face, true);
      try {
        const st = surf.GetType();
        if (st === oc.GeomAbs_SurfaceType.GeomAbs_Cylinder && faceVerts.length >= 3) {
          const gc = surf.Cylinder();
          const ax = gc.Axis();
          const locP = ax.Location();
          const dirD = ax.Direction();
          const radius = gc.Radius();
          const rawAxisPt: Vec3 = [locP.X(), locP.Y(), locP.Z()];
          const u = canonicalDir([dirD.X(), dirD.Y(), dirD.Z()]);
          safeDelete(locP);
          safeDelete(dirD);
          safeDelete(ax);
          safeDelete(gc);

          const pDot = dot3(rawAxisPt, u);
          const axisPoint: Vec3 = sub3(rawAxisPt, mul3(u, pDot));

          // Basis perpendicular to u to measure angular sweep & axial span from face vertices
          const ref: Vec3 = Math.abs(u[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
          const c1 = cross3(u, ref);
          const l1 = norm3(c1);
          const e1: Vec3 = [c1[0] / l1, c1[1] / l1, c1[2] / l1];
          const e2 = cross3(u, e1);

          let sMin = Infinity,
            sMax = -Infinity;
          const angles: number[] = [];
          for (const v of faceVerts) {
            const s = dot3(v, u);
            if (s < sMin) sMin = s;
            if (s > sMax) sMax = s;
            const d = sub3(v, axisPoint);
            let ang = Math.atan2(dot3(d, e2), dot3(d, e1));
            if (ang < 0) ang += Math.PI * 2;
            angles.push(ang);
          }
          angles.sort((a, b) => a - b);
          let maxGap = angles[0] + Math.PI * 2 - angles[angles.length - 1];
          for (let i = 1; i < angles.length; i++) {
            const g = angles[i] - angles[i - 1];
            if (g > maxGap) maxGap = g;
          }
          const sweepRad = Math.max(0, Math.PI * 2 - maxGap);

          // Exact bore vs boss check using BRepGProp_Face.Normal
          let isBore = false;
          try {
            const gf = new oc.BRepGProp_Face(face);
            const uMid = (surf.FirstUParameter() + surf.LastUParameter()) * 0.5;
            const vMid = (surf.FirstVParameter() + surf.LastVParameter()) * 0.5;
            const gp = new oc.gp_Pnt();
            const gn = new oc.gp_Vec();
            gf.Normal(uMid, vMid, gp, gn);
            const pt: Vec3 = [gp.X(), gp.Y(), gp.Z()];
            const nrm: Vec3 = [gn.X(), gn.Y(), gn.Z()];
            safeDelete(gp);
            safeDelete(gn);
            safeDelete(gf);
            const sPt = dot3(pt, u);
            const rad = sub3(pt, add3(axisPoint, mul3(u, sPt)));
            isBore = dot3(nrm, rad) < 0;
          } catch {
            if (faceNormalSample && faceCentroidSample) {
              const sCent = dot3(faceCentroidSample, u);
              const rad = sub3(faceCentroidSample, add3(axisPoint, mul3(u, sCent)));
              isBore = dot3(faceNormalSample, rad) < 0;
            }
          }

          if (radius >= 0.1 && sMax - sMin >= 0.02) {
            rawCylinders.push({
              axisPoint,
              axisDir: u,
              radius,
              sMin,
              sMax,
              sweepRad,
              isFull: sweepRad >= (332 * Math.PI) / 180,
              isBore,
              isInterrupted: sweepRad < (332 * Math.PI) / 180,
              angles,
              faceIds: [fid],
            });
          }
        } else if (st === oc.GeomAbs_SurfaceType.GeomAbs_Cone) {
          coneFaceIndices.push(fid);
        } else if (st === oc.GeomAbs_SurfaceType.GeomAbs_Sphere) {
          const sp = surf.Sphere();
          const locP = sp.Location();
          const r = sp.Radius();
          featureRecords.push({
            id: `sphere:${fid}`,
            kind: 'sphere',
            faceIds: [fid],
            axisPoint: [locP.X(), locP.Y(), locP.Z()],
            radius: r,
            confidence: 0.99,
            sourceEvidence: 'OCCT_BREP',
          });
          safeDelete(locP);
          safeDelete(sp);
        } else if (st === oc.GeomAbs_SurfaceType.GeomAbs_Torus) {
          featureRecords.push({
            id: `torus:${fid}`,
            kind: 'torus',
            faceIds: [fid],
            confidence: 0.98,
            sourceEvidence: 'OCCT_BREP',
          });
        } else if (
          st === oc.GeomAbs_SurfaceType.GeomAbs_BSplineSurface ||
          st === oc.GeomAbs_SurfaceType.GeomAbs_BezierSurface
        ) {
          featureRecords.push({
            id: `bspline:${fid}`,
            kind: 'bspline',
            faceIds: [fid],
            confidence: 0.95,
            sourceEvidence: 'OCCT_BREP',
          });
        } else if (st === oc.GeomAbs_SurfaceType.GeomAbs_OtherSurface) {
          unsupportedFaces.push(fid);
        }
      } finally {
        safeDelete(surf);
      }

      // Collect boundary edges of this face for 3D provenance matching
      const eExp = new oc.TopExp_Explorer(
        face,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      );
      try {
        while (eExp.More()) {
          const edge = oc.TopoDS.Edge(eExp.Current());
          try {
            const cur = new oc.BRepAdaptor_Curve(edge);
            try {
              const u0 = cur.FirstParameter();
              const u1 = cur.LastParameter();
              if (Number.isFinite(u0) && Number.isFinite(u1) && Math.abs(u1 - u0) > 1e-8) {
                const gp0 = cur.Value(u0);
                const gp1 = cur.Value(u1);
                const gpMid = cur.Value((u0 + u1) * 0.5);
                const p0: Vec3 = [gp0.X(), gp0.Y(), gp0.Z()];
                const p1: Vec3 = [gp1.X(), gp1.Y(), gp1.Z()];
                const pMid: Vec3 = [gpMid.X(), gpMid.Y(), gpMid.Z()];
                safeDelete(gp0);
                safeDelete(gp1);
                safeDelete(gpMid);
                const ek = `${edgeEndKey(p0, p1)}|${quant3Key(pMid)}`;
                let entry = edgeAccum.get(ek);
                if (!entry) {
                  const ct = cur.GetType();
                  const ctName =
                    ct === oc.GeomAbs_CurveType.GeomAbs_Line
                      ? 'LINE'
                      : ct === oc.GeomAbs_CurveType.GeomAbs_Circle
                        ? 'CIRCLE'
                        : ct === oc.GeomAbs_CurveType.GeomAbs_Ellipse
                          ? 'ELLIPSE'
                          : ct === oc.GeomAbs_CurveType.GeomAbs_BSplineCurve
                            ? 'BSPLINE'
                            : 'OTHER';
                  entry = { p0, p1, pMid, curveType: ctName, faceIds: new Set<number>() };
                  edgeAccum.set(ek, entry);
                }
                entry.faceIds.add(fid);
              }
            } finally {
              safeDelete(cur);
            }
          } finally {
            safeDelete(edge);
          }
          eExp.Next();
        }
      } finally {
        safeDelete(eExp);
      }
    } finally {
      safeDelete(loc);
    }
  }

  for (const f of seenFaces) safeDelete(f);

  // Merge split cylindrical faces sharing exact 3D B-Rep axis & radius
  const mergedCyls: Array<CylinderFeature & { angles: number[]; faceIds: number[] }> = [];
  for (const cyl of rawCylinders) {
    let matched = false;
    for (const target of mergedCyls) {
      if (Math.abs(dot3(cyl.axisDir, target.axisDir)) < 0.9998) continue;
      const perpDist = norm3(sub3(cyl.axisPoint, target.axisPoint));
      const tol = Math.max(0.03, 0.005 * Math.min(cyl.radius, target.radius));
      if (perpDist > tol || Math.abs(cyl.radius - target.radius) > tol) continue;
      if (cyl.isBore !== target.isBore) continue;
      const axialBridge = Math.max(0.35, Math.min(cyl.radius * 0.25, 2.5));
      if (cyl.sMax < target.sMin - axialBridge || cyl.sMin > target.sMax + axialBridge) continue;

      target.sMin = Math.min(target.sMin, cyl.sMin);
      target.sMax = Math.max(target.sMax, cyl.sMax);
      target.angles.push(...cyl.angles);
      target.angles.sort((a, b) => a - b);
      for (const fid of cyl.faceIds) {
        if (!target.faceIds.includes(fid)) target.faceIds.push(fid);
      }
      let maxGap = target.angles[0] + Math.PI * 2 - target.angles[target.angles.length - 1];
      for (let i = 1; i < target.angles.length; i++) {
        const g = target.angles[i] - target.angles[i - 1];
        if (g > maxGap) maxGap = g;
      }
      target.sweepRad = Math.max(0, Math.PI * 2 - maxGap);
      target.isFull = target.sweepRad >= (332 * Math.PI) / 180;
      target.isInterrupted = target.sweepRad < (332 * Math.PI) / 180;
      matched = true;
      break;
    }
    if (!matched) mergedCyls.push(cyl);
  }

  const cylinders: CylinderFeature[] = mergedCyls.map(({ angles: _a, ...rest }, idx) => ({
    ...rest,
    id: `cyl:${idx}`,
  }));

  const positions = Float64Array.from(posList);
  const indices = Uint32Array.from(idxList);
  const coneSubsetFaces = coneFaceIndices.map((fid) => faces[fid]);
  const cones: ConeFeature[] =
    coneSubsetFaces.length > 0
      ? extractConeFeatures(positions, indices, coneSubsetFaces).map((c, idx) => ({
          ...c,
          id: `cone:${idx}`,
          faceIds: (c.faceIds ?? []).map((subIdx) => coneFaceIndices[subIdx] ?? subIdx),
        }))
      : [];

  if (Number.isFinite(minX) && bounds[3] - bounds[0] <= 0) {
    bounds = [minX, minY, minZ, maxX, maxY, maxZ];
  }

  const edgeIndex: SourceEdgeDescriptor[] = Array.from(edgeAccum.values()).map((e, edgeId) => ({
    edgeId,
    faceIds: Array.from(e.faceIds).sort((a, b) => a - b),
    p0: e.p0,
    p1: e.p1,
    pMid: e.pMid,
    curveType: e.curveType,
  }));

  const rawMesh: RawMesh = {
    positions,
    indices,
    faces,
    faceBodyIds,
    bodyCount: Math.max(1, bodyCount),
    bounds,
    cylinders,
    cones,
    deflectionMm: effDefl,
  };

  return {
    rawMesh,
    bounds,
    featureRecords,
    unsupportedFaces: Array.from(new Set(unsupportedFaces)),
    edgeIndex,
  };
}

function matchProjectedSource(
  modelId: string,
  p0: Vec2,
  pMid: Vec2,
  p1: Vec2,
  projectedEdges: Array<{
    edgeId: number;
    faceIds: number[];
    p0: Vec2;
    pMid: Vec2;
    p1: Vec2;
    minX: number;
    maxX: number;
    minY: number;
    maxY: number;
  }>,
  tolMm: number,
  semantic: Semantic
): SourceRef {
  const qMinX = Math.min(p0[0], pMid[0], p1[0]) - tolMm;
  const qMaxX = Math.max(p0[0], pMid[0], p1[0]) + tolMm;
  const qMinY = Math.min(p0[1], pMid[1], p1[1]) - tolMm;
  const qMaxY = Math.max(p0[1], pMid[1], p1[1]) + tolMm;

  let bestEdgeId = -1;
  let bestFaces: number[] = [];
  let bestErr = tolMm;

  for (let i = 0; i < projectedEdges.length; i++) {
    const e = projectedEdges[i];
    if (e.maxX < qMinX || e.minX > qMaxX || e.maxY < qMinY || e.minY > qMaxY) continue;
    const dMid = Math.hypot(e.pMid[0] - pMid[0], e.pMid[1] - pMid[1]);
    if (dMid > tolMm) continue;
    const dDir = Math.max(
      Math.hypot(e.p0[0] - p0[0], e.p0[1] - p0[1]),
      Math.hypot(e.p1[0] - p1[0], e.p1[1] - p1[1])
    );
    const dRev = Math.max(
      Math.hypot(e.p0[0] - p1[0], e.p0[1] - p1[1]),
      Math.hypot(e.p1[0] - p0[0], e.p1[1] - p0[1])
    );
    const err = Math.max(dMid, Math.min(dDir, dRev));
    if (err <= bestErr) {
      bestErr = err;
      bestEdgeId = e.edgeId;
      bestFaces = e.faceIds;
    }
  }

  if (bestEdgeId >= 0) {
    return {
      modelId,
      bodyId: 'body:0',
      placementId: 'world',
      edgeId: `edge:${bestEdgeId}`,
      faceIds: bestFaces.map((f) => `face:${f}`),
      featureIds: [],
      sourceKind: semantic === 'OUTLINE' ? 'SILHOUETTE' : semantic === 'SECTION_CUT' ? 'CUT' : 'EDGE',
    };
  }
  return {
    modelId,
    bodyId: 'body:0',
    placementId: 'world',
    faceIds: [],
    featureIds: [],
    sourceKind: semantic === 'OUTLINE' ? 'SILHOUETTE' : semantic === 'SECTION_CUT' ? 'CUT' : 'EDGE',
    unresolvedReason: semantic === 'OUTLINE' ? 'hlr_apparent_silhouette' : 'hlr_projected_edge',
  };
}

function chooseArcSweepByMidpoint(
  evalAtAngle: (ang: number) => Vec2,
  a0: number,
  a1: number,
  pMid: Vec2
): number {
  const twoPi = Math.PI * 2;
  let ccw = ((a1 - a0) % twoPi + twoPi) % twoPi;
  if (ccw < 1e-7) ccw = twoPi;
  let cw = ccw - twoPi;
  if (Math.abs(cw) < 1e-7) cw = -twoPi;
  const mCcw = evalAtAngle(a0 + ccw * 0.5);
  const mCw = evalAtAngle(a0 + cw * 0.5);
  const dCcw = Math.hypot(mCcw[0] - pMid[0], mCcw[1] - pMid[1]);
  const dCw = Math.hypot(mCw[0] - pMid[0], mCw[1] - pMid[1]);
  return dCcw <= dCw ? ccw : cw;
}

function extractCurve2DFromHlrEdge(
  oc: any,
  edge: any,
  viewTol: number
): {
  curve2D: Curve2D;
  accuracy: Accuracy;
  p0: Vec2;
  pMid: Vec2;
  p1: Vec2;
} | null {
  try {
    oc.BRepLib.BuildCurve3d(edge, 1e-5, oc.GeomAbs_Shape.GeomAbs_C1, 14, 0);
  } catch {
    // edge may already carry 3D curve
  }
  const cur = new oc.BRepAdaptor_Curve(edge);
  try {
    const u0 = cur.FirstParameter();
    const u1 = cur.LastParameter();
    if (!Number.isFinite(u0) || !Number.isFinite(u1) || Math.abs(u1 - u0) <= 1e-9) return null;

    const reversed = edge.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const ua = reversed ? u1 : u0;
    const ub = reversed ? u0 : u1;
    const uMid = (ua + ub) * 0.5;

    const gpA = cur.Value(ua);
    const gpMid = cur.Value(uMid);
    const gpB = cur.Value(ub);
    const p0: Vec2 = [gpA.X(), gpA.Y()];
    const pMid: Vec2 = [gpMid.X(), gpMid.Y()];
    const p1: Vec2 = [gpB.X(), gpB.Y()];
    safeDelete(gpA);
    safeDelete(gpMid);
    safeDelete(gpB);

    const cType = cur.GetType();
    if (cType === oc.GeomAbs_CurveType.GeomAbs_Line) {
      if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < 1e-6) return null;
      const curve2D: Curve2D = { kind: 'LINE', a: p0, b: p1 };
      return { curve2D, accuracy: { kind: 'ANALYTIC' }, p0, pMid, p1 };
    }

    if (cType === oc.GeomAbs_CurveType.GeomAbs_Circle) {
      const gc = cur.Circle();
      const loc = gc.Location();
      const r = gc.Radius();
      const center: Vec2 = [loc.X(), loc.Y()];
      safeDelete(loc);
      safeDelete(gc);

      const isClosed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-4 && Math.abs(ub - ua) > Math.PI * 1.9;
      if (isClosed) {
        const curve2D: Curve2D = { kind: 'CIRCLE', center, radius: r };
        return { curve2D, accuracy: { kind: 'ANALYTIC' }, p0, pMid, p1 };
      }

      const start = normalizeAngle0to2Pi(Math.atan2(p0[1] - center[1], p0[0] - center[0]));
      const endA = normalizeAngle0to2Pi(Math.atan2(p1[1] - center[1], p1[0] - center[0]));
      const sweep = chooseArcSweepByMidpoint(
        (ang) => [center[0] + r * Math.cos(ang), center[1] + r * Math.sin(ang)],
        start,
        endA,
        pMid
      );
      const curve2D: Curve2D = { kind: 'ARC', center, radius: r, start, sweep };
      return { curve2D, accuracy: { kind: 'ANALYTIC' }, p0, pMid, p1 };
    }

    if (cType === oc.GeomAbs_CurveType.GeomAbs_Ellipse) {
      const ge = cur.Ellipse();
      const loc = ge.Location();
      const xAxis = ge.XAxis();
      const xDir = xAxis.Direction();
      const center: Vec2 = [loc.X(), loc.Y()];
      const rx = ge.MajorRadius();
      const ry = ge.MinorRadius();
      const rotation = Math.atan2(xDir.Y(), xDir.X());
      safeDelete(xDir);
      safeDelete(xAxis);
      safeDelete(loc);
      safeDelete(ge);

      const cosR = Math.cos(rotation);
      const sinR = Math.sin(rotation);
      const aVec: Vec2 = [rx * cosR, rx * sinR];
      const bVec: Vec2 = [-ry * sinR, ry * cosR];

      const toLocalAng = (pt: Vec2): number => {
        const dx = pt[0] - center[0];
        const dy = pt[1] - center[1];
        const lx = dx * cosR + dy * sinR;
        const ly = -dx * sinR + dy * cosR;
        return normalizeAngle0to2Pi(Math.atan2(ly / Math.max(1e-9, ry), lx / Math.max(1e-9, rx)));
      };

      const isFull = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-4 && Math.abs(ub - ua) > Math.PI * 1.9;
      const start = isFull ? 0 : toLocalAng(p0);
      const sweep = isFull
        ? Math.PI * 2
        : chooseArcSweepByMidpoint(
            (ang) => [
              center[0] + aVec[0] * Math.cos(ang) + bVec[0] * Math.sin(ang),
              center[1] + aVec[1] * Math.cos(ang) + bVec[1] * Math.sin(ang),
            ],
            start,
            toLocalAng(p1),
            pMid
          );
      const curve2D: Curve2D = { kind: 'ELLIPTIC_ARC', center, a: aVec, b: bVec, start, sweep };
      return { curve2D, accuracy: { kind: 'ANALYTIC' }, p0, pMid, p1 };
    }

    if (cType === oc.GeomAbs_CurveType.GeomAbs_BSplineCurve) {
      const bs = cur.BSpline();
      try {
        const deg = bs.Degree();
        const nbP = bs.NbPoles();
        const nbK = bs.NbKnots();
        const control: Vec2[] = [];
        const weights: number[] = [];
        for (let i = 1; i <= nbP; i++) {
          const gp = bs.Pole(i);
          control.push([gp.X(), gp.Y()]);
          safeDelete(gp);
          weights.push(bs.Weight(i));
        }
        const knots: number[] = [];
        for (let i = 1; i <= nbK; i++) {
          const kv = bs.Knot(i);
          const mult = bs.Multiplicity(i);
          for (let m = 0; m < mult; m++) knots.push(kv);
        }
        const isClosed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-4;
        const kFirst = knots[0];
        const kLast = knots[knots.length - 1];
        const uMin = Math.min(ua, ub);
        const uMax = Math.max(ua, ub);
        const fullSpanMatch = Math.abs(uMin - kFirst) <= 1e-4 && Math.abs(uMax - kLast) <= 1e-4;

        const curve2D: Curve2D = {
          kind: 'BSPLINE',
          degree: deg,
          knots,
          control: reversed && fullSpanMatch ? [...control].reverse() : control,
          weights: reversed && fullSpanMatch ? [...weights].reverse() : weights,
          domain: [uMin, uMax],
          periodic: false,
          closed: isClosed,
        };

        if (fullSpanMatch && !reversed) {
          const testEval = evalCurve2D(curve2D, 0.5);
          if (Math.hypot(testEval[0] - pMid[0], testEval[1] - pMid[1]) <= Math.max(0.05, viewTol)) {
            const sampled = sampleCurve2D(curve2D, viewTol);
            return { curve2D, accuracy: sampled.accuracy, p0, pMid, p1 };
          }
        }

        // Trimmed/reversed B-spline: sample directly from exact OCCT curve on [ua..ub] with bounded chord deviation
        const nSeg = Math.max(12, Math.min(64, nbP * 3));
        const sampledPts: Vec2[] = [];
        for (let i = 0; i <= nSeg; i++) {
          const u = ua + (i / nSeg) * (ub - ua);
          const gp = cur.Value(u);
          sampledPts.push([gp.X(), gp.Y()]);
          safeDelete(gp);
        }
        const polyCurve: Curve2D = { kind: 'POLYLINE', points: sampledPts, closed: isClosed };
        return {
          curve2D: polyCurve,
          accuracy: { kind: 'BOUNDED', maxDeviationMm: Math.max(0.005, Math.min(0.05, viewTol * 0.5)) },
          p0,
          pMid,
          p1,
        };
      } finally {
        safeDelete(bs);
      }
    }

    const nSeg = 24;
    const sampledPts: Vec2[] = [];
    for (let i = 0; i <= nSeg; i++) {
      const u = ua + (i / nSeg) * (ub - ua);
      const gp = cur.Value(u);
      sampledPts.push([gp.X(), gp.Y()]);
      safeDelete(gp);
    }
    const closed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) <= 1e-4;
    return {
      curve2D: { kind: 'POLYLINE', points: sampledPts, closed },
      accuracy: { kind: 'BOUNDED', maxDeviationMm: Math.max(0.01, viewTol * 0.5) },
      p0,
      pMid,
      p1,
    };
  } finally {
    safeDelete(cur);
  }
}

function projectShapeWithHlr(
  oc: any,
  shape: any,
  modelId: string,
  edgeIndex: SourceEdgeDescriptor[],
  vf: ViewFrame,
  viewName: string,
  viewTol: number,
  includeHidden = true
): ProjectedPiece[] {
  const projectedEdges = edgeIndex.map((e) => {
    const a = proj2D(e.p0, vf);
    const m = proj2D(e.pMid, vf);
    const b = proj2D(e.p1, vf);
    return {
      edgeId: e.edgeId,
      faceIds: e.faceIds,
      p0: a,
      pMid: m,
      p1: b,
      minX: Math.min(a[0], m[0], b[0]),
      maxX: Math.max(a[0], m[0], b[0]),
      minY: Math.min(a[1], m[1], b[1]),
      maxY: Math.max(a[1], m[1], b[1]),
    };
  });

  const hlr = new oc.HLRBRep_Algo();
  let h2s: any = null;
  try {
    hlr.Add(shape, 0);
    const originP = new oc.gp_Pnt(vf.origin[0], vf.origin[1], vf.origin[2]);
    // OCCT HLRAlgo_Projector looks along -Z toward origin; OrthoLearn looks along +view_direction
    const zDir = new oc.gp_Dir(-vf.view_direction[0], -vf.view_direction[1], -vf.view_direction[2]);
    const xDir = new oc.gp_Dir(vf.right[0], vf.right[1], vf.right[2]);
    const ax2 = new oc.gp_Ax2(originP, zDir, xDir);
    const proj = new oc.HLRAlgo_Projector(ax2);
    hlr.Projector(proj);
    hlr.Update();
    hlr.Hide();
    safeDelete(proj);
    safeDelete(ax2);
    safeDelete(xDir);
    safeDelete(zDir);
    safeDelete(originP);

    h2s = new oc.HLRBRep_HLRToShape(hlr);

    const groups: Array<{
      compound: any;
      semantic: Semantic;
      visibility: Visibility;
      tag: string;
    }> = [
      { compound: h2s.VCompound(), semantic: 'SHARP', visibility: 'VISIBLE', tag: 'V' },
      { compound: h2s.OutLineVCompound(), semantic: 'OUTLINE', visibility: 'VISIBLE', tag: 'OV' },
      { compound: h2s.Rg1LineVCompound(), semantic: 'FILLET_BOUNDARY', visibility: 'VISIBLE', tag: 'G1V' },
      { compound: h2s.RgNLineVCompound(), semantic: 'PARAMETRIC_SEAM', visibility: 'VISIBLE', tag: 'GNV' },
    ];

    if (includeHidden) {
      groups.push(
        { compound: h2s.HCompound(), semantic: 'SHARP', visibility: 'HIDDEN', tag: 'H' },
        { compound: h2s.OutLineHCompound(), semantic: 'OUTLINE', visibility: 'HIDDEN', tag: 'OH' },
        { compound: h2s.Rg1LineHCompound(), semantic: 'FILLET_BOUNDARY', visibility: 'HIDDEN', tag: 'G1H' },
        { compound: h2s.RgNLineHCompound(), semantic: 'PARAMETRIC_SEAM', visibility: 'HIDDEN', tag: 'GNH' }
      );
    }

    const pieces: ProjectedPiece[] = [];
    let seq = 0;

    for (const grp of groups) {
      if (!grp.compound) continue;
      const exp = new oc.TopExp_Explorer(
        grp.compound,
        oc.TopAbs_ShapeEnum.TopAbs_EDGE,
        oc.TopAbs_ShapeEnum.TopAbs_SHAPE
      );
      try {
        while (exp.More()) {
          const edge = oc.TopoDS.Edge(exp.Current());
          try {
            const parsed = extractCurve2DFromHlrEdge(oc, edge, viewTol);
            if (parsed) {
              const source = matchProjectedSource(
                modelId,
                parsed.p0,
                parsed.pMid,
                parsed.p1,
                projectedEdges,
                Math.max(0.15, viewTol * 4),
                grp.semantic
              );
              const lengthMm = curve2DLength(parsed.curve2D);
              if (lengthMm > 1e-6) {
                const trackId = deterministicId(`${viewName}:${grp.tag}`, [
                  source.edgeId ?? seq,
                  parsed.curve2D.kind,
                  parsed.p0[0].toFixed(3),
                  parsed.p0[1].toFixed(3),
                  seq++,
                ]);
                pieces.push({
                  id: trackId,
                  trackId,
                  source,
                  geometry: [parsed.curve2D],
                  visibility: grp.visibility,
                  semantic: grp.semantic,
                  coverage: { state: 'UNIQUE', by: [] },
                  accuracy: parsed.accuracy,
                  geometryBackend: 'OCCT',
                  visibilityBackend: 'OCCT',
                  visibilityEvidence: `occt_hlr_${grp.tag}`,
                  protectedBoundary: grp.semantic === 'OUTLINE',
                  protectedOpening: false,
                  lengthMm,
                });
              }
            }
          } finally {
            safeDelete(edge);
          }
          exp.Next();
        }
      } finally {
        safeDelete(exp);
        safeDelete(grp.compound);
      }
    }

    return pieces;
  } finally {
    safeDelete(h2s);
    safeDelete(hlr);
  }
}

function rayParitySolidBeforePlane(
  rawMesh: RawMesh,
  vf: ViewFrame,
  offsetMm: number,
  uQuery: number,
  vQuery: number
): boolean {
  const pos = rawMesh.positions;
  const idx = rawMesh.indices;
  const triCount = idx.length / 3;
  // Slightly deterministic irrational perturbation avoids hitting triangle boundary vertices
  const qx = uQuery + 1.137e-4;
  const qy = vQuery - 1.719e-4;
  let hitsBeforePlane = 0;

  for (let t = 0; t < triCount; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;

    const a: Vec3 = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
    const b: Vec3 = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
    const c: Vec3 = [pos[i2], pos[i2 + 1], pos[i2 + 2]];

    const da = sub3(a, vf.origin);
    const db = sub3(b, vf.origin);
    const dc = sub3(c, vf.origin);

    const ax = dot3(da, vf.right), ay = dot3(da, vf.up), az = dot3(da, vf.view_direction);
    const bx = dot3(db, vf.right), by = dot3(db, vf.up), bz = dot3(db, vf.view_direction);
    const cx = dot3(dc, vf.right), cy = dot3(dc, vf.up), cz = dot3(dc, vf.view_direction);

    if (Math.min(az, bz, cz) > offsetMm - 1e-4) continue;
    if (Math.max(ax, bx, cx) < qx || Math.min(ax, bx, cx) > qx) continue;
    if (Math.max(ay, by, cy) < qy || Math.min(ay, by, cy) > qy) continue;

    const area2 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (Math.abs(area2) <= 1e-9) continue;

    const s = area2 > 0 ? 1 : -1;
    const e0 = ((bx - qx) * (cy - qy) - (by - qy) * (cx - qx)) * s;
    const e1 = ((cx - qx) * (ay - qy) - (cy - qy) * (ax - qx)) * s;
    const e2 = ((ax - qx) * (by - qy) - (ay - qy) * (bx - qx)) * s;
    if (e0 >= 0 && e1 >= 0 && e2 >= 0) {
      const zHit = (e0 * az + e1 * bz + e2 * cz) / Math.abs(area2);
      if (zHit < offsetMm - 1e-4) {
        hitsBeforePlane++;
      }
    }
  }
  return hitsBeforePlane % 2 === 1;
}

async function handleImport(payload: {
  handleId?: string;
  stepBytes: Uint8Array;
  filename: string;
  deflectionMm?: number;
}) {
  const oc = await getOc();
  const bytes = payload.stepBytes instanceof Uint8Array ? payload.stepBytes : new Uint8Array(payload.stepBytes);
  if (!bytes.length) throw new Error('Empty STEP payload');

  const sourceUnitDetected = detectStepUnitString(bytes);
  const fsPath = `/import_${Date.now()}_${++handleSeq}.step`;
  oc.FS.writeFile(fsPath, bytes);
  const reader = new oc.STEPControl_Reader();
  let shape: any = null;
  try {
    oc.Interface_Static.SetCVal('xstep.cascade.unit', 'MM');
    const status = reader.ReadFile(fsPath);
    if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) {
      throw new Error('Failed to read STEP file in OpenCASCADE');
    }
    const nbRoots = reader.NbRootsForTransfer();
    if (nbRoots <= 0) throw new Error('STEP file has zero transferable roots');
    reader.TransferRoots();
    if (reader.NbShapes() <= 0) throw new Error('STEP transfer produced no shapes');
    shape = reader.OneShape();
    if (!shape || shape.IsNull()) throw new Error('Transferred STEP shape is null');
  } finally {
    safeDelete(reader);
    try {
      oc.FS.unlink(fsPath);
    } catch {
      // ignore unlink error
    }
  }

  const extracted = extractTriangulationAndBrep(oc, shape, payload.deflectionMm ?? 0);
  const handleId = payload.handleId || `occt_${++handleSeq}`;
  const prev = models.get(handleId);
  if (prev) safeDelete(prev.shape);
  models.set(handleId, {
    handleId,
    shape,
    bounds: extracted.bounds,
    rawMesh: extracted.rawMesh,
    edgeIndex: extracted.edgeIndex,
    featureRecords: extracted.featureRecords,
    unsupportedFaces: extracted.unsupportedFaces,
    sourceUnitDetected,
  });

  return {
    handleId,
    rawMesh: extracted.rawMesh,
    bounds: extracted.bounds,
    units: 'mm' as const,
    sourceUnitDetected,
    featureRecords: extracted.featureRecords,
    unsupportedFaces: extracted.unsupportedFaces,
    bodyCount: extracted.rawMesh.bodyCount,
    edgeIndex: extracted.edgeIndex,
  };
}

async function handlePrepare(payload: { handleId: string }) {
  const entry = models.get(payload.handleId);
  if (!entry) throw new Error(`Unknown model handle: ${payload.handleId}`);
  return {
    handleId: entry.handleId,
    edgeCount: entry.edgeIndex.length,
    faceCount: entry.rawMesh.faces.length,
  };
}

async function handleProject(payload: {
  handleId: string;
  vf: ViewFrame;
  viewName: string;
  deflectionMm: number;
  includeHidden?: boolean;
}) {
  const oc = await getOc();
  const entry = models.get(payload.handleId);
  if (!entry) throw new Error(`Unknown model handle: ${payload.handleId}`);
  const pieces = projectShapeWithHlr(
    oc,
    entry.shape,
    entry.handleId,
    entry.edgeIndex,
    payload.vf,
    payload.viewName,
    payload.deflectionMm,
    payload.includeHidden !== false
  );
  return { pieces };
}

async function handleSection(payload: {
  handleId: string;
  teaching: TeachingFrame;
  vf: ViewFrame;
  offsetMm: number;
  deflectionMm: number;
}) {
  const oc = await getOc();
  const entry = models.get(payload.handleId);
  if (!entry) throw new Error(`Unknown model handle: ${payload.handleId}`);

  const { vf, teaching, offsetMm } = payload;
  const maxDim = Math.max(
    entry.bounds[3] - entry.bounds[0],
    entry.bounds[4] - entry.bounds[1],
    entry.bounds[5] - entry.bounds[2],
    10
  );
  const span = maxDim * 3 + Math.abs(offsetMm) + 200;
  const planePt = add3(vf.origin, mul3(vf.view_direction, offsetMm));

  // Build half-space cutter box in local coords [-span..span] x [-span..span] x [-span..0] and displace to cut plane
  const pLo = new oc.gp_Pnt(-span, -span, -span);
  const pHi = new oc.gp_Pnt(span, span, 0);
  const boxMaker = new oc.BRepPrimAPI_MakeBox(pLo, pHi);
  const localBox = boxMaker.Shape();
  safeDelete(pLo);
  safeDelete(pHi);
  safeDelete(boxMaker);

  const worldAx3 = new oc.gp_Ax3(
    new oc.gp_Pnt(0, 0, 0),
    new oc.gp_Dir(0, 0, 1),
    new oc.gp_Dir(1, 0, 0)
  );
  const targetOrigin = new oc.gp_Pnt(planePt[0], planePt[1], planePt[2]);
  const targetZ = new oc.gp_Dir(vf.view_direction[0], vf.view_direction[1], vf.view_direction[2]);
  const targetX = new oc.gp_Dir(vf.right[0], vf.right[1], vf.right[2]);
  const cutAx3 = new oc.gp_Ax3(targetOrigin, targetZ, targetX);
  const trsf = new oc.gp_Trsf();
  trsf.SetDisplacement(worldAx3, cutAx3);

  const transformer = new oc.BRepBuilderAPI_Transform(localBox, trsf, true, false);
  const cutter = transformer.Shape();
  safeDelete(transformer);
  safeDelete(trsf);
  safeDelete(cutAx3);
  safeDelete(targetOrigin);
  safeDelete(targetZ);
  safeDelete(targetX);
  safeDelete(worldAx3);
  safeDelete(localBox);

  const cutApi = new oc.BRepAlgoAPI_Cut(entry.shape, cutter);
  safeDelete(cutter);

  let cutShape: any = null;
  try {
    if (!cutApi.IsDone()) {
      throw new Error('OCCT BRepAlgoAPI_Cut failed on section plane');
    }
    cutShape = cutApi.Shape();
    if (!cutShape || cutShape.IsNull()) {
      throw new Error('OCCT section cut produced empty shape');
    }
  } finally {
    safeDelete(cutApi);
  }

  const cutExtracted = extractTriangulationAndBrep(oc, cutShape, payload.deflectionMm);

  // Build section MeshData in TEACHING_FRAME & classify true cut cap faces vs untouched coplanar exterior faces (Q24)
  const capOutwardNormal = mul3(vf.view_direction, -1);
  const secPositions: number[] = [];
  const secIndices: number[] = [];
  const secFaces: MeshFaceInfo[] = [];
  const cutSegs2D: Array<{ a: Vec2; b: Vec2; bodyId: number }> = [];
  const cutPolys2D: CutPolygon2D[] = [];

  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  const cutFaceExp = new oc.TopExp_Explorer(
    cutShape,
    oc.TopAbs_ShapeEnum.TopAbs_FACE,
    oc.TopAbs_ShapeEnum.TopAbs_SHAPE
  );
  const seenCutFaces: any[] = [];
  const rawMeshCut = cutExtracted.rawMesh;
  let faceIdx = 0;

  try {
    while (cutFaceExp.More()) {
      const f = oc.TopoDS.Face(cutFaceExp.Current());
      let dup = false;
      for (const prev of seenCutFaces) {
        if (f.IsSame(prev)) {
          dup = true;
          break;
        }
      }
      if (dup) {
        safeDelete(f);
        cutFaceExp.Next();
        continue;
      }
      seenCutFaces.push(f);

      const fMesh = rawMeshCut.faces[faceIdx];
      const fBodyId = rawMeshCut.faceBodyIds[faceIdx] ?? 0;
      faceIdx++;

      let isRealCutCap = false;
      const surf = new oc.BRepAdaptor_Surface(f, true);
      try {
        if (surf.GetType() === oc.GeomAbs_SurfaceType.GeomAbs_Plane && fMesh && fMesh.last >= fMesh.first) {
          const pl = surf.Plane();
          const loc = pl.Location();
          const pLoc: Vec3 = [loc.X(), loc.Y(), loc.Z()];
          safeDelete(loc);
          safeDelete(pl);

          // Sample outward normal of this face
          let fNorm: Vec3 = [0, 0, 0];
          try {
            const gf = new oc.BRepGProp_Face(f);
            const gp = new oc.gp_Pnt();
            const gn = new oc.gp_Vec();
            gf.Normal(
              (surf.FirstUParameter() + surf.LastUParameter()) * 0.5,
              (surf.FirstVParameter() + surf.LastVParameter()) * 0.5,
              gp,
              gn
            );
            const nLen = Math.hypot(gn.X(), gn.Y(), gn.Z()) || 1;
            fNorm = [gn.X() / nLen, gn.Y() / nLen, gn.Z() / nLen];
            safeDelete(gp);
            safeDelete(gn);
            safeDelete(gf);
          } catch {
            // fallback using triangle normal below
          }

          const distToPlane = Math.abs(dot3(sub3(pLoc, planePt), vf.view_direction));
          if (distToPlane <= 0.05 && dot3(fNorm, capOutwardNormal) >= 0.995) {
            // Pick centroid of largest triangle in this cap face & ray-test original solid on -view_direction side
            let bestTri = fMesh.first;
            let bestArea = -1;
            let probeU = 0,
              probeV = 0;
            for (let t = fMesh.first; t <= fMesh.last; t++) {
              const i0 = rawMeshCut.indices[t * 3] * 3;
              const i1 = rawMeshCut.indices[t * 3 + 1] * 3;
              const i2 = rawMeshCut.indices[t * 3 + 2] * 3;
              const pA: Vec3 = [rawMeshCut.positions[i0], rawMeshCut.positions[i0 + 1], rawMeshCut.positions[i0 + 2]];
              const pB: Vec3 = [rawMeshCut.positions[i1], rawMeshCut.positions[i1 + 1], rawMeshCut.positions[i1 + 2]];
              const pC: Vec3 = [rawMeshCut.positions[i2], rawMeshCut.positions[i2 + 1], rawMeshCut.positions[i2 + 2]];
              const area = norm3(cross3(sub3(pB, pA), sub3(pC, pA)));
              if (area > bestArea) {
                bestArea = area;
                bestTri = t;
                const cent: Vec3 = [(pA[0] + pB[0] + pC[0]) / 3, (pA[1] + pB[1] + pC[1]) / 3, (pA[2] + pB[2] + pC[2]) / 3];
                const uv = proj2D(cent, vf);
                probeU = uv[0];
                probeV = uv[1];
              }
            }
            if (bestArea > 1e-6 && rayParitySolidBeforePlane(entry.rawMesh, vf, offsetMm, probeU, probeV)) {
              isRealCutCap = true;
            }
            void bestTri;
          }
        }
      } finally {
        safeDelete(surf);
      }

      if (fMesh && fMesh.last >= fMesh.first) {
        const triStart = secIndices.length / 3;
        for (let t = fMesh.first; t <= fMesh.last; t++) {
          const i0 = rawMeshCut.indices[t * 3] * 3;
          const i1 = rawMeshCut.indices[t * 3 + 1] * 3;
          const i2 = rawMeshCut.indices[t * 3 + 2] * 3;
          const pts3: Vec3[] = [
            [rawMeshCut.positions[i0], rawMeshCut.positions[i0 + 1], rawMeshCut.positions[i0 + 2]],
            [rawMeshCut.positions[i1], rawMeshCut.positions[i1 + 1], rawMeshCut.positions[i1 + 2]],
            [rawMeshCut.positions[i2], rawMeshCut.positions[i2 + 1], rawMeshCut.positions[i2 + 2]],
          ];
          const baseV = secPositions.length / 3;
          for (const p of pts3) {
            const tp = worldToTeaching(p, teaching);
            secPositions.push(tp[0], tp[1], tp[2]);
            if (tp[0] < minX) minX = tp[0];
            if (tp[1] < minY) minY = tp[1];
            if (tp[2] < minZ) minZ = tp[2];
            if (tp[0] > maxX) maxX = tp[0];
            if (tp[1] > maxY) maxY = tp[1];
            if (tp[2] > maxZ) maxZ = tp[2];
          }
          secIndices.push(baseV, baseV + 1, baseV + 2);
        }
        secFaces.push({
          id: secFaces.length,
          first_triangle: triStart,
          triangle_count: secIndices.length / 3 - triStart,
          planar_normal: isRealCutCap ? dirWorldToTeaching(capOutwardNormal, teaching) : null,
          is_cap: isRealCutCap,
        });
      }

      if (isRealCutCap) {
        const faceSegs: Array<{ a: Vec2; b: Vec2; bodyId: number }> = [];
        const edgeExp = new oc.TopExp_Explorer(
          f,
          oc.TopAbs_ShapeEnum.TopAbs_EDGE,
          oc.TopAbs_ShapeEnum.TopAbs_SHAPE
        );
        try {
          while (edgeExp.More()) {
            const e = oc.TopoDS.Edge(edgeExp.Current());
            try {
              const cur = new oc.BRepAdaptor_Curve(e);
              try {
                const u0 = cur.FirstParameter();
                const u1 = cur.LastParameter();
                const ct = cur.GetType();
                const nSteps = ct === oc.GeomAbs_CurveType.GeomAbs_Line ? 1 : 32;
                let prev2: Vec2 | null = null;
                for (let s = 0; s <= nSteps; s++) {
                  const u = u0 + (s / nSteps) * (u1 - u0);
                  const gp = cur.Value(u);
                  const pt2 = proj2D([gp.X(), gp.Y(), gp.Z()], vf);
                  safeDelete(gp);
                  if (prev2 && Math.hypot(pt2[0] - prev2[0], pt2[1] - prev2[1]) > 1e-5) {
                    faceSegs.push({ a: prev2, b: pt2, bodyId: fBodyId });
                    cutSegs2D.push({ a: prev2, b: pt2, bodyId: fBodyId });
                  }
                  prev2 = pt2;
                }
              } finally {
                safeDelete(cur);
              }
            } finally {
              safeDelete(e);
            }
            edgeExp.Next();
          }
        } finally {
          safeDelete(edgeExp);
        }
        const polys = reconstructClosedLoops2D(faceSegs);
        for (const p of polys) {
          cutPolys2D.push({ outer: p.outer, holes: p.holes, bodyId: fBodyId });
        }
      }

      cutFaceExp.Next();
    }
  } finally {
    safeDelete(cutFaceExp);
    for (const f of seenCutFaces) safeDelete(f);
  }

  // Visible HLR of the cut solid (ISO 128-40 omits hidden lines behind section plane)
  const pieces = projectShapeWithHlr(
    oc,
    cutShape,
    `${entry.handleId}:sec`,
    cutExtracted.edgeIndex,
    vf,
    'SECTION',
    payload.deflectionMm,
    false
  );

  // Release temporary cutShape immediately after extracting mesh/loops/HLR
  safeDelete(cutShape);

  const sectionMesh: MeshData =
    secPositions.length === 0
      ? {
          coordinate_frame: 'TEACHING_FRAME',
          units: 'mm',
          positions: [],
          indices: [],
          faces: [],
          bounds: [0, 0, 0, 0, 0, 0],
          deflection_mm: cutExtracted.rawMesh.deflectionMm ?? 0.12,
        }
      : {
          coordinate_frame: 'TEACHING_FRAME',
          units: 'mm',
          positions: secPositions,
          indices: secIndices,
          faces: secFaces,
          bounds: [minX, minY, minZ, maxX, maxY, maxZ],
          deflection_mm: cutExtracted.rawMesh.deflectionMm ?? 0.12,
        };

  return {
    sectionMesh,
    cutPolygons2D: cutPolys2D,
    cutSegments2D: cutSegs2D,
    pieces,
  };
}

async function handleDisplayMesh(payload: { handleId: string; teaching: TeachingFrame }): Promise<MeshData> {
  const entry = models.get(payload.handleId);
  if (!entry) throw new Error(`Unknown model handle: ${payload.handleId}`);
  const raw = entry.rawMesh;
  const positions = new Array<number>(raw.positions.length);
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity;
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;

  for (let i = 0; i < raw.positions.length; i += 3) {
    const [x, y, z] = worldToTeaching(
      [raw.positions[i], raw.positions[i + 1], raw.positions[i + 2]],
      payload.teaching
    );
    positions[i] = x;
    positions[i + 1] = y;
    positions[i + 2] = z;
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (z < minZ) minZ = z;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
    if (z > maxZ) maxZ = z;
  }

  const indices = Array.from(raw.indices);
  const faces: MeshFaceInfo[] = [];
  for (let fid = 0; fid < raw.faces.length; fid++) {
    const f = raw.faces[fid];
    const count = f.last - f.first + 1;
    let refNormal: Vec3 | null = null;
    let planar = count > 0;
    for (let t = f.first; t <= f.last; t++) {
      const i0 = raw.indices[t * 3] * 3;
      const i1 = raw.indices[t * 3 + 1] * 3;
      const i2 = raw.indices[t * 3 + 2] * 3;
      const a: Vec3 = [raw.positions[i0], raw.positions[i0 + 1], raw.positions[i0 + 2]];
      const b: Vec3 = [raw.positions[i1], raw.positions[i1 + 1], raw.positions[i1 + 2]];
      const c: Vec3 = [raw.positions[i2], raw.positions[i2 + 1], raw.positions[i2 + 2]];
      const cr = cross3(sub3(b, a), sub3(c, a));
      const l = norm3(cr);
      if (l <= 1e-12) continue;
      const n: Vec3 = [cr[0] / l, cr[1] / l, cr[2] / l];
      if (!refNormal) refNormal = n;
      else if (dot3(refNormal, n) < 0.9998) {
        planar = false;
        break;
      }
    }
    faces.push({
      id: fid,
      first_triangle: f.first,
      triangle_count: count,
      planar_normal: planar && refNormal ? dirWorldToTeaching(refNormal, payload.teaching) : null,
    });
  }

  return {
    coordinate_frame: 'TEACHING_FRAME',
    units: 'mm',
    positions,
    indices,
    faces,
    bounds: [minX, minY, minZ, maxX, maxY, maxZ],
    deflection_mm: raw.deflectionMm ?? 0.12,
  };
}

async function handleRelease(payload: { handleId: string }) {
  const entry = models.get(payload.handleId);
  if (entry) {
    safeDelete(entry.shape);
    models.delete(payload.handleId);
  }
  return { released: true };
}

if (!isMainThread && parentPort) {
  parentPort.on('message', async (msg: { reqId: number; op: string; payload: any }) => {
    try {
      let data: any;
      switch (msg.op) {
        case 'INIT':
        case 'PING':
          await getOc();
          data = { ready: true, pid: process.pid };
          break;
        case 'IMPORT':
          data = await handleImport(msg.payload);
          break;
        case 'PREPARE':
          data = await handlePrepare(msg.payload);
          break;
        case 'PROJECT':
          data = await handleProject(msg.payload);
          break;
        case 'SECTION':
          data = await handleSection(msg.payload);
          break;
        case 'MESH':
          data = await handleDisplayMesh(msg.payload);
          break;
        case 'RELEASE':
          data = await handleRelease(msg.payload);
          break;
        default:
          throw new Error(`Unknown OCCT worker op: ${msg.op}`);
      }
      parentPort!.postMessage({ reqId: msg.reqId, ok: true, data });
    } catch (err) {
      parentPort!.postMessage({
        reqId: msg.reqId,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });
}
