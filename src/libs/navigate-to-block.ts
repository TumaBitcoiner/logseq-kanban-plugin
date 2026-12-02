// Navigation helpers for kanban cards: reproduce what Logseq does when a
// block reference is clicked - open the block's page, scroll to the block
// and highlight it (see frontend.handler.route/jump-to-anchor!).

// Shared flag set while a card drag is in progress (and briefly after), so
// the click that fires on pointer-up after a drag is not treated as a
// navigation request.
let dragInProgress = false
let dragClearTimer: ReturnType<typeof setTimeout> | undefined

export const markDragStarted = (): void => {
  if (dragClearTimer !== undefined) clearTimeout(dragClearTimer)
  dragInProgress = true
}

export const markDragEnded = (): void => {
  // Swallow the click event that follows a drag's pointer-up.
  dragClearTimer = setTimeout(() => {
    dragInProgress = false
    dragClearTimer = undefined
  }, 100)
}

export const isDragInProgress = (): boolean => dragInProgress

const getBlockPageName = async (uuid: string): Promise<string | null> => {
  const block = await logseq.Editor.getBlock(uuid)
  if (!block) return null
  const page = await logseq.Editor.getPage(block.page.id)
  if (!page) return null
  return page.originalName ?? page.name ?? null
}

// Navigate to a block the way Logseq handles a click on a block reference:
// open the block's page, scroll to the block and highlight it.
export const scrollToBlock = async (uuid: string): Promise<void> => {
  const pageName = await getBlockPageName(uuid)
  if (!pageName) return
  logseq.App.pushState(
    'page',
    { name: pageName },
    { anchor: `ls-block-${uuid}` },
  )
}

// Navigate to a block (as scrollToBlock) and then open it in edit mode.
export const editBlockAt = async (uuid: string): Promise<void> => {
  await scrollToBlock(uuid)
  // Give the route change and the anchor jump (itself fired 200ms after
  // navigation) time to settle before entering edit mode.
  setTimeout(() => {
    void logseq.Editor.editBlock(uuid)
  }, 350)
}
