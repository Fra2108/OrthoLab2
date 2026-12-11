import type { BrepAnalysisResult, PlanarFaceSummary } from '../brepAnalysis.ts';
import { dot3, norm3, sub3 } from '../frames.ts';
import type { ConeFeature, CylinderFeature, RawMesh } from '../stepLoader.ts';
import type { AxialGroupRecord, Bounds6, FeatureRecord, PatternRecord, TeachingFrame, Vec3 } from '../types.ts';
import type { ExtractedBrepFeature, HoleSubtype } from './types.ts';

const ISO_METRIC_TAP_TABLE: Array<{ designation: string; nominal: number; pitch: number; tapDrill: number }> = [
  { designation: 'M4x0.7', nominal: 4, pitch: 0.7, tapDrill: 3.3 },
  { designation: 'M5x0.8', nominal: 5, pitch: 0.8, tapDrill: 4.2 },
  { designation: 'M6x1', nominal: 6, pitch: 1.0, tapDrill: 5.0 },
  { designation: 'M8x1.25', nominal: 8, pitch: 1.25, tapDrill: 6.8 },
  { designation: 'M10x1.5', nominal: 10, pitch: 1.5, tapDrill: 8.5 },
  { designation: 'M12x1.75', nominal: 12, pitch: 1.75, tapDrill: 10.2 },
  { designation: 'M14x2', nominal: 14, pitch: 2.0, tapDrill: 12.0 },
  { designation: 'M16x2', nominal: 16, pitch: 2.0, tapDrill: 14.0 },
  { designation: 'M20x2.5', nominal: 20, pitch: 2.5, tapDrill: 17.5 },
  { designation: 'M24x3', nominal: 24, pitch: 3.0, tapDrill: 21.0 },
];

function roundSmart(v: number): number {
  return Number(v.toFixed(2));
}

function projectBoundsAlongDir(bounds: Bounds6, dir: Vec3): [number, number] {
  const xs = [bounds[0], bounds[3]];
  const ys = [bounds[1], bounds[4]];
  const zs = [bounds[2], bounds[5]];
  let minS = Infinity;
  let maxS = -Infinity;
  for (const x of xs) {
    for (const y of ys) {
      for (const z of zs) {
        const s = x * dir[0] + y * dir[1] + z * dir[2];
        if (s < minS) minS = s;
        if (s > maxS) maxS = s;
      }
    }
  }
  return [minS, maxS];
}

function solidSpanNearAxis(
  planarFaces: PlanarFaceSummary[],
  globalBounds: Bounds6,
  axisPoint: Vec3,
  axisDir: Vec3,
  radiusMm: number
): [number, number] {
  const probeR = Math.max(radiusMm * 1.4, 2.5);
  let minCap = Infinity;
  let maxCap = -Infinity;
  for (const pf of planarFaces) {
    if (Math.abs(dot3(pf.normal, axisDir)) < 0.96) continue;
    const perpOffset = sub3(pf.centroid, axisPoint);
    const along = dot3(perpOffset, axisDir);
    const radVec = sub3(perpOffset, [axisDir[0] * along, axisDir[1] * along, axisDir[2] * along]);
    const distPerp = norm3(radVec);
    // Plane whose bbox overlaps near the bore axis
    const nearBbox =
      axisPoint[0] >= pf.minX - probeR &&
      axisPoint[0] <= pf.maxX + probeR &&
      axisPoint[1] >= pf.minY - probeR &&
      axisPoint[1] <= pf.maxY + probeR &&
      axisPoint[2] >= pf.minZ - probeR &&
      axisPoint[2] <= pf.maxZ + probeR;
    if (nearBbox || distPerp <= Math.max(probeR, Math.sqrt(pf.area))) {
      const s = dot3(pf.centroid, axisDir);
      if (s < minCap) minCap = s;
      if (s > maxCap) maxCap = s;
    }
  }
  if (Number.isFinite(minCap) && Number.isFinite(maxCap) && maxCap - minCap > 0.5) {
    return [minCap, maxCap];
  }
  return projectBoundsAlongDir(globalBounds, axisDir);
}

function estimateFilletRadiusFromMesh(raw: RawMesh, faceId: number): number | undefined {
  const f = raw.faces[faceId];
  if (!f || f.last <= f.first) return undefined;
  const pos = raw.positions;
  const idx = raw.indices;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  const norms: Vec3[] = [];
  for (let t = f.first; t <= f.last; t++) {
    const i0 = idx[t * 3] * 3;
    const i1 = idx[t * 3 + 1] * 3;
    const i2 = idx[t * 3 + 2] * 3;
    const a: Vec3 = [pos[i0], pos[i0 + 1], pos[i0 + 2]];
    const b: Vec3 = [pos[i1], pos[i1 + 1], pos[i1 + 2]];
    const c: Vec3 = [pos[i2], pos[i2 + 1], pos[i2 + 2]];
    for (const p of [a, b, c]) {
      if (p[0] < minX) minX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[2] < minZ) minZ = p[2];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] > maxY) maxY = p[1];
      if (p[2] > maxZ) maxZ = p[2];
    }
    const u = sub3(b, a);
    const v = sub3(c, a);
    const nx = u[1] * v[2] - u[2] * v[1];
    const ny = u[2] * v[0] - u[0] * v[2];
    const nz = u[0] * v[1] - u[1] * v[0];
    const nl = Math.hypot(nx, ny, nz);
    if (nl > 1e-8) norms.push([nx / nl, ny / nl, nz / nl]);
  }
  if (norms.length < 2) return undefined;
  let minDot = 1;
  for (let i = 1; i < norms.length; i++) {
    minDot = Math.min(minDot, dot3(norms[0], norms[i]));
  }
  const theta = Math.acos(Math.max(-1, Math.min(1, minDot)));
  if (theta < 0.2) return undefined;
  const extents = [maxX - minX, maxY - minY, maxZ - minZ].sort((a, b) => a - b);
  const chordApprox = extents[1]; // middle extent corresponds to cross-blend arc chord
  if (chordApprox < 0.4) return undefined;
  const est = chordApprox / (2 * Math.sin(theta * 0.5));
  if (!Number.isFinite(est) || est < 0.3 || est > 80) return undefined;
  return roundSmart(est);
}

export interface ExtractBrepFeaturesInput {
  rawMesh?: RawMesh;
  analysis?: BrepAnalysisResult;
  features?: FeatureRecord[];
  axialGroups?: AxialGroupRecord[];
  patterns?: PatternRecord[];
  teachingFrame?: TeachingFrame;
  bounds: Bounds6;
}

export function extractBrepDimensionFeatures(input: ExtractBrepFeaturesInput): ExtractedBrepFeature[] {
  const out: ExtractedBrepFeature[] = [];
  const raw = input.rawMesh;
  const analysis = input.analysis;
  const planarFaces = analysis?.planarFaces ?? [];
  const axialGroups = input.axialGroups ?? analysis?.axialGroups ?? [];
  const rawCyls: CylinderFeature[] = raw?.cylinders ?? [];
  const rawCones: ConeFeature[] = raw?.cones ?? [];
  const baseFeatures: FeatureRecord[] = input.features ?? analysis?.features ?? [];
  const bounds = input.bounds;

  const cylById = new Map<string, CylinderFeature>();
  rawCyls.forEach((c, idx) => cylById.set(c.id ?? `cyl:${idx}`, c));
  const coneById = new Map<string, ConeFeature>();
  rawCones.forEach((c, idx) => coneById.set(c.id ?? `cone:${idx}`, c));

  const consumedFeatureIds = new Set<string>();
  const holeFeatures: ExtractedBrepFeature[] = [];

  // 1. Coaxial bore families (Counterbore, Countersink, Through/Blind/Threaded Holes)
  const boreGroups = axialGroups.filter((g) => g.isBore);
  for (const grp of boreGroups) {
    const grpCyls: Array<{ id: string; cyl: CylinderFeature; feat?: FeatureRecord }> = [];
    const grpCones: Array<{ id: string; cone: ConeFeature; feat?: FeatureRecord }> = [];
    for (const fid of grp.featureIds) {
      const f = baseFeatures.find((bf) => bf.id === fid);
      const rc = cylById.get(fid);
      if (rc) grpCyls.push({ id: fid, cyl: rc, feat: f });
      else if (f && f.kind === 'cylinder' && f.radius !== undefined) {
        grpCyls.push({
          id: fid,
          cyl: {
            id: fid,
            faceIds: f.faceIds,
            axisPoint: f.axisPoint ?? grp.axisPoint,
            axisDir: f.axisDir ?? grp.axisDir,
            radius: f.radius,
            sMin: f.sMin ?? 0,
            sMax: f.sMax ?? 10,
            sweepRad: f.sweepRad ?? Math.PI * 2,
            isFull: f.isFull ?? true,
            isBore: true,
          },
          feat: f,
        });
      }
      const rcone = coneById.get(fid);
      if (rcone) grpCones.push({ id: fid, cone: rcone, feat: f });
    }

    if (grpCyls.length === 0 && grpCones.length === 0) continue;

    // Sort bore cylinders by radius descending to spot counterbore + pilot bore
    const sortedCyls = [...grpCyls].sort((a, b) => b.cyl.radius - a.cyl.radius);
    const primarySmall = sortedCyls[sortedCyls.length - 1];
    const axisPt = grp.axisPoint;
    const axisDir = grp.axisDir;

    // Check span along axisDir
    const allSMin = Math.min(
      ...grpCyls.map((c) => Math.min(c.cyl.sMin, c.cyl.sMax)),
      ...grpCones.map((c) => Math.min(c.cone.sMin, c.cone.sMax))
    );
    const allSMax = Math.max(
      ...grpCyls.map((c) => Math.max(c.cyl.sMin, c.cyl.sMax)),
      ...grpCones.map((c) => Math.max(c.cone.sMin, c.cone.sMax))
    );
    const [solidMinS, solidMaxS] = solidSpanNearAxis(
      planarFaces,
      bounds,
      axisPt,
      axisDir,
      primarySmall?.cyl.radius ?? grp.radius ?? 5
    );
    const spanDepth = Math.max(0.1, allSMax - allSMin);
    const solidThick = Math.max(0.1, solidMaxS - solidMinS);
    const isThrough =
      Math.abs(allSMin - solidMinS) <= 0.5 && Math.abs(allSMax - solidMaxS) <= 0.5 && spanDepth >= solidThick * 0.92;

    if (sortedCyls.length >= 2 && sortedCyls[0].cyl.radius > primarySmall.cyl.radius + 0.35) {
      // Counterbore (lamatura)
      const cb = sortedCyls[0].cyl;
      const pilot = primarySmall.cyl;
      const cbDepth = roundSmart(Math.abs(cb.sMax - cb.sMin));
      const allFaces = Array.from(new Set(grpCyls.flatMap((g) => g.cyl.faceIds ?? [])));
      const id = `hole_cbore:${grp.id}`;
      for (const g of grpCyls) consumedFeatureIds.add(g.id);
      for (const c of grpCones) consumedFeatureIds.add(c.id);
      const holeRec: ExtractedBrepFeature = {
        id,
        kind: 'hole',
        holeSubtype: 'counterbore',
        faceIds: allFaces,
        edgeIds: [],
        bodyId: 0,
        originFeatureId: primarySmall.id,
        coaxialGroupId: grp.id,
        axisPoint: axisPt,
        axisDir,
        center3D: [
          axisPt[0] + axisDir[0] * ((allSMin + allSMax) * 0.5),
          axisPt[1] + axisDir[1] * ((allSMin + allSMax) * 0.5),
          axisPt[2] + axisDir[2] * ((allSMin + allSMax) * 0.5),
        ],
        radiusMm: roundSmart(pilot.radius),
        diameterMm: roundSmart(pilot.radius * 2),
        depthMm: isThrough ? undefined : roundSmart(spanDepth),
        counterbore: {
          diameterMm: roundSmart(cb.radius * 2),
          depthMm: cbDepth,
          pilotDiameterMm: roundSmart(pilot.radius * 2),
          pilotThrough: isThrough,
        },
        requiredDofs: ['diameter', 'counterbore', 'posX', 'posY', ...(isThrough ? [] : ['depth'])],
        isInternal: true,
        confidence: 0.95,
      };
      holeFeatures.push(holeRec);
      out.push(holeRec);
      continue;
    }

    // Countersink (svasatura): conical frustum coaxial with bore
    const csCone = grpCones.find(({ cone }) => {
      const dr = Math.abs(cone.rMax - cone.rMin);
      const len = Math.max(0.1, Math.abs(cone.sMax - cone.sMin));
      const halfAngleDeg = (Math.atan2(dr, len) * 180) / Math.PI;
      return dr >= 0.35 && halfAngleDeg >= 20 && halfAngleDeg <= 70;
    });

    if (csCone && primarySmall) {
      const dr = Math.abs(csCone.cone.rMax - csCone.cone.rMin);
      const len = Math.max(0.1, Math.abs(csCone.cone.sMax - csCone.cone.sMin));
      const fullAngleDeg = Math.round(2 * ((Math.atan2(dr, len) * 180) / Math.PI));
      const majorDia = roundSmart(csCone.cone.rMax * 2);
      const pilotDia = roundSmart(primarySmall.cyl.radius * 2);

      // Check ISO metric thread candidate: 90 deg (or ~90 deg) lead-in chamfer + exact ISO tap drill diameter
      const threadMatch =
        Math.abs(fullAngleDeg - 90) <= 8 && dr <= 1.6
          ? ISO_METRIC_TAP_TABLE.find((t) => Math.abs(t.tapDrill - pilotDia) <= 0.18)
          : undefined;

      const allFaces = Array.from(
        new Set([...grpCyls.flatMap((g) => g.cyl.faceIds ?? []), ...grpCones.flatMap((g) => g.cone.faceIds ?? [])])
      );
      for (const g of grpCyls) consumedFeatureIds.add(g.id);
      for (const c of grpCones) consumedFeatureIds.add(c.id);

      const subtype: HoleSubtype = threadMatch ? 'threaded' : 'countersink';
      const id = threadMatch ? `hole_thread:${grp.id}` : `hole_csink:${grp.id}`;
      const holeRec: ExtractedBrepFeature = {
        id,
        kind: 'hole',
        holeSubtype: subtype,
        faceIds: allFaces,
        edgeIds: [],
        bodyId: 0,
        originFeatureId: primarySmall.id,
        coaxialGroupId: grp.id,
        axisPoint: axisPt,
        axisDir,
        center3D: [
          axisPt[0] + axisDir[0] * ((allSMin + allSMax) * 0.5),
          axisPt[1] + axisDir[1] * ((allSMin + allSMax) * 0.5),
          axisPt[2] + axisDir[2] * ((allSMin + allSMax) * 0.5),
        ],
        radiusMm: roundSmart(primarySmall.cyl.radius),
        diameterMm: threadMatch ? threadMatch.nominal : pilotDia,
        depthMm: isThrough ? undefined : roundSmart(spanDepth),
        ...(threadMatch
          ? {
              threadSpec: {
                designation: threadMatch.designation,
                nominalMm: threadMatch.nominal,
                pitchMm: threadMatch.pitch,
              },
            }
          : {
              countersink: {
                diameterMm: majorDia,
                angleDeg: fullAngleDeg,
                pilotDiameterMm: pilotDia,
                pilotThrough: isThrough,
              },
            }),
        requiredDofs: ['diameter', 'posX', 'posY', ...(isThrough ? [] : ['depth'])],
        isInternal: true,
        confidence: 0.94,
      };
      holeFeatures.push(holeRec);
      out.push(holeRec);
      continue;
    }

    // Standard single through or blind hole (or multi-segment contiguous bore)
    if (primarySmall) {
      const allFaces = Array.from(new Set(grpCyls.flatMap((g) => g.cyl.faceIds ?? [])));
      for (const g of grpCyls) consumedFeatureIds.add(g.id);
      const subtype: HoleSubtype = isThrough ? 'through' : 'blind';
      const id = `hole:${primarySmall.id}`;
      const holeRec: ExtractedBrepFeature = {
        id,
        kind: 'hole',
        holeSubtype: subtype,
        faceIds: allFaces,
        edgeIds: [],
        bodyId: 0,
        originFeatureId: primarySmall.id,
        coaxialGroupId: grp.id,
        axisPoint: axisPt,
        axisDir,
        center3D: [
          axisPt[0] + axisDir[0] * ((allSMin + allSMax) * 0.5),
          axisPt[1] + axisDir[1] * ((allSMin + allSMax) * 0.5),
          axisPt[2] + axisDir[2] * ((allSMin + allSMax) * 0.5),
        ],
        radiusMm: roundSmart(primarySmall.cyl.radius),
        diameterMm: roundSmart(primarySmall.cyl.radius * 2),
        depthMm: isThrough ? undefined : roundSmart(spanDepth),
        requiredDofs: isThrough ? ['diameter', 'posX', 'posY'] : ['diameter', 'depth', 'posX', 'posY'],
        isInternal: true,
        confidence: primarySmall.cyl.isFull ? 0.98 : 0.86,
      };
      holeFeatures.push(holeRec);
      out.push(holeRec);
    }
  }

  // Fallback for standalone bore FeatureRecords not placed into boreGroups
  for (const bf of baseFeatures) {
    if (consumedFeatureIds.has(bf.id)) continue;
    if (bf.kind === 'cylinder' && bf.isBore && bf.radius !== undefined) {
      const rawC = cylById.get(bf.id);
      const sMin = bf.sMin ?? rawC?.sMin ?? 0;
      const sMax = bf.sMax ?? rawC?.sMax ?? 10;
      const span = Math.max(0.1, Math.abs(sMax - sMin));
      const axisDir = bf.axisDir ?? [0, 0, 1];
      const axisPt = bf.axisPoint ?? [0, 0, 0];
      const [solidMinS, solidMaxS] = solidSpanNearAxis(planarFaces, bounds, axisPt, axisDir, bf.radius);
      const isThrough =
        Math.abs(Math.min(sMin, sMax) - solidMinS) <= 0.5 &&
        Math.abs(Math.max(sMin, sMax) - solidMaxS) <= 0.5;
      consumedFeatureIds.add(bf.id);
      const holeRec: ExtractedBrepFeature = {
        id: `hole:${bf.id}`,
        kind: 'hole',
        holeSubtype: isThrough ? 'through' : 'blind',
        faceIds: bf.faceIds,
        edgeIds: [],
        bodyId: 0,
        originFeatureId: bf.id,
        coaxialGroupId: bf.axialGroupId,
        axisPoint: axisPt,
        axisDir,
        center3D: [
          axisPt[0] + axisDir[0] * ((sMin + sMax) * 0.5),
          axisPt[1] + axisDir[1] * ((sMin + sMax) * 0.5),
          axisPt[2] + axisDir[2] * ((sMin + sMax) * 0.5),
        ],
        radiusMm: roundSmart(bf.radius),
        diameterMm: roundSmart(bf.radius * 2),
        depthMm: isThrough ? undefined : roundSmart(span),
        requiredDofs: isThrough ? ['diameter', 'posX', 'posY'] : ['diameter', 'depth', 'posX', 'posY'],
        isInternal: true,
        confidence: bf.confidence,
      };
      holeFeatures.push(holeRec);
      out.push(holeRec);
    }
  }

  // 2. Chamfer extraction (unconsumed cones with finite beveled frustum & 30/45/60 planar bevel strips)
  const rawChamfers: Array<{ id: string; faceIds: number[]; dist: number; angle: number; center: Vec3 }> = [];
  for (const [id, cone] of coneById.entries()) {
    if (consumedFeatureIds.has(id)) continue;
    const dr = Math.abs(cone.rMax - cone.rMin);
    const len = Math.abs(cone.sMax - cone.sMin);
    if (dr < 0.25 || len < 0.25) continue;
    const halfAngleDeg = (Math.atan2(dr, len) * 180) / Math.PI;
    // Chamfer frustum: typical bevel 15..75 deg with leg <= 12mm
    if (halfAngleDeg >= 15 && halfAngleDeg <= 75 && Math.min(dr, len) <= 12) {
      consumedFeatureIds.add(id);
      const midS = (cone.sMin + cone.sMax) * 0.5;
      rawChamfers.push({
        id,
        faceIds: cone.faceIds ?? [],
        dist: roundSmart(len),
        angle: Math.round(halfAngleDeg),
        center: [
          cone.axisPoint[0] + cone.axisDir[0] * midS,
          cone.axisPoint[1] + cone.axisDir[1] * midS,
          cone.axisPoint[2] + cone.axisDir[2] * midS,
        ],
      });
    }
  }

  // Detect beveled planar chamfer strips (~45° or ~30°/60° narrow flat planes)
  for (const pf of planarFaces) {
    const axAlign = Math.max(Math.abs(pf.normal[0]), Math.abs(pf.normal[1]), Math.abs(pf.normal[2]));
    if (axAlign > 0.96 || axAlign < 0.45) continue;
    const dx = pf.maxX - pf.minX;
    const dy = pf.maxY - pf.minY;
    const dz = pf.maxZ - pf.minZ;
    const dims = [dx, dy, dz].sort((a, b) => a - b);
    const bevelLeg = dims[1];
    if (bevelLeg >= 0.4 && bevelLeg <= 10 && pf.area < 450) {
      const angRad = Math.acos(Math.min(1, axAlign));
      const angDeg = Math.round((angRad * 180) / Math.PI);
      if (Math.abs(angDeg - 45) <= 4 || Math.abs(angDeg - 30) <= 3 || Math.abs(angDeg - 60) <= 3) {
        rawChamfers.push({
          id: `chamfer_plane:${pf.faceId}`,
          faceIds: [pf.faceId],
          dist: roundSmart(bevelLeg),
          angle: angDeg,
          center: pf.centroid,
        });
      }
    }
  }

  // Group identical chamfers
  const chamferGroups = new Map<string, typeof rawChamfers>();
  for (const ch of rawChamfers) {
    const key = `${ch.dist.toFixed(1)}x${ch.angle}`;
    const arr = chamferGroups.get(key) ?? [];
    arr.push(ch);
    chamferGroups.set(key, arr);
  }
  for (const [key, grp] of chamferGroups.entries()) {
    const rep = grp[0];
    out.push({
      id: `chamfer:${key}`,
      kind: 'chamfer',
      faceIds: Array.from(new Set(grp.flatMap((g) => g.faceIds))),
      edgeIds: [],
      bodyId: 0,
      center3D: rep.center,
      chamfer: {
        distanceMm: rep.dist,
        angleDeg: rep.angle,
        count: grp.length,
        groupedFeatureIds: grp.map((g) => g.id),
      },
      requiredDofs: ['chamfer'],
      confidence: 0.9,
    });
  }

  // 3. External Cylinders & Bosses (shafts, hubs, stepped cylinders)
  const extCylFeatures = baseFeatures.filter(
    (f) => !consumedFeatureIds.has(f.id) && f.kind === 'cylinder' && !f.isBore && (f.radius ?? 0) > 0.3
  );
  const overallSpanX = bounds[3] - bounds[0];
  const overallSpanY = bounds[4] - bounds[1];
  const overallSpanZ = bounds[5] - bounds[2];
  const maxSolidSpan = Math.max(overallSpanX, overallSpanY, overallSpanZ, 1);

  for (const cf of extCylFeatures) {
    consumedFeatureIds.add(cf.id);
    const rawC = cylById.get(cf.id);
    const r = cf.radius ?? rawC?.radius ?? 0;
    const d = roundSmart(r * 2);
    const len = roundSmart(Math.abs((cf.sMax ?? rawC?.sMax ?? 0) - (cf.sMin ?? rawC?.sMin ?? 0)));
    const axisDir = cf.axisDir ?? rawC?.axisDir ?? [0, 0, 1];
    const axisPt = cf.axisPoint ?? rawC?.axisPoint ?? [0, 0, 0];
    const midS = ((cf.sMin ?? 0) + (cf.sMax ?? 0)) * 0.5;
    // Classify short protruding pads (non-full-body cylinder) as Boss when solid is significantly wider
    const isBoss = len > 0.4 && len < d * 0.85 && maxSolidSpan > d * 1.45 && (cf.isFull ?? true);
    out.push({
      id: `${isBoss ? 'boss' : 'cyl'}:${cf.id}`,
      kind: isBoss ? 'boss' : 'cylinder',
      faceIds: cf.faceIds,
      edgeIds: [],
      bodyId: 0,
      originFeatureId: cf.id,
      coaxialGroupId: cf.axialGroupId,
      axisPoint: axisPt,
      axisDir,
      center3D: [axisPt[0] + axisDir[0] * midS, axisPt[1] + axisDir[1] * midS, axisPt[2] + axisDir[2] * midS],
      radiusMm: roundSmart(r),
      diameterMm: d,
      lengthMm: len > 0.5 ? len : undefined,
      requiredDofs: len > 0.5 ? ['diameter', 'length'] : ['diameter'],
      confidence: cf.confidence,
    });
  }

  // 4. Fillets (grouped by radius; exclude giant curved casting shells and noisy sub-mm variants)
  const filletMaxR = Math.min(18, maxSolidSpan * 0.14);
  const filletMap = new Map<string, { radiusMm: number; faceIds: number[]; ids: string[]; center?: Vec3 }>();
  for (const bf of baseFeatures) {
    if (consumedFeatureIds.has(bf.id)) continue;
    if (bf.kind === 'fillet') {
      let r = bf.radius;
      if (r === undefined && raw && bf.faceIds.length > 0) {
        r = estimateFilletRadiusFromMesh(raw, bf.faceIds[0]);
      }
      if (r === undefined || r < 0.35 || r > filletMaxR) continue;
      const rRound = r > 6 ? Math.round(r * 2) / 2 : roundSmart(r);
      const key = rRound.toFixed(1);
      const prev = filletMap.get(key);
      if (prev) {
        prev.faceIds.push(...bf.faceIds);
        prev.ids.push(bf.id);
      } else {
        filletMap.set(key, {
          radiusMm: rRound,
          faceIds: [...bf.faceIds],
          ids: [bf.id],
          center: bf.axisPoint,
        });
      }
      consumedFeatureIds.add(bf.id);
    }
  }
  const sortedFilletGroups = Array.from(filletMap.entries())
    .sort((a, b) => b[1].ids.length - a[1].ids.length || a[1].radiusMm - b[1].radiusMm)
    .slice(0, 6);
  for (const [key, fg] of sortedFilletGroups) {
    out.push({
      id: `fillet:R${key}`,
      kind: 'fillet',
      faceIds: Array.from(new Set(fg.faceIds)),
      edgeIds: [],
      bodyId: 0,
      center3D: fg.center,
      radiusMm: fg.radiusMm,
      fillet: {
        radiusMm: fg.radiusMm,
        count: fg.ids.length,
        groupedFeatureIds: fg.ids,
      },
      requiredDofs: ['radius'],
      confidence: 0.85,
    });
  }

  // 5. Slots & Pockets (from explicit slot_keyway records + recessed internal planar floor/walls)
  for (const bf of baseFeatures) {
    if (bf.kind === 'slot_keyway') {
      out.push({
        id: `slot:${bf.id}`,
        kind: 'slot',
        faceIds: bf.faceIds,
        edgeIds: [],
        bodyId: 0,
        originFeatureId: bf.id,
        axisPoint: bf.axisPoint,
        axisDir: bf.axisDir,
        widthMm: bf.radius ? roundSmart(bf.radius * 2) : undefined,
        lengthMm: bf.sMax !== undefined && bf.sMin !== undefined ? roundSmart(Math.abs(bf.sMax - bf.sMin)) : undefined,
        requiredDofs: ['width', 'length'],
        isInternal: true,
        confidence: bf.confidence,
      });
    }
  }

  // Detect internal recessed pockets: planar face recessed inside solid bounding box along its outward normal
  for (const pf of planarFaces) {
    if (pf.area < 16) continue;
    const [gxMin, gyMin, gzMin, gxMax, gyMax, gzMax] = bounds;
    const tolB = 0.6;
    const isOnExteriorBoundary =
      (Math.abs(pf.normal[0]) > 0.96 &&
        ((pf.normal[0] < 0 && Math.abs(pf.centroid[0] - gxMin) < tolB) ||
          (pf.normal[0] > 0 && Math.abs(pf.centroid[0] - gxMax) < tolB))) ||
      (Math.abs(pf.normal[1]) > 0.96 &&
        ((pf.normal[1] < 0 && Math.abs(pf.centroid[1] - gyMin) < tolB) ||
          (pf.normal[1] > 0 && Math.abs(pf.centroid[1] - gyMax) < tolB))) ||
      (Math.abs(pf.normal[2]) > 0.96 &&
        ((pf.normal[2] < 0 && Math.abs(pf.centroid[2] - gzMin) < tolB) ||
          (pf.normal[2] > 0 && Math.abs(pf.centroid[2] - gzMax) < tolB)));
    if (isOnExteriorBoundary) continue;

    // Must be axis-aligned internal recessed floor with outer faces further ahead along pf.normal
    const maxN = Math.max(Math.abs(pf.normal[0]), Math.abs(pf.normal[1]), Math.abs(pf.normal[2]));
    if (maxN < 0.96) continue;
    const axisIdx = Math.abs(pf.normal[0]) > 0.9 ? 0 : Math.abs(pf.normal[1]) > 0.9 ? 1 : 2;
    const sign = pf.normal[axisIdx] > 0 ? 1 : -1;
    const otherA = (axisIdx + 1) % 3;
    const otherB = (axisIdx + 2) % 3;
    const pfMin = [pf.minX, pf.minY, pf.minZ];
    const pfMax = [pf.maxX, pf.maxY, pf.maxZ];
    const outerExtFace = planarFaces.find((o) => {
      if (o.faceId === pf.faceId) return false;
      if (dot3(o.normal, pf.normal) <= 0.96) return false;
      if ((o.centroid[axisIdx] - pf.centroid[axisIdx]) * sign <= 0.8) return false;
      if (o.area <= pf.area * 1.2) return false;
      // Require genuine lateral enclosure on both orthogonal axes (distinguishes pockets from exterior casting shoulders)
      const oMin = [o.minX, o.minY, o.minZ];
      const oMax = [o.maxX, o.maxY, o.maxZ];
      return (
        pfMin[otherA] >= oMin[otherA] + 0.5 &&
        pfMax[otherA] <= oMax[otherA] - 0.5 &&
        pfMin[otherB] >= oMin[otherB] + 0.5 &&
        pfMax[otherB] <= oMax[otherB] - 0.5
      );
    });
    if (!outerExtFace) continue;

    const depthMm = roundSmart(Math.abs(outerExtFace.centroid[axisIdx] - pf.centroid[axisIdx]));
    const spans = [
      axisIdx !== 0 ? pf.maxX - pf.minX : -1,
      axisIdx !== 1 ? pf.maxY - pf.minY : -1,
      axisIdx !== 2 ? pf.maxZ - pf.minZ : -1,
    ].filter((v) => v > 0);
    const widthMm = roundSmart(Math.min(...spans));
    const lengthMm = roundSmart(Math.max(...spans));
    if (widthMm < 2 || depthMm < 0.8) continue;

    const isSlotLike = lengthMm > widthMm * 2.1;
    out.push({
      id: `${isSlotLike ? 'slot' : 'pocket'}:face_${pf.faceId}`,
      kind: isSlotLike ? 'slot' : 'pocket',
      faceIds: [pf.faceId],
      edgeIds: [],
      bodyId: pf.bodyId,
      center3D: pf.centroid,
      planeNormal: pf.normal,
      planeAreaMm2: pf.area,
      bounds3D: [pf.minX, pf.minY, pf.minZ, pf.maxX, pf.maxY, pf.maxZ],
      widthMm,
      lengthMm,
      depthMm,
      requiredDofs: ['width', 'length', 'depth'],
      isInternal: true,
      confidence: 0.85,
    });
  }

  // 6. Pattern Recognition (Circular PCD & Rectangular/Linear Bolt Patterns in 3D)
  const holeBuckets = new Map<string, ExtractedBrepFeature[]>();
  for (const hf of holeFeatures) {
    if (!hf.axisDir || !hf.center3D || hf.diameterMm === undefined) continue;
    const ad = hf.axisDir;
    const sub = hf.holeSubtype ?? 'through';
    const dep = hf.depthMm !== undefined ? hf.depthMm.toFixed(1) : 'thru';
    const key = `${sub}|${dep}|${hf.diameterMm.toFixed(1)}|${Math.round(Math.abs(ad[0]) * 10)}_${Math.round(Math.abs(ad[1]) * 10)}_${Math.round(Math.abs(ad[2]) * 10)}`;
    const list = holeBuckets.get(key) ?? [];
    list.push(hf);
    holeBuckets.set(key, list);
  }

  for (const [, bucket] of holeBuckets.entries()) {
    if (bucket.length < 2) continue;
    const dNom = bucket[0].diameterMm!;
    const ad = bucket[0].axisDir!;

    // Compute 2D coordinates perpendicular to ad
    const ref: Vec3 = Math.abs(ad[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
    const uRaw: Vec3 = [
      ad[1] * ref[2] - ad[2] * ref[1],
      ad[2] * ref[0] - ad[0] * ref[2],
      ad[0] * ref[1] - ad[1] * ref[0],
    ];
    const uLen = Math.max(1e-9, norm3(uRaw));
    const u: Vec3 = [uRaw[0] / uLen, uRaw[1] / uLen, uRaw[2] / uLen];
    const v: Vec3 = [
      ad[1] * u[2] - ad[2] * u[1],
      ad[2] * u[0] - ad[0] * u[2],
      ad[0] * u[1] - ad[1] * u[0],
    ];

    const pts2 = bucket.map((h) => ({
      h,
      x: dot3(h.center3D!, u),
      y: dot3(h.center3D!, v),
    }));

    // Check circular PCD pattern when >= 3 holes lie on common circle around centroid or coaxial hub
    if (pts2.length >= 3) {
      const cx = pts2.reduce((s, p) => s + p.x, 0) / pts2.length;
      const cy = pts2.reduce((s, p) => s + p.y, 0) / pts2.length;
      const radii = pts2.map((p) => Math.hypot(p.x - cx, p.y - cy));
      const meanR = radii.reduce((s, r) => s + r, 0) / radii.length;
      const maxRadErr = Math.max(...radii.map((r) => Math.abs(r - meanR)));
      if (meanR > 4 && maxRadErr <= 0.35) {
        const angles = pts2
          .map((p) => {
            let ang = Math.atan2(p.y - cy, p.x - cx);
            if (ang < 0) ang += Math.PI * 2;
            return ang;
          })
          .sort((a, b) => a - b);
        const gaps: number[] = [];
        for (let k = 1; k < angles.length; k++) gaps.push(angles[k] - angles[k - 1]);
        gaps.push(angles[0] + Math.PI * 2 - angles[angles.length - 1]);
        const ideal = (Math.PI * 2) / pts2.length;
        const equispaced = Math.max(...gaps.map((g) => Math.abs(g - ideal))) <= 0.1;

        const center3D: Vec3 = [
          bucket.reduce((s, h) => s + h.center3D![0], 0) / bucket.length,
          bucket.reduce((s, h) => s + h.center3D![1], 0) / bucket.length,
          bucket.reduce((s, h) => s + h.center3D![2], 0) / bucket.length,
        ];
        const patId = `pattern:pcd_${Math.round(meanR * 2)}_${pts2.length}x${dNom}`;
        for (const h of bucket) h.coveredByPatternId = patId;
        out.push({
          id: patId,
          kind: 'pattern',
          faceIds: Array.from(new Set(bucket.flatMap((h) => h.faceIds))),
          edgeIds: [],
          bodyId: 0,
          axisPoint: center3D,
          axisDir: ad,
          center3D,
          diameterMm: dNom,
          pattern: {
            patternKind: 'CIRCULAR',
            count: pts2.length,
            pcdDiameterMm: roundSmart(meanR * 2),
            memberFeatureIds: bucket.map((h) => h.id),
            memberDiameterMm: dNom,
            equispaced,
          },
          requiredDofs: ['pcd', 'patternCount', 'memberDiameter'],
          confidence: 0.96,
        });
        continue;
      }
    }

    // Check rectangular or linear grid pattern
    const xsUnique = Array.from(new Set(pts2.map((p) => Math.round(p.x * 10) / 10))).sort((a, b) => a - b);
    const ysUnique = Array.from(new Set(pts2.map((p) => Math.round(p.y * 10) / 10))).sort((a, b) => a - b);
    if (xsUnique.length * ysUnique.length === pts2.length && pts2.length >= 2) {
      const patId = `pattern:rect_${xsUnique.length}x${ysUnique.length}_d${dNom}`;
      for (const h of bucket) h.coveredByPatternId = patId;
      const pitchX = xsUnique.length > 1 ? roundSmart(xsUnique[1] - xsUnique[0]) : undefined;
      const pitchY = ysUnique.length > 1 ? roundSmart(ysUnique[1] - ysUnique[0]) : undefined;
      const center3D: Vec3 = [
        bucket.reduce((s, h) => s + h.center3D![0], 0) / bucket.length,
        bucket.reduce((s, h) => s + h.center3D![1], 0) / bucket.length,
        bucket.reduce((s, h) => s + h.center3D![2], 0) / bucket.length,
      ];
      const patDofs = ['patternCount', 'memberDiameter'];
      if (xsUnique.length > 1) patDofs.push('posX');
      if (ysUnique.length > 1) patDofs.push('posY');
      if (xsUnique.length <= 1 && ysUnique.length <= 1) patDofs.push('posX');
      out.push({
        id: patId,
        kind: 'pattern',
        faceIds: Array.from(new Set(bucket.flatMap((h) => h.faceIds))),
        edgeIds: [],
        bodyId: 0,
        axisPoint: center3D,
        axisDir: ad,
        center3D,
        diameterMm: dNom,
        pattern: {
          patternKind: xsUnique.length > 1 && ysUnique.length > 1 ? 'RECTANGULAR' : 'LINEAR',
          count: pts2.length,
          pitchXMm: pitchX,
          pitchYMm: pitchY,
          rows: ysUnique.length,
          cols: xsUnique.length,
          memberFeatureIds: bucket.map((h) => h.id),
          memberDiameterMm: dNom,
        },
        requiredDofs: patDofs,
        confidence: 0.92,
      });
    }
  }

  // 7. Primary Planar Envelope / Stepped Planar Faces
  if (planarFaces.length > 0) {
    const sortedPlanar = [...planarFaces].sort((a, b) => b.area - a.area);
    for (const pf of sortedPlanar.slice(0, 12)) {
      out.push({
        id: `planar:face_${pf.faceId}`,
        kind: 'planar',
        faceIds: [pf.faceId],
        edgeIds: [],
        bodyId: pf.bodyId,
        center3D: pf.centroid,
        planeNormal: pf.normal,
        planeAreaMm2: pf.area,
        bounds3D: [pf.minX, pf.minY, pf.minZ, pf.maxX, pf.maxY, pf.maxZ],
        requiredDofs: [],
        confidence: 0.99,
      });
    }
  }

  return out;
}
