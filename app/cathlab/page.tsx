'use client'

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import {
  Activity,
  Columns2,
  Eye,
  FileText,
  Heart,
  Layers,
  Pause,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Stethoscope,
  Trash2,
  User,
  Wand2,
  Zap,
} from 'lucide-react'
import { toast } from 'sonner'
import { getPatients, getAllCathProcedures } from '@/lib/firestore'
import { useAppUser } from '@/context/AppUserContext'
import { filterPatientsByAccess, filterRecordsByPatients } from '@/lib/accessControl'
import { AHA_CORONARY_SEGMENTS } from '@/lib/interventionalTypes'
import type { CathProcedure, Patient } from '@/lib/types'
import { fullName } from '@/lib/utils'
import {
  ANGIO_PROJECTIONS,
  CLINICAL_PRESETS,
  buildPatientExplanation,
  cathProcedureToVirtualReport,
  getSegmentMeta,
  lesionsToReportText,
  parseCathReportText,
  type AngioProjection,
  type SimulationPhase,
  type VirtualCathLesion,
  type VirtualCathReport,
  type VisualStyle,
} from '@/lib/cathlabSimulator'
import CoronaryAngio3DCanvas from '@/components/cathlab/CoronaryAngio3DCanvas'
import CathLabConsole from '@/components/cathlab/CathLabConsole'
import PciWalkthrough from '@/components/cathlab/PciWalkthrough'
import HeartTerritoryMap from '@/components/cathlab/HeartTerritoryMap'
import { pickTargetLesion } from '@/components/cathlab/FluoroMonitor'
import { CONSOLE_PLAYBACK_S, buildPciSteps, stateToTimeline, timelineToState } from '@/lib/fluoroScene'
import Button from '@/components/ui/Button'

const PHASE_LABELS: { id: SimulationPhase; label: string; short: string }[] = [
  { id: 'pre', label: '1. Pre-Procedure (Baseline)', short: 'Pre-PCI' },
  { id: 'wire', label: '2. Guidewire Crossing', short: 'Wire' },
  { id: 'balloon', label: '3. Balloon & Stent Expansion', short: 'Stenting' },
  { id: 'post', label: '4. Possible Post-PCI View', short: 'Post-PCI' },
]

function VirtualCathlabContent() {
  const searchParams = useSearchParams()
  const paramPatientId = searchParams.get('patientId')
  const paramProcedureId = searchParams.get('procedureId')
  const paramPreset = searchParams.get('preset')
  const paramSplit = searchParams.get('split')
  const { currentUser } = useAppUser()

  // Registry data
  const [patients, setPatients] = useState<Patient[]>([])
  const [procedures, setProcedures] = useState<CathProcedure[]>([])
  const [selectedRecordKey, setSelectedRecordKey] = useState<string>('')

  // Simulation report state
  const initialPreset = (paramPreset && CLINICAL_PRESETS.find(p => p.id === paramPreset)) || CLINICAL_PRESETS[1]
  const [report, setReport] = useState<VirtualCathReport>(initialPreset.report)
  const [reportSource, setReportSource] = useState<'demo' | 'entered' | 'record'>('demo')
  const [counsellingStage, setCounsellingStage] = useState<'planned' | 'after'>('planned')
  const [selectedLesionId, setSelectedLesionId] = useState<string | null>(initialPreset.report.lesions[0]?.id || null)

  // Quick report text parser state
  const [reportText, setReportText] = useState<string>(() => lesionsToReportText(initialPreset.report.lesions))
  // The report box mirrors whichever case is loaded (preset, record or builder edits),
  // except right after the text itself was parsed, so the user's wording is kept.
  const keepTypedTextRef = useRef(false)
  const [inputTab, setInputTab] = useState<'paste' | 'builder' | 'patient'>('paste')

  // 3D Viewport & Animation state
  const [phase, setPhase] = useState<SimulationPhase>('pre')
  const [interventionProgress, setInterventionProgress] = useState<number>(0)
  const [isPlaying, setIsPlaying] = useState<boolean>(false)
  const [visualStyle, setVisualStyle] = useState<VisualStyle>('fluoroscopy')
  const [projection, setProjection] = useState<AngioProjection>('overview')
  const [showHeartSilhouette, setShowHeartSilhouette] = useState<boolean>(true)
  const [patientViewMode, setPatientViewMode] = useState<boolean>(false)
  const [splitView, setSplitView] = useState<boolean>(paramSplit === '1' || paramSplit === 'true')

  const animTimerRef = useRef<number | null>(null)

  // ── Cath lab console: unified procedure timeline (0..1), step-through & scrubbing ──
  const sweepRafRef = useRef<number | null>(null)
  const [sweeping, setSweeping] = useState<boolean>(false)
  const [wording, setWording] = useState<'patient' | 'clinical'>('patient')
  const consoleT = stateToTimeline(phase, interventionProgress)

  const applyConsoleT = useCallback((t: number) => {
    const s = timelineToState(t)
    setSplitView(false) // walkthrough drives the live monitor
    setPhase(s.phase)
    setInterventionProgress(s.progress)
  }, [])

  const stopSweep = useCallback(() => {
    if (sweepRafRef.current !== null) cancelAnimationFrame(sweepRafRef.current)
    sweepRafRef.current = null
    setSweeping(false)
  }, [])

  const sweepTo = useCallback(
    (from: number, to: number, seconds: number) => {
      stopSweep()
      if (to <= from) {
        applyConsoleT(to)
        return
      }
      setIsPlaying(false)
      setSweeping(true)
      let start: number | null = null
      const step = (ts: number) => {
        if (start === null) start = ts
        const k = Math.min(1, (ts - start) / 1000 / seconds)
        applyConsoleT(from + (to - from) * k)
        if (k < 1) {
          sweepRafRef.current = requestAnimationFrame(step)
        } else {
          sweepRafRef.current = null
          setSweeping(false)
        }
      }
      sweepRafRef.current = requestAnimationFrame(step)
    },
    [applyConsoleT, stopSweep]
  )

  useEffect(
    () => () => {
      if (sweepRafRef.current !== null) cancelAnimationFrame(sweepRafRef.current)
    },
    []
  )

  // Load CardioPlus patients & cath procedures
  useEffect(() => {
    let active = true
    async function load() {
      try {
        const [pts, procs] = await Promise.all([getPatients(), getAllCathProcedures()])
        if (!active) return
        const accessiblePts = filterPatientsByAccess(currentUser, pts)
        const accessibleProcs = filterRecordsByPatients(procs, accessiblePts)
        setPatients(accessiblePts)
        setProcedures(accessibleProcs)

        // Auto-load if URL query specifies patientId / procedureId
        if (paramProcedureId) {
          const foundProc = accessibleProcs.find(p => p.id === paramProcedureId)
          if (foundProc) {
            const pt = accessiblePts.find(p => p.id === foundProc.patientId)
            const vr = cathProcedureToVirtualReport(foundProc, pt ? fullName(pt) : 'Patient')
            if (vr.lesions.length > 0) {
              setReport(vr)
              setSelectedLesionId(vr.lesions[0].id)
              setSelectedRecordKey(foundProc.id)
              setInputTab('patient')
              setReportSource('record')
            }
          }
        } else if (paramPatientId) {
          const foundProc = accessibleProcs.find(p => p.patientId === paramPatientId)
          if (foundProc) {
            const pt = accessiblePts.find(p => p.id === paramPatientId)
            const vr = cathProcedureToVirtualReport(foundProc, pt ? fullName(pt) : 'Patient')
            if (vr.lesions.length > 0) {
              setReport(vr)
              setSelectedLesionId(vr.lesions[0].id)
              setSelectedRecordKey(foundProc.id)
              setInputTab('patient')
              setReportSource('record')
            }
          }
        }
      } catch {
        // Non-blocking: demo presets & text parser still work offline
      }
    }
    load()
    return () => {
      active = false
    }
  }, [currentUser, paramPatientId, paramProcedureId])

  // Automated Angioplasty Playback: Pre -> Wire -> Balloon (0..1) -> Post
  useEffect(() => {
    if (!isPlaying) {
      if (animTimerRef.current) cancelAnimationFrame(animTimerRef.current)
      return
    }

    let start: number | null = null
    const TOTAL_MS = 7500

    const step = (ts: number) => {
      if (start === null) start = ts
      const elapsed = ts - start
      const t = Math.min(1, elapsed / TOTAL_MS)

      if (t < 0.2) {
        setPhase('pre')
        setInterventionProgress(0)
      } else if (t < 0.4) {
        setPhase('wire')
        setInterventionProgress(0)
      } else if (t < 0.82) {
        setPhase('balloon')
        setInterventionProgress((t - 0.4) / 0.42)
      } else {
        setPhase('post')
        setInterventionProgress(1)
      }

      if (t < 1) {
        animTimerRef.current = requestAnimationFrame(step)
      } else {
        setIsPlaying(false)
      }
    }

    animTimerRef.current = requestAnimationFrame(step)
    return () => {
      if (animTimerRef.current) cancelAnimationFrame(animTimerRef.current)
    }
  }, [isPlaying])

  const handlePhaseSelect = (nextPhase: SimulationPhase) => {
    setIsPlaying(false)
    setPhase(nextPhase)
    setInterventionProgress(nextPhase === 'post' ? 1 : nextPhase === 'balloon' ? 0.85 : 0)
  }

  const handlePlayAngioplasty = () => {
    if (isPlaying) {
      setIsPlaying(false)
      return
    }
    setPhase('pre')
    setInterventionProgress(0)
    setIsPlaying(true)
  }

  useEffect(() => {
    if (keepTypedTextRef.current) {
      keepTypedTextRef.current = false
      return
    }
    setReportText(lesionsToReportText(report.lesions))
  }, [report.lesions])

  const handleParseReport = () => {
    const parsed = parseCathReportText(reportText)
    if (parsed.length === 0) {
      toast.error(
        'Could not detect coronary segments. Try mentioning LAD, LCx, RCA, LM, D1, OM1, or PDA with % stenosis.'
      )
      return
    }
    keepTypedTextRef.current = true
    setReport(prev => ({
      ...prev,
      patientName: prev.patientName.startsWith('Demo') ? 'Custom Cath/PCI Report' : prev.patientName,
      indication: 'Simulated from Cath/PCI Report',
      lesions: parsed,
    }))
    setSelectedLesionId(parsed[0].id)
    setReportSource('entered')
    setCounsellingStage('planned')
    setPhase('pre')
    setInterventionProgress(0)
    toast.success(`Generated 3D simulation for ${parsed.length} coronary lesion${parsed.length > 1 ? 's' : ''}.`)
  }

  const handleLoadProcedure = (procId: string) => {
    setSelectedRecordKey(procId)
    const proc = procedures.find(p => p.id === procId)
    if (!proc) return
    const pt = patients.find(p => p.id === proc.patientId)
    const vr = cathProcedureToVirtualReport(proc, pt ? fullName(pt) : 'Patient')
    if (vr.lesions.length === 0) {
      toast.warning('This procedure has no lesion records logged yet. Add lesions in the Builder tab.')
    }
    setReport(vr)
    setReportSource('record')
    setCounsellingStage('after')
    setSelectedLesionId(vr.lesions[0]?.id || null)
    setPhase('pre')
    setInterventionProgress(0)
    toast.success(`Loaded Cath/PCI report for ${vr.patientName}`)
  }

  const handleAddLesion = () => {
    setReportSource('entered')
    const newLesion: VirtualCathLesion = {
      id: `lesion-${Date.now()}`,
      segmentNumber: 6,
      segmentName: 'LAD Proximal',
      vessel: 'LAD',
      preStenosisPct: 85,
      postStenosisPct: 0,
      preTimiFlow: 1,
      postTimiFlow: 3,
      calcification: 'None',
      thrombus: false,
      cto: false,
      bifurcation: false,
      treated: true,
      stentType: 'DES',
      stentBrand: 'Drug-Eluting Stent',
      stentDiameterMm: 3.0,
      stentLengthMm: 24,
      deploymentPressureAtm: 14,
    }
    setReport(prev => ({ ...prev, lesions: [...prev.lesions, newLesion] }))
    setSelectedLesionId(newLesion.id)
  }

  const updateLesion = (id: string, patch: Partial<VirtualCathLesion>) => {
    setReportSource('entered')
    setReport(prev => ({
      ...prev,
      lesions: prev.lesions.map(l => {
        if (l.id !== id) return l
        const updated = { ...l, ...patch }
        if (patch.segmentNumber !== undefined) {
          const meta = getSegmentMeta(patch.segmentNumber)
          updated.segmentName = meta.name
          updated.vessel =
            meta.vessel === 'LM' || meta.vessel === 'LAD' || meta.vessel === 'LCx' || meta.vessel === 'RCA'
              ? meta.vessel
              : 'LAD'
        }
        return updated
      }),
    }))
  }

  const removeLesion = (id: string) => {
    setReportSource('entered')
    setReport(prev => {
      const next = prev.lesions.filter(l => l.id !== id)
      if (selectedLesionId === id) setSelectedLesionId(next[0]?.id || null)
      return { ...prev, lesions: next }
    })
  }

  const activeLesion = useMemo(
    () => report.lesions.find(l => l.id === selectedLesionId) || report.lesions[0] || null,
    [report.lesions, selectedLesionId]
  )

  const consoleTarget = useMemo(
    () => pickTargetLesion(report.lesions, selectedLesionId),
    [report.lesions, selectedLesionId]
  )
  const pciSteps = useMemo(() => buildPciSteps(consoleTarget), [consoleTarget])

  // A new case or target lesion restarts the walkthrough
  useEffect(() => {
    stopSweep()
  }, [report, stopSweep])

  const handleNextStep = () => {
    const next = pciSteps.find(s => s.t > consoleT + 0.004)
    if (!next) return
    sweepTo(consoleT, next.t, Math.max(1.6, (next.t - consoleT) * CONSOLE_PLAYBACK_S))
  }

  const handlePrevStep = () => {
    stopSweep()
    const prev = [...pciSteps].reverse().find(s => s.t < consoleT - 0.004)
    applyConsoleT(prev ? prev.t : 0)
  }

  const handleConsolePlayPause = () => {
    if (sweeping) {
      stopSweep()
      return
    }
    const from = consoleT >= 0.999 ? 0 : consoleT
    sweepTo(from, 1, (1 - from) * CONSOLE_PLAYBACK_S)
  }

  const summaryStats = useMemo(() => {
    const knownNarrowings = report.lesions.filter(l => reportSource === 'demo' || l.preStenosisRecorded).map(l => l.preStenosisPct)
    return {
      maxPreStenosis: knownNarrowings.length ? Math.max(...knownNarrowings) : null,
      stentCount: report.lesions.filter(l => l.treated && (l.stentType === 'DES' || l.stentType === 'BMS')).length,
    }
  }, [report.lesions, reportSource])

  return (
    <div className="space-y-4">
      {/* ── Top Header ── */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 bg-slate-900/80 border border-blue-500/20 rounded-2xl p-4">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-rose-500 to-amber-500 flex items-center justify-center shadow-lg shadow-rose-500/20">
            <Heart className="w-5 h-5 text-white" />
          </div>
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg font-bold text-white tracking-tight">
                Virtual Cathlab — 3D Coronary Angio &amp; PCI Simulator
              </h1>
              <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                Three.js Real-Time Flow
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Interactive pre- and post-PCI coronary blood flow visualization for cardiologist-to-patient consultation.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Split Pre | Post View Toggle */}
          <button
            onClick={() => {
              setIsPlaying(false)
              setSplitView(v => !v)
            }}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-all ${
              splitView
                ? 'bg-sky-500/20 text-sky-300 border-sky-500/40'
                : 'bg-slate-800/80 text-slate-300 border-white/10 hover:text-white'
            }`}
          >
            <Columns2 className="w-3.5 h-3.5" />
            {splitView ? 'Split Pre | Post: ON' : 'Split Pre | Post'}
          </button>

          {/* Patient View vs Cardiologist View */}
          <button
            onClick={() => setPatientViewMode(v => !v)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 border transition-all ${
              patientViewMode
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-800/80 text-slate-300 border-white/10 hover:text-white'
            }`}
          >
            {patientViewMode ? <User className="w-3.5 h-3.5" /> : <Stethoscope className="w-3.5 h-3.5" />}
            {patientViewMode ? 'Patient Education View' : 'Cardiologist Studio'}
          </button>

          {/* 3D Clinical vs Fluoroscopy */}
          <div className="flex rounded-xl bg-slate-950/80 border border-white/10 p-0.5">
            <button
              onClick={() => {
                stopSweep()
                setVisualStyle('clinical3d')
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                visualStyle === 'clinical3d' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
            >
              3D Model
            </button>
            <button
              onClick={() => {
                setIsPlaying(false)
                setVisualStyle('fluoroscopy')
              }}
              className={`px-2.5 py-1 rounded-lg text-xs font-medium transition-colors ${
                visualStyle === 'fluoroscopy'
                  ? 'bg-slate-200 text-slate-950 font-semibold'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              Cath Lab Console
            </button>
          </div>

          {visualStyle === 'clinical3d' && (
            <button
              onClick={() => setShowHeartSilhouette(v => !v)}
              className={`px-2.5 py-1.5 rounded-xl text-xs font-medium border transition-colors flex items-center gap-1 ${
                showHeartSilhouette
                  ? 'bg-rose-500/15 text-rose-300 border-rose-500/30'
                  : 'bg-slate-800/70 text-slate-400 border-white/10'
              }`}
              title="Toggle translucent 3D heart silhouette"
            >
              <Eye className="w-3.5 h-3.5" />
              Heart Shell
            </button>
          )}
        </div>
      </div>

      <div className="rounded-2xl border border-amber-500/25 bg-slate-900/80 p-4 space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-bold text-white">Counselling moment</span>
          <button onClick={() => setCounsellingStage('planned')} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${counsellingStage === 'planned' ? 'bg-amber-500 text-slate-950' : 'bg-slate-800 text-slate-300'}`}>Before procedure · possible plan</button>
          <button onClick={() => setCounsellingStage('after')} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${counsellingStage === 'after' ? 'bg-emerald-600 text-white' : 'bg-slate-800 text-slate-300'}`}>After procedure · findings</button>
          <span className="ml-auto text-[11px] text-amber-200">{reportSource === 'record' ? 'Loaded clinical record' : reportSource === 'demo' ? 'Demonstration case' : 'Entered text · verify against source'}</span>
        </div>
        <p className="text-xs text-slate-300">
          {counsellingStage === 'planned'
            ? 'The artery and treatment shown are possibilities for discussion. Angiography and the cardiologist determine the actual findings and treatment; a stent is not guaranteed.'
            : reportSource === 'record'
              ? 'Review the source procedure report before explaining the result. This visual reconstruction is illustrative, and missing measurements must not be interpreted as normal.'
              : 'This is an illustrative outcome, not a verified result for a patient. Use a completed procedure report for actual findings.'}
        </p>
      </div>

      {/* ── Main Grid: Left Report/Builder + Right 3D Viewport ── */}
      <div className={`grid gap-4 ${patientViewMode ? 'grid-cols-1' : 'grid-cols-1 xl:grid-cols-12'}`}>
        {/* Left Panel: Cath/PCI Report Input (hidden in Patient Education Mode) */}
        {!patientViewMode && (
          <div className="xl:col-span-4 space-y-4">
            {/* Presets Strip */}
            <div className="bg-slate-900/80 border border-white/10 rounded-2xl p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  Clinical Case Presets
                </span>
                <span className="text-[10px] text-slate-400">1-Click Demo</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {CLINICAL_PRESETS.map(preset => (
                  <button
                    key={preset.id}
                    onClick={() => {
                      setReport(preset.report)
                      setReportSource('demo')
                      setCounsellingStage('planned')
                      setSelectedLesionId(preset.report.lesions[0]?.id || null)
                      setPhase('pre')
                      setInterventionProgress(0)
                      setIsPlaying(false)
                    }}
                    className="text-left p-2 rounded-xl bg-slate-950/70 hover:bg-slate-800/80 border border-white/10 hover:border-blue-500/40 transition-all"
                  >
                    <p className="text-[11px] font-semibold text-white truncate">{preset.label}</p>
                    <span className="text-[10px] text-amber-300 font-mono">{preset.badge}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Input Tabs: Paste Report | Lesion Builder | Load Patient */}
            <div className="bg-slate-900/80 border border-white/10 rounded-2xl p-4 space-y-3">
              <div className="grid grid-cols-3 gap-1 bg-slate-950/80 p-1 rounded-xl border border-white/10">
                <button
                  onClick={() => setInputTab('paste')}
                  className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
                    inputTab === 'paste' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <FileText className="w-3 h-3" /> Paste Report
                </button>
                <button
                  onClick={() => setInputTab('builder')}
                  className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
                    inputTab === 'builder' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <Layers className="w-3 h-3" /> Lesions ({report.lesions.length})
                </button>
                <button
                  onClick={() => setInputTab('patient')}
                  className={`py-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
                    inputTab === 'patient' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'
                  }`}
                >
                  <User className="w-3 h-3" /> Patient DB
                </button>
              </div>

              {/* Tab 1: Paste & Parse Cath/PCI Report */}
              {inputTab === 'paste' && (
                <div className="space-y-2.5">
                  <label className="block text-[11px] font-medium text-slate-300">
                    Enter or paste patient Cath / PCI report findings:
                  </label>
                  <textarea
                    rows={5}
                    value={reportText}
                    onChange={e => setReportText(e.target.value)}
                    placeholder="e.g. LAD proximal 90% stenosis, TIMI 1 flow, stented with 3.0 x 24 mm DES, post 0%, TIMI 3 flow. RCA mid 85% calcified lesion, post 5%, 3.5x28mm DES."
                    className="w-full rounded-xl bg-slate-950/90 border border-white/15 px-3 py-2.5 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-blue-500"
                  />
                  <Button
                    onClick={handleParseReport}
                    className="w-full bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white text-xs font-bold py-2 flex items-center justify-center gap-1.5"
                  >
                    <Wand2 className="w-3.5 h-3.5" />
                    Parse Report &amp; Generate 3D Simulation
                  </Button>
                  <p className="text-[10px] text-slate-400 leading-relaxed">
                    Supports LM, LAD (prox/mid/dist), D1, D2, LCx, OM1, OM2, RCA (prox/mid/dist), PDA, PLB, % stenosis,
                    TIMI 0–3, DES/POBA, and stent dimensions (mm).
                  </p>
                </div>
              )}

              {/* Tab 2: Structured Lesion & Stent Builder */}
              {inputTab === 'builder' && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-slate-200">Coronary Lesions</span>
                    <button
                      onClick={handleAddLesion}
                      className="px-2.5 py-1 rounded-lg bg-blue-600/20 hover:bg-blue-600/30 text-blue-300 border border-blue-500/30 text-[11px] font-semibold flex items-center gap-1"
                    >
                      <Plus className="w-3 h-3" /> Add Lesion
                    </button>
                  </div>

                  {/* Lesion Selector Pills */}
                  <div className="flex flex-wrap gap-1.5">
                    {report.lesions.map(l => (
                      <button
                        key={l.id}
                        onClick={() => setSelectedLesionId(l.id)}
                        className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all ${
                          activeLesion?.id === l.id
                            ? 'bg-rose-500/20 text-rose-200 border-rose-500/50'
                            : 'bg-slate-950/70 text-slate-400 border-white/10 hover:text-white'
                        }`}
                      >
                        {l.segmentName} ({l.preStenosisPct}%→{l.postStenosisPct}
                        %)
                      </button>
                    ))}
                  </div>

                  {activeLesion && (
                    <div className="space-y-2.5 pt-2 border-t border-white/10">
                      <div className="flex items-center justify-between gap-2">
                        <select
                          value={activeLesion.segmentNumber}
                          onChange={e =>
                            updateLesion(activeLesion.id, {
                              segmentNumber: Number(e.target.value),
                            })
                          }
                          className="flex-1 rounded-lg bg-slate-950 border border-white/15 px-2.5 py-1.5 text-xs text-white"
                        >
                          {AHA_CORONARY_SEGMENTS.map(seg => (
                            <option key={seg.number} value={seg.number}>
                              AHA #{seg.number}: {seg.name}
                            </option>
                          ))}
                        </select>
                        <button
                          onClick={() => removeLesion(activeLesion.id)}
                          className="p-1.5 rounded-lg bg-rose-500/15 text-rose-400 hover:bg-rose-500/25"
                          title="Remove lesion"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="grid grid-cols-2 gap-2.5">
                        <div>
                          <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                            <span>Pre-Stenosis</span>
                            <span className="font-mono font-bold text-rose-400">{activeLesion.preStenosisPct}%</span>
                          </div>
                          <input
                            type="range"
                            min={10}
                            max={100}
                            value={activeLesion.preStenosisPct}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                preStenosisPct: Number(e.target.value),
                              })
                            }
                            className="w-full accent-rose-500"
                          />
                        </div>
                        <div>
                          <div className="flex justify-between text-[11px] text-slate-300 mb-1">
                            <span>Post-Stenosis</span>
                            <span className="font-mono font-bold text-emerald-400">
                              {activeLesion.postStenosisPct}%
                            </span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={activeLesion.postStenosisPct}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                postStenosisPct: Number(e.target.value),
                              })
                            }
                            className="w-full accent-emerald-500"
                          />
                        </div>
                      </div>

                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Pre-PCI TIMI Flow</label>
                          <select
                            value={activeLesion.preTimiFlow}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                preTimiFlow: Number(e.target.value) as 0 | 1 | 2 | 3,
                              })
                            }
                            className="w-full rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-xs text-white"
                          >
                            <option value={0}>TIMI 0 (Occluded)</option>
                            <option value={1}>TIMI 1 (Faint trickle)</option>
                            <option value={2}>TIMI 2 (Sluggish)</option>
                            <option value={3}>TIMI 3 (Normal)</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Post-PCI TIMI Flow</label>
                          <select
                            value={activeLesion.postTimiFlow}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                postTimiFlow: Number(e.target.value) as 0 | 1 | 2 | 3,
                              })
                            }
                            className="w-full rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-xs text-white"
                          >
                            <option value={0}>TIMI 0</option>
                            <option value={1}>TIMI 1</option>
                            <option value={2}>TIMI 2</option>
                            <option value={3}>TIMI 3 (Restored)</option>
                          </select>
                        </div>
                      </div>

                      <div className="grid grid-cols-3 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Device</label>
                          <select
                            value={activeLesion.stentType}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                stentType: e.target.value as VirtualCathLesion['stentType'],
                                treated: e.target.value !== 'None',
                              })
                            }
                            className="w-full rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-xs text-white"
                          >
                            <option value="DES">DES Stent</option>
                            <option value="BMS">BMS Stent</option>
                            <option value="DCB">DCB</option>
                            <option value="POBA">POBA</option>
                            <option value="None">Medical</option>
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Dia (mm)</label>
                          <input
                            type="number"
                            step={0.25}
                            min={1.5}
                            max={5.5}
                            value={activeLesion.stentDiameterMm}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                stentDiameterMm: Number(e.target.value),
                              })
                            }
                            className="w-full rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-xs text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-400 mb-1">Len (mm)</label>
                          <input
                            type="number"
                            step={2}
                            min={8}
                            max={60}
                            value={activeLesion.stentLengthMm}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                stentLengthMm: Number(e.target.value),
                              })
                            }
                            className="w-full rounded-lg bg-slate-950 border border-white/15 px-2 py-1 text-xs text-white"
                          />
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] text-slate-300">
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={
                              activeLesion.calcification === 'Severe' || activeLesion.calcification === 'Moderate'
                            }
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                calcification: e.target.checked ? 'Severe' : 'None',
                              })
                            }
                            className="accent-amber-500"
                          />
                          Calcified
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeLesion.thrombus}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                thrombus: e.target.checked,
                              })
                            }
                            className="accent-rose-500"
                          />
                          Thrombus
                        </label>
                        <label className="flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeLesion.bifurcation}
                            onChange={e =>
                              updateLesion(activeLesion.id, {
                                bifurcation: e.target.checked,
                              })
                            }
                            className="accent-blue-500"
                          />
                          Bifurcation
                        </label>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Tab 3: Load Patient Cath/PCI Record from Firestore */}
              {inputTab === 'patient' && (
                <div className="space-y-2.5">
                  <label className="block text-[11px] font-medium text-slate-300">
                    Load Logged Patient Cath / PCI Report:
                  </label>
                  {procedures.length === 0 ? (
                    <p className="text-xs text-slate-400 bg-slate-950/60 p-3 rounded-xl border border-white/10">
                      No Cath/PCI procedures found in your accessible registry. Use Paste Report or Clinical Presets
                      above.
                    </p>
                  ) : (
                    <select
                      value={selectedRecordKey}
                      onChange={e => handleLoadProcedure(e.target.value)}
                      className="w-full rounded-xl bg-slate-950 border border-white/15 px-3 py-2 text-xs text-white"
                    >
                      <option value="">— Select Patient Procedure —</option>
                      {procedures.map(proc => {
                        const pt = patients.find(p => p.id === proc.patientId)
                        const ptName = pt ? fullName(pt) : `Patient #${proc.patientId.slice(0, 6)}`
                        const dt = proc.procedureDate ? proc.procedureDate.slice(0, 10) : ''
                        return (
                          <option key={proc.id} value={proc.id}>
                            {ptName} • {proc.procedureType} ({dt})
                          </option>
                        )
                      })}
                    </select>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Right / Main Panel: 3D Coronary Angio Viewport + Pre/Post Controls */}
        <div className={`${patientViewMode ? 'col-span-1' : 'xl:col-span-8'} space-y-3`}>
          {/* Cath Lab Console (fluoroscopy) or 3D Canvas (Single Interactive / Pre-Post Split) */}
          {visualStyle === 'fluoroscopy' ? (
            <CathLabConsole
              report={report}
              phase={phase}
              progress={interventionProgress}
              xrayActive={sweeping}
              projection={projection}
              onProjectionChange={setProjection}
              selectedLesionId={selectedLesionId}
              splitView={splitView}
            />
          ) : splitView ? (
            <div className="space-y-2">
              {/* Shared Camera Projection Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-900/70 border border-white/10 rounded-xl px-3 py-2">
                <span className="text-[11px] font-semibold text-sky-300 flex items-center gap-1.5">
                  <Columns2 className="w-3.5 h-3.5" />
                  Illustrative Before and After Coronary Comparison
                </span>
                <div className="flex flex-wrap gap-1">
                  {ANGIO_PROJECTIONS.map(proj => (
                    <button
                      key={proj.id}
                      onClick={() => setProjection(proj.id)}
                      className={`px-2 py-1 rounded-lg text-[10px] font-semibold border transition-all ${
                        projection === proj.id
                          ? 'bg-blue-600/90 text-white border-blue-400'
                          : 'bg-slate-950/75 text-slate-300 border-white/10 hover:text-white'
                      }`}
                    >
                      {proj.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Left: Pre-PCI */}
                <div className="relative h-[420px] lg:h-[500px] rounded-2xl border border-rose-500/35 bg-slate-950 overflow-hidden shadow-2xl">
                  <CoronaryAngio3DCanvas
                    lesions={report.lesions}
                    phase="pre"
                    interventionProgress={0}
                    visualStyle={visualStyle}
                    projection={projection}
                    showHeartSilhouette={showHeartSilhouette}
                    selectedLesionId={selectedLesionId}
                    onSelectLesion={id => setSelectedLesionId(id)}
                  />
                  <div className="pointer-events-none absolute top-3 left-3 px-3 py-1.5 rounded-xl bg-rose-950/90 border border-rose-500/40 backdrop-blur-md">
                    <p className="text-[11px] font-bold text-rose-200 uppercase tracking-wide">
                      PRE-PROCEDURE (Baseline)
                    </p>
                    <p className="text-[10px] text-rose-300/90 font-mono">
                      {summaryStats.maxPreStenosis == null ? 'Narrowing not recorded' : `Max listed narrowing: ${summaryStats.maxPreStenosis}%`}
                    </p>
                  </div>
                </div>

                {/* Right: Post-PCI */}
                <div className="relative h-[420px] lg:h-[500px] rounded-2xl border border-emerald-500/35 bg-slate-950 overflow-hidden shadow-2xl">
                  <CoronaryAngio3DCanvas
                    lesions={report.lesions}
                    phase="post"
                    interventionProgress={1}
                    visualStyle={visualStyle}
                    projection={projection}
                    showHeartSilhouette={showHeartSilhouette}
                    selectedLesionId={selectedLesionId}
                    onSelectLesion={id => setSelectedLesionId(id)}
                  />
                  <div className="pointer-events-none absolute top-3 left-3 px-3 py-1.5 rounded-xl bg-emerald-950/90 border border-emerald-500/40 backdrop-blur-md">
                    <p className="text-[11px] font-bold text-emerald-200 uppercase tracking-wide">
                      {counsellingStage === 'planned' ? 'POSSIBLE RESULT · SIMULATION' : 'AFTER PROCEDURE · ILLUSTRATION'}
                    </p>
                    <p className="text-[10px] text-emerald-300/90 font-mono">
                      {counsellingStage === 'planned' ? 'Possible treatment' : 'Review recorded result'} · {summaryStats.stentCount} depicted stent{summaryStats.stentCount === 1 ? '' : 's'}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="relative h-[460px] lg:h-[540px] rounded-2xl border border-blue-500/20 bg-slate-950 overflow-hidden shadow-2xl">
              <CoronaryAngio3DCanvas
                lesions={report.lesions}
                phase={phase}
                interventionProgress={interventionProgress}
                visualStyle={visualStyle}
                projection={projection}
                showHeartSilhouette={showHeartSilhouette}
                selectedLesionId={selectedLesionId}
                onSelectLesion={id => setSelectedLesionId(id)}
              />

              {/* Top-Right Angiographic Camera Projections */}
              <div className="absolute top-3 right-3 flex flex-wrap gap-1 max-w-[340px] justify-end">
                {ANGIO_PROJECTIONS.map(proj => (
                  <button
                    key={proj.id}
                    onClick={() => setProjection(proj.id)}
                    className={`px-2 py-1 rounded-lg text-[10px] font-semibold backdrop-blur-md border transition-all ${
                      projection === proj.id
                        ? 'bg-blue-600/90 text-white border-blue-400'
                        : 'bg-slate-900/75 text-slate-300 border-white/10 hover:text-white'
                    }`}
                  >
                    {proj.label}
                  </button>
                ))}
              </div>

              {/* Bottom-Left Live Hemodynamic HUD */}
              <div className="absolute bottom-3 left-3 right-3 flex flex-col sm:flex-row items-stretch sm:items-end justify-between gap-2 pointer-events-none">
                <div className="pointer-events-auto bg-slate-950/85 backdrop-blur-md border border-white/15 rounded-xl px-3.5 py-2.5 flex items-center gap-4">
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Active Stage</p>
                    <p className="text-xs font-bold text-white">{PHASE_LABELS.find(p => p.id === phase)?.label}</p>
                  </div>
                  <div className="h-7 w-px bg-white/10" />
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Narrowing</p>
                    <p className="text-xs font-bold font-mono">
                      <span className="text-rose-400">{summaryStats.maxPreStenosis == null ? 'Not recorded' : `Up to ${summaryStats.maxPreStenosis}% listed`}</span>
                    </p>
                  </div>
                  <div className="hidden md:block h-7 w-px bg-white/10" />
                  <div className="hidden md:block">
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Stents</p>
                    <p className="text-xs font-bold text-sky-300 font-mono">{summaryStats.stentCount} depicted</p>
                  </div>
                </div>

                {/* Quick Pre ↔ Post Toggle */}
                <div className="pointer-events-auto flex items-center gap-1.5 bg-slate-950/85 backdrop-blur-md border border-white/15 rounded-xl p-1">
                  <button
                    onClick={() => handlePhaseSelect('pre')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      phase === 'pre' ? 'bg-rose-600 text-white shadow-md' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    Pre-PCI (Blocked)
                  </button>
                  <button
                    onClick={() => handlePhaseSelect('post')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
                      phase === 'post' ? 'bg-emerald-600 text-white shadow-md' : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {counsellingStage === 'planned' ? 'Possible result' : 'After PCI'}
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* ── Step-by-step PCI walkthrough (console) / Angioplasty timeline (3D) ── */}
          {visualStyle === 'fluoroscopy' ? (
            <PciWalkthrough
              steps={pciSteps}
              t={consoleT}
              playing={sweeping}
              wording={wording}
              onWordingChange={setWording}
              onPlayPause={handleConsolePlayPause}
              onReset={() => {
                stopSweep()
                applyConsoleT(0)
              }}
              onJump={t => {
                stopSweep()
                applyConsoleT(t)
              }}
              onNext={handleNextStep}
              onPrev={handlePrevStep}
              onScrub={t => {
                stopSweep()
                applyConsoleT(t)
              }}
            />
          ) : (
            <div className="bg-slate-900/80 border border-white/10 rounded-2xl p-3.5 flex flex-col md:flex-row items-center justify-between gap-3">
              <div className="flex items-center gap-2 w-full md:w-auto">
                <Button
                  onClick={handlePlayAngioplasty}
                  className="bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-slate-950 font-bold text-xs px-4 py-2 flex items-center gap-1.5"
                >
                  {isPlaying ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isPlaying ? 'Pause Simulation' : 'Play Angioplasty'}
                </Button>
                <button
                  onClick={() => handlePhaseSelect('pre')}
                  className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300"
                  title="Reset to Pre-Procedure"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-4 gap-1.5 w-full md:flex-1">
                {PHASE_LABELS.map(item => (
                  <button
                    key={item.id}
                    onClick={() => handlePhaseSelect(item.id)}
                    className={`py-2 px-2 rounded-xl text-[11px] font-semibold border transition-all text-center ${
                      phase === item.id
                        ? 'bg-blue-600/25 text-blue-200 border-blue-500/60'
                        : 'bg-slate-950/70 text-slate-400 border-white/10 hover:text-white'
                    }`}
                  >
                    {item.short}
                  </button>
                ))}
              </div>
            </div>
          )}

          <HeartTerritoryMap
            lesion={activeLesion}
            lesions={report.lesions}
            dominance={report.dominance}
            phase={phase}
            progress={interventionProgress}
          />

          <section className="grid gap-2 sm:grid-cols-3" aria-label="Counselling prompts">
            {(counsellingStage === 'planned' ? [
              ['Why consider PCI?', 'The cardiologist should explain the expected benefit for this patient, such as symptom relief or urgent restoration of supply during a heart attack.'],
              ['What might change?', 'Angiography may show a different artery or no suitable PCI target. Treatment may be medicines, PCI, or surgical review. The stent type and size are decided in the lab.'],
              ['What should be discussed?', 'Review patient-specific bleeding, contrast, kidney, allergy and procedural risks, available alternatives, and the need for medicines after a stent.'],
            ] : [
              ['What was found?', 'Confirm the culprit artery, actual narrowing, flow grade, and whether other lesions remain in the signed procedure report.'],
              ['What was done?', 'Confirm balloons, stents, final angiogram, and any complications from the actual procedure record.'],
              ['What happens next?', 'Review the clinician’s medication and follow-up plan, access-site advice, symptoms requiring urgent help, and heart function imaging.'],
            ]).map(([title, body]) => (
              <div key={title} className="rounded-xl border border-white/10 bg-slate-900/80 p-3">
                <h3 className="text-xs font-bold text-white">{title}</h3>
                <p className="mt-1 text-[11px] leading-relaxed text-slate-300">{body}</p>
              </div>
            ))}
          </section>

          {/* ── Clinician-led counselling summary ── */}
          <div className="bg-slate-900/80 border border-white/10 rounded-2xl p-4 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity className="w-4 h-4 text-emerald-400" />
                  {counsellingStage === 'planned' ? 'Possible plan' : 'Procedure explanation'} — {report.patientName}
                </h2>
                <p className="text-[11px] text-slate-400">
                  {report.indication} • {report.accessSite} Access
                </p>
              </div>
              <span className="text-[11px] px-2.5 py-1 rounded-full bg-amber-500/15 text-amber-200 border border-amber-500/30 font-semibold self-start sm:self-auto">{counsellingStage === 'planned' ? 'Hypothetical sequence' : reportSource === 'record' ? 'Check source report' : 'Illustrative outcome'}</span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {report.lesions.map(lesion => (
                  <button type="button"
                    key={lesion.id}
                    onClick={() => setSelectedLesionId(lesion.id)}
                    className={`text-left cursor-pointer rounded-xl p-3 border transition-all space-y-2 ${
                      activeLesion?.id === lesion.id
                        ? 'bg-slate-800/80 border-blue-500/50'
                        : 'bg-slate-950/60 border-white/10 hover:border-white/25'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-white flex items-center gap-1.5">
                        <Zap className="w-3.5 h-3.5 text-amber-400" />
                        {lesion.segmentName}
                      </span>
                      <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-blue-500/15 text-blue-300">
                        {counsellingStage === 'planned' ? 'Possible PCI target' : reportSource === 'record' && lesion.deviceRecorded ? `${lesion.stentType} documented` : 'Illustrative'}
                      </span>
                    </div>

                    <p className="text-[11px] text-slate-300 leading-relaxed">{buildPatientExplanation(lesion, counsellingStage, reportSource === 'record')}</p>
                    {counsellingStage === 'after' && reportSource === 'record' && (
                      <p className="text-[10px] text-slate-400">Recorded: {lesion.preStenosisRecorded ? `${lesion.preStenosisPct}% initial narrowing` : 'initial narrowing unavailable'} · {lesion.postStenosisRecorded ? `${lesion.postStenosisPct}% residual narrowing` : 'residual narrowing unavailable'} · {lesion.postTimiRecorded ? `TIMI ${lesion.postTimiFlow}` : 'final TIMI unavailable'}</p>
                    )}
                  </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function VirtualCathlabPage() {
  return (
    <Suspense
      fallback={
        <div className="flex items-center justify-center h-[60vh] text-sm text-slate-400">
          Initializing 3D Virtual Cathlab…
        </div>
      }
    >
      <VirtualCathlabContent />
    </Suspense>
  )
}
