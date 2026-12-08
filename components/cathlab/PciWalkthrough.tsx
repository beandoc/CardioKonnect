'use client'

import React from 'react'
import { ChevronLeft, ChevronRight, Pause, Play, RotateCcw, Stethoscope, User } from 'lucide-react'
import type { PciTeachingStep } from '@/lib/fluoroScene'

interface PciWalkthroughProps {
  steps: PciTeachingStep[]
  /** console timeline position 0..1 */
  t: number
  playing: boolean
  wording: 'patient' | 'clinical'
  onWordingChange: (w: 'patient' | 'clinical') => void
  onPlayPause: () => void
  onReset: () => void
  onJump: (t: number) => void
  onNext: () => void
  onPrev: () => void
  onScrub: (t: number) => void
}

export function currentStepIndex(steps: PciTeachingStep[], t: number): number {
  let idx = 0
  steps.forEach((s, i) => {
    if (t >= s.t - 0.004) idx = i
  })
  return idx
}

/** Step-by-step PCI explanation controls for the cath lab console. */
export default function PciWalkthrough({
  steps,
  t,
  playing,
  wording,
  onWordingChange,
  onPlayPause,
  onReset,
  onJump,
  onNext,
  onPrev,
  onScrub,
}: PciWalkthroughProps) {
  const idx = currentStepIndex(steps, t)
  const step = steps[idx]
  const atEnd = idx === steps.length - 1 && t >= step.t - 0.004

  return (
    <div className="bg-slate-900/80 border border-white/10 rounded-2xl p-3.5 space-y-3">
      {/* Transport + wording toggle */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          onClick={onPlayPause}
          className="px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-bold text-xs flex items-center gap-1.5"
        >
          {playing ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
          {playing ? 'Pause' : t > 0.001 && t < 0.999 ? 'Resume Procedure' : 'Play Full PCI'}
        </button>
        <button
          onClick={onReset}
          className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
          title="Back to start"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>
        <div className="h-6 w-px bg-white/10 mx-1" />
        <button
          onClick={onPrev}
          disabled={idx === 0 && t <= step.t + 0.004}
          className="px-2.5 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-xs font-semibold flex items-center gap-1"
        >
          <ChevronLeft className="w-3.5 h-3.5" /> Prev
        </button>
        <button
          onClick={onNext}
          disabled={atEnd}
          className="px-3 py-2 rounded-xl bg-blue-600 hover:bg-blue-500 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-1"
          title="Animate to the next step and pause there"
        >
          Next step <ChevronRight className="w-3.5 h-3.5" />
        </button>
        <div className="ml-auto flex rounded-xl bg-slate-950/80 border border-white/10 p-0.5">
          <button
            onClick={() => onWordingChange('patient')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
              wording === 'patient' ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <User className="w-3 h-3" /> Patient words
          </button>
          <button
            onClick={() => onWordingChange('clinical')}
            className={`px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center gap-1 ${
              wording === 'clinical' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
            }`}
          >
            <Stethoscope className="w-3 h-3" /> Clinical
          </button>
        </div>
      </div>

      {/* Step chips */}
      <div className="flex gap-1 overflow-x-auto pb-0.5">
        {steps.map((s, i) => (
          <button
            key={s.id}
            onClick={() => onJump(s.t)}
            className={`flex-1 min-w-[92px] py-1.5 px-2 rounded-lg text-[11px] font-semibold border text-center transition-all ${
              i === idx
                ? 'bg-blue-600/25 text-blue-100 border-blue-500/60'
                : i < idx
                  ? 'bg-slate-800/70 text-slate-300 border-white/10'
                  : 'bg-slate-950/70 text-slate-500 border-white/10 hover:text-white'
            }`}
          >
            <span className="text-[9px] opacity-70 mr-1">{i + 1}</span>
            {s.label}
          </button>
        ))}
      </div>

      {/* Scrubber */}
      <div className="relative">
        <input
          type="range"
          min={0}
          max={1000}
          value={Math.round(t * 1000)}
          onChange={e => onScrub(Number(e.target.value) / 1000)}
          className="w-full accent-amber-400 cursor-pointer"
          aria-label="Procedure timeline"
        />
        <div className="relative h-2 -mt-1">
          {steps.map(s => (
            <span
              key={s.id}
              className="absolute top-0 w-px h-2 bg-slate-500"
              style={{
                left: `calc(${(s.t * 100).toFixed(2)}% + ${(0.5 - s.t) * 14}px)`,
              }}
            />
          ))}
        </div>
      </div>

      {/* Caption */}
      <div className="rounded-xl bg-slate-950/70 border border-white/10 px-4 py-3">
        <p className="text-[10px] uppercase tracking-wider text-amber-300 font-semibold">
          Step {idx + 1} of {steps.length} · {step.label}
        </p>
        <p className={`mt-1 text-slate-100 leading-relaxed ${wording === 'patient' ? 'text-sm' : 'text-[13px]'}`}>
          {wording === 'patient' ? step.patient : step.clinical}
        </p>
      </div>
    </div>
  )
}
