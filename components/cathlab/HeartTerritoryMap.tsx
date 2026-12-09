'use client'

import React, { useEffect, useMemo, useState } from 'react'
import dynamic from 'next/dynamic'
import type { SimulationPhase, VirtualCathLesion, VirtualCathReport } from '@/lib/cathlabSimulator'
import {
  REGION_RV,
  SEGMENT_NAMES,
  STATE_AT_RISK,
  STATE_REPERFUSED,
  STATE_SUPPLIED,
  computeRegionStates,
  possibleWallSegments,
} from '@/lib/heartTerritory'
import { GRADE_AKINETIC, GRADE_COLOR, GRADE_LABEL, abnormalWalls, efCategory, simulatedEF, wallMotionGrades, wmsi, type EchoStage } from '@/lib/echoModel'
import type { HeartView } from '@/components/cathlab/HeartTerritory3D'

export { possibleWallSegments }

const HeartTerritory3D = dynamic(() => import('@/components/cathlab/HeartTerritory3D'), { ssr: false })
const ArteryStentCutaway3D = dynamic(() => import('@/components/cathlab/ArteryStentCutaway3D'), { ssr: false })
const EchoWallMotion = dynamic(() => import('@/components/cathlab/EchoWallMotion'), { ssr: false })

const STATE_STYLE = {
  [STATE_AT_RISK]: { label: 'Ischaemic territory', chip: 'bg-fuchsia-950/60 border-fuchsia-400/40 text-fuchsia-200' },
  [STATE_REPERFUSED]: { label: 'Reperfused', chip: 'bg-rose-400/15 border-rose-300/40 text-rose-100' },
  [STATE_SUPPLIED]: { label: 'Supplied, not flow-limiting', chip: 'bg-slate-500/15 border-slate-400/30 text-slate-300' },
} as const

const STAGE_TEXT: Record<EchoStage, { label: string; chip: string }> = {
  baseline: { label: 'Baseline · before PCI', chip: 'border-amber-400/40 bg-amber-500/10 text-amber-200' },
  occlusion: { label: 'Balloon inflated · transient ischaemia', chip: 'border-rose-400/50 bg-rose-500/15 text-rose-200' },
  followup: { label: 'Expected at follow-up', chip: 'border-emerald-400/40 bg-emerald-500/10 text-emerald-200' },
  unchanged: { label: 'Post-PCI result not recorded', chip: 'border-slate-400/30 bg-slate-500/10 text-slate-300' },
}

const EF_TONE = (ef: number) => (ef >= 53 ? 'text-emerald-300' : ef >= 41 ? 'text-amber-300' : ef >= 30 ? 'text-orange-300' : 'text-rose-300')

const listJoin = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** Plain-language line the cardiologist can read out while showing the echo. */
function patientNote(stage: EchoStage, grade: number[], vessels: string[], blocked: boolean, ef: number, efPre: number, efPost: number) {
  const walls = abnormalWalls(grade)
  const worst = walls.reduce((m, w) => Math.max(m, w.worst), 1)
  const where = listJoin(walls.map(w => w.plain))
  const be = walls.length > 1 ? 'are' : 'is'
  const verb = worst >= GRADE_AKINETIC ? `${be} not squeezing` : `${be} squeezing weakly`
  const them = walls.length > 1 ? 'them' : 'it'
  const artery = vessels.length > 1 ? `the ${listJoin(vessels)} arteries supplying ${them} are` : vessels.length ? `the ${vessels[0]} supplying ${them} is` : `the artery supplying ${them} is`
  if (stage === 'occlusion')
    return `While the balloon is inflated the artery is closed for a few seconds, so the ${where} ${verb} and the pumping strength dips to about ${ef}%. It comes back when the balloon is let down.`
  if (stage === 'followup')
    return `With the artery open, heart muscle that is still alive usually recovers over the next weeks to months. Expected pumping strength (ejection fraction) at follow-up: about ${efPost}%, from ${efPre}% before the procedure.`
  if (stage === 'unchanged')
    return `The final result for this artery is not recorded, so no recovery is shown — the walls are drawn as before the procedure (ejection fraction about ${ef}%).`
  if (!walls.length) return `All walls of the heart move normally on this simulation; pumping strength (ejection fraction) is about ${ef}%.`
  return `The ${where} ${verb} because ${artery} ${blocked ? 'blocked' : 'narrowed'}. The heart's pumping strength (ejection fraction) is about ${ef}% — normal is 53% or more.`
}

interface Props {
  lesion: VirtualCathLesion | null
  lesions?: VirtualCathLesion[]
  dominance: VirtualCathReport['dominance']
  phase?: SimulationPhase
  progress?: number
}

export default function HeartTerritoryMap({ lesion, lesions, dominance, phase = 'pre', progress = 0 }: Props) {
  const [showAllLesions, setShowAllLesions] = useState(true)
  const [heartView, setHeartView] = useState<HeartView>('anterior')
  const [hovered, setHovered] = useState<number | null>(null)

  const activeList = useMemo(() => {
    if (showAllLesions && lesions && lesions.length > 0) return lesions
    return lesion ? [lesion] : []
  }, [showAllLesions, lesions, lesion])

  const regions = useMemo(() => computeRegionStates(activeList, dominance, phase, progress, lesion?.id ?? null), [activeList, dominance, phase, progress, lesion])
  const targetId = lesion?.id ?? null
  const wm = useMemo(() => wallMotionGrades(activeList, dominance, phase, progress, targetId), [activeList, dominance, phase, progress, targetId])
  const echo = useMemo(() => {
    const pre = wallMotionGrades(activeList, dominance, 'pre', 0, targetId)
    const post = wallMotionGrades(activeList, dominance, 'post', 1, targetId)
    return { efPre: Math.round(simulatedEF(pre.grade)), efPost: Math.round(simulatedEF(post.grade)), postStage: post.stage }
  }, [activeList, dominance, targetId])
  const ef = Math.round(simulatedEF(wm.grade))
  const score = wmsi(wm.grade)
  const culprits = useMemo(
    () => Array.from(new Set(activeList.filter(l => l.preStenosisPct >= 70 || l.preTimiFlow <= 2).map(l => l.vessel))),
    [activeList]
  )
  const blocked = activeList.some(l => (l.preStenosisPct >= 70 || l.preTimiFlow <= 2) && (l.preStenosisPct >= 100 || l.preTimiFlow === 0))
  const note = patientNote(wm.stage, wm.grade, culprits, blocked, ef, echo.efPre, echo.efPost)

  // turn the heart to face the ischaemic wall whenever a different case is loaded
  const caseKey = (lesions ?? []).map(l => l.id).join('|')
  useEffect(() => {
    const pre = computeRegionStates(lesions && lesions.length ? lesions : lesion ? [lesion] : [], dominance, 'pre', 0, null).state
    const hit = (segs: number[]) => segs.some(s => pre[s] === STATE_AT_RISK)
    setHeartView(hit([1, 2, 7, 8, 13, 14, 17]) ? 'anterior' : hit([3, 4, 9, 10, 15]) ? 'inferior' : hit([5, 6, 11, 12, 16]) ? 'lateral' : 'anterior')
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseKey, dominance])
  const stElevation = wm.stage === 'occlusion' ? 0.5 : wm.stage === 'baseline' && activeList.some(l => !l.cto && l.preTimiFlow <= 1) ? 0.3 : 0

  const involved = (nums: number[]) => {
    let best = 0
    nums.forEach(n => (best = Math.max(best, regions.state[n])))
    return best
  }
  const ecg = [
    { wall: 'Septal', leads: 'V1 V2', state: involved([2, 3, 8, 9, 14]) },
    { wall: 'Anterior', leads: 'V3 V4', state: involved([1, 7, 13, 17]) },
    { wall: 'Lateral', leads: 'I aVL V5 V6', state: involved([5, 6, 11, 12, 16]) },
    { wall: 'Inferior', leads: 'II III aVF', state: involved([4, 10, 15]) },
    { wall: 'RV', leads: 'V4R', state: regions.state[REGION_RV] },
  ]

  const atRisk = regions.state.filter((s, i) => s === STATE_AT_RISK && i >= 1 && i <= 17).length
  const reperf = regions.state.filter((s, i) => s === STATE_REPERFUSED && i >= 1 && i <= 17).length
  const anyRisk = atRisk > 0
  const hoveredName = hovered === null ? null : hovered === REGION_RV ? 'RV free wall' : `#${hovered} ${SEGMENT_NAMES[hovered - 1]}`
  const hoveredGrade = hovered === null ? 1 : (wm.grade[hovered] ?? 1)
  const showChange = echo.efPost !== echo.efPre

  return (
    <section className="space-y-4 rounded-2xl border border-white/10 bg-slate-900/85 p-4" aria-label="Myocardial territory, wall motion and stent mechanics">
      {/* Header */}
      <div className="flex flex-col justify-between gap-3 border-b border-white/10 pb-3 sm:flex-row sm:items-center">
        <div>
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-bold text-white">
            Myocardial Territory, Wall Motion &amp; Stent Mechanics
            <span
              className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${
                anyRisk ? STATE_STYLE[STATE_AT_RISK].chip : reperf ? STATE_STYLE[STATE_REPERFUSED].chip : 'border-white/15 text-slate-300'
              }`}
            >
              {anyRisk ? `${atRisk} of 17 LV segments ischaemic` : reperf ? `${reperf} segments reperfused` : 'No flow-limiting lesion'}
            </span>
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            Coronary territories on the beating heart, the matching 2D echo wall motion and ejection fraction, and a histological cutaway of the target lesion — all driven
            by the case loaded above.
          </p>
        </div>
        {lesions && lesions.length > 1 && (
          <div className="flex self-start rounded-xl border border-white/10 bg-slate-950/80 p-0.5 sm:self-auto">
            {[
              [true, `All lesions (${lesions.length})`],
              [false, 'Selected only'],
            ].map(([v, label]) => (
              <button
                key={String(v)}
                onClick={() => setShowAllLesions(v as boolean)}
                className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors ${showAllLesions === v ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
        {/* 3D heart */}
        <div className="relative h-[470px] overflow-hidden rounded-xl border border-white/10 bg-[radial-gradient(ellipse_at_50%_38%,#1d2742_0%,#0c1222_55%,#060912_100%)] lg:col-span-12">
          <div className="absolute inset-0">
            <HeartTerritory3D
              regions={regions}
              lesions={activeList}
              targetLesionId={targetId}
              phase={phase}
              progress={progress}
              view={heartView}
              hoveredRegion={hovered}
              onHoverRegion={setHovered}
              grades={wm.grade}
            />
          </div>
          <div className="pointer-events-none absolute left-3 top-3">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">Epicardial territory</p>
            <p className="text-[10px] text-slate-500">Drag to rotate · hover a wall for its segment</p>
          </div>
          <div className="absolute right-3 top-3 flex rounded-lg border border-white/10 bg-black/50 p-0.5 text-[10px] backdrop-blur">
            {(['anterior', 'lateral', 'inferior'] as HeartView[]).map(v => (
              <button
                key={v}
                onClick={() => setHeartView(v)}
                className={`rounded px-2 py-0.5 font-semibold capitalize ${heartView === v ? 'bg-white/15 text-white' : 'text-slate-400 hover:text-white'}`}
              >
                {v}
              </button>
            ))}
          </div>
          <div className="pointer-events-none absolute bottom-3 left-3 right-3 flex flex-col gap-1.5">
            <div className="flex flex-wrap gap-1">
              {ecg.map(e => {
                const style = e.state ? STATE_STYLE[e.state as 1 | 2 | 3] : null
                return (
                  <span
                    key={e.wall}
                    title={`${e.wall} wall — ECG leads ${e.leads}`}
                    className={`rounded-md border px-1.5 py-0.5 text-[9.5px] backdrop-blur ${style ? style.chip : 'border-white/10 bg-black/40 text-slate-500'}`}
                  >
                    <b className="font-semibold">{e.wall}</b> <span className="font-mono opacity-80">{e.leads}</span>
                  </span>
                )
              })}
            </div>
            <div className="flex flex-wrap gap-x-3 gap-y-1 self-start rounded-lg border border-white/10 bg-black/50 px-2.5 py-1.5 text-[10px] text-slate-300 backdrop-blur">
              <span className="flex items-center gap-1.5">
                <i className="h-2.5 w-2.5 rounded-sm bg-[#4a1d47] ring-1 ring-fuchsia-300/40" /> Ischaemic · darker = akinetic
              </span>
              <span className="flex items-center gap-1.5">
                <i className="h-2.5 w-2.5 rounded-sm bg-[#ee8f9c]" /> Reperfused · healthy
              </span>
              <span className="flex items-center gap-1.5">
                <i className="h-2.5 w-2.5 rounded-sm bg-[#e3c27d]" /> Epicardial fat
              </span>
              <span className="flex items-center gap-1.5">
                <i className="h-[3px] w-3 rounded bg-red-600" /> Artery
              </span>
              <span className="flex items-center gap-1.5">
                <i className="h-[3px] w-3 rounded bg-blue-600" /> Vein
              </span>
            </div>
          </div>
        </div>

        {/* 2D echo */}
        <div className="flex flex-col gap-2.5 rounded-xl border border-white/10 bg-slate-950/70 p-3 lg:col-span-12">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">2D echo · regional wall motion</p>
            <p className="h-4 truncate text-[10px]" style={{ color: hoveredName ? GRADE_COLOR[hoveredGrade] : undefined }}>
              {hoveredName ? `${hoveredName} · ${GRADE_LABEL[hoveredGrade]}` : ''}
            </p>
          </div>

          <EchoWallMotion grades={wm.grade} hovered={hovered} onHover={setHovered} stElevation={stElevation} />

          <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2">
            <div className="flex flex-col gap-2 rounded-lg border border-white/10 bg-slate-900/70 px-3 py-2.5">
              <div className="flex items-start gap-3">
                <div className="shrink-0">
                  <p className="whitespace-nowrap text-[9px] font-semibold uppercase tracking-[0.14em] text-slate-500">LVEF (biplane)</p>
                  <p className={`font-mono text-3xl font-bold leading-none ${EF_TONE(ef)}`}>
                    {ef}
                    <span className="text-base">%</span>
                  </p>
                  <p className="mt-0.5 text-[10px] text-slate-400">{efCategory(ef)}</p>
                </div>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-semibold ${STAGE_TEXT[wm.stage].chip}`}>{STAGE_TEXT[wm.stage].label}</span>
                  <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-slate-300">
                    <span>
                      Pre-PCI <b className={`font-mono ${EF_TONE(echo.efPre)}`}>{echo.efPre}%</b>
                    </span>
                    {showChange && (
                      <>
                        <span className="text-slate-500">→</span>
                        <span>
                          Follow-up <b className={`font-mono ${EF_TONE(echo.efPost)}`}>{echo.efPost}%</b>
                        </span>
                      </>
                    )}
                    {!showChange && echo.postStage === 'unchanged' && <span className="text-slate-500">no recovery shown — post result not recorded</span>}
                  </div>
                  <p className="font-mono text-[10px] text-slate-500">WMSI {score.toFixed(2)} · 1.00 = normal</p>
                </div>
              </div>
              <div className="flex flex-wrap gap-x-3 gap-y-1 border-t border-white/5 pt-1.5 text-[9.5px] text-slate-400">
                {[1, 2, 3].map(g => (
                  <span key={g} className="flex items-center gap-1">
                    <i className="h-[3px] w-3 rounded" style={{ background: GRADE_COLOR[g] }} /> {GRADE_LABEL[g]}
                  </span>
                ))}
                <span className="flex items-center gap-1">
                  <i className="h-0 w-3 border-t border-dashed border-slate-400" /> End-diastolic outline
                </span>
              </div>
            </div>

            <p className="rounded-lg border border-sky-400/20 bg-sky-500/5 px-3 py-2.5 text-[11.5px] leading-relaxed text-sky-100/90">
              <span className="mb-0.5 block text-[10px] font-semibold uppercase tracking-[0.14em] text-sky-300">Explaining to the patient</span>
              {note}
            </p>
          </div>
        </div>

        {/* Cutaway */}
        <div className="lg:col-span-12">
          <div className="mb-1.5 flex items-baseline justify-between px-0.5">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-slate-300">
              Lesion cutaway{lesion ? ` · ${lesion.segmentName}` : ''}
              {lesion && (
                <span className="ml-2 font-normal normal-case tracking-normal text-slate-500">
                  {lesion.preStenosisRecorded !== false ? `${lesion.preStenosisPct}% stenosis · ` : ''}
                  {lesion.calcification !== 'None' ? `${lesion.calcification.toLowerCase()} calcification · ` : ''}
                  {lesion.thrombus ? 'thrombus · ' : ''}
                  {lesion.stentType !== 'None' && lesion.deviceRecorded !== false
                    ? `${lesion.stentType} ${Number.isInteger(lesion.stentDiameterMm * 10) ? lesion.stentDiameterMm.toFixed(1) : lesion.stentDiameterMm.toFixed(2)} × ${lesion.stentLengthMm} mm`
                    : 'device not recorded'}
                </span>
              )}
            </p>
            <p className="text-[10px] text-slate-500">Drag to tilt</p>
          </div>
          <div className="h-[340px] w-full">
            <ArteryStentCutaway3D lesion={lesion} phase={phase} progress={progress} />
          </div>
        </div>
      </div>

      <p className="rounded-xl border border-white/5 bg-slate-950/50 p-3 text-[11px] text-slate-400">
        Illustrative simulation · {dominance} dominance — not a measured echocardiogram. Territories follow the usual AHA coronary assignment and vary between
        patients. Wall motion is inferred from the angiographic findings; recovery after PCI assumes viable (stunned or hibernating) myocardium and may take weeks
        to months, while infarcted muscle does not recover.
      </p>
    </section>
  )
}
