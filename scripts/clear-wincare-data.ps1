# Limpa os dados locais da interface do WinCare (preferências salvas pela página).
$paths = @(
  "$env:LOCALAPPDATA\com.wincare.desktop\EBWebView\Default\Local Storage",
  "$env:APPDATA\WinCare\Local Storage",
  "$env:APPDATA\tanstack_start_ts\Local Storage"
)

foreach ($path in $paths) {
  if (Test-Path $path) {
    Remove-Item -Recurse -Force $path
    Write-Host "Removido: $path"
  }
}

Write-Host "Concluido. Reinicie o WinCare com: npm run wincare:dev"
