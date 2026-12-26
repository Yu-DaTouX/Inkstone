import { memo, type ReactElement } from 'react'
import { T3SidebarShell } from '../../t3/shell/T3SidebarShell'
import { ThreadHoverCardOff } from '../../t3/components/ThreadHoverCard'
import { useNavigationMotionHold } from './use-navigation-motion-hold'
import './Sidebar.css'

interface Props {
  inert?: boolean
  /** 窄窗浮层抽屉：行悬停详情卡没有地方放，不弹 */
  drawer?: boolean
  onClose?: () => void
  onMarket?: () => void
  onArtifacts?: () => void
  onSettings?: () => void
  onSearch?: () => void
}

export const Sidebar = memo(function Sidebar({ drawer = false, ...props }: Props): ReactElement {
  useNavigationMotionHold()
  return (
    <ThreadHoverCardOff.Provider value={drawer}>
      <T3SidebarShell {...props} />
    </ThreadHoverCardOff.Provider>
  )
})
