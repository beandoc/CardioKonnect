/**
 * fluoroScene.ts
 *
 * Pure simulation logic for the cath lab console (fluoroscopy / cine angiography) view:
 *  - C-arm projection geometry (LAO/RAO, CRA/CAU)
 *  - sampled coronary tree with procedurally generated small side branches
 *  - contrast bolus transit per TIMI flow grade
 *  - device choreography (guide catheter, 0.014" wire, balloon, stent) through a PCI
 *  - cardiac cycle: heart motion, ECG and aortic pressure waveforms
 *
 * No DOM / React here so it can be unit tested.
 */

import * as THREE from 'three'
import { CORONARY_TREE_SPECS, HEART_CENTER, HEART_RADII, MAIN_CONTINUATION } from '@/lib/coronaryAnatomy'
import type { AngioProjection, SimulationPhase, VirtualCathLesion } from '@/lib/cathlabSimulator'

export type V3 = [number, number, number]
export type CoronarySystem = 'left' | 'right'
export type Timi = 0 | 1 | 2 | 3

/** 1 model unit ~ 30 mm */
export const MM_PER_UNIT = 30
/** Model radii are generous for the 3D view; real angiographic lumens are thinner relative to the tree. */
export const VESSEL_WIDTH_SCALE = 0.62

const RIGHT_SEGMENTS = new Set([1, 2, 3, 4, 16])
export const systemOfSegment = (segmentNumber: number): CoronarySystem =>
  RIGHT_SEGMENTS.has(segmentNumber) ? 'right' : 'left'

// ─── Small math helpers ──────────────────────────────────────────────────────
export const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export function smoothstep(a: number, b: number, x: number): number {
  if (a === b) return x < a ? 0 : 1
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
const gauss = (x: number, mu: number, sigma: number) => Math.exp(-((x - mu) * (x - mu)) / (2 * sigma * sigma))
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const norm = (a: V3): V3 => {
  const l = Math.hypot(a[0], a[1], a[2]) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s]
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])

function mulberry32(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function hashString(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

// ─── C-arm projection ───────────────────────────────────────────────────────
export interface CArmView {
  /** + LAO / − RAO, degrees */
  lao: number
  /** + CRA / − CAU, degrees */
  cra: number
}

export const CARM_VIEWS: Record<AngioProjection, CArmView> = {
  overview: { lao: -30, cra: 0 },
  ap_cranial: { lao: 0, cra: 35 },
  lao_cranial: { lao: 40, cra: 25 },
  rao_caudal: { lao: -25, cra: -25 },
  lao_rca: { lao: 45, cra: 0 },
}

export function carmLabel(view: CArmView): string {
  const rot = view.lao === 0 ? 'AP' : `${view.lao > 0 ? 'LAO' : 'RAO'} ${Math.abs(Math.round(view.lao))}°`
  const ang = view.cra === 0 ? '' : ` ${view.cra > 0 ? 'CRA' : 'CAU'} ${Math.abs(Math.round(view.cra))}°`
  return rot + ang
}

export interface ViewBasis {
  right: V3
  up: V3
  dir: V3
}

/** Image basis as displayed on the monitor (viewed from the detector side, patient's left on screen right in AP). */
export function viewBasis(view: CArmView): ViewBasis {
  const th = (view.lao * Math.PI) / 180
  const ph = (view.cra * Math.PI) / 180
  const dir: V3 = [Math.sin(th) * Math.cos(ph), Math.sin(ph), Math.cos(th) * Math.cos(ph)]
  const right = norm(cross([0, 1, 0], dir))
  const up = cross(dir, right)
  return { right, up, dir }
}

export function projectPoint(p: V3, b: ViewBasis): [number, number] {
  return [dot(p, b.right), dot(p, b.up)]
}

// ─── Sampled coronary tree ───────────────────────────────────────────────────
export interface VesselBranch {
  id: string
  segmentNumber: number
  isTwig: boolean
  system: CoronarySystem
  points: V3[]
  baseRadius: number[]
  /** Position along the owning AHA segment (0..1). Twigs carry the parent t at their origin. */
  t: number[]
  cum: number[]
  parentIdx: number
  parentSample: number
}

export interface CoronaryTree {
  branches: VesselBranch[]
  segmentBranch: Map<number, number>
}

function sampleCurve(ctrl: V3[], n: number): V3[] {
  const curve = new THREE.CatmullRomCurve3(ctrl.map(p => new THREE.Vector3(...p)))
  const out: V3[] = []
  const v = new THREE.Vector3()
  for (let i = 0; i <= n; i++) {
    curve.getPointAt(i / n, v)
    out.push([v.x, v.y, v.z])
  }
  return out
}

function cumulative(points: V3[]): number[] {
  const cum = [0]
  for (let i = 1; i < points.length; i++) cum.push(cum[i - 1] + dist(points[i], points[i - 1]))
  return cum
}

function nearestIndex(points: V3[], p: V3): number {
  let best = 0
  let bestD = Infinity
  points.forEach((q, i) => {
    const d = dist(p, q)
    if (d < bestD) {
      bestD = d
      best = i
    }
  })
  return best
}

const ellipsoidLevel = (p: V3) =>
  Math.hypot(
    (p[0] - HEART_CENTER[0]) / HEART_RADII[0],
    (p[1] - HEART_CENTER[1]) / HEART_RADII[1],
    (p[2] - HEART_CENTER[2]) / HEART_RADII[2]
  )

function onShell(p: V3, level: number): V3 {
  const l = ellipsoidLevel(p) || 1
  const k = level / l
  return add(HEART_CENTER, scale(sub(p, HEART_CENTER), k))
}

let cachedTree: CoronaryTree | null = null

export function getCoronaryTree(): CoronaryTree {
  if (cachedTree) return cachedTree
  const branches: VesselBranch[] = []
  const segmentBranch = new Map<number, number>()

  for (const spec of CORONARY_TREE_SPECS) {
    const rough = cumulative(spec.points as V3[])
    const n = Math.max(14, Math.round(rough[rough.length - 1] * 26))
    const points = sampleCurve(spec.points as V3[], n)
    const t = points.map((_, i) => i / n)
    const parentSeg = spec.upstreamSegments[spec.upstreamSegments.length - 1]
    const parentIdx = parentSeg !== undefined ? (segmentBranch.get(parentSeg) ?? -1) : -1
    const parentSample = parentIdx >= 0 ? nearestIndex(branches[parentIdx].points, points[0]) : 0
    segmentBranch.set(spec.segmentNumber, branches.length)
    branches.push({
      id: `seg-${spec.segmentNumber}`,
      segmentNumber: spec.segmentNumber,
      isTwig: false,
      system: systemOfSegment(spec.segmentNumber),
      points,
      baseRadius: t.map(tt => spec.baseRadius + (spec.endRadius - spec.baseRadius) * tt),
      t,
      cum: cumulative(points),
      parentIdx,
      parentSample,
    })
  }

  // Procedural side branches (septals, RV/acute marginals, small diagonals) for a realistic arborisation.
  const rand = mulberry32(20261208)
  const mainCount = branches.length
  for (let bi = 0; bi < mainCount; bi++) {
    const parent = branches[bi]
    const len = parent.cum[parent.cum.length - 1]
    const isLad = parent.segmentNumber === 6 || parent.segmentNumber === 7 || parent.segmentNumber === 8
    const count = Math.max(1, Math.round(len * (parent.baseRadius[0] > 0.09 ? 2.6 : 1.7)))
    for (let k = 0; k < count; k++) {
      const tt = clamp(0.1 + (0.82 * (k + 0.2 + rand() * 0.6)) / count, 0.06, 0.94)
      const si = Math.round(tt * (parent.points.length - 1))
      const P = parent.points[si]
      const ahead = parent.points[Math.min(parent.points.length - 1, si + 1)]
      const behind = parent.points[Math.max(0, si - 1)]
      const T = norm(sub(ahead, behind))
      const septal = isLad && parent.segmentNumber !== 8 && k % 2 === 0
      let dir: V3
      if (septal) {
        dir = norm(add(scale(norm(sub(HEART_CENTER, P)), 0.85), add(scale(T, 0.55), [0, -0.35, 0])))
      } else {
        const r: V3 = [rand() - 0.5, rand() - 0.5, rand() - 0.5]
        const perp = norm(sub(r, scale(T, dot(r, T))))
        dir = norm(add(perp, scale(T, 0.7)))
      }
      const L = (septal ? 0.45 : 0.35) + rand() * (septal ? 0.45 : 0.5)
      const bend: V3 = [(rand() - 0.5) * 0.18, (rand() - 0.5) * 0.18 - 0.05, (rand() - 0.5) * 0.18]
      let ctrl: V3[] = [
        P,
        add(P, scale(dir, L * 0.4)),
        add(add(P, scale(dir, L * 0.75)), bend),
        add(add(P, scale(dir, L)), scale(bend, 1.6)),
      ]
      if (!septal) {
        const level = ellipsoidLevel(P)
        ctrl = ctrl.map((c, i) => (i === 0 ? c : onShell(c, level)))
      }
      const points = sampleCurve(ctrl, 9)
      const r0 = Math.min(0.034, parent.baseRadius[si] * 0.34)
      branches.push({
        id: `twig-${bi}-${k}`,
        segmentNumber: parent.segmentNumber,
        isTwig: true,
        system: parent.system,
        points,
        baseRadius: points.map((_, i) => lerp(r0, 0.009, i / (points.length - 1))),
        t: points.map(() => tt),
        cum: cumulative(points),
        parentIdx: bi,
        parentSample: si,
      })
    }
  }

  cachedTree = { branches, segmentBranch }
  return cachedTree
}

// ─── Lesion dynamics through the procedure ──────────────────────────────────
/** Fractions of the 'balloon' phase progress (0..1). */
export const BALLOON_TIMELINE = {
  advanceEnd: 0.18,
  inflateEnd: 0.58,
  holdEnd: 0.7,
  deflateEnd: 0.8,
}

export interface LesionDynamic {
  lesion: VirtualCathLesion
  stenosis: number
  timi: Timi
  hasStent: boolean
  stentExpansion: number
}

export const hasImplant = (l: VirtualCathLesion) => l.treated && (l.stentType === 'DES' || l.stentType === 'BMS')

export function lesionDynamicAt(
  lesion: VirtualCathLesion,
  phase: SimulationPhase,
  prog: number,
  isTarget: boolean
): LesionDynamic {
  const T = BALLOON_TIMELINE
  const pre: LesionDynamic = {
    lesion,
    stenosis: lesion.preStenosisPct,
    timi: lesion.preTimiFlow,
    hasStent: false,
    stentExpansion: 0,
  }
  const post: LesionDynamic = lesion.treated
    ? {
        lesion,
        stenosis: lesion.postStenosisPct,
        timi: lesion.postTimiFlow,
        hasStent: hasImplant(lesion),
        stentExpansion: 1,
      }
    : pre
  if (phase === 'pre' || phase === 'wire') return pre
  if (phase === 'post') return post
  // balloon phase: only the target lesion is being worked on
  if (!isTarget || !lesion.treated) return pre
  const k = smoothstep(T.advanceEnd, T.inflateEnd - 0.06, prog)
  return {
    lesion,
    stenosis: lerp(lesion.preStenosisPct, lesion.postStenosisPct, k),
    timi: prog >= T.deflateEnd ? lesion.postTimiFlow : lesion.preTimiFlow,
    hasStent: hasImplant(lesion) && prog >= T.advanceEnd,
    stentExpansion: k,
  }
}

/** Lumen radius factor (0..1) along an AHA segment carrying a lesion centred at t = 0.5. */
export function stenosisFactor(t: number, stenosisPct: number): number {
  if (stenosisPct <= 3) return 1
  const minRatio = stenosisPct >= 99.5 ? 0 : Math.max(0.07, 1 - stenosisPct / 100)
  const g = Math.exp(-(((t - 0.5) / 0.15) ** 2))
  return 1 - g * (1 - minRatio)
}

// ─── Contrast transit ────────────────────────────────────────────────────────
const TIMI_SPEED: Record<Timi, number> = { 3: 4.2, 2: 1.15, 1: 0.3, 0: 0 }
const TIMI_MAX_DENSITY: Record<Timi, number> = { 3: 1, 2: 0.93, 1: 0.62, 0: 0 }

export interface FlowField {
  lumen: number[][]
  arrival: number[][]
  maxDensity: number[][]
  haze: number[][]
}

export function computeFlow(tree: CoronaryTree, lesionsBySeg: Map<number, LesionDynamic>): FlowField {
  const lumen: number[][] = []
  const arrival: number[][] = []
  const maxDensity: number[][] = []
  const haze: number[][] = []
  const timiArr: Timi[][] = []

  tree.branches.forEach((b, bi) => {
    const L = b.isTwig ? undefined : lesionsBySeg.get(b.segmentNumber)
    const parentTimi: Timi = b.parentIdx >= 0 ? timiArr[b.parentIdx][b.parentSample] : 3
    const parentArrival = b.parentIdx >= 0 ? arrival[b.parentIdx][b.parentSample] : 0.04
    const lu: number[] = []
    const ar: number[] = []
    const md: number[] = []
    const hz: number[] = []
    const ti: Timi[] = []
    for (let i = 0; i < b.points.length; i++) {
      const t = b.t[i]
      let timi = parentTimi
      let r = b.baseRadius[i]
      let h = 1
      if (L) {
        r *= stenosisFactor(t, L.stenosis)
        if (t >= 0.5 && L.timi < timi) timi = L.timi
        if (L.stenosis >= 99.5 && t >= 0.47) timi = 0
        if (L.lesion.thrombus && L.stenosis > 30) h = 1 - 0.5 * gauss(t, 0.55, 0.05)
      }
      ti.push(timi)
      lu.push(r)
      hz.push(h)
      md.push(TIMI_MAX_DENSITY[timi])
      if (i === 0) {
        ar.push(timi === 0 ? Infinity : parentArrival)
      } else {
        const speed = TIMI_SPEED[timi]
        ar.push(speed === 0 ? Infinity : ar[i - 1] + (b.cum[i] - b.cum[i - 1]) / speed)
      }
    }
    lumen[bi] = lu
    arrival[bi] = ar
    maxDensity[bi] = md
    haze[bi] = hz
    timiArr[bi] = ti
  })
  return { lumen, arrival, maxDensity, haze }
}

export interface Injection {
  /** seconds since the operator started injecting (negative = not yet) */
  tSince: number
  duration: number
  strength: number
}

export const CINE_LOOP_S = 6.5

/**
 * Contrast injection schedule for the live monitor.
 * Diagnostic and final runs are full cine injections; during wiring and ballooning
 * the operator only gives small check "puffs".
 */
export function scheduledInjection(
  phase: SimulationPhase,
  prog: number,
  tPhase: number,
  tSinceCheck: number | null
): Injection | null {
  if (phase === 'pre' || phase === 'post') {
    return { tSince: (tPhase % CINE_LOOP_S) - 0.7, duration: 2.6, strength: 1 }
  }
  if (phase === 'wire') {
    return { tSince: (tPhase % 5) - 0.5, duration: 0.9, strength: 0.72 }
  }
  const T = BALLOON_TIMELINE
  if (prog < T.advanceEnd) return { tSince: (tPhase % 6) - 0.4, duration: 0.9, strength: 0.72 }
  if (prog >= T.deflateEnd && tSinceCheck !== null) return { tSince: tSinceCheck - 0.3, duration: 1.8, strength: 0.95 }
  return null
}

export function contrastDensity(arrival: number, maxD: number, inj: Injection | null): number {
  if (!inj || !Number.isFinite(arrival) || maxD <= 0) return 0
  const t = inj.tSince
  if (t <= arrival) return 0
  const fill = smoothstep(arrival, arrival + 0.2, t)
  const washStart = inj.duration + arrival * 1.15
  const wash = 1 - smoothstep(washStart, washStart + 0.75 + arrival * 0.35, t)
  return fill * wash * maxD * inj.strength
}

/** Is contrast still being pushed through the guide catheter? */
export const catheterFilled = (inj: Injection | null) => !!inj && inj.tSince > -0.15 && inj.tSince < inj.duration + 0.15

// ─── Device path (guide catheter → target vessel) ───────────────────────────
export interface DevicePath {
  points: V3[]
  cum: number[]
  /** 0 = rigid (aortic arch), 1 = moves fully with the heart */
  weight: number[]
  ostiumS: number
  lesionS: number
  endS: number
  system: CoronarySystem
}

const GUIDE_CURVES: Record<CoronarySystem, V3[]> = {
  // Extra-backup / JL-type curve sitting against the contralateral aortic wall
  left: [
    [0.35, 4.6, -0.45],
    [0.2, 3.6, -0.3],
    [-0.12, 2.85, -0.05],
    [-0.5, 2.35, 0.08],
    [-0.42, 2.08, 0.2],
    [-0.15, 2.05, 0.25],
  ],
  // Judkins right
  right: [
    [0.35, 4.6, -0.45],
    [0.15, 3.6, -0.25],
    [-0.08, 2.75, 0.05],
    [-0.25, 2.25, 0.3],
    [-0.42, 2.02, 0.45],
  ],
}

const pathCache = new Map<number, DevicePath>()

export function buildDevicePath(targetSegment: number): DevicePath {
  const cached = pathCache.get(targetSegment)
  if (cached) return cached
  const tree = getCoronaryTree()
  const system = systemOfSegment(targetSegment)
  const targetIdx = tree.segmentBranch.get(targetSegment) ?? tree.segmentBranch.get(system === 'right' ? 2 : 7)!

  // Ancestors, each cut at the branch point of its child
  const chain: { idx: number; from: number; to: number }[] = []
  let child = targetIdx
  let cut = -1
  while (child >= 0) {
    const b = tree.branches[child]
    chain.unshift({
      idx: child,
      from: 0,
      to: cut >= 0 ? cut : b.points.length - 1,
    })
    cut = b.parentSample
    child = b.parentIdx
  }
  // Distal continuation of the same vessel
  let seg = tree.branches[targetIdx].segmentNumber
  while (MAIN_CONTINUATION[seg] !== undefined) {
    seg = MAIN_CONTINUATION[seg]
    const idx = tree.segmentBranch.get(seg)
    if (idx === undefined) break
    chain.push({ idx, from: 0, to: tree.branches[idx].points.length - 1 })
  }

  const guide = sampleCurve(GUIDE_CURVES[system], 36)
  const points: V3[] = guide.slice(0, -1)
  const weight: number[] = points.map(p => clamp((2.75 - p[1]) / 0.9, 0, 1))
  let lesionIndex = -1
  for (const { idx, from, to } of chain) {
    const b = tree.branches[idx]
    for (let i = from; i <= to; i++) {
      const prev = points[points.length - 1]
      if (prev && dist(prev, b.points[i]) < 1e-4) continue
      points.push(b.points[i])
      weight.push(1)
      if (idx === targetIdx && lesionIndex < 0 && b.t[i] >= 0.5) lesionIndex = points.length - 1
    }
  }
  const cum = cumulative(points)
  const ostiumS = cum[guide.length - 1]
  const lesionS = lesionIndex >= 0 ? cum[lesionIndex] : (ostiumS + cum[cum.length - 1]) / 2
  const path: DevicePath = {
    points,
    cum,
    weight,
    ostiumS,
    lesionS,
    endS: cum[cum.length - 1],
    system,
  }
  pathCache.set(targetSegment, path)
  return path
}

export function pointAtS(path: DevicePath, s: number): { p: V3; w: number } {
  const { cum, points, weight } = path
  if (s <= 0) return { p: points[0], w: weight[0] }
  if (s >= cum[cum.length - 1]) return { p: points[points.length - 1], w: weight[weight.length - 1] }
  let lo = 0
  let hi = cum.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const f = (s - cum[lo]) / (cum[hi] - cum[lo] || 1)
  const a = points[lo]
  const b = points[hi]
  return {
    p: [lerp(a[0], b[0], f), lerp(a[1], b[1], f), lerp(a[2], b[2], f)],
    w: lerp(weight[lo], weight[hi], f),
  }
}

// ─── Device choreography ─────────────────────────────────────────────────────
export interface DeviceState {
  wireTipS: number | null
  balloon: {
    centerS: number
    lengthS: number
    inflation: number
    waist: number
    shaft: boolean
  } | null
  stent: {
    centerS: number
    lengthS: number
    expansion: number
    deployed: boolean
  } | null
  pressureAtm: number
  step: string
}

export function deviceStateAt(
  phase: SimulationPhase,
  prog: number,
  path: DevicePath,
  lesion: VirtualCathLesion | null
): DeviceState {
  const T = BALLOON_TIMELINE
  const vesselName = lesion ? lesion.vessel : path.system === 'right' ? 'RCA' : 'LCA'
  const base: DeviceState = {
    wireTipS: null,
    balloon: null,
    stent: null,
    pressureAtm: 0,
    step: '',
  }

  if (phase === 'pre') {
    return {
      ...base,
      step: `Diagnostic angiography — ${path.system === 'right' ? 'right' : 'left'} coronary system`,
    }
  }

  const parkedTip = path.endS - 0.12
  const lengthS = lesion ? Math.max(0.3, lesion.stentLengthMm / MM_PER_UNIT) : 0.7

  if (phase === 'post') {
    return {
      ...base,
      stent: lesion && hasImplant(lesion) ? { centerS: path.lesionS, lengthS, expansion: 1, deployed: true } : null,
      step: lesion
        ? `Final angiography — TIMI ${lesion.postTimiFlow} flow, ${lesion.postStenosisPct}% residual`
        : 'Final angiography',
    }
  }

  if (!lesion || !lesion.treated) {
    return { ...base, step: 'No treated lesion selected — diagnostic only' }
  }

  if (phase === 'wire') {
    const s1 = path.lesionS - 0.38
    const s2 = path.lesionS + 0.3
    let s: number
    let step: string
    if (prog < 0.35) {
      s = lerp(path.ostiumS - 0.2, s1, smoothstep(0, 0.35, prog))
      step = `Advancing 0.014″ workhorse wire into ${vesselName}`
    } else if (prog < 0.68) {
      const k = (prog - 0.35) / 0.33
      s = lerp(s1, s2, smoothstep(0, 1, k)) + 0.05 * Math.sin(k * Math.PI * 7) * Math.sin(k * Math.PI)
      step = `Crossing ${lesion.segmentName} lesion`
    } else {
      s = lerp(s2, parkedTip, smoothstep(0.68, 1, prog))
      step = `Wire parked in distal ${vesselName}`
    }
    return { ...base, wireTipS: s, step }
  }

  // balloon phase
  const maxAtm = lesion.deploymentPressureAtm || 14
  let pressure = 0
  if (prog >= T.advanceEnd && prog < T.inflateEnd) pressure = maxAtm * smoothstep(T.advanceEnd, T.inflateEnd, prog)
  else if (prog >= T.inflateEnd && prog < T.holdEnd) pressure = maxAtm
  else if (prog >= T.holdEnd && prog < T.deflateEnd) pressure = maxAtm * (1 - smoothstep(T.holdEnd, T.deflateEnd, prog))
  const peak = prog >= T.inflateEnd ? maxAtm : pressure

  let centerS: number
  if (prog < T.advanceEnd) centerS = lerp(path.ostiumS - 0.35, path.lesionS, smoothstep(0, T.advanceEnd * 0.9, prog))
  else if (prog < T.deflateEnd) centerS = path.lesionS
  else centerS = lerp(path.lesionS, path.ostiumS - 0.9, smoothstep(T.deflateEnd + 0.01, 0.95, prog))

  const inflation = smoothstep(0, 0.45 * maxAtm, pressure)
  const waist =
    prog < T.holdEnd
      ? (lesion.preStenosisPct / 100) * 0.75 * (1 - smoothstep(0.2 * maxAtm, 0.65 * maxAtm, pressure))
      : 0
  const implant = hasImplant(lesion)
  const device = implant
    ? `${lesion.stentDiameterMm.toFixed(1)}×${lesion.stentLengthMm} mm ${lesion.stentType}`
    : `${lesion.stentDiameterMm.toFixed(1)}×${lesion.stentLengthMm} mm ${lesion.stentType === 'DCB' ? 'drug-coated balloon' : 'balloon'}`

  let step: string
  if (prog < T.advanceEnd) step = `Positioning ${device} across ${lesion.segmentName}`
  else if (prog < T.inflateEnd)
    step = `${implant ? 'Deploying stent' : 'Inflating balloon'} — ${pressure.toFixed(0)} atm`
  else if (prog < T.holdEnd) step = `Holding ${maxAtm} atm`
  else if (prog < T.deflateEnd) step = 'Deflating balloon'
  else step = 'Balloon withdrawn — check angiography'

  return {
    wireTipS: parkedTip,
    balloon: {
      centerS,
      lengthS: lengthS + 0.06,
      inflation,
      waist,
      shaft: true,
    },
    stent: implant
      ? {
          centerS: prog < T.deflateEnd ? centerS : path.lesionS,
          lengthS,
          expansion: smoothstep(0, 0.6 * maxAtm, peak),
          deployed: prog >= T.deflateEnd,
        }
      : null,
    pressureAtm: pressure,
    step,
  }
}

// ─── Cardiac cycle ───────────────────────────────────────────────────────────
/** Ventricular contraction 0..1 for a cardiac phase (0 = R wave). */
export function contraction(phi: number): number {
  const p = ((phi % 1) + 1) % 1
  return smoothstep(0.06, 0.24, p) * (1 - smoothstep(0.3, 0.48, p))
}

/** Applies systolic shortening / twist of the heart to a world point. */
export function heartMotion(p: V3, s: number, w: number): V3 {
  if (s === 0 || w === 0) return p
  const k = s * w
  const c = HEART_CENTER
  const sc = 1 - 0.075 * k
  let x = (p[0] - c[0]) * sc
  const y = (p[1] - c[1]) * (1 - 0.05 * k)
  let z = (p[2] - c[2]) * sc
  const a = 0.075 * k
  const ca = Math.cos(a)
  const sa = Math.sin(a)
  const xr = x * ca + z * sa
  z = -x * sa + z * ca
  x = xr
  return [x + c[0] + 0.025 * k, y + c[1] + 0.06 * k, z + c[2]]
}

export function ecgValue(phi: number, stElevation: number): number {
  const p = ((phi % 1) + 1) % 1
  const pp = p > 0.7 ? p - 1 : p
  return (
    0.13 * gauss(pp, -0.1, 0.025) -
    0.1 * gauss(pp, 0.022, 0.006) +
    1.0 * gauss(pp, 0.04, 0.0085) -
    0.24 * gauss(pp, 0.058, 0.007) +
    (0.27 + stElevation * 0.4) * gauss(pp, 0.31, 0.045) +
    stElevation * smoothstep(0.065, 0.1, pp) * (1 - smoothstep(0.3, 0.4, pp))
  )
}

/** Aortic pressure contour 0 (diastolic) .. 1 (systolic) with dicrotic notch. */
export function aorticShape(phi: number): number {
  const p = ((phi % 1) + 1) % 1
  if (p < 0.08) return 0.12 * (1 - p / 0.08) + 0.0
  if (p < 0.2) return Math.sin(((p - 0.08) / 0.12) * Math.PI * 0.5)
  if (p < 0.38) return 1 - 0.38 * smoothstep(0.2, 0.38, p)
  if (p < 0.41) return 0.62 + 0.07 * Math.sin(((p - 0.38) / 0.03) * Math.PI * 0.5)
  return 0.69 * Math.exp(-(p - 0.41) * 3.2) * (1 - smoothstep(0.85, 1, p)) + 0.12 * smoothstep(0.85, 1, p)
}

export function ischemiaLevel(phase: SimulationPhase, prog: number): number {
  if (phase !== 'balloon') return 0
  const T = BALLOON_TIMELINE
  return (
    smoothstep(T.advanceEnd + 0.08, T.inflateEnd, prog) * (1 - smoothstep(T.holdEnd + 0.02, T.deflateEnd + 0.08, prog))
  )
}

export interface Vitals {
  hr: number
  sys: number
  dia: number
  map: number
  spo2: number
  stMm: number
}

export function vitalsAt(phase: SimulationPhase, prog: number): Vitals {
  const isch = ischemiaLevel(phase, prog)
  const hr = Math.round(72 + 10 * isch)
  const sys = Math.round(126 - 14 * isch)
  const dia = Math.round(74 - 6 * isch)
  return {
    hr,
    sys,
    dia,
    map: Math.round(dia + (sys - dia) / 3),
    spo2: 98,
    stMm: Math.round(isch * 2.4 * 10) / 10,
  }
}

/** Shared cardiac clock so the monitors' heart motion and the ECG/pressure strip stay in sync. */
export interface CardiacClock {
  phi: number
  beats: number
  last: number | null
  hr: number
}

export const createCardiacClock = (): CardiacClock => ({
  phi: 0,
  beats: 0,
  last: null,
  hr: 72,
})

/** Advance once per animation frame; repeated calls with the same timestamp are ignored. */
export function advanceClock(c: CardiacClock, nowMs: number) {
  if (c.last === null) {
    c.last = nowMs
    return
  }
  if (nowMs <= c.last) return
  const dt = Math.min(0.1, (nowMs - c.last) / 1000)
  c.last = nowMs
  c.phi += (dt * c.hr) / 60
  while (c.phi >= 1) {
    c.phi -= 1
    c.beats++
  }
}

// ─── Unified procedure timeline (scrubber) & teaching steps ─────────────────
/** Console timeline 0..1 split across the four simulation phases. */
export const CONSOLE_TIMELINE: {
  phase: SimulationPhase
  from: number
  to: number
}[] = [
  { phase: 'pre', from: 0, to: 0.18 },
  { phase: 'wire', from: 0.18, to: 0.4 },
  { phase: 'balloon', from: 0.4, to: 0.86 },
  { phase: 'post', from: 0.86, to: 1 },
]

/** Seconds for a full 0→1 playback on the console. */
export const CONSOLE_PLAYBACK_S = 34

export function timelineToState(t: number): {
  phase: SimulationPhase
  progress: number
} {
  const tt = clamp(t, 0, 1)
  for (const seg of CONSOLE_TIMELINE) {
    if (tt < seg.to || seg.phase === 'post') {
      const progress = clamp((tt - seg.from) / (seg.to - seg.from), 0, 1)
      return { phase: seg.phase, progress }
    }
  }
  return { phase: 'post', progress: 1 }
}

export function stateToTimeline(phase: SimulationPhase, progress: number): number {
  const seg = CONSOLE_TIMELINE.find(s => s.phase === phase)!
  if (phase === 'post') return seg.from + (seg.to - seg.from) * clamp(progress, 0, 1)
  return seg.from + (seg.to - seg.from) * clamp(progress, 0, 0.999)
}

export interface PciTeachingStep {
  id: string
  label: string
  /** position on the console timeline */
  t: number
  clinical: string
  patient: string
}

const at = (phase: SimulationPhase, progress: number) => stateToTimeline(phase, progress)

/** Step-by-step script a cardiologist can walk a patient or trainee through. */
export function buildPciSteps(lesion: VirtualCathLesion | null): PciTeachingStep[] {
  const system = lesion ? systemOfSegment(lesion.segmentNumber) : 'left'
  const artery = system === 'right' ? 'right coronary artery' : 'left coronary artery'
  const seg = lesion?.segmentName ?? 'target segment'
  const pre = lesion?.preStenosisPct ?? 0
  const intro: PciTeachingStep = {
    id: 'angio',
    label: 'Angiogram',
    t: at('pre', 0.5),
    clinical: lesion
      ? `Guide catheter engaged in the ${system === 'right' ? 'RCA' : 'left main'} ostium. Cine angiography shows a ${pre}% stenosis in the ${seg} with TIMI ${lesion.preTimiFlow} flow${lesion.calcification === 'Severe' || lesion.calcification === 'Moderate' ? ` and ${lesion.calcification.toLowerCase()} calcification` : ''}${lesion.thrombus ? ', with thrombus' : ''}.`
      : 'Guide catheter engaged; diagnostic cine angiography.',
    patient: lesion
      ? `A thin tube sits at the opening of your ${artery}. When dye is injected, the arteries turn dark on the X-ray. See how the ${seg} suddenly becomes thin — that is the blockage (about ${pre}% narrowed) that limits blood flow to your heart muscle.`
      : 'Dye is injected so your heart arteries show up on the X-ray screen.',
  }
  if (!lesion || !lesion.treated) {
    return [
      intro,
      {
        id: 'final',
        label: 'Plan',
        t: at('post', 1),
        clinical: 'No intervention on this lesion — medical therapy / further evaluation.',
        patient: 'This narrowing does not need a stent today; it will be treated with medicines and followed up.',
      },
    ]
  }
  const implant = hasImplant(lesion)
  const atm = lesion.deploymentPressureAtm || 14
  const device = implant
    ? `${lesion.stentDiameterMm.toFixed(1)} × ${lesion.stentLengthMm} mm ${lesion.stentType}`
    : `${lesion.stentDiameterMm.toFixed(1)} × ${lesion.stentLengthMm} mm ${lesion.stentType === 'DCB' ? 'drug-coated balloon' : 'balloon'}`
  return [
    intro,
    {
      id: 'wire-to',
      label: 'Wire to lesion',
      t: at('wire', 0.34),
      clinical: `0.014″ workhorse guidewire advanced through the guide into the ${lesion.vessel}, steered up to the proximal edge of the ${seg} lesion.`,
      patient:
        'A guidewire thinner than a hair is passed through the tube into the artery and gently steered up to the blockage. You will not feel it inside the artery.',
    },
    {
      id: 'wire-cross',
      label: 'Cross lesion',
      t: at('wire', 1),
      clinical: `Lesion crossed; wire tip parked in the distal ${lesion.vessel} for support. Small contrast puffs confirm intraluminal position.`,
      patient:
        'The wire is pushed through the narrowing and parked far beyond it. It now acts as a rail to carry the balloon and stent to the right place.',
    },
    {
      id: 'position',
      label: implant ? 'Position stent' : 'Position balloon',
      t: at('balloon', 0.17),
      clinical: `${device} advanced over the wire; the two radiopaque markers are aligned to straddle the lesion.`,
      patient: implant
        ? 'The stent — a tiny metal mesh tube folded tightly on a balloon — slides along the wire. The two dark dots mark its two ends; we line them up on either side of the blockage.'
        : 'A small balloon slides along the wire. The two dark dots mark its ends; we line them up across the blockage.',
    },
    {
      id: 'inflate',
      label: 'Inflate',
      t: at('balloon', 0.42),
      clinical: `Inflation in progress — note the balloon "waist" at the stenosis, which resolves as pressure rises. Transient ST elevation and angina expected during occlusion.`,
      patient:
        'The balloon is filled with dye and inflated. The pinched "waist" you see is the blockage being pushed open. You may feel brief chest discomfort — that is expected and settles once the balloon is let down.',
    },
    {
      id: 'deploy',
      label: implant ? 'Deploy stent' : 'Full expansion',
      t: at('balloon', 0.66),
      clinical: implant
        ? `Stent deployed at ${atm} atm; balloon fully expanded with no residual waist.`
        : `Balloon at ${atm} atm, fully expanded${lesion.stentType === 'DCB' ? '; drug delivered to the vessel wall during the inflation dwell' : ''}.`,
      patient: implant
        ? 'At full pressure the stent springs open and presses the plaque against the artery wall. The stent stays there permanently to keep the artery open.'
        : 'At full pressure the narrowing is stretched open.',
    },
    {
      id: 'check',
      label: 'Deflate & check',
      t: at('balloon', 0.92),
      clinical: 'Balloon deflated and withdrawn; check injection to assess result, dissection and distal flow.',
      patient: 'The balloon is deflated and taken out. More dye is injected to check how the artery looks now.',
    },
    {
      id: 'final',
      label: 'Flow restored',
      t: at('post', 1),
      clinical: `Final angiography: ${lesion.postStenosisPct}% residual stenosis, TIMI ${lesion.postTimiFlow} flow${implant ? ', stent well apposed' : ''}. Wire removed.`,
      patient: `Compare with the first picture: the artery is now wide open and dye reaches all the way to the end quickly — normal blood flow to your heart muscle has been restored.`,
    },
  ]
}
