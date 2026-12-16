// 用户来源只管 html：网页自己写了 ::-webkit-scrollbar 或 scrollbar-color 时以网页为准；半透明灰在深浅网页上都不刺眼。
// 不按宽度用媒体查询切换：自定义滚动条的样式只在滚动条创建时取一次，窗口变宽变窄后不会重算，曾让横条一直藏着。
export const PAGE_SCROLLBAR_CSS = [
  'html::-webkit-scrollbar { width: 10px; height: 10px; background: transparent; }',
  'html::-webkit-scrollbar-track, html::-webkit-scrollbar-corner { background: transparent; }',
  'html::-webkit-scrollbar-thumb { border: 2px solid transparent; border-radius: 5px; background: rgb(128 128 128 / .45) padding-box; }',
  'html::-webkit-scrollbar-thumb:hover { background-color: rgb(128 128 128 / .7); }',
  'html::-webkit-scrollbar-thumb:active { background-color: rgb(128 128 128 / .85); }'
].join('\n')
