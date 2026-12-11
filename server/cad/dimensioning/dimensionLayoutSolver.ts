import type { Stroke, Vec2, WireView } from '../types.ts';
import {
  computeDimensionOffset,
  DEFAULT_ISO_SPACING_CONFIG,
  stackDimensionBands,
} from './IsoDimensionSpacingEngine.ts';
import { ISO_CBORE_SYM, ISO_CSINK_SYM } from './FeatureCalloutEngine.ts';
import type {
  DimensionLayoutResult,
  DimensionPlacementCandidate,
  DimensionSpec,
  PlacementScoreBreakdown,
  PlacementSide,
  SheetDimensionPlacement,
} from './types.ts';

export type { DimensionLayoutResult, DimensionPlacementCandidate };

export interface Box2D {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

const CHAR_WIDTH_AVG = 0.56;

function stripIsoVectorPrefix(line: string): { kind: 'cbore' | 'csink' | null; text: string } {
  if (line.startsWith(ISO_CBORE_SYM)) {
    return { kind: 'cbore', text: line.slice(ISO_CBORE_SYM.length).trimStart() };
  }
  if (line.startsWith(ISO_CSINK_SYM)) {
    return { kind: 'csink', text: line.slice(ISO_CSINK_SYM.length).trimStart() };
  }
  return { kind: null, text: line };
}

export function estimateTextWidthPaperMm(text: string, fontSizeMm = 2.6): number {
  const lines = text.split('\n');
  let maxW = 2.0;
  for (const rawLine of lines) {
    const { kind, text: clean } = stripIsoVectorPrefix(rawLine);
    const iconExtra = kind ? fontSizeMm * 1.15 : 0;
    const w = clean.length * fontSizeMm * CHAR_WIDTH_AVG + iconExtra;
    if (w > maxW) maxW = w;
  }
  return maxW;
}

export function estimateTextHeightPaperMm(text: string, fontSizeMm = 2.6): number {
  const lines = text.split('\n');
  if (lines.length <= 1) return fontSizeMm;
  return fontSizeMm + (lines.length - 1) * fontSizeMm * 1.32;
}

export function rectsIntersect(a: Box2D, b: Box2D, pad = 0.0): boolean {
  return (
    a.maxX > b.minX - pad &&
    a.minX < b.maxX + pad &&
    a.maxY > b.minY - pad &&
    a.minY < b.maxY + pad
  );
}

/**
 * Required hard-constraint penalty helper:
 * Adds +1000 per bounding-box intersection against occupied layout regions.
 */
export function computeLayoutPenalty(bbox: Box2D, occupied: Box2D[]): number {
  let penalty = 0;
  for (const box of occupied) {
    if (rectsIntersect(bbox, box, 0)) {
      penalty += 1000;
    }
  }
  return penalty;
}

function boxesOverlap(a: Box2D, b: Box2D, pad = 0.6): boolean {
  return rectsIntersect(a, b, pad);
}

function overlapArea(a: Box2D, b: Box2D, pad = 0.5): number {
  const ox = Math.min(a.maxX + pad, b.maxX) - Math.max(a.minX - pad, b.minX);
  const oy = Math.min(a.maxY + pad, b.maxY) - Math.max(a.minY - pad, b.minY);
  if (ox <= 0 || oy <= 0) return 0;
  return ox * oy;
}

function segIntersectsBox(p0: Vec2, p1: Vec2, b: Box2D): boolean {
  const minX = Math.min(p0[0], p1[0]);
  const maxX = Math.max(p0[0], p1[0]);
  const minY = Math.min(p0[1], p1[1]);
  const maxY = Math.max(p0[1], p1[1]);
  return maxX >= b.minX && minX <= b.maxX && maxY >= b.minY && minY <= b.maxY;
}

export interface ViewLayoutContext {
  view: WireView;
  scale: number;
  geomBox: Box2D; // paper mm relative to view anchor (0,0)
  cuttingBoxes: Box2D[];
  cuttingLetters: Vec2[];
  axisSegments: Array<[Vec2, Vec2]>;
  hiddenBoxes: Box2D[];
  viewLabelBox?: Box2D;
  paperBounds?: Box2D; // optional sheet bounds translated into view-local space
}

function makeFilledArrow(tip: Vec2, dirIntoLine: Vec2, arrLen: number, arrHw: number): Vec2[] {
  const nx = -dirIntoLine[1];
  const ny = dirIntoLine[0];
  const bx = tip[0] + dirIntoLine[0] * arrLen;
  const by = tip[1] + dirIntoLine[1] * arrLen;
  return [
    tip,
    [bx + nx * arrHw, by + ny * arrHw],
    [bx - nx * arrHw, by - ny * arrHw],
    tip,
  ];
}

function makeIsoGlyphStrokes(
  kind: 'cbore' | 'csink',
  xLeft: number,
  yBase: number,
  fontSizeMm: number,
  explainId: string
): SheetDimensionPlacement['strokes'] {
  const w = fontSizeMm * 0.78;
  const h = fontSizeMm * 0.68;
  const y0 = yBase + 0.08;
  if (kind === 'cbore') {
    return [
      {
        points: [
          [xLeft, y0 + h],
          [xLeft, y0],
          [xLeft + w, y0],
          [xLeft + w, y0 + h],
        ],
        kind: 'DIMENSION',
        visibility: 'VISIBLE',
        explainId,
      },
    ];
  }
  return [
    {
      points: [
        [xLeft, y0 + h],
        [xLeft + w * 0.5, y0],
        [xLeft + w, y0 + h],
      ],
      kind: 'DIMENSION',
      visibility: 'VISIBLE',
      explainId,
    },
  ];
}

function buildLinearPlacement(
  spec: DimensionSpec,
  side: 'TOP' | 'BOTTOM' | 'LEFT' | 'RIGHT',
  bandIndex: number,
  ctx: ViewLayoutContext,
  stepShiftPaperMm = 0
): {
  strokes: SheetDimensionPlacement['strokes'];
  labels: SheetDimensionPlacement['labels'];
  boxes: Box2D[];
  dimLineCenter: Vec2;
  anchorDistMm: number;
  offsetMm: number;
} {
  const s = ctx.scale;
  const a: Vec2 = [spec.anchorA[0] * s, spec.anchorA[1] * s];
  const b: Vec2 = spec.anchorB ? [spec.anchorB[0] * s, spec.anchorB[1] * s] : [a[0] + 5, a[1]];
  const eid = `dim:${spec.id}`;
  const strokes: SheetDimensionPlacement['strokes'] = [];
  const labels: SheetDimensionPlacement['labels'] = [];
  const boxes: Box2D[] = [];
  const fontSize = 2.55;

  // Enforce ISO 129-1 concentric spacing: 8mm from contour, +7mm per band (15mm, 22mm, 29mm...)
  const baseOffset = computeDimensionOffset(bandIndex, DEFAULT_ISO_SPACING_CONFIG) + stepShiftPaperMm;

  if (side === 'BOTTOM' || side === 'TOP') {
    const sign = side === 'BOTTOM' ? -1 : 1;
    const baseEdgeY = side === 'BOTTOM' ? ctx.geomBox.minY : ctx.geomBox.maxY;
    const dimY = baseEdgeY + sign * baseOffset;
    const x0 = Math.min(a[0], b[0]);
    const x1 = Math.max(a[0], b[0]);
    const span = Math.max(0.2, x1 - x0);
    const arrLen = Math.min(2.1, Math.max(1.1, span * 0.24));
    const arrHw = arrLen * 0.27;
    const extOver = 1.4;
    const extGap = 0.85;

    strokes.push(
      { points: [[x0, a[1] + sign * extGap], [x0, dimY + sign * extOver]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
      { points: [[x1, b[1] + sign * extGap], [x1, dimY + sign * extOver]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid }
    );

    if (span >= 5.2) {
      strokes.push(
        { points: [[x0, dimY], [x1, dimY]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([x0, dimY], [1, 0], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([x1, dimY], [-1, 0], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid }
      );
    } else {
      strokes.push(
        { points: [[x0 - 3.6, dimY], [x1 + 3.6, dimY]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([x0, dimY], [-1, 0], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([x1, dimY], [1, 0], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid }
      );
    }

    const txtW = estimateTextWidthPaperMm(spec.displayText, fontSize);
    const lx = (x0 + x1) * 0.5;
    const ly = dimY + 0.95;
    labels.push({ x: lx, y: ly, text: spec.displayText.replace(/\n/g, ' '), rotDeg: 0, explainId: eid, fontSizeMm: fontSize });
    // Primary label box + thin dim-line/arrow corridor box (never attaches to geometry)
    boxes.push(
      { minX: lx - txtW * 0.5 - 0.5, minY: ly - 0.4, maxX: lx + txtW * 0.5 + 0.5, maxY: ly + fontSize + 0.4 },
      { minX: x0 - 0.4, minY: dimY - 0.7, maxX: x1 + 0.4, maxY: dimY + 0.7 }
    );
    return { strokes, labels, boxes, dimLineCenter: [lx, dimY], anchorDistMm: Math.abs(dimY - baseEdgeY), offsetMm: baseOffset };
  } else {
    const sign = side === 'LEFT' ? -1 : 1;
    const baseEdgeX = side === 'LEFT' ? ctx.geomBox.minX : ctx.geomBox.maxX;
    const dimX = baseEdgeX + sign * baseOffset;
    const y0 = Math.min(a[1], b[1]);
    const y1 = Math.max(a[1], b[1]);
    const span = Math.max(0.2, y1 - y0);
    const arrLen = Math.min(2.1, Math.max(1.1, span * 0.24));
    const arrHw = arrLen * 0.27;
    const extOver = 1.4;
    const extGap = 0.85;

    strokes.push(
      { points: [[a[0] + sign * extGap, y0], [dimX + sign * extOver, y0]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
      { points: [[b[0] + sign * extGap, y1], [dimX + sign * extOver, y1]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid }
    );

    if (span >= 5.2) {
      strokes.push(
        { points: [[dimX, y0], [dimX, y1]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([dimX, y0], [0, 1], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([dimX, y1], [0, -1], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid }
      );
    } else {
      strokes.push(
        { points: [[dimX, y0 - 3.6], [dimX, y1 + 3.6]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([dimX, y0], [0, -1], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid },
        { points: makeFilledArrow([dimX, y1], [0, 1], arrLen, arrHw), kind: 'DIMENSION_ARROW', visibility: 'VISIBLE', explainId: eid }
      );
    }

    const txtW = estimateTextWidthPaperMm(spec.displayText, fontSize);
    const lx = dimX - 0.95;
    const ly = (y0 + y1) * 0.5;
    labels.push({ x: lx, y: ly, text: spec.displayText.replace(/\n/g, ' '), rotDeg: 90, explainId: eid, fontSizeMm: fontSize });
    boxes.push(
      { minX: lx - fontSize - 0.4, minY: ly - txtW * 0.5 - 0.5, maxX: lx + 0.6, maxY: ly + txtW * 0.5 + 0.5 },
      { minX: dimX - 0.7, minY: y0 - 0.4, maxX: dimX + 0.7, maxY: y1 + 0.4 }
    );
    return { strokes, labels, boxes, dimLineCenter: [dimX, ly], anchorDistMm: Math.abs(dimX - baseEdgeX), offsetMm: baseOffset };
  }
}

function buildLeaderPlacement(
  spec: DimensionSpec,
  quadrant: 'LEADER_NE' | 'LEADER_NW' | 'LEADER_SE' | 'LEADER_SW',
  reachTier: number,
  ctx: ViewLayoutContext,
  angleDeltaRad = 0
): {
  strokes: SheetDimensionPlacement['strokes'];
  labels: SheetDimensionPlacement['labels'];
  boxes: Box2D[];
  anchorDistMm: number;
  offsetMm: number;
} {
  const s = ctx.scale;
  const eid = `dim:${spec.id}`;
  const fontSize = 2.45;
  const cx = (spec.center2D?.[0] ?? spec.anchorA[0]) * s;
  const cy = (spec.center2D?.[1] ?? spec.anchorA[1]) * s;
  const radPaper = (spec.radiusMm ?? 0) * s;

  const angleMap: Record<typeof quadrant, number> = {
    LEADER_NE: Math.PI * 0.22,
    LEADER_NW: Math.PI * 0.78,
    LEADER_SE: -Math.PI * 0.22,
    LEADER_SW: -Math.PI * 0.78,
  };
  const ang = angleMap[quadrant] + angleDeltaRad;
  const ux = Math.cos(ang);
  const uy = Math.sin(ang);
  const goRight = ux >= 0;

  const tip: Vec2 =
    radPaper > 0.3
      ? [cx + radPaper * ux, cy + radPaper * uy]
      : [spec.anchorA[0] * s, spec.anchorA[1] * s];

  // Clear contour cleanly (>= 8mm contour clearance along preferred exit axis when inside silhouette)
  const minClearContour = DEFAULT_ISO_SPACING_CONFIG.firstBandMm + reachTier * 5.2;
  const distToEdgeX = goRight ? Math.max(0, ctx.geomBox.maxX - tip[0]) : Math.max(0, tip[0] - ctx.geomBox.minX);
  const distToEdgeY = uy >= 0 ? Math.max(0, ctx.geomBox.maxY - tip[1]) : Math.max(0, tip[1] - ctx.geomBox.minY);
  const reachToClearX = (distToEdgeX + 4.0) / Math.max(0.32, Math.abs(ux));
  const reachToClearY = (distToEdgeY + (uy < 0 ? 5.5 : 3.5)) / Math.max(0.32, Math.abs(uy));
  const boundedClear = Math.min(reachToClearX, reachToClearY);
  const outReach = Math.max(minClearContour * 0.72, boundedClear + reachTier * 5.2);

  const knee: Vec2 = [tip[0] + ux * outReach, tip[1] + uy * outReach];
  const txtW = estimateTextWidthPaperMm(spec.displayText, fontSize);
  const txtH = estimateTextHeightPaperMm(spec.displayText, fontSize);
  const shelfLen = Math.max(5.5, txtW + 1.4);
  const endPt: Vec2 = [knee[0] + (goRight ? shelfLen : -shelfLen), knee[1]];

  const arrLen = 1.9;
  const arrHw = 0.5;
  const strokes: SheetDimensionPlacement['strokes'] = [
    { points: [tip, knee, endPt], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid },
    {
      points: makeFilledArrow(tip, [ux, uy], arrLen, arrHw),
      kind: 'DIMENSION_ARROW',
      visibility: 'VISIBLE',
      explainId: eid,
    },
  ];

  // Multiline + WinAnsi-safe ISO counterbore (⌴) / countersink (⌵) vector symbol rendering
  const rawLines = spec.displayText.split('\n');
  const lineStep = fontSize * 1.32;
  const lxMid = (knee[0] + endPt[0]) * 0.5;
  const labels: SheetDimensionPlacement['labels'] = [];

  for (let i = 0; i < rawLines.length; i++) {
    const parsed = stripIsoVectorPrefix(rawLines[i]);
    const lineY = knee[1] + 0.85 + (rawLines.length - 1 - i) * lineStep;
    if (parsed.kind) {
      const iconW = fontSize * 0.78;
      const gap = fontSize * 0.35;
      const cleanW = Math.max(1.5, parsed.text.length * fontSize * CHAR_WIDTH_AVG);
      const totalLineW = iconW + gap + cleanW;
      const xLeft = lxMid - totalLineW * 0.5;
      strokes.push(...makeIsoGlyphStrokes(parsed.kind, xLeft, lineY, fontSize, eid));
      labels.push({
        x: xLeft + iconW + gap + cleanW * 0.5,
        y: lineY,
        text: parsed.text,
        rotDeg: 0,
        explainId: eid,
        fontSizeMm: fontSize,
      });
    } else {
      labels.push({
        x: lxMid,
        y: lineY,
        text: parsed.text,
        rotDeg: 0,
        explainId: eid,
        fontSizeMm: fontSize,
      });
    }
  }

  const minX = Math.min(knee[0], endPt[0]);
  const maxX = Math.max(knee[0], endPt[0]);
  const boxes: Box2D[] = [
    {
      minX: minX - 0.5,
      minY: knee[1] - 0.4,
      maxX: maxX + 0.5,
      maxY: knee[1] + 0.85 + txtH + 0.5,
    },
    {
      minX: Math.min(tip[0], knee[0]),
      minY: Math.min(tip[1], knee[1]),
      maxX: Math.max(tip[0], knee[0]),
      maxY: Math.max(tip[1], knee[1]),
    },
  ];
  return { strokes, labels, boxes, anchorDistMm: outReach, offsetMm: outReach };
}

function buildDatumPlacement(
  spec: DimensionSpec,
  side: 'BOTTOM' | 'TOP' | 'LEFT' | 'RIGHT',
  ctx: ViewLayoutContext,
  stemExtra = 0
): {
  strokes: SheetDimensionPlacement['strokes'];
  labels: SheetDimensionPlacement['labels'];
  boxes: Box2D[];
  offsetMm: number;
} {
  const s = ctx.scale;
  const eid = `dim:${spec.id}`;
  const letter = spec.datumLetter ?? 'A';
  const rawPt: Vec2 = [spec.anchorA[0] * s, spec.anchorA[1] * s];
  const gxMin = ctx.geomBox.minX;
  const gxMax = ctx.geomBox.maxX;
  const gyMin = ctx.geomBox.minY;
  const gyMax = ctx.geomBox.maxY;
  const midX = (gxMin + gxMax) * 0.5;
  const midY = (gyMin + gyMax) * 0.5;
  let basePt: Vec2 = rawPt;
  if (side === 'RIGHT' && rawPt[0] < gxMax - 1.5) basePt = [gxMax, midY];
  else if (side === 'LEFT' && rawPt[0] > gxMin + 1.5) basePt = [gxMin, midY];
  else if (side === 'TOP' && rawPt[1] < gyMax - 1.5) basePt = [midX, gyMax];
  else if (side === 'BOTTOM' && rawPt[1] > gyMin + 1.5) basePt = [midX, gyMin];
  const strokes: SheetDimensionPlacement['strokes'] = [];
  const labels: SheetDimensionPlacement['labels'] = [];
  const boxes: Box2D[] = [];

  const nx = side === 'LEFT' ? -1 : side === 'RIGHT' ? 1 : 0;
  const ny = side === 'BOTTOM' ? -1 : side === 'TOP' ? 1 : 0;
  const tx = -ny;
  const ty = nx;

  const baseTriHalf = 1.4;
  const triH = 2.0;
  const stemLen = 3.2 + stemExtra;
  const boxHalf = 2.1;

  const apex: Vec2 = [basePt[0] + nx * triH, basePt[1] + ny * triH];
  strokes.push({
    points: [
      [basePt[0] - tx * baseTriHalf, basePt[1] - ty * baseTriHalf],
      [basePt[0] + tx * baseTriHalf, basePt[1] + ty * baseTriHalf],
      apex,
      [basePt[0] - tx * baseTriHalf, basePt[1] - ty * baseTriHalf],
    ],
    kind: 'DIMENSION_ARROW',
    visibility: 'VISIBLE',
    explainId: eid,
  });

  const boxCenter: Vec2 = [apex[0] + nx * (stemLen + boxHalf), apex[1] + ny * (stemLen + boxHalf)];
  const stemEnd: Vec2 = [apex[0] + nx * stemLen, apex[1] + ny * stemLen];
  strokes.push({
    points: [apex, stemEnd],
    kind: 'DIMENSION',
    visibility: 'VISIBLE',
    explainId: eid,
  });
  strokes.push({
    points: [
      [boxCenter[0] - boxHalf, boxCenter[1] - boxHalf],
      [boxCenter[0] + boxHalf, boxCenter[1] - boxHalf],
      [boxCenter[0] + boxHalf, boxCenter[1] + boxHalf],
      [boxCenter[0] - boxHalf, boxCenter[1] + boxHalf],
      [boxCenter[0] - boxHalf, boxCenter[1] - boxHalf],
    ],
    kind: 'DATUM_SYMBOL',
    visibility: 'VISIBLE',
    explainId: eid,
  });

  labels.push({
    x: boxCenter[0],
    y: boxCenter[1] - 0.9,
    text: letter,
    rotDeg: 0,
    explainId: eid,
    fontSizeMm: 2.55,
  });
  boxes.push({
    minX: boxCenter[0] - boxHalf - 0.6,
    minY: boxCenter[1] - boxHalf - 0.6,
    maxX: boxCenter[0] + boxHalf + 0.6,
    maxY: boxCenter[1] + boxHalf + 0.6,
  });
  return { strokes, labels, boxes, offsetMm: triH + stemLen + boxHalf };
}

function buildOrdinatePlacement(
  spec: DimensionSpec,
  side: 'TOP' | 'BOTTOM' | 'RIGHT' | 'LEFT',
  tier: number,
  ctx: ViewLayoutContext,
  staggerShiftMm = 0
): {
  strokes: SheetDimensionPlacement['strokes'];
  labels: SheetDimensionPlacement['labels'];
  boxes: Box2D[];
  offsetMm: number;
} {
  const s = ctx.scale;
  const eid = `dim:${spec.id}`;
  const a: Vec2 = [spec.anchorA[0] * s, spec.anchorA[1] * s];
  const fontSize = 2.35;
  const strokes: SheetDimensionPlacement['strokes'] = [];
  const labels: SheetDimensionPlacement['labels'] = [];
  const boxes: Box2D[] = [];
  const reach = computeDimensionOffset(0, DEFAULT_ISO_SPACING_CONFIG) + tier * 3.8 + staggerShiftMm;

  if (side === 'TOP' || side === 'BOTTOM') {
    const sign = side === 'TOP' ? 1 : -1;
    const baseEdgeY = side === 'TOP' ? ctx.geomBox.maxY : ctx.geomBox.minY;
    const startY = baseEdgeY + sign * 0.85;
    const endY = baseEdgeY + sign * reach;
    strokes.push({ points: [[a[0], startY], [a[0], endY]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid });
    if (spec.ordinateOriginValue === 0) {
      const r = 0.85;
      strokes.push({
        points: [[a[0] + r, startY], [a[0], startY + r], [a[0] - r, startY], [a[0], startY - r], [a[0] + r, startY]],
        kind: 'DIMENSION',
        visibility: 'VISIBLE',
        explainId: eid,
      });
    }
    const tw = estimateTextWidthPaperMm(spec.displayText, fontSize);
    const lx = a[0] - 0.8;
    const ly = endY + sign * (0.6 + tw * 0.5);
    labels.push({ x: lx, y: ly, text: spec.displayText, rotDeg: 90, explainId: eid, fontSizeMm: fontSize });
    const minY = Math.min(endY, ly - tw * 0.5 - 0.5);
    const maxY = Math.max(endY, ly + tw * 0.5 + 0.5);
    boxes.push({ minX: lx - fontSize - 0.4, minY, maxX: lx + 0.8, maxY });
  } else {
    const sign = side === 'RIGHT' ? 1 : -1;
    const baseEdgeX = side === 'RIGHT' ? ctx.geomBox.maxX : ctx.geomBox.minX;
    const startX = baseEdgeX + sign * 0.85;
    const endX = baseEdgeX + sign * reach;
    strokes.push({ points: [[startX, a[1]], [endX, a[1]]], kind: 'DIMENSION', visibility: 'VISIBLE', explainId: eid });
    if (spec.ordinateOriginValue === 0) {
      const r = 0.85;
      strokes.push({
        points: [[startX + r, a[1]], [startX, a[1] + r], [startX - r, a[1]], [startX, a[1] - r], [startX + r, a[1]]],
        kind: 'DIMENSION',
        visibility: 'VISIBLE',
        explainId: eid,
      });
    }
    const tw = estimateTextWidthPaperMm(spec.displayText, fontSize);
    const lx = endX + sign * (tw * 0.5 + 0.7);
    const ly = a[1] - 0.8;
    labels.push({ x: lx, y: ly, text: spec.displayText, rotDeg: 0, explainId: eid, fontSizeMm: fontSize });
    const minX = Math.min(endX, lx - tw * 0.5 - 0.6);
    const maxX = Math.max(endX, lx + tw * 0.5 + 0.6);
    boxes.push({ minX, minY: ly - 0.4, maxX, maxY: ly + fontSize + 0.4 });
  }
  return { strokes, labels, boxes, offsetMm: reach };
}

/**
 * Evaluates visibilityScore, readabilityScore (legibilityScore), distanceScore,
 * collisionScore, and finalScore for a placement candidate.
 */
export function scoreDimensionPlacement(
  candidate: {
    boxes: Box2D[];
    labels: SheetDimensionPlacement['labels'];
    strokes: SheetDimensionPlacement['strokes'];
    anchorDistMm: number;
  },
  placedDimBoxes: Box2D[],
  ctx: ViewLayoutContext,
  isPreferredSide: boolean
): { score: PlacementScoreBreakdown; collided: boolean; outOfBounds: boolean } {
  const { boxes, labels, strokes, anchorDistMm } = candidate;
  let collisionCount = 0;
  let overlapWeight = 0;
  let cutViolation = false;
  let outOfBounds = false;

  const labelBox = boxes[0];
  if (labelBox) {
    // Strict no-text-over-geometry rule
    if (labels.length > 0 && boxesOverlap(labelBox, ctx.geomBox, 0.35)) {
      overlapWeight += overlapArea(labelBox, ctx.geomBox, 0.35) * 0.6 + 8;
      collisionCount++;
    }
    if (ctx.viewLabelBox && boxesOverlap(labelBox, ctx.viewLabelBox, 0.8)) {
      overlapWeight += 28;
      collisionCount++;
    }
    for (const pb of placedDimBoxes) {
      if (boxesOverlap(labelBox, pb, 0.6)) {
        overlapWeight += overlapArea(labelBox, pb, 0.6) * 2.5 + 14;
        collisionCount++;
      }
      if (boxes[1] && boxesOverlap(boxes[1], pb, 0.35)) {
        overlapWeight += 12;
        collisionCount++;
      }
    }
    // Check overlap against hidden-line cluster boxes when inside view bounds
    for (const hb of ctx.hiddenBoxes) {
      if (boxesOverlap(labelBox, hb, 0.25)) {
        overlapWeight += 8;
        collisionCount++;
      }
    }
  }

  for (const b of boxes) {
    for (const cb of ctx.cuttingBoxes) {
      if (boxesOverlap(b, cb, 1.2)) {
        overlapWeight += 42;
        cutViolation = true;
      }
    }
    for (const cl of ctx.cuttingLetters) {
      for (const lbl of labels) {
        const d = Math.hypot(cl[0] - lbl.x, cl[1] - lbl.y);
        if (d < 5.2) {
          overlapWeight += 60;
          cutViolation = true;
        }
      }
    }
    if (ctx.paperBounds) {
      if (
        b.minX < ctx.paperBounds.minX ||
        b.maxX > ctx.paperBounds.maxX ||
        b.minY < ctx.paperBounds.minY ||
        b.maxY > ctx.paperBounds.maxY
      ) {
        outOfBounds = true;
        overlapWeight += 55;
      }
    }
  }

  let axisCrossings = 0;
  if (labelBox) {
    for (const st of strokes) {
      if (st.points.length < 2) continue;
      for (const ax of ctx.axisSegments) {
        if (segIntersectsBox(ax[0], ax[1], labelBox)) {
          axisCrossings++;
        }
      }
    }
  }

  const visibilityScore = Number(
    Math.max(0, Math.min(25, (isPreferredSide ? 24 : 18) - axisCrossings * 2.2)).toFixed(1)
  );
  const readabilityScore = Number(
    Math.max(0, Math.min(25, labels.every((l) => l.rotDeg === 0 || l.rotDeg === 90) ? 24 : 16)).toFixed(1)
  );
  const distanceScore = Number(
    Math.max(0, Math.min(25, 25 - Math.max(0, anchorDistMm - 8) * 0.45)).toFixed(1)
  );
  const collisionScore = Number(Math.max(0, Math.min(25, 25 - overlapWeight * 0.5)).toFixed(1));
  const totalScore = Number((visibilityScore + readabilityScore + distanceScore + collisionScore).toFixed(1));

  return {
    score: {
      visibilityScore,
      legibilityScore: readabilityScore,
      readabilityScore,
      distanceScore,
      collisionScore,
      totalScore,
      finalScore: totalScore,
    },
    collided: collisionCount > 0 || cutViolation,
    outOfBounds,
  };
}

function buildAltCandidate(
  spec: DimensionSpec,
  ctx: ViewLayoutContext,
  occupiedExcludingSelf: Box2D[]
): DimensionPlacementCandidate | null {
  let best: DimensionPlacementCandidate | null = null;
  let bestEffective = -Infinity;

  const evalAndKeep = (candGeom: {
    side: PlacementSide;
    tier: number;
    spacingBand: number;
    offsetMm: number;
    strokes: SheetDimensionPlacement['strokes'];
    labels: SheetDimensionPlacement['labels'];
    boxes: Box2D[];
    anchorDistMm: number;
  }) => {
    const evalRes = scoreDimensionPlacement(
      candGeom,
      occupiedExcludingSelf,
      ctx,
      spec.preferredSides.includes(candGeom.side)
    );
    const labelBox = candGeom.boxes[0];
    const hardPenalty = labelBox ? computeLayoutPenalty(labelBox, occupiedExcludingSelf) : 0;
    const effective = evalRes.score.totalScore - hardPenalty - (evalRes.collided ? 500 : 0) - (evalRes.outOfBounds ? 400 : 0);
    if (!best || effective > bestEffective) {
      bestEffective = effective;
      best = {
        specId: spec.id,
        view: ctx.view.name,
        side: candGeom.side,
        tier: candGeom.tier,
        spacingBand: candGeom.spacingBand,
        offsetMm: candGeom.offsetMm,
        scoreBreakdown: evalRes.score,
        strokes: candGeom.strokes,
        labels: candGeom.labels,
        occupiedBoxes: candGeom.boxes,
        collided: evalRes.collided,
        outOfBounds: evalRes.outOfBounds,
      };
    }
    return !evalRes.collided && !evalRes.outOfBounds;
  };

  if (spec.kind === 'DATUM') {
    const prefSide = (spec.preferredSides[0] as 'BOTTOM' | 'TOP' | 'LEFT' | 'RIGHT') ?? 'BOTTOM';
    const candSides = Array.from(new Set<'BOTTOM' | 'TOP' | 'LEFT' | 'RIGHT'>([prefSide, 'RIGHT', 'BOTTOM', 'LEFT', 'TOP']));
    for (const side of candSides) {
      for (const stemExtra of [0, 3.5, 7.0]) {
        const g = buildDatumPlacement(spec, side, ctx, stemExtra);
        const clean = evalAndKeep({
          side,
          tier: stemExtra > 0 ? 1 : 0,
          spacingBand: 0,
          offsetMm: g.offsetMm,
          strokes: g.strokes,
          labels: g.labels,
          boxes: g.boxes,
          anchorDistMm: g.offsetMm,
        });
        if (clean && side === prefSide && stemExtra === 0) return best;
      }
    }
    return best;
  }

  if (spec.kind === 'ORDINATE') {
    const sides: Array<'TOP' | 'BOTTOM' | 'RIGHT' | 'LEFT'> =
      spec.orientation === 'HORIZ' ? ['TOP', 'BOTTOM'] : ['RIGHT', 'LEFT'];
    for (const side of sides) {
      for (const tier of [0, 1, 2, 3, 4, 5]) {
        const g = buildOrdinatePlacement(spec, side, tier, ctx);
        const clean = evalAndKeep({
          side,
          tier,
          spacingBand: tier,
          offsetMm: g.offsetMm,
          strokes: g.strokes,
          labels: g.labels,
          boxes: g.boxes,
          anchorDistMm: g.offsetMm,
        });
        if (clean && side === sides[0]) return best;
      }
    }
    return best;
  }

  if (spec.orientation === 'HORIZ' || spec.orientation === 'VERT') {
    const sides: Array<'BOTTOM' | 'TOP' | 'LEFT' | 'RIGHT'> =
      spec.orientation === 'HORIZ' ? ['BOTTOM', 'TOP'] : ['LEFT', 'RIGHT'];
    const pref0 = spec.preferredSides[0];
    if (pref0 === 'TOP' || pref0 === 'RIGHT') sides.reverse();
    const startBand = Math.min(4, spec.spacingBand ?? spec.baselineTier ?? (spec.kind === 'LINEAR' ? 1 : 0));
    const bandOrder: number[] = [];
    if (spec.priority === 3) {
      // OVERALL (LEVEL_1) must strictly remain in outermost band (>= startBand), never inside DETAIL/FUNCTIONAL
      for (let b = startBand; b <= startBand + 4; b++) bandOrder.push(b);
    } else {
      for (let b = startBand; b <= startBand + 4; b++) bandOrder.push(b);
      for (let b = startBand - 1; b >= 0; b--) bandOrder.push(b);
    }
    for (const side of sides) {
      for (const b of bandOrder) {
        for (const shift of [0, 3.5]) {
          const g = buildLinearPlacement(spec, side, b, ctx, shift);
          const clean = evalAndKeep({
            side,
            tier: b,
            spacingBand: b,
            offsetMm: g.offsetMm,
            strokes: g.strokes,
            labels: g.labels,
            boxes: g.boxes,
            anchorDistMm: g.anchorDistMm,
          });
          if (clean && side === sides[0] && b === startBand && shift === 0) return best;
        }
      }
    }
    return best;
  }

  // Leaders: 4 quadrants x angle nudges (including shallow horizontal exits) x 5 reach tiers
  const quads: Array<'LEADER_NE' | 'LEADER_NW' | 'LEADER_SE' | 'LEADER_SW'> = [
    'LEADER_NE',
    'LEADER_NW',
    'LEADER_SE',
    'LEADER_SW',
  ];
  const angleNudges = [0, 0.24, -0.24, -0.45, 0.45];
  for (const tier of [0, 1, 2, 3, 4]) {
    for (const q of quads) {
      for (const dAng of angleNudges) {
        const g = buildLeaderPlacement(spec, q, tier, ctx, dAng);
        const clean = evalAndKeep({
          side: q,
          tier,
          spacingBand: tier,
          offsetMm: g.offsetMm,
          strokes: g.strokes,
          labels: g.labels,
          boxes: g.boxes,
          anchorDistMm: g.anchorDistMm,
        });
        if (clean) return best;
      }
    }
  }
  return best;
}

/**
 * Builds an explicit pairwise collision graph across placed dimensions and iteratively
 * resolves text-text, text-geometry, hidden-line, cutting-plane, and out-of-bounds conflicts.
 */
export function solveDimensionCollisions(
  placements: DimensionPlacementCandidate[],
  ctx: ViewLayoutContext,
  specsById: Map<string, DimensionSpec>
): {
  placements: DimensionPlacementCandidate[];
  resolvedCollisions: number;
  remainingCollisions: number;
} {
  const current = placements.map((p) => ({ ...p }));
  let initialCollisions = 0;

  const buildCollisionGraph = (items: DimensionPlacementCandidate[]): Map<number, Set<number>> => {
    const graph = new Map<number, Set<number>>();
    for (let i = 0; i < items.length; i++) graph.set(i, new Set());
    for (let i = 0; i < items.length; i++) {
      const boxI = items[i].occupiedBoxes[0];
      if (!boxI) continue;
      for (let j = i + 1; j < items.length; j++) {
        const boxJ = items[j].occupiedBoxes[0];
        if (!boxJ) continue;
        if (boxesOverlap(boxI, boxJ, 0.6)) {
          graph.get(i)!.add(j);
          graph.get(j)!.add(i);
        }
      }
    }
    return graph;
  };

  const countCollisions = (items: DimensionPlacementCandidate[], graph: Map<number, Set<number>>): number => {
    let cnt = 0;
    for (let i = 0; i < items.length; i++) {
      if (items[i].collided || items[i].outOfBounds || (graph.get(i)?.size ?? 0) > 0) cnt++;
    }
    return cnt;
  };

  let graph = buildCollisionGraph(current);
  initialCollisions = countCollisions(current, graph);

  for (let pass = 0; pass < 4; pass++) {
    let improved = false;
    graph = buildCollisionGraph(current);
    for (let i = 0; i < current.length; i++) {
      const neighbors = graph.get(i)?.size ?? 0;
      if (neighbors === 0 && !current[i].collided && !current[i].outOfBounds) continue;

      const spec = specsById.get(current[i].specId);
      if (!spec) continue;
      const otherBoxes = current
        .filter((_, idx) => idx !== i)
        .map((p) => p.occupiedBoxes[0])
        .filter((b): b is Box2D => Boolean(b));

      const alt = buildAltCandidate(spec, ctx, otherBoxes);
      if (!alt) continue;

      const curScore = current[i].scoreBreakdown.totalScore - (neighbors > 0 ? neighbors * 500 : 0);
      const altScore = alt.scoreBreakdown.totalScore - (alt.collided ? 500 : 0);
      if (altScore > curScore + 0.5 || (!alt.collided && (current[i].collided || neighbors > 0))) {
        current[i] = alt;
        improved = true;
      }
    }
    if (!improved) break;
  }

  const finalGraph = buildCollisionGraph(current);
  for (let i = 0; i < current.length; i++) {
    if ((finalGraph.get(i)?.size ?? 0) > 0) {
      current[i] = { ...current[i], collided: true };
    }
  }
  const remainingCollisions = countCollisions(current, finalGraph);
  const resolvedCollisions = Math.max(0, initialCollisions - remainingCollisions);

  return {
    placements: current,
    resolvedCollisions,
    remainingCollisions,
  };
}

/**
 * Full 6-step Dimension Layout Optimizer:
 * 1. Stratify parallel bands by Priority + ISO spacing (8mm first, +7mm step)
 * 2. Compute bounding boxes (dims, texts, arrows, axes, hidden lines, leaders, geometry contour)
 * 3. Build explicit collision graph
 * 4. Score placements (visibilityScore, readabilityScore, collisionScore, distanceScore)
 * 5. Iteratively resolve collisions via solveDimensionCollisions()
 * 6. Return optimized placements & layout audit metrics
 */
export function optimizeDimensionPlacement(
  specs: DimensionSpec[],
  ctx: ViewLayoutContext
): DimensionLayoutResult {
  if (specs.length === 0) {
    return { placements: [], resolvedCollisions: 0, remainingCollisions: 0, averageScore: 100 };
  }

  const stackedSpecs = stackDimensionBands(specs, DEFAULT_ISO_SPACING_CONFIG);
  const specsById = new Map(stackedSpecs.map((s) => [s.id, s]));

  // Initial greedy placement in strict concentric priority order:
  // Datums -> DETAIL (1) -> FUNCTIONAL (2) -> OVERALL (3) -> Ordinates -> Leaders
  const orderWeight = (d: DimensionSpec): number => {
    if (d.kind === 'DATUM') return 0;
    if (d.kind === 'ORDINATE') return 40;
    if (d.orientation !== 'HORIZ' && d.orientation !== 'VERT') return 50;
    const prio = d.priority ?? (d.kind === 'LINEAR' ? 3 : 2);
    return prio * 10 + (d.spacingBand ?? 0) * 0.2;
  };
  const orderedSpecs = [...stackedSpecs].sort((a, b) => orderWeight(a) - orderWeight(b));

  const initialPlaced: DimensionPlacementCandidate[] = [];
  const placedBoxes: Box2D[] = [];

  for (const spec of orderedSpecs) {
    const best = buildAltCandidate(spec, ctx, placedBoxes);
    if (best) {
      initialPlaced.push(best);
      if (best.occupiedBoxes[0]) {
        placedBoxes.push(best.occupiedBoxes[0]);
      }
    }
  }

  const resolved = solveDimensionCollisions(initialPlaced, ctx, specsById);
  const avg =
    resolved.placements.length > 0
      ? Number(
          (
            resolved.placements.reduce((s, p) => s + p.scoreBreakdown.totalScore, 0) /
            resolved.placements.length
          ).toFixed(1)
        )
      : 100;

  return {
    placements: resolved.placements,
    resolvedCollisions: resolved.resolvedCollisions,
    remainingCollisions: resolved.remainingCollisions,
    averageScore: avg,
  };
}

export function solveViewDimensionLayout(
  specs: DimensionSpec[],
  ctx: ViewLayoutContext
): SheetDimensionPlacement[] {
  return optimizeDimensionPlacement(specs, ctx).placements;
}

export function buildViewLayoutContextFromStrokes(
  view: WireView,
  scale: number,
  cuttingLetters: Vec2[] = [],
  cuttingBoxes: Box2D[] = [],
  viewLabelBox?: Box2D,
  paperBounds?: Box2D
): ViewLayoutContext {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const hiddenBoxes: Box2D[] = [];
  for (const c of view.curves) {
    let cMinX = Infinity, cMinY = Infinity, cMaxX = -Infinity, cMaxY = -Infinity;
    for (const [x, y] of c.points) {
      const px = x * scale;
      const py = y * scale;
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (px < cMinX) cMinX = px;
      if (py < cMinY) cMinY = py;
      if (px > cMaxX) cMaxX = px;
      if (py > cMaxY) cMaxY = py;
    }
    if (c.primitive?.type === 'circle') {
      const cx = c.primitive.center[0] * scale;
      const cy = c.primitive.center[1] * scale;
      const r = c.primitive.radius * scale;
      minX = Math.min(minX, cx - r);
      maxX = Math.max(maxX, cx + r);
      minY = Math.min(minY, cy - r);
      maxY = Math.max(maxY, cy + r);
    }
    if (c.visibility === 'HIDDEN' && Number.isFinite(cMinX)) {
      hiddenBoxes.push({ minX: cMinX, minY: cMinY, maxX: cMaxX, maxY: cMaxY });
    }
  }
  if (!Number.isFinite(minX)) {
    minX = -10;
    minY = -10;
    maxX = 10;
    maxY = 10;
  }
  const axisSegments: Array<[Vec2, Vec2]> = [];
  for (const d of view.drafting ?? []) {
    if (d.points.length >= 2) {
      axisSegments.push([
        [d.points[0][0] * scale, d.points[0][1] * scale],
        [d.points[d.points.length - 1][0] * scale, d.points[d.points.length - 1][1] * scale],
      ]);
    }
  }
  return {
    view,
    scale,
    geomBox: { minX, minY, maxX, maxY },
    cuttingBoxes,
    cuttingLetters,
    axisSegments,
    hiddenBoxes,
    viewLabelBox,
    paperBounds,
  };
}

export function placementsToStrokesAndLabels(
  placements: SheetDimensionPlacement[]
): {
  strokes: Stroke[];
  labels: Array<[number, number, string, number?, string?, number?]>;
} {
  const strokes: Stroke[] = [];
  const labels: Array<[number, number, string, number?, string?, number?]> = [];
  for (const p of placements) {
    for (const s of p.strokes) {
      strokes.push({
        points: s.points,
        kind: s.kind,
        visibility: s.visibility,
        explainId: s.explainId,
      });
    }
    for (const l of p.labels) {
      labels.push([l.x, l.y, l.text, l.rotDeg, l.explainId, l.fontSizeMm]);
    }
  }
  return { strokes, labels };
}
