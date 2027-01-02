import {
  DndContext,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier
} from '@dnd-kit/core'
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from '@dnd-kit/modifiers'
import { SortableContext, useSortable, type SortingStrategy } from '@dnd-kit/sortable'
import {
  Fragment,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { cx } from '../../ui/cx'
import { attachSidebarTree, sidebarTreeProps } from '../lib/sidebarTree'
import { useT } from '../../i18n'
import {
  animateSidebarLayoutChanges,
  buildSidebarListItems,
  planSidebarThreadDrop,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  sidebarFolderRowId,
  sidebarListItemId,
  sidebarMarkerId,
  type SidebarDropTarget,
  type SidebarDropVerb,
  type SidebarListItem,
  type SidebarSection,
  type SidebarThreadDropPlan
} from './Sidebar.logic'
import {
  createSidebarCollisionDetection,
  restrictBelowSidebarLabel
} from './Sidebar.drag'
import { SidebarPointerSensor } from './Sidebar.pointer'
import { setSessionRowDragging } from '../../features/sidebar/session-drag'
import { createSidebarListMotion } from './Sidebar.motion'
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
  SidebarShowMoreRow
} from './sidebar/SidebarListMarkers'
import {
  SidebarProjectFolderHeader,
  type SidebarProjectFolderView
} from './sidebar/SidebarProjectFolderHeader'
import type { SidebarSortableBag } from './sidebar/SidebarThreadRow'
import './Sidebar.css'

const SIDEBAR_DRAG_DISTANCE = 6
const SIDEBAR_DRAG_LABEL_HEIGHT = 24
const SORT_STATIONARY = { x: 0, y: 0, scaleX: 1, scaleY: 1 }
const sidebarSortingStrategy: SortingStrategy = () => SORT_STATIONARY

export type SidebarRowVariant = 'card' | 'slim' | 'folder' | 'folder-multiline'

export interface SidebarThreadSections {
  completed: readonly string[]
  pinned: readonly string[]
  active: readonly string[]
  working: readonly string[]
  snoozed: readonly string[]
  settled: readonly string[]
}

export interface SidebarRowRenderProps {
  threadKey: string
  variant: SidebarRowVariant
  navigationParent?: string
  dropVerb: SidebarDropVerb | null
  sortable?: SidebarSortableBag
}

function appliedTranslateY(el: HTMLElement): number {
  const value = getComputedStyle(el).transform
  return value && value !== 'none' ? new DOMMatrixReadOnly(value).m42 : 0
}

function scrollParentOf(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const overflow = getComputedStyle(node).overflowY
    if ((overflow === 'auto' || overflow === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

function layoutTopOf(host: HTMLElement): number {
  return host.getBoundingClientRect().top - appliedTranslateY(host)
}

function SortableRowSlot(props: {
  rowId: string
  disabled: boolean
  outside: boolean
  follow: ((height: number) => number | null) | null
  render: (sortable: SidebarSortableBag) => ReactNode
}) {
  const { setNodeRef, listeners, transform, transition, isDragging, node } = useSortable({
    id: props.rowId,
    disabled: props.disabled ? { draggable: true, droppable: false } : false,
    animateLayoutChanges: animateSidebarLayoutChanges
  })
  const overriddenRef = useRef(false)
  useLayoutEffect(() => {
    const el = node.current
    const host = el?.closest<HTMLElement>('[data-thread-item]') ?? el
    const top = isDragging && host && props.follow && !props.outside ? props.follow(host.getBoundingClientRect().height) : null
    if (!isDragging || !host || props.follow === null || (!props.outside && top === null)) {
      if (overriddenRef.current && host) host.style.transform = transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : ''
      overriddenRef.current = false
      return
    }
    overriddenRef.current = true
    const y = top === null ? 0 : top - layoutTopOf(host)
    host.style.transform = `translate3d(0px, ${y}px, 0)`
  })
  return props.render({
    setNodeRef,
    listeners: listeners as SidebarSortableBag['listeners'],
    transform: transform === null ? null : { x: transform.x, y: transform.y },
    transition: transition ?? null,
    isDragging
  })
}

export interface SidebarDropInput {
  threadKey: string
  from: SidebarSection
  target: SidebarDropTarget
  plan: SidebarThreadDropPlan
}

export interface SidebarThreadListProps {
  sections: SidebarThreadSections
  labels: {
    tree: string
    pinned: string
    active: string
    working: string
    snoozed: string
    settled: string
  }
  renderRow: (props: SidebarRowRenderProps) => ReactNode
  onDropPlan: (input: SidebarDropInput) => void
  shelves?: { working: boolean; snoozed: boolean; settled: boolean }
  onToggleShelf?: (shelf: 'working' | 'snoozed' | 'settled') => void
  showSettledShelf?: boolean
  settledCount?: number
  settledExpanded?: boolean
  settledRouteThreadKey?: string | null
  showMore?: { label: string; disabled: boolean; onShowMore: () => void }
  projectFolders: readonly SidebarProjectFolderView[] | null
  folderRowsMultiline?: boolean
  onToggleFolder?: (projectKey: string) => void
  onShowMoreInFolder?: (projectKey: string) => void
  onNewThreadInFolder?: (projectKey: string) => void
  onFolderContextMenu?: (projectKey: string, position: { x: number; y: number }) => void
  folderNewThreadLabel?: (projectKey: string) => string
  folderMenuLabel?: string
  draftRows?: ReactNode
  draftKey?: string
  undoNotice?: ReactNode
  emptyState?: ReactNode
  onMoveOutside?: (point: { x: number; y: number }, threadKey: string) => boolean
  onDropOutside?: (point: { x: number; y: number }, threadKey: string) => boolean | 'archive'
  onDragFinish?: () => void
  className?: string
}

export function SidebarThreadList(props: SidebarThreadListProps) {
  const { sections, labels, renderRow } = props
  const t = useT()
  const markerLabel = (id: string): string | null => {
    if (id === sidebarMarkerId('pinned-header')) return labels.pinned
    if (id === sidebarMarkerId('pinned-divider') || id === sidebarMarkerId('active-placeholder')) return labels.active
    if (id === sidebarMarkerId('working-header')) return labels.working
    if (id === sidebarMarkerId('snoozed-header')) return labels.snoozed
    if (id === sidebarMarkerId('settled-header') || id === sidebarMarkerId('settled-placeholder')) return labels.settled
    return null
  }
  const dropName = (id: string | number): string => {
    const marker = markerLabel(String(id))
    if (marker !== null) return marker
    const row = document.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(String(id))}"]`)
    return row?.getAttribute('aria-label') ?? ''
  }
  const dragLabel = (id: string | number): string => {
    const row = document.querySelector<HTMLElement>(`[data-sidebar-row="${CSS.escape(String(id))}"]`)
    return row?.getAttribute('aria-label') ?? ''
  }
  const archiveDropRef = useRef(false)
  const announcements = {
    onDragStart: ({ active }: { active: { id: string | number } }) => t('sidebar.t3.dnd.picked', { name: dragLabel(active.id) }),
    onDragOver: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
      over === null ? t('sidebar.t3.dnd.left', { name: dragLabel(active.id) }) : t('sidebar.t3.dnd.moved', { name: dragLabel(active.id), target: dropName(over.id) }),
    onDragEnd: ({ active, over }: { active: { id: string | number }; over: { id: string | number } | null }) =>
      over === null ? t('sidebar.t3.dnd.cancelled', { name: dragLabel(active.id) }) : t('sidebar.t3.dnd.dropped', { name: dragLabel(active.id), target: dropName(over.id) }),
    onDragCancel: ({ active }: { active: { id: string | number } }) => archiveDropRef.current
      ? t('sidebar.t3.dnd.dropped', { name: dragLabel(active.id), target: labels.settled })
      : t('sidebar.t3.dnd.cancelled', { name: dragLabel(active.id) })
  }
  const flatLayout = props.projectFolders === null
  const hasProjectFolders = props.projectFolders !== null && props.projectFolders.length > 0
  const shelves = props.shelves ?? { working: true, snoozed: true, settled: true }
  const routeThreadKey = props.settledRouteThreadKey ?? null
  const hasAnyRow =
    sections.completed.length +
      sections.pinned.length +
      sections.active.length +
      sections.working.length +
      sections.snoozed.length +
      sections.settled.length >
    0

  const items = useMemo(
    () =>
      hasAnyRow || hasProjectFolders
        ? buildSidebarListItems({
            pinned: sections.pinned,
            active: sections.active,
            working: sections.working,
            snoozed: sections.snoozed,
            settled: shelves.settled ? sections.settled : sections.settled.filter((key) => key === routeThreadKey),
            visibleWorking: shelves.working ? sections.working : sections.working.filter((key) => key === routeThreadKey),
            visibleSnoozed: shelves.snoozed ? sections.snoozed : sections.snoozed.filter((key) => key === routeThreadKey),
            showSettledShelf: props.showSettledShelf !== false
          })
        : [],
    [
      hasAnyRow,
      hasProjectFolders,
      sections.pinned,
      sections.active,
      sections.working,
      sections.snoozed,
      sections.settled,
      shelves.working,
      shelves.snoozed,
      shelves.settled,
      routeThreadKey,
      props.showSettledShelf
    ]
  )

  const sectionByThreadKey = useMemo(() => {
    const map = new Map<string, SidebarSection>()
    for (const item of items) {
      if (item.kind === 'thread') map.set(item.key, item.section)
    }
    return map
  }, [items])

  const listKey = useMemo(
    () =>
      items
        .map((item) => (item.kind === 'thread' ? `${item.section}:${item.key}` : item.marker))
        .join('\n'),
    [items]
  )

  const [dragOutside, setDragOutside] = useState(false)
  const [dragState, setDragState] = useState<{
    activeKey: string
    activeSection: SidebarSection
    targetSection: SidebarSection | null
    activationY: number | null
    grabOffset: number | null
  } | null>(null)
  const dragPointerYRef = useRef<number | null>(null)
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null)
  const draggedKeyRef = useRef<string | null>(null)
  const dragLabelOffsetRef = useRef(0)
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null)
  const threadListRef = useRef<HTMLUListElement | null>(null)
  const sectionByThreadKeyRef = useRef(sectionByThreadKey)
  const itemsRef = useRef(items)

  useLayoutEffect(() => {
    sectionByThreadKeyRef.current = sectionByThreadKey
    itemsRef.current = items
  })

  const attachTreeRef = useCallback((node: HTMLUListElement | null) => {
    threadListRef.current = node
    if (node === null) return
    const motion = createSidebarListMotion(node)
    listMotionRef.current = motion
    motion.update(false)
    const detachTree = attachSidebarTree(node)
    return () => {
      dragSensorRef.current?.cancel()
      detachTree?.()
      motion.dispose()
      if (listMotionRef.current === motion) listMotionRef.current = null
      if (threadListRef.current === node) threadListRef.current = null
    }
  }, [])

  const folderKey = props.projectFolders?.map((folder) => `${folder.projectKey}:${folder.threadKeys.join(',')}`).join('|')
  const completedKey = sections.completed.join('\n')

  useLayoutEffect(() => {
    listMotionRef.current?.update(dragState === null)
  }, [listKey, folderKey, completedKey, props.draftKey, dragState])

  useEffect(() => {
    if (
      dragState !== null &&
      !items.some((item) => item.kind === 'thread' && item.key === dragState.activeKey)
    ) {
      dragSensorRef.current?.cancel()
    }
  }, [dragState, items])

  const followPointer = (height: number): number | null => {
    const pointerY = dragPointerYRef.current
    const grabOffset = dragState?.grabOffset
    const list = threadListRef.current
    if (pointerY === null || grabOffset == null || !list) return null
    const listRect = list.getBoundingClientRect()
    const viewRect = scrollParentOf(list)?.getBoundingClientRect()
    const header = list.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]')
    const labelTop = header ? header.getBoundingClientRect().top : listRect.top
    const min = Math.max(listRect.top, viewRect?.top ?? listRect.top, labelTop)
    const max = Math.min(listRect.bottom, viewRect?.bottom ?? listRect.bottom) - height
    return Math.min(Math.max(pointerY - grabOffset, min), Math.max(min, max))
  }

  // DndContext 每次渲染都会调用，没在拖时直接返回，别为用不上的位置强制排版
  const restrictBelowPins: Modifier = (args) => !args.draggingNodeRect
    ? args.transform
    : restrictBelowSidebarLabel(
      { ...args, containerNodeRect: threadListRef.current?.getBoundingClientRect() ?? args.containerNodeRect },
      dragLabelOffsetRef.current
    )

  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor
  ]

  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null
    setDragOutside(false)
    draggedKeyRef.current = null
    props.onDragFinish?.()
    if (started) {
      listMotionRef.current?.release()
      setDragState(null)
    }
  }

  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: (sensor: SidebarPointerSensor) => {
      dragSensorRef.current = sensor
    },
    onFinish: finishThreadDrag,
    onMove: (point: { x: number; y: number }) => {
      dragPointerYRef.current = point.y
      const outside = draggedKeyRef.current !== null && props.onMoveOutside?.(point, draggedKeyRef.current) === true
      setDragOutside(outside)
      return outside
    },
    onDrop: (point: { x: number; y: number }) => {
      const result = draggedKeyRef.current !== null && props.onDropOutside?.(point, draggedKeyRef.current)
      // 外部放置需要取消列表内部排序，但归档仍是有效放置。
      archiveDropRef.current = result === 'archive'
      return result === true || result === 'archive'
    }
  }
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions))

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id)
    const activeSection = sectionByThreadKeyRef.current.get(activeKey)
    if (activeSection === undefined) return
    archiveDropRef.current = false
    draggedKeyRef.current = activeKey
    setSessionRowDragging(true)
    listMotionRef.current?.suspend()
    const list = threadListRef.current
    const header = list?.querySelector<HTMLElement>('[data-testid="sidebar-pinned-header"]')
    if (list && header) {
      const listRect = list.getBoundingClientRect()
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top - listRect.top + SIDEBAR_DRAG_LABEL_HEIGHT * scale
    } else {
      dragLabelOffsetRef.current = 0
    }
    const host = list?.querySelector<HTMLElement>(`[data-thread-item="${CSS.escape(activeKey)}"]`)
    const activationY = event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null
    dragPointerYRef.current = activationY
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      activationY,
      grabOffset: host && activationY !== null ? activationY - layoutTopOf(host) : null
    })
  }

  const dropTargetFor = (items: readonly SidebarListItem[], activeKey: string, activeSection: SidebarSection | undefined, overId: string) => {
    const target = resolveSidebarDropTarget(items, activeKey, overId)
    return activeSection === 'active' && target?.section !== 'pinned' && target?.section !== 'settled' ? null : target
  }

  const handleThreadDragOver = (event: DragOverEvent) => {
    const target = event.over
      ? dropTargetFor(itemsRef.current, String(event.active.id), sectionByThreadKeyRef.current.get(String(event.active.id)), String(event.over.id))
      : null
    setDragState((current) =>
      current === null || current.activeKey !== String(event.active.id)
        ? current
        : { ...current, targetSection: target?.section ?? null }
    )
  }

  const handleThreadDragEnd = (event: DragEndEvent) => {
    setSessionRowDragging(false)
    const activeKey = String(event.active.id)
    const activeSection = sectionByThreadKeyRef.current.get(activeKey)
    const target =
      event.over === null
        ? null
        : dropTargetFor(itemsRef.current, activeKey, activeSection, String(event.over.id))
    if (activeSection === undefined || target === null) return
    const plan = planSidebarThreadDrop({ activeSection, target })
    if (plan.kind === 'none') return
    props.onDropPlan({ threadKey: activeKey, from: activeSection, target, plan })
  }

  const sortableIds = items.map(sidebarListItemId)

  const draggedThreadKey = dragState?.activeKey
  const draggedFromSection = dragState?.activeSection
  const dragActivationY = dragState?.activationY
  const dragTargetSection = dragState?.targetSection ?? null
  const dndCollisionDetection = (() => {
    if (draggedThreadKey === undefined || draggedFromSection === undefined)
      return createSidebarCollisionDetection(() => true)
    return createSidebarCollisionDetection(
      (id) => {
        const target = dropTargetFor(items, draggedThreadKey, draggedFromSection, id)
        if (target === null) return false
        return planSidebarThreadDrop({ activeSection: draggedFromSection, target }).kind !== 'none'
      },
      { items, activationY: dragActivationY ?? null }
    )
  })()

  const rowVariant = (section: SidebarSection, inFolder: boolean): SidebarRowVariant =>
    inFolder
      ? props.folderRowsMultiline
        ? 'folder-multiline'
        : 'folder'
      : section === 'pinned' || section === 'working' || (flatLayout && section === 'active')
        ? 'card'
        : 'slim'

  const shelfFirst =
    sections.snoozed.length > 0
        ? 'snoozed'
        : sections.settled.length > 0 || sections.working.length > 0
          ? 'settled'
          : null

  const nodes = sections.completed.map((threadKey) => renderRow({ threadKey, variant: 'card', dropVerb: null }))
  if (props.draftRows) {
    nodes.push(<Fragment key="draft-sessions">{props.draftRows}</Fragment>)
  }
  for (const item of items) {
    if (item.kind === 'thread') {
      if (item.section === 'active' && !flatLayout) continue
      nodes.push(
        <SortableRowSlot
          key={item.key}
          rowId={item.key}
          disabled={item.section === 'working'}
          outside={dragOutside}
          follow={dragState?.activeKey === item.key ? followPointer : null}
          render={(sortable) =>
            renderRow({
              threadKey: item.key,
              variant: rowVariant(item.section, false),
              navigationParent:
                item.section === 'working' ||
                item.section === 'snoozed' ||
                item.section === 'settled'
                  ? `shelf:${item.section}`
                  : undefined,
              dropVerb:
                !dragOutside && dragState?.activeKey === item.key
                  ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                  : null,
              sortable
            })
          }
        />
      )
      continue
    }
    const from = dragState?.activeSection ?? null
    switch (item.marker) {
      case 'pinned-header':
        nodes.push(
          <SidebarDragBoundary
            key="pinned-header"
            marker="pinned-header"
            label={labels.pinned}
            visible={from !== null && !dragOutside}
            isDropTarget={!dragOutside && dragTargetSection === 'pinned'}
            resting={sections.pinned.length > 0}
          />
        )
        break
      case 'pinned-divider':
        nodes.push(
          <SidebarDragBoundary
            key="pinned-divider"
            marker="pinned-divider"
            label={labels.active}
            visible={from !== null && !dragOutside}
            isDropTarget={!dragOutside && dragTargetSection === 'active'}
            resting={sections.pinned.length > 0}
          />
        )
        break
      case 'active-placeholder':
        if (props.projectFolders === null) {
          nodes.push(
            <SidebarSectionPlaceholder
              key="active-placeholder"
              marker="active-placeholder"
              label={labels.active}
              showHint={
                from !== null &&
                !dragOutside &&
                (sections.active.length === 0 ||
                  (from === 'active' &&
                    sections.active.length === 1 &&
                    dragTargetSection !== null &&
                    dragTargetSection !== 'active'))
              }
              isDropTarget={!dragOutside && dragTargetSection === 'active'}
            />
          )
          break
        }
        for (const folder of props.projectFolders) {
          nodes.push(
            <SidebarProjectFolderHeader
              key={`project-folder:${folder.projectKey}`}
              projectKey={folder.projectKey}
              displayName={folder.displayName}
              collapsed={folder.collapsed}
              empty={folder.threadKeys.length === 0 && folder.hiddenCount === 0}
              hiddenCount={folder.hiddenCount}
              dot={folder.dot}
              dotLabel={folder.dotLabel}
              manageable={folder.manageable}
              newThreadLabel={props.folderNewThreadLabel?.(folder.projectKey) ?? folder.displayName}
              menuLabel={props.folderMenuLabel ?? folder.displayName}
              onToggle={props.onToggleFolder}
              onNewThread={props.onNewThreadInFolder}
              onContextMenu={props.onFolderContextMenu}
            />
          )
          const parent = sidebarFolderRowId(folder.projectKey)
          for (const threadKey of folder.threadKeys) {
            nodes.push(
              <SortableRowSlot
                key={`${folder.projectKey}:${threadKey}`}
                rowId={threadKey}
                disabled={false}
                outside={dragOutside}
                follow={dragState?.activeKey === threadKey ? followPointer : null}
                render={(sortable) =>
                  renderRow({
                    threadKey,
                    variant: rowVariant('active', true),
                    navigationParent: parent,
                    dropVerb: !dragOutside && dragState?.activeKey === threadKey ? resolveSidebarDropVerb('active', dragTargetSection) : null,
                    sortable
                  })
                }
              />
            )
          }
          if (folder.moreLabel !== null) {
            nodes.push(
              <SidebarShowMoreRow
                key={`${parent}:more`}
                parent={parent}
                label={folder.moreLabel}
                disabled={false}
                onShowMore={() => props.onShowMoreInFolder?.(folder.projectKey)}
              />
            )
          }
        }
        break
      case 'working-header':
        nodes.push(
          <SidebarSectionHeader
            key="working-shelf-header"
            marker="working-header"
            label={labels.working}
            count={sections.working.length}
            toggle={{
              expanded: shelves.working,
              onToggle: () => props.onToggleShelf?.('working')
            }}
          />
        )
        break
      case 'snoozed-header':
        nodes.push(
          <SidebarSectionHeader
            key="snoozed-shelf-header"
            marker="snoozed-header"
            className={shelfFirst === 'snoozed' ? 't3-sidebar__shelf-header--last' : undefined}
            label={labels.snoozed}
            count={sections.snoozed.length}
            undoNotice={shelfFirst === 'snoozed' ? props.undoNotice : undefined}
            toggle={{
              expanded: shelves.snoozed,
              onToggle: () => props.onToggleShelf?.('snoozed')
            }}
          />
        )
        break
      case 'settled-header':
        nodes.push(
          <SidebarSectionHeader
            key="settled-shelf-header"
            marker="settled-header"
            className={shelfFirst === 'settled' ? 't3-sidebar__shelf-header--last' : undefined}
            label={labels.settled}
            count={props.settledCount ?? sections.settled.length}
            dragging={from !== null && !dragOutside}
            isDropTarget={!dragOutside && dragTargetSection === 'settled'}
            undoNotice={shelfFirst === 'settled' ? props.undoNotice : undefined}
            toggle={{
              expanded: props.settledExpanded ?? shelves.settled,
              onToggle: () => props.onToggleShelf?.('settled')
            }}
          />
        )
        break
      case 'settled-placeholder':
        nodes.push(
          <SidebarSectionPlaceholder
            key="settled-placeholder"
            marker="settled-placeholder"
            label={labels.settled}
            showHint={
              from !== null &&
              !dragOutside &&
              (sections.settled.length === 0 ||
                (from === 'settled' &&
                  sections.settled.length === 1 &&
                  dragTargetSection !== null &&
                  dragTargetSection !== 'settled'))
            }
            isDropTarget={!dragOutside && dragTargetSection === 'settled'}
          />
        )
        break
    }
  }
  if (props.showMore && (props.settledExpanded ?? shelves.settled)) {
    nodes.push(
      <SidebarShowMoreRow
        key="settled-show-more"
        parent="shelf:settled"
        label={props.showMore.label}
        disabled={props.showMore.disabled}
        onShowMore={props.showMore.onShowMore}
      />
    )
  }

  return (
    <DndContext
      sensors={dndSensors}
      collisionDetection={dndCollisionDetection}
      modifiers={dndModifiers}
      accessibility={{ announcements, screenReaderInstructions: { draggable: t('sidebar.t3.dnd.instructions') } }}
      onDragStart={handleThreadDragStart}
      onDragOver={handleThreadDragOver}
      onDragEnd={handleThreadDragEnd}
      onDragCancel={() => setSessionRowDragging(false)}
    >
      <SortableContext items={sortableIds} strategy={sidebarSortingStrategy}>
        <ul
          {...sidebarTreeProps(labels.tree)}
          ref={attachTreeRef}
          className={cx('t3-sidebar__list', items.length > 0 && 't3-sidebar__list--filled', props.className)}
        >
          {nodes}
        </ul>
      </SortableContext>
      {props.emptyState}
    </DndContext>
  )
}

