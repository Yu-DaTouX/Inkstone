import { closestCenter, type CollisionDetection, type Modifier } from '@dnd-kit/core'
import {
  resolveSidebarDropTarget,
  sidebarMarkerId,
  type SidebarListItem,
  type SidebarSection
} from './Sidebar.logic'

export function restrictBelowSidebarLabel(
  { transform, containerNodeRect, draggingNodeRect }: Parameters<Modifier>[0],
  offset: number
) {
  if (!containerNodeRect || !draggingNodeRect) return transform
  const minimumY = containerNodeRect.top + offset - draggingNodeRect.top
  return transform.y < minimumY ? { ...transform, y: minimumY } : transform
}

export function createSidebarCollisionDetection(
  isValidTarget: (id: string) => boolean,
  options: {
    items?: readonly SidebarListItem[]
    activationY?: number | null
  } = {}
): CollisionDetection {
  const validity = new Map<string, boolean>()
  const sections = new Map<string, SidebarSection | null>()
  let previousPointerY = options.activationY
  let boundarySection: 'pinned' | 'active' | undefined
  return (args) => {
    let collisions = closestCenter(args)
    const pointer = args.pointerCoordinates
    const items = options.items
    const source = items?.find((item) => item.kind === 'thread' && item.key === args.active.id)
    const boundary = args.droppableContainers
      .find((container) => container.id === sidebarMarkerId('pinned-divider'))
      ?.node.current?.querySelector('.sidebar-drag-boundary-label')
      ?.getBoundingClientRect()
    if (items && boundary && source?.kind === 'thread' && pointer) {
      boundarySection ??= source.section === 'pinned' ? 'pinned' : 'active'
      const previousY = previousPointerY ?? pointer.y
      previousPointerY = pointer.y
      if (pointer.x >= boundary.left && pointer.x <= boundary.right) {
        if (pointer.y < previousY && pointer.y <= boundary.bottom) boundarySection = 'pinned'
        else if (pointer.y > previousY && pointer.y >= boundary.top) boundarySection = 'active'
        const nextHeader = (
          ['snoozed-header', 'settled-header'] as const
        )
          .map((marker) =>
            args.droppableContainers.find((container) => container.id === sidebarMarkerId(marker))
          )
          .find((container) => container !== undefined)
        const activeBottom = nextHeader?.node.current?.getBoundingClientRect().top
        if (boundarySection === 'pinned' || (activeBottom != null && pointer.y < activeBottom)) {
          const target = collisions.find((collision) => {
            const id = String(collision.id)
            if (!sections.has(id)) {
              sections.set(
                id,
                resolveSidebarDropTarget(items, String(args.active.id), id)?.section ?? null
              )
            }
            return sections.get(id) === boundarySection
          })
          if (target)
            collisions = [target, ...collisions.filter((collision) => collision !== target)]
        }
      }
    }
    const nearest = collisions[0]
    if (!nearest || nearest.id === args.active.id) {
      return collisions
    }
    const id = String(nearest.id)
    const valid = validity.get(id) ?? isValidTarget(id)
    validity.set(id, valid)
    return valid ? collisions : collisions.filter((collision) => collision.id === args.active.id)
  }
}
