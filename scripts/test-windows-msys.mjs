import './lib/test-isolate.mjs'
import assert from 'node:assert/strict'
import { findMsysSwitchConversion as find, msysSwitchReason } from '../resources/pi-extensions/windows-msys.js'

const blocked = [
  ['cmd //c del /s /q build', 'cmd', '/s'],
  ['cmd /c dir', 'cmd', '/c'],
  ['cmd.exe //c rd /s /q out', 'cmd', '/s'],
  ['taskkill /F /PID 1234', 'taskkill', '/F'],
  ['robocopy empty build /MIR', 'robocopy', '/MIR'],
  ['npm run build && reg query HKCU\\Software /v Foo', 'reg', '/v'],
  ['C:/Windows/System32/taskkill.exe /IM node.exe', 'taskkill', '/IM'],
  ['schtasks /query /fo LIST', 'schtasks', '/query'],
  ['where /r . node.exe', 'where', '/r']
]
for (const [command, program, flag] of blocked) {
  const hit = find(command)
  assert.deepEqual(hit, { program, switch: flag }, command)
  assert.match(msysSwitchReason(hit), /Not run: Git Bash rewrites/, command)
}

const allowed = [
  'cmd //c "del /s /q build"',
  "cmd //c 'rd /s /q out'",
  'taskkill //F //PID 1234',
  'MSYS_NO_PATHCONV=1 taskkill /F /PID 1234',
  'MSYS2_ARG_CONV_EXCL="*" robocopy a b /MIR',
  'ls /c/Users',
  'rm -rf /tmp/x',
  'node -e "console.log(1)" /s',
  'git log --format=/x',
  'echo "taskkill /F /PID 1"',
  'grep -r "cmd /c" src',
  'tasklist',
  'findstr foo /tmp',
  'where node > /dev',
  "cat <<'EOF'\ncmd /c dir\nEOF"
]
for (const command of allowed) assert.equal(find(command), null, command)

assert.match(msysSwitchReason({ program: 'cmd', switch: '/s' }), /`\/\/s`/)
assert.match(msysSwitchReason({ program: 'cmd', switch: '/s' }), /MSYS_NO_PATHCONV=1/)

console.log('windows-msys: ok')
