param(
  [string]$WorkerBase = "http://localhost:8080",
  [string]$MlApiBase = "http://localhost:8000"
)

$ErrorActionPreference = "Stop"

Write-Host "Checking service health..."
$workerHealth = Invoke-RestMethod -Method Get -Uri "$WorkerBase/health"
$workerStatus = Invoke-RestMethod -Method Get -Uri "$WorkerBase/status"
$mlHealth = Invoke-RestMethod -Method Get -Uri "$MlApiBase/health"

Write-Host "Worker health: $($workerHealth.status)"
Write-Host "Worker status: $($workerStatus.status), Postgres=$($workerStatus.dependencies.postgres), ML API=$($workerStatus.dependencies.mlApi)"
Write-Host "ML API health: $($mlHealth.status)"

Write-Host "Logging in as demo reviewer..."
$loginBody = @{ email = "reviewer@demo.local"; password = "reviewer123" } | ConvertTo-Json
$login = Invoke-RestMethod -Method Post -Uri "$WorkerBase/auth/login" -ContentType "application/json" -Body $loginBody
$accessToken = $login.accessToken

$headers = @{ Authorization = "Bearer $accessToken" }

Write-Host "Submitting sample async text job..."
$jobBody = @{ content = "Invoice from Stellar Supplies. Total Amount: 21500. Due Date: 2025-01-22" } | ConvertTo-Json
$job = Invoke-RestMethod -Method Post -Uri "$WorkerBase/jobs/process" -Headers $headers -ContentType "application/json" -Body $jobBody
$jobId = $job.jobId
Write-Host "Job ID: $jobId"

for ($attempt = 1; $attempt -le 15; $attempt++) {
  Start-Sleep -Seconds 1
  $jobStatus = Invoke-RestMethod -Method Get -Uri "$WorkerBase/jobs/$jobId" -Headers $headers
  Write-Host "Poll #$attempt => $($jobStatus.status)"

  if ($jobStatus.status -eq "completed" -or $jobStatus.status -eq "failed") {
    $jobStatus | ConvertTo-Json -Depth 10
    break
  }
}

Write-Host "Recent analytics snapshot..."
$analytics = Invoke-RestMethod -Method Get -Uri "$WorkerBase/analytics" -Headers $headers
$analytics | ConvertTo-Json -Depth 10

Write-Host "Demo run finished."
