// Batch 34: marks and schemes a merchant names count as certifications; ordinary specifications do not.
import { describe, expect, it } from 'vitest'
import { attributeKeyFor } from '@/lib/fact-attributes'
import { classifyHighRiskCategory } from '@/lib/fact-evidence-rule'

const category = (attributeKey: string) => classifyHighRiskCategory({ attributeKey, riskLevel: 'MEDIUM' })

describe('which attributes are certifications', () => {
  it.each([
    'UKCA',
    'Energy Star',
    'DLC',
    'PSE',
    'SAA',
    'TÜV',
    'ENEC',
    'CCC',
    'KC',
    'RCM',
    'IATF 16949',
    'BSCI',
    'GOTS',
    'OEKO-TEX',
    'NSF',
    'Halal',
    'CE-RED',
    'VDE',
    'GS mark',
    'EAC',
    'SASO',
    'WRAS',
    'Intertek',
    'DLC Premium',
    'NSF 61',
  ])('%s as typed', (typed) => {
    expect(category(attributeKeyFor(typed, {}).key)).toBe('certification')
  })

  it.each([
    'voltage',
    'input_voltage_range',
    'voltage_100_240v',
    'model_kc100',
    'kc_series_model',
    'saas',
    'x_saas_platform',
    'dlc_coating_thickness',
    'ccc_thread_size',
    'max_reach_mm',
    'got_stock',
    'star_rating',
    'energy_consumption',
  ])('%s is an ordinary specification', (key) => {
    expect(category(key)).toBe('standard')
  })
})
