param([switch]$Webpack, [switch]$Turbopack, [switch]$Stop)

$ErrorActionPreference = 'Stop'
if ($Webpack -and $Turbopack) { throw 'Choose only one compiler.' }
$launcher = Join-Path $PSScriptRoot 'dev-aiask.cjs'
$options = @()
if ($Turbopack) { $options += '--turbopack' }
if ($Webpack) { $options += '--webpack' }
if ($Stop) { $options += '--stop' }
& node.exe $launcher @options
exit $LASTEXITCODE
