import { describe, expect, it } from 'vitest'

import { windRuleFor } from '../../lib/trip'

describe('windRuleFor', () => {
  it('states only the rule that applies to the weight', () => {
    expect(windRuleFor('20000')).toBe('At 20,000 lb: standard wind thresholds; 55+ mph is No Travel.')
    expect(windRuleFor('30000')).toMatch(/standard/) // exactly 30,000 does not trigger "> 30,000"
    expect(windRuleFor('38000')).toBe('At 38,000 lb: 45–54 mph wind is No Travel (instead of Severe).')
    expect(windRuleFor('42000')).toBe('At 42,000 lb: 35–44 mph wind is Severe and 45+ mph is No Travel.')
    expect(windRuleFor('')).toMatch(/changes the wind thresholds/)
  })
})
