/** Quick parser check against the documented amd-smi and /proc sample outputs,
 *  plus a real trimmed /metrics dump from the inference host. */
import { readFileSync } from 'node:fs';
import { parseAmdSmiMonitor, parseAmdSmiStatic, counterRates, parsePrometheus, pickServerMetrics } from '../server/monitor.mjs';
import { parseProcStatCpu, cpuLoadPct, parseLinuxDiskCounters, diskRateMbs, pcieGenFromGts, parseCpuInfoCores } from '../server/hardware.mjs';

// From the amd-smi docs: APU layout — the last column is GTT_USAGE with a used/total pair.
const monitorApu = `GPU XCP POWER GPU_T MEM_T GFX_CLK GFX% MEM% ENC% DEC% GTT_USAGE
0 0 49 W 27 °C 29 °C 43 MHz 2 % 0 % N/A 0 % 0.0/376.7 GB
1 0 42 W 29 °C 30 °C 47 MHz 2 % 0 % N/A 0 % 0.0/376.7 GB`;

// Discrete GPUs read VRAM_USAGE; partition rows can be all N/A and split "0.5/ 48.0 GB".
const monitorDiscrete = `GPU XCP POWER GPU_T MEM_T GFX_CLK GFX% MEM% ENC% DEC% VRAM_USAGE
0 0 183 W 49 °C 48 °C 1427 MHz 0 % 0 % N/A 0 % 0.3/192.0 GB
1 1 N/A N/A N/A N/A N/A N/A N/A N/A 0.5/ 48.0 GB`;

const apu = parseAmdSmiMonitor(monitorApu);
const discrete = parseAmdSmiMonitor(monitorDiscrete);
console.log('apu parse:', JSON.stringify(apu[0]));
console.log('discrete parse:', JSON.stringify(discrete));

// From the amd-smi docs: one block per GPU with MARKET_NAME, BDF, power limit, VRAM SIZE.
const staticSample = `CPU: 0
SMU:
FW_VERSION: 85.103.0

GPU: 0
ASIC:
MARKET_NAME: AMD Instinct MI300A
VENDOR_ID: 0x1002
NUM_COMPUTE_UNITS: 228
TARGET_GRAPHICS_VERSION: gfx942
BUS:
BDF: 0000:01:00.0
MAX_PCIE_WIDTH: 16
MAX_PCIE_SPEED: 32 GT/s
LIMIT:
PPT0:
MAX_POWER_LIMIT: 550 W
MIN_POWER_LIMIT: 0 W
VRAM:
TYPE: HBM
VENDOR: UNKNOWN
SIZE: 96432 MB
BIT_WIDTH: 8192
CACHE_INFO:
CACHE_0:
CACHE_SIZE: 32 KB`;

const names = parseAmdSmiStatic(staticSample);
console.log('static parse:', JSON.stringify([...names.entries()]));

// /proc/stat and /proc/diskstats samples.
const procStatBefore = 'cpu  100 0 50 800 50 0 0 0 0 0\ncpu0 50 0 25 400 25 0 0 0 0 0';
const procStatAfter = 'cpu  200 0 60 900 60 0 0 0 0 0\ncpu0 100 0 30 450 30 0 0 0 0 0';
const before = parseProcStatCpu(procStatBefore);
const after = parseProcStatCpu(procStatAfter);
const load = cpuLoadPct(before, after);

const diskstats = ' 259       0 nvme0n1 1234    5   678  9000  234    6   456 10000      0   300      0\n 259       0 nvme0n1p1 1200    5   660  8900  230    6   450  9900      0   300      0';
const counters = parseLinuxDiskCounters(diskstats, ['nvme0n1']);
const rate = diskRateMbs({ read: 0, write: 0 }, counters, 1000);

// /proc/cpuinfo: 8 logical CPUs over 4 physical cores, 1 socket (keys contain spaces —
// the old single-token regex never matched them and the tile showed "? cores").
const cpuinfo = Array.from({ length: 8 }, (_, i) => `processor\t: ${i}
model name\t: AMD EPYC 9004 Series
physical id\t: 0
core id\t\t: ${i % 4}
cpu cores\t: 4
siblings\t: 16`).join('\n');
// A virtualized/ARM-style dump without core ids: cores per package × packages.
const cpuinfoNoIds = `processor\t: 0
cpu cores\t: 2
physical id\t: 0
processor\t: 1
cpu cores\t: 2
physical id\t: 1`;
const cores = parseCpuInfoCores(cpuinfo);
const coresNoIds = parseCpuInfoCores(cpuinfoNoIds);

console.log('cpu load:', load, 'disk counters:', counters, 'rate:', rate, 'gen:', pcieGenFromGts('16.0 GT/s PCIe'));

// vLLM token counters differenced over two snapshots, plus a server restart (counters reset).
const rates = counterRates({ at: 0, prompt: 1000, generation: 500 }, { at: 2000, prompt: 3000, generation: 700 });
const restart = counterRates({ at: 0, prompt: 1000, generation: 500 }, { at: 2000, prompt: 10, generation: 20 });
console.log('token rates:', rates, restart);

// The real host dump: KV cache gauge under the new name, decoy _created/histogram/
// per-position metrics present, spec-decode counters on.
const metricsText = readFileSync(new URL('./fixtures/vllm-metrics-sample.txt', import.meta.url), 'utf8');
const values = parsePrometheus(metricsText);
const picked = pickServerMetrics(values);
console.log('vllm metrics pick:', JSON.stringify(picked));

// Same-named series across engine labels sum up (data-parallel engines aggregate).
const multiEngine = parsePrometheus('vllm:num_requests_running{engine="0"} 3\nvllm:num_requests_running{engine="1"} 4');

const ok =
  apu.length === 2 && apu[0].powerW === 49 && apu[0].tempC === 27 && apu[0].utilizationPct === 2
  && apu[0].vramUsedGb === 0 && Math.abs(apu[0].vramTotalGb - 376.7) < 0.001 && apu[0].name === null
  && discrete.length === 2 && discrete[0].powerW === 183 && discrete[0].tempC === 49 && discrete[0].utilizationPct === 0
  && Math.abs(discrete[0].vramUsedGb - 0.3) < 0.001 && Math.abs(discrete[0].vramTotalGb - 192) < 0.001
  && discrete[1].powerW === null && discrete[1].tempC === null && discrete[1].utilizationPct === null
  && Math.abs(discrete[1].vramUsedGb - 0.5) < 0.001 && Math.abs(discrete[1].vramTotalGb - 48) < 0.001
  && names.get(0).name === 'AMD Instinct MI300A' && names.get(0).powerLimitW === 550
  && names.get(0).bdf === '0000:01:00.0' && Math.abs(names.get(0).vramTotalGb - 96432 / 1024) < 0.001
  && before.total === 1000 && before.idle === 850 && after.total === 1220 && after.idle === 960
  && load === Math.round(100 * (1 - (960 - 850) / (1220 - 1000)))
  && counters.read === 678 * 512 && counters.write === 456 * 512
  && rate.readMbs === Math.round((678 * 512) / 1024 ** 2 * 10) / 10
  && pcieGenFromGts('16.0 GT/s PCIe') === 4 && pcieGenFromGts('8 GT/s') === 3 && pcieGenFromGts('N/A') === null
  && cores === 4 && coresNoIds === 4 && parseCpuInfoCores('') === null
  && rates.decodeTps === 100 && rates.prefillTps === 1000
  && restart.decodeTps === null && restart.prefillTps === null
  && picked.prompt === 408673564 && picked.generation === 4380920
  && picked.cachePct === 0 && picked.hits === 0 && picked.queries === 0
  && picked.draft === 11462507 && picked.accepted === 2745254
  && picked.requests === 4137
  && multiEngine['vllm:num_requests_running'] === 7;
console.log(ok ? 'PARSERS OK' : 'PARSERS FAILED');
process.exit(ok ? 0 : 1);