# Builds the widget with the C# compiler that ships with Windows. Does nothing if it is already up to date.
$ErrorActionPreference = 'Stop'
$exe = Join-Path $PSScriptRoot 'LLM Meter.exe'
$sources = 'Widget.cs', 'app.manifest' | ForEach-Object { Get-Item (Join-Path $PSScriptRoot $_) }
if ((Test-Path $exe) -and -not ($sources | Where-Object { $_.LastWriteTime -gt (Get-Item $exe).LastWriteTime })) { exit 0 }
$net = 'Framework64', 'FrameworkArm64', 'Framework' | ForEach-Object { Join-Path $env:WINDIR "Microsoft.NET\$_\v4.0.30319" } |
  Where-Object { Test-Path "$_\WPF\PresentationFramework.dll" } | Select-Object -First 1
if (-not $net) { throw 'The .NET Framework 4 compiler that comes with Windows was not found.' }
& "$net\csc.exe" /nologo /codepage:65001 /target:winexe /optimize+ "/out:$exe" "/win32manifest:$PSScriptRoot\app.manifest" "/lib:$net,$net\WPF" `
  /r:PresentationFramework.dll /r:PresentationCore.dll /r:WindowsBase.dll /r:System.Xaml.dll /r:System.Net.Http.dll `
  /r:System.Web.Extensions.dll /r:Microsoft.CSharp.dll "$PSScriptRoot\Widget.cs"
exit $LASTEXITCODE
