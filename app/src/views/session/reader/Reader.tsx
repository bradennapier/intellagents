import { getRouteApi } from '@tanstack/react-router'
import {
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  ChevronUpIcon,
  SearchIcon,
} from 'lucide-react'
import {
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react'
import { formatNumber, toNumber } from '../../../data/format'
import { usePublishPageContext } from '../../../shell/agent-context'
import { announce } from '../../../shell/announce'
import { Anatomy } from '../Anatomy'
import { fetchSessionQuery, SessionQuery } from '../data'
import { SessionView } from '../search'
import { nodeName, rootOf, spawnMap, threadMap, type TreeNode } from '../tree-model'
import { ReaderContext, type ReaderContextValue } from './context'
import { clearHighlights, findRanges, nativeHighlights, paintHighlights } from './find'
import { TurnList } from './parts'
import { scrollTop, settleAt, SETTLE_MS } from './scroll-settle'
import { Timeline, TIMELINE_ID, useRailFits } from './Timeline'
import { TimelineButton } from './TimelineSheet'
import {
  EMPTY_WINDOW,
  mergeRequests,
  mergeWindow,
  modeFor,
  nextHitOutside,
  PAGE_SIZE,
  pageCount,
  pageOfN,
  pageRange,
  parseRows,
  type RequestRow,
  matchScroll,
  requestFor,
  targetMatchIndex,
  requestRowSchema,
  type SearchHit,
  totalForJump,
  transcriptRowSchema,
  type TranscriptWindow,
  WindowMode,
} from './transcript-model'
import { unfold } from './widgets'
import { ReaderTextViewToggle } from './FormatSwitch'
import { useStickyBarHeight } from '../sticky-bar'
import './reader-phone.css'

const sessionRoute = getRouteApi('/session/$id')

const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** A main-list item, never one inside a subagent read in place. */
const MAIN_ITEM = '.t-item:not(.nested *)'
/** Data attributes the reader sets on items itself. React never renders them, so a re-render keeps them. */
const ItemAttr = {
  /** Turns `content-visibility: auto` off, so a jump target and its neighbours keep their real size. */
  CvOff: 'data-cv-off',
  /** The part of the last jump: a static outline that also marks it under reduced motion. */
  Target: 'data-target',
} as const

/** A part inside a code card (`parts.tsx` `CodeCard`), never one inside a subagent read in place. */
const CODE_PART = '.code-part:not(.nested *)'

/** A main-list turn, never one inside a subagent read in place. */
const MAIN_TURN = '.turn:not(.nested *)'

/** The reader's keys (reader audit R12). The "How to read the timeline" card lists them (`TimelineCards.tsx` `LegendCard`). */
const KEY_STEPS: Readonly<Record<string, { selector: string; dir: 1 | -1 }>> = {
  j: { selector: MAIN_ITEM, dir: 1 },
  k: { selector: MAIN_ITEM, dir: -1 },
  ']': { selector: MAIN_TURN, dir: 1 },
  '[': { selector: MAIN_TURN, dir: -1 },
}

/** The stated cap of `session_search.sql` rows (`rowCap` of `/api/query`). */
const FIND_ROW_CAP = 10_000

interface FindState {
  q: string
  /** Server matches of the whole node, sorted by `target_n`. Null while the search runs. */
  hits: SearchHit[] | null
  /** Part UIDs with matches past the transcript cut (`session_search.sql` `late`). Their renderers load the full text, so find reaches those matches. */
  late: ReadonlySet<string>
  totals: { parts: number; hits: number } | null
  capped: boolean
  error: string | null
}

const NO_LATE: ReadonlySet<string> = new Set()

const NO_FIND: FindState = { q: '', hits: [], late: NO_LATE, totals: null, capped: false, error: null }

interface Match {
  range: Range
  /** The main-list item that holds the match. */
  item: HTMLElement | null
}

/** A {@link settleAt} step that keeps `element` at its `scroll-margin` position under the sticky bars. */
function settlePart(root: HTMLElement, element: HTMLElement): () => void {
  return settleAt(
    root,
    () => element.getBoundingClientRect().top,
    () => scrollTop() + (Number.parseFloat(getComputedStyle(element).scrollMarginBlockStart) || 0),
  )
}

/** The `data-n` of the first loaded part whose bottom is below the sticky bar, or 0. */
function firstVisiblePart(root: HTMLElement | null): number {
  const top = scrollTop()
  for (const item of root?.querySelectorAll<HTMLElement>(MAIN_ITEM) ?? [])
    if (item.getBoundingClientRect().bottom > top) return Number(item.dataset.n ?? 0)
  return 0
}

export interface ReaderProps {
  routeId: string
  node: TreeNode
  defaultNode: string
  nodes: readonly TreeNode[]
  /** The "Session tree" button at the start of the sticky bar. The page owns it, because the tree drawer outlives this component. */
  treeButton?: ReactNode
  /** The lineage line under the sticky bar ("Subagent of …"), for a node that is not the tree's top. The page builds it (`LineageLine.tsx`). */
  lineage?: ReactNode
  /** Called when a plain click in the timeline rail opens a subagent or a workflow run: the page refocuses after the remount (`SessionPage.tsx` `focusTreeButton`). */
  onOpenNode?: (() => void) | undefined
}

/**
 * While `active`, calls `onChange` 150 ms after the last text change under `root`.
 * - Streamdown replaces the text of a reply's code block when its highlighting arrives, after the first render. A thinking row or injected text replaces its plain text with Markdown on first open (`LazyMarkdown` in `parts.tsx`).
 *   The find ranges then point at removed text nodes, so the reader collects them again.
 * - Tool card code colors (`code-paint.ts`) are highlights too: they change no nodes and need no new collect.
 * - Attribute changes are not watched: find itself sets attributes, and its highlights change no nodes.
 */
function useTextChanges(root: { readonly current: HTMLElement | null }, active: boolean, onChange: () => void) {
  useEffect(() => {
    const element = root.current
    if (!element || !active) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new MutationObserver(() => {
      clearTimeout(timer)
      timer = setTimeout(onChange, 150)
    })
    observer.observe(element, { childList: true, characterData: true, subtree: true })
    return () => {
      observer.disconnect()
      clearTimeout(timer)
    }
  }, [root, active, onChange])
}

/**
 * The transcript reader (the old `mountReader`, `explorer/public/reader.js:152`).
 * - A window of loaded pages of 200 parts. "Load earlier" and "Load more" grow it; the pager and far jumps replace it. Loaded parts stay in the page (no virtual list), so browser find sees them.
 * - Deep links: `?part=` jumps to a part, `?page=` opens a page, `?q=` runs find, `?view=anatomy` opens and focuses the anatomy.
 * - The sticky bar (spec unified-explorer U9): the tree button, the node name as the transcript heading, find, and the page controls.
 * - On a phone (`reader-phone.css`) the bar is one row: find opens a second row, and the pager shows "‹ 1/8 ›". Where the rail does not render, the bar has the "Timeline" button ({@link TimelineButton}).
 * - Publishes the node and the selected part, else the part at the top of the viewport, as the page context.
 * - The timeline rail (spec U13, {@link Timeline}) sits beside the transcript in `.reader-body` and jumps through `goToN`.
 *
 * <agent>
 * - Remount per node: the session page keys this component by node id, so no state crosses nodes.
 * - Jumps wait for the window state to commit, then scroll in a layout effect ({@link ReaderProps}). Items are found by `data-n` under {@link MAIN_ITEM}; a thinking row carries only its first part's `data-n`, so `itemFor` falls back to the nearest lower n. A part inside a code card is found by its {@link CODE_PART} mark first.
 * - The URL keeps `page` = first loaded page and drops `part` once the window no longer holds it; writes use `replace` and `resetScroll: false`.
 * </agent>
 */
export function Reader({ routeId, node, defaultNode, nodes, treeButton, lineage, onOpenNode }: ReaderProps) {
  const search = sessionRoute.useSearch()
  const navigate = sessionRoute.useNavigate()
  const nodeId = node.session_id
  const [window_, setWindow] = useState<TranscriptWindow>(EMPTY_WINDOW)
  const [total, setTotal] = useState(node.parts)
  const [requests, setRequests] = useState<RequestRow[]>([])
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | undefined>(search.part)
  const [topPart, setTopPart] = useState<string | undefined>(undefined)
  const [contentVersion, contentChanged] = useReducer((value: number) => value + 1, 0)
  const windowRef = useRef(window_)
  const totalRef = useRef(total)
  const busyRef = useRef(false)
  const alive = useRef(true)
  const transcriptRef = useRef<HTMLDivElement>(null)
  const barRef = useRef<HTMLDivElement>(null)
  const pendingFocus = useRef<{ n: number; initial: boolean } | null>(null)
  /** The part count of the first load. A later, higher count means the session is live (reader audit R14). */
  const firstTotal = useRef<number | null>(null)
  const prependAnchor = useRef<{ n: string; top: number } | null>(null)
  /** The stop function of the running {@link settleAt} step. A new jump or a new current match stops it first. */
  const settling = useRef<(() => void) | null>(null)
  /** The part number of the last jump, for the find match inside it ({@link targetMatchIndex}). */
  const targetN = useRef<number | null>(null)

  useLayoutEffect(() => {
    windowRef.current = window_
    totalRef.current = total
  })
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  const partUid = selected ?? topPart
  usePublishPageContext({ sessionId: nodeId, ...(partUid ? { partUid } : {}) })

  const children = useMemo(() => spawnMap(nodes), [nodes])
  const threads = useMemo(() => threadMap(nodes), [nodes])
  const treeTop = useMemo(() => rootOf(nodes)?.session_id ?? nodeId, [nodes, nodeId])
  const pages = pageCount(total)

  const itemFor = useCallback((n: number): HTMLElement | null => {
    const root = transcriptRef.current
    if (!root) return null
    for (let k = n; k >= Math.max(1, n - PAGE_SIZE); k -= 1) {
      const element = root.querySelector<HTMLElement>(`${MAIN_ITEM}[data-n="${k}"]`)
      if (element) return element
    }
    return null
  }, [])

  /**
   * Scrolls to part `n`, moves focus to it and pulses it (modern-web-guidance "scroll-target-on-load": focus is set by hand). The part lands under the sticky bars, in the top third (trace F3).
   * - A later part of a joined thinking row: the row opens, and the part's own body (`.thinking-part[data-n]`) lands under the bars, not the row top (review B M2).
   * - A part inside a code card (`.code-part[data-n]`, U18): the card and the inner tool card open, and the inner part lands under the bars. Its item can have a lower `data-n` than a row between them (a Poll row), so the mark is found first.
   */
  const showN = useCallback(
    (n: number, initial: boolean) => {
      const root = transcriptRef.current
      const codePart = root?.querySelector<HTMLElement>(`${MAIN_ITEM} ${CODE_PART}[data-n="${n}"]`) ?? null
      const element = codePart?.closest<HTMLElement>(MAIN_ITEM) ?? itemFor(n)
      if (!element || !root) return
      const inner =
        codePart ??
        (element.dataset.n === String(n) ? null : element.querySelector<HTMLElement>(`.thinking-part[data-n="${n}"]`))
      if (inner) unfold(inner)
      const card = codePart?.querySelector<HTMLDetailsElement>(':scope > .tcard > details')
      if (card) card.open = true
      const anchor = inner ?? element
      targetN.current = n
      settling.current?.()
      settling.current = null
      let sibling: Element | null = element
      for (let step = 0; step < 4 && sibling; step += 1, sibling = sibling.previousElementSibling)
        sibling.setAttribute(ItemAttr.CvOff, '')
      sibling = element.nextElementSibling
      for (let step = 0; step < 3 && sibling; step += 1, sibling = sibling.nextElementSibling)
        sibling.setAttribute(ItemAttr.CvOff, '')
      transcriptRef.current?.querySelector(`[${ItemAttr.Target}]`)?.removeAttribute(ItemAttr.Target)
      element.setAttribute(ItemAttr.Target, '')
      const still = initial || reducedMotion()
      anchor.scrollIntoView({ block: 'start', behavior: still ? 'instant' : 'smooth' })
      if (still) settling.current = settlePart(root, anchor)
      else {
        /** Rows above the target can change height while a smooth scroll runs (`content-visibility`); the settle step lands it. */
        addEventListener(
          'scrollend',
          () => {
            if (targetN.current === n && !settling.current) settling.current = settlePart(root, anchor)
          },
          { once: true },
        )
        const brand = getComputedStyle(element).getPropertyValue('--accent').trim() || 'currentColor'
        element.animate([{ boxShadow: `0 0 0 4px ${brand}` }, { boxShadow: '0 0 0 0 transparent' }], {
          duration: 1400,
          easing: 'ease-out',
          delay: 250,
        })
      }
      element.tabIndex = -1
      element.focus({ preventScroll: true })
      const uid = element.dataset.uid
      if (uid) setSelected(uid)
    },
    [itemFor],
  )

  /** Loads page `page` into the window in `mode`. Resolves to true when the rows are in the state. */
  const loadPage = useCallback(
    async (page: number, mode: WindowMode): Promise<boolean> => {
      if (busyRef.current || page < 0 || page >= pageCount(totalRef.current)) return false
      busyRef.current = true
      setBusy(true)
      setLoadError(null)
      try {
        const [transcript, requestRows] = await Promise.all([
          fetchSessionQuery(SessionQuery.Transcript, { node: nodeId, ...pageRange(page) }),
          fetchSessionQuery(SessionQuery.Requests, { node: nodeId, ...pageRange(page) }),
        ])
        if (!alive.current) return false
        const rows = parseRows(transcript.rows, transcriptRowSchema)
        if (mode === WindowMode.Prepend && !pendingFocus.current) {
          const first = transcriptRef.current?.querySelector<HTMLElement>(MAIN_ITEM)
          if (first?.dataset.n) prependAnchor.current = { n: first.dataset.n, top: first.getBoundingClientRect().top }
        }
        if (rows[0]?.total) {
          firstTotal.current ??= rows[0].total
          setTotal(rows[0].total)
        }
        setRequests((current) => mergeRequests(current, parseRows(requestRows.rows, requestRowSchema)))
        setWindow((current) => mergeWindow(current, page, rows, mode))
        return true
      } catch (failure) {
        if (alive.current) setLoadError(failure instanceof Error ? failure.message : String(failure))
        return false
      } finally {
        busyRef.current = false
        if (alive.current) setBusy(false)
      }
    },
    [nodeId],
  )

  /** Shows part `n`: loads its page when needed (next to the window, or in place of it), then scrolls to it. Resolves to false when its page did not load. */
  const goToN = useCallback(
    async (n: number, initial = false): Promise<boolean> => {
      if (busyRef.current) return false
      const page = pageOfN(n)
      const mode = modeFor(windowRef.current, page)
      if (!mode) {
        showN(n, initial)
        return true
      }
      pendingFocus.current = { n, initial }
      if (await loadPage(page, mode)) return true
      pendingFocus.current = null
      return false
    },
    [loadPage, showN],
  )

  /**
   * Jumps to the part `uid` (`?part=`, a link from another view).
   * - The located count can pass the known count (a live session), so the count grows first ({@link totalForJump}).
   * - A first load whose jump fails still shows page 1 with the error: the reader never stays on "Loading".
   */
  const goToPart = useCallback(
    async (uid: string, initial = false) => {
      let failed: string | null = null
      try {
        const located = await fetchSessionQuery(SessionQuery.Locate, { node: nodeId, part: uid })
        const row = located.rows[0]
        const target = toNumber(row?.target_n)
        if (target) {
          const known = totalForJump(totalRef.current, toNumber(row?.total) ?? 0, target)
          if (known !== totalRef.current) {
            totalRef.current = known
            setTotal(known)
          }
          if (await goToN(target, initial)) return
          failed = 'The linked part could not be loaded.'
        }
      } catch (failure) {
        failed = failure instanceof Error ? failure.message : String(failure)
      }
      if (!alive.current) return
      announce(failed ?? 'This part is not in the open transcript.')
      if (initial) await loadPage(0, WindowMode.Replace)
      if (failed && alive.current) setLoadError(failed)
    },
    [nodeId, goToN, loadPage],
  )

  /** After each window change: keep the first item in place on a prepend, then finish a pending jump. */
  useLayoutEffect(() => {
    const anchor = prependAnchor.current
    if (anchor) {
      prependAnchor.current = null
      const element = transcriptRef.current?.querySelector<HTMLElement>(`${MAIN_ITEM}[data-n="${anchor.n}"]`)
      if (element) scrollBy({ top: element.getBoundingClientRect().top - anchor.top, behavior: 'instant' })
    }
    const focus = pendingFocus.current
    /** A jump waits until a page is in the window. In development React runs this effect a second time at mount, before the first page loads: that run must not use up a jump that the first-load effect has just set (`?n=`). */
    if (focus && window_.first >= 0) {
      pendingFocus.current = null
      requestAnimationFrame(() => showN(focus.n, focus.initial))
    }
  }, [window_, showN])

  /* ---------- URL ---------- */

  const lastPart = useRef(search.part)
  useEffect(() => {
    if (window_.first < 0) return
    const holdsPart = search.part
      ? window_.rows.some((row) => row.part_uid === search.part || row.result_uid === search.part)
      : false
    const page = window_.first > 0 ? window_.first : undefined
    if (search.page === page && (holdsPart || !search.part) && search.n === undefined) return
    void navigate({
      /** `n` is a one-time jump target (the run trace's section links): it leaves the URL once the page that holds it shows. */
      search: (previous) => ({ ...previous, page, part: holdsPart ? previous.part : undefined, n: undefined }),
      replace: true,
      resetScroll: false,
    })
    if (!holdsPart) lastPart.current = undefined
  }, [window_])

  useEffect(() => {
    if (!search.part || search.part === lastPart.current) return
    lastPart.current = search.part
    void goToPart(search.part)
  }, [search.part, goToPart])

  /* ---------- Find ---------- */

  const [findText, setFindText] = useState(search.q ?? '')
  /**
   * The find row of a phone (`reader-phone.css`): the bar shows a find button, and the field opens in a second row. Open from the start when the URL has `q`.
   * - From 720 px the field always shows and the button is hidden, so this state has no effect there.
   */
  const [findOpen, setFindOpen] = useState(Boolean(search.q))
  const findInput = useRef<HTMLInputElement>(null)
  const [find, setFind] = useState<FindState>(NO_FIND)
  const [matchCount, setMatchCount] = useState(0)
  const [matchIndex, setMatchIndex] = useState(-1)
  const matches = useRef<Match[]>([])
  const matchIndexRef = useRef(-1)
  const findSeq = useRef(0)
  const lastQ = useRef<string | undefined>(undefined)
  const pendingMatch = useRef<{ target: number; dir: 1 | -1; wrapped: boolean } | null>(null)
  /** A link with both `part` and `q` (Search, a copied link): the first match inside the target part becomes the current match once find collects (trace F3). */
  const matchInTarget = useRef(Boolean(search.part && search.q))
  /**
   * Until this time (`performance.now()`), a new collect of the matches shows the current match again.
   * - Opening a thinking row or injected text replaces its plain text with Markdown, so the match range of the settle step points at removed text. The new range takes over.
   */
  const followMatchUntil = useRef(0)

  /** Shows match `index` as the current match. `follow`: a new collect shows the same match again; it keeps the end time of the first show, so the follow always ends. */
  const showMatch = useCallback((index: number, follow = false) => {
    const match = matches.current[index]
    if (!match) return
    matchIndexRef.current = index
    setMatchIndex(index)
    unfold(match.range.startContainer)
    match.item?.setAttribute(ItemAttr.CvOff, '')
    paintHighlights(
      matches.current.map((item) => item.range),
      match.range,
    )
    if (!nativeHighlights) {
      transcriptRef.current?.querySelector(`[${ItemAttr.Target}]`)?.removeAttribute(ItemAttr.Target)
      match.item?.setAttribute(ItemAttr.Target, '')
    }
    requestAnimationFrame(() => {
      settling.current?.()
      settling.current = null
      const rect = match.range.getBoundingClientRect()
      const delta = matchScroll(rect.top, rect.bottom, scrollTop(), innerHeight)
      if (delta) scrollBy({ top: delta, behavior: 'instant' })
      /** The match, not its part, holds its place while the rows above settle (review B M2). */
      const root = transcriptRef.current
      const wanted = match.range.getBoundingClientRect().top
      if (root && match.range.startContainer.isConnected) {
        settling.current = settleAt(
          root,
          () => (match.range.startContainer.isConnected ? match.range.getBoundingClientRect().top : wanted),
          () => wanted,
        )
        if (!follow) followMatchUntil.current = performance.now() + SETTLE_MS
      }
    })
  }, [])

  /** Collects the matches on loaded pages again, after a load or a new find text. */
  useEffect(() => {
    const root = transcriptRef.current
    if (!root) return
    const ranges = find.q ? findRanges(root, find.q) : []
    matches.current = ranges.map((range) => ({
      range,
      item: range.startContainer.parentElement?.closest<HTMLElement>(MAIN_ITEM) ?? null,
    }))
    setMatchCount(ranges.length)
    const pending = pendingMatch.current
    if (pending && ranges.length) {
      pendingMatch.current = null
      const partOf = (match: Match) => Number(match.item?.dataset.n ?? 0)
      let index =
        pending.dir > 0
          ? matches.current.findIndex((match) => partOf(match) >= pending.target)
          : matches.current.findLastIndex((match) => partOf(match) <= pending.target)
      if (index < 0) index = pending.dir > 0 ? 0 : ranges.length - 1
      showMatch(index)
      if (pending.wrapped) announce(pending.dir > 0 ? 'Back at the first match' : 'At the last match')
      return
    }
    if (matchInTarget.current && ranges.length) {
      const partOf = (match: Match) =>
        Number(match.range.startContainer.parentElement?.closest<HTMLElement>('[data-n]')?.dataset.n ?? 0)
      const exact = targetN.current === null ? -1 : targetMatchIndex(matches.current.map(partOf), targetN.current)
      const inTarget =
        exact >= 0 ? exact : matches.current.findIndex((match) => match.item?.hasAttribute(ItemAttr.Target))
      if (inTarget >= 0) {
        matchInTarget.current = false
        showMatch(inTarget)
        return
      }
    }
    const index = Math.min(matchIndexRef.current, ranges.length - 1)
    if (index >= 0 && performance.now() < followMatchUntil.current) {
      showMatch(index, true)
      return
    }
    matchIndexRef.current = index
    setMatchIndex(index)
    paintHighlights(ranges, ranges[index] ?? null)
  }, [find.q, window_, contentVersion, showMatch])

  useTextChanges(transcriptRef, Boolean(find.q), contentChanged)

  useEffect(() => clearHighlights, [])

  const runFind = useCallback(
    async (q: string) => {
      const seq = ++findSeq.current
      matchIndexRef.current = -1
      lastQ.current = q || undefined
      setFind({ ...NO_FIND, q, hits: q ? null : [] })
      void navigate({ search: (previous) => ({ ...previous, q: q || undefined }), replace: true, resetScroll: false })
      if (!q) return
      try {
        const result = await fetchSessionQuery(SessionQuery.Search, { node: nodeId, q })
        if (!alive.current || seq !== findSeq.current) return
        const hits = result.rows
          .map((row) => ({ target_n: toNumber(row.target_n) ?? 0 }))
          .sort((a, b) => a.target_n - b.target_n)
        const late = new Set(
          result.rows.filter((row) => (toNumber(row.late) ?? 0) > 0).map((row) => String(row.part_uid)),
        )
        const first = result.rows[0]
        const totals = first
          ? { parts: toNumber(first.parts_total) ?? 0, hits: toNumber(first.hits_total) ?? 0 }
          : { parts: 0, hits: 0 }
        setFind({ q, hits, late, totals, capped: result.truncated || result.rows.length >= FIND_ROW_CAP, error: null })
        announce(
          totals.hits
            ? `${formatNumber(totals.hits)} matches in ${formatNumber(totals.parts)} parts of this transcript`
            : 'No matches in this transcript',
        )
      } catch (failure) {
        if (!alive.current || seq !== findSeq.current) return
        setFind({
          q,
          hits: [],
          late: NO_LATE,
          totals: null,
          capped: false,
          error: failure instanceof Error ? failure.message : String(failure),
        })
      }
    },
    [nodeId, navigate],
  )

  /** Moves to the next (1) or previous (-1) match. Past the loaded matches it loads the page of the next server match. */
  const step = useCallback(
    async (dir: 1 | -1) => {
      if (!find.q) return
      const list = matches.current
      const index = matchIndexRef.current
      const next = index + dir
      if (index >= 0 && next >= 0 && next < list.length) return showMatch(next)
      if (index < 0 && list.length) {
        const top = scrollTop()
        const firstVisible = list.findIndex((match) => match.range.getBoundingClientRect().top > top)
        return showMatch(dir > 0 ? Math.max(0, firstVisible) : firstVisible > 0 ? firstVisible - 1 : list.length - 1)
      }
      const current = windowRef.current
      const found = nextHitOutside(find.hits ?? [], current.first * PAGE_SIZE + 1, (current.last + 1) * PAGE_SIZE, dir)
      if (!found) {
        if (list.length) {
          showMatch(dir > 0 ? 0 : list.length - 1)
          announce(dir > 0 ? 'Back at the first match' : 'At the last match')
        }
        return
      }
      const page = pageOfN(found.hit.target_n)
      pendingMatch.current = { target: found.hit.target_n, dir, wrapped: found.wrapped }
      if (!(await loadPage(page, modeFor(current, page) ?? WindowMode.Replace))) pendingMatch.current = null
    },
    [find.q, find.hits, loadPage, showMatch],
  )

  const findTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const onFindInput = (value: string) => {
    /** A jump that waits for matches belongs to the old text (U11 review of b377b5e). */
    pendingMatch.current = null
    setFindText(value)
    clearTimeout(findTimer.current)
    findTimer.current = setTimeout(() => void runFind(value.trim()), 300)
  }
  /** Enter: next match. Shift+Enter: previous. Never during IME composition (modern-web-guidance "ime-safe-enter-submit"). */
  const onFindKey = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    event.preventDefault()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    clearTimeout(findTimer.current)
    const value = findText.trim()
    if (value === find.q) return void step(event.shiftKey ? -1 : 1)
    /** New text: `step` here would still see the previous render's `find`. The collection effect shows the first match at or below the viewport top once the new matches exist. */
    pendingMatch.current = { target: firstVisiblePart(transcriptRef.current), dir: 1, wrapped: false }
    void runFind(value)
  }
  useEffect(() => () => clearTimeout(findTimer.current), [])

  /** A `q` from outside (the command palette) runs find. */
  useEffect(() => {
    if (window_.first < 0 || search.q === lastQ.current) return
    setFindText(search.q ?? '')
    if (search.q) setFindOpen(true)
    void runFind(search.q ?? '')
  }, [search.q, window_.first >= 0])

  /* ---------- First load ---------- */

  /** StrictMode runs effects twice in dev; the first load must run once, or the second run finds the loader busy. */
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    if (search.part) void goToPart(search.part, true)
    else if (search.n) void goToN(Math.min(search.n, Math.max(1, node.parts)), true)
    else void loadPage(Math.min(pageCount(node.parts) - 1, Math.max(0, search.page ?? 0)), WindowMode.Replace)
  }, [])

  /* ---------- Sticky bar height and the top part ---------- */

  useStickyBarHeight(barRef)

  /** On scroll end (modern-web-guidance "defer-work-until-scroll-ends"): the part at the top of the viewport, and a selection that left the screen clears. */
  useEffect(() => {
    const measure = () => {
      const root = transcriptRef.current
      if (!root) return
      const y = scrollTop() + 48
      const items = [...root.querySelectorAll<HTMLElement>(MAIN_ITEM)]
      let lo = 0
      let hi = items.length - 1
      while (lo < hi) {
        const mid = (lo + hi) >> 1
        if (items[mid]!.getBoundingClientRect().bottom < y) lo = mid + 1
        else hi = mid
      }
      setTopPart(items[lo]?.dataset.uid)
      const target = root.querySelector<HTMLElement>(`[${ItemAttr.Target}]`)
      const rect = target?.getBoundingClientRect()
      if (!rect || rect.bottom < 0 || rect.top > innerHeight) setSelected(undefined)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const onScroll = () => {
      clearTimeout(timer)
      timer = setTimeout(measure, 120)
    }
    const native = 'onscrollend' in window
    if (native) addEventListener('scrollend', measure)
    else addEventListener('scroll', onScroll, { passive: true })
    return () => {
      clearTimeout(timer)
      removeEventListener('scrollend', measure)
      removeEventListener('scroll', onScroll)
    }
  }, [])

  /* ---------- Keys: j and k move by part, [ and ] by turn (reader audit R12) ---------- */

  /**
   * Moves focus to the next (1) or previous (-1) element of `selector` in the main list, and scrolls it under the sticky bars.
   * - It starts from the element that holds focus, else from the top of the viewport.
   * - Past the loaded parts it loads the next or the previous page, as "Load more" and "Load earlier" do.
   */
  const moveBy = useCallback(
    (selector: string, dir: 1 | -1) => {
      const root = transcriptRef.current
      if (!root) return
      const list = [...root.querySelectorAll<HTMLElement>(selector)]
      const held =
        document.activeElement instanceof Element ? document.activeElement.closest<HTMLElement>(selector) : null
      let index = held ? list.indexOf(held) : -1
      if (index >= 0) index += dir
      else {
        const top = scrollTop() + 4
        index =
          dir > 0
            ? list.findIndex((element) => element.getBoundingClientRect().top > top)
            : list.findLastIndex((element) => element.getBoundingClientRect().top < top - 8)
      }
      const target = list[index]
      if (!target) {
        const edge = dir > 0 ? (window_.last + 1) * PAGE_SIZE + 1 : window_.first * PAGE_SIZE
        if (edge >= 1 && edge <= total) void goToN(edge)
        else announce(dir > 0 ? 'This is the last part' : 'This is the first part')
        return
      }
      const item = target.matches(MAIN_ITEM) ? target : target.querySelector<HTMLElement>(MAIN_ITEM)
      if (!item) return
      item.scrollIntoView({ block: 'start', behavior: reducedMotion() ? 'instant' : 'smooth' })
      item.tabIndex = -1
      item.focus({ preventScroll: true })
      if (item.dataset.uid) setSelected(item.dataset.uid)
    },
    [window_, total, goToN],
  )

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return
      const target = event.target
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest('input, textarea, select, [role="textbox"], dialog'))
      )
        return
      const step = KEY_STEPS[event.key]
      if (!step) return
      event.preventDefault()
      moveBy(step.selector, step.dir)
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [moveBy])

  /* ---------- Render ---------- */

  const context: ReaderContextValue = useMemo(
    () => ({
      routeId,
      nodeId,
      defaultNode,
      treeTop,
      total,
      children,
      threads,
      requestFor: (n: number) => requestFor(requests, n),
      goToN: (n: number) => void goToN(n),
      onContentChange: contentChanged,
      findLate: find.late,
      nested: false,
    }),
    [routeId, nodeId, defaultNode, treeTop, total, children, threads, requests, goToN, find.late],
  )

  const firstN = window_.first * PAGE_SIZE + 1
  const lastN = Math.min(total, (window_.last + 1) * PAGE_SIZE)
  /** The long form of the find count: the tooltip of the short count and the status text for screen readers. */
  const findCount = !find.q
    ? ''
    : [
        matchCount
          ? `${matchIndex >= 0 ? `${formatNumber(matchIndex + 1)} of ` : ''}${formatNumber(matchCount)} on loaded pages`
          : 'none on loaded pages',
        find.error ??
          (find.hits === null
            ? 'searching the whole transcript…'
            : find.totals
              ? `${formatNumber(find.totals.hits)} in the whole transcript`
              : ''),
        find.capped ? `the list of matching parts stops at ${formatNumber(FIND_ROW_CAP)}` : '',
      ]
        .filter(Boolean)
        .join(', ')
  /** "1/283" inside the input (reader audit R14): the current match and the matches on loaded pages. */
  const findShort = !find.q
    ? ''
    : find.hits === null && !matchCount
      ? '…'
      : `${matchIndex >= 0 ? formatNumber(matchIndex + 1) : 0}/${formatNumber(matchCount)}`
  const anyMatch = matchCount > 0 || (find.totals?.hits ?? 0) > 0
  const live = firstTotal.current !== null && total > firstTotal.current
  /** The rail renders: the bar keeps "Skip to timeline". Else the bar shows the "Timeline" button, which opens the list in the sheet. */
  const railFits = useRailFits()

  /** "1 to 200 of 1,598": the parts on screen. The page nav's name says that the numbers are parts. Before the first page, "Not loaded" goes with the error alert. */
  const range =
    window_.first < 0
      ? loadError
        ? 'Not loaded'
        : 'Loading'
      : total
        ? `${formatNumber(firstN)} to ${formatNumber(lastN)} of ${formatNumber(total)}`
        : 'No parts'
  /** The phone form of the range (mobile/MOBILE.md "Session page" item 2): the loaded pages of all pages, "1/8" or "2-3/8". The long form stays for screen readers. */
  const shortRange =
    window_.first < 0
      ? '…'
      : `${window_.first === window_.last ? formatNumber(window_.first + 1) : `${formatNumber(window_.first + 1)}-${formatNumber(window_.last + 1)}`}/${formatNumber(pages)}`
  /** The widest range text of this transcript, in characters: the range keeps one width while it changes (reader audit R14). */
  const rangeWidth = Math.max(8, `${formatNumber(total)} to ${formatNumber(total)} of ${formatNumber(total)}`.length)
  /** The page buttons: icons at every width (reader audit R15). The bar and the foot of the transcript use them. */
  const pageButtons = (middle: ReactNode) => (
    <>
      {pages > 1 ? (
        <>
          <button
            type="button"
            className="icon-button pager-edge"
            aria-label="First page"
            disabled={busy || window_.first <= 0}
            onClick={() => void loadPage(0, WindowMode.Replace)}
          >
            <ChevronsLeftIcon aria-hidden />
          </button>
          <button
            type="button"
            className="icon-button"
            aria-label="Previous page"
            disabled={busy || window_.first <= 0}
            onClick={() => void loadPage(window_.first - 1, WindowMode.Replace)}
          >
            <ChevronLeftIcon aria-hidden />
          </button>
        </>
      ) : null}
      {middle}
      {pages > 1 ? (
        <>
          <button
            type="button"
            className="icon-button"
            aria-label="Next page"
            disabled={busy || window_.last >= pages - 1}
            onClick={() => void loadPage(window_.last + 1, WindowMode.Replace)}
          >
            <ChevronRightIcon aria-hidden />
          </button>
          <button
            type="button"
            className="icon-button pager-edge"
            aria-label="Last page"
            disabled={busy || window_.last >= pages - 1}
            onClick={() => void loadPage(pages - 1, WindowMode.Replace)}
          >
            <ChevronsRightIcon aria-hidden />
          </button>
        </>
      ) : null}
    </>
  )

  return (
    <ReaderContext value={context}>
      <section className="reader" aria-labelledby="transcript-h">
        <Anatomy
          nodeId={nodeId}
          place={node.tree_parent ? 'this transcript' : 'the main session'}
          loaded={window_}
          goToN={(n) => void goToN(n)}
          focusOnLoad={search.view === SessionView.Anatomy}
        />
        <div className="reader-bar-wrap" ref={barRef}>
          <div className="reader-bar">
            {treeButton}
            <h2 id="transcript-h" className="bar-title bar-title-line" title={nodeName(node)}>
              <span className="visually-hidden">Transcript: </span>
              {nodeName(node)}
            </h2>
            <button
              type="button"
              className="icon-button find-toggle"
              aria-label="Find in this transcript"
              aria-expanded={findOpen}
              aria-controls="find-row"
              onClick={() => {
                const next = !findOpen
                setFindOpen(next)
                if (next) requestAnimationFrame(() => findInput.current?.focus())
              }}
            >
              <SearchIcon aria-hidden />
            </button>
            <ReaderTextViewToggle />
            <search className="find" id="find-row" data-open={findOpen || undefined}>
              <label htmlFor="find-input" className="visually-hidden">
                Find in this transcript
              </label>
              <span className="find-field">
                <input
                  ref={findInput}
                  id="find-input"
                  type="search"
                  placeholder="Find in this transcript"
                  autoComplete="off"
                  spellCheck={false}
                  value={findText}
                  onChange={(event) => onFindInput(event.target.value)}
                  onKeyDown={onFindKey}
                />
                {findShort ? (
                  <span className="find-short" aria-hidden="true" title={findCount}>
                    {findShort}
                  </span>
                ) : null}
              </span>
              <button
                type="button"
                className="icon-button"
                aria-label="Previous match"
                disabled={!anyMatch}
                onClick={() => void step(-1)}
              >
                <ChevronUpIcon aria-hidden />
              </button>
              <button
                type="button"
                className="icon-button"
                aria-label="Next match"
                disabled={!anyMatch}
                onClick={() => void step(1)}
              >
                <ChevronDownIcon aria-hidden />
              </button>
              <span className="visually-hidden" role="status">
                {findCount}
              </span>
            </search>
            {railFits ? null : (
              <TimelineButton
                node={node}
                nodes={nodes}
                loaded={window_}
                goToN={goToN}
                readingN={() => firstVisiblePart(transcriptRef.current)}
              />
            )}
            <nav className="bar-pager" aria-label="Transcript pages, parts on screen">
              {pageButtons(
                <>
                  <span className="bar-range" style={{ '--range-ch': rangeWidth } as CSSProperties}>
                    {range}
                  </span>
                  <span className="bar-range-short" aria-hidden="true">
                    {shortRange}
                  </span>
                </>,
              )}
              {live ? (
                <span className="badge live-badge" title="The part count grew while this page was open">
                  Live
                </span>
              ) : null}
            </nav>
            {railFits ? (
              <a
                className="skip-link"
                href={`#${TIMELINE_ID}`}
                onClick={(event) => {
                  event.preventDefault()
                  document.getElementById(TIMELINE_ID)?.focus()
                }}
              >
                Skip to timeline
              </a>
            ) : null}
          </div>
        </div>
        {lineage}
        {window_.first > 0 ? (
          <button
            type="button"
            className="text-button load-button"
            disabled={busy}
            onClick={() => void loadPage(window_.first - 1, WindowMode.Prepend)}
          >
            Load {formatNumber(PAGE_SIZE)} earlier parts
          </button>
        ) : null}
        {loadError ? <p role="alert">{loadError}</p> : null}
        <div className="reader-body">
          <div ref={transcriptRef} className="transcript" aria-busy={busy}>
            {window_.rows.length ? (
              <TurnList rows={window_.rows} />
            ) : window_.first >= 0 ? (
              <p className="t-muted">This transcript is empty.</p>
            ) : loadError ? null : (
              <div className="t-skeleton" aria-hidden="true">
                <span />
                <span />
                <span />
                <span />
              </div>
            )}
          </div>
          <Timeline
            routeId={routeId}
            defaultNode={defaultNode}
            node={node}
            nodes={nodes}
            loaded={window_}
            transcriptRef={transcriptRef}
            itemSelector={MAIN_ITEM}
            goToN={goToN}
            onOpenNode={onOpenNode}
          />
        </div>
        {window_.first >= 0 && window_.last < pages - 1 ? (
          <button
            type="button"
            className="text-button load-button"
            disabled={busy}
            onClick={() => void loadPage(window_.last + 1, WindowMode.Append)}
          >
            Load {formatNumber(PAGE_SIZE)} more parts
          </button>
        ) : null}
        {pages > 1 ? (
          <nav className="t-pager" aria-label="Transcript pages, bottom">
            {pageButtons(
              <span className="bar-range" style={{ '--range-ch': rangeWidth } as CSSProperties}>
                {range}
              </span>,
            )}
          </nav>
        ) : null}
      </section>
    </ReaderContext>
  )
}
