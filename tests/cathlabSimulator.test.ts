import { describe, expect, it } from 'vitest'
import {
  buildPatientExplanation,
  estimateFlowPercent,
  parseCathReportText,
} from '@/lib/cathlabSimulator'

describe('cathlabSimulator', () => {
  it('parses free-text Cath/PCI report into structured coronary lesions', () => {
    const text =
      'LAD proximal 95% stenosis, TIMI 1 flow, stented with 3.5 x 28 mm DES, post 0%, TIMI 3 flow. RCA mid 85% calcified lesion, post 10%, 3.0x24mm DES.'
    const lesions = parseCathReportText(text)
    expect(lesions).toHaveLength(2)

    expect(lesions[0].segmentNumber).toBe(6)
    expect(lesions[0].vessel).toBe('LAD')
    expect(lesions[0].preStenosisPct).toBe(95)
    expect(lesions[0].postStenosisPct).toBe(0)
    expect(lesions[0].preTimiFlow).toBe(1)
    expect(lesions[0].postTimiFlow).toBe(3)
    expect(lesions[0].stentDiameterMm).toBe(3.5)
    expect(lesions[0].stentLengthMm).toBe(28)

    expect(lesions[1].segmentNumber).toBe(2)
    expect(lesions[1].vessel).toBe('RCA')
    expect(lesions[1].calcification).toBe('Moderate')
    expect(lesions[1].preStenosisPct).toBe(85)
    expect(lesions[1].postStenosisPct).toBe(10)
  })

  it('estimates pre and post coronary flow percentages accurately', () => {
    expect(estimateFlowPercent(100, 0)).toBe(0)
    expect(estimateFlowPercent(90, 1)).toBeLessThan(20)
    expect(estimateFlowPercent(0, 3)).toBe(100)
  })

  it('builds plain-language patient explanations', () => {
    const [lesion] = parseCathReportText('LAD proximal 90% stenosis, TIMI 1 -> 3, 3.0x24 DES, post 0%')
    const explanation = buildPatientExplanation(lesion)
    expect(explanation).toContain('90% blockage')
    expect(explanation).toContain('3 × 24 mm DES')
    expect(explanation).toContain('TIMI 3')
  })
})
