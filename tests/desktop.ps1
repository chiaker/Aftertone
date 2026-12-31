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
    $app = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
    $devTools = Join-Path $env:LOCALAPPDATA 'Aftertone/WebView2/EBWebView/DevToolsActivePort'
    for ($i=0; $i -lt 100 -and !(Test-Path $devTools); $i++) {
        Start-Sleep -Milliseconds 150
    }
    $port = Get-Content -LiteralPath $devTools -First 1
    $second = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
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
