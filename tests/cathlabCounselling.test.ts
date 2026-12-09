import { describe, expect, it } from 'vitest'
import { CLINICAL_PRESETS, buildPatientExplanation, cathProcedureToVirtualReport } from '@/lib/cathlabSimulator'
import { possibleWallSegments } from '@/components/cathlab/HeartTerritoryMap'
import type { CathProcedure } from '@/lib/interventionalTypes'

describe('cathlab counselling boundaries', () => {
  it('keeps missing result fields unavailable in patient language', () => {
    const procedure = {
      id: 'p1', patientId: 'person1', lesions: [{ id: 'l1', segmentNumber: 6, vessel: 'LAD', preStenosisPct: 90, treated: true }], devices: [],
    } as unknown as CathProcedure
    const report = cathProcedureToVirtualReport(procedure)
    const lesion = report.lesions[0]
    expect(report.dominance).toBe('Unknown')
    expect(lesion.postStenosisRecorded).toBe(false)
    expect(lesion.postTimiRecorded).toBe(false)
    expect(lesion.deviceRecorded).toBe(false)
    expect(lesion.postStenosisPct).toBe(lesion.preStenosisPct)
    expect(lesion.postTimiFlow).toBe(lesion.preTimiFlow)
    const explanation = buildPatientExplanation(lesion, 'after', true)
    expect(explanation).toContain('device details are not recorded')
    expect(explanation).not.toContain('TIMI 3')
    expect(explanation).not.toContain('0%')
  })

  it('changes the possible inferior territory with coronary dominance', () => {
    const lesion = { ...CLINICAL_PRESETS[0].report.lesions[0], vessel: 'LCx' as const, segmentNumber: 13 }
    expect(possibleWallSegments(lesion, 'Left').has(10)).toBe(true)
    expect(possibleWallSegments(lesion, 'Unknown').has(10)).toBe(false)
  })
})
