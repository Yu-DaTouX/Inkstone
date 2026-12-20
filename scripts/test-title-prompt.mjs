import { runSuite } from './lib/test-suite.mjs'

export async function runTitlePromptTests(ok, mod, dataDir) {
  const { buildPrompt, isSmallTalk, isNoTopic, cleanTitle, generateTitle, TITLE_SYSTEM_PROMPT, NO_TOPIC } = mod
  const { readFile } = await import('node:fs/promises')
  const { join } = await import('node:path')

  console.log('\n--- 标题生成：没有话题时不编造 ---')

  {
    for (const greeting of [['你好'], ['您好！'], ['你好啊～'], ['hi there!'], ['Hello'], ['在吗？'], ['你好', '在吗'], ['早上好'], ['test'], ['  ']]) {
      ok(isSmallTalk(greeting), `纯寒暄不起标题：${JSON.stringify(greeting)}`)
    }
    for (const topic of [['你好', '今天天气怎么样'], ['帮我写周报'], ['hi, can you fix the build?'], ['你好，帮我看下这个报错'], ['好的方案是什么'], ['[图片 ×1]']]) {
      ok(!isSmallTalk(topic), `有具体内容照常起标题：${JSON.stringify(topic)}`)
    }
    ok(!isSmallTalk([]), '没有样本不算寒暄（调用方本来就不会请求）')
  }

  {
    const prompt = buildPrompt(['你好', '今天天气怎么样'])
    ok(prompt.includes(`只输出 ${NO_TOPIC}`), '提示词给了没话题时的出口', prompt)
    ok(/不要猜测或编造/.test(prompt), '提示词要求话题必须来自节选', prompt)
    ok(prompt.includes('开头：你好') && prompt.includes('现在：今天天气怎么样'), '节选按首条与最近一条给出', prompt)
    const custom = buildPrompt(['帮我写周报'], '用英文')
    ok(/\n6\. 用户对标题的额外要求[^\n]*用英文/.test(custom), '用户的标题要求排在规则 6，不覆盖没话题的规则', custom)
    ok(!/coding|编程助手/i.test(TITLE_SYSTEM_PROMPT) && /只负责给对话起标题/.test(TITLE_SYSTEM_PROMPT), '标题用专门的系统提示，不再是编程助手')
  }

  {
    ok(isNoTopic(cleanTitle('NONE')), '模型回 NONE 视为没话题')
    ok(isNoTopic(cleanTitle('None.')), '大小写和句号不影响判断')
    ok(isNoTopic(cleanTitle('标题：NONE')), '带“标题：”前缀也能识别')
    ok(!isNoTopic(cleanTitle('今日天气查询')), '正常标题不误判')
  }

  {
    const res = await generateTitle({ sessionId: 'sess-greeting', samples: ['你好'], cwd: dataDir, force: true })
    ok(res?.noTopic === true && res.title === '', '只有“你好”时直接返回没话题，不启动模型', JSON.stringify(res))
    const saved = await readFile(join(dataDir, 'titles.json'), 'utf8').catch(() => '{}')
    ok(!('sess-greeting' in JSON.parse(saved)), '没话题不写入标题缓存，后面的回合还能再起名', saved)
  }
}

await runSuite(import.meta.url, async (ok, compile) => {
  const { mkdtemp, mkdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const root = await mkdtemp(join(tmpdir(), 'inkstone-title-prompt-'))
  process.env.YAN_DATA_DIR = join(root, 'yan')
  await mkdir(process.env.YAN_DATA_DIR, { recursive: true })
  try {
    await runTitlePromptTests(ok, await compile('src/main/title.ts'), process.env.YAN_DATA_DIR)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
