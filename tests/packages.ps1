param([Parameter(Mandatory=$true)][string[]]$Versions)
$ErrorActionPreference='Stop'
Set-Location (Split-Path -Parent $PSScriptRoot)
$installer=New-Object -ComObject WindowsInstaller.Installer
$previous=[version]'0.0.0'
$codes=@()
foreach ($v in $Versions) {
    if($v -notmatch '^\d+\.\d+\.\d+(-rc\.\d+)?$'){ throw 'Invalid version' }
    $base="Aftertone-$v"
    $folder=Join-Path $PWD "dist\$base"
    $work=Join-Path $PWD ('target\verify-'+[guid]::NewGuid().ToString('N'))
    $msi="$folder-Setup-x64.msi"
    $zip="$folder-Windows-x64.zip"
    $checksums = Get-Content "$folder-SHA256SUMS.txt"
    foreach ($artifact in $msi,$zip){
        $line=(Get-FileHash -LiteralPath $artifact).Hash.ToLowerInvariant()+'  '+(Split-Path $artifact -Leaf)
        if($line -notin $checksums){throw "Wrong checksum $artifact"}
    }
    $db=$installer.OpenDatabase($msi,0)
    $props=@{}
    $view=$db.OpenView('SELECT * FROM Property')
    $view.Execute()
    while($record=$view.Fetch()){ $props[$record.StringData(1)]=$record.StringData(2) }
    $view.Close()
    if($props.UpgradeCode -ne '{FF825612-5D2A-4EBC-BC52-6F928792E3DD}' -or $props.ProductCode -in $codes -or [version]$props.ProductVersion -le $previous){throw "MSI upgrade metadata $v"}
    $codes+=$props.ProductCode
    $previous=[version]$props.ProductVersion
    $p=Start-Process -FilePath msiexec.exe -ArgumentList "/a `"$msi`" /qn TARGETDIR=`"$work\admin`"" -WindowStyle Hidden -Wait -PassThru
    if($p.ExitCode){throw "MSI extraction failed $($p.ExitCode)"}
    Expand-Archive -LiteralPath $zip -DestinationPath "$work\zip"
    foreach($item in Get-ChildItem -LiteralPath $folder -File){
        $copies=@(Get-ChildItem -LiteralPath $work -File -Recurse -Filter $item.Name)
        if($copies.Count -ne 2){throw $item.Name}
        foreach($copy in $copies){if((Get-FileHash $copy.FullName).Hash -ne (Get-FileHash $item.FullName).Hash){throw $item.Name}}
    }
    if ($previous -ge [version]'1.0.1') {
        $setup="$folder-Setup-x64.exe"
        $line=(Get-FileHash -LiteralPath $setup).Hash.ToLowerInvariant()+'  '+(Split-Path $setup -Leaf)
        if($line -notin $checksums){throw "Wrong checksum $setup"}
        node -e "const fs=require('node:fs'); if(!fs.readFileSync(process.argv[1]).includes(fs.readFileSync(process.argv[2])))process.exit(1)" $setup $msi
        if($LASTEXITCODE){throw 'Setup.exe payload mismatch'}
        Write-Output "Verified Setup.exe and embedded MSI"
    }
    Write-Output "Verified $base MSI $previous and ZIP"
}
