import { afterEach, describe, expect, it } from 'vitest'
import { resolve } from 'node:path'
import { compareVersions, describeRevision, ITEM_ID, parseEnv, secretsPath, setEnvValue } from './store-api.mjs'

describe('compareVersions', () => {
  it('compares dotted numeric versions', () => {
    expect(compareVersions('1.0.2', '1.0.1')).toBe(1)
    expect(compareVersions('1.0.9', '1.0.10')).toBe(-1)
    expect(compareVersions('1.1', '1.1.0')).toBe(0)
  })
})

describe('secrets.env helpers', () => {
  it('parses KEY=value lines, ignoring comments and quotes', () => {
    expect(parseEnv('# c\nA=1\r\nB = "two"\n')).toEqual({ A: '1', B: 'two' })
  })
  it('replaces an existing key in place', () => {
    expect(setEnvValue('A=1\nB=2\n', 'A', 'x')).toBe('A=x\nB=2\n')
  })
  it('appends a missing key, adding the newline if needed', () => {
    expect(setEnvValue('A=1', 'B', '2')).toBe('A=1\nB=2\n')
    expect(setEnvValue('', 'B', '2')).toBe('B=2\n')
  })
})

describe('secretsPath', () => {
  const before = process.env.CWS_SECRETS_FILE
  afterEach(() => {
    if (before === undefined) delete process.env.CWS_SECRETS_FILE
    else process.env.CWS_SECRETS_FILE = before
  })
  it("defaults to MFProd's secrets.env, next to the ETM main checkout", () => {
    delete process.env.CWS_SECRETS_FILE
    expect(secretsPath().replaceAll('\\', '/')).toMatch(/\/MFPROD\/secrets\.env$/)
  })
  it('follows CWS_SECRETS_FILE', () => {
    process.env.CWS_SECRETS_FILE = 'elsewhere/store.env'
    expect(secretsPath()).toBe(resolve('elsewhere/store.env'))
  })
})

describe('ITEM_ID', () => {
  it("is Tricobot's store item, not Vector's", () => {
    expect(ITEM_ID).toMatch(/^[a-p]{32}$/)
    expect(ITEM_ID).not.toBe('kknmonbbjifpngmagblfghjhdahhnboa')
  })
})

describe('describeRevision', () => {
  it('shows versions and state', () => {
    expect(describeRevision({ state: 'PENDING_REVIEW', distributionChannels: [{ crxVersion: '1.0.1', deployPercentage: 100 }] })).toBe(
      '1.0.1 (PENDING_REVIEW)',
    )
    expect(describeRevision(undefined)).toBe('aucune')
  })
})
