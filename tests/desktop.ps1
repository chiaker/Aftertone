$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$exe = (Resolve-Path target/release/aftertone.exe).Path
$original = $env:LOCALAPPDATA
$oldArgs = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$testProfile = $env:AFTERTONE_TEST_PROFILE
$app = $null
try {
    $env:AFTERTONE_TEST_PROFILE = '1'
    $env:LOCALAPPDATA = Join-Path $PWD ('target/isolated-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $env:LOCALAPPDATA | Out-Null
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
    # Explicitly inherit the isolated profile and browser flags in both PowerShell editions.
    $start = [System.Diagnostics.ProcessStartInfo]::new($exe)
    $start.UseShellExecute = $false
    $start.WindowStyle = 'Hidden'
    $start.RedirectStandardError = $true
    $app = [System.Diagnostics.Process]::Start($start)
    $errors = $app.StandardError.ReadToEndAsync()
    $devTools = Join-Path $env:LOCALAPPDATA 'Aftertone/WebView2/EBWebView/DevToolsActivePort'
    $port = $null
    for ($i=0; $i -lt 240; $i++) {
        if ($app.HasExited) { throw "Aftertone exited during startup ($($app.ExitCode)): $($errors.Result)" }
        $port = Get-Content -LiteralPath $devTools -First 1 -ErrorAction SilentlyContinue
        if ($port -match '^\d+$' -and [int]$port -gt 0) { break }
        Start-Sleep -Milliseconds 250
    }
    if ($port -notmatch '^\d+$' -or [int]$port -le 0) {
        $profile = Test-Path (Split-Path -Parent $devTools)
        throw "WebView2 debugging port unavailable after 60s. Profile created: $profile, window: $($app.MainWindowTitle)"
    }
    $second = [System.Diagnostics.Process]::Start($start)
    if (!$second.WaitForExit(6000) -or $second.ExitCode -ne 0 -or $app.HasExited) {throw 'Expected a single instance'}
    node tests/desktop.mjs $port
    if ($LASTEXITCODE) {throw 'WebView tests failed'}
} finally {
    if ($app -and !$app.HasExited) {
        $null = $app.CloseMainWindow()
        if (!$app.WaitForExit(3000)) { $app.Kill() }
    }
    $env:LOCALAPPDATA = $original
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $oldArgs
    $env:AFTERTONE_TEST_PROFILE = $testProfile
}
