import type { YanBridge } from './ipc'

type Contract<F> = F extends (...args: infer A) => infer R ? { args: A; result: Awaited<R> } : never
type B = YanBridge
type Arg<F, I extends number> = F extends (...args: infer A) => unknown ? A[I] : never
type Packed<F, Request> = { args: [request: Request]; result: Contract<F>['result'] }

// The bridge method names determine ordinary invoke channels. Adapted arguments and aliases are explicit below.
type BridgeChannels<Bridge, Prefix extends string, Excluded extends keyof Bridge = never> = {
  [Key in Exclude<keyof Bridge & string, Excluded> as Bridge[Key] extends (...args: never[]) => PromiseLike<unknown>
    ? `${Prefix}:${Key}` : never]: Contract<Bridge[Key]>
}

interface AdaptedChannels {
  'yan:sessionTransfer:export': Contract<B['sessionTransfer']['exportSession']>
  'yan:sessionTransfer:import': Contract<B['sessionTransfer']['importSession']>
  'yan:sessionTransfer:markdown': Contract<B['sessionTransfer']['sessionMarkdown']>

  'yan:subagents:clear': Contract<B['subagents']['clearFinished']>

  'yan:pinnedNetworkStatus': Contract<B['pinnedNetwork']['status']>
  'yan:backup:incomplete': Contract<B['incompleteRestores']['list']>
  'yan:backup:incompleteTrash': Contract<B['incompleteRestores']['trash']>
  'yan:backup:autoList': Contract<B['autoBackups']['list']>
  'yan:backup:autoTrash': Contract<B['autoBackups']['trash']>

  'yan:files:watch': Contract<B['watchDirs']>
  'yan:files:unsaved': Contract<B['reportUnsavedFiles']>
  'yan:files:searchNames': Contract<B['searchFileNames']>

  'yan:capabilities:builtin': Contract<B['builtinCapabilities']['list']>
  'yan:capabilities:settings': Contract<B['capabilities']['snapshot']>
  'yan:capabilities:nativeMcpServers': Contract<B['capabilities']['nativeServers']>
  'yan:capabilities:sessionSkill': Packed<B['capabilities']['sessionSkill'], { action: Arg<B['capabilities']['sessionSkill'], 0>; name: string }>
  'yan:capabilities:manageSkill': Packed<B['capabilities']['manageSkill'], { action: Arg<B['capabilities']['manageSkill'], 0>; scope: Arg<B['capabilities']['manageSkill'], 1>; dir: string }>
  'yan:capabilities:manageNativeMcpServer': Packed<B['capabilities']['manageNativeServer'], { action: Arg<B['capabilities']['manageNativeServer'], 0>; name: string }>

  'yan:project:changeDirectory': Contract<B['changeProjectDirectory']>
  'yan:approvalAnswer': Contract<B['answerApproval']>
  'yan:approvalHold': Contract<B['holdApproval']>
  'yan:approvalPending': Contract<B['pendingApprovals']>

  'yan:pickFiles': Contract<B['pickFilePaths']>
  'yan:image:stash': Contract<B['stashImages']>
  'yan:image:copy': Contract<B['copyImage']>
  'yan:image:save': Contract<B['saveImage']>
  'win:setAlwaysOnTop': Contract<B['win']['setAlwaysOnTop']>
  'win:requestExit': Contract<B['win']['requestExit']>
  'win:lifecycle': Contract<B['win']['lifecycle']>
  'yan:workflows:model-call': Contract<B['workflows']['modelCall']>

  'yan:terminal:jobStop': Contract<B['terminal']['stopJob']>
  'yan:terminal:jobsClear': Contract<B['terminal']['clearJobs']>
}

export type IpcChannelMap = AdaptedChannels
  & BridgeChannels<B, 'yan',
    'answerApproval' | 'holdApproval' | 'pendingApprovals' | 'pickFilePaths'
    | 'changeProjectDirectory' | 'copyImage' | 'stashImages' | 'saveImage'
    | 'watchDirs' | 'reportUnsavedFiles' | 'searchFileNames'
  >
  & BridgeChannels<B['antigravity'], 'yan:antigravity'>
  & BridgeChannels<B['git'], 'yan:git'>
  & BridgeChannels<B['runs'], 'yan:runs'>
  & BridgeChannels<B['checkpoints'], 'yan:checkpoints'>
  & BridgeChannels<B['subagents'], 'yan:subagents', 'clearFinished'>
  & BridgeChannels<B['sessionShare'], 'yan:share'>
  & BridgeChannels<B['appUpdate'], 'yan:update'>
  & BridgeChannels<B['workflows'], 'yan:workflows', 'modelCall'>
  & BridgeChannels<B['sources'], 'yan:sources'>
  & BridgeChannels<B['packages'], 'yan:packages'>
  & BridgeChannels<B['github'], 'yan:github'>
  & BridgeChannels<B['office'], 'yan:office'>
  & BridgeChannels<B['voice'], 'yan:voice'>
  & BridgeChannels<B['android'], 'yan:android'>
  & BridgeChannels<B['remote'], 'yan:remote'>
  & BridgeChannels<B['watch'], 'yan:watch'>
  & BridgeChannels<B['storage'], 'yan:storage'>
  & BridgeChannels<B['attachments'], 'yan:attachments'>
  & BridgeChannels<B['image'], 'yan:image'>
  & BridgeChannels<B['search'], 'yan:search'>
  & BridgeChannels<B['computerUse'], 'yan:computerUse'>
  & BridgeChannels<B['capabilities'], 'yan:capabilities', 'snapshot' | 'sessionSkill' | 'manageSkill' | 'nativeServers' | 'manageNativeServer'>
  & BridgeChannels<B['plugins'], 'yan:plugins'>
  & BridgeChannels<B['canvas'], 'yan:canvas'>
  & BridgeChannels<B['friction'], 'yan:friction'>
  & BridgeChannels<B['htmlEdit'], 'yan:htmlEdit'>
  & BridgeChannels<B['videoExport'], 'yan:videoExport'>
  & BridgeChannels<B['searchOps'], 'yan:searchOps'>
  & BridgeChannels<B['browser'], 'yan:browser'>
  & BridgeChannels<B['terminal'], 'yan:terminal', 'stopJob' | 'clearJobs'>

export type IpcChannel = keyof IpcChannelMap
export type IpcArgs<C extends IpcChannel> = IpcChannelMap[C]['args']
export type IpcResult<C extends IpcChannel> = IpcChannelMap[C]['result']
