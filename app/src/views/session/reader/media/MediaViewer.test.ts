import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MediaKind, type MediaItem, partMediaUrl } from './media-model'
import { MediaGallery, MediaViewer } from './MediaViewer'

const pdf: MediaItem = {
  key: 'u1:3#0',
  kind: MediaKind.Pdf,
  name: 'spec.pdf',
  type: 'application/pdf',
  bytes: 590,
  url: partMediaUrl('s1', 'u1:3'),
  downloadUrl: partMediaUrl('s1', 'u1:3', 0, true),
  node: 's1',
  partUid: 'u1:3',
}
const image: MediaItem = {
  key: 'u1:1',
  kind: MediaKind.Image,
  name: 'a very long screenshot name.png',
  type: 'image/png',
  bytes: 1200,
  url: partMediaUrl('s1', 'u1:1'),
  downloadUrl: partMediaUrl('s1', 'u1:1', 0, true),
}

/** The viewer's markup with one open item. Effects do not run here, so the dialog markup shows without `showModal`. */
const viewer = (items: readonly MediaItem[], index: number) =>
  renderToStaticMarkup(
    createElement(MediaViewer, {
      items,
      index,
      onIndex: () => {},
      onClose: () => {},
      label: 'Files',
      failed: new Set<string>(),
      onFailed: () => {},
    }),
  )

describe('MediaViewer', () => {
  it('shows a PDF in a frame of its media URL, with a download and an open action', () => {
    const html = viewer([pdf], 0)
    expect(html).toContain(`<iframe src="${pdf.url}" title="spec.pdf">`)
    expect(html).toContain(`href="${pdf.downloadUrl}" download="spec.pdf"`)
    expect(html).toContain('aria-label="Open the original in a new tab"')
    expect(html).not.toContain('Zoom in')
  })

  it('keeps the close button out of the tool row and gives a cut name its text tip', () => {
    const html = viewer([image, pdf], 0)
    expect(html).toMatch(/<\/div><button[^>]*class="icon-button media-viewer-close"/)
    expect(html).toContain('title="a very long screenshot name.png"')
    expect(html).toContain('class="media-zoom-level"')
    expect(html).toContain('aria-pressed="true"')
  })

  it('a file whose bytes are not stored shows the reason and no frame', () => {
    const html = viewer(
      [{ ...pdf, url: null, downloadUrl: null, missing: 'The file was gone when the capture client looked for it.' }],
      0,
    )
    expect(html).toContain('The file was gone when the capture client looked for it.')
    expect(html).not.toContain('<iframe')
  })
})

describe('MediaGallery', () => {
  it('gives each thumbnail and file name a text tip', () => {
    const html = renderToStaticMarkup(createElement(MediaGallery, { items: [image, pdf], label: 'Files' }))
    expect(html).toContain('class="media-thumb-name" title="a very long screenshot name.png"')
    expect(html).toContain('class="media-file-name" title="spec.pdf"')
  })

  it('a tile with no stored bytes shows its reason in the clamped text, with the full reason as its text tip', () => {
    const reason = 'The capture client could not read the file, so it kept its name only.'
    const html = renderToStaticMarkup(
      createElement(MediaGallery, {
        items: [{ ...image, url: null, downloadUrl: null, missing: reason }],
        label: 'Files',
      }),
    )
    expect(html).toContain(`<span class="media-missing-text" title="${reason}">${reason}</span>`)
    expect(html).not.toContain('<img')
  })

  it('a viewer without zoom or an event link has no empty tool row', () => {
    const html = viewer([pdf], 0)
    expect(html).not.toContain('media-viewer-tools')
    expect(html).toContain('class="media-viewer-group media-viewer-files"')
  })
})
