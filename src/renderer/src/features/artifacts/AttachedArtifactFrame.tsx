import { useId, type JSX } from 'react'
import { HTML_ARTIFACT_INTERACTION, readArtifactInteractionState } from '../../../../shared/html-artifact-interaction'
import { HTML_ARTIFACT_SANDBOX, htmlArtifactToken } from '../../../../shared/html-artifact-preview'
import { ArtifactFrame } from './ArtifactFrame'
import { ATTACHED_INLINE_MAX_HEIGHT } from './model'

export function AttachedArtifactFrame({
  url, title, sessionId, identityKey, near, stateRef, openLabel, onOpen
}: {
  url: string
  title: string
  sessionId: string | null
  identityKey: string
  near: boolean
  stateRef: { current: string | null }
  openLabel: string
  onOpen: () => void
}): JSX.Element {
  const instance = useId()
  return (
    <ArtifactFrame
      identity={{ sessionId, messageId: identityKey, partIndex: 0, toolCallId: instance }}
      title={title}
      src={url}
      near={near}
      sandbox={HTML_ARTIFACT_SANDBOX}
      className="v3-visual-widget-frame"
      inlineCap={ATTACHED_INLINE_MAX_HEIGHT}
      bridge
      overflowAction={{ label: openLabel, run: onOpen }}
      onStateSave={(state) => {
        const json = readArtifactInteractionState(state)
        if (json !== null) stateRef.current = json
      }}
      onFrameReady={(frame) => {
        const token = htmlArtifactToken(url)
        if (!token) return
        const channel = { [HTML_ARTIFACT_INTERACTION]: token }
        if (stateRef.current !== null) frame.contentWindow?.postMessage({ ...channel, action: 'restore', state: stateRef.current }, '*')
        frame.contentWindow?.postMessage({ ...channel, action: 'inline', generation: 0 }, '*')
      }}
    />
  )
}
