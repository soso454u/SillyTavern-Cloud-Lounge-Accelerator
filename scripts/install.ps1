[CmdletBinding()]
param(
    [Parameter(Position = 0)]
    [string]$SillyTavernRoot = $env:SILLYTAVERN_ROOT,

    [switch]$LazyCharacters,

    [switch]$KeepAlive,

    [switch]$FastStart,

    [switch]$DisableChatCompression,

    [ValidateNotNullOrEmpty()]
    [string]$WebPush
)

$ErrorActionPreference = 'Stop'
$RepositoryUrl = if ($env:ACCELERATOR_REPOSITORY) { $env:ACCELERATOR_REPOSITORY } else { 'https://github.com/soso454u/SillyTavern-Cloud-Lounge-Accelerator.git' }
$RepositoryBranch = if ($env:ACCELERATOR_BRANCH) { $env:ACCELERATOR_BRANCH } else { 'main' }
$ProjectDirectory = 'cloud-lounge-accelerator'
if ($FastStart) {
    $LazyCharacters = $true
    $KeepAlive = $true
}

function Write-Step([string]$Message) {
    Write-Host "[CloudMoon · 云月 · 加速] $Message" -ForegroundColor Cyan
}

function Test-SillyTavernRoot([string]$Candidate) {
    if (-not (Test-Path -LiteralPath (Join-Path $Candidate 'server.js') -PathType Leaf)) { return $false }
    if (-not (Test-Path -LiteralPath (Join-Path $Candidate 'package.json') -PathType Leaf)) { return $false }
    if (-not (Test-Path -LiteralPath (Join-Path $Candidate 'config.yaml') -PathType Leaf)) { return $false }
    $PackageText = [System.IO.File]::ReadAllText((Join-Path $Candidate 'package.json'))
    return $PackageText -match '"name"\s*:\s*"sillytavern"'
}

function Resolve-SillyTavernRoot {
    if ($SillyTavernRoot) {
        $Resolved = (Resolve-Path -LiteralPath $SillyTavernRoot).Path
        if (-not (Test-SillyTavernRoot $Resolved)) {
            throw "这不是 SillyTavern 根目录：$Resolved`n根目录中应直接存在 server.js、package.json 和 config.yaml。"
        }
        return $Resolved
    }

    $Current = (Get-Location).Path
    if (Test-SillyTavernRoot $Current) { return $Current }

    $Candidates = @(
        'C:\SillyTavern',
        (Join-Path $env:USERPROFILE 'SillyTavern'),
        (Join-Path $env:USERPROFILE 'Desktop\SillyTavern')
    ) | Where-Object { $_ -and (Test-SillyTavernRoot $_) }

    if ($Candidates.Count -eq 1) { return (Resolve-Path -LiteralPath $Candidates[0]).Path }
    throw '无法唯一确定 SillyTavern 根目录。请先 cd 进入根目录，或使用 -SillyTavernRoot 传入路径。'
}

function Invoke-Git([string[]]$Arguments) {
    & git @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "Git 命令执行失败：git $($Arguments -join ' ')"
    }
}

function Install-OrUpdateRepository([string]$Destination, [string]$Label) {
    if ((Test-Path -LiteralPath $Destination) -and -not (Test-Path -LiteralPath (Join-Path $Destination '.git') -PathType Container)) {
        throw "$Label 目录已存在，但不是 Git 仓库：$Destination`n为避免覆盖你的文件，安装器已停止。请手动备份或重命名该目录后重试。"
    }

    if (Test-Path -LiteralPath (Join-Path $Destination '.git') -PathType Container) {
        Write-Step "更新$Label：$Destination"
        Invoke-Git @('-C', $Destination, 'pull', '--ff-only', 'origin', $RepositoryBranch)
    }
    else {
        Write-Step "安装$Label：$Destination"
        $Parent = Split-Path -Parent $Destination
        New-Item -ItemType Directory -Path $Parent -Force | Out-Null
        Invoke-Git @('clone', '--depth', '1', '--branch', $RepositoryBranch, $RepositoryUrl, $Destination)
    }
}

function Set-Configuration([string]$ConfigPath) {
    $Arguments = @((Join-Path $ServerPluginDirectory 'scripts\configure.mjs'), '--config', $ConfigPath)
    if ($KeepAlive) { $Arguments += '--keep-alive' }
    if ($LazyCharacters) { $Arguments += '--lazy-characters' }
    if ($DisableChatCompression) { $Arguments += '--no-chat-compression' }
    & node @Arguments
    if ($LASTEXITCODE -ne 0) { throw 'config.yaml 安全更新失败' }
}

if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    throw '缺少 Git。请先安装 Git for Windows，然后重新打开 PowerShell。'
}
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw '缺少 Node.js。请先完成 SillyTavern 的 Node.js 安装。'
}

$Root = Resolve-SillyTavernRoot
$ServerPluginDirectory = Join-Path $Root "plugins\$ProjectDirectory"
$UiExtensionDirectory = Join-Path $Root "public\scripts\extensions\third-party\$ProjectDirectory"

Write-Step "SillyTavern 根目录：$Root"
if ($LazyCharacters) {
    Write-Step '注意：角色卡懒加载可能不兼容部分旧扩展，高级模糊搜索将只按角色名搜索'
}
Install-OrUpdateRepository $ServerPluginDirectory '服务端插件'
Install-OrUpdateRepository $UiExtensionDirectory '全局 UI 扩展'
if ($WebPush) {
    Write-Step '正在校验酒馆 1.19.1 和账户配置，准备安装后台推送'
    $PushSetup = Join-Path $ServerPluginDirectory 'scripts\setup-web-push.mjs'
    & node $PushSetup --check $WebPush
    if ($LASTEXITCODE -ne 0) { throw '后台推送安装条件不满足' }
    & npm.cmd ci --prefix $ServerPluginDirectory --omit=dev --ignore-scripts --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw '后台推送依赖安装失败' }
    & node $PushSetup --install $WebPush
    if ($LASTEXITCODE -ne 0) { throw '后台推送安装失败' }
}
Set-Configuration (Join-Path $Root 'config.yaml')

if (-not (Test-Path -LiteralPath (Join-Path $ServerPluginDirectory 'server\index.js') -PathType Leaf)) {
    throw '服务端插件验证失败'
}
if (-not (Test-Path -LiteralPath (Join-Path $UiExtensionDirectory 'manifest.json') -PathType Leaf)) {
    throw 'UI 扩展验证失败'
}

Write-Host ''
Write-Host '============================================================' -ForegroundColor Green
Write-Host 'CloudMoon · 云月 · 加速已安装/更新完成。' -ForegroundColor Green
Write-Host "`n已安装：`n  1. 服务端插件：$ServerPluginDirectory`n  2. 全局 UI 扩展：$UiExtensionDirectory"
Write-Host "`n多用户提示：全局 UI 扩展需使用酒馆管理员账号更新；普通账号只能更新自己的个人扩展。"
Write-Host "`n请继续完成："
Write-Host '  1. 重启 SillyTavern。'
Write-Host '  2. 用 HTTPS 域名，或在同机上用 localhost/127.0.0.1 访问。'
Write-Host '  3. 打开“扩展设置 → CloudMoon · 云月 · 加速”，确认显示“已启用”。'
Write-Host '============================================================' -ForegroundColor Green
