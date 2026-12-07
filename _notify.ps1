
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$n = New-Object System.Windows.Forms.NotifyIcon
$n.Icon = [System.Drawing.SystemIcons]::Information
$n.BalloonTipTitle = $args[0]
$n.BalloonTipText  = $args[1]
$n.Visible = $true
$n.ShowBalloonTip(8000)
Start-Sleep -Seconds 6
$n.Dispose()
