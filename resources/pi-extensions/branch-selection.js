// pi only moves the in-memory leaf for an unsummarized tree jump. An invisible
// child records that branch in the JSONL even if the user quits before sending.
export default function branchSelection(pi) {
  pi.on('session_tree', (event, ctx) => {
    if (event.summaryEntry || event.newLeafId === event.oldLeafId) return
    if (ctx.sessionManager.getLeafId() !== event.newLeafId) return
    // External turns and compactions navigate to the entry they just wrote.
    // It already survives reopening, and the RPC requires that exact leaf.
    if (event.newLeafId && ctx.sessionManager.getEntries().at(-1)?.id === event.newLeafId) return
    pi.appendEntry('inkstone.branch-selection', {})
  })
}
