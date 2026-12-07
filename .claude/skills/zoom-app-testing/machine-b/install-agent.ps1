# Installs the machine-B agent for the signed-in user (../references/machine-b.md).
# Run from the Mac with `b.sh install`, which copies this file and agent.py to the user's home
# as tt-zoom-agent-install.ps1 / tt-zoom-agent.py and runs:
#   powershell -NoProfile -ExecutionPolicy Bypass -File tt-zoom-agent-install.ps1
# Copies the agent to %LOCALAPPDATA%\tt-zoom-agent, registers the "TT Zoom Agent" task (at
# sign-in, in the desktop session: a program started straight from SSH has no screen), and
# restarts it. Safe to repeat; the token file is kept.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'                 # progress arrives as CLIXML over SSH
[Console]::OutputEncoding = [Text.Encoding]::UTF8        # readable on the Mac on any Windows language
$task = 'TT Zoom Agent'
$src = Split-Path -Parent $MyInvocation.MyCommand.Path
$dir = Join-Path $env:LOCALAPPDATA 'tt-zoom-agent'
New-Item -ItemType Directory -Force $dir | Out-Null

function Stop-Agent {
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name='pythonw.exe' OR Name='python.exe'" |
    Where-Object { $_.CommandLine -like '*tt-zoom-agent*agent.py*' } |
    ForEach-Object { Invoke-CimMethod -InputObject $_ -MethodName Terminate | Out-Null }
}

# pythonw.exe: no console window. Skip the WindowsApps "python.exe" stub that opens the Store.
function Find-Pythonw {
  $exe = $null
  if (Get-Command py.exe -ErrorAction SilentlyContinue) {
    $exe = (& py.exe -3 -c "import sys; print(sys.executable)" 2>$null | Select-Object -First 1)
  }
  if (-not $exe) {
    $exe = Get-Command python.exe -All -ErrorAction SilentlyContinue |
      Where-Object { $_.Source -notlike '*WindowsApps*' } | Select-Object -First 1 -ExpandProperty Source
  }
  if (-not $exe) {
    $exe = Get-ChildItem "$env:LOCALAPPDATA\Programs\Python\Python3*\python.exe", "$env:ProgramFiles\Python3*\python.exe" -ErrorAction SilentlyContinue |
      Sort-Object FullName -Descending | Select-Object -First 1 -ExpandProperty FullName
  }
  if (-not $exe) { return $null }
  $w = Join-Path (Split-Path -Parent $exe) 'pythonw.exe'
  if (Test-Path $w) { return $w } else { return $null }
}

$pyw = Find-Pythonw
if (-not $pyw) { Write-Output 'NO_PYTHON: install Python 3 (winget install -e --id Python.Python.3.12 --scope user)'; exit 3 }

Stop-Agent
Copy-Item -Force (Join-Path $src 'tt-zoom-agent.py') (Join-Path $dir 'agent.py')

# Not $env:USERDOMAIN: over SSH it reads WORKGROUP, which maps to no account (seen 2026-12-03).
$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $pyw -Argument ('"{0}"' -f (Join-Path $dir 'agent.py')) -WorkingDirectory $dir
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) `
  -MultipleInstances IgnoreNew -StartWhenAvailable
Register-ScheduledTask -TaskName $task -Action $action -Trigger $trigger -Principal $principal `
  -Settings $settings -Force | Out-Null
Start-ScheduledTask -TaskName $task

for ($i = 0; $i -lt 10; $i++) {
  Start-Sleep -Seconds 1
  $p = Get-CimInstance Win32_Process -Filter "Name='pythonw.exe'" |
    Where-Object { $_.CommandLine -like '*tt-zoom-agent*agent.py*' } | Select-Object -First 1
  if ($p) {
    $sid = (Get-Process -Id $p.ProcessId).SessionId
    Write-Output "AGENT_RUNNING pid=$($p.ProcessId) session=$sid python=$pyw"
    if ($sid -eq 0) { Write-Output 'WARNING: session 0 has no screen; sign in at the PC and run b.sh install again' }
    Remove-Item -Force (Join-Path $src 'tt-zoom-agent.py'), $MyInvocation.MyCommand.Path -ErrorAction SilentlyContinue
    exit 0
  }
}
Write-Output 'AGENT_NOT_RUNNING: the task starts it only while someone is signed in at the PC. Sign in there, then b.sh install again.'
Get-Content (Join-Path $dir 'agent.log') -Tail 20 -ErrorAction SilentlyContinue
exit 2
