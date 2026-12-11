import { ApiV2Error, type Bounds6, type TeachingFrame, type Vec3, type ViewFrame, type ViewKind } from './types.ts';

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function add3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function mul3(a: Vec3, k: number): Vec3 {
  return [a[0] * k, a[1] * k, a[2] * k];
}

export function norm3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize3(a: Vec3, label = 'vector'): Vec3 {
  const n = norm3(a);
  if (!Number.isFinite(n) || n <= 1e-12) {
    throw new ApiV2Error('INVALID_REQUEST', `${label} must be non-zero`);
  }
  return [a[0] / n, a[1] / n, a[2] / n];
}

export function negate3(v: Vec3): Vec3 {
  return [-v[0], -v[1], -v[2]];
}

export const DEFAULT_TEACHING_FRAME: TeachingFrame = {
  origin: [0, 0, 0],
  x_axis: [1, 0, 0],
  y_axis: [0, 1, 0],
  z_axis: [0, 0, 1],
};

export function validateVector3(value: unknown, field: string): Vec3 {
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    !value.every((x) => typeof x === 'number' && Number.isFinite(x))
  ) {
    throw new ApiV2Error('INVALID_REQUEST', `${field} must have three finite coordinates`);
  }
  return [value[0], value[1], value[2]];
}

export function teachingFrameFromReferences(
  frontNormal: Vec3,
  upReference: Vec3,
  origin: Vec3
): TeachingFrame {
  const zAxis = normalize3(frontNormal, 'front');
  const upNorm = normalize3(upReference, 'up');
  // Project up onto plane perpendicular to zAxis
  const proj = dot3(upNorm, zAxis);
  const upOrtho: Vec3 = sub3(upNorm, mul3(zAxis, proj));
  if (norm3(upOrtho) <= 1e-6) {
    throw new ApiV2Error('INVALID_REQUEST', 'front and up vectors cannot be collinear');
  }
  const yAxis = normalize3(upOrtho, 'up');
  const xAxis = normalize3(cross3(yAxis, zAxis), 'x_axis');
  return { origin, x_axis: xAxis, y_axis: yAxis, z_axis: zAxis };
}

export function resolveFrame(
  nativeBounds: Bounds6,
  options: Record<string, unknown> = {}
): TeachingFrame {
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    throw new ApiV2Error('INVALID_REQUEST', 'Orientation must be an object');
  }
  const planes: Record<string, [Vec3, Vec3]> = {
    XY: [[0, 0, 1], [0, 1, 0]],
    XZ: [[0, -1, 0], [0, 0, 1]],
    YZ: [[1, 0, 0], [0, 0, 1]],
  };
  let opts = { ...options };
  if ('plane' in opts && opts.plane !== undefined) {
    const plane = String(opts.plane);
    if (!(plane in planes)) {
      throw new ApiV2Error('INVALID_REQUEST', 'Plane must be XY, XZ or YZ');
    }
    const [front, up] = planes[plane];
    opts = { ...opts, front, up };
  }
  const defaultOrigin: Vec3 = [
    (nativeBounds[0] + nativeBounds[3]) / 2,
    (nativeBounds[1] + nativeBounds[4]) / 2,
    (nativeBounds[2] + nativeBounds[5]) / 2,
  ];
  const origin = validateVector3(opts.origin ?? defaultOrigin, 'origin');
  const front = validateVector3(opts.front ?? [0, 0, 1], 'front');
  const up = validateVector3(opts.up ?? [0, 1, 0], 'up');

  // If front and up are collinear (e.g. default up [0,1,0] with front [0,±1,0]), pick perpendicular up
  let effectiveUp = up;
  const fn = normalize3(front, 'front');
  const un = normalize3(up, 'up');
  if (Math.abs(dot3(fn, un)) > 0.9999) {
    effectiveUp = Math.abs(fn[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0];
  }

  let frame = teachingFrameFromReferences(front, effectiveUp, origin);

  const rotations = opts.rotations ?? [];
  if (!Array.isArray(rotations) || rotations.length > 128) {
    throw new ApiV2Error('INVALID_REQUEST', 'Invalid rotations');
  }
  for (const rot of rotations) {
    if (
      typeof rot !== 'object' ||
      rot === null ||
      (rot.axis !== 'X' && rot.axis !== 'Y' && rot.axis !== 'Z') ||
      (rot.turn !== -1 && rot.turn !== 1)
    ) {
      throw new ApiV2Error('INVALID_REQUEST', 'Each rotation requires axis X/Y/Z and turn +1/-1');
    }
    let { x_axis: x, y_axis: y, z_axis: z } = frame;
    const s = rot.turn as number;
    if (rot.axis === 'X') {
      const ny = mul3(z, s);
      const nz = mul3(y, -s);
      y = ny;
      z = nz;
    } else if (rot.axis === 'Y') {
      const nx = mul3(z, -s);
      const nz = mul3(x, s);
      x = nx;
      z = nz;
    } else {
      const nx = mul3(y, s);
      const ny = mul3(x, -s);
      x = nx;
      y = ny;
    }
    frame = { ...frame, x_axis: x, y_axis: y, z_axis: z };
  }
  return frame;
}

export function canonicalViewFrame(tf: TeachingFrame, viewKind: ViewKind): ViewFrame {
  const { x_axis: xt, y_axis: yt, z_axis: zt, origin } = tf;
  switch (viewKind) {
    case 'FRONT':
      return { origin, right: xt, up: yt, view_direction: negate3(zt) };
    case 'REAR':
      return { origin, right: negate3(xt), up: yt, view_direction: zt };
    case 'RIGHT':
      return { origin, right: negate3(zt), up: yt, view_direction: negate3(xt) };
    case 'LEFT':
      return { origin, right: zt, up: yt, view_direction: xt };
    case 'TOP':
      return { origin, right: xt, up: negate3(zt), view_direction: negate3(yt) };
    case 'BOTTOM':
      return { origin, right: xt, up: zt, view_direction: yt };
  }
}

export function worldToTeaching(p: Vec3, tf: TeachingFrame): Vec3 {
  const d = sub3(p, tf.origin);
  return [dot3(d, tf.x_axis), dot3(d, tf.y_axis), dot3(d, tf.z_axis)];
}

export function dirWorldToTeaching(d: Vec3, tf: TeachingFrame): Vec3 {
  return [dot3(d, tf.x_axis), dot3(d, tf.y_axis), dot3(d, tf.z_axis)];
}

export function projectPointToView(pWorld: Vec3, vf: ViewFrame): [number, number] {
  const d = sub3(pWorld, vf.origin);
  return [dot3(d, vf.right), dot3(d, vf.up)];
}

export function frameKey(f: TeachingFrame | ViewFrame): string {
  return JSON.stringify(f);
}
