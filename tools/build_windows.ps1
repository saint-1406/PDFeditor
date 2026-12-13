# Builds the portable Windows package: dist\OCTO-PDF-Editor-<version>-windows-portable.zip
#   powershell -ExecutionPolicy Bypass -File tools\build_windows.ps1
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$version = ([regex]'VERSION = ''([^'']+)''').Match((Get-Content app\js\version.js -Raw)).Groups[1].Value
if (-not $version) { throw 'cannot read the version from app/js/version.js' }
Write-Host "OCTO PDF Editor $version"

python -I tools\fetch_vendor.py
if ($LASTEXITCODE) { throw 'fetch_vendor.py failed' }

$out = Join-Path $root 'dist'
$dir = Join-Path $out 'OCTO PDF Editor'
if (Test-Path $dir) { Remove-Item -Recurse -Force $dir }
New-Item -ItemType Directory -Force $dir | Out-Null

# the launcher, with the version written into its source
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$src = Join-Path $out 'OctoPDF.cs'
(Get-Content launcher\OctoPDF.cs -Raw -Encoding UTF8).Replace('1.0.0', $version) | Set-Content $src -Encoding UTF8
& $csc /nologo /optimize+ /target:winexe /codepage:65001 /win32icon:launcher\icon.ico `
  /reference:System.Windows.Forms.dll "/out:$dir\OCTO PDF Editor.exe" $src
if ($LASTEXITCODE) { throw 'csc failed' }
Remove-Item $src

# the app itself (test files left out)
Copy-Item -Recurse app (Join-Path $dir 'app')
Get-ChildItem (Join-Path $dir 'app') -Filter 'test-*' | Remove-Item -Force
Copy-Item launcher\README.txt $dir
Copy-Item LICENSE $dir -ErrorAction SilentlyContinue

$zip = Join-Path $out "OCTO-PDF-Editor-$version-windows-portable.zip"
if (Test-Path $zip) { Remove-Item $zip }
Compress-Archive -Path $dir -DestinationPath $zip -CompressionLevel Optimal
$size = (Get-Item $zip).Length
if ($size -lt 5MB) { throw "zip is only $size bytes: vendor files were not picked up" }
Write-Host ("portable: {0} ({1:N1} MB)" -f $zip, ($size / 1MB))
