$v = (Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -ErrorAction SilentlyContinue).KooplaHub
if ($null -eq $v) { exit 3 }
[Console]::Out.Write($v)

# ---

New-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -PropertyType String -Value '"C:\Program Files\Kööpla''s\koopla-hub.exe" --home "C:\Users\Zoë O''Brien\Kööpla & 100%" --listen 127.0.0.1:7400' -Force | Out-Null

# ---

Remove-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'KooplaHub' -ErrorAction SilentlyContinue

# ---

$p = Get-Process -Id 4242 -ErrorAction SilentlyContinue
if ($null -eq $p) { exit 0 }
if (@('C:\Program Files\Kööpla''s\koopla-hub.exe', 'C:\old\koopla-hub.exe') -notcontains $p.Path) { exit 4 }
Stop-Process -Id 4242 -Force
