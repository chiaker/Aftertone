$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$env:RUSTFLAGS = "--remap-path-prefix=$HOME=profile --remap-path-prefix=$PWD=project"
cargo build --release --locked --bin aftertone --features desktop-tests
if ($LASTEXITCODE) {throw 'Could not build desktop tests'}
$exe = (Resolve-Path target/release/aftertone.exe).Path
$original = $env:LOCALAPPDATA
$testProfile = $env:AFTERTONE_TEST_PROFILE
$app = $null
try {
    $env:AFTERTONE_TEST_PROFILE = '1'
    $env:LOCALAPPDATA = Join-Path $PWD ('target/isolated-' + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $env:LOCALAPPDATA | Out-Null
    # Explicitly inherit the isolated profile in both PowerShell editions.
    $start = [System.Diagnostics.ProcessStartInfo]::new($exe)
    $start.UseShellExecute = $false
    $start.WindowStyle = 'Hidden'
    $start.RedirectStandardError = $true
    $app = [System.Diagnostics.Process]::Start($start)
    $errors = $app.StandardError.ReadToEndAsync()
    $resultFile = Join-Path $env:LOCALAPPDATA 'desktop-result.txt'
    for ($i=0; $i -lt 240; $i++) {
        if ($app.HasExited) { throw "Aftertone exited during startup ($($app.ExitCode)): $($errors.Result)" }
        if (Test-Path -LiteralPath $resultFile) { break }
        Start-Sleep -Milliseconds 250
    }
    if (!(Test-Path -LiteralPath $resultFile)) {
        throw "No WebView2 test report after 60s. Window: $($app.MainWindowTitle)"
    }
    $report = Get-Content -LiteralPath $resultFile -Raw -Encoding utf8
    if ($report -ne 'PASS') {throw "WebView2 test failure: $report"}
    $second = [System.Diagnostics.Process]::Start($start)
    if (!$second.WaitForExit(6000) -or $second.ExitCode -ne 0 -or $app.HasExited) {throw 'Expected a single instance'}
    Write-Output 'PASS WebView2: instance, tray, mini, navigation, multi, undo, scoped cache, sleep, version and artwork'
} finally {
    if ($app -and !$app.HasExited) {
        $null = $app.CloseMainWindow()
        if (!$app.WaitForExit(3000)) { $app.Kill() }
    }
    $env:LOCALAPPDATA = $original
    $env:AFTERTONE_TEST_PROFILE = $testProfile
    cargo build --release --locked --bin aftertone
    if ($LASTEXITCODE) { throw 'Could not restore release build' }
}
