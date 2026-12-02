import '@logseq/libs'

import { BlockEntity } from '@logseq/libs/dist/LSPlugin.user'
import { createRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'

import { KanbanDnd } from './features/drag-and-drop'
import dndCss from './features/drag-and-drop/dnd.css?raw'
import { Kanban } from './features/kanban'
import { createNormalBoard } from './helpers/create-normal-board'
import { createNormalBoardWithQuery } from './helpers/create-normal-query-board'
import { createQueryBoard } from './helpers/create-query-board'
import { createTaskBoard } from './helpers/create-task-board'
import { checkParams } from './libs/check-params'
import { handleStyles } from './libs/handle-styles'
import { Column, ParamsProps } from './types'

// --- DND board render state -------------------------------------------------
// Boards are keyed by the renderer block's UUID (stable), NOT by the macro
// slot id: Logseq regenerates the slot id on every block re-render, but the
// slot's DOM node survives in place, so a board container that we own can
// live across re-renders - and be re-attached after unmounts - without its
// React root (and UI state) ever being remounted.
interface DndBoard {
  wrapper: HTMLDivElement
  root: Root
  lastSeen: number
}

// One entry per visible board instance (a board can show in several slots
// at once, e.g. main page + linked references).
const dndBoards = new Map<string, DndBoard[]>()
// Last rendered data hash per block uuid, used to skip redundant re-renders.
const dndLastHash = new Map<string, string>()
// Pending debounce timers per block uuid.
const dndTimers = new Map<string, ReturnType<typeof setTimeout>>()

const DEBOUNCE_MS = 150
const SWEEP_AFTER_MS = 60_000

// Cheap structural hash of a block tree (identity, content and order).
const hashBlockTree = (blocks: BlockEntity[]): string => {
  let hash = ''
  for (const b of blocks) {
    if (typeof b === 'object' && b !== null && 'uuid' in b) {
      hash += `${b.uuid}~${b.content ?? ''}`
      if (Array.isArray(b.children)) {
        hash += `<${hashBlockTree(b.children as BlockEntity[])}>`
      }
    } else {
      hash += String(b)
    }
    hash += '|'
  }
  return hash
}

// Resolve once the element is in the host DOM (give up after ~30 frames).
const waitForElement = (
  id: string,
  attempts = 30,
): Promise<HTMLElement | null> =>
  new Promise((resolve) => {
    const check = (remaining: number) => {
      const el = parent.document.getElementById(id)
      if (el && el.isConnected) {
        resolve(el)
      } else if (remaining <= 0) {
        resolve(null)
      } else {
        requestAnimationFrame(() => check(remaining - 1))
      }
    }
    check(attempts)
  })

// Unmount and forget boards that have been detached from the DOM for a
// while (e.g. their block was deleted or its page closed).
const sweepDndBoards = () => {
  const now = Date.now()
  for (const [uuid, boards] of dndBoards) {
    const alive = boards.filter((board) => {
      const stale =
        !board.wrapper.isConnected && now - board.lastSeen > SWEEP_AFTER_MS
      if (stale) board.root.unmount()
      return !stale
    })
    if (alive.length === 0) {
      dndBoards.delete(uuid)
      dndLastHash.delete(uuid)
    } else if (alive.length !== boards.length) {
      dndBoards.set(uuid, alive)
    }
  }
}

// Ensure the slot element hosts a board container for the given block,
// recycling a detached one when possible so its React root (and UI state)
// survives Logseq's slot churn.
const ensureDndBoard = (uuid: string, slotEl: HTMLElement): DndBoard => {
  let boards = dndBoards.get(uuid)
  if (!boards) {
    boards = []
    dndBoards.set(uuid, boards)
  }

  // Remove containers left behind by a previous plugin session.
  for (const stale of Array.from(
    slotEl.querySelectorAll<HTMLElement>(`div[id^="kanbandnd_${uuid}"]`),
  )) {
    if (!boards.some((board) => board.wrapper === stale)) stale.remove()
  }

  // Already attached to this exact slot element.
  const attached = boards.find(
    (board) => board.wrapper.parentElement === slotEl,
  )
  if (attached) {
    attached.lastSeen = Date.now()
    return attached
  }

  // Recycle a detached instance: its React root is still alive, so the
  // board reappears instantly with its state intact.
  const detached = boards.find((board) => !board.wrapper.isConnected)
  if (detached) {
    slotEl.appendChild(detached.wrapper)
    detached.lastSeen = Date.now()
    return detached
  }

  // Fresh instance (first render, or an additional visible instance).
  const wrapper = parent.document.createElement('div')
  wrapper.id =
    boards.length === 0
      ? `kanbandnd_${uuid}`
      : `kanbandnd_${uuid}_${boards.length}`
  slotEl.appendChild(wrapper)
  const board: DndBoard = {
    wrapper,
    root: createRoot(wrapper),
    lastSeen: Date.now(),
  }
  boards.push(board)
  return board
}

// Fetch the block tree and re-render every visible instance of the board,
// but only if its content or structure actually changed.
const renderDndBoard = async (uuid: string) => {
  const rootBlk = await logseq.Editor.getBlock(uuid, { includeChildren: true })
  const data = rootBlk?.children as BlockEntity[] | undefined
  if (!data) return

  const hash = hashBlockTree(data)
  if (dndLastHash.get(uuid) === hash) return
  dndLastHash.set(uuid, hash)

  for (const board of dndBoards.get(uuid) ?? []) {
    board.root.render(<KanbanDnd data={data} />)
  }
}

// Original injection path, kept as a fallback in case the host no longer
// exposes the slot element by id.
const renderDndBoardFallback = async (uuid: string, slot: string) => {
  const kanbanId = `kanbandnd_${uuid}_${slot}`
  logseq.provideUI({
    key: kanbanId,
    slot,
    reset: true,
    template: `<div id="${kanbanId}"></div>`,
  })
  const el = await waitForElement(kanbanId)
  if (!el) return
  const rootBlk = await logseq.Editor.getBlock(uuid, { includeChildren: true })
  const data = rootBlk?.children as BlockEntity[] | undefined
  if (!data) return
  createRoot(el).render(<KanbanDnd data={data} />)
}
// ---------------------------------------------------------------------------

const main = async () => {
  console.log('Kanban plugin loaded')

  // Set up style for KanbanDND
  logseq.provideStyle(dndCss)

  // Add copy board html to clipboard feature
  logseq.Editor.registerBlockContextMenuItem('Copy Kanban HTML', async (e) => {
    const element =
      parent.document.querySelector(`div[id^="kanbandnd_${e.uuid}"]`) ??
      parent.document.querySelector(`div[id^="kanban_${e.uuid}"]`)
    if (!element) return
    const stylesheets = [...parent.document.styleSheets]
    let html = `<html><head>`
    stylesheets.forEach((stylesheet) => {
      if (stylesheet.href) {
        html += `<link rel="stylesheet" href="${stylesheet.href}" />`
      } else {
        const rules = [...stylesheet.cssRules]
          .map((rule) => rule.cssText)
          .join('\n')
        html += `<style>${rules}</style>`
      }
    })
    html += `</head><body>${element.outerHTML}</body></html>`
    parent.navigator.clipboard.writeText(html.replace(/\s+/g, ' ').trim())
    await logseq.UI.showMsg('Kanban HTML copied to clipboard', 'warning')
  })

  // Insert renderer upon slash command
  logseq.Editor.registerSlashCommand('Kanban', async (e) => {
    await logseq.Editor.insertAtEditingCursor(`{{renderer :kanban_${e.uuid}}}`)
  })
  logseq.Editor.registerSlashCommand('Kanban (DND)', async (e) => {
    await logseq.Editor.insertAtEditingCursor(
      `{{renderer :kanbandnd_${e.uuid}}}`,
    )
  })

  logseq.App.onMacroRendererSlotted(async ({ slot, payload }) => {
    const uuid = payload.uuid
    const [type] = payload.arguments
    if (!type || !type.startsWith(':kanbandnd_')) return

    // Logseq regenerates the slot id on nearly every block re-render, so
    // always re-locate the current slot element for this renderer.
    let slotEl = parent.document.getElementById(slot)
    if (!slotEl) slotEl = await waitForElement(slot)
    if (!slotEl) {
      await renderDndBoardFallback(uuid, slot)
      return
    }

    ensureDndBoard(uuid, slotEl)
    sweepDndBoards()

    // Collapse bursts of slot events (e.g. while adding a card) into a
    // single data refresh; the first render happens right away.
    const prevTimer = dndTimers.get(uuid)
    if (prevTimer !== undefined) clearTimeout(prevTimer)
    const timer = setTimeout(
      () => {
        dndTimers.delete(uuid)
        void renderDndBoard(uuid)
      },
      dndLastHash.has(uuid) ? DEBOUNCE_MS : 0,
    )
    dndTimers.set(uuid, timer)
  })

  // Drop all DND board state when switching graphs.
  logseq.App.onCurrentGraphChanged(() => {
    for (const timer of dndTimers.values()) clearTimeout(timer)
    dndTimers.clear()
    for (const boards of dndBoards.values()) {
      for (const board of boards) board.root.unmount()
    }
    dndBoards.clear()
    dndLastHash.clear()
  })

  logseq.App.onMacroRendererSlotted(async ({ slot, payload }) => {
    // Get uuid of payload so that child blocks can be retrieved for the board
    const uuid = payload.uuid
    const [type] = payload.arguments
    if (!type) return

    const kanbanId = `kanban_${uuid}_${slot}`
    if (!type.startsWith(':kanban_')) return

    // Get block data to render
    const blk = await logseq.Editor.getBlock(uuid, {
      includeChildren: true,
    })
    if (!blk || !blk.children || blk.children.length === 0) return

    const paramsBlk = blk?.children![0]
    if (!paramsBlk) return

    const { content, children } = paramsBlk as {
      content: string
      children: BlockEntity[]
    }
    if (children?.length === 0) return

    const params: ParamsProps = checkParams(content)

    let html: string
    let board: Column[] = []
    if (params.data_type === 'tasks') {
      // render kanban with tasks
      const markers = children.map((c: BlockEntity) => c.marker)

      switch (true) {
        case markers.includes('TODO') || markers.includes('DOING'):
          board = await createTaskBoard('TODO', 'DOING', board, children)
          break
        default:
          board = await createTaskBoard('NOW', 'LATER', board, children)
      }
    } else if (params.data_type === 'query-tasks') {
      // render kanban with query
      const content = children[0]?.content
      if (!content) return
      board = await createQueryBoard(content, board)
      logseq.provideModel({
        async render() {
          // Needed to re-render the block
          const tempBlock = await logseq.Editor.insertBlock(uuid, '', {
            sibling: false,
          })
          if (!tempBlock) return
          await logseq.Editor.removeBlock(tempBlock.uuid)
        },
      })
    } else if (params.data_type === 'query') {
      // render regular kanban with queries
      board = await createNormalBoardWithQuery(board, children)
    } else {
      // render regular kanban
      board = await createNormalBoard(board, children)
    }

    // handle styles
    logseq.provideStyle(handleStyles(slot, params.card_w, params.board_w))
    if (params.data_type === 'query') {
      html = renderToString(<Kanban data={{ columns: board }} query={true} />)
    } else {
      html = renderToString(<Kanban data={{ columns: board }} />)
    }

    logseq.provideUI({
      key: `${kanbanId}`,
      slot,
      reset: true,
      template: html,
    })
  })
}

logseq.ready(main).catch(console.error)
