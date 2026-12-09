import { describe, expect, it } from 'vitest'
import { CORONARY_TREE_SPECS } from '@/lib/coronaryAnatomy'
import { CLINICAL_PRESETS, type VirtualCathLesion } from '@/lib/cathlabSimulator'
import {
  REGION_ATRIUM,
  REGION_RV,
  STATE_AT_RISK,
  STATE_REPERFUSED,
  STATE_SUPPLIED,
  computeRegionStates,
  heartSurfaceAt,
  projectOntoHeart,
  segmentAtPoint,
  segmentFromCoords,
  surfaceCoords,
  type V3,
} from '@/lib/heartTerritory'

const pointsOf = (seg: number) => CORONARY_TREE_SPECS.find(s => s.segmentNumber === seg)!.points as V3[]
const onHeart = (p: V3) => projectOntoHeart(p, 0)
const lesion = (patch: Partial<VirtualCathLesion>): VirtualCathLesion => ({ ...CLINICAL_PRESETS[1].report.lesions[0], ...patch })

describe('heart territory geometry', () => {
  it('uses standard bullseye ordering for basal, mid and apical segments', () => {
    expect(segmentFromCoords(0.1, 0, 0)).toBe(1) // basal anterior
    expect(segmentFromCoords(0.1, 60, 0.5)).toBe(2) // basal anteroseptal
    expect(segmentFromCoords(0.1, 120, 0.5)).toBe(3)
    expect(segmentFromCoords(0.1, 180, 0)).toBe(4)
    expect(segmentFromCoords(0.1, 240, 0)).toBe(5)
    expect(segmentFromCoords(0.1, -60, 0)).toBe(6) // basal anterolateral
    expect(segmentFromCoords(0.5, 0, 0)).toBe(7)
    expect(segmentFromCoords(0.75, 90, 0.5)).toBe(14) // apical septal
    expect(segmentFromCoords(0.75, 270, 0)).toBe(16) // apical lateral
    expect(segmentFromCoords(0.95, 0, 0)).toBe(17)
    expect(segmentFromCoords(-0.1, 0, 0)).toBe(REGION_ATRIUM)
    expect(segmentFromCoords(0.4, 0, 2)).toBe(REGION_RV)
  })

  it('places the arteries over the walls they usually supply', () => {
    // mid LAD runs in the anterior interventricular groove (anterior / anteroseptal border)
    const ladMid = surfaceCoords(onHeart(pointsOf(7)[1]))
    expect(ladMid.grooveDeg).toBeLessThan(6)
    expect([7, 8]).toContain(segmentAtPoint(onHeart(pointsOf(7)[1])))
    // the obtuse marginal reaches the lateral wall
    expect([5, 6, 11, 12]).toContain(segmentAtPoint(onHeart(pointsOf(12)[2])))
    // the PDA runs in the posterior groove next to the inferior wall
    expect([3, 4, 9, 10]).toContain(segmentAtPoint(onHeart(pointsOf(4)[1])))
    // the LAD wraps the apex
    expect(segmentAtPoint(onHeart(pointsOf(8)[3]))).toBe(17)
  })

  it('builds a closed surface with every LV segment represented', () => {
    const seen = new Set<number>()
    for (let i = 0; i < 6000; i++) {
      const u = (i / 6000) * 2 - 1
      const a = i * 2.399963
      const r = Math.sqrt(1 - u * u)
      const s = heartSurfaceAt([r * Math.cos(a), u, r * Math.sin(a)])
      expect(Number.isFinite(s.position[0] + s.position[1] + s.position[2])).toBe(true)
      seen.add(segmentFromCoords(s.coords.t, s.coords.c, s.coords.sept))
    }
    for (let n = 0; n <= 18; n++) expect(seen.has(n)).toBe(true)
  })
})

describe('territory states through PCI', () => {
  const lad = lesion({ id: 'a', vessel: 'LAD', segmentNumber: 7, preStenosisPct: 85, preTimiFlow: 2, postStenosisPct: 0, postTimiFlow: 3, treated: true })

  it('marks the subtended walls at risk before PCI and reperfused after', () => {
    const pre = computeRegionStates([lad], 'Right', 'pre', 0, 'a')
    expect(pre.state[1]).toBe(STATE_AT_RISK)
    expect(pre.state[17]).toBe(STATE_AT_RISK)
    expect(pre.state[5]).toBe(0)
    const post = computeRegionStates([lad], 'Right', 'post', 1, 'a')
    expect(post.state[1]).toBe(STATE_REPERFUSED)
    expect(post.vessel[1]).toBe('LAD')
  })

  it('keeps a treated lesion at risk when the post-PCI result is not recorded', () => {
    const unrecorded = { ...lad, postStenosisPct: 85, postTimiFlow: 2 as const, postStenosisRecorded: false, postTimiRecorded: false }
    expect(computeRegionStates([unrecorded], 'Right', 'post', 1, 'a').state[7]).toBe(STATE_AT_RISK)
  })

  it('separates non-flow-limiting disease and flags the RV for proximal RCA lesions', () => {
    const mild = lesion({ id: 'b', vessel: 'LCx', segmentNumber: 11, preStenosisPct: 50, preTimiFlow: 3 })
    expect(computeRegionStates([mild], 'Right', 'pre', 0, null).state[11]).toBe(STATE_SUPPLIED)
    const prox = lesion({ id: 'c', vessel: 'RCA', segmentNumber: 1, preStenosisPct: 99, preTimiFlow: 0 })
    expect(computeRegionStates([prox], 'Right', 'pre', 0, null).state[REGION_RV]).toBe(STATE_AT_RISK)
  })
})
