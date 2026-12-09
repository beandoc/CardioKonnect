'use client'

/**
 * Teaching 2D echocardiography: apical 4-, 2- and 3-chamber views and the
 * mid-ventricular short axis, drawn as B-mode ultrasound (sector fan, speckle,
 * depth gain, warm grey map). The LV walls move with the regional wall motion
 * grades of the simulated case, so the hypokinetic / akinetic territory and its
 * recovery after PCI are seen where an echocardiographer would look for them.
 * The endocardial trace is coloured by grade.
 */

import React, { useEffect, useRef } from 'react'
import { contraction, ecgValue } from '@/lib/fluoroScene'
import {
  APICAL_WALLS,
  GRADE_COLOR,
  GRADE_LABEL,
  PSAX_MID,
  apicalContour,
  kinesisOf,
  psaxRadiusFactor,
  type ApicalView,
  type ContourPoint,
  type LvShape,
} from '@/lib/echoModel'

export type EchoViewId = ApicalView | 'PSAX'

const VIEWS: { id: EchoViewId; title: string; sub: string }[] = [
  { id: 'A4C', title: 'A4C', sub: 'Apical 4-chamber' },
  { id: 'A2C', title: 'A2C', sub: 'Apical 2-chamber' },
  { id: 'A3C', title: 'A3C', sub: 'Apical long axis' },
  { id: 'PSAX', title: 'PSAX', sub: 'Short axis · papillary' },
]

const SHAPES: Record<ApicalView, LvShape> = {
  A4C: { cx: 0.585, yBase: 0.63, length: 0.45, halfWidth: 0.125 },
  A2C: { cx: 0.5, yBase: 0.63, length: 0.46, halfWidth: 0.135 },
  A3C: { cx: 0.48, yBase: 0.62, length: 0.45, halfWidth: 0.13 },
}
const N = 36
const PROBE: P = [0.5, 0.035]
const FAN_R = 0.94
const FAN_HALF = (43 * Math.PI) / 180
const HR = 72
const PSAX_C: P = [0.5, 0.47]
const PSAX_R = 0.155

type P = [number, number]

const SHORT_WALL: Record<string, string> = {
  Septum: 'SEPT',
  Lateral: 'LAT',
  Inferior: 'INF',
  Anterior: 'ANT',
  Inferolateral: 'INF-LAT',
  Anteroseptal: 'ANT-SEPT',
}

const sstep = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const grey = (v: number) => {
  const c = Math.round(Math.min(1, Math.max(0, v)) * 255)
  return `rgb(${c},${c},${c})`
}
const lerpAng = (a: number, b: number, t: number) => {
  const d = ((((b - a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI)) - Math.PI
  return a + d * t
}

/** Mitral / tricuspid opening (0..1): E wave, diastasis, A wave. */
function avValveOpen(p: number) {
  if (p < 0.5 || p > 0.995) return 0
  const e = sstep(0.5, 0.56, p) * (1 - sstep(0.66, 0.74, p))
  const mid = 0.38 * sstep(0.66, 0.74, p) * (1 - sstep(0.8, 0.84, p))
  const a = 0.85 * sstep(0.84, 0.89, p) * (1 - sstep(0.95, 0.995, p))
  return Math.max(e, mid, a)
}
const aorticOpen = (p: number) => sstep(0.08, 0.12, p) * (1 - sstep(0.38, 0.43, p))

// ─── speckle textures ───────────────────────────────────────────────────────
let speckleCache: HTMLCanvasElement[] | null = null
function speckles(): HTMLCanvasElement[] {
  if (speckleCache) return speckleCache
  speckleCache = [0, 1].map(() => {
    const lo = document.createElement('canvas')
    lo.width = 80
    lo.height = 130
    const g = lo.getContext('2d')!
    const img = g.createImageData(lo.width, lo.height)
    for (let i = 0; i < img.data.length; i += 4) {
      // Rayleigh-distributed envelope, laterally elongated when stretched below
      const v = Math.min(1, Math.sqrt(-2 * Math.log(Math.random() + 1e-6)) * 0.44)
      const b = Math.round(v * 255)
      img.data[i] = b
      img.data[i + 1] = b
      img.data[i + 2] = b
      img.data[i + 3] = 255
    }
    g.putImageData(img, 0, 0)
    const out = document.createElement('canvas')
    out.width = 240
    out.height = 240
    const o = out.getContext('2d')!
    o.imageSmoothingEnabled = true
    o.imageSmoothingQuality = 'high'
    o.drawImage(lo, 0, 0, 240, 240)
    return out
  })
  return speckleCache
}

// ─── geometry helpers ───────────────────────────────────────────────────────
function normals(pts: P[], closed: boolean, center: P): P[] {
  const n = pts.length
  return pts.map((p, i) => {
    const a = pts[closed ? (i - 1 + n) % n : Math.max(0, i - 1)]
    const b = pts[closed ? (i + 1) % n : Math.min(n - 1, i + 1)]
    let nx = b[1] - a[1]
    let ny = -(b[0] - a[0])
    const l = Math.hypot(nx, ny) || 1
    nx /= l
    ny /= l
    if ((p[0] - center[0]) * nx + (p[1] - center[1]) * ny < 0) {
      nx = -nx
      ny = -ny
    }
    return [nx, ny]
  })
}
const offsetPts = (pts: P[], nr: P[], d: number | ((i: number) => number)): P[] =>
  pts.map((p, i) => {
    const k = typeof d === 'number' ? d : d(i)
    return [p[0] + nr[i][0] * k, p[1] + nr[i][1] * k]
  })

function tracePath(ctx: CanvasRenderingContext2D, pts: P[], close = false) {
  ctx.beginPath()
  ctx.moveTo(pts[0][0], pts[0][1])
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1])
  if (close) ctx.closePath()
}
function fillBand(ctx: CanvasRenderingContext2D, inner: P[], outer: P[], v: number) {
  ctx.beginPath()
  ctx.moveTo(inner[0][0], inner[0][1])
  for (let i = 1; i < inner.length; i++) ctx.lineTo(inner[i][0], inner[i][1])
  for (let i = outer.length - 1; i >= 0; i--) ctx.lineTo(outer[i][0], outer[i][1])
  ctx.closePath()
  ctx.fillStyle = grey(v)
  ctx.fill()
}
function strokeLine(ctx: CanvasRenderingContext2D, pts: P[], w: number, v: number, close = false) {
  if (pts.length < 2) return
  tracePath(ctx, pts, close)
  ctx.lineWidth = w
  ctx.strokeStyle = grey(v)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.stroke()
}
function leaflet(ctx: CanvasRenderingContext2D, hinge: P, theta: number, len: number, v: number, w: number, curl: number) {
  const tip: P = [hinge[0] + Math.cos(theta) * len, hinge[1] + Math.sin(theta) * len]
  const mid: P = [(hinge[0] + tip[0]) / 2 - Math.sin(theta) * len * curl, (hinge[1] + tip[1]) / 2 + Math.cos(theta) * len * curl]
  ctx.beginPath()
  ctx.moveTo(hinge[0], hinge[1])
  ctx.quadraticCurveTo(mid[0], mid[1], tip[0], tip[1])
  ctx.lineWidth = w
  ctx.strokeStyle = grey(v)
  ctx.lineCap = 'round'
  ctx.stroke()
}
/** Two-leaflet valve between hinges a and b; open angles point downstream. */
function valve(ctx: CanvasRenderingContext2D, a: P, b: P, open: number, openA: number, openB: number, bias: number, lenA = 1.15, lenB = 0.9) {
  const half = Math.hypot(b[0] - a[0], b[1] - a[1]) / 2
  const ab = Math.atan2(b[1] - a[1], b[0] - a[0])
  leaflet(ctx, a, lerpAng(ab - bias, openA, open), half * lenA, 0.86, 0.0075, 0.1)
  leaflet(ctx, b, lerpAng(ab + Math.PI + bias, openB, open), half * lenB, 0.82, 0.007, -0.1)
}
/** Oval atrial wall hanging below an annulus (screen down = away from the apex), open at the valve. */
function atrium(ctx: CanvasRenderingContext2D, a: P, b: P, depth: number, v: number, w: number, bulge = 0.62) {
  const span = Math.hypot(b[0] - a[0], b[1] - a[1])
  const rx = Math.max(span * (0.5 + bulge * 0.12), 0.05)
  const ry = depth * 0.52
  const mx = (a[0] + b[0]) / 2
  const cy = (a[1] + b[1]) / 2 + ry * 0.9
  // angle on the ellipse closest to each hinge
  const angOf = (q: P) => Math.atan2((q[1] - cy) / ry, (q[0] - mx) / rx)
  const a0 = angOf(b)
  let a1 = angOf(a)
  if (a1 < a0) a1 += Math.PI * 2
  ctx.beginPath()
  ctx.moveTo(b[0], b[1])
  ctx.ellipse(mx, cy, rx, ry, 0, a0 + 0.12, a1 - 0.12)
  ctx.lineTo(a[0], a[1])
  ctx.lineWidth = w
  ctx.strokeStyle = grey(v)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  ctx.stroke()
}
function nearField(ctx: CanvasRenderingContext2D, seed: number) {
  // chest wall / pericardial fat reverberation close to the transducer
  for (let i = 0; i < 4; i++) {
    const r = 0.03 + i * 0.022 + 0.004 * Math.sin(seed + i)
    ctx.beginPath()
    ctx.arc(PROBE[0], PROBE[1], r, Math.PI / 2 - FAN_HALF, Math.PI / 2 + FAN_HALF)
    ctx.lineWidth = 0.012 - i * 0.002
    ctx.strokeStyle = grey(0.5 - i * 0.09)
    ctx.stroke()
  }
}

interface ViewGeom {
  /** endocardial contour (for the trace and hover hit-testing) */
  endo: ContourPoint[]
  normal: P[]
  closed: boolean
  ghost: P[]
  chambers: { text: string; at: P }[]
  /** groups of segments for the wall-motion callouts */
  walls: { segs: number[]; name: string; side: 'left' | 'right' | 'ring' }[]
}

// ─── apical views ───────────────────────────────────────────────────────────
function lvGeometry(id: ApicalView, kin: number[], c: number) {
  const s = SHAPES[id]
  const endo = apicalContour(id, kin, c, N, s)
  const pts = endo.map(q => [q.x, q.y] as P)
  const nr = normals(pts, false, [s.cx, s.yBase - s.length * 0.5])
  const epi = offsetPts(pts, nr, i => {
    const f = i <= N ? i / N : (2 * N - i) / N
    return (0.031 - 0.009 * f) * (1 + 0.5 * c * endo[i].k)
  })
  return { s, endo, pts, nr, epi }
}

function drawApical(t: CanvasRenderingContext2D, id: ApicalView, kin: number[], c: number, p: number): ViewGeom {
  const { s, endo, pts, nr, epi } = lvGeometry(id, kin, c)
  const ghost = lvGeometry(id, kin, 0).pts
  const chambers: ViewGeom['chambers'] = [{ text: 'LV', at: [s.cx, s.yBase - s.length * 0.42] }]
  nearField(t, id.length)

  // myocardium + epicardial interface + pericardium
  fillBand(t, pts, epi, 0.44)
  strokeLine(t, epi, 0.006, 0.62)
  const periFrom = id === 'A4C' ? Math.round(N * 0.72) : 0
  strokeLine(t, offsetPts(epi, nr, 0.017).slice(periFrom), 0.012, 0.97)

  const left = pts[0]
  const right = pts[2 * N]
  const baseY = (left[1] + right[1]) / 2
  const mOpen = avValveOpen(p)
  const up = -Math.PI / 2

  if (id === 'A4C') {
    // RV: septal side is the LV epicardium along the septum
    const kRv = kin[18]
    const ia = Math.round(N * 0.72)
    const sep = epi.slice(0, ia + 1) // base → RV apex level
    const sepX = (y: number) => {
      for (let i = 1; i < sep.length; i++) {
        if ((sep[i - 1][1] - y) * (sep[i][1] - y) <= 0) {
          const u = (y - sep[i - 1][1]) / (sep[i][1] - sep[i - 1][1] || 1)
          return sep[i - 1][0] + (sep[i][0] - sep[i - 1][0]) * u
        }
      }
      return sep[0][0]
    }
    const yA = sep[ia][1]
    const yB = sep[0][1] - 0.012 - 0.03 * c * kRv
    const rv: P[] = []
    const M = 24
    for (let j = 0; j <= M; j++) {
      const u = j / M
      const y = yA + (yB - yA) * u
      const w = 0.155 * Math.pow(Math.sin((u * Math.PI) / 2), 0.7) * (1 - 0.24 * c * kRv)
      rv.push([sepX(y) - w, y])
    }
    const rvN = normals(rv, false, [sepX((yA + yB) / 2) - 0.05, (yA + yB) / 2])
    const rvOut = offsetPts(rv, rvN, 0.015)
    fillBand(t, rv.slice(1), rvOut.slice(1), 0.42)
    strokeLine(t, offsetPts(rv, rvN, 0.026).slice(2), 0.011, 0.95)
    // moderator band
    const mb = rv[Math.round(M * 0.38)]
    strokeLine(t, [mb, [sepX(mb[1]) - 0.004, mb[1] + 0.02]], 0.007, 0.5)
    const tSept: P = [sepX(yB), yB]
    const tFree = rv[M]
    valve(t, tFree, tSept, mOpen, up - 0.15, up + 0.15, 0.14, 1.05, 0.95)
    atrium(t, tFree, tSept, 0.21 * (1 + 0.05 * c), 0.5, 0.013, 0.7)
    atrium(t, left, right, 0.235 * (1 + 0.06 * c), 0.52, 0.013)
    valve(t, left, right, mOpen, up + 0.15, up - 0.15, 0.14)
    chambers.push({ text: 'RV', at: [sepX(yA + (yB - yA) * 0.6) - 0.07, yA + (yB - yA) * 0.62] })
    chambers.push({ text: 'RA', at: [(tFree[0] + tSept[0]) / 2, yB + 0.13] })
    chambers.push({ text: 'LA', at: [s.cx, baseY + 0.14] })
  } else if (id === 'A2C') {
    atrium(t, left, right, 0.24 * (1 + 0.06 * c), 0.52, 0.013)
    valve(t, left, right, mOpen, up + 0.15, up - 0.15, 0.14)
    // coronary sinus cross-section in the AV groove
    t.beginPath()
    t.arc(left[0] - 0.035, left[1] + 0.03, 0.014, 0, Math.PI * 2)
    t.lineWidth = 0.006
    t.strokeStyle = grey(0.55)
    t.stroke()
    chambers.push({ text: 'LA', at: [s.cx, baseY + 0.14] })
  } else {
    // A3C: mitral (left) and LVOT / aortic root (right), mitral-aortic continuity at K
    const K: P = [s.cx + 0.02, baseY + 0.006]
    const aOpen = aorticOpen(p)
    const dir = Math.atan2(0.26, 0.11)
    const aortaWall = (a: P, len: number, bulge: number): P[] => {
      const out: P[] = []
      for (let i = 0; i <= 12; i++) {
        const u = i / 12
        const b = bulge * Math.sin(Math.min(1, u * 2.2) * Math.PI) // sinus of Valsalva
        out.push([a[0] + Math.cos(dir) * len * u + b * Math.cos(dir - Math.PI / 2), a[1] + Math.sin(dir) * len * u + b * Math.sin(dir - Math.PI / 2)])
      }
      return out
    }
    strokeLine(t, aortaWall(right, 0.3, -0.016), 0.013, 0.5)
    strokeLine(t, aortaWall(K, 0.32, 0.016), 0.013, 0.54)
    valve(t, K, right, aOpen, dir + 0.05, dir - 0.05, -0.25, 0.95, 0.95)
    atrium(t, left, K, 0.24 * (1 + 0.06 * c), 0.52, 0.013, 0.85)
    valve(t, left, K, mOpen, up + 0.18, up - 0.12, 0.14, 0.85, 1.25)
    chambers.push({ text: 'LA', at: [(left[0] + K[0]) / 2 - 0.02, baseY + 0.15] })
    chambers.push({ text: 'Ao', at: [right[0] + 0.07, baseY + 0.14] })
  }

  const w = APICAL_WALLS[id]
  return {
    endo,
    normal: nr,
    closed: false,
    ghost,
    chambers,
    walls: [
      { segs: [...w.left], name: w.leftName, side: 'left' },
      { segs: [...w.right], name: w.rightName, side: 'right' },
      { segs: [17], name: 'Apex', side: 'ring' },
    ],
  }
}

// ─── parasternal short axis (mid, papillary level) ──────────────────────────
const psaxPos = (deg: number, r: number): P => {
  const a = (deg * Math.PI) / 180
  return [PSAX_C[0] - r * Math.sin(a), PSAX_C[1] - r * Math.cos(a)]
}
function psaxKin(kin: number[], deg: number) {
  const a = ((deg % 360) + 360) % 360
  const i0 = Math.floor(a / 60) % 6
  const t = (a - i0 * 60) / 60
  return kin[PSAX_MID[i0].seg] * (1 - t) + kin[PSAX_MID[(i0 + 1) % 6].seg] * t
}
function psaxRings(kin: number[], c: number) {
  const endo: ContourPoint[] = []
  const epi: P[] = []
  const rEpi: number[] = []
  for (let i = 0; i < 72; i++) {
    const deg = i * 5
    const r = PSAX_R * psaxRadiusFactor(kin, deg, c) * (1 + 0.014 * Math.sin((deg * Math.PI) / 60 + 0.7))
    const k = psaxKin(kin, deg)
    const re = r + 0.05 * (1 + 0.45 * c * k)
    const q = psaxPos(deg, r)
    endo.push({ x: q[0], y: q[1], seg: PSAX_MID[Math.round(deg / 60) % 6].seg, k })
    epi.push(psaxPos(deg, re))
    rEpi.push(re)
  }
  return { endo, epi, rEpi }
}

function drawPsax(t: CanvasRenderingContext2D, kin: number[], c: number): ViewGeom {
  const { endo, epi, rEpi } = psaxRings(kin, c)
  const ghost = psaxRings(kin, 0).endo.map(q => [q.x, q.y] as P)
  const pts = endo.map(q => [q.x, q.y] as P)
  nearField(t, 3)

  // RV crescent over the septum (screen upper-left)
  const kRv = kin[18]
  const rvIn: P[] = []
  const rvOut: P[] = []
  for (let deg = 12; deg <= 168; deg += 4) {
    const u = (deg - 12) / 156
    const re = rEpi[Math.round(deg / 5) % 72]
    const w = 0.088 * Math.pow(Math.sin(u * Math.PI), 0.65) * (1 - 0.2 * c * kRv)
    rvIn.push(psaxPos(deg, re + w))
    rvOut.push(psaxPos(deg, re + w + 0.015))
  }
  fillBand(t, rvIn, rvOut, 0.42)
  strokeLine(
    t,
    rvOut.map(q => [q[0] + (q[0] - PSAX_C[0]) * 0.05, q[1] + (q[1] - PSAX_C[1]) * 0.05] as P),
    0.008,
    0.85
  )

  // LV myocardial ring
  t.beginPath()
  tracePath(t, pts, true)
  t.moveTo(epi[0][0], epi[0][1])
  for (let i = epi.length - 1; i >= 0; i--) t.lineTo(epi[i][0], epi[i][1])
  t.closePath()
  t.fillStyle = grey(0.44)
  t.fill('evenodd')
  strokeLine(t, epi, 0.006, 0.62, true)

  // posterior pericardium: the brightest reflector in the image
  const peri: P[] = []
  for (let deg = 120; deg <= 300; deg += 5) peri.push(psaxPos(deg, rEpi[(deg / 5) % 72] + 0.02))
  strokeLine(t, peri, 0.017, 1)

  // papillary muscles (posteromedial ~8 o'clock, anterolateral ~4 o'clock)
  for (const deg of [128, 235]) {
    const r = PSAX_R * psaxRadiusFactor(kin, deg, c)
    const q = psaxPos(deg, r * 0.72)
    t.beginPath()
    t.ellipse(q[0], q[1], 0.026 * (1 + 0.15 * c), 0.032 * (1 + 0.15 * c), (-deg * Math.PI) / 180, 0, Math.PI * 2)
    t.fillStyle = grey(0.42)
    t.fill()
  }

  const nr = normals(pts, true, PSAX_C)
  return {
    endo,
    normal: nr,
    closed: true,
    ghost,
    chambers: [
      { text: 'LV', at: PSAX_C },
      { text: 'RV', at: psaxPos(72, rEpi[14] + 0.045) },
    ],
    walls: PSAX_MID.map(m => ({ segs: [m.seg], name: '', side: 'ring' as const })),
  }
}

// ─── compositing ────────────────────────────────────────────────────────────
function sectorPath(ctx: CanvasRenderingContext2D, W: number) {
  ctx.beginPath()
  ctx.moveTo(PROBE[0] * W + Math.cos(Math.PI / 2 - FAN_HALF) * 0.012 * W, PROBE[1] * W + Math.sin(Math.PI / 2 - FAN_HALF) * 0.012 * W)
  ctx.arc(PROBE[0] * W, PROBE[1] * W, FAN_R * W, Math.PI / 2 - FAN_HALF, Math.PI / 2 + FAN_HALF)
  ctx.arc(PROBE[0] * W, PROBE[1] * W, 0.012 * W, Math.PI / 2 + FAN_HALF, Math.PI / 2 - FAN_HALF, true)
  ctx.closePath()
}

interface Buffers {
  shape: HTMLCanvasElement
  tissue: HTMLCanvasElement
}

interface FrameState {
  kin: number[]
  grades: number[]
  c: number
  p: number
  hovered: number | null
  dpr: number
  jitter: number
}

function renderView(main: CanvasRenderingContext2D, W: number, id: EchoViewId, buf: Buffers, st: FrameState): ViewGeom {
  const [sp0, sp1] = speckles()
  if (buf.shape.width < W) {
    buf.shape.width = buf.shape.height = W
    buf.tissue.width = buf.tissue.height = W
  }
  // 1. tissue reflectivity map
  const t = buf.shape.getContext('2d')!
  t.setTransform(1, 0, 0, 1, 0, 0)
  t.globalCompositeOperation = 'source-over'
  t.fillStyle = '#000'
  t.fillRect(0, 0, W, W)
  t.setTransform(W, 0, 0, W, 0, 0)
  const geom = id === 'PSAX' ? drawPsax(t, st.kin, st.c) : drawApical(t, id, st.kin, st.c, st.p)

  // 2. soften (axial / lateral resolution) and modulate by speckle
  const tt = buf.tissue.getContext('2d')!
  tt.setTransform(1, 0, 0, 1, 0, 0)
  tt.globalCompositeOperation = 'source-over'
  tt.filter = `blur(${(W * 0.0075).toFixed(2)}px)`
  tt.drawImage(buf.shape, 0, 0, W, W, 0, 0, W, W)
  tt.filter = 'none'
  tt.globalCompositeOperation = 'multiply'
  tt.drawImage(sp0, 0, 0, W, W)
  tt.globalCompositeOperation = 'source-over'

  // 3. compose inside the sector
  main.setTransform(1, 0, 0, 1, 0, 0)
  main.globalCompositeOperation = 'source-over'
  main.globalAlpha = 1
  main.fillStyle = '#000'
  main.fillRect(0, 0, W, W)
  main.save()
  sectorPath(main, W)
  main.clip()
  main.fillStyle = '#060606'
  main.fillRect(0, 0, W, W)
  main.globalAlpha = 0.09 // noise floor / blood
  main.drawImage(sp1, st.jitter * W * 0.03, 0, W, W)
  main.globalAlpha = 1
  main.globalCompositeOperation = 'lighter'
  main.drawImage(buf.tissue, 0, 0, W, W, 0, 0, W, W)
  main.drawImage(buf.tissue, 0, 0, W, W, 0, 0, W, W) // gain
  // frame-to-frame speckle decorrelation
  main.globalCompositeOperation = 'multiply'
  main.globalAlpha = 0.22
  main.drawImage(sp1, -st.jitter * W * 0.05, st.jitter * W * 0.02, W * 1.05, W * 1.05)
  main.globalAlpha = 1
  // depth gain (TGC) falloff
  const depth = main.createRadialGradient(PROBE[0] * W, PROBE[1] * W, 0, PROBE[0] * W, PROBE[1] * W, FAN_R * W)
  depth.addColorStop(0, '#ffffff')
  depth.addColorStop(0.55, '#e6e6e6')
  depth.addColorStop(1, '#8c8c8c')
  main.fillStyle = depth
  main.fillRect(0, 0, W, W)
  // lateral beam falloff at the sector edges
  if (typeof main.createConicGradient === 'function') {
    const h = FAN_HALF / (2 * Math.PI)
    const lat = main.createConicGradient(0, PROBE[0] * W, PROBE[1] * W)
    lat.addColorStop(0, '#444')
    lat.addColorStop(Math.max(0, 0.25 - h), '#444')
    lat.addColorStop(0.25 - h + 0.035, '#fff')
    lat.addColorStop(0.25 + h - 0.035, '#fff')
    lat.addColorStop(Math.min(1, 0.25 + h), '#444')
    lat.addColorStop(1, '#444')
    main.fillStyle = lat
    main.fillRect(0, 0, W, W)
  }
  // warm grey map
  main.fillStyle = '#f4e9d8'
  main.fillRect(0, 0, W, W)
  main.restore()
  main.globalCompositeOperation = 'source-over'

  drawOverlay(main, W, id, geom, st)
  return geom
}

function drawOverlay(ctx: CanvasRenderingContext2D, W: number, id: EchoViewId, g: ViewGeom, st: FrameState) {
  const d = st.dpr
  const px = (q: P): P => [q[0] * W, q[1] * W]
  ctx.setTransform(1, 0, 0, 1, 0, 0)

  // sector rim and depth marks
  ctx.save()
  sectorPath(ctx, W)
  ctx.strokeStyle = 'rgba(148,163,184,0.18)'
  ctx.lineWidth = 1 * d
  ctx.stroke()
  for (let r = 0.1; r < FAN_R; r += 0.1) {
    const a = Math.PI / 2 - FAN_HALF
    const q: P = [PROBE[0] + Math.cos(a) * r, PROBE[1] + Math.sin(a) * r]
    ctx.fillStyle = 'rgba(203,213,225,0.55)'
    ctx.fillRect(q[0] * W + 3 * d, q[1] * W - 0.5 * d, (r * 10) % 5 < 0.01 ? 5 * d : 3 * d, 1 * d)
  }
  ctx.restore()
  // probe orientation marker
  ctx.fillStyle = '#f59e0b'
  const om: P = [PROBE[0] + Math.cos(Math.PI / 2 - FAN_HALF) * 0.06, PROBE[1] + 0.01]
  ctx.beginPath()
  ctx.arc(om[0] * W + 10 * d, om[1] * W, 2.2 * d, 0, Math.PI * 2)
  ctx.fill()

  // end-diastolic reference contour
  ctx.save()
  ctx.setLineDash([3 * d, 3 * d])
  ctx.strokeStyle = 'rgba(226,232,240,0.28)'
  ctx.lineWidth = 1 * d
  tracePath(ctx, g.ghost.map(px), g.closed)
  ctx.stroke()
  ctx.restore()

  // endocardial trace coloured by wall motion grade
  const pts = g.endo
  const segRun = (from: number, to: number, seg: number) => {
    const run: P[] = []
    for (let i = from; i <= to; i++) run.push(px([pts[i % pts.length].x, pts[i % pts.length].y]))
    const grade = st.grades[seg] ?? 1
    if (st.hovered === seg) {
      ctx.save()
      ctx.shadowColor = '#fde68a'
      ctx.shadowBlur = 10 * d
      ctx.strokeStyle = '#fde68a'
      ctx.lineWidth = 4.5 * d
      tracePath(ctx, run)
      ctx.stroke()
      ctx.restore()
    }
    ctx.strokeStyle = GRADE_COLOR[grade] ?? GRADE_COLOR[1]
    ctx.globalAlpha = grade === 1 ? 0.75 : 0.95
    ctx.lineWidth = (grade === 1 ? 1.6 : 2.4) * d
    ctx.lineJoin = 'round'
    ctx.lineCap = 'round'
    tracePath(ctx, run)
    ctx.stroke()
    ctx.globalAlpha = 1
  }
  const total = g.closed ? pts.length : pts.length - 1
  let start = 0
  for (let i = 1; i <= total; i++) {
    const cur = pts[i % pts.length]
    if (i === total || cur.seg !== pts[start % pts.length].seg) {
      segRun(start, i, pts[start % pts.length].seg)
      start = i
    }
  }

  // type scales with the view so small panels stay legible
  const fs = Math.min(9, Math.max(6.5, W / d / 26)) * d
  const font = (weight: number, k = 1) => `${weight} ${(fs * k).toFixed(1)}px ui-sans-serif, system-ui, sans-serif`

  // chamber labels
  ctx.font = font(600)
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillStyle = 'rgba(148,163,184,0.5)'
  for (const ch of g.chambers) ctx.fillText(ch.text, ch.at[0] * W, ch.at[1] * W)

  // wall motion callouts: one per abnormal wall (short axis: one per run of equal grade)
  let walls = g.walls
  if (id === 'PSAX') {
    const ring = PSAX_MID.map(m => m.seg)
    const gr = ring.map(sg => st.grades[sg] ?? 1)
    const startAt = gr.findIndex((x, i) => x !== gr[(i + 5) % 6])
    walls = []
    if (startAt < 0) {
      if (gr[0] > 1) walls.push({ segs: ring, name: '', side: 'ring' })
    } else {
      let run: number[] = []
      for (let k = 0; k < 6; k++) {
        const i = (startAt + k) % 6
        if (run.length && gr[i] !== st.grades[run[0]]) {
          walls.push({ segs: run, name: '', side: 'ring' })
          run = []
        }
        run.push(ring[i])
      }
      if (run.length) walls.push({ segs: run, name: '', side: 'ring' })
    }
  }
  const small = W / d < 200
  const placed: P[] = []
  for (const wall of walls) {
    let worst = 1
    for (const s of wall.segs) worst = Math.max(worst, st.grades[s] ?? 1)
    if (worst <= 1) continue
    if (wall.segs.length === 1 && wall.segs[0] === 17 && id !== 'PSAX') {
      // apex: skip when an adjacent apical segment already carries the label
      const w = APICAL_WALLS[id]
      if (st.grades[w.left[2]] === worst || st.grades[w.right[2]] === worst) continue
    }
    const idx = pts.map((q, i) => (wall.segs.includes(q.seg) && (st.grades[q.seg] ?? 1) === worst ? i : -1)).filter(i => i >= 0)
    if (!idx.length) continue
    const i = idx[Math.floor(idx.length / 2)]
    const a: P = [pts[i].x, pts[i].y]
    const n = g.normal[i]
    const out = id === 'PSAX' ? 0.13 : 0.1
    let lab: P = [a[0] + n[0] * out, a[1] + n[1] * out]
    lab = [Math.min(0.84, Math.max(0.16, lab[0])), Math.min(0.88, Math.max(0.14, lab[1]))]
    if (placed.some(q => Math.hypot(q[0] - lab[0], q[1] - lab[1]) < 0.08)) lab = [lab[0], lab[1] + 0.08]
    placed.push(lab)
    const col = GRADE_COLOR[worst]
    ctx.strokeStyle = col
    ctx.globalAlpha = 0.8
    ctx.lineWidth = 1 * d
    ctx.beginPath()
    ctx.moveTo(a[0] * W, a[1] * W)
    ctx.lineTo(lab[0] * W, lab[1] * W)
    ctx.stroke()
    ctx.globalAlpha = 1
    ctx.fillStyle = col
    ctx.beginPath()
    ctx.arc(a[0] * W, a[1] * W, 1.8 * d, 0, Math.PI * 2)
    ctx.fill()
    const text = (small && worst === 2 ? 'Hypo' : GRADE_LABEL[worst]).toUpperCase()
    ctx.font = font(700, 0.92)
    const tw = ctx.measureText(text).width + fs * 0.9
    const th = fs * 1.55
    ctx.fillStyle = 'rgba(2,6,23,0.85)'
    ctx.beginPath()
    ctx.roundRect(lab[0] * W - tw / 2, lab[1] * W - th / 2, tw, th, 3 * d)
    ctx.fill()
    ctx.strokeStyle = col
    ctx.lineWidth = 1 * d
    ctx.stroke()
    ctx.fillStyle = col
    ctx.fillText(text, lab[0] * W, lab[1] * W + 0.5 * d)
  }

  // wall names
  ctx.font = font(600, 0.95)
  ctx.textBaseline = 'alphabetic'
  const worstOf = (segs: number[]) => segs.reduce((m, s) => Math.max(m, st.grades[s] ?? 1), 1)
  if (id === 'PSAX') {
    const lab = (text: string, deg: number, segs: number[]) => {
      const q = psaxPos(deg, 0.3)
      ctx.fillStyle = worstOf(segs) > 1 ? GRADE_COLOR[worstOf(segs)] : 'rgba(148,163,184,0.75)'
      ctx.textAlign = 'center'
      ctx.fillText(text, q[0] * W, q[1] * W + fs * 0.35)
    }
    lab('ANT', 0, [7])
    lab('SEPT', 95, [8, 9])
    lab('INF', 180, [10])
    lab('LAT', 265, [11, 12])
  } else {
    const w = APICAL_WALLS[id]
    ctx.textAlign = 'left'
    ctx.fillStyle = worstOf(w.left) > 1 ? GRADE_COLOR[worstOf(w.left)] : 'rgba(148,163,184,0.75)'
    ctx.fillText(`◂ ${SHORT_WALL[w.leftName] ?? w.leftName}`, 6 * d, W - 7 * d)
    ctx.textAlign = 'right'
    ctx.fillStyle = worstOf(w.right) > 1 ? GRADE_COLOR[worstOf(w.right)] : 'rgba(148,163,184,0.75)'
    ctx.fillText(`${SHORT_WALL[w.rightName] ?? w.rightName} ▸`, W - 6 * d, W - 7 * d)
  }
}

// ─── component ──────────────────────────────────────────────────────────────
interface Props {
  /** current wall motion grade per region (1..17 LV, 18 RV) */
  grades: number[]
  hovered: number | null
  onHover: (r: number | null) => void
  /** ST elevation on the reference ECG (0..1) */
  stElevation?: number
}

export default function EchoWallMotion({ grades, hovered, onHover, stElevation = 0 }: Props) {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([])
  const ecgRef = useRef<HTMLCanvasElement | null>(null)
  const live = useRef({ grades, hovered, stElevation })
  live.current = { grades, hovered, stElevation }
  const geoms = useRef<(ViewGeom | null)[]>([null, null, null, null])
  const lastHover = useRef<number | null>(null)

  useEffect(() => {
    const buf: Buffers = { shape: document.createElement('canvas'), tissue: document.createElement('canvas') }
    const kin = kinesisOf(live.current.grades)
    let raf = 0
    let visible = true
    let last = performance.now()
    let acc = 0
    let tSec = 0
    const ecgBuf: number[] = []
    let ecgX = 0

    const io = new IntersectionObserver(entries => (visible = entries.some(e => e.isIntersecting)))
    const host = canvases.current[0]?.parentElement?.parentElement
    if (host) io.observe(host)

    const frame = () => {
      raf = requestAnimationFrame(frame)
      const now = performance.now()
      const dt = Math.min(0.1, Math.max(0, (now - last) / 1000))
      last = now
      acc += dt
      if (!visible || document.hidden || acc < 1 / 40) return
      const step = acc
      acc = 0
      tSec += step
      const phi = (tSec * HR) / 60
      const p = ((phi % 1) + 1) % 1
      const c = contraction(p)
      const target = kinesisOf(live.current.grades)
      for (let r = 0; r < target.length; r++) kin[r] += (target[r] - kin[r]) * Math.min(1, step * 2.2)
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      const st: FrameState = { kin, grades: live.current.grades, c, p, hovered: live.current.hovered, dpr, jitter: Math.random() }

      VIEWS.forEach((v, i) => {
        const cv = canvases.current[i]
        if (!cv) return
        const css = cv.clientWidth
        const W = Math.max(64, Math.round(css * dpr))
        if (cv.width !== W) {
          cv.width = W
          cv.height = W
        }
        const ctx = cv.getContext('2d')
        if (!ctx) return
        geoms.current[i] = renderView(ctx, W, v.id, buf, st)
      })

      // ECG sweep
      const ec = ecgRef.current
      if (ec) {
        const Wc = Math.round(ec.clientWidth * dpr)
        const Hc = Math.round(ec.clientHeight * dpr)
        if (ec.width !== Wc || ec.height !== Hc) {
          ec.width = Wc
          ec.height = Hc
          ecgBuf.length = 0
          ecgX = 0
        }
        const ctx = ec.getContext('2d')
        if (ctx && Wc > 0) {
          const pxPerSec = 110 * dpr
          const adv = Math.max(1, Math.round(step * pxPerSec))
          for (let k = 0; k < adv; k++) {
            const ph = phi - ((adv - 1 - k) / pxPerSec) * (HR / 60)
            ecgBuf[(ecgX + k) % Wc] = ecgValue(ph, live.current.stElevation)
          }
          ecgX = (ecgX + adv) % Wc
          ctx.setTransform(1, 0, 0, 1, 0, 0)
          ctx.fillStyle = '#020617'
          ctx.fillRect(0, 0, Wc, Hc)
          ctx.strokeStyle = 'rgba(52,211,153,0.07)'
          ctx.lineWidth = 1
          for (let x = 0; x < Wc; x += 10 * dpr) {
            ctx.beginPath()
            ctx.moveTo(x, 0)
            ctx.lineTo(x, Hc)
            ctx.stroke()
          }
          ctx.strokeStyle = '#34d399'
          ctx.lineWidth = 1.4 * dpr
          ctx.lineJoin = 'round'
          ctx.beginPath()
          let pen = false
          const gap = 14 * dpr
          for (let x = 0; x < Wc; x++) {
            const v = ecgBuf[x]
            const ahead = (x - ecgX + Wc) % Wc
            if (v === undefined || ahead < gap) {
              pen = false
              continue
            }
            const y = Hc * 0.66 - v * Hc * 0.5
            if (pen) ctx.lineTo(x, y)
            else ctx.moveTo(x, y)
            pen = true
          }
          ctx.stroke()
          ctx.fillStyle = '#a7f3d0'
          ctx.beginPath()
          const hy = Hc * 0.66 - (ecgBuf[(ecgX - 1 + Wc) % Wc] ?? 0) * Hc * 0.5
          ctx.arc((ecgX - 1 + Wc) % Wc, hy, 2 * dpr, 0, Math.PI * 2)
          ctx.fill()
        }
      }
    }
    raf = requestAnimationFrame(frame)
    return () => {
      cancelAnimationFrame(raf)
      io.disconnect()
    }
  }, [])

  const hitTest = (i: number, e: React.MouseEvent<HTMLCanvasElement>) => {
    const g = geoms.current[i]
    const cv = e.currentTarget
    if (!g) return
    const r = cv.getBoundingClientRect()
    const x = (e.clientX - r.left) / r.width
    const y = (e.clientY - r.top) / r.height
    let best = 0.055
    let seg: number | null = null
    for (const q of g.endo) {
      const dd = Math.hypot(q.x - x, q.y - y)
      if (dd < best) {
        best = dd
        seg = q.seg
      }
    }
    if (seg !== lastHover.current) {
      lastHover.current = seg
      onHover(seg)
    }
  }
  const leave = () => {
    lastHover.current = null
    onHover(null)
  }

  return (
    <div className="flex flex-col gap-1.5">
      <div className="grid grid-cols-2 gap-1.5 md:grid-cols-4">
        {VIEWS.map((v, i) => (
          <div key={v.id} className="relative overflow-hidden rounded-lg border border-white/10 bg-black">
            <canvas
              ref={el => {
                canvases.current[i] = el
              }}
              className="block aspect-square w-full cursor-crosshair"
              onMouseMove={e => hitTest(i, e)}
              onMouseLeave={leave}
              aria-label={`${v.sub} echo view`}
              role="img"
            />
            <div className="pointer-events-none absolute left-2 top-1.5 leading-tight">
              <p className="text-[10px] font-bold tracking-wide text-slate-100">{v.title}</p>
              <p className="text-[8.5px] text-slate-500">{v.sub}</p>
            </div>
            <p className="pointer-events-none absolute right-2 top-1.5 text-right font-mono text-[8px] leading-tight text-slate-500">
              16 cm
              <br />
              {HR} bpm
            </p>
          </div>
        ))}
      </div>
      <div className="relative h-9 overflow-hidden rounded-md border border-white/10">
        <canvas ref={ecgRef} className="block h-full w-full" />
        <span className="pointer-events-none absolute left-1.5 top-0.5 font-mono text-[8.5px] text-emerald-300/70">ECG II</span>
      </div>
    </div>
  )
}
