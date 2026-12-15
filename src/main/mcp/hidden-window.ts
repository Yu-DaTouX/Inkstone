import { execFile } from 'node:child_process'
import { join } from 'node:path'

export interface HiddenWindow {
  pid: number
  hwnd: number
  title: string
  state: 'hidden' | 'minimized' | 'visible'
}

export interface ShowWindowResult {
  shown?: HiddenWindow
  others: HiddenWindow[]
}

// Apps closed to the tray keep their top-level window but hide it, so the driver's window list never sees it.
// EnumWindows walks in Z-order, so the first eligible window is the one the app showed last.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class YanHiddenWindow {
  delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int i);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int L, T, R, B; }
  public static List<string> List(HashSet<uint> pids) {
    var rows = new List<string>();
    EnumWindows((h, l) => {
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (!pids.Contains(pid) || GetWindow(h, 4) != IntPtr.Zero || (GetWindowLong(h, -20) & 0x80) != 0) return true;
      var t = new StringBuilder(512); GetWindowText(h, t, 512);
      if (t.Length == 0) return true;
      bool iconic = IsIconic(h), visible = IsWindowVisible(h);
      RECT r; GetWindowRect(h, out r);
      if (!iconic && (r.R - r.L < 200 || r.B - r.T < 200)) return true;
      rows.Add(pid + "\t" + h.ToInt64() + "\t" + (iconic ? "minimized" : visible ? "visible" : "hidden") + "\t" + t.ToString().Replace("\t", " "));
      return true;
    }, IntPtr.Zero);
    return rows;
  }
}
'@
$pids = [System.Collections.Generic.HashSet[uint32]]::new()
if ($env:YAN_SHOW_PID) { [void]$pids.Add([uint32]$env:YAN_SHOW_PID) }
else { Get-Process -Name $env:YAN_SHOW_NAME -ErrorAction SilentlyContinue | ForEach-Object { [void]$pids.Add([uint32]$_.Id) } }
$rows = @([YanHiddenWindow]::List($pids))
if ($env:YAN_SHOW_HWND) { $rows = @($rows | Where-Object { ($_ -split "\t")[1] -eq $env:YAN_SHOW_HWND }) + @($rows | Where-Object { ($_ -split "\t")[1] -ne $env:YAN_SHOW_HWND }) }
$open = @($rows | Where-Object { ($_ -split "\t")[2] -eq 'visible' }).Count -gt 0
$target = if ($open -and -not $env:YAN_SHOW_HWND) { $null } else { $rows | Where-Object { ($_ -split "\t")[2] -ne 'visible' } | Select-Object -First 1 }
if ($target -and (-not $env:YAN_SHOW_HWND -or ($target -split "\t")[1] -eq $env:YAN_SHOW_HWND)) {
  $parts = $target -split "\t"
  [void][YanHiddenWindow]::ShowWindow([IntPtr][long]$parts[1], $(if ($parts[2] -eq 'minimized') { 4 } else { 8 }))
  'SHOWN' + [char]9 + $target
}
$rows | Where-Object { $_ -ne $target } | ForEach-Object { 'OTHER' + [char]9 + $_ }
`

function parse(line: string): HiddenWindow | undefined {
  const [pid, hwnd, state, ...title] = line.split('\t')
  const p = Number(pid)
  const h = Number(hwnd)
  if (!Number.isSafeInteger(p) || !Number.isSafeInteger(h) || !['hidden', 'minimized', 'visible'].includes(state)) return undefined
  return { pid: p, hwnd: h, state: state as HiddenWindow['state'], title: title.join(' ') }
}

// target is an app/executable name, or exact "pid:hwnd" to pick another candidate.
export function showHiddenWindow(target: string, signal?: AbortSignal): Promise<ShowWindowResult> {
  const exact = /^(\d+):(\d+)$/.exec(target.trim())
  const name = (target.split(/[\\/]/).pop() ?? '').replace(/\.exe$/i, '').trim()
  if (!exact && !/^[\p{L}\p{N}_ .()+-]{1,80}$/u.test(name)) return Promise.reject(new Error('Expected an app or executable name, or exact pid:window_id'))
  const env = {
    ...process.env,
    ...(exact ? { YAN_SHOW_PID: exact[1], YAN_SHOW_HWND: exact[2] } : { YAN_SHOW_NAME: name })
  }
  const powershell = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  return new Promise((resolve, reject) => {
    execFile(powershell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT], { env, windowsHide: true, timeout: 20_000, signal }, (error, stdout) => {
      if (error) return reject(new Error('Could not list app windows: ' + error.message.split('\n')[0]))
      const out: ShowWindowResult = { others: [] }
      for (const line of stdout.split(/\r?\n/)) {
        const [kind, ...rest] = line.split('\t')
        const row = parse(rest.join('\t'))
        if (!row) continue
        if (kind === 'SHOWN') out.shown = row
        else if (kind === 'OTHER') out.others.push(row)
      }
      resolve(out)
    })
  })
}
