
$ErrorActionPreference = "Stop"

# Read the setup key from the local .env file without displaying it.
$envLines = Get-Content ".\.env"
$keyLine = $envLines | Where-Object {
    $_ -match '^\s*OWNER_SETUP_KEY\s*=\s*(.+?)\s*$'
} | Select-Object -First 1

if (-not $keyLine) {
    throw "OWNER_SETUP_KEY is missing from .env."
}

$setupKey = $keyLine -replace '^\s*OWNER_SETUP_KEY\s*=\s*', ''
$setupKey = $setupKey.Trim().Trim('"').Trim("'")

if ([string]::IsNullOrWhiteSpace($setupKey)) {
    throw "OWNER_SETUP_KEY is empty."
}

$companyCode = "OMERA"
$fullName = Read-Host "Enter the owner's full name"
$email = (Read-Host "Enter the owner's email address").Trim().ToLowerInvariant()

$securePassword = Read-Host "Create a strong password (12-128 characters)" -AsSecureString
$passwordPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)

try {
    $password = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPointer)

    if ($password.Length -lt 12 -or $password.Length -gt 128) {
        throw "Password must contain between 12 and 128 characters."
    }

    $body = @{
        company_code = $companyCode
        full_name    = $fullName
        email        = $email
        password     = $password
    } | ConvertTo-Json

    $response = Invoke-RestMethod `
        -Uri "http://localhost:3001/api/auth/setup-owner" `
        -Method Post `
        -Headers @{ "x-owner-setup-key" = $setupKey } `
        -ContentType "application/json" `
        -Body $body

    Write-Host ""
    Write-Host $response.message
    Write-Host "Owner account ID:" $response.user_id
}
catch {
    Write-Host "Owner setup failed."

    if ($_.ErrorDetails.Message) {
        Write-Host "Server response:" $_.ErrorDetails.Message
    }

    if ($_.Exception.Response) {
        Write-Host "HTTP status:" ([int]$_.Exception.Response.StatusCode)
    }

    if (-not $_.ErrorDetails.Message -and -not $_.Exception.Response) {
        Write-Host "Local error:" $_.Exception.Message
    }
}
finally {
    if ($passwordPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPointer)
    }

    Remove-Variable password, body, setupKey -ErrorAction SilentlyContinue
}
