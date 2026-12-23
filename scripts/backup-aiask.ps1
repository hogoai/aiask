# Backs up AIASK tables, account records and stored files to this computer. Read-only.
# Works with Windows PowerShell 5.1 and needs no other software. See docs/data-safety.md.
param(
  [switch]$Setup,
  [ValidateSet('production', 'test')][string]$Project = 'production',
  [string]$Root = (Join-Path $env:USERPROFILE 'AIASK-Backup'),
  [int]$Keep = 8,
  [string]$BaseUrl
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Net.Http
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

$projects = @{ production = 'qvnmhmpebxltwegqmtpw'; test = 'axpymxchbzpjbkxxwapn' }
$expectedTables = 'ai_conversation_messages', 'ai_conversations', 'calendar_events', 'documents', 'generated_files', 'ideas',
  'proactive_workspace_state', 'tasks', 'workspace_import_batches', 'workspace_import_items', 'workspace_members', 'workspaces'
$pageSize = 200
$utf8 = New-Object Text.UTF8Encoding $false
$keyFile = Join-Path $Root "key-$Project.txt"
$isLocalTest = $BaseUrl -match '^http://127\.0\.0\.1:\d+$'
if ($BaseUrl -and -not $isLocalTest) { throw 'BaseUrl is only for local tests.' }
if (-not $BaseUrl) { $BaseUrl = "https://$($projects[$Project]).supabase.co" }

function ConvertTo-PlainText([Security.SecureString]$Value) {
  (New-Object Net.NetworkCredential('', $Value)).Password
}

# Get-FileHash can be missing when this is started from PowerShell 7 tools.
function Get-Sha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($Path))).Replace('-', '') } finally { $sha.Dispose() }
}

function New-Client([string]$Key) {
  $client = New-Object Net.Http.HttpClient
  $client.Timeout = [TimeSpan]::FromMinutes(5)
  $client.DefaultRequestHeaders.Add('apikey', $Key)
  # Older service_role keys are tokens and are also expected here. New secret keys are not.
  if ($Key.StartsWith('eyJ')) { $client.DefaultRequestHeaders.Add('Authorization', "Bearer $Key") }
  # Secret keys are refused for browser-like clients.
  $client.DefaultRequestHeaders.UserAgent.ParseAdd('aiask-backup/1.0')
  $client
}

function Invoke-Api([string]$Path, [string]$Body, [hashtable]$Headers = @{}) {
  $method = if ($Body) { [Net.Http.HttpMethod]::Post } else { [Net.Http.HttpMethod]::Get }
  $request = New-Object Net.Http.HttpRequestMessage($method, "$BaseUrl$Path")
  foreach ($name in $Headers.Keys) { [void]$request.Headers.TryAddWithoutValidation($name, $Headers[$name]) }
  if ($Body) { $request.Content = New-Object Net.Http.StringContent($Body, $utf8, 'application/json') }
  $response = $script:client.SendAsync($request).GetAwaiter().GetResult()
  $bytes = $response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult()
  if (-not $response.IsSuccessStatusCode) { throw "Request failed ($([int]$response.StatusCode)): $($Path.Split('?')[0])" }
  # PostgREST omits the unit in Content-Range, so the typed header property stays empty.
  $range = $null
  [void]$response.Content.Headers.TryGetValues('Content-Range', [ref]$range)
  @{ Bytes = $bytes; Range = [string]($range | Select-Object -First 1) }
}

function Read-Json([byte[]]$Bytes) { ConvertFrom-Json $utf8.GetString($Bytes) }

function Get-StoredFiles([string]$Bucket, [string]$Prefix) {
  for ($offset = 0; ; $offset += 1000) {
    $body = ConvertTo-Json -Compress @{ prefix = $Prefix; limit = 1000; offset = $offset; sortBy = @{ column = 'name'; order = 'asc' } }
    $items = @(Read-Json (Invoke-Api "/storage/v1/object/list/$Bucket" $body).Bytes | ForEach-Object { $_ })
    foreach ($item in $items) {
      $path = if ($Prefix) { "$Prefix/$($item.name)" } else { $item.name }
      if ($null -eq $item.id) { Get-StoredFiles $Bucket $path }
      else { [pscustomobject]@{ path = $path; size = [long]$item.metadata.size; type = [string]$item.metadata.mimetype } }
    }
    if ($items.Count -lt 1000) { return }
  }
}

function Start-Backup([string]$Key) {
  $script:client = New-Client $Key
  $folder = Join-Path $Root $Project
  $name = (Get-Date).ToString('yyyy-MM-dd_HHmmss')
  $target = Join-Path $folder "$name.partial"
  [void](New-Item -ItemType Directory -Force (Join-Path $target 'tables'), (Join-Path $target 'files'))

  $schema = Read-Json (Invoke-Api '/rest/v1/').Bytes
  $tables = @($schema.definitions.PSObject.Properties.Name | Sort-Object)
  $missing = @($expectedTables | Where-Object { $tables -notcontains $_ })
  if ($missing.Count) { throw "These tables cannot be read: $($missing -join ', ')" }

  $counts = [ordered]@{}
  foreach ($table in $tables) {
    $keys = @($schema.definitions.$table.properties.PSObject.Properties | Where-Object { $_.Value.description -match '<pk/>' } | ForEach-Object { $_.Name })
    if (-not $keys.Count) { throw "Table $table has no primary key." }
    $saved = 0; $total = $null
    for ($page = 0; $null -eq $total -or $saved -lt $total; $page++) {
      $result = Invoke-Api "/rest/v1/${table}?select=*&order=$($keys -join ',')&limit=$pageSize&offset=$saved" -Headers @{ Prefer = 'count=exact' }
      if ($result.Range -notmatch '(?:(\d+)-(\d+)|\*)/(\d+)$') { throw "Table $table returned no row count." }
      $total = [int]$Matches[3]
      if ($total -eq 0) { break }
      if ($null -eq $Matches[1] -or [int]$Matches[1] -ne $saved) { throw "Table $table changed during the backup. Run it again." }
      $saved = [int]$Matches[2] + 1
      [IO.File]::WriteAllBytes((Join-Path $target ('tables\{0}.{1:d4}.json' -f $table, $page)), $result.Bytes)
    }
    $counts[$table] = $saved
  }

  $users = (Invoke-Api '/auth/v1/admin/users?page=1&per_page=1000').Bytes
  $userCount = @((Read-Json $users).users).Count
  if ($userCount -ge 1000) { throw 'There are more accounts than this script supports.' }
  [IO.File]::WriteAllBytes((Join-Path $target 'users.json'), $users)

  $files = @()
  foreach ($bucket in @(Read-Json (Invoke-Api '/storage/v1/bucket').Bytes | ForEach-Object { $_ })) {
    foreach ($file in @(Get-StoredFiles $bucket.id '')) {
      $escaped = ($file.path.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
      $bytes = (Invoke-Api "/storage/v1/object/$($bucket.id)/$escaped").Bytes
      if ($bytes.Length -ne $file.size) { throw "A file in $($bucket.id) was incomplete." }
      $saveAs = '{0:d5}.bin' -f $files.Count
      $savedPath = Join-Path $target "files\$saveAs"
      [IO.File]::WriteAllBytes($savedPath, $bytes)
      $files += [pscustomobject]@{ bucket = $bucket.id; path = $file.path; type = $file.type; size = $file.size; file = $saveAs
        sha256 = Get-Sha256 $savedPath }
    }
  }

  $manifest = [ordered]@{ version = 1; project = $projects[$Project]; createdAt = (Get-Date).ToUniversalTime().ToString('o')
    tables = $counts; users = $userCount; files = $files }
  [IO.File]::WriteAllText((Join-Path $target 'manifest.json'), (ConvertTo-Json $manifest -Depth 5), $utf8)
  Rename-Item -LiteralPath $target -NewName $name

  # Remove only older complete backups made by this script.
  Get-ChildItem -LiteralPath $folder -Directory |
    Where-Object { $_.Name -match '^\d{4}-\d{2}-\d{2}_\d{6}$' -and (Test-Path -LiteralPath (Join-Path $_.FullName 'manifest.json')) } |
    Sort-Object Name -Descending | Select-Object -Skip $Keep | Remove-Item -Recurse -Force -Confirm:$false

  $rows = ($counts.Values | Measure-Object -Sum).Sum
  "OK $name - $($counts.Count) tables, $rows rows, $userCount accounts, $($files.Count) files"
}

[void](New-Item -ItemType Directory -Force $Root)
$status = Join-Path $Root "last-backup-$Project.txt"
try {
  if ($isLocalTest) { $key = 'sb_secret_synthetic' }
  elseif ($Setup) {
    $secure = Read-Host "Paste the Supabase secret key for $Project ($($projects[$Project]))" -AsSecureString
    $key = (ConvertTo-PlainText $secure).Trim()
    if ($key -notmatch '^(sb_secret_|eyJ)') { throw 'This is not a Supabase secret key.' }
  }
  else {
    if (-not (Test-Path -LiteralPath $keyFile)) { throw 'Run this script once with -Setup first.' }
    $key = ConvertTo-PlainText (ConvertTo-SecureString (Get-Content -LiteralPath $keyFile -Raw).Trim())
  }

  $message = Start-Backup $key
  [IO.File]::WriteAllText($status, "$message`r`n", $utf8)
  Write-Output $message

  if ($Setup -and -not $isLocalTest) {
    # Encrypted for this Windows user on this computer.
    ConvertFrom-SecureString (ConvertTo-SecureString $key -AsPlainText -Force) | Set-Content -LiteralPath $keyFile -Encoding ASCII
    if ($Project -eq 'production') {
      $installed = Join-Path $Root 'backup-aiask.ps1'
      if ($PSCommandPath -ne $installed) { Copy-Item -LiteralPath $PSCommandPath -Destination $installed -Force }
      $action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$installed`" -Root `"$Root`""
      $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek Sunday -At '10:00'
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 1)
      [void](Register-ScheduledTask -TaskName 'AIASK weekly backup' -Action $action -Trigger $trigger -Settings $settings -Force)
      Write-Output 'Scheduled: every Sunday at 10:00, or at the next opportunity.'
    }
  }
}
catch {
  $message = "FAILED $((Get-Date).ToString('yyyy-MM-dd HH:mm')) - $($_.Exception.Message)"
  [IO.File]::WriteAllText($status, "$message`r`n", $utf8)
  Write-Output $message
  exit 1
}
