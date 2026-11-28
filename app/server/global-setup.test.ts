import { execFileSync } from 'node:child_process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import setup from './global-setup'

vi.mock('node:child_process', () => ({ execFileSync: vi.fn() }))

beforeEach(() => {
  vi.stubEnv('INTELLIGENTS_ENV_FILE', '/nonexistent/intelligents.env')
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetAllMocks()
})

describe('test reader environment', () => {
  it('preserves variables supplied by the caller without using Docker', () => {
    vi.stubEnv('CLICKHOUSE_URL', 'http://test-db.invalid')
    vi.stubEnv('IDB_READER_PASSWORD', 'test-password')
    setup()
    expect(process.env.CLICKHOUSE_URL).toBe('http://test-db.invalid')
    expect(process.env.IDB_READER_PASSWORD).toBe('test-password')
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it('defaults the database URL without replacing a supplied password', () => {
    vi.stubEnv('CLICKHOUSE_URL', undefined)
    vi.stubEnv('IDB_READER_PASSWORD', 'test-password')
    setup()
    expect(process.env.CLICKHOUSE_URL).toBe('http://localhost:18123')
    expect(execFileSync).not.toHaveBeenCalled()
  })

  it('reads the password from one database container without a shell', () => {
    vi.stubEnv('CLICKHOUSE_URL', undefined)
    vi.stubEnv('IDB_READER_PASSWORD', undefined)
    vi.mocked(execFileSync).mockReturnValueOnce('container-1\n').mockReturnValueOnce('test-password\n')
    setup()
    expect(process.env.IDB_READER_PASSWORD).toBe('test-password')
    expect(vi.mocked(execFileSync).mock.calls).toEqual([
      [
        'docker',
        [
          'ps',
          '-q',
          '--filter',
          'label=com.docker.compose.project=intelligents',
          '--filter',
          'label=com.docker.compose.service=db',
        ],
        { encoding: 'utf8', stdio: 'pipe', timeout: 10_000 },
      ],
      [
        'docker',
        ['exec', 'container-1', 'printenv', 'IDB_READER_PASSWORD'],
        { encoding: 'utf8', stdio: 'pipe', timeout: 10_000 },
      ],
    ])
  })

  it('fails without credentials and does not include Docker output in the error', () => {
    vi.stubEnv('IDB_READER_PASSWORD', undefined)
    vi.mocked(execFileSync).mockImplementationOnce(() => {
      throw new Error('private Docker output')
    })
    try {
      setup()
      throw new Error('Expected setup to fail.')
    } catch (error) {
      expect(error).toBeInstanceOf(Error)
      expect(String(error)).toContain('SQL guard tests cannot run without it.')
      expect(String(error)).not.toContain('private Docker output')
    }
    expect(process.env.IDB_READER_PASSWORD).toBeUndefined()
  })

  it.each(['', 'container-1\ncontainer-2\n'])(
    'fails if the container search is empty or ambiguous: %s',
    (containers) => {
      vi.stubEnv('IDB_READER_PASSWORD', undefined)
      vi.mocked(execFileSync).mockReturnValueOnce(containers)
      expect(setup).toThrow('Set IDB_READER_PASSWORD')
      expect(execFileSync).toHaveBeenCalledTimes(1)
    },
  )

  it('fails if the database container has no reader password', () => {
    vi.stubEnv('IDB_READER_PASSWORD', undefined)
    vi.mocked(execFileSync).mockReturnValueOnce('container-1\n').mockReturnValueOnce('\n')
    expect(setup).toThrow('Set IDB_READER_PASSWORD')
  })
})
