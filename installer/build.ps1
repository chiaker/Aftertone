$ErrorActionPreference = 'Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$version = (Get-Content Cargo.toml | Select-String '^version = "([^"]+)"' | Select-Object -First 1).Matches.Groups[1].Value
$base = "Aftertone-$version"
# Windows Installer compares three numeric fields. Keep RC below the stable MSI.
$msiVersion = if ($version -eq '1.0.0-rc.1') { '0.99.1' } else { $version }
$out = "dist\$base"
$env:RUSTFLAGS = "--remap-path-prefix=$HOME=profile --remap-path-prefix=$PWD=project"
function Assert-BuildResult {
    if ($LASTEXITCODE -ne 0) { throw "Tool failed ($LASTEXITCODE)" }
}
# Use the loader from this build, even when MSVC links WebView2 statically.
$loaderBuild = @(cargo build --release --locked --message-format=json-render-diagnostics |
    Where-Object { $_ -like '*"build-script-executed"*' -and $_ -like '*webview2-com-sys*' } |
    ConvertFrom-Json | Where-Object { $_.package_id -match '#webview2-com-sys@' })
Assert-BuildResult
if ($loaderBuild.Count -ne 1) { throw "Expected one webview2-com-sys build, found $($loaderBuild.Count)" }
$loader = Join-Path $loaderBuild[0].out_dir 'x64\WebView2Loader.dll'
Copy-Item -LiteralPath $loader -Destination 'target\release\WebView2Loader.dll'
cargo test --release --locked
Assert-BuildResult
if (!(Test-Path target\wix\wix.exe)) {
    dotnet tool install wix --version 4.0.6 --tool-path target\wix --add-source https://api.nuget.org/v3/index.json
    Assert-BuildResult
}
New-Item -ItemType Directory -Force $out | Out-Null
Copy-Item target\release\aftertone.exe "$out\Aftertone.exe"
Copy-Item target\release\WebView2Loader.dll,ui\Inter-OFL.txt,ui\OFL.txt,ui\Phosphor-LICENSE.txt,ui\hls-LICENSE.txt $out
$msi = "dist\$base-Setup-x64.msi"
$zip = "dist\$base-Windows-x64.zip"
target\wix\wix.exe build installer\Aftertone.wxs -arch x64 -d Version=$msiVersion -d DisplayVersion=$version -d Output=$out -out $msi -pdbtype none
Assert-BuildResult
$files = 'Aftertone.exe','WebView2Loader.dll','Inter-OFL.txt','OFL.txt','Phosphor-LICENSE.txt','hls-LICENSE.txt'
Compress-Archive -LiteralPath ($files | ForEach-Object {Join-Path $out $_}) -DestinationPath $zip -Force
$setup = "dist\$base-Setup-x64.exe"
cargo build --release --locked --features setup --bin aftertone-setup
Assert-BuildResult
Copy-Item target\release\aftertone-setup.exe $setup
Get-FileHash $msi,$zip,$setup | ForEach-Object { "$($_.Hash.ToLowerInvariant())  $(Split-Path $_.Path -Leaf)" } | Set-Content dist\SHA256SUMS.txt -Encoding ASCII

Copy-Item dist\SHA256SUMS.txt "dist\$base-SHA256SUMS.txt"
