param(
  [string]$VmDirectory = (Join-Path $PSScriptRoot '../../../work/phoenix-vm')
)
$ErrorActionPreference = 'Stop'
$taskVm = [System.IO.Path]::GetFullPath($VmDirectory)
$taskQemu = Join-Path $taskVm 'qemu/qemu-system-x86_64.exe'
foreach ($taskFile in @($taskQemu, (Join-Path $taskVm 'debian.qcow2'), (Join-Path $taskVm 'seed.iso'))) {
  if (-not (Test-Path -LiteralPath $taskFile)) {
    throw 'The prepared Linux VM is missing. Use the Linux setup in local-phoenix/README.md, or pass -VmDirectory for the prepared Windows demo machine.'
  }
}
$taskVmRunning = Get-CimInstance Win32_Process -Filter "Name = 'qemu-system-x86_64.exe'" |
  Where-Object { $_.ExecutablePath -eq $taskQemu -and $_.CommandLine.Replace('\', '/').Contains((Join-Path $taskVm 'debian.qcow2').Replace('\', '/')) }
if (-not $taskVmRunning) {
  $taskArguments = @('-machine', 'q35', '-accel', 'whpx', '-smp', '2', '-m', '2048',
    '-drive', ('"file=' + (Join-Path $taskVm 'debian.qcow2') + ',format=qcow2,if=virtio"'),
    '-drive', ('"file=' + (Join-Path $taskVm 'seed.iso') + ',format=raw,if=virtio,readonly=on"'),
    '-netdev', 'user,id=net0,hostfwd=tcp:127.0.0.1:2222-:22,hostfwd=tcp:127.0.0.1:4320-:4320',
    '-device', 'virtio-net-pci,netdev=net0', '-display', 'none',
    '-serial', ('"file:' + (Join-Path $taskVm 'serial.log') + '"'), '-monitor', 'none', '-no-reboot')
  $taskProcess = Start-Process -FilePath $taskQemu -ArgumentList $taskArguments -WorkingDirectory (Split-Path $taskQemu) -WindowStyle Hidden -PassThru `
    -RedirectStandardError (Join-Path $taskVm 'vm-error.log') -RedirectStandardOutput (Join-Path $taskVm 'vm-output.log')
  $taskProcess.Id | Set-Content -LiteralPath (Join-Path $taskVm 'qemu.pid')
}
$taskDeadline = [DateTime]::UtcNow.AddMinutes(4)
do {
  try {
    $taskStatus = Invoke-RestMethod 'http://127.0.0.1:4320/status' -TimeoutSec 4
    if ($taskStatus.ready -and $taskStatus.network -eq 'localnet' -and $taskStatus.runtime -eq 'litesvm') {
      Write-Output 'Phoenix local test ready. Start npm run dev and open http://127.0.0.1:5173/app?environment=local'
      return
    }
    if ($taskStatus.message) { throw $taskStatus.message }
  } catch {
    if ([DateTime]::UtcNow -ge $taskDeadline) { throw 'Local VM did not become ready. Inspect the VM serial log and the guest exitguard-phoenix-local service.' }
  }
  Start-Sleep -Seconds 2
} while ([DateTime]::UtcNow -lt $taskDeadline)
