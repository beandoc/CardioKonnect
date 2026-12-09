import { describe, expect, it } from 'vitest'
import { CLINICAL_PRESETS } from '@/lib/cathlabSimulator'
import { BALLOON_TIMELINE } from '@/lib/fluoroScene'
import {
  APICAL_WALLS,
  GRADE_AKINETIC,
  GRADE_HYPO,
  GRADE_NORMAL,
  abnormalWalls,
  apicalContour,
  efCategory,
  kinesisOf,
  simulatedEF,
  wallMotionGrades,
  wmsi,
} from '@/lib/echoModel'
import { REGION_COUNT } from '@/lib/heartTerritory'

const preset = (id: string) => CLINICAL_PRESETS.find(p => p.id === id)!.report
const normal = new Array<number>(REGION_COUNT).fill(GRADE_NORMAL)

describe('echo model', () => {
  it('gives a normal LVEF and WMSI 1.0 for normal wall motion', () => {
    const ef = simulatedEF(normal)
    expect(ef).toBeGreaterThan(55)
    expect(ef).toBeLessThan(70)
    expect(efCategory(ef)).toBe('Normal')
    expect(wmsi(normal)).toBe(1)
    expect(abnormalWalls(normal)).toEqual([])
  })

  it('lowers the LVEF in proportion to the abnormal territory', () => {
    const hypo = normal.slice()
    const aki = normal.slice()
    for (const s of [1, 7, 13, 17]) {
      hypo[s] = GRADE_HYPO
      aki[s] = GRADE_AKINETIC
    }
    expect(simulatedEF(hypo)).toBeLessThan(simulatedEF(normal))
    expect(simulatedEF(aki)).toBeLessThan(simulatedEF(hypo))
  })

  it('shows the LAD territory abnormal before PCI and recovered at follow-up', () => {
    const r = preset('stemi-lad')
    const target = r.lesions[0].id
    const pre = wallMotionGrades(r.lesions, r.dominance, 'pre', 0, target)
    expect(pre.stage).toBe('baseline')
    expect(Math.max(pre.grade[7], pre.grade[13], pre.grade[17])).toBeGreaterThan(GRADE_NORMAL)
    // inferior wall is not LAD territory here
    expect(pre.grade[4]).toBe(GRADE_NORMAL)
    const post = wallMotionGrades(r.lesions, r.dominance, 'post', 1, target)
    expect(post.stage).toBe('followup')
    expect(post.grade.slice(1, 18).every(g => g === GRADE_NORMAL)).toBe(true)
    expect(simulatedEF(post.grade)).toBeGreaterThan(simulatedEF(pre.grade) + 5)
  })

  it('makes the target territory akinetic during balloon inflation only', () => {
    const r = preset('dvd-cad')
    const l = r.lesions[0]
    const T = BALLOON_TIMELINE
    const during = wallMotionGrades(r.lesions, r.dominance, 'balloon', (T.inflateEnd + T.holdEnd) / 2, l.id)
    expect(during.stage).toBe('occlusion')
    const before = wallMotionGrades(r.lesions, r.dominance, 'pre', 0, l.id)
    expect(simulatedEF(during.grade)).toBeLessThan(simulatedEF(before.grade))
  })

  it('keeps baseline wall motion when the post-PCI result is flow-limiting or not recorded', () => {
    const r = preset('stemi-lad')
    // record conversion carries the pre values forward when no post result was recorded
    const lesions = r.lesions.map(l => ({ ...l, postStenosisPct: l.preStenosisPct, postTimiFlow: l.preTimiFlow, postStenosisRecorded: false, postTimiRecorded: false }))
    const pre = wallMotionGrades(lesions, r.dominance, 'pre', 0, lesions[0].id)
    const post = wallMotionGrades(lesions, r.dominance, 'post', 1, lesions[0].id)
    expect(post.stage).toBe('unchanged')
    expect(post.grade).toEqual(pre.grade)
  })

  it('differs between presets so each case shows its own echo', () => {
    const efs = CLINICAL_PRESETS.map(p => Math.round(simulatedEF(wallMotionGrades(p.report.lesions, p.report.dominance, 'pre', 0, p.report.lesions[0]?.id ?? null).grade)))
    expect(new Set(efs).size).toBeGreaterThan(1)
  })

  it('draws an akinetic wall that does not move in systole while the normal wall does', () => {
    const g = normal.slice()
    for (const s of APICAL_WALLS.A4C.left) g[s] = GRADE_AKINETIC
    const kin = kinesisOf(g)
    const ed = apicalContour('A4C', kin, 0)
    const es = apicalContour('A4C', kin, 1)
    const mid = 18 // left (septal) wall, mid level
    const opposite = ed.length - 1 - mid
    // septum: radial excursion only from the longitudinal pull of neighbours (none here)
    expect(Math.abs(es[mid].x - ed[mid].x)).toBeLessThan(1e-9)
    expect(Math.abs(es[opposite].x - ed[opposite].x)).toBeGreaterThan(0.02)
  })
})
