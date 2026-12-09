'use client'

import React, { useEffect, useRef } from 'react'
import type { AngioProjection, SimulationPhase, VirtualCathLesion } from '@/lib/cathlabSimulator'
import {
  BALLOON_TIMELINE,
  CARM_VIEWS,
  VESSEL_WIDTH_SCALE,
  advanceClock,
  buildDevicePath,
  carmLabel,
  catheterFilled,
  clamp,
  computeFlow,
  contraction,
  contrastDensity,
  deviceStateAt,
  getCoronaryTree,
  hashString,
  heartMotion,
  lesionDynamicAt,
  pointAtS,
  projectPoint,
  scheduledInjection,
  smoothstep,
  systemOfSegment,
  viewBasis,
  type CardiacClock,
  type CArmView,
  type LesionDynamic,
  type V3,
} from '@/lib/fluoroScene'

export interface MonitorReportInfo {
  patientName: string
  patientId?: string
  procedureDate: string
  operatorName?: string
  accessSite: string
}

export interface FluoroMonitorProps {
  lesions: VirtualCathLesion[]
  phase: SimulationPhase
  progress: number
  projection: AngioProjection
  targetLesionId: string | null
  report: MonitorReportInfo
  /** live = the procedure as it happens; reference = a stored cine run looping */
  role: 'live' | 'reference'
  title: string
  /** X-ray pedal pressed: dose counters run (live only) */
  xrayActive: boolean
  clock: CardiacClock
  seriesNumber: number
}

const FPS = 15
const GRAY: string[] = Array.from({ length: 256 }, (_, g) => `rgb(${g},${g},${g})`)
const grayFor = (darkness: number) => GRAY[Math.round(255 * (1 - clamp(darkness, 0, 1)))]
const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC']

function makeNoiseTile(size: number, sigma: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = size
  c.height = size
  const ctx = c.getContext('2d')!
  const img = ctx.createImageData(size, size)
  for (let i = 0; i < size * size; i++) {
    // approx. gaussian (sum of uniforms)
    const n = (Math.random() + Math.random() + Math.random() - 1.5) * 2
    const v = clamp(Math.round(128 + n * sigma), 0, 255)
    img.data[i * 4] = v
    img.data[i * 4 + 1] = v
    img.data[i * 4 + 2] = v
    img.data[i * 4 + 3] = 255
  }
  ctx.putImageData(img, 0, 0)
  return c
}

export function pickTargetLesion(lesions: VirtualCathLesion[], selectedId: string | null): VirtualCathLesion | null {
  return lesions.find(l => l.id === selectedId) || lesions.find(l => l.treated) || lesions[0] || null
}

export default function FluoroMonitor(props: FluoroMonitorProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const imageRef = useRef<HTMLCanvasElement>(null)
  const overlayRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef(props)
  propsRef.current = props

  useEffect(() => {
    const wrap = wrapRef.current
    const imageCanvas = imageRef.current
    const overlayCanvas = overlayRef.current
    if (!wrap || !imageCanvas || !overlayCanvas) return
    const ictx = imageCanvas.getContext('2d')!
    const octx = overlayCanvas.getContext('2d')!

    const frame = document.createElement('canvas')
    const fctx = frame.getContext('2d')!
    const layer = document.createElement('canvas')
    const lctx = layer.getContext('2d')!
    const noiseTiles = [0, 1, 2, 3].map(() => makeNoiseTile(192, 30))

    let W = 0
    let H = 0
    let dpr = 1
    let S = 0 // image square, device px
    let ox = 0
    let oy = 0

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      W = Math.max(1, wrap.clientWidth)
      H = Math.max(1, wrap.clientHeight)
      for (const c of [imageCanvas, overlayCanvas]) {
        c.width = Math.round(W * dpr)
        c.height = Math.round(H * dpr)
      }
      S = Math.round(Math.min(W, H) * dpr)
      ox = Math.round((W * dpr - S) / 2)
      oy = Math.round((H * dpr - S) / 2)
      frame.width = S
      frame.height = S
      layer.width = S
      layer.height = S
      ictx.fillStyle = '#000'
      ictx.fillRect(0, 0, imageCanvas.width, imageCanvas.height)
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(wrap)

    const tree = getCoronaryTree()

    // Loop state
    let prevPhase: SimulationPhase | null = null
    let phaseStart = performance.now() / 1000
    let checkStart: number | null = null
    let lastRender = 0
    let lastT = performance.now() / 1000
    let frameNo = 1
    const dose = { ak: 248, dap: 2150, fluoroSec: 312 }
    const view: CArmView = { ...CARM_VIEWS[propsRef.current.projection] }
    let fit: { cx: number; cy: number; span: number } | null = null
    const fitCache = new Map<string, { cx: number; cy: number; span: number }>()

    const computeFit = (v: CArmView, system: 'left' | 'right', targetSeg: number) => {
      const key = `${Math.round(v.lao)}:${Math.round(v.cra)}:${system}:${targetSeg}`
      const hit = fitCache.get(key)
      if (hit) return hit
      const b = viewBasis(v)
      let minX = Infinity
      let maxX = -Infinity
      let minY = Infinity
      let maxY = -Infinity
      tree.branches.forEach(br => {
        if (br.system !== system || br.isTwig) return
        br.points.forEach(p => {
          const [x, y] = projectPoint(p, b)
          minX = Math.min(minX, x)
          maxX = Math.max(maxX, x)
          minY = Math.min(minY, y)
          maxY = Math.max(maxY, y)
        })
      })
      const res = {
        cx: (minX + maxX) / 2,
        cy: (minY + maxY) / 2 + 0.12,
        span: Math.max(maxX - minX, maxY - minY) * 1.22 + 0.4,
      }
      fitCache.set(key, res)
      return res
    }

    let raf = 0
    const loop = (nowMs: number) => {
      raf = requestAnimationFrame(loop)
      const p = propsRef.current
      advanceClock(p.clock, nowMs)
      const now = nowMs / 1000
      if (now - lastRender < 1 / FPS - 0.004) return
      const dt = Math.min(0.25, now - lastT)
      lastT = now
      lastRender = now
      if (S < 8) return

      const role = p.role
      const phase = p.phase
      const prog = p.progress
      if (phase !== prevPhase) {
        prevPhase = phase
        phaseStart = now
        frameNo = 1
      }
      if (phase === 'balloon' && prog >= BALLOON_TIMELINE.deflateEnd) {
        if (checkStart === null) checkStart = now
      } else checkStart = null
      // Stored cine runs loop on the wall clock so that side-by-side pre/post runs stay frame-locked
      const tPhase = role === 'reference' && (phase === 'pre' || phase === 'post') ? now : now - phaseStart
      const tCheck = checkStart === null ? null : (now - checkStart) % 6
      const isCine = phase === 'pre' || phase === 'post'

      // Target lesion / coronary system
      const target = pickTargetLesion(p.lesions, p.targetLesionId)
      const targetSeg = target ? target.segmentNumber : 7
      const system = systemOfSegment(targetSeg)
      const path = buildDevicePath(targetSeg)
      const dyn = new Map<number, LesionDynamic>()
      p.lesions.forEach(l => {
        if (systemOfSegment(l.segmentNumber) === system)
          dyn.set(l.segmentNumber, lesionDynamicAt(l, phase, prog, l.id === target?.id))
      })
      const flow = computeFlow(tree, dyn)
      const inj = scheduledInjection(phase, prog, tPhase, tCheck)
      const devices = deviceStateAt(phase, prog, path, target)

      // C-arm rotation & table pan (smoothly animated)
      const tv = CARM_VIEWS[p.projection]
      const k = 1 - Math.exp(-dt * 3.2)
      view.lao += (tv.lao - view.lao) * k
      view.cra += (tv.cra - view.cra) * k
      const targetFit = computeFit(tv, system, targetSeg)
      if (!fit) fit = { ...targetFit }
      fit.cx += (targetFit.cx - fit.cx) * k
      fit.cy += (targetFit.cy - fit.cy) * k
      fit.span += (targetFit.span - fit.span) * k
      const basis = viewBasis(view)
      const ppu = S / fit.span
      const resp = isCine ? 0 : 0.05 * Math.sin((now * 2 * Math.PI) / 4.4)
      const s = contraction(p.clock.phi)
      const { cx, cy } = fit

      const toScreen = (pt: V3, w = 1): [number, number] => {
        const m = heartMotion(pt, s, w)
        const [u, v] = projectPoint(m, basis)
        return [(u - cx) * ppu + S / 2, S / 2 - (v - cy + resp) * ppu]
      }
      const toScreenRigid = (pt: V3): [number, number] => {
        const [u, v] = projectPoint(pt, basis)
        return [(u - cx) * ppu + S / 2, S / 2 - (v - cy + resp * 0.6) * ppu]
      }

      // ── 1. Background anatomy (lungs, heart shadow, spine, ribs, diaphragm) ──
      fctx.globalCompositeOperation = 'source-over'
      fctx.filter = 'none'
      fctx.globalAlpha = 1
      fctx.fillStyle = '#8c8c8c'
      fctx.fillRect(0, 0, S, S)

      const radial = (pt: V3, rUnits: number, color: string, alpha: number, sx = 1, sy = 1) => {
        const [x, y] = toScreenRigid(pt)
        const r = rUnits * ppu
        fctx.save()
        fctx.translate(x, y)
        fctx.scale(sx, sy)
        const g = fctx.createRadialGradient(0, 0, 0, 0, 0, r)
        g.addColorStop(0, `rgba(${color},${alpha})`)
        g.addColorStop(1, `rgba(${color},0)`)
        fctx.fillStyle = g
        fctx.fillRect(-r, -r, 2 * r, 2 * r)
        fctx.restore()
      }
      radial([-2.9, 0.9, -0.6], 2.9, '214,214,214', 0.6, 0.8, 1.2)
      radial([3.0, 0.9, -0.6], 2.9, '214,214,214', 0.6, 0.8, 1.2)
      radial([0.05, -0.25, -0.05], 2.5, '40,40,40', 0.32, 1.0, 1.05)

      // spine
      {
        const [x1, y1] = toScreenRigid([0, 6, -2.6])
        const [x2, y2] = toScreenRigid([0, -6, -2.6])
        const xm = (x1 + x2) / 2
        const half = 0.62 * ppu
        const g = fctx.createLinearGradient(xm - half, 0, xm + half, 0)
        g.addColorStop(0, 'rgba(30,30,30,0)')
        g.addColorStop(0.25, 'rgba(30,30,30,0.22)')
        g.addColorStop(0.75, 'rgba(30,30,30,0.22)')
        g.addColorStop(1, 'rgba(30,30,30,0)')
        fctx.fillStyle = g
        fctx.beginPath()
        fctx.moveTo(x1 - half, y1)
        fctx.lineTo(x1 + half, y1)
        fctx.lineTo(x2 + half, y2)
        fctx.lineTo(x2 - half, y2)
        fctx.closePath()
        fctx.fill()
        fctx.strokeStyle = 'rgba(235,235,235,0.03)'
        fctx.lineWidth = 0.09 * ppu
        for (let yy = -5.5; yy < 5.5; yy += 0.82) {
          const [a, b] = toScreenRigid([0, yy, -2.6])
          fctx.beginPath()
          fctx.moveTo(a - half * 0.7, b)
          fctx.lineTo(a + half * 0.7, b)
          fctx.stroke()
        }
      }
      // ribs
      fctx.lineCap = 'round'
      for (const side of [-1, 1]) {
        for (let r = 0; r < 7; r++) {
          const y = 4.2 - r * 0.95
          const a = toScreenRigid([0.55 * side, y, -2.5])
          const b = toScreenRigid([3.6 * side, y - 0.35, -1.3])
          const c = toScreenRigid([3.1 * side, y - 1.5, 1.4])
          fctx.strokeStyle = 'rgba(25,25,25,0.035)'
          fctx.lineWidth = 0.42 * ppu
          fctx.beginPath()
          fctx.moveTo(a[0], a[1])
          fctx.quadraticCurveTo(b[0], b[1], c[0], c[1])
          fctx.stroke()
        }
      }
      // diaphragm / liver dome
      {
        const [x, y] = toScreenRigid([0.4, -5.1, 0.2])
        const R = 3.0 * ppu
        fctx.save()
        fctx.translate(x, y)
        fctx.scale(1.55, 1)
        const g = fctx.createRadialGradient(0, 0, R * 0.8, 0, 0, R)
        g.addColorStop(0, 'rgba(30,30,30,0.4)')
        g.addColorStop(1, 'rgba(30,30,30,0)')
        fctx.fillStyle = g
        fctx.beginPath()
        fctx.arc(0, 0, R, 0, Math.PI * 2)
        fctx.fill()
        fctx.restore()
      }

      // ── 2. Radiopaque layer (contrast, devices) rendered with "darken" then multiplied ──
      lctx.globalCompositeOperation = 'source-over'
      lctx.fillStyle = '#fff'
      lctx.fillRect(0, 0, S, S)
      lctx.globalCompositeOperation = 'darken'
      lctx.lineCap = 'round'
      lctx.lineJoin = 'round'

      const refPx = 2 * 0.12 * VESSEL_WIDTH_SCALE * ppu
      const minW = 0.7 * dpr

      // ECG electrode & lead on the chest wall
      {
        const pts: V3[] = [
          [2.2, 2.6, 1.9],
          [2.6, 3.3, 1.9],
          [2.4, 4.0, 1.8],
          [2.9, 5.2, 1.6],
        ]
        const sp = pts.map(toScreenRigid)
        lctx.strokeStyle = grayFor(0.32)
        lctx.lineWidth = 1.4 * dpr
        lctx.beginPath()
        lctx.moveTo(sp[0][0], sp[0][1])
        lctx.bezierCurveTo(sp[1][0], sp[1][1], sp[2][0], sp[2][1], sp[3][0], sp[3][1])
        lctx.stroke()
        lctx.lineWidth = 2.2 * dpr
        lctx.strokeStyle = grayFor(0.4)
        lctx.beginPath()
        lctx.arc(sp[0][0], sp[0][1], 0.16 * ppu, 0, Math.PI * 2)
        lctx.stroke()
      }

      // Coronary lumen filled with contrast
      tree.branches.forEach((br, bi) => {
        if (br.system !== system) return
        const lu = flow.lumen[bi]
        const ar = flow.arrival[bi]
        const md = flow.maxDensity[bi]
        const hz = flow.haze[bi]
        const rp = flow.ramp[bi]
        const ti = flow.timi[bi]
        const n = br.points.length
        const dens = new Array<number>(n)
        let any = false
        for (let i = 0; i < n; i++) {
          dens[i] = contrastDensity(ar[i], md[i], inj, rp[i]) * hz[i]
          if (dens[i] > 0.012) any = true
        }
        const L = br.isTwig ? undefined : dyn.get(br.segmentNumber)
        const sp = br.points.map(pt => toScreen(pt))

        // calcified plaque is visible on plain fluoroscopy as faint tram-tracks
        if (L && (L.lesion.calcification === 'Severe' || L.lesion.calcification === 'Moderate')) {
          const dark = L.lesion.calcification === 'Severe' ? 0.24 : 0.14
          lctx.strokeStyle = grayFor(dark)
          lctx.lineWidth = 1.5 * dpr
          for (const side of [-1, 1]) {
            lctx.beginPath()
            let started = false
            for (let i = 1; i < n - 1; i++) {
              if (br.t[i] < 0.37 || br.t[i] > 0.63) continue
              const nx = -(sp[i + 1][1] - sp[i - 1][1])
              const ny = sp[i + 1][0] - sp[i - 1][0]
              const nl = Math.hypot(nx, ny) || 1
              const off = br.baseRadius[i] * VESSEL_WIDTH_SCALE * ppu * 0.95 * side
              const x = sp[i][0] + (nx / nl) * off
              const y = sp[i][1] + (ny / nl) * off
              if (!started) {
                lctx.moveTo(x, y)
                started = true
              } else lctx.lineTo(x, y)
            }
            lctx.stroke()
          }
        }
        if (!any) return

        // eccentric plaque: shift lumen toward one wall inside the stenosis
        const ecc = L ? ((hashString(L.lesion.id) % 2) * 2 - 1) * 0.5 : 0
        const offs: [number, number][] = sp.map((_, i) => {
          if (!L) return [0, 0]
          const a = sp[Math.max(0, i - 1)]
          const b = sp[Math.min(n - 1, i + 1)]
          const nx = -(b[1] - a[1])
          const ny = b[0] - a[0]
          const nl = Math.hypot(nx, ny) || 1
          const o = (br.baseRadius[i] - lu[i]) * VESSEL_WIDTH_SCALE * ppu * ecc
          return [(nx / nl) * o, (ny / nl) * o]
        })
        // Smooth organic quadratic-bezier pass & 4-layer Beer-Lambert soft cross-section
        const pts: [number, number][] = sp.map((pt, i) => [pt[0] + offs[i][0], pt[1] + offs[i][1]])
        const passSpec: [number, number][] = [
          [1.36, 0.16],
          [1.05, 0.34],
          [0.74, 0.58],
          [0.44, 0.88],
        ]
        for (let i = 1; i < n; i++) {
          const d = (dens[i - 1] + dens[i]) / 2
          if (d < 0.012) continue
          const r = (lu[i - 1] + lu[i]) / 2
          const w = 2 * r * VESSEL_WIDTH_SCALE * ppu
          if (w < 0.15 * dpr) continue
          const tf = clamp(w / refPx, 0.18, 1)
          const dark = d * (0.28 + 0.64 * Math.sqrt(tf))

          // Midpoint quadratic smoothing across consecutive points
          const p0 = pts[i - 1]
          const p1 = pts[i]
          const prev = i > 1 ? pts[i - 2] : p0
          const next = i < n - 1 ? pts[i + 1] : p1
          const mx0 = (prev[0] + p0[0]) / 2
          const my0 = (prev[1] + p0[1]) / 2
          const mx1 = (p0[0] + p1[0]) / 2
          const my1 = (p0[1] + p1[1]) / 2
          const mx2 = (p1[0] + next[0]) / 2
          const my2 = (p1[1] + next[1]) / 2

          for (const [wMult, dMult] of passSpec) {
            if (wMult < 0.7 && w <= 1.8 * dpr) continue
            lctx.strokeStyle = grayFor(dark * dMult)
            lctx.lineWidth = Math.max(minW * 0.7, w * wMult)
            lctx.beginPath()
            lctx.moveTo(i === 1 ? p0[0] : mx0, i === 1 ? p0[1] : my0)
            lctx.quadraticCurveTo(p0[0], p0[1], mx1, my1)
            lctx.quadraticCurveTo(p1[0], p1[1], i === n - 1 ? p1[0] : mx2, i === n - 1 ? p1[1] : my2)
            lctx.stroke()
          }
        }

        // Capillary-phase myocardial blush only where the distal bed is normally perfused (TIMI 3)
        if (dens[n - 1] > 0.35 && !br.isTwig && ti[n - 1] === 3) {
          const tip = pts[n - 1]
          const blushR = (0.38 + 0.22 * dens[n - 1]) * ppu
          const bg = lctx.createRadialGradient(tip[0], tip[1], 0, tip[0], tip[1], blushR)
          bg.addColorStop(0, `rgba(185,185,185,${(0.16 * dens[n - 1]).toFixed(3)})`)
          bg.addColorStop(1, 'rgba(255,255,255,0)')
          lctx.fillStyle = bg
          lctx.fillRect(tip[0] - blushR, tip[1] - blushR, 2 * blushR, 2 * blushR)
        }
      })

      // Helpers for devices travelling along the device path
      const pathScreen = (s0: number, s1: number, step = 0.025) => {
        const out: [number, number][] = []
        if (s1 <= s0) return out
        const nSteps = Math.max(2, Math.ceil((s1 - s0) / step))
        for (let i = 0; i <= nSteps; i++) {
          const { p: pt, w } = pointAtS(path, s0 + ((s1 - s0) * i) / nSteps)
          out.push(toScreen(pt, w))
        }
        return out
      }
      const strokePoly = (pts: [number, number][], width: number, darkness: number) => {
        if (pts.length < 2) return
        lctx.strokeStyle = grayFor(darkness)
        lctx.lineWidth = width
        lctx.beginPath()
        lctx.moveTo(pts[0][0], pts[0][1])
        for (let i = 1; i < pts.length; i++) lctx.lineTo(pts[i][0], pts[i][1])
        lctx.stroke()
      }
      const normalAt = (pts: [number, number][], i: number): [number, number] => {
        const a = pts[Math.max(0, i - 1)]
        const b = pts[Math.min(pts.length - 1, i + 1)]
        const nx = -(b[1] - a[1])
        const ny = b[0] - a[0]
        const l = Math.hypot(nx, ny) || 1
        return [nx / l, ny / l]
      }
      const offsetPoly = (pts: [number, number][], off: number) =>
        pts.map((q, i) => {
          const [nx, ny] = normalAt(pts, i)
          return [q[0] + nx * off, q[1] + ny * off] as [number, number]
        })

      const targetRefR = (() => {
        const idx = tree.segmentBranch.get(targetSeg)
        if (idx === undefined) return 0.11
        const b = tree.branches[idx]
        return b.baseRadius[Math.floor(b.baseRadius.length / 2)]
      })()

      // Aortic cusp reflux puff during injection
      if (inj && catheterFilled(inj)) {
        const { p: ost } = pointAtS(path, path.ostiumS)
        const [x, y] = toScreen(ost, 0.6)
        const r = 0.42 * ppu
        const k2 =
          smoothstep(-0.1, 0.3, inj.tSince) * (1 - smoothstep(inj.duration - 0.2, inj.duration + 0.4, inj.tSince))
        const g = lctx.createRadialGradient(x, y, 0, x, y, r)
        g.addColorStop(0, grayFor(0.42 * k2 * inj.strength))
        g.addColorStop(1, '#fff')
        lctx.fillStyle = g
        lctx.beginPath()
        lctx.arc(x, y, r, 0, Math.PI * 2)
        lctx.fill()
      }

      // Guide catheter (radiopaque walls, lumen fills during injection)
      {
        const cat = pathScreen(0, path.ostiumS + 0.04, 0.05)
        const cw = 0.085 * ppu
        const filled = catheterFilled(inj)
        strokePoly(cat, cw, filled ? 0.82 * (inj?.strength ?? 1) : 0.2)
        strokePoly(offsetPoly(cat, cw / 2), 1.3 * dpr, 0.72)
        strokePoly(offsetPoly(cat, -cw / 2), 1.3 * dpr, 0.72)
      }

      // Stents left behind in non-target lesions after PCI
      const drawStent = (pts: [number, number][], hw: number, darkness: number) => {
        if (pts.length < 2) return
        // resample at fixed pixel spacing to draw the strut lattice
        const step = 2.6 * dpr
        const samples: [number, number, number, number][] = []
        let acc = 0
        for (let i = 1; i < pts.length; i++) {
          const segLen = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1])
          const [nx, ny] = normalAt(pts, i)
          while (acc <= segLen) {
            const f = acc / (segLen || 1)
            samples.push([
              pts[i - 1][0] + (pts[i][0] - pts[i - 1][0]) * f,
              pts[i - 1][1] + (pts[i][1] - pts[i - 1][1]) * f,
              nx,
              ny,
            ])
            acc += step
          }
          acc -= segLen
        }
        for (const phaseOff of [0, 1]) {
          lctx.strokeStyle = grayFor(darkness)
          lctx.lineWidth = 0.9 * dpr
          lctx.beginPath()
          samples.forEach(([x, y, nx, ny], i) => {
            const sgn = (i + phaseOff) % 2 === 0 ? 1 : -1
            const px = x + nx * hw * sgn
            const py = y + ny * hw * sgn
            if (i === 0) lctx.moveTo(px, py)
            else lctx.lineTo(px, py)
          })
          lctx.stroke()
        }
        strokePoly(offsetPoly(pts, hw), 0.8 * dpr, darkness * 0.8)
        strokePoly(offsetPoly(pts, -hw), 0.8 * dpr, darkness * 0.8)
      }

      dyn.forEach(L => {
        if (L.lesion.id === target?.id || !L.hasStent) return
        const idx = tree.segmentBranch.get(L.lesion.segmentNumber)
        if (idx === undefined) return
        const b = tree.branches[idx]
        const segLen = b.cum[b.cum.length - 1]
        const half = L.lesion.stentLengthMm / 30 / 2 / segLen
        const pts = b.points.filter((_, i) => Math.abs(b.t[i] - 0.5) <= half).map(pt => toScreen(pt))
        drawStent(pts, b.baseRadius[Math.floor(b.points.length / 2)] * VESSEL_WIDTH_SCALE * ppu, 0.3)
      })

      // Balloon / stent delivery system on the target lesion
      if (devices.balloon) {
        const bl = devices.balloon
        const s0 = bl.centerS - bl.lengthS / 2
        const s1 = bl.centerS + bl.lengthS / 2
        // shaft from the guide down to the balloon
        strokePoly(pathScreen(0, s0, 0.05), 1.7 * dpr, 0.3)
        const pts = pathScreen(s0, s1, 0.02)
        if (bl.inflation > 0.02) {
          for (let i = 1; i < pts.length; i++) {
            const u = i / (pts.length - 1)
            const sAt = s0 + u * (s1 - s0)
            const taper = smoothstep(0, 0.1, u) * (1 - smoothstep(0.9, 1, u))
            const waist = 1 - bl.waist * Math.exp(-(((sAt - path.lesionS) / 0.09) ** 2))
            const r = (0.014 + (targetRefR * 1.05 - 0.014) * bl.inflation) * waist * Math.max(0.25, taper)
            const w = 2 * r * VESSEL_WIDTH_SCALE * ppu
            const dark = 0.16 + 0.42 * bl.inflation
            lctx.strokeStyle = grayFor(dark * 0.7)
            lctx.lineWidth = Math.max(minW, w)
            lctx.beginPath()
            lctx.moveTo(pts[i - 1][0], pts[i - 1][1])
            lctx.lineTo(pts[i][0], pts[i][1])
            lctx.stroke()
            lctx.strokeStyle = grayFor(dark)
            lctx.lineWidth = Math.max(minW, w * 0.55)
            lctx.stroke()
          }
        } else {
          strokePoly(pts, 2.6 * dpr, 0.26)
        }
        // radiopaque marker bands
        for (const sm of [s0 + 0.03, s1 - 0.03]) {
          const { p: pt, w } = pointAtS(path, sm)
          const { p: pt2, w: w2 } = pointAtS(path, sm + 0.01)
          const a = toScreen(pt, w)
          const b = toScreen(pt2, w2)
          const dx = b[0] - a[0]
          const dy = b[1] - a[1]
          const l = Math.hypot(dx, dy) || 1
          const nx = -dy / l
          const ny = dx / l
          const half = 3.6 * dpr
          lctx.strokeStyle = grayFor(0.9)
          lctx.lineWidth = 2.8 * dpr
          lctx.lineCap = 'butt'
          lctx.beginPath()
          lctx.moveTo(a[0] - nx * half, a[1] - ny * half)
          lctx.lineTo(a[0] + nx * half, a[1] + ny * half)
          lctx.stroke()
          lctx.lineCap = 'round'
        }
      }

      if (devices.stent) {
        const st = devices.stent
        const pts = pathScreen(st.centerS - st.lengthS / 2, st.centerS + st.lengthS / 2, 0.02)
        const r = 0.032 + (targetRefR - 0.032) * st.expansion
        const hw = Math.max(1.8 * dpr, r * VESSEL_WIDTH_SCALE * ppu)
        // a crimped stent is a dense, clearly visible segment on the balloon
        if (st.expansion < 0.25) strokePoly(pts, hw * 2, 0.42 * (1 - st.expansion * 2))
        drawStent(pts, hw, st.expansion < 0.25 ? 0.62 : 0.34)
      }

      // 0.014" coronary guidewire with radiopaque distal tip
      if (devices.wireTipS !== null) {
        const tip = devices.wireTipS
        strokePoly(pathScreen(0, Math.max(0.01, tip - 0.75), 0.04), 1.05 * dpr, 0.5)
        strokePoly(pathScreen(Math.max(0, tip - 0.78), tip, 0.02), 1.6 * dpr, 0.8)
      }

      // Composite radiopaque layer onto the anatomy with realistic focal-spot & scatter blur
      fctx.globalCompositeOperation = 'multiply'
      fctx.filter = `blur(${(1.25 * dpr).toFixed(2)}px)`
      fctx.drawImage(layer, 0, 0)
      fctx.filter = 'none'

      // Quantum mottle (fluoro is noisier than cine)
      fctx.globalCompositeOperation = 'overlay'
      fctx.globalAlpha = isCine ? 0.55 : 0.85
      const tile = noiseTiles[frameNo % noiseTiles.length]
      const pattern = fctx.createPattern(tile, 'repeat')
      if (pattern) {
        fctx.save()
        fctx.translate(Math.random() * 192, Math.random() * 192)
        fctx.scale(dpr * 0.75, dpr * 0.75)
        fctx.fillStyle = pattern
        fctx.fillRect(-400, -400, S / (dpr * 0.75) + 800, S / (dpr * 0.75) + 800)
        fctx.restore()
      }
      fctx.globalAlpha = 1

      // Detector vignette
      fctx.globalCompositeOperation = 'source-over'
      const vg = fctx.createRadialGradient(S / 2, S / 2, S * 0.38, S / 2, S / 2, S * 0.74)
      vg.addColorStop(0, 'rgba(0,0,0,0)')
      vg.addColorStop(1, 'rgba(0,0,0,0.6)')
      fctx.fillStyle = vg
      fctx.fillRect(0, 0, S, S)

      // Recursive temporal filter on fluoroscopy (lag), full frames for cine
      ictx.globalAlpha = isCine ? 1 : 0.62
      ictx.drawImage(frame, ox, oy)
      ictx.globalAlpha = 1

      // ── 3. Dose counters ──
      if (role === 'live' && p.xrayActive) {
        const akRate = isCine ? 1.4 : 0.22
        dose.ak += akRate * dt
        dose.dap += akRate * 8.6 * dt
        dose.fluoroSec += isCine ? 0 : dt
      }
      frameNo++

      // ── 4. On-screen text overlay (DICOM-style corners) ──
      const OW = overlayCanvas.width
      const OH = overlayCanvas.height
      octx.clearRect(0, 0, OW, OH)
      const fs = Math.round(10.5 * dpr)
      octx.font = `${fs}px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace`
      octx.textBaseline = 'top'
      octx.shadowColor = 'rgba(0,0,0,0.9)'
      octx.shadowBlur = 2 * dpr
      octx.fillStyle = '#e6e6e6'
      const lh = fs * 1.3
      const pad = 8 * dpr
      const text = (lines: string[], align: 'left' | 'right', top: boolean) => {
        octx.textAlign = align
        const x = align === 'left' ? pad : OW - pad
        lines.forEach((line, i) => {
          const y = top ? pad + i * lh : OH - pad - (lines.length - i) * lh
          octx.fillText(line, x, y)
        })
      }
      const d = new Date()
      const pad2 = (v: number) => String(v).padStart(2, '0')
      const dateStr = `${pad2(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`
      const timeStr = `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`
      const r = p.report
      text(
        [
          'CARDIOPLUS  CATH LAB 1',
          r.patientName.toUpperCase().slice(0, 28),
          `ID ${r.patientId ? r.patientId.slice(0, 12) : '—'}`,
          `${r.procedureDate}  ${r.accessSite.toUpperCase()}`,
        ],
        'left',
        true
      )
      const fluoroMMSS = `${pad2(Math.floor(dose.fluoroSec / 60))}:${pad2(Math.floor(dose.fluoroSec % 60))}`
      text(
        role === 'live'
          ? [dateStr, timeStr, isCine ? 'CINE  15 f/s' : 'FLUORO  15 p/s  LOW', `Ser ${p.seriesNumber}  Img ${frameNo}`]
          : [dateStr, 'STORED RUN', 'CINE  15 f/s', `Ser ${p.seriesNumber}  Img ${frameNo}`],
        'right',
        true
      )
      text(
        [carmLabel(view), 'FD 20 cm   SID 105 cm', r.operatorName ? `Op: ${r.operatorName.slice(0, 22)}` : 'Op: —'],
        'left',
        false
      )
      if (role === 'live') {
        text(
          [
            isCine ? 'kV 82  mA 640  ms 6.0' : 'kV 74  mA 38   ms 7.0',
            `AK ${dose.ak.toFixed(0)} mGy`,
            `DAP ${dose.dap.toFixed(0)} µGy·m²`,
            `Fluoro ${fluoroMMSS}`,
          ],
          'right',
          false
        )
      }

      // Monitor title / x-ray indicator
      octx.textAlign = 'center'
      octx.font = `bold ${Math.round(10 * dpr)}px ui-sans-serif, system-ui, sans-serif`
      const injecting = inj && inj.tSince > 0 && inj.tSince < inj.duration
      let badge = p.title
      let badgeColor = '#a3a3a3'
      if (role === 'live') {
        if (p.xrayActive) {
          badge = `${p.title} · ${isCine ? (injecting ? '● REC' : 'CINE') : 'X-RAY ON'}`
          badgeColor = isCine && injecting ? '#f87171' : '#fbbf24'
        } else {
          badge = `${p.title} · LIH`
        }
      }
      octx.shadowBlur = 0
      const bw = octx.measureText(badge).width + 14 * dpr
      octx.fillStyle = 'rgba(0,0,0,0.65)'
      octx.fillRect(pad - 4 * dpr, pad + 4 * lh + 4 * dpr, bw, 16 * dpr)
      octx.fillStyle = badgeColor
      octx.fillText(badge, pad - 4 * dpr + bw / 2, pad + 4 * lh + 7 * dpr)
    }
    raf = requestAnimationFrame(loop)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <div ref={wrapRef} className="relative w-full h-full bg-black overflow-hidden select-none">
      <canvas ref={imageRef} className="absolute inset-0 w-full h-full" />
      <canvas ref={overlayRef} className="absolute inset-0 w-full h-full pointer-events-none" />
    </div>
  )
}
