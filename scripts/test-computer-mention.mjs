import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { importTestBundle } from './lib/test-bundle.mjs'

const { mentionsComputerUse } = await importTestBundle({ entryPoints: ['src/shared/computer-mention.ts'] })
for (const text of ['@电脑 打开记事本', '帮我 @电脑操作一下', '@Computer open notepad', '(@computer)']) assert.equal(mentionsComputerUse(text), true, text)
for (const text of ['用电脑打开', 'mail a@computer.com', '@computers', 'see @computer.ts', 'path/@电脑', '\\@电脑']) assert.equal(mentionsComputerUse(text), false, text)
console.log('@电脑 mention detection passed')
