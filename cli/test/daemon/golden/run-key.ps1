$v = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -ErrorAction SilentlyContinue).KooplaHub
if ($null -eq $v) { exit 3 }
[Console]::Out.Write($v)

# ---

$ErrorActionPreference = 'Stop'
try {
  if (-not (Test-Path -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run')) { New-Item -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' | Out-Null }
  New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -PropertyType String -Value '"C:\Program Files\Kööpla''s\koopla-hub.exe" --home "C:\Users\Zoë O''Brien\Kööpla & 100%" --listen 127.0.0.1:7400' -Force | Out-Null
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}

# ---

Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -ErrorAction SilentlyContinue

# ---

$ErrorActionPreference = 'Stop'
try {
  $p = Get-Process -Id 4242 -ErrorAction SilentlyContinue
  if ($null -eq $p) { exit 0 }
  if (@('C:\Program Files\Kööpla''s\koopla-hub.exe', 'C:\old\koopla-hub.exe') -notcontains $p.Path) { exit 4 }
  Stop-Process -Id 4242 -Force
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
