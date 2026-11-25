$ErrorActionPreference = 'Stop'

$installer = @(Get-ChildItem "$PSScriptRoot/../src-tauri/target/release/bundle/nsis/*-setup.exe")
if ($installer.Count -ne 1) {
    throw 'Expected one Windows NSIS installer.'
}

$setup = Start-Process -FilePath $installer[0].FullName -ArgumentList '/S' -Wait -PassThru
if ($setup.ExitCode -ne 0) {
    throw "Windows installation failed with exit code $($setup.ExitCode)."
}

$programs = [Environment]::GetFolderPath('Programs')
$shortcut = Get-ChildItem $programs -Filter 'CodeSkill LockDown.lnk' -Recurse | Select-Object -First 1
if (!$shortcut) {
    throw 'The installer did not create a CodeSkill LockDown Start menu shortcut.'
}

$shell = New-Object -ComObject WScript.Shell
$appPath = $shell.CreateShortcut($shortcut.FullName).TargetPath
$appName = [IO.Path]::GetFileNameWithoutExtension($appPath)

foreach ($scheme in 'codeskill-exam', 'codeskill-lockdown') {
    $registration = Get-Item -LiteralPath "Registry::HKEY_CLASSES_ROOT\$scheme"
    $command = Get-Item -LiteralPath "Registry::HKEY_CLASSES_ROOT\$scheme\shell\open\command"
    if ('URL Protocol' -notin $registration.GetValueNames() -or
        $command.GetValue('') -notlike ('*"{0}"*"%1"*' -f $appPath)) {
        throw "Windows did not register $scheme for the installed application."
    }
}

$portProbe = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$portProbe.Start()
$port = $portProbe.LocalEndpoint.Port
$portProbe.Stop()
$origin = "http://127.0.0.1:${port}"
$encodedOrigin = [Uri]::EscapeDataString($origin)
$portal = [Net.HttpListener]::new()
$portal.Prefixes.Add("$origin/")

function Assert-PortalNavigation([string] $path) {
    $timeout = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(30))
    try {
        do {
            $request = $portal.GetContextAsync().WaitAsync($timeout.Token).GetAwaiter().GetResult()
            $actualPath = $request.Request.Url.AbsolutePath
            $request.Response.StatusCode = 200
            $request.Response.Close()
        } until ($actualPath -eq $path)
        Write-Host "Windows LockDown Browser opened $path."
    }
    catch {
        throw "Windows LockDown Browser did not open ${path}: $_"
    }
    finally {
        $timeout.Dispose()
    }
}

try {
    $portal.Start()
    Start-Process -FilePath $shortcut.FullName

    $deadline = [DateTime]::UtcNow.AddSeconds(30)
    do {
        $app = Get-Process -Name $appName -ErrorAction SilentlyContinue |
            Where-Object { $_.Path -eq $appPath -and $_.MainWindowTitle -eq 'CodeSkill LockDown' } |
            Select-Object -First 1
        if (!$app) { Start-Sleep -Milliseconds 250 }
    } until ($app -or [DateTime]::UtcNow -ge $deadline)
    if (!$app) {
        throw 'The Start menu shortcut did not open the CodeSkill LockDown window.'
    }
    Write-Host 'The Start menu shortcut opened CodeSkill LockDown.'

    Start-Process "codeskill-lockdown://system-check?origin=$encodedOrigin"
    Assert-PortalNavigation '/lockdown-system-check'

    if (!$app.CloseMainWindow() -or !$app.WaitForExit(10000)) {
        throw 'CodeSkill LockDown did not close before the cold launch test.'
    }

    Start-Process "codeskill-exam://start?examId=smoke-test&origin=$encodedOrigin&useCamera=0&useMic=0"
    Assert-PortalNavigation '/lockdown-startup-permissions'
}
finally {
    $portal.Close()
    Get-Process -Name $appName -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -eq $appPath } | Stop-Process
}
