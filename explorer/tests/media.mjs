import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import {
  MEDIA_CONCURRENCY,
  MEDIA_MEMORY_BYTES,
  base64Bytes,
  blockOf,
  cleanType,
  contentDisposition,
  createLimiter,
  createMediaRoutes,
  mediaHeaders,
  mediaItemsOf,
  parseDataUrl,
  typeOfName,
} from '../lib/media.mjs'
import { call, startApp } from './helpers.mjs'

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
const PNG_BASE64 = PNG.toString('base64')

/** A valid one-page PDF of about 590 bytes: catalog, pages, one page with one line of text, a font, and the cross-reference table. */
function makePdf() {
  const stream = 'BT /F1 24 Tf 40 70 Td (Fixture PDF page) Tj ET'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 144] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const PDF = makePdf()
const PDF_CSP = "default-src 'none'; frame-ancestors 'self'"

const claudeLine = JSON.stringify({
  uuid: 'u1',
  type: 'user',
  message: {
    role: 'user',
    content: [
      { type: 'text', text: 'Look' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } },
      {
        type: 'tool_result',
        tool_use_id: 't1',
        content: [
          { type: 'text', text: 'read' },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG_BASE64 } },
        ],
      },
      {
        type: 'document',
        title: 'spec.pdf',
        source: { type: 'base64', media_type: 'application/pdf', data: Buffer.from('%PDF-1.7').toString('base64') },
      },
    ],
  },
})

/** A Claude Code prompt line with an attached PDF (a `document` block, part 1) and a tool result whose second item is an outside URL. */
const documentLine = JSON.stringify({
  uuid: 'u2',
  type: 'user',
  message: {
    role: 'user',
    content: [
      { type: 'text', text: 'Read this spec' },
      {
        type: 'document',
        title: 'spec.pdf',
        source: { type: 'base64', media_type: 'application/pdf', data: PDF.toString('base64') },
      },
      {
        type: 'tool_result',
        tool_use_id: 't2',
        content: [
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PNG_BASE64 } },
          { type: 'image', source: { type: 'url', url: 'https://example.org/page.png' } },
        ],
      },
    ],
  },
})

describe('media item extraction', () => {
  test('a Claude image block, a tool result image and a document', () => {
    const line = JSON.parse(claudeLine)
    assert.deepEqual(mediaItemsOf(blockOf(line, 0)), [])
    assert.deepEqual(mediaItemsOf(blockOf(line, 1)), [{ type: 'image/png', base64: PNG_BASE64, name: undefined }])
    assert.deepEqual(
      mediaItemsOf(blockOf(line, 2)).map((item) => item.type),
      ['image/jpeg'],
    )
    assert.deepEqual(mediaItemsOf(blockOf(line, 3)), [
      { type: 'application/pdf', base64: Buffer.from('%PDF-1.7').toString('base64'), name: 'spec.pdf' },
    ])
  })

  test('a mid-turn message: the blocks of a queued_command prompt array, by block index', () => {
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG_BASE64 } }
    const line = {
      type: 'attachment',
      uuid: 'q-1',
      attachment: { type: 'queued_command', prompt: [{ type: 'text', text: '' }, image] },
    }
    assert.deepEqual(mediaItemsOf(blockOf(line, 0)), [])
    assert.deepEqual(mediaItemsOf(blockOf(line, 1)), [{ type: 'image/png', base64: PNG_BASE64, name: undefined }])
    assert.equal(blockOf({ type: 'attachment', attachment: { type: 'queued_command', prompt: 'Only text.' } }, 0), null)
  })

  test('a Codex input image and a Codex tool output array', () => {
    const message = {
      payload: {
        type: 'message',
        content: [
          { type: 'input_text', text: 'x' },
          { type: 'input_image', image_url: `data:image/png;base64,${PNG_BASE64}` },
        ],
      },
    }
    assert.deepEqual(mediaItemsOf(blockOf(message, 1)), [{ type: 'image/png', base64: PNG_BASE64 }])
    const output = {
      payload: {
        type: 'function_call_output',
        output: [
          { type: 'input_text', text: 'x' },
          { type: 'input_image', image_url: `data:image/webp;base64,${PNG_BASE64}` },
        ],
      },
    }
    assert.deepEqual(
      mediaItemsOf(blockOf(output, 0)).map((item) => item.type),
      ['image/webp'],
    )
    assert.equal(blockOf(output, 1), null)
  })

  test('a Pi image block of a prompt, and the images of a Pi tool result as one part', () => {
    const image = { type: 'image', data: PNG_BASE64, mimeType: 'image/png' }
    const prompt = { type: 'message', message: { role: 'user', content: [{ type: 'text', text: 'x' }, image] } }
    assert.deepEqual(mediaItemsOf(blockOf(prompt, 0)), [])
    assert.deepEqual(mediaItemsOf(blockOf(prompt, 1)), [{ type: 'image/png', base64: PNG_BASE64, name: undefined }])
    const result = {
      type: 'message',
      message: { role: 'toolResult', toolCallId: 'c1', content: [{ type: 'text', text: 'x' }, image] },
    }
    assert.deepEqual(mediaItemsOf(blockOf(result, 0)), [{ type: 'image/png', base64: PNG_BASE64, name: undefined }])
    assert.equal(blockOf(result, 1), null)
    const extension = { type: 'custom_message', customType: 'shot', content: [{ type: 'text', text: 'x' }, image] }
    assert.deepEqual(mediaItemsOf(blockOf(extension, 0)), [{ type: 'image/png', base64: PNG_BASE64, name: undefined }])
  })

  test('data URLs, types and file names', () => {
    assert.deepEqual(parseDataUrl('data:text/plain,a%20b'), {
      type: 'text/plain',
      base64: Buffer.from('a b').toString('base64'),
    })
    assert.equal(parseDataUrl('https://example.org/a.png'), null)
    assert.equal(cleanType('IMAGE/PNG; charset=x'), 'image/png')
    assert.equal(cleanType('<script>'), 'application/octet-stream')
    assert.equal(typeOfName('shot.JPEG'), 'image/jpeg')
    assert.equal(typeOfName('page.html'), 'text/html')
    assert.equal(typeOfName('archive.zip'), 'application/octet-stream')
  })

  test('HTML never shows inline and a download names the file', () => {
    const html = mediaHeaders({ type: 'text/html', name: 'page.html', download: false, etag: '"x"' })
    assert.equal(html['Content-Type'], 'application/octet-stream')
    assert.match(html['Content-Disposition'], /^attachment;/)
    assert.match(html['Content-Security-Policy'], /sandbox/)
    const png = mediaHeaders({ type: 'image/png', name: 'a.png', download: false, etag: '"x"' })
    assert.equal(png['Content-Type'], 'image/png')
    assert.match(png['Content-Disposition'], /^inline;/)
    const pdf = mediaHeaders({ type: 'application/pdf', name: 'a.pdf', download: false, etag: '"x"' })
    assert.doesNotMatch(pdf['Content-Security-Policy'], /sandbox/)
    assert.match(pdf['Content-Security-Policy'], /frame-ancestors 'self'/)
    assert.equal(contentDisposition('ä"b.png', true), `attachment; filename="__b.png"; filename*=UTF-8''%C3%A4_b.png`)
  })
})

/** A media handler with fake queries: `parts` maps a part_uid to its row, `lines` maps an offset to the stored line. */
function fakeRoutes({ parts = {}, lines = {}, blob = null, missingTables = false, attachmentsDir } = {}) {
  const json = async (sql, params) => ({ data: parts[params.uid] ? [parts[params.uid]] : [] })
  const raw = async (sql, params) => {
    if (sql.includes('idb.raw_lines')) return Buffer.from(lines[params.offset] ?? '')
    if (missingTables) {
      const { ClickHouseError } = await import('../lib/clickhouse.mjs')
      throw new ClickHouseError(
        "Code: 60. DB::Exception: Unknown table expression identifier 'idb.blobs'. (UNKNOWN_TABLE)",
        400,
      )
    }
    return blob ?? Buffer.alloc(0)
  }
  return createMediaRoutes({ clickhouseUrl: 'http://unused.invalid', readerPassword: 'x', raw, json, attachmentsDir })
}

/** Runs one request through a handler and returns what `send` received. */
async function request(handler, url, headers = {}) {
  let sent
  const send = (res, status, body, extra = {}) => {
    sent = { status, body, headers: extra }
  }
  await handler({ method: 'GET', headers }, {}, new URL(url, 'http://localhost'), send)
  return sent
}

describe('media routes', () => {
  const part = { host: 'h', file_key: 'f', offset: '7', part_index: 2, part_type: 'tool_result' }

  test('a part route returns the image bytes of the chosen item', async () => {
    const handler = fakeRoutes({ parts: { 'u1:2': part }, lines: { 7: claudeLine } })
    const sent = await request(handler, '/api/media/part/s1/u1%3A2?item=0')
    assert.equal(sent.status, 200)
    assert.deepEqual(sent.body, PNG)
    assert.equal(sent.headers['Content-Type'], 'image/jpeg')
    assert.match(sent.headers['Content-Disposition'], /filename="image-1\.jpg"/)
    const again = await request(handler, '/api/media/part/s1/u1%3A2?item=0', { 'if-none-match': sent.headers.ETag })
    assert.equal(again.status, 304)
    assert.equal((await request(handler, '/api/media/part/s1/u1%3A2?item=1')).status, 404)
    assert.equal((await request(handler, '/api/media/part/s1/missing')).status, 404)
    assert.equal((await request(handler, '/api/media/part/s1/u1%3A2?item=-1')).status, 400)
  })

  test('a cut line answers 410', async () => {
    const handler = fakeRoutes({ parts: { 'u1:2': part }, lines: { 7: claudeLine.slice(0, 40) } })
    assert.equal((await request(handler, '/api/media/part/s1/u1%3A2')).status, 410)
  })

  test('a T3 attachment comes from the blob table, else from the T3 folder before the migration', async (t) => {
    const stored = fakeRoutes({ blob: Buffer.concat([Buffer.from('image/png\nshot.png\n'), PNG]) })
    const sent = await request(stored, '/api/media/t3/thread-0001-attachment')
    assert.equal(sent.status, 200)
    assert.deepEqual(sent.body, PNG)
    assert.match(sent.headers['Content-Disposition'], /filename="shot\.png"/)

    const dir = await mkdtemp(path.join(tmpdir(), 'idb-media-'))
    t.after(() => rm(dir, { recursive: true, force: true }))
    await writeFile(path.join(dir, 'thread-0001-attachment.html'), '<script>alert(1)</script>')
    const folder = fakeRoutes({ missingTables: true, attachmentsDir: dir })
    const html = await request(folder, '/api/media/t3/thread-0001-attachment')
    assert.equal(html.status, 200)
    assert.equal(html.headers['Content-Type'], 'application/octet-stream')
    assert.match(html.headers['Content-Disposition'], /^attachment;/)
    assert.equal((await request(folder, '/api/media/t3/thread-0002-attachment')).status, 404)
    assert.equal((await request(folder, '/api/media/t3/..%2Fetc')).status, 404)
  })

  test('a blob route checks the hash format', async () => {
    const handler = fakeRoutes({ blob: Buffer.concat([Buffer.from('application/pdf\n\n'), Buffer.from('%PDF')]) })
    const sent = await request(handler, `/api/media/blob/${'a'.repeat(64)}?download=1`)
    assert.equal(sent.status, 200)
    assert.match(sent.headers['Content-Disposition'], /^attachment;/)
    assert.equal((await request(handler, '/api/media/blob/xyz')).status, 404)
  })

  test('the items route lists each item of a part with its type, name and size', async () => {
    const handler = fakeRoutes({
      parts: { 'u2:1': { ...part, part_index: 1 }, 'u2:2': part },
      lines: { 7: documentLine },
    })
    const pdf = await request(handler, '/api/media/part/s1/u2%3A1/items')
    assert.equal(pdf.status, 200)
    assert.deepEqual(pdf.body, {
      items: [{ index: 0, type: 'application/pdf', name: 'spec.pdf', stored: true, bytes: PDF.length }],
    })
    assert.match(pdf.headers['Cache-Control'], /immutable/)
    assert.equal(
      (await request(handler, '/api/media/part/s1/u2%3A1/items', { 'if-none-match': pdf.headers.ETag })).status,
      304,
    )
    const pages = await request(handler, '/api/media/part/s1/u2%3A2/items')
    assert.deepEqual(pages.body.items, [
      { index: 0, type: 'image/jpeg', name: 'image-1.jpg', stored: true, bytes: PNG.length },
      { index: 1, type: 'application/octet-stream', name: 'file-2.bin', stored: false, bytes: null },
    ])
    assert.equal((await request(handler, '/api/media/part/s1/missing/items')).status, 404)
    assert.equal((await request(handler, '/api/media/part/s1/u2%3A1/other')).status, 404)
  })

  test('a PDF document part and a PDF blob show inline under the PDF CSP, and download on request', async () => {
    const handler = fakeRoutes({
      parts: { 'u2:1': { ...part, part_index: 1 } },
      lines: { 7: documentLine },
      blob: Buffer.concat([Buffer.from('application/pdf\n\n'), PDF]),
    })
    for (const url of ['/api/media/part/s1/u2%3A1', `/api/media/blob/${'b'.repeat(64)}?name=spec.pdf`]) {
      const sent = await request(handler, url)
      assert.equal(sent.status, 200, url)
      assert.deepEqual(sent.body, PDF)
      assert.equal(sent.headers['Content-Type'], 'application/pdf')
      assert.match(sent.headers['Content-Disposition'], /^inline; filename="spec\.pdf"/)
      assert.equal(sent.headers['Content-Security-Policy'], PDF_CSP)
      assert.equal(sent.headers['X-Frame-Options'], 'SAMEORIGIN')
      const download = await request(handler, `${url}${url.includes('?') ? '&' : '?'}download=1`)
      assert.match(download.headers['Content-Disposition'], /^attachment; filename="spec\.pdf"/)
    }
  })

  test('no more than the concurrency limit of media reads run at once, in order', async () => {
    let active = 0
    let peak = 0
    const slow = (answer) => async (sql, params) => {
      active += 1
      peak = Math.max(peak, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      return answer(sql, params)
    }
    const handler = createMediaRoutes({
      clickhouseUrl: 'http://unused.invalid',
      readerPassword: 'x',
      json: slow(() => ({ data: [part] })),
      raw: slow(() => Buffer.from(claudeLine)),
    })
    const sent = await Promise.all(
      Array.from({ length: 10 }, (_, k) => request(handler, `/api/media/part/s1/u${k}?item=0`)),
    )
    assert.deepEqual(
      sent.map((one) => one.status),
      Array(10).fill(200),
    )
    assert.ok(peak <= MEDIA_CONCURRENCY, `peak ${peak}`)
    assert.ok(peak > 1, 'the reads run in parallel up to the limit')
  })

  test('a read whose client went away while it waited does not run', async () => {
    let reads = 0
    let release
    const gate = new Promise((resolve) => {
      release = resolve
    })
    const handler = createMediaRoutes({
      clickhouseUrl: 'http://unused.invalid',
      readerPassword: 'x',
      concurrency: 1,
      json: async () => {
        reads += 1
        await gate
        return { data: [part] }
      },
      raw: async () => Buffer.from(claudeLine),
    })
    const sends = []
    const send = (res, status) => sends.push(status)
    const url = new URL('/api/media/part/s1/u1%3A2', 'http://localhost')
    const first = handler({ method: 'GET', headers: {} }, {}, url, send)
    const gone = handler({ method: 'GET', headers: {} }, { closed: true }, url, send)
    release()
    await Promise.all([first, gone])
    assert.equal(reads, 1)
    assert.deepEqual(sends, [200])
  })

  test('the limiter runs tasks first in, first out', async () => {
    const limit = createLimiter(1)
    const order = []
    await Promise.all(
      [1, 2, 3].map((k) =>
        limit(async () => {
          order.push(k)
        }),
      ),
    )
    assert.deepEqual(order, [1, 2, 3])
    assert.equal(base64Bytes(PNG_BASE64), PNG.length)
    assert.equal(base64Bytes('YQ=='), 1)
  })

  test('both media queries carry the memory limit and one thread, through the app', async (t) => {
    const app = await startApp({
      reply: (record) =>
        record.body.includes('idb.raw_lines')
          ? { body: documentLine }
          : { body: { meta: [], data: [{ ...part, part_index: 1 }], rows: 1 } },
    })
    t.after(() => app.close())
    const res = await fetch(`${app.base}/api/media/part/s1/u2%3A1`, {
      headers: { Cookie: 'fixture-session=test-user' },
    })
    assert.equal(res.status, 200)
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF)
    assert.equal(res.headers.get('content-type'), 'application/pdf')
    assert.equal(res.headers.get('content-security-policy'), PDF_CSP)
    assert.equal(res.headers.get('x-frame-options'), 'SAMEORIGIN')
    const media = app.ch.requests.filter((record) => record.params.get('log_comment') === 'explorer:media')
    assert.equal(media.length, 2)
    for (const record of media) {
      assert.equal(record.params.get('max_memory_usage'), String(MEDIA_MEMORY_BYTES))
      assert.equal(record.params.get('max_threads'), '1')
    }
  })

  test('the app page lets the viewer frame a PDF from its own origin only', async (t) => {
    const app = await startApp({})
    t.after(() => app.close())
    const page = await call(app.base, '/')
    assert.equal(page.status, 200)
    const csp = page.headers.get('content-security-policy')
    assert.match(csp, /frame-src 'self'/)
    assert.match(csp, /frame-ancestors 'none'/)
  })

  test('the explorer serves media only to a signed-in account', async (t) => {
    const app = await startApp({ reply: () => ({ body: { meta: [], data: [], rows: 0 } }) })
    t.after(() => app.close())
    assert.equal((await call(app.base, '/api/media/part/s/u', { auth: false })).status, 401)
    assert.equal((await call(app.base, '/api/media/part/s/u')).status, 404)
    assert.equal((await call(app.base, '/api/media/part/s/u', { method: 'POST' })).status, 405)
  })
})
