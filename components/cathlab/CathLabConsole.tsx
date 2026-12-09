'use client'

import React, { useMemo, useRef } from 'react'
import type { AngioProjection, SimulationPhase, VirtualCathReport } from '@/lib/cathlabSimulator'
import {
  CARM_VIEWS,
  buildDevicePath,
  carmLabel,
  createCardiacClock,
  deviceStateAt,
  systemOfSegment,
} from '@/lib/fluoroScene'
import FluoroMonitor, { pickTargetLesion } from '@/components/cathlab/FluoroMonitor'
import HemodynamicStrip from '@/components/cathlab/HemodynamicStrip'

interface CathLabConsoleProps {
  report: VirtualCathReport
  phase: SimulationPhase
  progress: number
  xrayActive: boolean
  projection: AngioProjection
  onProjectionChange: (p: AngioProjection) => void
  selectedLesionId: string | null
  splitView: boolean
}

const PROJECTION_ORDER: AngioProjection[] = ['overview', 'ap_cranial', 'lao_cranial', 'rao_caudal', 'lao_rca']

export default function CathLabConsole({
  report,
  phase,
  progress,
  xrayActive,
  projection,
  onProjectionChange,
  selectedLesionId,
  splitView,
}: CathLabConsoleProps) {
  const clockRef = useRef(createCardiacClock())
  const target = pickTargetLesion(report.lesions, selectedLesionId)
  const system = target ? systemOfSegment(target.segmentNumber) : 'left'

  const device = useMemo(() => {
    const path = buildDevicePath(target ? target.segmentNumber : 7)
    return deviceStateAt(phase, progress, path, target)
  }, [phase, progress, target])

  const info = {
    patientName: report.patientName,
    patientId: report.patientId,
    procedureDate: report.procedureDate,
    operatorName: report.operatorName,
    accessSite: report.accessSite,
  }
  const common = {
    lesions: report.lesions,
    projection,
    targetLesionId: target?.id ?? null,
    report: info,
    clock: clockRef.current,
  }

  return (
    <div className="rounded-2xl border border-neutral-800 bg-neutral-950 overflow-hidden shadow-2xl">
      {/* Console status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-neutral-900 border-b border-neutral-800">
        <div className="flex items-center gap-2.5 min-w-0">
          <span
            className={`flex items-center gap-1.5 px-2 py-0.5 rounded text-[10px] font-bold tracking-wider ${
              xrayActive
                ? 'bg-amber-400 text-black shadow-[0_0_12px_rgba(251,191,36,0.6)]'
                : 'bg-neutral-800 text-neutral-500'
            }`}
            title="Radiation indicator"
          >
            <span className={`w-1.5 h-1.5 rounded-full ${xrayActive ? 'bg-black animate-pulse' : 'bg-neutral-600'}`} />
            SIMULATED X-RAY
          </span>
          <span className="text-[11px] font-semibold text-neutral-300 tracking-wide whitespace-nowrap">
            {system === 'right' ? 'RCA · JR4 6F' : 'LCA · EBU 3.5 6F'}
          </span>
          <span className="text-[11px] text-neutral-400 truncate">
            {splitView ? 'Comparison — stored diagnostic run vs. final run' : device.step}
          </span>
          {!splitView && device.pressureAtm > 0.4 && (
            <span className="px-2 py-0.5 rounded bg-sky-500/15 border border-sky-500/40 text-[10px] font-mono font-bold text-sky-300 whitespace-nowrap">
              INDEFLATOR {device.pressureAtm.toFixed(0)} atm
            </span>
          )}
        </div>
        <div className="flex flex-wrap gap-1">
          {PROJECTION_ORDER.map(id => (
            <button
              key={id}
              onClick={() => onProjectionChange(id)}
              className={`px-2 py-0.5 rounded text-[10px] font-mono font-semibold border transition-colors ${
                projection === id
                  ? 'bg-neutral-200 text-black border-neutral-200'
                  : 'bg-black text-neutral-400 border-neutral-700 hover:text-white'
              }`}
            >
              {carmLabel(CARM_VIEWS[id])}
            </button>
          ))}
        </div>
      </div>

      {/* Dual monitors */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-1 bg-neutral-900 p-1">
        <div className="h-[340px] md:h-[420px] lg:h-[470px] rounded-sm overflow-hidden border border-neutral-800">
          {splitView ? (
            <FluoroMonitor
              {...common}
              role="reference"
              title="PRE-PCI · SIMULATION"
              phase="pre"
              progress={0}
              xrayActive={false}
              seriesNumber={2}
            />
          ) : (
            <FluoroMonitor
              {...common}
              role="live"
              title="SIMULATION"
              phase={phase}
              progress={progress}
              xrayActive={xrayActive}
              seriesNumber={phase === 'post' ? 7 : phase === 'pre' ? 2 : 4}
            />
          )}
        </div>
        <div className="h-[340px] md:h-[420px] lg:h-[470px] rounded-sm overflow-hidden border border-neutral-800">
          {splitView ? (
            <FluoroMonitor
              {...common}
              role="reference"
              title="POST-PCI · SIMULATION"
              phase="post"
              progress={1}
              xrayActive={false}
              seriesNumber={7}
            />
          ) : (
            <FluoroMonitor
              {...common}
              role="reference"
              title="SIMULATED · PRE-PCI"
              phase="pre"
              progress={0}
              xrayActive={false}
              seriesNumber={2}
            />
          )}
        </div>
      </div>

      {/* Synthetic teaching waveform, not a patient measurement */}
      <div className="h-[118px] border-t border-neutral-800">
        <HemodynamicStrip
          phase={splitView ? 'post' : phase}
          progress={splitView ? 1 : progress}
          clock={clockRef.current}
        />
      </div>
    </div>
  )
}
