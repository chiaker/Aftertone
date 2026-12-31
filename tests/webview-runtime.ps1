$ErrorActionPreference = 'Stop'
function Get-WebViewRuntimeVersion {
    $id = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    foreach ($root in 'HKLM:\SOFTWARE\WOW6432Node\Microsoft', 'HKCU:\Software\Microsoft') {
        $version = Get-ItemPropertyValue -LiteralPath "$root\EdgeUpdate\Clients\$id" -Name pv -ErrorAction SilentlyContinue
        if ($version -and [version]$version -gt [version]'0.0.0.0') { return $version }
    }
}

$version = Get-WebViewRuntimeVersion
if (!$version) {
    if ($env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
        throw 'Install Microsoft Edge WebView2 Runtime before running desktop tests.'
    }
    Write-Output 'Installing Microsoft Edge WebView2 Runtime on the disposable runner'
    $setup = Join-Path $env:RUNNER_TEMP 'MicrosoftEdgeWebview2Setup.exe'
    Invoke-WebRequest -Uri 'https://go.microsoft.com/fwlink/p/?LinkId=2124703' -OutFile $setup
    $signature = Get-AuthenticodeSignature -LiteralPath $setup
    if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
        throw 'Invalid Microsoft WebView2 installer signature'
    }
    $proc = Start-Process -FilePath $setup -ArgumentList '/silent /install' -WindowStyle Hidden -Wait -PassThru
    $version = Get-WebViewRuntimeVersion
    if (!$version) { throw "WebView2 Runtime installation failed ($($proc.ExitCode))" }
}
Write-Output "WebView2 Runtime $version"
