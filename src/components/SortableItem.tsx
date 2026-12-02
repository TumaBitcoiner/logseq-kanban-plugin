import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import React from 'react'

import {
  editBlockAt,
  isDragInProgress,
  scrollToBlock,
} from '../libs/navigate-to-block'

interface SortableItemProps {
  id: string
  children: React.ReactNode
}
export const SortableItem: React.FC<SortableItemProps> = ({ id, children }) => {
  const { attributes, listeners, setNodeRef, transform, transition } =
    useSortable({ id })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  // Links inside a card keep their own behavior.
  const isLinkClick = (e: React.MouseEvent): boolean =>
    e.target instanceof HTMLElement && !!e.target.closest('a')

  // Click: navigate to the card's block (as when clicking a block reference)
  const handleClick = (e: React.MouseEvent) => {
    if (isLinkClick(e)) {
      e.stopPropagation()
      return
    }
    if (isDragInProgress()) return
    void scrollToBlock(id)
  }

  // Double-click: navigate to the card's block and open it in edit mode
  const handleDoubleClick = (e: React.MouseEvent) => {
    if (isLinkClick(e) || isDragInProgress()) return
    e.preventDefault()
    void editBlockAt(id)
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...attributes}
      {...listeners}
      className="task"
      onClick={handleClick}
      onDoubleClick={handleDoubleClick}
    >
      {children}
    </div>
  )
}
