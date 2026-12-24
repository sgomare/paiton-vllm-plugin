/**
 * Host-level telemetry for the monitor: CPU load, system RAM, disk throughput and the
 * per-GPU PCIe link state. Follows Strata's system-telemetry pattern — counters are
 * differenced between samples, and a counter that cannot be read simply stays null.
 * Everything here is best effort: the dashboard keeps working without /proc or sysfs.
 */
import os from 'node:os';
import { readFileSync, readdirSync } from 'node:fs';

/** The aggregate "cpu" line of /proc/stat as {total, idle} tick counters, or null. */
export function parseProcStatCpu(raw) {
  const line = (raw ?? '').split('\n').find((entry) => entry.startsWith('cpu '));
  if (!line) return null;
  const ticks = line.trim().split(/\s+/).slice(1).map(Number).filter(Number.isFinite);
  if (ticks.length < 4) return null;
  const idle = ticks[3] + (ticks[4] ?? 0);
  return { total: ticks.reduce((sum, value) => sum + value, 0), idle };
}

/** CPU load percent between two /proc/stat samples; null until a second sample exists. */
export function cpuLoadPct(previous, current) {
  if (!previous || !current) return null;
  const total = current.total - previous.total;
  const idle = current.idle - previous.idle;
  if (total <= 0 || idle < 0) return null;
  return Math.round(Math.min(100, Math.max(0, 100 * (1 - idle / total))));
}

/** Sectors read/written in bytes, summed over the real block devices of /proc/diskstats. */
export function parseLinuxDiskCounters(raw, devices) {
  let read = 0;
  let write = 0;
  let found = false;
  for (const line of (raw ?? '').trim().split('\n')) {
    const fields = line.trim().split(/\s+/);
    if (!devices.includes(fields[2]) || fields.length < 14) continue;
    const reads = Number(fields[5]);
    const writes = Number(fields[9]);
    if (!Number.isFinite(reads) || !Number.isFinite(writes)) continue;
    read += reads * 512;
    write += writes * 512;
    found = true;
  }
  return found ? { read, write } : null;
}

/** Disk rate in MB/s between two counter samples. */
export function diskRateMbs(previous, current, elapsedMs) {
  if (!previous || !current || elapsedMs <= 0) return { readMbs: null, writeMbs: null };
  const read = current.read - previous.read;
  const write = current.write - previous.write;
  const seconds = elapsedMs / 1000;
  const round = (value) => Math.round(value * 10) / 10;
  return {
    readMbs: read >= 0 ? round(read / 1024 ** 2 / seconds) : null,
    writeMbs: write >= 0 ? round(write / 1024 ** 2 / seconds) : null,
  };
}

/** PCIe generation from a kernel link-speed string ("16.0 GT/s PCIe" → 4). */
export function pcieGenFromGts(text) {
  const match = /([\d.]+)\s*GT\/s/.exec(text ?? '');
  if (!match) return null;
  const gts = Number(match[1]);
  const table = [[2.5, 1], [5, 2], [8, 3], [16, 4], [32, 5], [64, 6]];
  let gen = null;
  for (const [threshold, value] of table) if (gts >= threshold) gen = value;
  return gen;
}

/**
 * Current and maximum PCIe link of one GPU's PCI address, from sysfs.
 * Null when the files are unreadable (permissions, or a kernel without them).
 */
export function pcieLink(bdf) {
  if (!bdf) return null;
  try {
    const base = `/sys/bus/pci/devices/${bdf}/`;
    const read = (name) => readFileSync(base + name, 'utf8').trim();
    const gen = pcieGenFromGts(read('current_link_speed'));
    const width = Number(read('current_link_width'));
    const genMax = pcieGenFromGts(read('max_link_speed'));
    const widthMax = Number(read('max_link_width'));
    if (!gen || !Number.isFinite(width)) return null;
    return {
      pcieGen: gen,
      pcieWidth: width,
      pcieGenMax: Number.isFinite(genMax) ? genMax : null,
      pcieWidthMax: Number.isFinite(widthMax) ? widthMax : null,
    };
  } catch {
    return null;
  }
}

/** Physical core count from /proc/cpuinfo (unique physical-id/core-id pairs), or null. */
function physicalCores() {
  try {
    const raw = readFileSync('/proc/cpuinfo', 'utf8');
    const pairs = new Set();
    let socket = null;
    for (const line of raw.split('\n')) {
      const match = /^(\S+)\s*:\s*(\d+)$/.exec(line.trim());
      if (!match) continue;
      if (match[1] === 'physical id') socket = match[2];
      if (match[1] === 'core id') pairs.add(`${socket}:${match[2]}`);
    }
    return pairs.size || null;
  } catch {
    return null;
  }
}

/**
 * One sampler keeps the previous counters so rates can be differenced per tick.
 * Called once per monitor snapshot (1 s); every read is tiny and synchronous on purpose.
 */
export function createSystemSampler() {
  const cpus = os.cpus();
  const cpuModel = cpus[0]?.model?.replace(/\s+/g, ' ').trim() ?? null;
  const cpuThreads = cpus.length;
  const cpuCores = physicalCores();
  let previousCpu = null;
  let previousDisk = null;
  let previousAt = 0;
  let lastDisk = { readMbs: null, writeMbs: null };
  let diskDevices = null;
  return function sample() {
    const at = Date.now();
    const elapsed = previousAt ? at - previousAt : 0;
    let load = null;
    let disk = lastDisk;
    if (process.platform === 'linux') {
      try {
        const currentCpu = parseProcStatCpu(readFileSync('/proc/stat', 'utf8'));
        if (currentCpu) {
          load = cpuLoadPct(previousCpu, currentCpu);
          previousCpu = currentCpu;
        }
      } catch { /* the counter stays unavailable */ }
      try {
        diskDevices ??= readdirSync('/sys/block').filter((device) => !/^(loop|ram|dm-|md|zram|sr)/.test(device));
        const counters = parseLinuxDiskCounters(readFileSync('/proc/diskstats', 'utf8'), diskDevices);
        if (counters) {
          disk = diskRateMbs(previousDisk, counters, elapsed);
          lastDisk = disk;
          previousDisk = counters;
        }
      } catch { /* keep the last known rate */ }
    }
    previousAt = at;
    const totalGb = os.totalmem() / 1024 ** 3;
    const usedGb = Math.max(0, Math.min(totalGb, totalGb - os.freemem() / 1024 ** 3));
    return {
      cpuLoadPct: load,
      cpuModel,
      cpuCores,
      cpuThreads,
      ramUsedGb: Math.round(usedGb * 10) / 10,
      ramTotalGb: Math.round(totalGb * 10) / 10,
      diskReadMbs: disk.readMbs,
      diskWriteMbs: disk.writeMbs,
    };
  };
}