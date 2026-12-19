// 各家官网创建 API Key 的页面，按砚的凭据 id 索引；只收官方文档里写明的地址
const KEY_PAGES: Readonly<Record<string, string>> = {
  deepseek: 'https://platform.deepseek.com/api_keys',
  openai: 'https://platform.openai.com/api-keys',
  google: 'https://aistudio.google.com/apikey',
  anthropic: 'https://platform.claude.com/keys/api-keys',
  openrouter: 'https://openrouter.ai/keys',
  'openrouter-key': 'https://openrouter.ai/keys',
  'xai-api': 'https://console.x.ai/team/default/api-keys',
  mistral: 'https://console.mistral.ai/api-keys',
  'moonshotai-cn': 'https://platform.kimi.com/console/api-keys',
  moonshotai: 'https://platform.kimi.ai/console/api-keys',
  'zai-coding-cn': 'https://bigmodel.cn/usercenter/proj-mgmt/apikeys',
  zai: 'https://z.ai/manage-apikey/apikey-list',
  'volcengine-ark': 'https://ark.volcengine.com/region:cn-beijing/apiKey',
  'minimax-cn': 'https://platform.minimax.cn/user-center/basic-information/interface-key',
  minimax: 'https://platform.minimax.io/user-center/basic-information/interface-key'
}

export function providerKeyPage(id: string): string | undefined {
  return Object.hasOwn(KEY_PAGES, id) ? KEY_PAGES[id] : undefined
}
