param(
    [string]$WorkDirectory = (Join-Path $PSScriptRoot '.build'),
    [string]$Python = 'python',
    [string]$ElectronArchive,
    [switch]$StageOnly
)

$ErrorActionPreference = 'Stop'
$repository = Split-Path -Parent $PSScriptRoot
$work = [IO.Path]::GetFullPath($WorkDirectory)
if (Test-Path -LiteralPath $work) {
    throw "Choose a new build directory: $work"
}

function Invoke-Step {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program failed with exit code $LASTEXITCODE" }
}

$node = (Get-Command node.exe).Source
$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$frontSource = Join-Path $repository 'prism-next'
$backSource = Join-Path $repository 'backend'
if (-not (Test-Path -LiteralPath (Join-Path $frontSource 'node_modules/next/package.json'))) {
    throw 'Install the locked dependencies in prism-next first.'
}
if (-not (Test-Path -LiteralPath (Join-Path $repository 'node_modules/prisma/package.json'))) {
    throw 'Install the locked workspace dependencies at the repository root first.'
}
Invoke-Step $Python @('-c', 'import PIL, tarfile; assert hasattr(tarfile, "data_filter")')

$build = Join-Path $work 'build'
$downloads = Join-Path $work 'downloads'
$front = Join-Path $build 'frontend'
$back = Join-Path $build 'backend'
$payload = Join-Path $build 'payload'
New-Item -ItemType Directory -Path $downloads,$front,$back,$payload,(Join-Path $back 'prisma') -Force | Out-Null

foreach ($file in 'package.json','components.json','next-env.d.ts','postcss.config.mjs','tsconfig.json') {
    Copy-Item -LiteralPath (Join-Path $frontSource $file) -Destination $front
}
foreach ($folder in 'src','public') {
    Copy-Item -LiteralPath (Join-Path $frontSource $folder) -Destination $front -Recurse
}
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'next.desktop.config.js') -Destination (Join-Path $front 'next.config.js')
New-Item -ItemType Junction -Path (Join-Path $front 'node_modules') -Target (Join-Path $frontSource 'node_modules') | Out-Null
Invoke-Step $Python @((Join-Path $PSScriptRoot 'tools/stage_next_patch.py'), $build, '16.4.6')
$links = Get-Content -LiteralPath (Join-Path $build 'frontend-patched-links.json') -Raw |
    ConvertFrom-Json
foreach ($link in $links.PSObject.Properties) {
    if (-not (Test-Path -LiteralPath $link.Name)) {
        New-Item -ItemType Directory -Path (Split-Path -Parent $link.Name) -Force | Out-Null
        New-Item -ItemType Junction -Path $link.Name -Target $link.Value | Out-Null
    }
}

$env:NEXT_TELEMETRY_DISABLED = '1'
Push-Location -LiteralPath (Join-Path $build 'frontend-patched')
try { Invoke-Step $node @('node_modules/next/dist/bin/next', 'build', '--webpack') }
finally { Pop-Location }

Push-Location -LiteralPath $repository
try {
    Invoke-Step 'npm.cmd' @('run','prisma:generate','-w','backend')
    Invoke-Step 'npm.cmd' @('run','backend:build')
    Invoke-Step $node @('scripts/init-ge8.cjs',(Join-Path $back 'prisma/baseline.db'))
} finally { Pop-Location }
Copy-Item -LiteralPath (Join-Path $backSource 'dist'),(Join-Path $backSource 'package.json') -Destination $back -Recurse
New-Item -ItemType Junction -Path (Join-Path $back 'node_modules') -Target (Join-Path $repository 'node_modules') | Out-Null

$archiveName = 'electron-v45.5.0-win32-x64.zip'
$expected = '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd'
if ($ElectronArchive) {
    $archive = (Resolve-Path -LiteralPath $ElectronArchive).Path
} else {
    $archive = Join-Path $downloads $archiveName
    $uri = "https://github.com/electron/electron/releases/download/v45.5.0/$archiveName"
    Invoke-Step $Python @('-c', 'from urllib.request import urlretrieve; import sys; urlretrieve(sys.argv[1], sys.argv[2])', $uri, $archive)
}
if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -ne $expected) {
    throw 'Electron archive SHA-256 mismatch.'
}
Invoke-Step 'tar.exe' @('-xf',$archive,'-C',$payload)
Rename-Item -LiteralPath (Join-Path $payload 'electron.exe') -NewName 'MACST-Desktop.exe'
$packager = Join-Path $PSScriptRoot 'tools/prepare_payload.py'
Invoke-Step $Python @($packager,$build,'stage','--frontend','frontend-patched')
Invoke-Step $node @((Join-Path $PSScriptRoot 'tools/verify_api.cjs'),$payload,
    (Join-Path $work 'test-data'),(Join-Path $work 'test-result.json'),
    (Join-Path $payload 'resources/product/report-example.json'))
if ($StageOnly) { return }

Invoke-Step $Python @($packager,$build,'zip')
$output = Join-Path $work 'MACST_Windows_x64.exe'
$launcher = Join-Path $PSScriptRoot 'launcher'
Invoke-Step $compiler @(
    '/nologo','/target:winexe','/platform:x64','/optimize+','/codepage:65001',
    "/out:$output","/win32icon:$build/macst.ico","/win32manifest:$launcher/Launcher.manifest",
    "/resource:$build/payload.zip,MACST.Payload",
    '/reference:System.Windows.Forms.dll','/reference:System.Drawing.dll',
    '/reference:System.IO.Compression.dll',
    (Join-Path $launcher 'Launcher.cs'),(Join-Path $build 'PayloadInfo.cs')
)
Get-FileHash -LiteralPath $output -Algorithm SHA256
