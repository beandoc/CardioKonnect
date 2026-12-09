/**
 * heartTerritory.ts
 *
 * Maps points on the epicardial surface of the shared coronary model
 * (lib/coronaryAnatomy.ts) to AHA 17-segment LV territories, so that the 3D
 * heart, the bullseye and the ECG-lead cards all use one definition.
 *
 * Frame: the LV long axis runs from the centre of the atrioventricular (AV)
 * groove ring to the apex. Each surface point gets
 *   level t   0 at the AV groove, 1 at the apex (t < 0 = atria)
 *   circ  c   bullseye angle in degrees (0 = anterior, 60 = anteroseptal,
 *             120 = inferoseptal, 180 = inferior, 240 = inferolateral,
 *             300 = anterolateral), continuous across the LV free wall
 *   sept  s   0 on the LV free wall; 0..1 across the septal insertion band on
 *             the RV side of the interventricular grooves; > 1 = RV free wall
 *
 * The septum itself is inside the heart: on the epicardial surface the septal
 * segments are drawn as a band along the anterior (LAD) and posterior (PDA)
 * interventricular grooves. Illustrative only.
 */

import { CORONARY_TREE_SPECS, HEART_CENTER, HEART_RADII } from '@/lib/coronaryAnatomy'
import type { SimulationPhase, VirtualCathLesion, VirtualCathReport } from '@/lib/cathlabSimulator'
import { lesionDynamicAt } from '@/lib/fluoroScene'

export type V3 = [number, number, number]

export const SEGMENT_NAMES = [
  'basal anterior',
  'basal anteroseptal',
  'basal inferoseptal',
  'basal inferior',
  'basal inferolateral',
  'basal anterolateral',
  'mid anterior',
  'mid anteroseptal',
  'mid inferoseptal',
  'mid inferior',
  'mid inferolateral',
  'mid anterolateral',
  'apical anterior',
  'apical septal',
  'apical inferior',
  'apical lateral',
  'apex',
]

/** Region ids beyond the 17 LV segments. */
export const REGION_ATRIUM = 0
export const REGION_RV = 18
export const REGION_COUNT = 19

/** Level boundaries (fraction of AV-groove-to-apex distance). */
export const LEVEL_BASAL_END = 0.34
export const LEVEL_MID_END = 0.64
export const LEVEL_APEX_CAP = 0.9
/** Physical width (degrees around the long axis) of the septal band on the RV side of each groove. */
export const SEPTAL_BAND_DEG = 30

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
const len = (a: V3) => Math.hypot(a[0], a[1], a[2])
const norm = (a: V3): V3 => {
  const l = len(a) || 1
  return [a[0] / l, a[1] / l, a[2] / l]
}
const clamp = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x)
/** Wraps degrees into [0, 360). */
export const wrap360 = (d: number) => ((d % 360) + 360) % 360
/** Wraps degrees into (-180, 180]. */
const wrap180 = (d: number) => {
  const w = wrap360(d)
  return w > 180 ? w - 360 : w
}

/** Catmull-Rom sampling of a centerline (matches THREE.CatmullRomCurve3 closely enough for territory work). */
export function sampleCenterline(points: V3[], n = 24): V3[] {
  if (points.length < 2) return points.slice()
  const out: V3[] = []
  const segs = points.length - 1
  for (let i = 0; i <= n; i++) {
    const u = (i / n) * segs
    const k = Math.min(segs - 1, Math.floor(u))
    const f = u - k
    const p0 = points[Math.max(0, k - 1)]
    const p1 = points[k]
    const p2 = points[k + 1]
    const p3 = points[Math.min(points.length - 1, k + 2)]
    const f2 = f * f
    const f3 = f2 * f
    out.push([0, 1, 2].map(j => 0.5 * (2 * p1[j] + (-p0[j] + p2[j]) * f + (2 * p0[j] - 5 * p1[j] + 4 * p2[j] - p3[j]) * f2 + (-p0[j] + 3 * p1[j] - 3 * p2[j] + p3[j]) * f3)) as V3)
  }
  return out
}

const specPoints = (seg: number): V3[] => (CORONARY_TREE_SPECS.find(s => s.segmentNumber === seg)?.points ?? []) as V3[]

export interface HeartFrame {
  base: V3
  apex: V3
  axis: V3
  /** unit vector toward the anterior wall (0 deg) */
  e1: V3
  /** unit vector toward the patient's left / lateral wall (90 deg) */
  e2: V3
  axisLength: number
  /** AV-groove ring as (angle deg, height) sorted by angle */
  ring: { phi: number; h: number }[]
  /** groove angle (deg) as a function of level, sampled at GROOVE_SAMPLES levels from t = 0..1 */
  ladGroove: number[]
  pdaGroove: number[]
}

const GROOVE_SAMPLES = 33

function buildFrame(): HeartFrame {
  // AV groove ring: LM bifurcation → LCx (11, 13) → crux → RCA (3, 2, 1 reversed) → aortic root
  const left = [...sampleCenterline(specPoints(11), 10), ...sampleCenterline(specPoints(13), 10).slice(1)]
  const right = [...sampleCenterline(specPoints(1), 10), ...sampleCenterline(specPoints(2), 10).slice(1), ...sampleCenterline(specPoints(3), 10).slice(1)].reverse()
  const ringPts: V3[] = [...left, ...right, specPoints(5)[0] ?? [-0.15, 2.05, 0.25]]

  const base: V3 = [0, 0, 0]
  for (const p of ringPts) for (let j = 0; j < 3; j++) base[j] += p[j] / ringPts.length

  const ladEnd = specPoints(8).at(-1) ?? [-0.28, -2.18, 0.42]
  const pdaEnd = specPoints(4).at(-1) ?? [-0.16, -2.08, -0.28]
  const apex: V3 = [(ladEnd[0] + pdaEnd[0]) / 2, (ladEnd[1] + pdaEnd[1]) / 2 - 0.06, (ladEnd[2] + pdaEnd[2]) / 2]

  const axis = norm(sub(apex, base))
  const z: V3 = [0, 0, 1]
  const e1 = norm(sub(z, [axis[0] * axis[2], axis[1] * axis[2], axis[2] * axis[2]]))
  const e2 = norm(cross(e1, axis))
  const axisLength = len(sub(apex, base))

  const polar = (p: V3) => {
    const d = sub(p, base)
    return { h: dot(d, axis), phi: (Math.atan2(dot(d, e2), dot(d, e1)) * 180) / Math.PI }
  }

  const ring = ringPts.map(polar).sort((a, b) => a.phi - b.phi)

  const frame: HeartFrame = { base, apex, axis, e1, e2, axisLength, ring, ladGroove: [], pdaGroove: [] }

  const grooveFn = (pts: V3[]) => {
    const samples = pts.map(p => {
      const pp = polar(p)
      return { t: levelFromPolar(frame, pp.phi, pp.h), phi: pp.phi }
    })
    // unwrap angles along the vessel
    for (let i = 1; i < samples.length; i++) {
      samples[i].phi = samples[i - 1].phi + wrap180(samples[i].phi - samples[i - 1].phi)
    }
    samples.sort((a, b) => a.t - b.t)
    const out: number[] = []
    for (let k = 0; k < GROOVE_SAMPLES; k++) {
      const t = k / (GROOVE_SAMPLES - 1)
      let phi = samples[0].phi
      if (t >= samples[samples.length - 1].t) phi = samples[samples.length - 1].phi
      else {
        for (let i = 1; i < samples.length; i++) {
          if (samples[i].t >= t) {
            const a = samples[i - 1]
            const b = samples[i]
            const f = b.t === a.t ? 0 : clamp((t - a.t) / (b.t - a.t), 0, 1)
            phi = a.phi + (b.phi - a.phi) * f
            break
          }
        }
      }
      out.push(phi)
    }
    return out
  }

  frame.ladGroove = grooveFn([...sampleCenterline(specPoints(6), 12), ...sampleCenterline(specPoints(7), 12), ...sampleCenterline(specPoints(8), 12)])
  frame.pdaGroove = grooveFn(sampleCenterline(specPoints(4), 24))
  return frame
}

function ringHeight(frame: HeartFrame, phi: number): number {
  const r = frame.ring
  const n = r.length
  for (let i = 0; i < n; i++) {
    const a = r[i]
    const b = r[(i + 1) % n]
    const pa = a.phi
    let pb = b.phi
    if (i === n - 1) pb += 360
    let p = phi
    if (p < pa) p += 360
    if (p >= pa && p <= pb) {
      const f = pb === pa ? 0 : (p - pa) / (pb - pa)
      return a.h + (b.h - a.h) * f
    }
  }
  return r[0].h
}

function levelFromPolar(frame: HeartFrame, phi: number, h: number): number {
  const hr = ringHeight(frame, phi)
  return (h - hr) / Math.max(0.2, frame.axisLength - hr)
}

function grooveAt(samples: number[], t: number): number {
  const u = clamp(t, 0, 1) * (samples.length - 1)
  const k = Math.min(samples.length - 2, Math.floor(u))
  return samples[k] + (samples[k + 1] - samples[k]) * (u - k)
}

let cachedFrame: HeartFrame | null = null
export function getHeartFrame(): HeartFrame {
  if (!cachedFrame) cachedFrame = buildFrame()
  return cachedFrame
}

export interface SurfaceCoords {
  /** 0 at the AV groove, 1 at the apex, negative over the atria */
  t: number
  /** continuous bullseye angle (deg); see module doc */
  c: number
  /** 0 on the LV free wall, 0..1 across the septal band, > 1 on the RV free wall */
  sept: number
  /** physical angle around the long axis (deg, 0 = anterior, 90 = lateral) */
  phi: number
  /** angular distance (deg) to the nearest interventricular groove */
  grooveDeg: number
}

/** Territory coordinates of a world-space point on (or near) the heart surface. */
export function surfaceCoords(p: V3, frame = getHeartFrame()): SurfaceCoords {
  const d = sub(p, frame.base)
  const h = dot(d, frame.axis)
  const phi = (Math.atan2(dot(d, frame.e2), dot(d, frame.e1)) * 180) / Math.PI
  const t = levelFromPolar(frame, phi, h)

  const lad = grooveAt(frame.ladGroove, t)
  const pda = grooveAt(frame.pdaGroove, t)
  const a = wrap360(phi - lad) // 0 at LAD, increasing toward the lateral wall
  const L = wrap360(pda - lad) // LV free-wall arc
  let c: number
  let sept: number
  let grooveDeg: number
  if (a <= L) {
    const f = a / Math.max(1, L)
    c = 30 - 240 * f
    sept = 0
    grooveDeg = Math.min(a, L - a)
  } else {
    const dLad = 360 - a
    const dPda = a - L
    if (dLad <= dPda) {
      sept = dLad / SEPTAL_BAND_DEG
      c = 30 + 60 * sept
      grooveDeg = dLad
    } else {
      sept = dPda / SEPTAL_BAND_DEG
      c = -210 - 60 * sept
      grooveDeg = dPda
    }
  }
  return { t, c, sept, phi, grooveDeg }
}

/** Region id for territory coordinates: 0 atrium, 1..17 AHA segment, 18 RV free wall. */
export function segmentFromCoords(t: number, c: number, sept: number): number {
  if (t < 0) return REGION_ATRIUM
  if (t >= LEVEL_APEX_CAP) return 17
  if (sept > 1) return REGION_RV
  const cc = wrap360(c)
  if (t < LEVEL_MID_END) {
    const idx = Math.floor(wrap360(cc + 30) / 60) % 6
    return (t < LEVEL_BASAL_END ? 1 : 7) + idx
  }
  return 13 + (Math.floor(wrap360(cc + 45) / 90) % 4)
}

export const segmentAtPoint = (p: V3, frame = getHeartFrame()) => {
  const s = surfaceCoords(p, frame)
  return segmentFromCoords(s.t, s.c, s.sept)
}

// ─── Heart surface shape ─────────────────────────────────────────────────────

export interface HeartSurfaceSample {
  position: V3
  coords: SurfaceCoords
  /** 0..1 epicardial fat in the AV / interventricular grooves */
  fat: number
}

/**
 * The epicardial surface is star-shaped about HEART_CENTER: a point is
 * centre + radii * dir * f(dir). f tapers the apex, steps in the atria at the
 * AV groove and sinks the grooves the coronary arteries run in.
 */
export function heartSurfaceAt(dir: V3, frame = getHeartFrame()): HeartSurfaceSample {
  const C = HEART_CENTER
  const R = HEART_RADII
  const u = norm(dir)
  const p0: V3 = [C[0] + R[0] * u[0], C[1] + R[1] * u[1], C[2] + R[2] * u[2]]
  const sc = surfaceCoords(p0, frame)
  const { t, grooveDeg } = sc

  let f = 1
  // atria sit inside the ventricular mass above the AV groove
  const atrial = 1 - smooth(-0.22, 0.02, t)
  f *= 1 - 0.14 * atrial
  // conical apex: pull the sides in while the tip stays put
  const apexPull = Math.sin(Math.PI * clamp((t - 0.28) / 0.8, 0, 1))
  f *= 1 - 0.15 * apexPull * smooth(0.25, 0.7, t)
  // gentle RV bulge
  if (sc.sept > 1) f *= 1 + 0.035 * Math.sin(Math.PI * clamp((sc.sept - 1) / 4, 0, 1)) * smooth(0.0, 0.25, t) * (1 - smooth(0.75, 1, t))
  // AV groove and interventricular grooves
  const avGroove = Math.exp(-((t / 0.055) ** 2))
  const ivGroove = t > -0.05 ? Math.exp(-((grooveDeg / 7) ** 2)) * (1 - smooth(0.82, 1, t)) : 0
  f -= 0.045 * avGroove + 0.03 * ivGroove
  // subtle organic irregularity
  f += 0.008 * Math.sin(u[0] * 7.1 + u[1] * 3.3) * Math.sin(u[2] * 5.7 - u[1] * 2.1)

  const position: V3 = [C[0] + R[0] * u[0] * f, C[1] + R[1] * u[1] * f, C[2] + R[2] * u[2] * f]
  const fat = clamp(Math.max(Math.exp(-((t / 0.09) ** 2)), t > -0.05 ? Math.exp(-((grooveDeg / 11) ** 2)) * (1 - smooth(0.55, 0.9, t)) : 0), 0, 1)
  return { position, coords: sc, fat }
}

/** Projects a point radially (about HEART_CENTER) onto the heart surface, lifted by `lift` along the outward direction. */
export function projectOntoHeart(p: V3, lift: number, frame = getHeartFrame()): V3 {
  const C = HEART_CENTER
  const R = HEART_RADII
  const n: V3 = [(p[0] - C[0]) / R[0], (p[1] - C[1]) / R[1], (p[2] - C[2]) / R[2]]
  const s = heartSurfaceAt(n, frame).position
  const out = norm(sub(s, C))
  return [s[0] + out[0] * lift, s[1] + out[1] * lift, s[2] + out[2] * lift]
}

function smooth(a: number, b: number, x: number) {
  const k = clamp((x - a) / (b - a), 0, 1)
  return k * k * (3 - 2 * k)
}

// ─── Lesion → territory ──────────────────────────────────────────────────────

const LAD_WALLS = [1, 2, 7, 8, 13, 14, 17]
const LCX_WALLS = [5, 6, 11, 12, 16]
const RCA_WALLS = [3, 4, 9, 10, 15]
export const DEFAULT_TERRITORY: Record<'LAD' | 'LCx' | 'RCA', number[]> = { LAD: LAD_WALLS, LCx: LCX_WALLS, RCA: RCA_WALLS }

/** LV segments that a lesion could subtend (illustrative; depends on anatomy and dominance). */
export function possibleWallSegments(lesion: VirtualCathLesion, dominance: VirtualCathReport['dominance']): Set<number> {
  if (lesion.vessel === 'LM') return new Set([...LAD_WALLS, ...LCX_WALLS])
  if (lesion.vessel === 'LAD') {
    if (lesion.segmentNumber === 8) return new Set([13, 14, 17])
    if (lesion.segmentNumber === 9 || lesion.segmentNumber === 10) return new Set([1, 6, 7, 12, 13, 16])
    return new Set(LAD_WALLS)
  }
  if (lesion.vessel === 'LCx') {
    const walls = new Set(LCX_WALLS)
    if (dominance === 'Left' && [11, 13, 15].includes(lesion.segmentNumber)) {
      ;[4, 10, 15].forEach(n => walls.add(n))
    }
    return walls
  }
  if (lesion.segmentNumber === 4 || lesion.segmentNumber === 16) return new Set([4, 10, 15])
  return dominance === 'Right' ? new Set(RCA_WALLS) : new Set([3, 9])
}

/** Proximal RCA lesions sit before the RV branches and can put the RV free wall at risk. */
export const possibleRvInvolvement = (lesion: VirtualCathLesion) => lesion.vessel === 'RCA' && lesion.segmentNumber === 1

// ─── Region states through the procedure ─────────────────────────────────────

export const STATE_NONE = 0
/** supplied by a diseased vessel but the lesion is not flow-limiting */
export const STATE_SUPPLIED = 1
/** flow restored by PCI (needs a recorded post-PCI result) */
export const STATE_REPERFUSED = 2
/** ischemic area at risk */
export const STATE_AT_RISK = 3

export type TerritoryVessel = 'LM' | 'LAD' | 'LCx' | 'RCA'

export interface RegionStates {
  /** length REGION_COUNT: STATE_* per region (0 atria, 1..17 LV segments, 18 RV free wall) */
  state: number[]
  vessel: (TerritoryVessel | null)[]
}

const isFlowLimiting = (stenosisPct: number, timi: number) => stenosisPct >= 70 || timi <= 2

/**
 * Territory state for every region at a point in the procedure. A region only
 * turns "reperfused" when the lesion's own dynamics (recorded post-PCI values)
 * are no longer flow-limiting; unrecorded results stay at risk.
 */
export function computeRegionStates(
  lesions: VirtualCathLesion[],
  dominance: VirtualCathReport['dominance'],
  phase: SimulationPhase,
  progress: number,
  targetLesionId: string | null
): RegionStates {
  const state = new Array<number>(REGION_COUNT).fill(STATE_NONE)
  const vessel = new Array<TerritoryVessel | null>(REGION_COUNT).fill(null)
  for (const l of lesions) {
    const dyn = lesionDynamicAt(l, phase, progress, l.id === targetLesionId)
    const pre = isFlowLimiting(l.preStenosisPct, l.preTimiFlow)
    const now = isFlowLimiting(dyn.stenosis, dyn.timi)
    const s = pre ? (now ? STATE_AT_RISK : STATE_REPERFUSED) : STATE_SUPPLIED
    const regions = Array.from(possibleWallSegments(l, dominance))
    if (possibleRvInvolvement(l)) regions.push(REGION_RV)
    for (const r of regions) {
      if (s > state[r]) {
        state[r] = s
        vessel[r] = l.vessel
      }
    }
  }
  return { state, vessel }
}
