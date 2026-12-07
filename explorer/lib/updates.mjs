/**
 * Update routes of the explorer server (spec in-app-updater, contract C2).
 * - `/api/updater/*`: the host updater polls and reports here. Each request carries an HMAC signature, and each answer is signed.
 * - `/api/update`: the owner account reads the state and asks for an update or a check.
 * - All update data stays in memory. After an app restart, the server holds nothing until the next poll.
 * <agent>{@link createApp} in `app.mjs` calls {@link createUpdates} once. The log rule 9 uses `req.explorerQuiet`, which `app.mjs` reads in its `.finally` log line.</agent>
 */
import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto'

/** Route of the owner account. */
export const UPDATE_PATH = '/api/update'
/** Each path that needs a signature (rule 1). */
const UPDATER_PATH = /^\/api\/updater(?:\/|$)/
/** True for `/api/updater` and each path below it. */
export const isUpdaterPath = (pathname) => UPDATER_PATH.test(pathname)

/** Routes of the host updater. */
const UpdaterRoute = Object.freeze({ Poll: '/api/updater/poll', Report: '/api/updater/report' })
/** What a request asks the host updater to do. */
export const UpdateKind = Object.freeze({ Update: 'update', Check: 'check' })
/** `Request.state` (C2). */
const RequestState = Object.freeze({ Pending: 'pending', Delivered: 'delivered', Expired: 'expired' })
/** `JobSnapshot.state` (C2). */
const JobState = Object.freeze({ Running: 'running', Done: 'done', Failed: 'failed' })
/** `Report.state` (C3). */
const ReportState = Object.freeze({
  Current: 'current',
  Available: 'available',
  Blocked: 'blocked',
  Unavailable: 'unavailable',
})

const UPDATER_HEADER = 'x-intellagents-updater'
const ANSWER_HEADER = 'X-Intellagents-Answer'
const JSON_TYPE = 'application/json; charset=utf-8'
/** `t=<ms>, n=<32 hex>, sig=<64 hex>` (rule 1). */
const SIGNATURE_FORMAT = /^t=(\d{1,16}), n=([0-9a-f]{32}), sig=([0-9a-f]{64})$/
const REASON_CODE = /^[a-z][a-z-]{0,39}$/
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/
const GITHUB_PREFIX = 'https://github.com/'

const Limit = Object.freeze({
  /** Largest request body in bytes (rule 7). */
  BodyBytes: 256 * 1024,
  /** Allowed gap between `t` and the server clock, in milliseconds. */
  ClockGapMs: 60_000,
  /** How long the server remembers `n`, in milliseconds. */
  NonceMs: 120_000,
  /** Age at which a request that nobody dropped becomes `expired`. */
  RequestMs: 90_000,
  /** A poll is `online` while it is younger than this. */
  OnlineMs: 90_000,
  Highlights: 30,
  HighlightItems: 8,
  Conflicts: 20,
  Title: 200,
  ItemText: 300,
  FetchError: 300,
  ConflictText: 300,
  /** Cut of each step `message` and of `error` in a poll. */
  PollText: 500,
  LogTailLines: 200,
  LogTailLine: 500,
})

/** An error that the request handler of `app.mjs` turns into an answer with `status`. */
export class UpdateHttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** A field of a poll or a report that breaks a rule of C2. The answer is 400 and names the field. */
class FieldError extends Error {
  constructor(field, problem) {
    super(`${field} ${problem}`)
    this.field = field
    this.problem = problem
  }
}

const sha256Hex = (bytes) => createHash('sha256').update(bytes).digest('hex')
const hmacHex = (key, text) => createHmac('sha256', key).update(text).digest('hex')
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)
/** The length in Unicode code points. */
const length = (text) => {
  let count = 0
  for (const _ of text) count++
  return count
}
/** Cuts `text` to `max` code points. */
const cut = (text, max) => (text.length <= max || length(text) <= max ? text : [...text].slice(0, max).join(''))

/** Reads the raw body. More than `max` bytes gives 413. */
async function readRaw(req, max) {
  const chunks = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > max) {
      req.pause()
      throw new UpdateHttpError(413, `The request body is larger than ${max} bytes.`)
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

/* ---------- Validation (rule 7). Each function returns a clean copy and ignores unknown keys. ---------- */

const bad = (field, problem) => new FieldError(field, problem)

function string(value, field, max = Infinity) {
  if (typeof value !== 'string') throw bad(field, 'must be a string')
  if (length(value) > max) throw bad(field, `must have at most ${max} characters`)
  return value
}
const nullableString = (value, field, max) => (value === null ? null : string(value, field, max))

function number(value, field) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw bad(field, 'must be a number')
  return value
}
const nullableNumber = (value, field) => (value === null ? null : number(value, field))

function boolean(value, field) {
  if (typeof value !== 'boolean') throw bad(field, 'must be true or false')
  return value
}

function array(value, field, max = Infinity) {
  if (!Array.isArray(value)) throw bad(field, 'must be a list')
  if (value.length > max) throw bad(field, `must have at most ${max} entries`)
  return value
}

function object(value, field) {
  if (!isObject(value)) throw bad(field, 'must be an object')
  return value
}

const stringList = (value, field) => array(value, field).map((entry, index) => string(entry, `${field}[${index}]`))

function commit(value, field) {
  if (value === null) return null
  object(value, field)
  return { sha: string(value.sha, `${field}.sha`), date: string(value.date, `${field}.date`) }
}

function highlight(value, field) {
  object(value, field)
  return {
    title: string(value.title, `${field}.title`, Limit.Title),
    number: nullableNumber(value.number, `${field}.number`),
    parts: stringList(value.parts, `${field}.parts`),
    date: string(value.date, `${field}.date`),
    items: array(value.items, `${field}.items`, Limit.HighlightItems).map((item, index) => {
      const at = `${field}.items[${index}]`
      object(item, at)
      return {
        title: string(item.title, `${at}.title`, Limit.Title),
        text: string(item.text, `${at}.text`, Limit.ItemText),
      }
    }),
  }
}

function conflict(value, field) {
  const text = string(value, field, Limit.ConflictText)
  if (CONTROL_CHARACTER.test(text)) throw bad(field, 'must not hold a control character')
  return text
}

/**
 * Checks a `Report` (C3) and returns a clean copy.
 * - `compareUrl` is kept only when it starts with `https://github.com/` (rule 8).
 * @throws {FieldError} the first field that breaks a rule
 */
function cleanReport(body) {
  const impact = object(body.impact, 'impact')
  const collector = impact.collector === null ? null : object(impact.collector, 'impact.collector')
  const reasonCode = body.reasonCode
  if (reasonCode !== null && (typeof reasonCode !== 'string' || !REASON_CODE.test(reasonCode)))
    throw bad('reasonCode', 'must be null or match ^[a-z][a-z-]{0,39}$')
  const compareUrl = nullableString(body.compareUrl, 'compareUrl')
  return {
    checkedAt: number(body.checkedAt, 'checkedAt'),
    checkId: nullableString(body.checkId, 'checkId'),
    fetchedAt: nullableNumber(body.fetchedAt, 'fetchedAt'),
    fetchError: nullableString(body.fetchError, 'fetchError', Limit.FetchError),
    state: string(body.state, 'state'),
    reasonCode,
    branch: nullableString(body.branch, 'branch'),
    upstream: nullableString(body.upstream, 'upstream'),
    current: commit(body.current, 'current'),
    latest: commit(body.latest, 'latest'),
    behind: number(body.behind, 'behind'),
    ahead: number(body.ahead, 'ahead'),
    changes: number(body.changes, 'changes'),
    conflicts: array(body.conflicts, 'conflicts', Limit.Conflicts).map((entry, index) =>
      conflict(entry, `conflicts[${index}]`),
    ),
    highlights: array(body.highlights, 'highlights', Limit.Highlights).map((entry, index) =>
      highlight(entry, `highlights[${index}]`),
    ),
    more: number(body.more, 'more'),
    authors: number(body.authors, 'authors'),
    compareUrl: compareUrl?.startsWith(GITHUB_PREFIX) ? compareUrl : null,
    impact: {
      app: boolean(impact.app, 'impact.app'),
      database: boolean(impact.database, 'impact.database'),
      views: impact.views === null ? null : stringList(impact.views, 'impact.views'),
      storedLines: nullableNumber(impact.storedLines, 'impact.storedLines'),
      collector:
        collector === null
          ? null
          : {
              from: nullableString(collector.from, 'impact.collector.from'),
              to: string(collector.to, 'impact.collector.to'),
            },
    },
  }
}

/** A step event of a job (C1 without `step`). A poll is never refused for length, so long texts are cut. */
function cleanStep(value, field) {
  object(value, field)
  const step = { state: string(value.state, `${field}.state`) }
  if (typeof value.message === 'string') step.message = cut(value.message, Limit.PollText)
  for (const key of ['done', 'total']) if (Number.isInteger(value[key])) step[key] = value[key]
  if (typeof value.to === 'string') step.to = cut(value.to, Limit.PollText)
  return step
}

/** The `JobSnapshot` of a poll with the cuts of rule 7. */
function cleanJob(value, field) {
  if (value === null) return null
  object(value, field)
  const steps = object(value.steps ?? {}, `${field}.steps`)
  const error = value.error ?? null
  return {
    id: string(value.id, `${field}.id`),
    state: string(value.state, `${field}.state`),
    startedAt: number(value.startedAt, `${field}.startedAt`),
    finishedAt: nullableNumber(value.finishedAt ?? null, `${field}.finishedAt`),
    steps: Object.fromEntries(
      Object.entries(steps).map(([name, step]) => [name, cleanStep(step, `${field}.steps.${name}`)]),
    ),
    error: error === null ? null : cut(string(error, `${field}.error`), Limit.PollText),
    code: nullableNumber(value.code ?? null, `${field}.code`),
    logTail: array(value.logTail ?? [], `${field}.logTail`)
      .slice(-Limit.LogTailLines)
      .map((line, index) => cut(string(line, `${field}.logTail[${index}]`), Limit.LogTailLine)),
  }
}

/** The `Collector` of a poll: the installed collector version, or `null` when the collector belongs to another install. */
function cleanCollector(value, field) {
  if (value === null) return null
  return { version: nullableString(object(value, field).version ?? null, `${field}.version`) }
}

function parseObject(raw) {
  const body = JSON.parse(raw.toString('utf8'))
  if (!isObject(body)) throw new Error('not an object')
  return body
}

/**
 * Builds the update routes. The state lives in this closure, one set for each app.
 * @param {object} options
 * @param {string} [options.key] - `IDB_UPDATER_PASSWORD`. An empty key refuses each updater request.
 * @param {() => number} options.now - the clock of rules 1, 4 and 6 (`createApp` option `now`)
 * @param {Function} options.send - `send` of `app.mjs`
 * @param {Function} options.readJson - `readJson` of `app.mjs`
 */
export function createUpdates({ key, now, send, readJson }) {
  /** The newest valid report (already cleaned), or `null` after an app start. */
  let report = null
  /** The last poll with the answer 200: `{ at, collector, job }`. */
  let lastPoll = null
  /** The one request that is not dropped yet: `{ id, kind, requestedAt, state }`. */
  let request = null
  /** `n` of each signed request, with the time at which the memory ends. Only a valid signature adds an entry. */
  const nonces = new Map()

  const online = (at) => lastPoll !== null && at - lastPoll.at < Limit.OnlineMs

  /** Marks a request that nobody dropped within 90 s as `expired` (rule 4). */
  function settle(at) {
    if (request && request.state !== RequestState.Expired && at - request.requestedAt >= Limit.RequestMs)
      request.state = RequestState.Expired
  }

  /** Why the headers refuse the request, or the parsed signature header. Runs before the body read. */
  function checkHeaders(req) {
    if (!key || req.headers.authorization !== undefined || req.url.includes('?'))
      return { error: 'Sign the request with the updater key.' }
    const match = SIGNATURE_FORMAT.exec(req.headers[UPDATER_HEADER] ?? '')
    if (!match) return { error: 'Sign the request with the updater key.' }
    const [, t, n, sig] = match
    const at = now()
    if (Math.abs(at - Number(t)) > Limit.ClockGapMs)
      return { error: 'The clocks of the app and the updater differ by more than 60 s.' }
    if (Number(t) < at - process.uptime() * 1000) return { error: 'The request was signed before the app started.' }
    if ((nonces.get(n) ?? 0) > at) return { error: 'The request was already used.' }
    return { t, n, sig }
  }

  function signatureMatches(req, pathname, { t, n, sig }, raw) {
    const expected = hmacHex(key, `${req.method}\n${pathname}\n${t}\n${n}\n${sha256Hex(raw)}`)
    const given = Buffer.from(sig, 'hex')
    const wanted = Buffer.from(expected, 'hex')
    return given.length === wanted.length && timingSafeEqual(given, wanted)
  }

  /** Writes an answer with its `X-Intellagents-Answer` signature. */
  function answer(res, n, status, body) {
    const text = JSON.stringify(body)
    const sig = hmacHex(key, `answer\n${n}\n${status}\n${sha256Hex(Buffer.from(text))}`)
    send(res, status, text, { 'Content-Type': JSON_TYPE, [ANSWER_HEADER]: `sig=${sig}` })
  }

  /** @returns {{ body: object, quiet: boolean }} the poll answer and the log rule 9 */
  function applyPoll(body, at) {
    settle(at)
    const collector = cleanCollector(body.collector ?? null, 'collector')
    const job = cleanJob(body.job ?? null, 'job')
    const previous = lastPoll?.job ?? null
    const changed = (job?.id ?? null) !== (previous?.id ?? null) || (job?.state ?? null) !== (previous?.state ?? null)
    lastPoll = { at, collector, job }
    if (request) {
      const finished =
        request.kind === UpdateKind.Update && job && (job.id === request.id || job.state === JobState.Running)
      const staleExpired = request.state === RequestState.Expired && job && job.id !== previous?.id
      if (finished || staleExpired) request = null
    }
    let delivered = null
    if (request && request.state !== RequestState.Expired && job?.state !== JobState.Running) {
      request.state = RequestState.Delivered
      delivered = { id: request.id, kind: request.kind }
    }
    return { body: { request: delivered, needReport: report === null }, quiet: delivered === null && !changed }
  }

  function applyReport(body, at) {
    settle(at)
    report = cleanReport(body)
    if (request) {
      const answered = request.kind === UpdateKind.Check && report.checkId === request.id
      if (answered || request.state === RequestState.Expired) request = null
    }
    return { ok: true }
  }

  /**
   * Handles `/api/updater/*` (rule 1).
   * - 401 for each request without a valid signature, 413 for a body over 256 KiB.
   * - A request with a valid signature gets a signed answer, also for 400 and 404.
   */
  async function handleUpdater(req, res, pathname) {
    const checked = checkHeaders(req)
    if (checked.error) return send(res, 401, { error: checked.error })
    const raw = await readRaw(req, Limit.BodyBytes)
    if (!signatureMatches(req, pathname, checked, raw)) return send(res, 401, { error: 'The signature is not valid.' })
    // One synchronous step: check again, then remember. Two copies of one request cannot both pass.
    const at = now()
    if ((nonces.get(checked.n) ?? 0) > at) return send(res, 401, { error: 'The request was already used.' })
    for (const [used, until] of nonces) if (until <= at) nonces.delete(used)
    nonces.set(checked.n, at + Limit.NonceMs)
    const { n } = checked
    const route = Object.values(UpdaterRoute).includes(pathname)
    if (!route) return answer(res, n, 404, { error: 'Unknown API route.' })
    if (req.method !== 'POST') return answer(res, n, 405, { error: 'Use POST.' })
    let body
    try {
      body = parseObject(raw)
    } catch {
      return answer(res, n, 400, { error: 'The request body is not a JSON object.' })
    }
    const label = pathname === UpdaterRoute.Poll ? 'poll' : 'report'
    try {
      if (pathname === UpdaterRoute.Poll) {
        const { body: result, quiet } = applyPoll(body, at)
        if (quiet) req.explorerQuiet = true
        return answer(res, n, 200, result)
      }
      return answer(res, n, 200, applyReport(body, at))
    } catch (error) {
      if (!(error instanceof FieldError)) throw error
      return answer(res, n, 400, { error: `The ${label} field "${error.field}" ${error.problem}.` })
    }
  }

  /** The `Status` of C2 for the owner. */
  function status(at) {
    settle(at)
    if (lastPoll === null) return { canUpdate: false }
    return {
      canUpdate: true,
      report,
      updater: { seenAt: lastPoll.at, online: online(at), collector: lastPoll.collector },
      job: lastPoll.job,
      request: request && { ...request },
    }
  }

  /** The owner check of rule 2: the origin rule of `manageAgentTokens`, then `X-Expected-Account`. Returns a refusal or `null`. */
  function postRefusal(req, owner) {
    const { origin, 'sec-fetch-site': site } = req.headers
    const expectedOrigin = req.explorerAccountOrigin
    if (!expectedOrigin || (site !== undefined && site !== 'same-origin') || origin !== expectedOrigin)
      return { status: 403, error: 'Update this install on the site where you signed in.' }
    if (req.headers['x-expected-account'] !== owner)
      return { status: 409, error: 'Your account changed. Reload the page.' }
    return null
  }

  /** Refusals of rule 3. Returns `{ status, error }` or `null`. */
  function updateRefusal(kind, at) {
    if (lastPoll === null)
      return { status: 503, error: 'The updater did not answer since the app restarted. Try again in 1 minute.' }
    if (!online(at))
      return { status: 503, error: 'The updater on this computer is not running. Run ./intellagents up once.' }
    const job = lastPoll.job
    if ((request && request.state !== RequestState.Expired) || job?.state === JobState.Running)
      return { status: 409, error: 'An update or a check runs now.' }
    if (kind === UpdateKind.Update) {
      if (report?.state === ReportState.Blocked)
        return {
          status: 409,
          error: 'Local commits or edits block the update. Follow the steps in the update details.',
        }
      if (report?.state !== ReportState.Available && job?.state !== JobState.Failed)
        return { status: 409, error: 'There is no update to install.' }
    }
    return null
  }

  /** Handles `/api/update` for a signed-in account (rule 2). */
  async function handleUpdate(req, res) {
    const owner = req.explorerAccountId
    const isOwner = req.explorerInstallOwner === true && Boolean(owner)
    const at = now()
    if (req.method === 'GET') {
      req.explorerQuiet = true
      return send(res, 200, isOwner ? status(at) : { canUpdate: false })
    }
    if (req.method !== 'POST')
      return send(res, 405, { error: 'Use GET to read the state or POST to start an update.' }, { Allow: 'GET, POST' })
    if (!isOwner) return send(res, 403, { error: 'Only an owner account can update this install.' })
    const refusal = postRefusal(req, owner)
    if (refusal) return send(res, refusal.status, { error: refusal.error })
    const { action } = await readJson(req)
    if (!Object.values(UpdateKind).includes(action))
      return send(res, 400, { error: 'Send an action: "update" or "check".' })
    settle(at)
    const refused = updateRefusal(action, at)
    if (refused) return send(res, refused.status, { error: refused.error })
    request = { id: randomUUID(), kind: action, requestedAt: at, state: RequestState.Pending }
    return send(res, 200, { request: { ...request } })
  }

  return { handleUpdater, handleUpdate }
}
