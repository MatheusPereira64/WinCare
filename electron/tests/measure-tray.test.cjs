const test = require("node:test");
const assert = require("node:assert/strict");

const { spawnKind, summarize } = require("../../scripts/measure-tray.cjs");

test("medição da bandeja: médias sem a abertura, CPU por minuto e processos por hora", () => {
  const startedAt = 0;
  const sample = (min, procs) => ({ at: min * 60_000, procs });
  const proc = (pid, type, privateMb, cpuSec) => ({ pid, type, privateMb, cpuSec });
  const samples = [
    // Abertura (fica de fora): janela ainda aberta.
    sample(1, [
      proc(1, "main", 90, 2),
      proc(2, "renderer", 300, 5),
      proc(3, "gpu-process", 120, 1),
    ]),
    sample(2, [
      proc(1, "main", 80, 3),
      proc(2, "renderer", 100, 6),
      proc(3, "gpu-process", 100, 1),
    ]),
    sample(7, [
      proc(1, "main", 82, 4),
      proc(2, "renderer", 104, 6),
      proc(3, "gpu-process", 100, 1),
      proc(9, "child:powershell.exe", 60, 1),
    ]),
    sample(12, [proc(1, "main", 84, 5), proc(3, "gpu-process", 100, 1.5)]),
  ];
  const spawns = [
    { at: 30_000, cmd: 'powershell -File "x.ps1" :: $wu = @(Get-Process -Name TiWorker' }, // abertura
    { at: 5 * 60_000, cmd: 'powershell -File "x.ps1" :: $wu = @(Get-Process -Name TiWorker' },
    { at: 8 * 60_000, cmd: "nvidia-smi --query-gpu=name" },
    {
      at: 9 * 60_000,
      cmd: 'powershell -File "x.ps1" :: $rt = $null ; try { $rt = [bool](Get-MpComputerStatus',
    },
  ];
  const s = summarize({ samples, spawns, startedAt, endedAt: 12 * 60_000 });
  // Janela liberada no minuto 12: o renderer some da média seguinte.
  assert.deepEqual(s.memory.renderer, { avgMb: 68, maxMb: 104, processes: 1 });
  assert.equal(s.memory.main.avgMb, 82);
  assert.equal(s.totalPrivateMb.avg, 250); // (280 + 286 + 184) / 3
  assert.ok(
    !("child:powershell.exe" in s.memory),
    "filhos passageiros não entram na memória do app",
  );
  // CPU: main 3→5, renderer 6→6, gpu 1→1,5 em 10 min.
  assert.equal(s.cpuSecondsPerMinute, 0.25);
  // 3 processos em 10 min de período estável.
  assert.equal(s.spawnsPerHour, 18);
  assert.deepEqual(s.spawnsPerHourByKind, {
    "PowerShell: sensores (temperatura + Windows Update)": 6,
    "nvidia-smi": 6,
    "PowerShell: Defender": 6,
  });
  assert.equal(spawnKind("reg.exe add HKCU\\x"), "reg.exe");
  assert.equal(
    spawnKind('powershell -File "a.ps1" :: $letters = @{} ; try { ; Get-Partition'),
    "PowerShell: discos",
  );
});
