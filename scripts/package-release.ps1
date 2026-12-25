# Run from a clean local commit. Do not package the working directory or its runtime data.
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $dirty = git status --porcelain --untracked-files=all
    if ($LASTEXITCODE -ne 0 -or $dirty) { throw 'Commit all intended files before packaging.' }
    $revision = git rev-parse --verify HEAD
    if ($LASTEXITCODE -ne 0) { throw 'No release commit.' }
    $name = 'KosmoYonder-deploy-' + (Get-Date -Format 'yyyyMMdd') + '-' + $revision.Substring(0,10) + '.zip'
    $directory = [IO.Directory]::CreateDirectory((Join-Path (Get-Location).Path 'release'))
    $file = Join-Path $directory.FullName $name
    if ([IO.File]::Exists($file) -or [IO.File]::Exists("$file.sha256")) { throw 'Release already exists.' }
    $stage = Join-Path $directory.FullName ([guid]::NewGuid().ToString() + '.partial')
    git -c core.autocrlf=false -c core.eol=lf archive --format=zip --output=$stage $revision
    if ($LASTEXITCODE -ne 0) { throw 'Git archive failed.' }
    $archive = [IO.Compression.ZipFile]::OpenRead($stage)
    try {
        $entries = @($archive.Entries | Where-Object { $_.Name })
        $expected = @(git ls-tree -r --name-only $revision)
        if ($LASTEXITCODE -ne 0 -or $entries.Count -ne $expected.Count) { throw 'Archive file count mismatch.' }
        foreach ($entry in $entries) {
            if ($entry.FullName -match '(^|/)(\.git|\.deployment|node_modules|release)/|^data/(?!\.gitkeep$)|(^|/)\.env(?!\.example$)|\.(sqlite|pem|key)$|(^|/)(admin|credentials)\.json$') {
                throw "Private data in archive: $($entry.FullName)"
            }
            $path = Join-Path (Get-Location).Path $entry.FullName
            if (-not [IO.File]::Exists($path)) { throw "Unexpected path: $($entry.FullName)" }
            $stream = $entry.Open()
            try { $null = $stream.CopyTo([IO.Stream]::Null) } finally { $stream.Dispose() }
        }
        $required = @('server.mjs','package.json','package-lock.json','Dockerfile','deploy.sh','deploy/compose.yaml',
                      'deploy/Caddyfile','scripts/deploy-state.mjs','scripts/restore-backup.mjs','public/admin.html','lib/sphere-client.js','public/panorama-levels.js','public/panorama-hotspots.js')
        $required += @(git ls-files -- 'public/admin*' 'lib/*.mjs')
        foreach ($asset in $required) {
            if (-not $archive.GetEntry($asset).Length) { throw "Missing deployment file: $asset" }
        }
    } finally { $archive.Dispose() }
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $stage).Hash.ToLowerInvariant()
    [IO.File]::Move($stage,$file)
    [IO.File]::WriteAllText("$file.sha256","$hash  $name" + [char]10,[Text.Encoding]::ASCII)
    Write-Output "$file ($($entries.Count) files)"
    Write-Output $hash
} finally { Pop-Location }
