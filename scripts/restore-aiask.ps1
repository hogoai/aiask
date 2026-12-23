# Prepares a backup made by backup-aiask.ps1 for an empty project. See docs/data-safety.md.
# Without -UploadFiles it only writes SQL files on this computer.
param(
  [Parameter(Mandatory = $true)][string]$Backup,
  [ValidateSet('production', 'test')][string]$Project = 'test',
  [string]$Output,
  [switch]$UploadFiles,
  [string]$BaseUrl
)
$ErrorActionPreference = 'Stop'
$projects = @{ production = 'qvnmhmpebxltwegqmtpw'; test = 'axpymxchbzpjbkxxwapn' }
$maxCharacters = 300000
$utf8 = New-Object Text.UTF8Encoding $false
$isLocalTest = $BaseUrl -match '^http://127\.0\.0\.1:\d+$'
if ($BaseUrl -and -not $isLocalTest) { throw 'BaseUrl is only for local tests.' }
if (-not $BaseUrl) { $BaseUrl = "https://$($projects[$Project]).supabase.co" }

# Get-FileHash can be missing when this is started from PowerShell 7 tools.
function Get-Sha256([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($Path))).Replace('-', '') } finally { $sha.Dispose() }
}

$Backup = (Resolve-Path -LiteralPath $Backup).Path
$manifest = ConvertFrom-Json ([IO.File]::ReadAllText((Join-Path $Backup 'manifest.json'), $utf8))
foreach ($file in $manifest.files) {
  if ((Get-Sha256 (Join-Path $Backup "files\$($file.file)")) -ne $file.sha256) { throw "Backup file $($file.file) is damaged." }
}

if ($UploadFiles) {
  if ($Project -eq 'production' -and (Read-Host "Type $($projects.production) to upload files to PRODUCTION") -ne $projects.production) { throw 'Cancelled.' }
  Add-Type -AssemblyName System.Net.Http
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
  $key = if ($isLocalTest) { 'sb_secret_synthetic' } else {
    (New-Object Net.NetworkCredential('', (Read-Host "Paste the Supabase secret key for $Project" -AsSecureString))).Password.Trim()
  }
  $client = New-Object Net.Http.HttpClient
  $client.DefaultRequestHeaders.Add('apikey', $key)
  if ($key.StartsWith('eyJ')) { $client.DefaultRequestHeaders.Add('Authorization', "Bearer $key") }
  $client.DefaultRequestHeaders.UserAgent.ParseAdd('aiask-backup/1.0')
  foreach ($file in $manifest.files) {
    $escaped = ($file.path.Split('/') | ForEach-Object { [Uri]::EscapeDataString($_) }) -join '/'
    $content = New-Object Net.Http.ByteArrayContent(, [IO.File]::ReadAllBytes((Join-Path $Backup "files\$($file.file)")))
    [void]$content.Headers.TryAddWithoutValidation('Content-Type', $file.type)
    $response = $client.PostAsync("$BaseUrl/storage/v1/object/$($file.bucket)/$escaped", $content).GetAwaiter().GetResult()
    if (-not $response.IsSuccessStatusCode) { throw "Upload failed ($([int]$response.StatusCode)) for file $($file.file)." }
  }
  Write-Output "Uploaded $(@($manifest.files).Count) files to $Project."
  return
}

if (-not $Output) { $Output = Join-Path $Backup 'restore-sql' }
if (Test-Path -LiteralPath $Output) { throw "The output folder already exists: $Output" }
[void](New-Item -ItemType Directory $Output)

function Format-Json([string]$Path) {
  $text = [IO.File]::ReadAllText($Path, $utf8)
  if ($text.Contains('$aiask_data$')) { throw 'The data contains the reserved marker $aiask_data$.' }
  '$aiask_data$' + $text + '$aiask_data$::jsonb'
}

$users = Format-Json (Join-Path $Backup 'users.json')
$statements = New-Object Collections.Generic.List[string]
$statements.Add(@"
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, recovery_token, email_change, email_change_token_new)
select '00000000-0000-0000-0000-000000000000', (u->>'id')::uuid, u->>'aud', u->>'role', u->>'email', '', (u->>'email_confirmed_at')::timestamptz,
  coalesce(u->'app_metadata', '{}'), coalesce(u->'user_metadata', '{}'), (u->>'created_at')::timestamptz, (u->>'updated_at')::timestamptz, '', '', '', ''
from jsonb_array_elements($users->'users') u;
insert into auth.identities (id, provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
select (i->>'identity_id')::uuid, i->>'id', (i->>'user_id')::uuid, i->'identity_data', i->>'provider',
  (i->>'last_sign_in_at')::timestamptz, (i->>'created_at')::timestamptz, (i->>'updated_at')::timestamptz
from jsonb_array_elements($users->'users') u, jsonb_array_elements(coalesce(nullif(u->'identities', 'null'), '[]')) i;
"@)
$checks = New-Object Collections.Generic.List[string]
$checks.Add("select 'accounts' as item, $($manifest.users) as expected, (select count(*) from auth.users) as restored")
foreach ($table in $manifest.tables.PSObject.Properties) {
  if ($table.Name -notmatch '^[a-z_][a-z0-9_]*$') { throw 'Unexpected table name.' }
  foreach ($page in @(Get-ChildItem -LiteralPath (Join-Path $Backup 'tables') -Filter "$($table.Name).*.json" | Sort-Object Name)) {
    $statements.Add("insert into public.$($table.Name) select * from jsonb_populate_recordset(null::public.$($table.Name), $(Format-Json $page.FullName));`n")
  }
  $checks.Add("select '$($table.Name)', $($table.Value), (select count(*) from public.$($table.Name))")
}

# Triggers and foreign-key checks are paused inside each transaction, so rows are restored exactly as saved.
$number = 1; $buffer = ''
function Save-Part {
  $sql = "begin;`nset local session_replication_role = replica;`n$script:buffer`ncommit;`n"
  [IO.File]::WriteAllText((Join-Path $Output ('{0:d3}_data.sql' -f $script:number)), $sql, $utf8)
  $script:number++; $script:buffer = ''
}
foreach ($statement in $statements) {
  if ($buffer -and $buffer.Length + $statement.Length -gt $maxCharacters) { Save-Part }
  $buffer += $statement
}
if ($buffer) { Save-Part }
[IO.File]::WriteAllText((Join-Path $Output ('{0:d3}_check.sql' -f $number)), ($checks -join "`nunion all ") + ";`n", $utf8)
Write-Output "Wrote $number SQL files to $Output"
