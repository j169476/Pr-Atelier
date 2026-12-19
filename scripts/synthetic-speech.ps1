param([string]$First, [string]$Second, [string]$LineOne, [string]$LineTwo)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
$speaker = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $speaker.SelectVoice('Microsoft Huihui Desktop')
    $speaker.SetOutputToWaveFile($First)
    $speaker.Speak($LineOne)
    $speaker.SetOutputToWaveFile($Second)
    $speaker.Speak($LineTwo)
} finally {
    $speaker.Dispose()
}
