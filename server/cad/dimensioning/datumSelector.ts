import type { PlanarFaceSummary } from '../brepAnalysis.ts';
import { dot3, norm3 } from '../frames.ts';
import type { Bounds6, TeachingFrame, Vec3 } from '../types.ts';
import type { DatumSystemSpec, DatumTargetSpec, ExtractedBrepFeature } from './types.ts';

function absDot(a: Vec3, b: Vec3): number {
  return Math.abs(dot3(a, b));
}

function isBoundaryAlignedPlane(pf: PlanarFaceSummary, bounds: Bounds6): boolean {
  const tol = 0.6;
  const [x0, y0, z0, x1, y1, z1] = bounds;
  if (Math.abs(pf.normal[0]) > 0.96) {
    return Math.abs(pf.centroid[0] - x0) < tol || Math.abs(pf.centroid[0] - x1) < tol;
  }
  if (Math.abs(pf.normal[1]) > 0.96) {
    return Math.abs(pf.centroid[1] - y0) < tol || Math.abs(pf.centroid[1] - y1) < tol;
  }
  if (Math.abs(pf.normal[2]) > 0.96) {
    return Math.abs(pf.centroid[2] - z0) < tol || Math.abs(pf.centroid[2] - z1) < tol;
  }
  return false;
}

/**
 * ISO 5459 Datum System Selector:
 * - Datum A: Primary plane of maximum external support area & geometric stability (or end plane of main cylinder).
 * - Datum B: Orthogonal secondary plane OR primary mechanical bore/shaft axis.
 * - Datum C: Tertiary mutually orthogonal plane OR secondary indexing hole axis.
 */
export function selectIsoDatumSystem(
  planarFaces: PlanarFaceSummary[],
  features: ExtractedBrepFeature[],
  bounds: Bounds6,
  teachingFrame?: TeachingFrame
): DatumSystemSpec {
  const tf: TeachingFrame = teachingFrame ?? {
    origin: [bounds[0], bounds[1], bounds[2]],
    x_axis: [1, 0, 0],
    y_axis: [0, 1, 0],
    z_axis: [0, 0, 1],
  };

  // Rank planar faces by area * stability (prefer exterior boundary mounting planes)
  const rankedPlanes = [...planarFaces]
    .map((pf) => {
      const extBonus = isBoundaryAlignedPlane(pf, bounds) ? 1.35 : 0.75;
      const orthoBonus =
        Math.max(absDot(pf.normal, tf.x_axis), absDot(pf.normal, tf.y_axis), absDot(pf.normal, tf.z_axis)) > 0.95
          ? 1.15
          : 0.7;
      return { pf, score: pf.area * extBonus * orthoBonus };
    })
    .sort((a, b) => b.score - a.score);

  const primaryBore = features
    .filter((f) => f.kind === 'hole' && (f.diameterMm ?? 0) > 0 && f.axisDir && f.axisPoint)
    .sort((a, b) => (b.diameterMm ?? 0) - (a.diameterMm ?? 0))[0];
  const primaryCyl = features
    .filter((f) => (f.kind === 'cylinder' || f.kind === 'boss') && f.axisDir && f.axisPoint)
    .sort((a, b) => (b.diameterMm ?? 0) * (b.lengthMm ?? 1) - (a.diameterMm ?? 0) * (a.lengthMm ?? 1))[0];

  // Datum A
  let datumA: DatumTargetSpec;
  if (rankedPlanes.length > 0) {
    const top = rankedPlanes[0].pf;
    datumA = {
      letter: 'A',
      kind: 'plane',
      faceIds: [top.faceId],
      point3D: top.centroid,
      normal3D: top.normal,
      areaMm2: Number(top.area.toFixed(1)),
      reason: `Piano primario di appoggio (${top.area.toFixed(0)} mm², stabilità max ISO 5459)`,
    };
  } else if (primaryCyl?.axisDir && primaryCyl.axisPoint) {
    datumA = {
      letter: 'A',
      kind: 'axis',
      faceIds: primaryCyl.faceIds,
      featureId: primaryCyl.id,
      point3D: primaryCyl.center3D ?? primaryCyl.axisPoint,
      normal3D: primaryCyl.axisDir,
      reason: 'Asse cilindro principale di rivoluzione (ISO 5459)',
    };
  } else {
    datumA = {
      letter: 'A',
      kind: 'plane',
      faceIds: [],
      point3D: [(bounds[0] + bounds[3]) * 0.5, (bounds[1] + bounds[4]) * 0.5, bounds[2]],
      normal3D: [0, 0, -1],
      reason: 'Piano base inferiore di riferimento inviluppo (ISO 5459)',
    };
  }

  // Datum B: orthogonal plane or primary bore/shaft axis
  let datumB: DatumTargetSpec | undefined;
  const orthoPlaneB = rankedPlanes.find(
    (r) => r.pf.faceId !== datumA.faceIds[0] && absDot(r.pf.normal, datumA.normal3D) < 0.08
  );

  // Prefer primary mechanical bore axis perpendicular to Datum A for flanged / rotational housings
  if (
    primaryBore?.axisDir &&
    primaryBore.axisPoint &&
    datumA.kind === 'plane' &&
    absDot(primaryBore.axisDir, datumA.normal3D) > 0.92 &&
    (primaryBore.diameterMm ?? 0) >= 16
  ) {
    datumB = {
      letter: 'B',
      kind: 'axis',
      faceIds: primaryBore.faceIds,
      featureId: primaryBore.id,
      point3D: primaryBore.center3D ?? primaryBore.axisPoint,
      normal3D: primaryBore.axisDir,
      reason: `Asse foro funzionale principale Ø${primaryBore.diameterMm} perpendicolare a Datum A`,
    };
  } else if (orthoPlaneB) {
    datumB = {
      letter: 'B',
      kind: 'plane',
      faceIds: [orthoPlaneB.pf.faceId],
      point3D: orthoPlaneB.pf.centroid,
      normal3D: orthoPlaneB.pf.normal,
      areaMm2: Number(orthoPlaneB.pf.area.toFixed(1)),
      reason: `Piano secondario ortogonale a Datum A (${orthoPlaneB.pf.area.toFixed(0)} mm²)`,
    };
  } else if (primaryCyl?.axisDir && primaryCyl.axisPoint && primaryCyl.id !== datumA.featureId) {
    datumB = {
      letter: 'B',
      kind: 'axis',
      faceIds: primaryCyl.faceIds,
      featureId: primaryCyl.id,
      point3D: primaryCyl.center3D ?? primaryCyl.axisPoint,
      normal3D: primaryCyl.axisDir,
      reason: `Asse cilindrico secondario ${primaryCyl.id}`,
    };
  }

  // Datum C: mutually orthogonal stop plane or secondary indexing bore
  let datumC: DatumTargetSpec | undefined;
  const orthoPlaneC = rankedPlanes.find(
    (r) =>
      !datumA.faceIds.includes(r.pf.faceId) &&
      !(datumB?.faceIds ?? []).includes(r.pf.faceId) &&
      absDot(r.pf.normal, datumA.normal3D) < 0.08 &&
      (!datumB || absDot(r.pf.normal, datumB.normal3D) < 0.08 || datumB.kind === 'axis')
  );
  if (orthoPlaneC) {
    datumC = {
      letter: 'C',
      kind: 'plane',
      faceIds: [orthoPlaneC.pf.faceId],
      point3D: orthoPlaneC.pf.centroid,
      normal3D: orthoPlaneC.pf.normal,
      areaMm2: Number(orthoPlaneC.pf.area.toFixed(1)),
      reason: `Piano terziario di battuta ortogonale a A e B (${orthoPlaneC.pf.area.toFixed(0)} mm²)`,
    };
  } else {
    const indexHole = features.find(
      (f) => f.kind === 'hole' && f.id !== datumB?.featureId && f.center3D && f.axisDir
    );
    if (indexHole?.center3D && indexHole.axisDir) {
      datumC = {
        letter: 'C',
        kind: 'axis',
        faceIds: indexHole.faceIds,
        featureId: indexHole.id,
        point3D: indexHole.center3D,
        normal3D: indexHole.axisDir,
        reason: `Asse di fasatura secondario ${indexHole.id}`,
      };
    }
  }

  // Origin anchored to Datum A / B / C intersection or bounds min corner
  const origin3D: Vec3 = [bounds[0], bounds[1], bounds[2]];
  if (datumB?.kind === 'axis' && datumB.point3D) {
    origin3D[0] = datumB.point3D[0];
    origin3D[1] = datumB.point3D[1];
  } else if (datumA.kind === 'plane') {
    if (absDot(datumA.normal3D, [1, 0, 0]) > 0.9) origin3D[0] = datumA.point3D[0];
    else if (absDot(datumA.normal3D, [0, 1, 0]) > 0.9) origin3D[1] = datumA.point3D[1];
    else if (absDot(datumA.normal3D, [0, 0, 1]) > 0.9) origin3D[2] = datumA.point3D[2];
  }
  const nLen = norm3(datumA.normal3D);
  const zAxis: Vec3 = nLen > 1e-6 ? datumA.normal3D : tf.z_axis;

  return {
    datumA,
    ...(datumB ? { datumB } : {}),
    ...(datumC ? { datumC } : {}),
    origin3D,
    axes: {
      x: tf.x_axis,
      y: tf.y_axis,
      z: zAxis,
    },
  };
}
