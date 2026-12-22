import { describe, expect, it } from 'vitest'
import { MESSAGE_INTENTS, type MessageIntent } from './decision-kinds'
import { askNeedsPerson, shouldEscalate } from './escalation'
import { TIERS } from './types'

describe('shouldEscalate', () => {
  it('free tiers never escalate: not on the button, not on wants_person, not on needs_person', () => {
    for (const tier of ['visitor', 'user'] as const)
      for (const intent of [...MESSAGE_INTENTS, null])
        for (const needsPerson of ['yes', 'no', 'not_asked'] as const)
          for (const talkToPerson of [true, false])
            expect(shouldEscalate({ tier, talkToPerson, intent, needsPerson }), `${tier} ${intent} ${needsPerson} ${talkToPerson}`).toEqual({ escalate: false, reason: 'free_tier' })
  })

  it('pro: the button always escalates, whatever Clef said', () => {
    expect(shouldEscalate({ tier: 'pro', talkToPerson: true, intent: 'question', needsPerson: 'no' })).toEqual({ escalate: true, reason: 'talk_to_person' })
    expect(shouldEscalate({ tier: 'pro', talkToPerson: true, intent: null, needsPerson: 'not_asked' })).toEqual({ escalate: true, reason: 'talk_to_person' })
  })

  it('pro: intent wants_person escalates', () => {
    expect(shouldEscalate({ tier: 'pro', talkToPerson: false, intent: 'wants_person', needsPerson: 'not_asked' })).toEqual({ escalate: true, reason: 'wants_person' })
  })

  it('pro: needs_person yes escalates, no does not', () => {
    expect(shouldEscalate({ tier: 'pro', talkToPerson: false, intent: 'problem', needsPerson: 'yes' })).toEqual({ escalate: true, reason: 'needs_person' })
    expect(shouldEscalate({ tier: 'pro', talkToPerson: false, intent: 'problem', needsPerson: 'no' })).toEqual({ escalate: false, reason: 'not_needed' })
  })

  it('pro: any other intent with needs_person not asked does not escalate', () => {
    for (const intent of MESSAGE_INTENTS.filter((i): i is Exclude<MessageIntent, 'wants_person'> => i !== 'wants_person'))
      expect(shouldEscalate({ tier: 'pro', talkToPerson: false, intent, needsPerson: 'not_asked' }).escalate).toBe(false)
  })
})

describe('askNeedsPerson', () => {
  it('only pro, and only when the button or the intent has not escalated already', () => {
    expect(askNeedsPerson({ tier: 'pro', talkToPerson: false, intent: 'question' })).toBe(true)
    expect(askNeedsPerson({ tier: 'pro', talkToPerson: false, intent: null })).toBe(true)
    expect(askNeedsPerson({ tier: 'pro', talkToPerson: true, intent: 'question' })).toBe(false)
    expect(askNeedsPerson({ tier: 'pro', talkToPerson: false, intent: 'wants_person' })).toBe(false)
    for (const tier of TIERS.filter((t) => t !== 'pro')) expect(askNeedsPerson({ tier, talkToPerson: false, intent: 'question' })).toBe(false)
  })
})
