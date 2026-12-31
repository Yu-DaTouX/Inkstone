import { useState, type ReactElement } from 'react'
import { PaneChromeContext, usePaneChrome } from '../workbench/pane-chrome'
import { ChangesPane, type ChangesPaneProps } from './ChangesPane'
import { TurnChangesView } from './TurnChangesView'
import { useTurnViews } from './turn-view'

/** 「改动」标签：平时是工作区改动；从消息里点开某一轮时换成那一轮，工作区那页留在后面，写了一半的提交说明不丢 */
export function ChangesTab(props: ChangesPaneProps): ReactElement {
  const chrome = usePaneChrome()
  const view = useTurnViews((state) => state.byOwner[props.owner.key]?.view)
  const [workspaceSeen, setWorkspaceSeen] = useState(!view)
  if (!view && !workspaceSeen) setWorkspaceSeen(true)
  return (
    <>
      {view ? <TurnChangesView key={view.key} view={view} owner={props.owner.key} /> : null}
      {workspaceSeen ? (
        <div className="changes-tab__workspace" hidden={!!view}>
          <PaneChromeContext.Provider value={view ? null : chrome}>
            <ChangesPane {...props} visible={props.visible !== false && !view} />
          </PaneChromeContext.Provider>
        </div>
      ) : null}
    </>
  )
}
