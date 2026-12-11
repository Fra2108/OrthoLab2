import { dot3 } from '../../frames.ts';
import type { Bounds6, Vec2, Vec3, WireView } from '../../types.ts';
import type { DatumSystemSpec, DatumTargetSpec, DimensionSpec, ExtractedBrepFeature } from '../types.ts';
import { getViewBounds2D, projectPoint3DToView2D } from '../viewSelector.ts';
import { formatDiameter, formatIsoValue } from './formatters.ts';

function canonicalExtentKey(dir3D: Vec3): string {
  const ax = Math.abs(dir3D[0]);
  const ay = Math.abs(dir3D[1]);
  const az = Math.abs(dir3D[2]);
  if (ax >= ay && ax >= az) return 'X';
  if (ay >= ax && ay >= az) return 'Y';
  return 'Z';
}

function axisBoundsAlongDir(bounds: Bounds6, dir: Vec3): [number, number] {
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

function projectDatumSide(datum: DatumTargetSpec, view: WireView): 'BOTTOM' | 'TOP' | 'LEFT' | 'RIGHT' {
  const nr = dot3(datum.normal3D, view.frame.right);
  const nu = dot3(datum.normal3D, view.frame.up);
  if (Math.abs(nr) >= Math.abs(nu)) {
    return nr >= 0 ? 'RIGHT' : 'LEFT';
  }
  return nu >= 0 ? 'TOP' : 'BOTTOM';
}

/**
 * Part 2, 9, 10, 11 — LinearDimensionRules:
 * - Emits non-redundant overall X/Y/Z enveloping dimensions across canonical views
 * - Emits ISO 5459 Datum [A], [B], [C] symbol tags on edge-on datum faces/axes
 * - Emits Baseline stepped dimensions along primary axes (never chain dimensioning)
 * - Switches automatically to Ordinate dimensioning (0, X=..., Y=...) when >= 3 feature centers align along an axis
 */
export function generateLinearDimensions(
  views: WireView[],
  features: ExtractedBrepFeature[],
  datumSystem: DatumSystemSpec,
  bounds: Bounds6
): DimensionSpec[] {
  const out: DimensionSpec[] = [];
  const emittedAxes = new Set<string>();
  const orthoViews = views.filter((v) => !v.section);
  if (orthoViews.length === 0) return out;

  // Prefer FRONT -> TOP -> LEFT -> RIGHT -> BOTTOM -> REAR
  const priorityOrder = ['FRONT', 'TOP', 'LEFT', 'RIGHT', 'BOTTOM', 'REAR'];
  const sortedViews = [...orthoViews].sort((a, b) => {
    const ia = priorityOrder.indexOf(a.name);
    const ib = priorityOrder.indexOf(b.name);
    return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
  });

  // Check if model is a pure cylindrical solid of revolution along one axis so we don't emit plain linear where Ø belongs
  const mainFullCyls = features.filter((f) => f.kind === 'cylinder' && (f.diameterMm ?? 0) > 0);
  const planarFacesCount = features.filter((f) => f.kind === 'planar').length;
  const isPureTurnedPart = mainFullCyls.length >= 1 && planarFacesCount <= 4;

  // 1. Overall X, Y, Z dimensions — ZERO duplication across views (Rule Part 3)
  for (const view of sortedViews) {
    const vb = getViewBounds2D(view);
    const spanX = vb.maxX - vb.minX;
    const spanY = vb.maxY - vb.minY;
    const keyX = canonicalExtentKey(view.frame.right);
    const keyY = canonicalExtentKey(view.frame.up);

    // Horizontal overall
    if (spanX > 0.5 && !emittedAxes.has(`ENV:${keyX}`)) {
      // If pure cylinder viewed end-on where X == Ø, let RadialDimensionRules emit Ø instead unless stepped shaft
      const endOnCyl = mainFullCyls.find(
        (c) =>
          c.axisDir &&
          Math.abs(dot3(c.axisDir, view.frame.view_direction)) > 0.96 &&
          Math.abs((c.diameterMm ?? 0) - spanX) < 0.4
      );
      if (!endOnCyl) {
        emittedAxes.add(`ENV:${keyX}`);
        out.push({
          id: `dim_env_${view.name}_X`,
          kind: 'LINEAR',
          view: view.name,
          featureId: 'planar:envelope',
          featureKind: 'planar',
          dofTag: `extent:${keyX}`,
          semanticKey: `envelope:${keyX}`,
          sourceFaceIds: [],
          sourceEdgeIds: [],
          valueMm: Number(spanX.toFixed(2)),
          displayText: formatIsoValue(spanX),
          anchorA: [vb.minX, vb.minY],
          anchorB: [vb.maxX, vb.minY],
          orientation: 'HORIZ',
          datumRefs: datumSystem.datumB ? ['B'] : ['A'],
          preferredSides: ['BOTTOM', 'TOP'],
          baselineTier: 2,
          isoRule: 'ISO 129-1 §4.2 (Quota di ingombro principale unica senza duplicazione)',
          reason: `Dimensione complessiva lungo asse ${keyX} riferita al sistema di datum`,
          chosenViewReason: `Vista ${view.name} mostra la vera grandezza lungo ${keyX} senza ripetizioni`,
        });
      }
    }

    // Vertical overall (guarantees >= 1 vertical 90-deg dimension when part spans Y in any view)
    if (spanY > 0.5 && !emittedAxes.has(`ENV:${keyY}`)) {
      const endOnCyl = mainFullCyls.find(
        (c) =>
          c.axisDir &&
          Math.abs(dot3(c.axisDir, view.frame.view_direction)) > 0.96 &&
          Math.abs((c.diameterMm ?? 0) - spanY) < 0.4 &&
          isPureTurnedPart
      );
      if (!endOnCyl) {
        emittedAxes.add(`ENV:${keyY}`);
        const val = spanY;
        out.push({
          id: `dim_env_${view.name}_Y`,
          kind: 'LINEAR',
          view: view.name,
          featureId: 'planar:envelope',
          featureKind: 'planar',
          dofTag: `extent:${keyY}`,
          semanticKey: `envelope:${keyY}`,
          sourceFaceIds: [],
          sourceEdgeIds: [],
          valueMm: Number(val.toFixed(2)),
          displayText: formatIsoValue(val),
          anchorA: [vb.minX, vb.minY],
          anchorB: [vb.minX, vb.maxY],
          orientation: 'VERT',
          datumRefs: ['A'],
          preferredSides: ['LEFT', 'RIGHT'],
          baselineTier: 2,
          isoRule: 'ISO 129-1 §4.2 (Quota di ingombro verticale senza ridondanza)',
          reason: `Altezza/estensione complessiva lungo asse ${keyY} da Datum A`,
          chosenViewReason: `Vista ${view.name} espone la vera grandezza lungo ${keyY}`,
        });
      }
    }
  }

  // Fallback: guarantee at least one vertical overall dimension if pure turned part suppressed Y above
  if (!out.some((d) => d.orientation === 'VERT')) {
    const profileView =
      sortedViews.find((v) =>
        mainFullCyls.some((c) => c.axisDir && Math.abs(dot3(c.axisDir, v.frame.view_direction)) < 0.15)
      ) ?? sortedViews[0];
    const vb = getViewBounds2D(profileView);
    const spanY = vb.maxY - vb.minY;
    if (spanY > 0.5) {
      const keyY = canonicalExtentKey(profileView.frame.up);
      const matchCyl = mainFullCyls.find(
        (c) =>
          c.axisDir &&
          Math.abs(dot3(c.axisDir, profileView.frame.right)) > 0.92 &&
          Math.abs((c.diameterMm ?? 0) - spanY) < 0.5
      );
      out.push({
        id: `dim_env_${profileView.name}_Y`,
        kind: matchCyl ? 'DIAMETRAL' : 'LINEAR',
        view: profileView.name,
        featureId: matchCyl?.id ?? 'planar:envelope',
        featureKind: matchCyl ? 'cylinder' : 'planar',
        dofTag: matchCyl ? 'diameter' : `extent:${keyY}`,
        semanticKey: matchCyl ? `cyl:${matchCyl.id}:diameter` : `envelope:${keyY}`,
        sourceFaceIds: matchCyl?.faceIds ?? [],
        sourceEdgeIds: [],
        valueMm: Number(spanY.toFixed(2)),
        displayText: matchCyl ? formatDiameter(spanY) : formatIsoValue(spanY),
        anchorA: [vb.minX, vb.minY],
        anchorB: [vb.minX, vb.maxY],
        orientation: 'VERT',
        datumRefs: ['A'],
        preferredSides: ['LEFT', 'RIGHT'],
        baselineTier: 1,
        isoRule: 'ISO 129-1 (Quota diametrale/lineare su vista profilo)',
        reason: matchCyl ? 'Diametro esterno su vista assiale' : `Ingombro verticale ${keyY}`,
        chosenViewReason: `Vista ${profileView.name} mostra la sezione longitudinale`,
      });
    }
  }

  // 2. ISO 5459 Datum [A], [B], [C] annotations placed cleanly on edge-on planes or bore axes
  const datums = [datumSystem.datumA, datumSystem.datumB, datumSystem.datumC].filter(
    (d): d is DatumTargetSpec => Boolean(d)
  );
  for (const dat of datums) {
    const viewForDatum =
      sortedViews.find((v) =>
        dat.kind === 'plane'
          ? Math.abs(dot3(dat.normal3D, v.frame.view_direction)) < 0.12
          : Math.abs(dot3(dat.normal3D, v.frame.view_direction)) > 0.92
      ) ?? sortedViews[0];

    const pt2 = projectPoint3DToView2D(dat.point3D, viewForDatum.frame);
    const vb = getViewBounds2D(viewForDatum);
    const side = dat.kind === 'plane' ? projectDatumSide(dat, viewForDatum) : 'TOP';
    const anchor: Vec2 =
      side === 'BOTTOM'
        ? [Math.max(vb.minX + 4, Math.min(vb.maxX - 4, pt2[0])), vb.minY]
        : side === 'TOP'
          ? [Math.max(vb.minX + 4, Math.min(vb.maxX - 4, pt2[0])), vb.maxY]
          : side === 'LEFT'
            ? [vb.minX, Math.max(vb.minY + 4, Math.min(vb.maxY - 4, pt2[1]))]
            : [vb.maxX, Math.max(vb.minY + 4, Math.min(vb.maxY - 4, pt2[1]))];

    out.push({
      id: `dim_datum_${dat.letter}`,
      kind: 'DATUM',
      view: viewForDatum.name,
      featureId: dat.featureId ?? `datum:${dat.letter}`,
      featureKind: 'planar',
      dofTag: `datum:${dat.letter}`,
      semanticKey: `datum:${dat.letter}`,
      sourceFaceIds: dat.faceIds,
      sourceEdgeIds: [],
      displayText: dat.letter,
      anchorA: anchor,
      orientation: 'DATUM',
      datumLetter: dat.letter,
      preferredSides: [side],
      isoRule: `ISO 5459 §5.2 (Riferimento Datum ${dat.letter})`,
      reason: dat.reason,
      chosenViewReason: `Vista ${viewForDatum.name} rappresenta di taglio/asse il riferimento ${dat.letter}`,
    });
  }

  // 3. Part 10 & Part 11 — Ordinate Dimensioning for >= 3 hole centers / steps along an axis,
  //    or Baseline stepped planar shoulders (avoiding chain stack-up!)
  const topOrFront =
    sortedViews.find((v) => features.filter((f) => f.kind === 'hole' && !f.coveredByPatternId && f.axisDir && Math.abs(dot3(f.axisDir, v.frame.view_direction)) > 0.95).length >= 3) ??
    sortedViews[0];

  const nonPatternHoles = features.filter(
    (f) =>
      f.kind === 'hole' &&
      !f.coveredByPatternId &&
      f.center3D &&
      f.axisDir &&
      Math.abs(dot3(f.axisDir, topOrFront.frame.view_direction)) > 0.94
  );

  if (nonPatternHoles.length >= 3) {
    const vb = getViewBounds2D(topOrFront);
    const origin2 = [vb.minX, vb.minY] as Vec2;
    const pts = nonPatternHoles.map((h) => ({
      feat: h,
      p2: projectPoint3DToView2D(h.center3D!, topOrFront.frame),
    }));

    // Unique X coordinates sorted ascending -> Ordinate X=0, X=...,
    const uniqX = new Map<number, typeof pts>();
    for (const item of pts) {
      const q = Math.round((item.p2[0] - origin2[0]) * 10) / 10;
      if (q > 0.4) {
        const list = uniqX.get(q) ?? [];
        list.push(item);
        uniqX.set(q, list);
      }
    }
    if (uniqX.size >= 3) {
      out.push({
        id: `dim_ord_${topOrFront.name}_X0`,
        kind: 'ORDINATE',
        view: topOrFront.name,
        featureId: 'datum:origin',
        featureKind: 'planar',
        dofTag: 'ordinateOriginX',
        semanticKey: `ord:${topOrFront.name}:X0`,
        sourceFaceIds: datumSystem.datumA.faceIds,
        sourceEdgeIds: [],
        valueMm: 0,
        ordinateOriginValue: 0,
        displayText: '0',
        anchorA: [vb.minX, vb.maxY],
        orientation: 'HORIZ',
        datumRefs: ['B'],
        preferredSides: ['TOP'],
        isoRule: 'ISO 129-1 §5.4 (Quotatura progressiva / ordinata da origine 0)',
        reason: 'Origine asse X per serie di fori (>= 3 posizioni)',
        chosenViewReason: `Vista ${topOrFront.name} espone >= 3 centri foro in vera posizione`,
      });
      const sortedX = Array.from(uniqX.entries()).sort((a, b) => a[0] - b[0]);
      for (const [valX, items] of sortedX) {
        const primary = items[0];
        const secondaryIds = items.slice(1).map((i) => i.feat.id);
        out.push({
          id: `dim_ord_${topOrFront.name}_X_${valX}`,
          kind: 'ORDINATE',
          view: topOrFront.name,
          featureId: primary.feat.id,
          secondaryFeatureIds: secondaryIds.length > 0 ? secondaryIds : undefined,
          featureKind: 'hole',
          dofTag: 'posX',
          semanticKey: `hole:${primary.feat.id}:posX`,
          sourceFaceIds: Array.from(new Set(items.flatMap((i) => i.feat.faceIds))),
          sourceEdgeIds: [],
          valueMm: valX,
          displayText: `X=${formatIsoValue(valX)}`,
          anchorA: [primary.p2[0], vb.maxY],
          orientation: 'HORIZ',
          datumRefs: ['B'],
          preferredSides: ['TOP'],
          isoRule: 'ISO 129-1 §5.4 (Coordinata ordinata X)',
          reason: `Posizione X del foro ${primary.feat.id}${secondaryIds.length > 0 ? ` (+${secondaryIds.length} coassiali)` : ''} dal bordo di riferimento`,
          chosenViewReason: `Vista ${topOrFront.name} mostra la serie completa senza accumulo di tolleranze`,
        });
      }
    }

    // Unique Y coordinates sorted ascending -> Ordinate Y=0, Y=...,
    const uniqY = new Map<number, typeof pts>();
    for (const item of pts) {
      const q = Math.round((item.p2[1] - origin2[1]) * 10) / 10;
      if (q > 0.4) {
        const list = uniqY.get(q) ?? [];
        list.push(item);
        uniqY.set(q, list);
      }
    }
    if (uniqY.size >= 3) {
      out.push({
        id: `dim_ord_${topOrFront.name}_Y0`,
        kind: 'ORDINATE',
        view: topOrFront.name,
        featureId: 'datum:origin',
        featureKind: 'planar',
        dofTag: 'ordinateOriginY',
        semanticKey: `ord:${topOrFront.name}:Y0`,
        sourceFaceIds: datumSystem.datumA.faceIds,
        sourceEdgeIds: [],
        valueMm: 0,
        ordinateOriginValue: 0,
        displayText: '0',
        anchorA: [vb.maxX, vb.minY],
        orientation: 'VERT',
        datumRefs: ['C'],
        preferredSides: ['RIGHT'],
        isoRule: 'ISO 129-1 §5.4 (Quotatura ordinata asse Y)',
        reason: 'Origine asse Y per serie di fori (>= 3 posizioni)',
        chosenViewReason: `Vista ${topOrFront.name} espone >= 3 centri foro in vera posizione`,
      });
      const sortedY = Array.from(uniqY.entries()).sort((a, b) => a[0] - b[0]);
      for (const [valY, items] of sortedY) {
        const primary = items[0];
        const secondaryIds = items.slice(1).map((i) => i.feat.id);
        out.push({
          id: `dim_ord_${topOrFront.name}_Y_${valY}`,
          kind: 'ORDINATE',
          view: topOrFront.name,
          featureId: primary.feat.id,
          secondaryFeatureIds: secondaryIds.length > 0 ? secondaryIds : undefined,
          featureKind: 'hole',
          dofTag: 'posY',
          semanticKey: `hole:${primary.feat.id}:posY`,
          sourceFaceIds: Array.from(new Set(items.flatMap((i) => i.feat.faceIds))),
          sourceEdgeIds: [],
          valueMm: valY,
          displayText: `Y=${formatIsoValue(valY)}`,
          anchorA: [vb.maxX, primary.p2[1]],
          orientation: 'VERT',
          datumRefs: ['C'],
          preferredSides: ['RIGHT'],
          isoRule: 'ISO 129-1 §5.4 (Coordinata ordinata Y)',
          reason: `Posizione Y del foro ${primary.feat.id}${secondaryIds.length > 0 ? ` (+${secondaryIds.length} coassiali)` : ''} dal bordo di riferimento`,
          chosenViewReason: `Vista ${topOrFront.name} evita catene di quote ridondanti`,
        });
      }
    }
  }

  // 4. Stepped Planar Shoulders -> Baseline dimensions from Datum face (never chain)
  const frontView = sortedViews[0];
  const fvb = getViewBounds2D(frontView);
  const fKeyX = canonicalExtentKey(frontView.frame.right);
  const internalStepPlanes = features.filter(
    (f) =>
      f.kind === 'planar' &&
      f.planeNormal &&
      f.center3D &&
      Math.abs(dot3(f.planeNormal, frontView.frame.right)) > 0.94
  );
  const stepXs = new Set<number>();
  for (const sp of internalStepPlanes) {
    const p2 = projectPoint3DToView2D(sp.center3D!, frontView.frame);
    const offset = Number((p2[0] - fvb.minX).toFixed(1));
    if (offset > 1.2 && offset < fvb.maxX - fvb.minX - 1.2 && !stepXs.has(offset)) {
      stepXs.add(offset);
      out.push({
        id: `dim_step_${frontView.name}_${offset}`,
        kind: 'BASELINE',
        view: frontView.name,
        featureId: sp.id,
        featureKind: 'planar',
        dofTag: `step:${fKeyX}:${offset}`,
        semanticKey: `baseline:${frontView.name}:${fKeyX}:${offset}`,
        sourceFaceIds: sp.faceIds,
        sourceEdgeIds: [],
        valueMm: offset,
        displayText: formatIsoValue(offset),
        anchorA: [fvb.minX, fvb.minY],
        anchorB: [p2[0], fvb.minY],
        orientation: 'HORIZ',
        datumRefs: datumSystem.datumB ? ['B'] : ['A'],
        preferredSides: ['BOTTOM', 'TOP'],
        baselineTier: 1,
        isoRule: 'ISO 129-1 §5.2 (Quotatura in parallelo / baseline da riferimento comune)',
        reason: `Quota di spallamento/gradino da spigolo di riferimento (evita quotatura in serie)`,
        chosenViewReason: `Vista ${frontView.name} mostra gli spallamenti di profilo senza linee nascoste`,
      });
    }
  }

  return out;
}
