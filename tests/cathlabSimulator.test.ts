import { describe, expect, it } from 'vitest'
import {
  buildPatientExplanation,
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

  it('separates a possible plan from an unverified outcome', () => {
    const [lesion] = parseCathReportText('LAD proximal 90% stenosis, TIMI 1 -> 3, 3.0x24 DES, post 0%')
    expect(buildPatientExplanation(lesion, 'planned')).toContain('may pass a wire')
    expect(buildPatientExplanation(lesion, 'after', false)).toContain('not a verified result')
  })
})

describe('report text ↔ simulation', () => {
  it('writes every preset as report text that parses back to the same lesions', async () => {
    const { CLINICAL_PRESETS, lesionsToReportText, parseCathReportText } = await import('@/lib/cathlabSimulator')
    for (const preset of CLINICAL_PRESETS) {
      const text = lesionsToReportText(preset.report.lesions)
      const parsed = parseCathReportText(text)
      expect(parsed.length, `${preset.id}: ${text}`).toBe(preset.report.lesions.length)
      preset.report.lesions.forEach((l, i) => {
        const p = parsed[i]
        const pick = (x: typeof l) => ({
          segmentNumber: x.segmentNumber,
          pre: x.preStenosisPct,
          post: x.postStenosisPct,
          preTimi: x.preTimiFlow,
          postTimi: x.postTimiFlow,
          calcification: x.calcification,
          thrombus: x.thrombus,
          cto: x.cto,
          bifurcation: x.bifurcation,
          treated: x.treated,
          stentType: x.stentType,
          diameter: x.stentDiameterMm,
          length: x.stentLengthMm,
          atm: x.deploymentPressureAtm,
        })
        expect(pick(p), `${preset.id} lesion ${i + 1}: ${text}`).toEqual(pick(l))
      })
    }
  })
})
