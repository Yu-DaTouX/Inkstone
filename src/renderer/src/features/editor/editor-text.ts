import type { ChangeSet, EditorState } from '@codemirror/state'

export function changedText(previous: string, update: { changes: ChangeSet; state: EditorState }): string {
  if (!previous.includes('\r')) return update.state.doc.toString()

  // CodeMirror 的位置把 CRLF 算作一个字符；按变更顺序单向扫描，未改区间直接取原文。
  let extra = 0
  let crlf = previous.indexOf('\r\n')
  const offset = (pos: number): number => {
    while (crlf >= 0 && crlf < pos + extra) {
      extra++
      crlf = previous.indexOf('\r\n', crlf + 2)
    }
    return pos + extra
  }
  let cursor = 0
  let result = ''
  update.changes.iterChanges((from, to, _start, _end, inserted) => {
    result += previous.slice(cursor, offset(from)) + inserted.toString()
    cursor = offset(to)
  })
  return result + previous.slice(cursor)
}
