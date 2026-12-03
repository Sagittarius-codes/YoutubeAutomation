param(
  [Parameter(Mandatory = $true)][string]$TextFile,
  [Parameter(Mandatory = $true)][string]$Out,
  [string]$Voice = "",
  [int]$Rate = 0
)

Add-Type -AssemblyName System.Speech

$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
# Rate is -10..10. 0 is the natural pace; our scripts read slightly slower.
$synth.Rate = [Math]::Max(-10, [Math]::Min(10, $Rate))

if ($Voice -ne "") {
  $match = $synth.GetInstalledVoices() | Where-Object { $_.VoiceInfo.Name -like "*$Voice*" } | Select-Object -First 1
  if ($match) { $synth.SelectVoice($match.VoiceInfo.Name) }
  else { Write-Error "voice '$Voice' not installed. Installed: $($synth.GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name } -join ', ')" }
}

# 44.1 kHz 16-bit mono PCM, the format ffmpeg is happiest with.
$fmt = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(
  44100,
  [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,
  [System.Speech.AudioFormat.AudioChannel]::Mono
)

$text = Get-Content -Raw -Encoding UTF8 -Path $TextFile
if ([string]::IsNullOrWhiteSpace($text)) { Write-Error "empty text"; exit 1 }

$synth.SetOutputToWaveFile($Out, $fmt)
$synth.Speak($text)
$synth.SetOutputToNull()
$synth.Dispose()
