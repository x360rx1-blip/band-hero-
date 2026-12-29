# ============================================================================
# band hero — tools/serve.ps1
# Last-resort static server for Windows machines without Python or Node.
# Windows PowerShell 5+ already ships with .NET's HttpListener, so this needs
# no installs. Started automatically by start-windows.bat.
# ============================================================================

$ErrorActionPreference = 'Stop'
$port = 8080
$url = "http://127.0.0.1:$port/"

$toolsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = (Resolve-Path (Split-Path -Parent $toolsDir)).Path.TrimEnd('\')

$types = @{
  '.html' = 'text/html; charset=utf-8'
  '.js'   = 'text/javascript; charset=utf-8'
  '.css'  = 'text/css; charset=utf-8'
  '.json' = 'application/json; charset=utf-8'
  '.svg'  = 'image/svg+xml'
  '.png'  = 'image/png'
  '.jpg'  = 'image/jpeg'
  '.jpeg' = 'image/jpeg'
  '.gif'  = 'image/gif'
  '.ico'  = 'image/x-icon'
  '.mp3'  = 'audio/mpeg'
  '.ogg'  = 'audio/ogg'
  '.wav'  = 'audio/wav'
  '.woff' = 'font/woff'
  '.woff2' = 'font/woff2'
  '.ttf'  = 'font/ttf'
  '.otf'  = 'font/otf'
  '.txt'  = 'text/plain; charset=utf-8'
  '.md'   = 'text/plain; charset=utf-8'
}

if (-not (Test-Path -LiteralPath (Join-Path $root 'index.html') -PathType Leaf)) {
  Write-Host ''
  Write-Host 'index.html is not in this folder:' $root
  Write-Host 'Extract the whole repository ZIP and start the server from the game folder.'
  Write-Host ''
  exit 1
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add($url)
$listener.Start()

Write-Host ''
Write-Host 'BAND HERO is running at' $url
Write-Host 'Keep this window open while you play. Press Ctrl+C to stop.'
Write-Host ''
Start-Process $url

try {
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $response = $context.Response
    try {
      $relative = [System.Uri]::UnescapeDataString($context.Request.Url.AbsolutePath).TrimStart('/')
      if ([string]::IsNullOrEmpty($relative)) { $relative = 'index.html' }
      $full = [System.IO.Path]::GetFullPath((Join-Path $root ($relative -replace '/', '\')))
      if (-not $full.StartsWith($root + '\', [System.StringComparison]::OrdinalIgnoreCase) -or
          -not (Test-Path -LiteralPath $full -PathType Leaf)) {
        $response.StatusCode = 404
        $body = [System.Text.Encoding]::UTF8.GetBytes('Not found')
        $response.ContentType = 'text/plain; charset=utf-8'
      } else {
        $body = [System.IO.File]::ReadAllBytes($full)
        $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
        if ($types.ContainsKey($ext)) { $response.ContentType = $types[$ext] }
        else { $response.ContentType = 'application/octet-stream' }
        $response.StatusCode = 200
      }
      $response.ContentLength64 = $body.Length
      if ($context.Request.HttpMethod -ne 'HEAD') {
        $response.OutputStream.Write($body, 0, $body.Length)
      }
    } catch {
      try { $response.StatusCode = 500 } catch { }
    } finally {
      try { $response.OutputStream.Close() } catch { }
    }
  }
} finally {
  $listener.Stop()
  $listener.Close()
}
