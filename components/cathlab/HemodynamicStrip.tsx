'use client'

import React, { useEffect, useRef } from 'react'
import type { SimulationPhase } from '@/lib/cathlabSimulator'
import { advanceClock, aorticShape, ecgValue, ischemiaLevel, vitalsAt, type CardiacClock } from '@/lib/fluoroScene'

interface HemodynamicStripProps {
  phase: SimulationPhase
  progress: number
  clock: CardiacClock
}

const SWEEP_PX_PER_S = 105
const NUMERIC_W = 200

/** Sweeping ECG (lead II) + aortic pressure from the guide catheter, as on the cath lab hemodynamic monitor. */
export default function HemodynamicStrip({ phase, progress, clock }: HemodynamicStripProps) {
  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const propsRef = useRef({ phase, progress, clock })
  propsRef.current = { phase, progress, clock }

  useEffect(() => {
    const wrap = wrapRef.current
    const canvas = canvasRef.current
    if (!wrap || !canvas) return
    const ctx = canvas.getContext('2d')!
    let dpr = 1
    let W = 0
    let H = 0
    let x = 0
    let prevEcg: number | null = null
    let prevAo: number | null = null
    let lastNow: number | null = null
    let prevPhi: number | null = null
    let lastNumeric = 0
    const vit = { ...vitalsAt('pre', 0), st: 0 }

    const resize = () => {
      dpr = Math.min(2, window.devicePixelRatio || 1)
      W = Math.round(wrap.clientWidth * dpr)
      H = Math.round(wrap.clientHeight * dpr)
      canvas.width = W
      canvas.height = H
      x = 0
      prevEcg = null
      prevAo = null
    }
    resize()
    const ro = new ResizeObserver(resize)
    ro.observe(wrap)

    let raf = 0
    const loop = (nowMs: number) => {
      raf = requestAnimationFrame(loop)
      const p = propsRef.current
      const target = vitalsAt(p.phase, p.progress)
      const isch = ischemiaLevel(p.phase, p.progress)
      p.clock.hr = vit.hr
      advanceClock(p.clock, nowMs)
      const now = nowMs / 1000
      const dt = lastNow === null ? 0 : Math.min(0.1, now - lastNow)
      lastNow = now
      const k = 1 - Math.exp(-dt * 1.5)
      vit.hr += (target.hr - vit.hr) * k
      vit.sys += (target.sys - vit.sys) * k
      vit.dia += (target.dia - vit.dia) * k
      vit.st += (isch - vit.st) * k

      const waveW = W - NUMERIC_W * dpr
      const laneH = H / 2
      const ecgAt = (phi: number) =>
        laneH * 0.62 - (ecgValue(phi, vit.st * 0.55) + (Math.random() - 0.5) * 0.012) * laneH * 0.48
      const aoAt = (phi: number) =>
        H - 6 * dpr - ((vit.dia + (vit.sys - vit.dia) * aorticShape(phi)) / 160) * (laneH - 12 * dpr)

      // Sub-sample between animation frames (~3 ms) so the narrow QRS spike is never skipped
      const phiNow = p.clock.beats + p.clock.phi
      const phiFrom = prevPhi === null || phiNow < prevPhi ? phiNow : prevPhi
      prevPhi = phiNow
      const nx = x + dt * SWEEP_PX_PER_S * dpr
      const sub = Math.max(1, Math.ceil(dt / 0.003))
      // erase bar ahead of the sweep
      ctx.clearRect(x + 1, 0, Math.min(16 * dpr, waveW - x), H)
      ctx.lineWidth = 1.6 * dpr
      ctx.lineJoin = 'round'
      const ecgPts: [number, number][] = []
      const aoPts: [number, number][] = []
      for (let i = 1; i <= sub; i++) {
        const f = i / sub
        const phi = phiFrom + (phiNow - phiFrom) * f
        ecgPts.push([x + (nx - x) * f, ecgAt(phi)])
        aoPts.push([x + (nx - x) * f, aoAt(phi)])
      }
      if (prevEcg !== null && prevAo !== null) {
        const strokeTrace = (color: string, start: number, pts: [number, number][]) => {
          ctx.strokeStyle = color
          ctx.beginPath()
          ctx.moveTo(x, start)
          pts.forEach(([px, py]) => ctx.lineTo(px, py))
          ctx.stroke()
        }
        strokeTrace('#4ade80', prevEcg, ecgPts)
        strokeTrace('#f87171', prevAo, aoPts)
      }
      prevEcg = ecgPts[ecgPts.length - 1][1]
      prevAo = aoPts[aoPts.length - 1][1]
      x = nx
      if (x >= waveW) {
        x = 0
        prevEcg = null
        prevAo = null
      }

      // Numerics column (refresh ~4 Hz)
      if (now - lastNumeric > 0.25) {
        lastNumeric = now
        const x0 = waveW
        ctx.clearRect(x0, 0, W - x0, H)
        ctx.fillStyle = 'rgba(255,255,255,0.08)'
        ctx.fillRect(x0, 0, 1 * dpr, H)
        const sys = Math.round(vit.sys)
        const dia = Math.round(vit.dia)
        const map = Math.round(dia + (sys - dia) / 3)
        const st = Math.round(vit.st * 2.4 * 10) / 10
        const col = (label: string, value: string, sub: string, color: string, cx: number, top: number) => {
          ctx.textAlign = 'left'
          ctx.textBaseline = 'top'
          ctx.fillStyle = color
          ctx.globalAlpha = 0.75
          ctx.font = `600 ${9 * dpr}px ui-sans-serif, system-ui, sans-serif`
          ctx.fillText(label, cx, top)
          ctx.globalAlpha = 1
          ctx.font = `600 ${22 * dpr}px ui-monospace, Menlo, monospace`
          ctx.fillText(value, cx, top + 11 * dpr)
          ctx.font = `${9 * dpr}px ui-monospace, Menlo, monospace`
          ctx.globalAlpha = 0.85
          ctx.fillText(sub, cx, top + 36 * dpr)
          ctx.globalAlpha = 1
        }
        col(
          'HR  bpm',
          String(Math.round(vit.hr)),
          `ST II ${st >= 0 ? '+' : ''}${st.toFixed(1)} mm`,
          st >= 1 ? '#fbbf24' : '#4ade80',
          x0 + 10 * dpr,
          6 * dpr
        )
        col('SpO₂ %', '98', 'Pleth OK', '#22d3ee', x0 + 112 * dpr, 6 * dpr)
        col('Ao  mmHg', `${sys}/${dia}`, `(${map})  guide`, '#f87171', x0 + 10 * dpr, laneH + 4 * dpr)
      }
    }
    raf = requestAnimationFrame(loop)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [])

  return (
    <div className="relative h-full w-full bg-black">
      {/* faint monitor grid */}
      <div
        className="absolute inset-0 opacity-[0.08]"
        style={{
          backgroundImage:
            'linear-gradient(to right, #22c55e 1px, transparent 1px), linear-gradient(to bottom, #22c55e 1px, transparent 1px)',
          backgroundSize: '20px 20px',
        }}
      />
      <span className="pointer-events-none absolute left-2 top-1 text-[9px] font-semibold text-green-400/80">II</span>
      <span className="pointer-events-none absolute left-2 top-1/2 mt-0.5 text-[9px] font-semibold text-red-400/80">
        Ao 0–160
      </span>
      <div ref={wrapRef} className="absolute inset-0">
        <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" />
      </div>
      <span className="pointer-events-none absolute z-10 right-2 bottom-1 rounded bg-black/80 px-1.5 py-0.5 text-[9px] font-bold tracking-wide text-amber-300">SYNTHETIC WAVEFORM · NOT PATIENT DATA</span>
    </div>
  )
}
