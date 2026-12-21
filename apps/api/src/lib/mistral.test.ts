import { afterEach, describe, expect, it, vi } from 'vitest'
import { chatJson, texteReponse } from './mistral.js'

const REFLEXION = { type: 'thinking', thinking: [{ type: 'text', text: 'Voyons {"ville":"Lyon"}…' }] }

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('texteReponse', () => {
  it('reads a plain string and an empty message', () => {
    expect(texteReponse('{"a":1}')).toBe('{"a":1}')
    expect(texteReponse(null)).toBe('')
    expect(texteReponse(undefined)).toBe('')
  })

  it('drops the reasoning of a reasoning model', () => {
    expect(texteReponse([REFLEXION, { type: 'text', text: '{"a":1}' }])).toBe('{"a":1}')
  })
})

describe('chatJson', () => {
  it('parses the answer that follows a reasoning', async () => {
    vi.stubEnv('MISTRAL_API_KEY', 'test')
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({
      choices: [{ message: { content: [REFLEXION, { type: 'text', text: '{"ville":"Paris"}' }] } }],
      usage: { prompt_tokens: 10, completion_tokens: 20 },
    })))
    const r = await chatJson({ model: 'mistral-large-latest', system: 's', user: 'u', schemaName: 'x', schema: {} })
    expect(r.data).toEqual({ ville: 'Paris' })
  })
})
