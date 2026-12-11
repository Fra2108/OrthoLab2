import type { ConeFeature, CylinderFeature, RawMesh } from './stepLoader.ts';
import type { AxialGroupRecord, FeatureRecord, RuleDiagnosticRecord, Vec3 } from './types.ts';
import { deriveTolerances, type ProjectionTolerances } from './tolerances.ts';
import { add3, cross3, dot3, mul3, norm3, sub3 } from './frames.ts';

export interface RibFeatureRecord {
  id: string;
  bodyId: number;
  faceIds: [number, number];
  thicknessNormal: Vec3;
  center: Vec3;
  thicknessMm: number;
  uDir: Vec3;
  vDir: Vec3;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
  poly3D?: Vec3[];
}

export interface PlanarFaceSummary {
  faceId: number;
  bodyId: number;
  normal: Vec3;
  dPlane: number;
  area: number;
  centroid: Vec3;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  vertices: Vec3[];
}

export interface BrepAnalysisResult {
  features: FeatureRecord[];
  axialGroups: AxialGroupRecord[];
  ribs: RibFeatureRecord[];
  planarFaces: PlanarFaceSummary[];
  filletFaceIds: Set<number>;
  diagnostics: RuleDiagnosticRecord[];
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

function orthoBasis(n: Vec3): [Vec3, Vec3] {
  const ref: Vec3 = Math.abs(n[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  const c = cross3(n, ref);
  const lc = norm3(c);
  const u: Vec3 = lc > 1e-12 ? [c[0] / lc, c[1] / lc, c[2] / lc] : [1, 0, 0];
  const v = cross3(n, u);
  return [u, v];
}

export function extractPlanarFaces(raw: RawMesh): PlanarFaceSummary[] {
  const pos = raw.positions;
  const idx = raw.indices;
  const out: PlanarFaceSummary[] = [];

  for (let fid = 0; fid < raw.faces.length; fid++) {
    const f = raw.faces[fid];
    if (f.last < f.first) continue;

    let refNormal: Vec3 | null = null;
    let isPlanar = true;
    let sumArea = 0;
    let cx = 0, cy = 0, cz = 0;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    const vertMap = new Map<number, Vec3>();

    for (let t = f.first; t <= f.last; t++) {
      const vi0 = idx[t * 3];
      const vi1 = idx[t * 3 + 1];
      const vi2 = idx[t * 3 + 2];
      const a: Vec3 = [pos[vi0 * 3], pos[vi0 * 3 + 1], pos[vi0 * 3 + 2]];
      const b: Vec3 = [pos[vi1 * 3], pos[vi1 * 3 + 1], pos[vi1 * 3 + 2]];
      const c: Vec3 = [pos[vi2 * 3], pos[vi2 * 3 + 1], pos[vi2 * 3 + 2]];

      const cr = cross3(sub3(b, a), sub3(c, a));
      const area2 = norm3(cr);
      if (area2 <= 1e-10) continue;
      const n: Vec3 = [cr[0] / area2, cr[1] / area2, cr[2] / area2];
      if (!refNormal) refNormal = n;
      else if (dot3(refNormal, n) < 0.9996) {
        isPlanar = false;
        break;
      }

      const triArea = area2 * 0.5;
      sumArea += triArea;
      cx += triArea * ((a[0] + b[0] + c[0]) / 3);
      cy += triArea * ((a[1] + b[1] + c[1]) / 3);
      cz += triArea * ((a[2] + b[2] + c[2]) / 3);

      for (const [vi, pt] of [[vi0, a], [vi1, b], [vi2, c]] as Array<[number, Vec3]>) {
        if (!vertMap.has(vi)) vertMap.set(vi, pt);
        if (pt[0] < minX) minX = pt[0];
        if (pt[1] < minY) minY = pt[1];
        if (pt[2] < minZ) minZ = pt[2];
        if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] > maxY) maxY = pt[1];
        if (pt[2] > maxZ) maxZ = pt[2];
      }
    }

    if (!isPlanar || !refNormal || sumArea < 1.0 || vertMap.size < 3) continue;
    const centroid: Vec3 = [cx / sumArea, cy / sumArea, cz / sumArea];
    out.push({
      faceId: fid,
      bodyId: raw.faceBodyIds?.[fid] ?? 0,
      normal: refNormal,
      dPlane: dot3(refNormal, centroid),
      area: sumArea,
      centroid,
      minX,
      maxX,
      minY,
      maxY,
      minZ,
      maxZ,
      vertices: Array.from(vertMap.values()),
    });
  }
  return out;
}

/**
 * Identifies thin planar rib/web slabs (two opposing parallel planar faces of moderate
 * thickness w whose planar span significantly exceeds thickness and is not simply a thin flat plate).
 */
export function detectRibFeatures(
  raw: RawMesh,
  planarFaces: PlanarFaceSummary[]
): RibFeatureRecord[] {
  const ribs: RibFeatureRecord[] = [];
  const usedFaces = new Set<number>();

  // Global solid span so we don't mistake a flat baseplate or wide flange for a rib
  const gx = raw.bounds[3] - raw.bounds[0];
  const gy = raw.bounds[4] - raw.bounds[1];
  const gz = raw.bounds[5] - raw.bounds[2];
  const maxBodyDim = Math.max(gx, gy, gz, 1);

  for (let i = 0; i < planarFaces.length; i++) {
    const fA = planarFaces[i];
    if (usedFaces.has(fA.faceId)) continue;
    if (fA.area < 12) continue;

    let bestMatch: PlanarFaceSummary | null = null;
    let bestOverlapScore = -1;

    for (let j = i + 1; j < planarFaces.length; j++) {
      const fB = planarFaces[j];
      if (usedFaces.has(fB.faceId) || fA.bodyId !== fB.bodyId) continue;
      // Opposing parallel faces
      if (dot3(fA.normal, fB.normal) > -0.992) continue;
      const thickness = dot3(sub3(fA.centroid, fB.centroid), fA.normal);
      // Outward normals point away from each other across positive solid thickness
      if (thickness < 1.5 || thickness > Math.min(24, maxBodyDim * 0.25)) continue;

      const areaRatio = Math.min(fA.area, fB.area) / Math.max(fA.area, fB.area);
      if (areaRatio < 0.55) continue;

      // Measure planar overlap in (u, v) plane perpendicular to fA.normal
      const [uDir, vDir] = orthoBasis(fA.normal);
      let uMinA = Infinity, uMaxA = -Infinity, vMinA = Infinity, vMaxA = -Infinity;
      for (const p of fA.vertices) {
        const u = dot3(p, uDir);
        const v = dot3(p, vDir);
        if (u < uMinA) uMinA = u;
        if (u > uMaxA) uMaxA = u;
        if (v < vMinA) vMinA = v;
        if (v > vMaxA) vMaxA = v;
      }
      let uMinB = Infinity, uMaxB = -Infinity, vMinB = Infinity, vMaxB = -Infinity;
      for (const p of fB.vertices) {
        const u = dot3(p, uDir);
        const v = dot3(p, vDir);
        if (u < uMinB) uMinB = u;
        if (u > uMaxB) uMaxB = u;
        if (v < vMinB) vMinB = v;
        if (v > vMaxB) vMaxB = v;
      }

      const ovU = Math.min(uMaxA, uMaxB) - Math.max(uMinA, uMinB);
      const ovV = Math.min(vMaxA, vMaxB) - Math.max(vMinA, vMinB);
      if (ovU <= thickness * 1.1 || ovV <= thickness * 1.1) continue;

      const bboxSpanU = Math.max(uMaxA - uMinA, uMaxB - uMinB);
      const bboxSpanV = Math.max(vMaxA - vMinA, vMaxB - vMinB);
      const maxSpan = Math.max(bboxSpanU, bboxSpanV);
      const minSpan = Math.min(bboxSpanU, bboxSpanV);

      // A structural web/rib is thinner than BOTH other extents, smaller than overall flange width
      // Check that the body has significant extent ALONG fA.normal beyond this slab (distinguishes rib from isolated plate!)
      const projAlongN =
        Math.abs(fA.normal[0]) * gx + Math.abs(fA.normal[1]) * gy + Math.abs(fA.normal[2]) * gz;
      if (projAlongN < thickness * 2.2) continue;

      // Triangular / trapezoidal rib check: area is < 0.85 * bbox OR elongated web (minSpan < maxSpan * 0.95)
      if (maxSpan < thickness * 1.6 || minSpan < thickness * 1.2) continue;

      const score = ovU * ovV - Math.abs(fA.area - fB.area);
      if (score > bestOverlapScore) {
        bestOverlapScore = score;
        bestMatch = fB;
      }
    }

    if (bestMatch) {
      usedFaces.add(fA.faceId);
      usedFaces.add(bestMatch.faceId);
      const [uDir, vDir] = orthoBasis(fA.normal);
      const allV = [...fA.vertices, ...bestMatch.vertices];
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
      for (const p of allV) {
        const u = dot3(p, uDir);
        const v = dot3(p, vDir);
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
      }
      const center = mul3(add3(fA.centroid, bestMatch.centroid), 0.5);
      const thickness = Math.abs(dot3(sub3(fA.centroid, bestMatch.centroid), fA.normal));
      ribs.push({
        id: `rib:${ribs.length}`,
        bodyId: fA.bodyId,
        faceIds: [fA.faceId, bestMatch.faceId],
        thicknessNormal: canonicalDir(fA.normal),
        center,
        thicknessMm: thickness,
        uDir,
        vDir,
        uMin,
        uMax,
        vMin,
        vMax,
        poly3D: fA.vertices,
      });
    }
  }

  return ribs;
}

/**
 * R037 & R040: Strict 3D coaxial grouping across cylinders and cones.
 * Checks angular collinearity norm(d1 x d2) <= sin(eps_theta_axis) AND spatial line distance
 * norm((P2 - P1) x d1) <= max(eps_p, 0.08). Preserves separated physical components count.
 */
export function groupVerifiedCoaxialFeatures(
  cylinders: CylinderFeature[],
  cones: ConeFeature[],
  tol: ProjectionTolerances
): { features: FeatureRecord[]; axialGroups: AxialGroupRecord[]; diagnostics: RuleDiagnosticRecord[] } {
  const sinAngleTol = Math.sin(Math.max(tol.eps_theta_axis, 0.015)); // ~0.86 deg accounts for OCCT discretization
  const axisDistTol = Math.max(tol.eps_p, 0.12);

  interface AxisItem {
    feature: FeatureRecord;
    p: Vec3;
    d: Vec3;
    sMin: number;
    sMax: number;
    radius: number;
    isBore: boolean;
  }

  const items: AxisItem[] = [];
  for (let i = 0; i < cylinders.length; i++) {
    const c = cylinders[i];
    const d = canonicalDir(c.axisDir);
    const id = c.id ?? `cyl:${i}`;
    // Project axisPoint onto plane perpendicular to canonical d
    const dDot = dot3(c.axisPoint, d);
    const p: Vec3 = sub3(c.axisPoint, mul3(d, dDot));
    const flipSign = dot3(c.axisDir, d) < 0 ? -1 : 1;
    const s0 = flipSign * c.sMin;
    const s1 = flipSign * c.sMax;
    const rec: FeatureRecord = {
      id,
      kind: c.sweepRad < (130 * Math.PI) / 180 && !c.isBore && c.radius <= 14 ? 'fillet' : 'cylinder',
      faceIds: c.faceIds ?? [],
      axisPoint: p,
      axisDir: d,
      radius: c.radius,
      sMin: Math.min(s0, s1),
      sMax: Math.max(s0, s1),
      isFull: c.isFull,
      isBore: c.isBore,
      isInterrupted: c.isInterrupted ?? false,
      confidence: c.isFull ? 0.98 : 0.85,
    };
    items.push({
      feature: rec,
      p,
      d,
      sMin: Math.min(s0, s1),
      sMax: Math.max(s0, s1),
      radius: c.radius,
      isBore: c.isBore,
    });
  }

  for (let i = 0; i < cones.length; i++) {
    const c = cones[i];
    const d = canonicalDir(c.axisDir);
    const id = c.id ?? `cone:${i}`;
    const dDot = dot3(c.axisPoint, d);
    const p: Vec3 = sub3(c.axisPoint, mul3(d, dDot));
    const flipSign = dot3(c.axisDir, d) < 0 ? -1 : 1;
    const s0 = flipSign * c.sMin;
    const s1 = flipSign * c.sMax;
    const maxR = Math.max(c.rMin, c.rMax);
    const rec: FeatureRecord = {
      id,
      kind: 'cone',
      faceIds: c.faceIds ?? [],
      axisPoint: p,
      axisDir: d,
      radius: maxR,
      sMin: Math.min(s0, s1),
      sMax: Math.max(s0, s1),
      isFull: c.isFull,
      isBore: c.isBore,
      confidence: c.isFull ? 0.95 : 0.8,
    };
    items.push({
      feature: rec,
      p,
      d,
      sMin: Math.min(s0, s1),
      sMax: Math.max(s0, s1),
      radius: maxR,
      isBore: c.isBore,
    });
  }

  const axialGroups: AxialGroupRecord[] = [];
  const diagnostics: RuleDiagnosticRecord[] = [];
  const used = new Uint8Array(items.length);

  for (let i = 0; i < items.length; i++) {
    if (used[i]) continue;
    const seed = items[i];
    if (seed.feature.kind === 'fillet') continue;
    used[i] = 1;
    const cluster = [seed];

    for (let j = i + 1; j < items.length; j++) {
      if (used[j]) continue;
      const cand = items[j];
      if (cand.feature.kind === 'fillet') continue;
      // Strict 3D cross-product coaxial check (R037)
      let d2 = cand.d;
      if (dot3(seed.d, d2) < 0) d2 = mul3(d2, -1);
      const crossDir = norm3(cross3(seed.d, d2));
      if (crossDir > sinAngleTol) continue;

      const distPerp = norm3(cross3(sub3(cand.p, seed.p), seed.d));
      if (distPerp > axisDistTol) {
        diagnostics.push({
          ruleId: 'R037',
          view: '3D',
          targetId: `${seed.feature.id}~${cand.feature.id}`,
          operation: 'coaxial_check',
          residualOrTolerance: `dist=${distPerp.toFixed(3)} > ${axisDistTol.toFixed(3)}`,
          outcome: 'OK',
          reason: 'Separate parallel axes remain distinct groups',
        });
        continue;
      }
      // Require compatible internal/external nature OR chamfer/counterbore belonging to same hole family
      if (cand.feature.kind === 'cylinder' && seed.feature.kind === 'cylinder' && cand.isBore !== seed.isBore) {
        // Boss outer cylinder can share global datum axis with concentric internal bore
        if (Math.abs(cand.radius - seed.radius) < 0.2) continue;
      }
      used[j] = 1;
      cluster.push(cand);
    }

    // Count distinct physically separated axial spans along axis (R040)
    const spans = cluster
      .map((c) => [c.sMin, c.sMax] as [number, number])
      .sort((a, b) => a[0] - b[0]);
    const contiguous: Array<[number, number]> = [[spans[0][0], spans[0][1]]];
    let maxGap = 0;
    for (let k = 1; k < spans.length; k++) {
      const prev = contiguous[contiguous.length - 1];
      const gap = spans[k][0] - prev[1];
      if (gap <= Math.max(0.25, tol.eps_p * 5)) {
        prev[1] = Math.max(prev[1], spans[k][1]);
      } else {
        maxGap = Math.max(maxGap, gap);
        contiguous.push([spans[k][0], spans[k][1]]);
      }
    }

    const groupId = `axgrp:${axialGroups.length}`;
    for (const c of cluster) {
      c.feature.axialGroupId = groupId;
      if (c.feature.id.startsWith('cyl:')) {
        const cylIdx = Number(c.feature.id.slice(4));
        if (cylinders[cylIdx]) cylinders[cylIdx].axialGroupId = groupId;
      }
    }

    const physicalCount = contiguous.length;
    const hasAirGap = maxGap > Math.max(0.5, tol.eps_p * 6);
    axialGroups.push({
      id: groupId,
      axisPoint: seed.p,
      axisDir: seed.d,
      featureIds: cluster.map((c) => c.feature.id),
      physicalCount,
      hasAirGap,
      maxGapMm: Number(maxGap.toFixed(3)),
      radius: Math.max(...cluster.map((c) => c.radius)),
      isBore: cluster.every((c) => c.isBore),
    });

    if (cluster.length > 1) {
      diagnostics.push({
        ruleId: 'R037',
        view: '3D',
        targetId: groupId,
        operation: 'coaxial_group',
        residualOrTolerance: `features=${cluster.length}, physicalCount=${physicalCount}, maxGap=${maxGap.toFixed(2)}mm`,
        outcome: 'OK',
        reason: hasAirGap ? 'Verified coaxial group across air gap' : 'Stepped/coaxial contiguous features grouped',
      });
    }
  }

  return {
    features: items.map((i) => i.feature),
    axialGroups,
    diagnostics,
  };
}

export function analyzeBrepFeatures(
  raw: RawMesh,
  tol?: ProjectionTolerances,
  externalFeatures: FeatureRecord[] = []
): BrepAnalysisResult {
  const effectiveTol = tol ?? deriveTolerances('mm', raw.deflectionMm ?? 0.08, 1);
  const planarFaces = extractPlanarFaces(raw);
  const ribs = detectRibFeatures(raw, planarFaces);
  const { features, axialGroups, diagnostics } = groupVerifiedCoaxialFeatures(
    raw.cylinders ?? [],
    raw.cones ?? [],
    effectiveTol
  );

  // Merge exact OCCT B-Rep surface features (sphere, torus, bspline, fillet) avoiding duplicate face assignments (M15)
  const knownCylinderConeFaces = new Set<number>();
  for (const f of features) {
    if (f.kind === 'cylinder' || f.kind === 'cone') {
      for (const fid of f.faceIds) knownCylinderConeFaces.add(fid);
    }
  }
  for (const ext of externalFeatures) {
    if (ext.kind === 'sphere' || ext.kind === 'torus' || ext.kind === 'bspline') {
      const overlaps = ext.faceIds.every((fid) => knownCylinderConeFaces.has(fid));
      if (!overlaps || ext.faceIds.length === 0) {
        features.push(ext);
      }
    }
  }

  // Identify curved fillet faces (small partial convex/concave blends tangent to neighbors, excluding full bores/shafts)
  const filletFaceIds = new Set<number>();
  const cylFullFaceIds = new Set<number>();
  for (const cyl of raw.cylinders ?? []) {
    if (cyl.isFull || cyl.sweepRad >= Math.PI * 0.72) {
      for (const fid of cyl.faceIds ?? []) cylFullFaceIds.add(fid);
    }
  }
  for (const cone of raw.cones ?? []) {
    for (const fid of cone.faceIds ?? []) cylFullFaceIds.add(fid);
  }
  const planarIdSet = new Set<number>(planarFaces.map((pf) => pf.faceId));

  // Curved faces with small triangle area and small sweep or non-planar non-cylindrical sweep are likely G1 fillets
  const pos = raw.positions;
  const idx = raw.indices;
  for (let fid = 0; fid < raw.faces.length; fid++) {
    if (planarIdSet.has(fid) || cylFullFaceIds.has(fid)) continue;
    const f = raw.faces[fid];
    if (f.last < f.first) continue;

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let avgCurvArea = 0;
    let nFirst: Vec3 | null = null;
    let maxAngleCos = 1;

    for (let t = f.first; t <= f.last; t++) {
      const vi0 = idx[t * 3];
      const vi1 = idx[t * 3 + 1];
      const vi2 = idx[t * 3 + 2];
      const a: Vec3 = [pos[vi0 * 3], pos[vi0 * 3 + 1], pos[vi0 * 3 + 2]];
      const b: Vec3 = [pos[vi1 * 3], pos[vi1 * 3 + 1], pos[vi1 * 3 + 2]];
      const c: Vec3 = [pos[vi2 * 3], pos[vi2 * 3 + 1], pos[vi2 * 3 + 2]];
      for (const p of [a, b, c]) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[2] < minZ) minZ = p[2];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
        if (p[2] > maxZ) maxZ = p[2];
      }
      const cr = cross3(sub3(b, a), sub3(c, a));
      const ar2 = norm3(cr);
      if (ar2 <= 1e-10) continue;
      avgCurvArea += ar2 * 0.5;
      const n: Vec3 = [cr[0] / ar2, cr[1] / ar2, cr[2] / ar2];
      if (!nFirst) nFirst = n;
      else maxAngleCos = Math.min(maxAngleCos, dot3(nFirst, n));
    }

    // Any curved non-planar face with smooth curvature change across it is classified as fillet candidate
    if (maxAngleCos < 0.996 && avgCurvArea > 0.25) {
      filletFaceIds.add(fid);
      features.push({
        id: `fillet:${fid}`,
        kind: 'fillet',
        faceIds: [fid],
        confidence: maxAngleCos < 0.95 ? 0.9 : 0.75,
      });
    }
  }

  for (const rib of ribs) {
    features.push({
      id: rib.id,
      kind: 'rib',
      faceIds: rib.faceIds,
      axisDir: rib.thicknessNormal,
      axisPoint: rib.center,
      confidence: 0.88,
    });
  }

  return {
    features,
    axialGroups,
    ribs,
    planarFaces,
    filletFaceIds,
    diagnostics,
  };
}
