import { describe, expect, it } from 'vitest'
import { shell } from './published/shell'
import { SUPPORT_EVENTS } from './types'

describe('published/shell.ts', () => {
  it('declares exactly the events the module emits, each under support', () => {
    expect(Object.keys(shell.events).sort()).toEqual([...SUPPORT_EVENTS].sort())
    for (const e of Object.values(shell.events)) expect(e).toEqual({ module: 'support', payload: null })
  })
})
