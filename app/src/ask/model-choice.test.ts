import { describe, expect, it } from 'vitest'
import type { ModelInfo } from '../../shared/contract'
import { askModel } from './model-choice'

const model = (providerId: string, id: string, unavailableReason?: string): ModelInfo => ({
  id,
  label: id,
  provider: 'fixture',
  providerId,
  providerName: providerId,
  ...(unavailableReason && { unavailableReason }),
})
const models = [model('router', 'x-ai/grok-4'), model('local', 'llama-4'), model('router', 'gpt-image-2', 'Image only')]

describe('the model of the next Ask message', () => {
  it('uses the chosen model of the account while it is available', () => {
    expect(askModel(models, { provider: 'local', model: 'llama-4' })).toBe(models[1])
  })

  it('sends nothing when the chosen model is gone, and does not move to another provider', () => {
    const remaining = models.filter((item) => item.providerId !== 'local')
    expect(askModel(remaining, { provider: 'local', model: 'llama-4' })).toBeUndefined()
    expect(askModel(models, { provider: 'other', model: 'llama-4' })).toBeUndefined()
    expect(askModel(models, { provider: 'router', model: 'gpt-image-2' })).toBeUndefined()
  })

  it('uses the first available model when the account chose none', () => {
    expect(askModel(models, null)).toBe(models[0])
    expect(askModel([], null)).toBeUndefined()
  })
})
