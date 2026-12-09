/**
 * cathlabSimulator.ts
 *
 * Clinical data model, Cath/PCI text report parser, presets, and patient-education
 * summaries for the Three.js Virtual Cathlab 3D Coronary Angiography & PCI Simulator.
 */

import { AHA_CORONARY_SEGMENTS, type CathProcedure, type LesionRecord } from '@/lib/interventionalTypes'

export type SimulationPhase = 'pre' | 'wire' | 'balloon' | 'post'
export type VisualStyle = 'clinical3d' | 'fluoroscopy'
export type AngioProjection = 'overview' | 'ap_cranial' | 'lao_cranial' | 'rao_caudal' | 'lao_rca'

export interface VirtualCathLesion {
  id: string
  segmentNumber: number // AHA 1-16
  segmentName: string
  vessel: 'LM' | 'LAD' | 'LCx' | 'RCA'
  preStenosisPct: number // 0-100
  postStenosisPct: number // 0-100
  preTimiFlow: 0 | 1 | 2 | 3
  postTimiFlow: 0 | 1 | 2 | 3
  calcification: 'None' | 'Mild' | 'Moderate' | 'Severe'
  thrombus: boolean
  cto: boolean
  bifurcation: boolean
  treated: boolean
  stentType: 'DES' | 'BMS' | 'DCB' | 'POBA' | 'None'
  stentBrand?: string
  stentDiameterMm: number
  stentLengthMm: number
  deploymentPressureAtm: number
  preStenosisRecorded?: boolean
  postStenosisRecorded?: boolean
  preTimiRecorded?: boolean
  postTimiRecorded?: boolean
  deviceRecorded?: boolean
  /** false when the deployment pressure was not in the source report */
  pressureRecorded?: boolean
}

export interface VirtualCathReport {
  patientName: string
  patientId?: string
  procedureId?: string
  procedureDate: string
  indication: string
  accessSite: string
  dominance: 'Right' | 'Left' | 'Co-dominant' | 'Unknown'
  operatorName?: string
  lesions: VirtualCathLesion[]
}

export const ANGIO_PROJECTIONS: { id: AngioProjection; label: string; sub: string }[] = [
  { id: 'overview', label: '3D Interactive', sub: 'Free Orbit' },
  { id: 'ap_cranial', label: 'AP Cranial', sub: 'LM / LAD' },
  { id: 'lao_cranial', label: 'LAO Cranial', sub: 'Spider / Diag' },
  { id: 'rao_caudal', label: 'RAO Caudal', sub: 'LCx / OM' },
  { id: 'lao_rca', label: 'LAO 45°', sub: 'RCA / PDA' },
]

export function getSegmentMeta(segmentNumber: number) {
  return (
    AHA_CORONARY_SEGMENTS.find(s => s.number === segmentNumber) ||
    AHA_CORONARY_SEGMENTS.find(s => s.number === 6)!
  )
}

function normalizeVessel(v: string): 'LM' | 'LAD' | 'LCx' | 'RCA' {
  if (v === 'LM' || v === 'LAD' || v === 'LCx' || v === 'RCA') return v
  return 'LAD'
}

/**
 * Converts a stored CardioPlus CathProcedure into a VirtualCathReport for 3D simulation.
 */
export function cathProcedureToVirtualReport(
  proc: CathProcedure,
  patientName = 'Patient'
): VirtualCathReport {
  const devices = proc.devices || []
  const lesions: VirtualCathLesion[] = (proc.lesions || []).map((l: LesionRecord, idx: number) => {
    const seg = getSegmentMeta(l.segmentNumber || 6)
    const linkedDevice =
      devices.find(d => l.deviceIds?.includes(d.id) || d.targetSegment === l.segmentNumber) ||
      l.devices?.[0]

    const pre = Math.max(0, Math.min(100, l.preStenosisPct ?? 80))
    const post = Math.max(0, Math.min(100, l.postStenosisPct ?? pre))
    const treated = l.treated === true || Boolean(linkedDevice) || (l.postStenosisPct != null && post < pre)

    return {
      id: l.id || `lesion-${idx + 1}`,
      segmentNumber: seg.number,
      segmentName: l.segmentName || seg.name,
      vessel: normalizeVessel(l.vessel || seg.vessel),
      preStenosisPct: pre,
      postStenosisPct: post,
      preTimiFlow: l.preTimiFlow ?? (pre >= 99 ? 0 : pre >= 90 ? 1 : pre >= 70 ? 2 : 3),
      postTimiFlow: l.postTimiFlow ?? l.preTimiFlow ?? (pre >= 99 ? 0 : pre >= 90 ? 1 : pre >= 70 ? 2 : 3),
      calcification: l.calcification || 'None',
      thrombus: (l.thrombusGrade ?? 0) >= 2,
      cto: Boolean(l.cto || l.chronicTotalOcclusion || pre === 100),
      bifurcation: Boolean(l.bifurcation),
      treated,
      stentType: !treated
        ? 'None'
        : !linkedDevice
          ? 'None'
          : linkedDevice?.type === 'BMS'
          ? 'BMS'
          : linkedDevice?.type === 'DCB'
            ? 'DCB'
            : linkedDevice?.type === 'POBA'
              ? 'POBA'
              : 'DES',
      stentBrand: linkedDevice ? `${linkedDevice.make || ''} ${linkedDevice.model || ''}`.trim() : 'DES',
      stentDiameterMm: linkedDevice?.diameterMm || l.referenceVesselDiameterMm || 3.0,
      stentLengthMm: linkedDevice?.lengthMm || l.lesionLengthMm || 24,
      deploymentPressureAtm: linkedDevice?.deploymentPressureAtm || 14,
      pressureRecorded: linkedDevice?.deploymentPressureAtm != null,
      preStenosisRecorded: l.preStenosisPct != null,
      postStenosisRecorded: l.postStenosisPct != null,
      preTimiRecorded: l.preTimiFlow != null,
      postTimiRecorded: l.postTimiFlow != null,
      deviceRecorded: Boolean(linkedDevice),
    }
  })

  return {
    patientName,
    patientId: proc.patientId,
    procedureId: proc.id,
    procedureDate: (proc.procedureDate || proc.procedureDateTime || '').slice(0, 10),
    indication: proc.clinicalIndication || proc.presentation || 'Indication not recorded',
    accessSite: proc.accessSite || 'Not recorded',
    dominance: proc.dominance === 'Codominant' ? 'Co-dominant' : proc.dominance || 'Unknown',
    operatorName: proc.operatorName,
    lesions,
  }
}

/**
 * Smart Cath/PCI Report Text Parser:
 * Allows a cardiologist to paste or type a free-text Cath/PCI report summary
 * and automatically generates structured 3D lesions, TIMI flows, and stent specs.
 *
 * Examples supported:
 *  - "LAD proximal 90% stenosis, TIMI 1 flow, stented with 3.0 x 24 mm DES, post 0%, TIMI 3"
 *  - "RCA mid 95% calcified CTO, post 10%, 3.5x28mm Xience"
 *  - "LCx OM1 80% -> 0%, POBA 2.5x15"
 */
export function parseCathReportText(text: string): VirtualCathLesion[] {
  const lines = text
    .split(/\n|;|(?=\b(?:LM|Left Main|LAD|LCx|LCX|RCA|D1|D2|OM1|OM2|PDA|PLB)\b)/gi)
    .map(s => s.trim())
    .filter(s => s.length > 4)

  const parsed: VirtualCathLesion[] = []

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const lower = line.toLowerCase()

    // Identify AHA segment
    let segmentNumber = 0
    if (/\b(left\s*main|lmca|lm)\b/i.test(line)) {
      segmentNumber = 5
    } else if (/\b(d1|first\s*diag|diagonal\s*1)\b/i.test(line)) {
      segmentNumber = 9
    } else if (/\b(d2|second\s*diag|diagonal\s*2)\b/i.test(line)) {
      segmentNumber = 10
    } else if (/\b(lad)\b/i.test(line)) {
      if (/dist|apic/i.test(lower)) segmentNumber = 8
      else if (/mid/i.test(lower)) segmentNumber = 7
      else segmentNumber = 6
    } else if (/\b(om1|first\s*obtuse|ramus|intermediate)\b/i.test(line)) {
      segmentNumber = 12
    } else if (/\b(om2|second\s*obtuse)\b/i.test(line)) {
      segmentNumber = 14
    } else if (/\b(lcx|circumflex)\b/i.test(line)) {
      if (/pda|posterior\s*desc/i.test(lower)) segmentNumber = 15
      else if (/mid|dist/i.test(lower)) segmentNumber = 13
      else segmentNumber = 11
    } else if (/\b(pda|posterior\s*descending)\b/i.test(line)) {
      segmentNumber = 4
    } else if (/\b(plb|posterolateral)\b/i.test(line)) {
      segmentNumber = 16
    } else if (/\b(rca|right\s*coronary)\b/i.test(line)) {
      if (/dist/i.test(lower)) segmentNumber = 3
      else if (/mid/i.test(lower)) segmentNumber = 2
      else segmentNumber = 1
    }

    if (!segmentNumber) continue

    const seg = getSegmentMeta(segmentNumber)

    // Extract stenosis percentages (e.g., "90% -> 0%" or "90% stenosis ... post 10%")
    const pctMatches = Array.from(line.matchAll(/(\d{1,3})\s*%/g)).map(m => Number(m[1]))
    let preStenosisPct = pctMatches[0] ?? 85
    const mentionsTreatment = /\b(stent(?:ed|ing)?|des|bms|dcb|poba|balloon|angioplast(?:y|ied)|pci|ptca)\b/i.test(lower)
    const explicitlyDeferred = /\b(medical|not\s*treated|cabg|deferred)\b/i.test(lower)
    let postStenosisPct = pctMatches[1] ?? (mentionsTreatment && !explicitlyDeferred ? 0 : preStenosisPct)
    preStenosisPct = Math.max(10, Math.min(100, preStenosisPct))
    postStenosisPct = Math.max(0, Math.min(100, postStenosisPct))

    // Extract TIMI flow (e.g., "TIMI 1 -> 3" or "TIMI 0 ... TIMI 3")
    const timiMatches = Array.from(line.matchAll(/timi\s*(?:flow)?\s*([0-3])/gi)).map(m => Number(m[1]) as 0 | 1 | 2 | 3)
    const preTimiFlow: 0 | 1 | 2 | 3 =
      timiMatches[0] ?? (preStenosisPct >= 99 ? 0 : preStenosisPct >= 90 ? 1 : preStenosisPct >= 70 ? 2 : 3)
    const postTimiFlow: 0 | 1 | 2 | 3 =
      timiMatches[1] ?? (postStenosisPct <= 20 ? 3 : postStenosisPct <= 50 ? 2 : preTimiFlow)

    // Extract stent size (e.g., "3.0 x 24", "3.5x28mm")
    const sizeMatch = line.match(/(\d(?:\.\d+)?)\s*[x×]\s*(\d{1,2})\s*(?:mm)?/i)
    const stentDiameterMm = sizeMatch ? Math.min(5.5, Math.max(1.5, Number(sizeMatch[1]))) : 3.0
    const stentLengthMm = sizeMatch ? Math.min(60, Math.max(8, Number(sizeMatch[2]))) : 24

    // Device type
    const treated = mentionsTreatment && !explicitlyDeferred
    let stentType: VirtualCathLesion['stentType'] = /\b(stent(?:ed|ing)?|des)\b/i.test(lower) ? 'DES' : 'None'
    if (!treated) stentType = 'None'
    else if (/\bpoba\b|\bballoon\s*only\b/i.test(lower)) stentType = 'POBA'
    else if (/\bdcb\b|\bdrug\s*coated\s*balloon\b/i.test(lower)) stentType = 'DCB'
    else if (/\bbms\b/i.test(lower)) stentType = 'BMS'

    const calcification: VirtualCathLesion['calcification'] = /severe(?:ly)?\s*calc/i.test(lower)
      ? 'Severe'
      : /mild(?:ly)?\s*calc/i.test(lower)
        ? 'Mild'
        : /mod(?:erate)?\s*calc|calcif/i.test(lower)
          ? 'Moderate'
          : 'None'
    const atmMatch = lower.match(/(\d{1,2}(?:\.\d)?)\s*atm/)

    parsed.push({
      id: `parsed-${i + 1}-${seg.number}`,
      segmentNumber: seg.number,
      segmentName: seg.name,
      vessel: normalizeVessel(seg.vessel),
      preStenosisPct,
      postStenosisPct,
      preTimiFlow,
      postTimiFlow,
      calcification,
      thrombus: /thrombus|clot|stemi/i.test(lower),
      cto: /cto|total\s*occlusion/i.test(lower) || preStenosisPct === 100,
      bifurcation: /bifurcat|medina|dk-crush|culotte|provisional/i.test(lower),
      treated,
      stentType,
      stentBrand: stentType === 'DES' ? 'Drug-Eluting Stent' : stentType,
      stentDiameterMm,
      stentLengthMm,
      deploymentPressureAtm: atmMatch ? Number(atmMatch[1]) : 14,
      pressureRecorded: Boolean(atmMatch),
      preStenosisRecorded: pctMatches.length > 0,
      postStenosisRecorded: pctMatches.length > 1,
      preTimiRecorded: timiMatches.length > 0,
      postTimiRecorded: timiMatches.length > 1,
      deviceRecorded: /\b(stent(?:ed|ing)?|des|bms|dcb|poba|balloon)\b/i.test(lower),
    })
  }

  return parsed
}

const TEXT_SEGMENT_NAMES: Record<number, string> = {
  1: 'RCA proximal',
  2: 'RCA mid',
  3: 'RCA distal',
  4: 'PDA',
  5: 'Left main',
  6: 'LAD proximal',
  7: 'LAD mid',
  8: 'LAD distal',
  9: 'D1',
  10: 'D2',
  11: 'LCx proximal',
  12: 'OM1',
  13: 'LCx mid',
  14: 'OM2',
  15: 'Circumflex posterior descending',
  16: 'PLB',
}

/**
 * Writes lesions back as report text in the format parseCathReportText reads,
 * so the report box always shows the case the simulation is drawing.
 * Values that were not recorded are left out rather than invented.
 */
export function lesionsToReportText(lesions: VirtualCathLesion[]): string {
  return lesions
    .map(l => {
      const parts: string[] = []
      const pre = l.preStenosisRecorded === false ? '' : ` ${l.preStenosisPct}%`
      parts.push(`${TEXT_SEGMENT_NAMES[l.segmentNumber] ?? l.segmentName}${pre} ${l.cto ? 'total occlusion (CTO)' : 'stenosis'}`)
      if (l.calcification !== 'None') parts.push(`${l.calcification.toLowerCase()} calcification`)
      if (l.thrombus) parts.push('thrombus')
      if (l.bifurcation) parts.push('bifurcation')
      if (l.preTimiRecorded !== false) parts.push(`TIMI ${l.preTimiFlow} flow`)
      if (!l.treated) {
        parts.push('medical therapy')
      } else {
        const size = `${Number.isInteger(l.stentDiameterMm * 10) ? l.stentDiameterMm.toFixed(1) : l.stentDiameterMm} x ${l.stentLengthMm} mm`
        const atm = l.pressureRecorded === false ? '' : ` at ${l.deploymentPressureAtm} atm`
        if (l.deviceRecorded === false || l.stentType === 'None') parts.push('PCI performed (device not recorded)')
        else if (l.stentType === 'POBA') parts.push(`POBA ${size}${atm}`)
        else if (l.stentType === 'DCB') parts.push(`DCB ${size}${atm}`)
        else parts.push(`stented with ${size} ${l.stentType}${atm}`)
        if (l.postStenosisRecorded !== false) parts.push(`post ${l.postStenosisPct}%`)
        if (l.postTimiRecorded !== false) parts.push(`TIMI ${l.postTimiFlow} flow`)
      }
      return parts.join(', ') + '.'
    })
    .join('\n')
}

/**
 * Generates plain-language patient-friendly explanation for a lesion.
 */
export function buildPatientExplanation(lesion: VirtualCathLesion, stage: 'planned' | 'after' = 'after', verifiedRecord = false): string {
  const vesselPlain: Record<VirtualCathLesion['vessel'], string> = {
    LM: 'Left Main artery (the main trunk feeding the left side of your heart)',
    LAD: 'LAD artery (the main front heart artery)',
    LCx: 'Circumflex artery (feeding the side/back of your heart)',
    RCA: 'Right Coronary artery (feeding the bottom/right side of your heart)',
  }

  const artery = vesselPlain[lesion.vessel]
  if (stage === 'planned') {
    return `This image shows a possible narrowing in the ${artery}. If angiography confirms a lesion suitable for PCI, the cardiologist may pass a wire and use a balloon, possibly followed by a stent. The final treatment depends on what is found.`
  }
  if (!verifiedRecord) return `This is an example of how treatment in the ${artery} could look. It is not a verified result for a patient.`
  if (!lesion.treated) return `The ${artery} was listed without PCI in this record. Ask the cardiologist about the treatment plan for this lesion.`
  const action = lesion.deviceRecorded
    ? lesion.stentType === 'POBA' || lesion.stentType === 'DCB'
      ? 'balloon treatment is documented'
      : 'a stent is documented'
    : 'PCI is listed, but the device details are not recorded here'
  const result = lesion.postStenosisRecorded ? ` Residual narrowing was recorded as ${lesion.postStenosisPct}%.` : ''
  const flow = lesion.postTimiRecorded ? ` Final angiographic flow was recorded as TIMI ${lesion.postTimiFlow}.` : ''
  return `The record lists treatment of the ${artery}; ${action}.${result}${flow} Ask the cardiologist to review the report and heart function imaging with you.`
}

export const CLINICAL_PRESETS: { id: string; label: string; badge: string; report: VirtualCathReport }[] = [
  {
    id: 'stemi-lad',
    label: 'Anterior STEMI (Prox LAD)',
    badge: '99% → 0%',
    report: {
      patientName: 'Demo Case — Anterior STEMI',
      procedureDate: new Date().toISOString().slice(0, 10),
      indication: 'Acute Anterior STEMI — Primary PCI',
      accessSite: 'Right Radial',
      dominance: 'Right',
      operatorName: 'Dr. Attending Cardiologist',
      lesions: [
        {
          id: 'preset-lad-1',
          segmentNumber: 6,
          segmentName: 'LAD Proximal',
          vessel: 'LAD',
          preStenosisPct: 99,
          postStenosisPct: 0,
          preTimiFlow: 0,
          postTimiFlow: 3,
          calcification: 'Mild',
          thrombus: true,
          cto: false,
          bifurcation: false,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Xience Sierra DES',
          stentDiameterMm: 3.5,
          stentLengthMm: 28,
          deploymentPressureAtm: 14,
        },
      ],
    },
  },
  {
    id: 'dvd-cad',
    label: 'Double-Vessel CAD (LAD + RCA)',
    badge: '2 Stents',
    report: {
      patientName: 'Demo Case — Double-Vessel PCI',
      procedureDate: new Date().toISOString().slice(0, 10),
      indication: 'Unstable Angina — Multivessel PCI',
      accessSite: 'Right Radial',
      dominance: 'Right',
      operatorName: 'Dr. Attending Cardiologist',
      lesions: [
        {
          id: 'preset-dvd-1',
          segmentNumber: 7,
          segmentName: 'LAD Mid',
          vessel: 'LAD',
          preStenosisPct: 85,
          postStenosisPct: 0,
          preTimiFlow: 2,
          postTimiFlow: 3,
          calcification: 'Moderate',
          thrombus: false,
          cto: false,
          bifurcation: false,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Resolute Onyx DES',
          stentDiameterMm: 3.0,
          stentLengthMm: 22,
          deploymentPressureAtm: 14,
        },
        {
          id: 'preset-dvd-2',
          segmentNumber: 2,
          segmentName: 'RCA Mid',
          vessel: 'RCA',
          preStenosisPct: 90,
          postStenosisPct: 5,
          preTimiFlow: 1,
          postTimiFlow: 3,
          calcification: 'Severe',
          thrombus: false,
          cto: false,
          bifurcation: false,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Synergy DES',
          stentDiameterMm: 3.5,
          stentLengthMm: 24,
          deploymentPressureAtm: 16,
        },
      ],
    },
  },
  {
    id: 'lm-bifurcation',
    label: 'Left Main Bifurcation',
    badge: 'LM + LCx',
    report: {
      patientName: 'Demo Case — Left Main PCI',
      procedureDate: new Date().toISOString().slice(0, 10),
      indication: 'Significant Left Main Disease (DK-Crush)',
      accessSite: 'Right Femoral',
      dominance: 'Right',
      operatorName: 'Dr. Attending Cardiologist',
      lesions: [
        {
          id: 'preset-lm-1',
          segmentNumber: 5,
          segmentName: 'Left Main (LM)',
          vessel: 'LM',
          preStenosisPct: 80,
          postStenosisPct: 0,
          preTimiFlow: 2,
          postTimiFlow: 3,
          calcification: 'Moderate',
          thrombus: false,
          cto: false,
          bifurcation: true,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Xience Skypoint DES',
          stentDiameterMm: 4.0,
          stentLengthMm: 18,
          deploymentPressureAtm: 16,
        },
        {
          id: 'preset-lm-2',
          segmentNumber: 11,
          segmentName: 'LCx Proximal',
          vessel: 'LCx',
          preStenosisPct: 75,
          postStenosisPct: 10,
          preTimiFlow: 2,
          postTimiFlow: 3,
          calcification: 'Mild',
          thrombus: false,
          cto: false,
          bifurcation: true,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Xience Sierra DES',
          stentDiameterMm: 3.0,
          stentLengthMm: 18,
          deploymentPressureAtm: 14,
        },
      ],
    },
  },
  {
    id: 'cto-rca',
    label: 'RCA Chronic Total Occlusion',
    badge: '100% CTO',
    report: {
      patientName: 'Demo Case — RCA CTO PCI',
      procedureDate: new Date().toISOString().slice(0, 10),
      indication: 'Chronic Total Occlusion (CTO) — Recanalization',
      accessSite: 'Bilateral Radial/Femoral',
      dominance: 'Right',
      operatorName: 'Dr. Attending Cardiologist',
      lesions: [
        {
          id: 'preset-cto-1',
          segmentNumber: 2,
          segmentName: 'RCA Mid',
          vessel: 'RCA',
          preStenosisPct: 100,
          postStenosisPct: 0,
          preTimiFlow: 0,
          postTimiFlow: 3,
          calcification: 'Severe',
          thrombus: false,
          cto: true,
          bifurcation: false,
          treated: true,
          stentType: 'DES',
          stentBrand: 'Orsiro Mission DES',
          stentDiameterMm: 3.25,
          stentLengthMm: 38,
          deploymentPressureAtm: 16,
        },
      ],
    },
  },
]
