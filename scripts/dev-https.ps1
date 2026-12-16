param([ValidateSet('real', 'local')][string]$Mode = 'real')
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$openssl = Join-Path ${env:ProgramFiles} 'Git\usr\bin\openssl.exe'
if (-not (Test-Path -LiteralPath $openssl)) {
  throw 'Git for Windows OpenSSL is required to create the local certificate.'
}
if ($Mode -eq 'real' -and -not (Test-Path -LiteralPath (Join-Path $root '.env.preview.local'))) {
  throw 'The existing .env.preview.local DEV configuration was not found.'
}
$env:MSYS_NO_PATHCONV = '1'
function Invoke-OpenSsl {
  param([string[]]$Arguments)
  $previousPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    & $openssl @Arguments 2>$null
    if ($LASTEXITCODE -ne 0) { throw 'Unable to create the local HTTPS certificate.' }
  } finally {
    $ErrorActionPreference = $previousPreference
  }
}

function Get-LocalWifiAddress {
  $addresses = @(
    Get-NetAdapter -Physical | Where-Object { $_.Status -eq 'Up' -and $_.MediaType -eq 'Native 802.11' } |
      ForEach-Object {
        Get-NetIPAddress -InterfaceIndex $_.ifIndex -AddressFamily IPv4 -ErrorAction Stop |
          Where-Object { $_.AddressState -eq 'Preferred' -and -not $_.SkipAsSource } |
          ForEach-Object {
            $parts = ([System.Net.IPAddress]::Parse($_.IPAddress)).GetAddressBytes()
            if ($parts[0] -eq 10 -or ($parts[0] -eq 172 -and $parts[1] -ge 16 -and $parts[1] -le 31) -or
                ($parts[0] -eq 192 -and $parts[1] -eq 168)) { $_.IPAddress }
          }
      } | Select-Object -Unique
  )
  if ($addresses.Count -ne 1) {
    throw 'Unable to select one active private Wi-Fi IPv4 address. Check the Wi-Fi connection and try again.'
  }
  return $addresses[0]
}

$address = Get-LocalWifiAddress
$directory = Join-Path $env:LOCALAPPDATA "Hibiki\local-https\$address"
$ca = Join-Path $directory 'local-ca.crt'
$caKey = Join-Path $directory 'local-ca.key'
$certName = if ($Mode -eq 'local') { 'local-server.crt' } else { 'server.crt' }
$keyName = if ($Mode -eq 'local') { 'local-server.key' } else { 'server.key' }
$csrName = if ($Mode -eq 'local') { 'local-server.csr' } else { 'server.csr' }
$cert = Join-Path $directory $certName
$key = Join-Path $directory $keyName
$csr = Join-Path $directory $csrName

if (-not (Test-Path -LiteralPath $directory)) {
  New-Item -ItemType Directory -Path $directory | Out-Null
  $acl = Get-Acl -LiteralPath $directory
  $acl.SetAccessRuleProtection($true, $false)
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
    [System.Security.Principal.WindowsIdentity]::GetCurrent().User, 'FullControl',
    'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.SetAccessRule($rule)
  Set-Acl -LiteralPath $directory -AclObject $acl
}
if ((Test-Path -LiteralPath $ca) -ne (Test-Path -LiteralPath $caKey)) {
  throw "Incomplete certificate authority at $directory. Inspect it before retrying."
}
if (-not (Test-Path -LiteralPath $ca)) {
  if ((Get-ChildItem -LiteralPath $directory -Force | Measure-Object).Count -gt 0) {
    throw "Incomplete certificate setup at $directory. Inspect it before retrying."
  }
  Invoke-OpenSsl -Arguments @('req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-keyout', $caKey,
    '-out', $ca, '-days', '730', '-sha256', '-subj', '/CN=Hibiki Local Development CA',
    '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign')
}
if ((Test-Path -LiteralPath $cert) -ne (Test-Path -LiteralPath $key)) {
  throw "Incomplete server certificate at $directory. Inspect it before retrying."
}
if (-not (Test-Path -LiteralPath $cert)) {
  $subjectAltNames = if ($Mode -eq 'local') { "IP:$address,IP:127.0.0.1" } else { "IP:$address" }
  Invoke-OpenSsl -Arguments @('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', $key,
    '-out', $csr, '-subj', '/CN=Hibiki Local Development', '-addext', "subjectAltName=$subjectAltNames",
    '-addext', 'extendedKeyUsage=serverAuth', '-addext', 'keyUsage=critical,digitalSignature,keyEncipherment')
  Invoke-OpenSsl -Arguments @('x509', '-req', '-in', $csr, '-CA', $ca, '-CAkey', $caKey,
    '-CAcreateserial', '-out', $cert, '-days', '365', '-sha256', '-copy_extensions', 'copy')
}

Write-Host "Public certificate to install and trust on your iPhone: $ca"
Write-Host 'Share only local-ca.crt, never the .key files.'
$env:HIBIKI_LOCAL_ADDRESS = $address
$env:HIBIKI_TLS_KEY = $key
$env:HIBIKI_TLS_CERT = $cert
Push-Location $root
try {
  if ($Mode -eq 'local') { node scripts\dev-local.mjs }
  else { node --env-file=.env.preview.local scripts\dev-https.mjs }
}
finally { Pop-Location }
if ($LASTEXITCODE -ne 0) { throw 'The local HTTPS server stopped with an error.' }
