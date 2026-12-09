/**
 * echoModel.ts
 *
 * Regional wall motion and a simulated LVEF for the teaching echo views.
 * Wall motion grades follow the ASE scoring (1 normal, 2 hypokinetic,
 * 3 akinetic, 4 dyskinetic). The LV contours of the apical views are animated
 * from these grades, and the LVEF is computed from the same contours with
 * Simpson's biplane method of discs (A4C + A2C), so the number always matches
 * what the moving walls show. Illustrative model, not a measurement.
 */

import type { SimulationPhase, VirtualCathLesion, VirtualCathReport } from '@/lib/cathlabSimulator'
import { BALLOON_TIMELINE, lesionDynamicAt } from '@/lib/fluoroScene'
import { REGION_COUNT, REGION_RV, possibleRvInvolvement, possibleWallSegments } from '@/lib/heartTerritory'

export const GRADE_NORMAL = 1
export const GRADE_HYPO = 2
export const GRADE_AKINETIC = 3
export const GRADE_DYSKINETIC = 4

export const GRADE_LABEL: Record<number, string> = {
  1: 'Normal',
  2: 'Hypokinetic',
  3: 'Akinetic',
  4: 'Dyskinetic',
}

/** Display colour per grade (endocardial trace, chips). */
export const GRADE_COLOR: Record<number, string> = { 1: '#34d399', 2: '#fbbf24', 3: '#f43f5e', 4: '#e879f9' }

/** Fraction of normal systolic excursion for each grade. */
export const KINESIS: Record<number, number> = { 1: 1, 2: 0.42, 3: 0, 4: -0.22 }

export type EchoStage = 'baseline' | 'occlusion' | 'followup' | 'unchanged'

export interface WallMotion {
  /** grade per region (index 1..17 LV segments, 18 RV free wall; 0 unused) */
  grade: number[]
  stage: EchoStage
}

const flowLimiting = (stenosis: number, timi: number) => stenosis >= 70 || timi <= 2

function baselineGrade(l: VirtualCathLesion): number {
  if (!flowLimiting(l.preStenosisPct, l.preTimiFlow)) return GRADE_NORMAL
  // chronic occlusion supplied by collaterals: hibernating, usually hypokinetic
  if (l.cto) return GRADE_HYPO
  if (l.preTimiFlow <= 1 || l.preStenosisPct >= 99) return GRADE_AKINETIC
  return GRADE_HYPO
}

/**
 * Wall motion at a point of the procedure.
 *  - baseline: flow-limiting lesions make their territory hypo- or akinetic
 *  - balloon inflation occludes the target vessel: its territory is transiently akinetic
 *  - after PCI with a recorded good result: viable myocardium recovers at follow-up
 *    (unrecorded results keep the baseline grade)
 */
export function wallMotionGrades(
  lesions: VirtualCathLesion[],
  dominance: VirtualCathReport['dominance'],
  phase: SimulationPhase,
  progress: number,
  targetLesionId: string | null
): WallMotion {
  const grade = new Array<number>(REGION_COUNT).fill(GRADE_NORMAL)
  const T = BALLOON_TIMELINE
  let stage: EchoStage = 'baseline'
  for (const l of lesions) {
    const isTarget = l.id === targetLesionId
    const dyn = lesionDynamicAt(l, phase, progress, isTarget)
    const occluded = phase === 'balloon' && isTarget && l.treated && progress >= T.advanceEnd + 0.06 && progress < T.deflateEnd
    let g = baselineGrade(l)
    if (occluded) {
      g = GRADE_AKINETIC
      stage = 'occlusion'
    } else if (phase === 'post' || (phase === 'balloon' && isTarget && progress >= T.deflateEnd)) {
      if (l.treated && !flowLimiting(dyn.stenosis, dyn.timi)) {
        g = GRADE_NORMAL
        if (stage !== 'occlusion') stage = 'followup'
      } else if (stage === 'baseline') stage = 'unchanged'
    }
    if (g === GRADE_NORMAL) continue
    const regions = Array.from(possibleWallSegments(l, dominance))
    if (possibleRvInvolvement(l)) regions.push(REGION_RV)
    for (const r of regions) grade[r] = Math.max(grade[r], g)
  }
  return { grade, stage }
}

/** Kinesis (fraction of normal systolic excursion) per region from grades. */
export const kinesisOf = (grade: number[]): number[] => grade.map(g => KINESIS[g] ?? 1)

/** Wall motion score index over the 17 LV segments (1.0 = normal). */
export function wmsi(grade: number[]): number {
  let s = 0
  for (let i = 1; i <= 17; i++) s += grade[i]
  return s / 17
}

// ─── Apical view geometry (shared by the renderer and the LVEF calculation) ──

export type ApicalView = 'A4C' | 'A2C' | 'A3C'

/** Segments on the left / right wall of the screen (base → apex), standard echo display. */
export const APICAL_WALLS: Record<ApicalView, { left: [number, number, number]; right: [number, number, number]; leftName: string; rightName: string }> = {
  A4C: { left: [3, 9, 14], right: [6, 12, 16], leftName: 'Septum', rightName: 'Lateral' },
  A2C: { left: [4, 10, 15], right: [1, 7, 13], leftName: 'Inferior', rightName: 'Anterior' },
  A3C: { left: [5, 11, 16], right: [2, 8, 14], leftName: 'Inferolateral', rightName: 'Anteroseptal' },
}

/** Mid-ventricular short axis: segment centres in bullseye degrees (0 = anterior, counter-clockwise toward the septum). */
export const PSAX_MID: { seg: number; deg: number }[] = [
  { seg: 7, deg: 0 },
  { seg: 8, deg: 60 },
  { seg: 9, deg: 120 },
  { seg: 10, deg: 180 },
  { seg: 11, deg: 240 },
  { seg: 12, deg: 300 },
]

export interface LvShape {
  cx: number
  /** annulus (base) level */
  yBase: number
  /** long-axis length (base → apex) at end-diastole */
  length: number
  /** maximal half-width at end-diastole */
  halfWidth: number
}

export const LV_SHAPE: LvShape = { cx: 0.5, yBase: 0.7, length: 0.5, halfWidth: 0.15 }

const RADIAL_SHORTENING = 0.31
const LONGITUDINAL_SHORTENING = 0.13

/** End-diastolic half-width at fraction f (0 base → 1 apex) of the long axis. */
export const edHalfWidth = (f: number, s = LV_SHAPE) => s.halfWidth * (0.86 + 0.14 * Math.sin(Math.min(1, f) * Math.PI * 0.9)) * Math.pow(Math.max(0, 1 - Math.pow(f, 2.4)), 0.55)

const LEVELS = [0.17, 0.5, 0.78] // basal / mid / apical centres along the wall

/** Kinesis along one wall at fraction f, interpolated between segment centres (apex = segment 17). */
export function wallKinesis(segs: [number, number, number], kin: number[], f: number): number {
  const ks = [kin[segs[0]], kin[segs[1]], kin[segs[2]], kin[17]]
  const xs = [...LEVELS, 1]
  if (f <= xs[0]) return ks[0]
  for (let i = 1; i < xs.length; i++) {
    if (f <= xs[i]) {
      const t = (f - xs[i - 1]) / (xs[i] - xs[i - 1])
      return ks[i - 1] + (ks[i] - ks[i - 1]) * t
    }
  }
  return ks[ks.length - 1]
}

export const segmentAtWallFraction = (segs: [number, number, number], f: number) => (f >= 0.9 ? 17 : f >= 0.64 ? segs[2] : f >= 0.33 ? segs[1] : segs[0])

export interface ContourPoint {
  x: number
  y: number
  seg: number
  /** local kinesis (fraction of normal excursion) */
  k: number
}

/**
 * Endocardial contour of an apical view at systolic contraction c (0 = end-diastole,
 * 1 = end-systole): left wall base → apex → right wall base.
 */
export function apicalContour(view: ApicalView, kin: number[], c: number, n = 36, s = LV_SHAPE): ContourPoint[] {
  const walls = APICAL_WALLS[view]
  const out: ContourPoint[] = []
  const wall = (segs: [number, number, number], side: -1 | 1, reverse: boolean) => {
    const pts: ContourPoint[] = []
    // longitudinal (annular) excursion is carried by the whole wall
    const kLong = (kin[segs[0]] + kin[segs[1]] + kin[segs[2]]) / 3
    for (let i = 0; i <= n; i++) {
      const f = i / n
      const k = wallKinesis(segs, kin, f)
      const w = edHalfWidth(f, s) * (1 - RADIAL_SHORTENING * c * k)
      const y = s.yBase - s.length * f + s.length * LONGITUDINAL_SHORTENING * c * kLong * (1 - f)
      pts.push({ x: s.cx + side * w, y, seg: segmentAtWallFraction(segs, f), k })
    }
    return reverse ? pts.reverse() : pts
  }
  out.push(...wall(walls.left, -1, false))
  out.push(...wall(walls.right, 1, true).slice(1))
  return out
}

/** Short-axis endocardial radius factor at bullseye angle deg (0..360) and contraction c. */
export function psaxRadiusFactor(kin: number[], deg: number, c: number): number {
  const a = ((deg % 360) + 360) % 360
  const i0 = Math.floor(a / 60) % 6
  const i1 = (i0 + 1) % 6
  const t = (a - i0 * 60) / 60
  const k = kin[PSAX_MID[i0].seg] * (1 - t) + kin[PSAX_MID[i1].seg] * t
  return 1 - 0.34 * c * k
}

/** LV volume (arbitrary units) by Simpson's biplane method of discs from A4C and A2C contours. */
export function biplaneVolume(kin: number[], c: number, discs = 20): number {
  const w4 = (f: number) => {
    const walls = APICAL_WALLS.A4C
    return edHalfWidth(f) * (2 - RADIAL_SHORTENING * c * (wallKinesis(walls.left, kin, f) + wallKinesis(walls.right, kin, f)))
  }
  const w2 = (f: number) => {
    const walls = APICAL_WALLS.A2C
    return edHalfWidth(f) * (2 - RADIAL_SHORTENING * c * (wallKinesis(walls.left, kin, f) + wallKinesis(walls.right, kin, f)))
  }
  const kLong = (v: ApicalView) => {
    const w = APICAL_WALLS[v]
    return [...w.left, ...w.right].reduce((a, s) => a + kin[s], 0) / 6
  }
  const L = LV_SHAPE.length * (1 - LONGITUDINAL_SHORTENING * c * (kLong('A4C') + kLong('A2C')) / 2)
  let v = 0
  for (let i = 0; i < discs; i++) {
    const f = (i + 0.5) / discs
    v += (Math.PI / 4) * w4(f) * w2(f) * (L / discs)
  }
  return v
}

/** Simulated LVEF (%) from end-diastolic and end-systolic biplane volumes. */
export function simulatedEF(grade: number[]): number {
  const kin = kinesisOf(grade)
  const edv = biplaneVolume(kin, 0)
  const esv = biplaneVolume(kin, 1)
  return (100 * (edv - esv)) / edv
}

/** ASE 2015 LVEF category. */
export function efCategory(ef: number): string {
  if (ef >= 53) return 'Normal'
  if (ef >= 41) return 'Mildly reduced'
  if (ef >= 30) return 'Moderately reduced'
  return 'Severely reduced'
}

/** LV walls in plain language, for explaining the echo to a patient. */
export const LV_WALLS: { name: string; plain: string; segs: number[] }[] = [
  { name: 'Anterior', plain: 'front wall', segs: [1, 7, 13] },
  { name: 'Septal', plain: 'septum', segs: [2, 3, 8, 9, 14] },
  { name: 'Inferior', plain: 'lower wall', segs: [4, 10, 15] },
  { name: 'Lateral', plain: 'side wall', segs: [5, 6, 11, 12, 16] },
  { name: 'Apex', plain: 'tip (apex)', segs: [17] },
]

/** Walls with abnormal motion and their worst grade. */
export function abnormalWalls(grade: number[]): { name: string; plain: string; worst: number }[] {
  return LV_WALLS.map(w => ({ name: w.name, plain: w.plain, worst: w.segs.reduce((m, s) => Math.max(m, grade[s] ?? GRADE_NORMAL), GRADE_NORMAL) })).filter(
    w => w.worst > GRADE_NORMAL
  )
}
