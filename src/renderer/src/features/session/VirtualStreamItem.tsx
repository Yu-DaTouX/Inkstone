import { Component, type Ref } from 'react'
import type { CustomItemComponentProps } from 'virtua'

type ItemProps = Omit<CustomItemComponentProps, 'ref'> & { itemRef?: Ref<HTMLDivElement> }

// virtua 先提交行位置，再在父级 layout effect 补滚动，最后通知 onResize。
// 必须在 DOM 缩高钳住 scrollTop 之前取样；上一次 scroll 事件可能还没包含本帧输入。
export function createStreamItems() {
  let pending: { box: HTMLElement; above: HTMLElement; top: number } | null = null

  class Item extends Component<ItemProps> {
    getSnapshotBeforeUpdate(prev: ItemProps) {
      const { itemRef, style, index } = this.props
      if (index !== prev.index || prev.style.visibility === 'hidden' || style.visibility === 'hidden' || style.top === prev.style.top) return null
      const node = typeof itemRef === 'object' ? itemRef?.current : null
      const above = node?.previousElementSibling
      const box = node?.parentElement?.parentElement
      // 快滚时视口顶可能已落在待测行中。以这一批待测行之后第一条已显示的消息为准。
      if (!box || !(above instanceof HTMLElement) || above.style.visibility !== 'hidden') return null
      if (above.firstElementChild?.getAttribute('data-row') !== String(index - 1) || above.offsetTop >= box.scrollTop + box.clientHeight) return null
      return { box, above, top: box.scrollTop + Number(style.top) - Number(prev.style.top) }
    }

    componentDidUpdate(_prev: ItemProps, _state: unknown, snapshot: typeof pending) {
      if (snapshot?.above.isConnected && snapshot.above.style.visibility !== 'hidden') pending = snapshot
    }

    render() {
      const { itemRef, style, children } = this.props
      return <div ref={itemRef} style={style}>{children}</div>
    }
  }

  return {
    Row({ ref, ...props }: CustomItemComponentProps) {
      return <Item {...props} itemRef={ref} />
    },
    takeTarget(box: HTMLElement | null) {
      const target = pending
      pending = null
      return target && target.box === box ? target.top : undefined
    }
  }
}
