$content = Get-Content .env
$geminiKey = ""
$ghToken = ""

foreach ($line in $content) {
    if ($line -match "GEMINI_API_KEY\s*=\s*`"?(.*?)`"?$") {
        $geminiKey = $matches[1].Trim('"')
    }
    if ($line -match "GH_TOKEN\s*=\s*`"?(.*?)`"?$") {
        $ghToken = $matches[1].Trim('"')
    }
}

Write-Host "Gemini Key found: $geminiKey"
Write-Host "GH Token found: $ghToken"

if (-not $geminiKey) { throw "Gemini Key not found in .env" }

gcloud run deploy codeguardai `
  --source . `
  --region us-central1 `
  --set-env-vars "GEMINI_API_KEY=$geminiKey,GH_TOKEN=$ghToken" `
  --allow-unauthenticated
