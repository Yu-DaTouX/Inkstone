import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { hasPwsh, findPowerShellQuotingConflict as find, powerShellConflictReason } from '../resources/pi-extensions/windows-powershell.js'

const blocked = [
  ['powershell -NoProfile -Command "Get-Process | Where-Object { $_.ProcessName -match \'electron\' }"', '$_'],
  ['powershell -NoProfile -Command "$PSVersionTable.PSVersion.ToString()"', '$PSVersionTable'],
  ['pwsh -c "Write-Output $env:USERPROFILE"', '$env:U'],
  ['powershell.exe -NoProfile -Command "$s = netstat -s | Out-String; $s"', '$s'],
  ['powershell -Command "Get-Item x | % { $PSItem.Length }"', '$PSItem'],
  ['powershell -NoProfile -Command "Write-Output \\"a`tb\\""', '`'],
  ['cd /tmp && powershell -NoProfile -Command "Get-Date" ; powershell -Command "if ($true) { 1 }"', '$true'],
  ['FOO=1 /c/PowerShell/7/pwsh.exe -Command "echo $env:PATH"', '$env:P'],
  ['timeout 30 pwsh -Command "echo $env:PATH"', '$env:P'],
  ['time pwsh -Command "ls | % { $_.Name }"', '$_'],
  ['env A=1 pwsh -Command "echo $env:PATH"', '$env:P'],
  ['if true; then pwsh -Command "echo $env:PATH"; fi', '$env:P'],
  ['for i in 1 2; do pwsh -c "echo $env:PATH"; done', '$env:P'],
  ['x=$(pwsh -Command "echo $env:PATH")', '$env:P'],
  ['rg foo src | xargs pwsh -Command "echo $_"', '$_'],
  ['rg pwsh src && pwsh -Command "echo $_"', '$_']
]
for (const [command, token] of blocked) assert.equal(find(command), token, command)

const allowed = [
  "powershell -NoProfile -Command 'Get-Process | Where-Object { $_.Name -eq \"x\" }'",
  'powershell -NoProfile -Command "Get-Process | Where-Object { \\$_.ProcessName -match \'electron\' }"',
  'powershell -NoProfile -Command "Get-Item \\"$(cygpath -w ./a.txt)\\""',
  'powershell -NoProfile -Command "Get-Item $FILE"',
  'powershell -NoProfile -ExecutionPolicy Bypass -File "C:/tmp/a.ps1"',
  'powershell -NoProfile -File script.ps1 "$HOME"',
  'echo "$_ is fine here"; ls',
  'git commit -m "mention powershell" && echo "$PWD"',
  'rg pwsh "pattern $_"',
  'echo pwsh "$env:PATH"',
  'if grep -q pwsh "$_"; then ls; fi',
  'LC_ALL=C /usr/bin/grep -n pwsh "$env:x"',
  'ls pwsh-notes "$_"',
  'powershell -NoProfile -Command "Get-Date" | grep "$x = 1"',
  'powershell -NoProfile -Command "if (1 -eq 1) { \'ok\' }"',
  'command -v powershell || echo "no powershell"; powershell -NoProfile -Command \'$PSVersionTable.PSVersion.ToString()\' 2>&1 | head -5',
  'echo "run pwsh" && pwsh -NoProfile -Command \'$PSVersionTable\''
]
for (const command of allowed) assert.equal(find(command), null, command)
assert.equal(find(undefined), null)

assert.match(powerShellConflictReason('$_'), /`\$_`/)
assert.match(powerShellConflictReason('`'), /backtick \(as command substitution\)/)

{
  const withPwsh = mkdtempSync(join(tmpdir(), 'yan-pwsh-a-'))
  const without = mkdtempSync(join(tmpdir(), 'yan-pwsh-b-'))
  try {
    writeFileSync(join(withPwsh, 'pwsh.exe'), '')
    assert.equal(hasPwsh({ PATH: withPwsh }), true, 'PATH 里有 pwsh.exe')
    unlinkSync(join(withPwsh, 'pwsh.exe'))
    assert.equal(hasPwsh({ PATH: withPwsh }), true, 'PATH 不变时沿用记忆结果，不再扫描')
    assert.equal(hasPwsh({ Path: withPwsh }), true, 'Path 与 PATH 同值同样命中记忆')
    assert.equal(hasPwsh({ PATH: without }), false, 'PATH 变化后重新探测')
    writeFileSync(join(without, 'pwsh.exe'), '')
    assert.equal(hasPwsh({ PATH: without }), false, 'PATH 不变时负结果同样沿用')
    let clock = 5_000_000
    const timed = { now: () => clock }
    assert.equal(hasPwsh({ PATH: without }, timed), true, '时钟早于缓存时间视为缓存失效，重新探测到刚放入的 pwsh.exe')
    unlinkSync(join(without, 'pwsh.exe'))
    clock += 30 * 1000
    assert.equal(hasPwsh({ PATH: without }, timed), true, 'TTL 内沿用缓存')
    clock += 31 * 1000
    assert.equal(hasPwsh({ PATH: without }, timed), false, 'TTL 过期后重新探测')
    writeFileSync(join(without, 'pwsh.exe'), '')
    assert.equal(hasPwsh({ PATH: without }, timed), false, '新结果重新计时')
    assert.equal(hasPwsh({ PATH: without }, { ...timed, fresh: true }), true, 'fresh 不走缓存')
    unlinkSync(join(without, 'pwsh.exe'))
    assert.equal(hasPwsh({ PATH: without }, timed), true, 'fresh 的结果写回缓存')
    clock -= 10 * 1000
    assert.equal(hasPwsh({ PATH: without }, timed), false, '时钟回退视为缓存失效')
  } finally {
    rmSync(withPwsh, { recursive: true, force: true })
    rmSync(without, { recursive: true, force: true })
  }
}

console.log('windows-powershell: ok')
