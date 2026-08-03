# The Digital Confessional Booth - PowerShell Web Server
# Serves the static frontend and implements the ephemeral API endpoints.

$port = 8080
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$port/")

try {
    $listener.Start()
    Write-Host "Server started at http://localhost:$port/"
    Write-Host "Press Ctrl+C in your terminal to stop the server."
} catch {
    Write-Error "Failed to start listener: $_"
    exit 1
}

$dbPath = Join-Path $PSScriptRoot "confessions.json"
$publicDir = Join-Path $PSScriptRoot "public"

# Track client rate limits in memory
$rateLimit = @{}

# Helper to read confessions
function Get-Confessions {
    $list = @()
    if (Test-Path $dbPath) {
        $content = Get-Content -Raw $dbPath -ErrorAction SilentlyContinue
        if ($content) {
            $parsed = $content | ConvertFrom-Json
            if ($parsed) {
                if ($parsed -is [System.Array]) { $list += $parsed }
                else { $list += $parsed }
            }
        }
    }
    
    # Auto-seed check to prevent empty void deadlock (always keep at least 5 confessions)
    if ($list.Count -lt 3) {
        $seeds = @(
            "I haven't spoken to my sister in four years. I don't even remember the argument, but pride keeps me silent.",
            "I pretend to be happy at my job, but every night I sit in my car for twenty minutes trying to summon the energy to walk inside my house.",
            "I deleted all my social media accounts and told everyone it was a digital detox. The truth is, looking at everyone else's happy lives made me feel like an invisible ghost.",
            "I steal small things from corporate stores. Not because I need them, but because for a split second, it makes me feel like I have control over something.",
            "I still check my ex's public playlist to see if they are listening to the songs we used to share.",
            "Everyone thinks I am the strong one in the family. I cry in the shower so nobody hears me.",
            "I lied about my college degree to get my current job. It's been five years, and I live in constant fear of being exposed.",
            "I let someone else take the blame for a mistake I made at work. They were fired, and I got promoted.",
            "I sometimes take a longer route home just to spend more time alone in the quiet.",
            "I am terrified that one day people will see me for who I really am and walk away.",
            "I haven't told anyone that I lost my savings on bad investments. They still think I have a bright future.",
            "I keep a box of letters from someone I promised to forget.",
            "I am secretly relieved that my old friend group stopped inviting me out.",
            "I bought a ticket to a city I've never been to, just to walk around where nobody knows my name.",
            "Sometimes I turn off all the lights in my house and just listen to the wind outside."
        )
        while ($list.Count -lt 5) {
            $randomSeed = Get-Random $seeds
            $newId = "seed-gen-" + [System.Guid]::NewGuid().ToString().Substring(0, 8)
            $list += @{ id = $newId; text = $randomSeed }
        }
        Save-Confessions $list
    }
    return $list
}

# Helper to save confessions
function Save-Confessions($list) {
    $json = $list | ConvertTo-Json -Depth 5
    Set-Content -Path $dbPath -Value $json -Encoding Utf8
}

# Helper to send JSON responses
function Send-Json($response, $data, $statusCode = 200) {
    $jsonString = $data | ConvertTo-Json -Depth 5 -Compress
    $buffer = [System.Text.Encoding]::UTF8.GetBytes($jsonString)
    $response.StatusCode = $statusCode
    $response.ContentType = "application/json"
    $response.Headers.Add("Access-Control-Allow-Origin", "*")
    $response.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
    $response.Headers.Add("Access-Control-Allow-Headers", "Content-Type")
    $response.ContentLength64 = $buffer.Length
    $response.OutputStream.Write($buffer, 0, $buffer.Length)
    $response.OutputStream.Close()
}

# Helper to send static files
function Send-File($response, $filePath) {
    if (Test-Path $filePath) {
        $extension = [System.IO.Path]::GetExtension($filePath).ToLower()
        $contentType = switch ($extension) {
            ".html" { "text/html" }
            ".css"  { "text/css" }
            ".js"   { "application/javascript" }
            ".json" { "application/json" }
            ".png"  { "image/png" }
            ".jpg"  { "image/jpeg" }
            default { "application/octet-stream" }
        }

        try {
            $bytes = [System.IO.File]::ReadAllBytes($filePath)
            $response.StatusCode = 200
            $response.ContentType = $contentType
            $response.Headers.Add("Access-Control-Allow-Origin", "*")
            $response.ContentLength64 = $bytes.Length
            $response.OutputStream.Write($bytes, 0, $bytes.Length)
        } catch {
            Write-Host "Error serving file $($filePath) - $_"
            $response.StatusCode = 500
        }
    } else {
        $response.StatusCode = 404
    }
    $response.OutputStream.Close()
}

# Handle incoming requests loop
while ($listener.IsListening) {
    try {
        $context = $listener.GetContext()
        $request = $context.Request
        $response = $context.Response
        $rawUrl = $request.Url.LocalPath

        Write-Host "$($request.HttpMethod) $rawUrl"

        # Handle Preflight OPTIONS
        if ($request.HttpMethod -eq "OPTIONS") {
            $response.StatusCode = 200
            $response.Headers.Add("Access-Control-Allow-Origin", "*")
            $response.Headers.Add("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            $response.Headers.Add("Access-Control-Allow-Headers", "Content-Type")
            $response.OutputStream.Close()
            continue
        }

        # Parse request body if any
        $bodyText = ""
        if ($request.HasEntityBody) {
            $bodyStream = $request.InputStream
            $encoding = $request.ContentEncoding
            if ($null -eq $encoding) { $encoding = [System.Text.Encoding]::UTF8 }
            $reader = New-Object System.IO.StreamReader($bodyStream, $encoding)
            $bodyText = $reader.ReadToEnd()
            $reader.Close()
            $bodyStream.Close()
        }

        # API Endpoints
        if ($rawUrl -eq "/api/confessions/next" -and $request.HttpMethod -eq "GET") {
            $confessions = Get-Confessions
            if ($confessions.Count -eq 0 -or $null -eq $confessions) {
                Send-Json $response @{ error = "The void is currently empty. Silence reigns." } 404
            } else {
                # Pick a random index
                if ($confessions -is [System.Array]) {
                    $index = Get-Random -Minimum 0 -Maximum $confessions.Count
                    $selected = $confessions[$index]
                } else {
                    $selected = $confessions
                }
                Send-Json $response $selected
            }
        }
        elseif ($rawUrl -eq "/api/confessions/read" -and $request.HttpMethod -eq "POST") {
            $reqObj = $bodyText | ConvertFrom-Json -ErrorAction SilentlyContinue
            if ($null -eq $reqObj -or $null -eq $reqObj.id) {
                Send-Json $response @{ error = "Missing confession ID" } 400
            } else {
                $confessions = Get-Confessions
                $remaining = @()
                $deleted = $false
                if ($confessions -is [System.Array]) {
                    foreach ($c in $confessions) {
                        if ($c.id -ne $reqObj.id) {
                            $remaining += $c
                        } else {
                            $deleted = $true
                        }
                    }
                } else {
                    if ($confessions.id -eq $reqObj.id) {
                        $deleted = $true
                    } else {
                        $remaining += $confessions
                    }
                }

                if ($deleted) {
                    Save-Confessions $remaining
                    Send-Json $response @{ success = $true; message = "Permanently purged from existence." }
                } else {
                    Send-Json $response @{ error = "Confession not found or already consumed." } 404
                }
            }
        }
        elseif ($rawUrl -eq "/api/confessions/write" -and $request.HttpMethod -eq "POST") {
            $reqObj = $bodyText | ConvertFrom-Json -ErrorAction SilentlyContinue
            if ($null -eq $reqObj -or [string]::IsNullOrWhiteSpace($reqObj.text)) {
                Send-Json $response @{ error = "A whisper cannot be empty." } 400
            } else {
                # Simple IP Rate Limiter (Max 1 write per 5 minutes per IP)
                $clientIp = $request.RemoteEndPoint.Address.ToString()
                if ($rateLimit.ContainsKey($clientIp)) {
                    $lastTime = $rateLimit[$clientIp]
                    if (((Get-Date) - $lastTime).TotalSeconds -lt 300) {
                        Send-Json $response @{ error = "The void is saturated. Whisper again in a few minutes." } 429
                        continue
                    }
                }
                $rateLimit[$clientIp] = Get-Date

                # Enforce backend length limit and HTML tag sanitization
                $cleanText = $reqObj.text.Trim()
                if ($cleanText.Length -gt 280) {
                    $cleanText = $cleanText.Substring(0, 280)
                }
                $cleanText = $cleanText -replace '<[^>]*>', ''

                $confessions = Get-Confessions
                $newConfession = @{
                    id = [System.Guid]::NewGuid().ToString()
                    text = $cleanText
                }

                $list = @()
                if ($confessions) {
                    if ($confessions -is [System.Array]) {
                        $list += $confessions
                    } else {
                        $list += $confessions
                    }
                }
                $list += $newConfession
                Save-Confessions $list
                Send-Json $response @{ success = $true; id = $newConfession.id }
            }
        }
        # Serve Static Files
        else {
            # Default to index.html
            $targetPath = $rawUrl
            if ($targetPath -eq "/") {
                $targetPath = "/index.html"
            }
            # Clean up the path
            $filePath = Join-Path $publicDir $targetPath.Replace("/", "\")
            if (Test-Path $filePath) {
                Send-File $response $filePath
            } else {
                # Fallback to index.html for client-side routing if requested path doesn't exist
                $indexFallback = Join-Path $publicDir "index.html"
                if (Test-Path $indexFallback) {
                    Send-File $response $indexFallback
                } else {
                    $response.StatusCode = 404
                    $response.OutputStream.Close()
                }
            }
        }
    } catch {
        Write-Host "Error processing request: $_"
    }
}
