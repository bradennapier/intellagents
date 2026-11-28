/** A kernel lock keeps one Ask producer per thread across services that share the directory. @packageDocumentation */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { RequestError } from './errors'

export async function tryStreamLock(
  kind: 'thread' | 'run' | 'thread-state',
  id: string,
): Promise<FileHandle | undefined> {
  // Reuse 4096 files per kind. Never unlink a live lock's inode when another service can open it.
  const bucket = createHash('sha256').update(id).digest('hex').slice(0, 3)
  const directory = process.env.ASK_STREAM_LOCK_DIR ?? '/var/lib/ask-stream-locks'
  const path = join(directory, kind + '-' + bucket)
  // On Linux a shared descriptor can hold an exclusive flock even when opened read-only.
  let handle: FileHandle
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    try {
      handle = await open(path, constants.O_RDONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644)
      try {
        await handle.chmod(0o644)
      } catch (error) {
        await handle.close()
        throw error
      }
    } catch (other) {
      if (!(other instanceof Error && 'code' in other && other.code === 'EEXIST')) throw other
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
    }
  }
  try {
    // The child and this process share the same open file description. The parent's handle retains the lock.
    const status = await new Promise<number | null>((resolve, reject) => {
      const child = spawn('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'ignore', handle.fd] })
      child.once('error', reject)
      child.once('exit', resolve)
    })
    if (status === 0) return handle
    if (status !== 1) throw new Error('Could not lock the Ask stream directory.')
  } catch (error) {
    await handle.close()
    throw error
  }
  await handle.close()
  return undefined
}

/** A reply holds the producer lock for its lifetime, but shares this lock with thread edits only while writing. */
export async function withThreadState<T>(threadId: string, change: () => Promise<T>): Promise<T> {
  const until = performance.now() + 2000
  do {
    const lock = await tryStreamLock('thread-state', threadId)
    if (lock) {
      try {
        return await change()
      } finally {
        await lock.close()
      }
    }
    await delay(30)
  } while (performance.now() < until)
  throw new RequestError('This thread is being saved. Try again in a moment.', 409)
}
