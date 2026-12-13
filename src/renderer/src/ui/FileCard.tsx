import { Folder } from './icons'
import { Button, type ButtonProps } from './Button'
import { cx } from './cx'
import { FileTypeIcon } from './FileTypeIcon'

export function FileCard({ name, path, isDirectory, compact, className, ...props }: ButtonProps & { name: string; path?: string; isDirectory?: boolean; compact?: boolean }) {
  return (
    <Button
      {...props}
      variant="secondary"
      className={cx('ui-file-card', compact && 'ui-file-card--compact', typeof className === 'string' ? className : undefined)}
      title={path || name}
      aria-label={name}
      icon={isDirectory ? <Folder size={compact ? 16 : 22} /> : <FileTypeIcon name={name || path || ''} size={16} />}
    >
      <span className="ui-file-card__name">{name}</span>
    </Button>
  )
}
