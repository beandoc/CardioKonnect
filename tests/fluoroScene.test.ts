import { describe, expect, it } from 'vitest'
import { CLINICAL_PRESETS, type VirtualCathLesion } from '@/lib/cathlabSimulator'
import {
  BALLOON_TIMELINE,
  buildDevicePath,
  buildPciSteps,
  computeFlow,
  contrastDensity,
  deviceStateAt,
  ecgValue,
  getCoronaryTree,
  lesionDynamicAt,
  stateToTimeline,
  timelineToState,
  viewBasis,
  type LesionDynamic,
} from '@/lib/fluoroScene'

const lesion = (patch: Partial<VirtualCathLesion> = {}): VirtualCathLesion => ({
  id: 'l1',
  segmentNumber: 7,
  segmentName: 'LAD Mid',
  vessel: 'LAD',
  preStenosisPct: 90,
  postStenosisPct: 0,
  preTimiFlow: 2,
  postTimiFlow: 3,
  calcification: 'None',
  thrombus: false,
  cto: false,
  bifurcation: false,
  treated: true,
  stentType: 'DES',
  stentDiameterMm: 3,
  stentLengthMm: 22,
  deploymentPressureAtm: 14,
  ...patch,
})

describe('fluoroScene', () => {
  it('projects AP view with the patient’s left on screen right', () => {
    const b = viewBasis({ lao: 0, cra: 0 })
    expect(b.right[0]).toBeCloseTo(1)
    expect(b.up[1]).toBeCloseTo(1)
  })

  it('stops contrast at a total occlusion (TIMI 0) and delays it with TIMI 1', () => {
    const tree = getCoronaryTree()
    const idx = tree.segmentBranch.get(7)!
    const occluded = new Map<number, LesionDynamic>([
      [7, lesionDynamicAt(lesion({ preStenosisPct: 100, preTimiFlow: 0 }), 'pre', 0, true)],
    ])
    const flow = computeFlow(tree, occluded)
    const last = flow.arrival[idx].length - 1
    expect(flow.arrival[idx][0]).toBeLessThan(1)
    expect(Number.isFinite(flow.arrival[idx][last])).toBe(false)
    // the downstream apical LAD never fills either
    const distal = tree.segmentBranch.get(8)!
    expect(Number.isFinite(flow.arrival[distal][3])).toBe(false)

    const slow = computeFlow(tree, new Map([[7, lesionDynamicAt(lesion({ preTimiFlow: 1 }), 'pre', 0, true)]]))
    const normal = computeFlow(tree, new Map())
    expect(slow.arrival[distal][3]).toBeGreaterThan(normal.arrival[distal][3] * 2)
  })

  it('shows limited flow beyond a stenosis before PCI and restores it after the stent', () => {
    const tree = getCoronaryTree()
    const mid = tree.segmentBranch.get(7)!
    const distal = tree.segmentBranch.get(8)!
    const L = lesion({ preStenosisPct: 85, preTimiFlow: 2, postStenosisPct: 0, postTimiFlow: 3 })
    const pre = computeFlow(tree, new Map([[7, lesionDynamicAt(L, 'pre', 0, true)]]))
    const post = computeFlow(tree, new Map([[7, lesionDynamicAt(L, 'post', 1, true)]]))
    const last = pre.lumen[mid].length - 1

    // proximal to the lesion nothing changes
    expect(pre.maxDensity[mid][0]).toBe(post.maxDensity[mid][0])
    // beyond it, pre-PCI contrast is diluted, late, smeared and the vessel underfilled
    expect(pre.maxDensity[distal][4]).toBeLessThan(0.7 * post.maxDensity[distal][4])
    expect(pre.arrival[distal][4]).toBeGreaterThan(1.6 * post.arrival[distal][4])
    expect(pre.ramp[distal][4]).toBeGreaterThan(post.ramp[distal][4])
    expect(pre.lumen[distal][4]).toBeLessThan(0.85 * post.lumen[distal][4])
    expect(pre.timi[mid][last]).toBe(2)
    expect(post.timi[distal][4]).toBe(3)

    // TIMI 1: contrast penetrates the lesion but never fills the distal bed
    const t1 = computeFlow(tree, new Map([[7, lesionDynamicAt(lesion({ preTimiFlow: 1 }), 'pre', 0, true)]]))
    expect(Number.isFinite(t1.arrival[mid][last])).toBe(true)
    const apical = t1.arrival[distal]
    expect(Number.isFinite(apical[apical.length - 1])).toBe(false)
  })

  it('fills then washes out contrast during an injection', () => {
    const inj = (t: number) => ({ tSince: t, duration: 2.5, strength: 1 })
    expect(contrastDensity(0.5, 1, inj(0.2))).toBe(0)
    expect(contrastDensity(0.5, 1, inj(1.5))).toBeCloseTo(1)
    expect(contrastDensity(0.5, 1, inj(6))).toBe(0)
  })

  it('walks the devices through wire → balloon → stent', () => {
    const l = lesion()
    const path = buildDevicePath(7)
    expect(path.lesionS).toBeGreaterThan(path.ostiumS)
    expect(path.endS).toBeGreaterThan(path.lesionS)

    expect(deviceStateAt('pre', 0, path, l).wireTipS).toBeNull()
    const wireStart = deviceStateAt('wire', 0.1, path, l).wireTipS!
    const wireEnd = deviceStateAt('wire', 1, path, l).wireTipS!
    expect(wireStart).toBeLessThan(path.lesionS)
    expect(wireEnd).toBeGreaterThan(path.lesionS)

    const hold = deviceStateAt('balloon', (BALLOON_TIMELINE.inflateEnd + BALLOON_TIMELINE.holdEnd) / 2, path, l)
    expect(hold.pressureAtm).toBe(14)
    expect(hold.balloon!.inflation).toBeCloseTo(1)
    expect(hold.balloon!.centerS).toBeCloseTo(path.lesionS)
    expect(hold.stent!.expansion).toBeCloseTo(1)

    const after = deviceStateAt('balloon', 0.95, path, l)
    expect(after.pressureAtm).toBe(0)
    expect(after.stent!.deployed).toBe(true)
    expect(after.balloon!.centerS).toBeLessThan(path.lesionS)
  })

  it('maps the console timeline to phases and back', () => {
    for (const t of [0.05, 0.3, 0.6, 0.95]) {
      const s = timelineToState(t)
      expect(stateToTimeline(s.phase, s.progress)).toBeCloseTo(t, 5)
    }
    expect(timelineToState(1).phase).toBe('post')
  })

  it('builds an ordered teaching script for a stented lesion', () => {
    const steps = buildPciSteps(lesion())
    expect(steps.map(s => s.id)).toEqual([
      'angio',
      'wire-to',
      'wire-cross',
      'position',
      'inflate',
      'deploy',
      'check',
      'final',
    ])
    for (let i = 1; i < steps.length; i++) expect(steps[i].t).toBeGreaterThan(steps[i - 1].t)
    expect(buildPciSteps(lesion({ treated: false, stentType: 'None' }))).toHaveLength(2)
    // every preset produces a usable script
    CLINICAL_PRESETS.forEach(p => expect(buildPciSteps(p.report.lesions[0] ?? null).length).toBeGreaterThan(1))
  })

  it('shows ST elevation on the ECG only when requested', () => {
    expect(ecgValue(0.04, 0)).toBeGreaterThan(0.9) // R wave
    expect(ecgValue(0.18, 1)).toBeGreaterThan(ecgValue(0.18, 0) + 0.5)
  })
})
