$ErrorActionPreference = "Stop"

if (Test-Path ".env") {
    Write-Error ".env already exists. Keep it safe and do not overwrite it."
}

$keyBytes = New-Object byte[] 32
$generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
$generator.GetBytes($keyBytes)
$generator.Dispose()
$key = [BitConverter]::ToString($keyBytes).Replace("-", "")
$envPath = Join-Path (Get-Location) ".env"
[System.IO.File]::WriteAllText($envPath, "ARRCADIA_MASTER_KEY=$key`n")
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent()
$acl = Get-Acl $envPath
$acl.SetAccessRuleProtection($true, $false)
$accessRule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity.User, "FullControl", "Allow")
$acl.SetAccessRule($accessRule)
Set-Acl -Path $envPath -AclObject $acl
Write-Host "Created .env with a random encryption key. Keep this file private and back it up securely."
