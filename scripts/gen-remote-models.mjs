import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'

const PROTOCOL_PATH = resolve('src/shared/remote-protocol.ts')
const MODELS_PATH = resolve('android/app/src/main/java/com/yudatoux/yan/mobile/core/Models.kt')
const OUT_PATH = resolve('android/app/src/main/java/com/yudatoux/yan/mobile/core/ProtocolGenerated.kt')

// TS interface in remote-protocol.ts -> Kotlin data class in Models.kt, plus fields intentionally omitted on mobile
export const PROTOCOL_CLASS_MAP = [
  { tsName: 'RemoteModel', ktName: 'Model', ignore: [] },
  { tsName: 'RemoteThinking', ktName: 'Thinking', ignore: [] },
  { tsName: 'RemoteSpeed', ktName: 'Speed', ignore: [] },
  { tsName: 'RemoteImageInput', ktName: 'ImageInput', ignore: [] },
  { tsName: 'RemoteArtifact', ktName: 'Artifact', ignore: ['sourceId', 'version', 'bytes', 'createdAt'] },
  { tsName: 'RemoteSessionStats', ktName: 'Stats', ignore: [] },
  { tsName: 'RemoteChangedFile', ktName: 'ChangedFile', ignore: [] },
  { tsName: 'RemoteSessionChanges', ktName: 'Changes', ignore: [] },
  { tsName: 'RemoteDiffFile', ktName: 'DiffFile', ignore: [] },
  { tsName: 'RemoteSessionDiff', ktName: 'SessionDiff', ignore: [] },
  { tsName: 'RemoteInsight', ktName: 'Insight', ignore: [] },
  { tsName: 'RemoteQueueItem', ktName: 'QueueItem', ignore: ['images'] },
  { tsName: 'RemoteSubagentDiff', ktName: 'Diff', ignore: ['paths', 'truncated'] },
  { tsName: 'RemoteJob', ktName: 'Job', ignore: ['kind', 'startedAt', 'endedAt', 'exitCode', 'output', 'outputTruncated'] },
  { tsName: 'RemoteSubagentPatch', ktName: 'Patch', ignore: ['bytes', 'files', 'additions', 'deletions'] },
  { tsName: 'RemoteWorkflowProgress', ktName: 'WorkflowProgress', ignore: ['failed', 'running', 'queued', 'stopped'] },
  { tsName: 'RemoteWorkflow', ktName: 'Workflow', ignore: ['description', 'startedAt', 'endedAt', 'attempt', 'waitingQuota', 'cost', 'error', 'logs'] },
  { tsName: 'RemoteQuotaWindow', ktName: 'QuotaWindow', ignore: [] },
  { tsName: 'RemoteQuotaCard', ktName: 'QuotaCard', ignore: ['provider', 'plan'] },
  { tsName: 'RemoteQuota', ktName: 'Quota', ignore: [] },
  { tsName: 'RemotePendingQuestion', ktName: 'Question', ignore: ['optionDetails', 'onTimeout'] }
]

export function parseRemoteProtocol(sourceText = readFileSync(PROTOCOL_PATH, 'utf8')) {
  const sf = ts.createSourceFile(PROTOCOL_PATH, sourceText, ts.ScriptTarget.Latest, true)
  const constants = new Map()
  const interfaces = new Map()
  const actions = []

  function propName(node) {
    if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) return node.name.text
    return null
  }

  for (const stmt of sf.statements) {
    if (ts.isVariableStatement(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        if (!ts.isIdentifier(decl.name) || !decl.initializer) continue
        if (ts.isNumericLiteral(decl.initializer)) constants.set(decl.name.text, Number(decl.initializer.text))
        else if (ts.isStringLiteral(decl.initializer)) constants.set(decl.name.text, decl.initializer.text)
      }
    } else if (ts.isInterfaceDeclaration(stmt)) {
      const name = stmt.name.text
      const fields = []
      for (const member of stmt.members) {
        if (!ts.isPropertySignature(member)) continue
        const key = propName(member)
        if (!key) continue
        if (name === 'RemoteActionArgs') actions.push(key)
        fields.push({ name: key, optional: Boolean(member.questionToken) })
      }
      const heritage = []
      for (const clause of stmt.heritageClauses ?? []) {
        for (const expr of clause.types) {
          if (ts.isIdentifier(expr.expression)) heritage.push(expr.expression.text)
        }
      }
      interfaces.set(name, { fields, heritage })
    }
  }

  function resolveFields(name, seen = new Set()) {
    if (seen.has(name)) return []
    seen.add(name)
    const entry = interfaces.get(name)
    if (!entry) return []
    const out = new Map()
    for (const parent of entry.heritage) {
      for (const f of resolveFields(parent, seen)) out.set(f.name, f)
    }
    for (const f of entry.fields) out.set(f.name, f)
    return [...out.values()]
  }

  return { constants, interfaces, resolveFields, actions }
}

export function parseKotlinModels(kotlinText = readFileSync(MODELS_PATH, 'utf8')) {
  const classes = new Map()
  const re = /data\s+class\s+(\w+)\s*\(/g
  let m
  while ((m = re.exec(kotlinText)) !== null) {
    const className = m[1]
    let i = m.index + m[0].length
    let depth = 1
    const start = i
    while (i < kotlinText.length && depth > 0) {
      const ch = kotlinText[i]
      if (ch === '(') depth++
      else if (ch === ')') depth--
      i++
    }
    const body = kotlinText.slice(start, i - 1)
    const fields = new Set()
    const fieldRe = /\b(?:val|var)\s+(\w+)\s*:/g
    let fm
    while ((fm = fieldRe.exec(body)) !== null) fields.add(fm[1])
    classes.set(className, fields)
  }
  return classes
}

export function checkModelDrift() {
  const proto = parseRemoteProtocol()
  const kt = parseKotlinModels()
  const issues = []
  for (const mapping of PROTOCOL_CLASS_MAP) {
    const tsFields = proto.resolveFields(mapping.tsName)
    const ktFields = kt.get(mapping.ktName)
    if (!tsFields.length) {
      issues.push(`Missing TS interface ${mapping.tsName}`)
      continue
    }
    if (!ktFields) {
      issues.push(`Missing Kotlin data class ${mapping.ktName}`)
      continue
    }
    const ignore = new Set(mapping.ignore)
    for (const f of tsFields) {
      if (!ignore.has(f.name) && !ktFields.has(f.name)) {
        issues.push(`${mapping.tsName}.${f.name} missing in Kotlin ${mapping.ktName}`)
      }
    }
  }
  return issues
}

export function renderKotlinProtocol() {
  const proto = parseRemoteProtocol()
  const version = proto.constants.get('REMOTE_PROTOCOL_VERSION') ?? 3
  const versionHeader = proto.constants.get('REMOTE_VERSION_HEADER') ?? 'x-yan-remote-version'
  const callPrefix = proto.constants.get('REMOTE_CALL_PREFIX') ?? '/remote/v1/call/'
  const idempotencyHeader = proto.constants.get('REMOTE_IDEMPOTENCY_HEADER') ?? 'idempotency-key'
  const actionLines = proto.actions.map((a) => {
    const constName = a.replace(/[^A-Za-z0-9]+/g, '_').toUpperCase()
    return `        const val ${constName} = "${a}"`
  })
  return `// Auto-generated from src/shared/remote-protocol.ts by scripts/gen-remote-models.mjs. Do not edit manually.
package com.yudatoux.yan.mobile.core

object RemoteProtocol {
    const val VERSION = ${version}
    const val VERSION_HEADER = "${versionHeader}"
    const val CALL_PREFIX = "${callPrefix}"
    const val IDEMPOTENCY_HEADER = "${idempotencyHeader}"

    object Actions {
${actionLines.join('\n')}
    }
}
`
}

if (import.meta.url === `file:///${process.argv[1]?.replace(/\\/g, '/')}` || process.argv[1]?.endsWith('gen-remote-models.mjs')) {
  const check = process.argv.includes('--check')
  const generated = renderKotlinProtocol()
  const drift = checkModelDrift()
  if (drift.length) {
    console.error('Protocol drift detected:\n' + drift.map((d) => `  - ${d}`).join('\n'))
    process.exit(1)
  }
  if (check) {
    const existing = readFileSync(OUT_PATH, 'utf8')
    if (existing !== generated) {
      console.error('ProtocolGenerated.kt is out of date. Run: node scripts/gen-remote-models.mjs')
      process.exit(1)
    }
    console.log('remote protocol Kotlin contract is up to date')
  } else {
    writeFileSync(OUT_PATH, generated, 'utf8')
    console.log(`generated ${OUT_PATH}`)
  }
}
