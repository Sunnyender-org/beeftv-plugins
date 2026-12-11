// BeefTV 本地服务管理器（V1.0）
// - 服务地址统一使用完整 URL，端口从 URL 自动解析
// - 管理本机文本 / 多模态 / ComfyUI / 字幕工具
// - 维护额外的 ComfyUI 节点地址，做在线、队列、延迟探测
// - 内置 18090 ComfyUI 任务分发器，做多节点任务分配、参考图上传和输出回传
// - 只监听 127.0.0.1；不代理文本/多模态/字幕请求

import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawn, execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createDispatcher } from "./dispatcher.mjs";
import { createCloudManager } from "./cloud.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const CONFIG_PATH = process.env.BEEFTV_MANAGER_CONFIG || path.join(DIR, "config.json");
const config = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));

const HOST = config.manager?.host || "127.0.0.1";
const PORT = Number(config.manager?.port || 18080);
const services = () => config.services || [];
const findService = (id) => services().find((s) => s.id === id);
const extraNodes = () => (Array.isArray(config.comfyNodes) ? config.comfyNodes : []);

const launched = new Map(); // serviceId -> ChildProcess
let dispatcher = null;
let statusCache = { at: 0, payload: null };
const STATUS_CACHE_MS = 800;
const MAX_BODY = 64 * 1024 * 1024;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "0.0.0.0"]);

function saveConfig() {
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2), "utf8");
}

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

// ---------- 地址与配置 ----------

function normalizeBaseUrl(raw, fallbackPort = 0) {
  let text = String(raw ?? "").trim();
  if (!text && fallbackPort) text = `http://127.0.0.1:${Number(fallbackPort)}`;
  if (!text) throw new Error("服务地址不能为空");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = `http://${text}`;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error("服务地址格式不正确");
  }
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error("服务地址只支持 http/https");
  }
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

function portOfUrl(raw) {
  const parsed = new URL(raw);
  return Number(parsed.port || (parsed.protocol === "https:" ? 443 : 80));
}

function isLocalUrl(raw) {
  try {
    return LOCAL_HOSTS.has(String(new URL(raw).hostname || "").toLowerCase());
  } catch {
    return false;
  }
}

function joinUrl(base, suffix) {
  return `${String(base || "").replace(/\/$/, "")}/${String(suffix || "").replace(/^\//, "")}`;
}

function normalizeConfig() {
  let changed = false;
  if (!Array.isArray(config.services)) config.services = [];
  for (const svc of config.services) {
    if (!svc.url) {
      svc.url = normalizeBaseUrl("", svc.port || 0);
      changed = true;
    } else {
      try {
        svc.url = normalizeBaseUrl(svc.url);
      } catch {
        svc.url = normalizeBaseUrl("", svc.port || 0);
        changed = true;
      }
    }
    const port = portOfUrl(svc.url);
    if (svc.port !== port) {
      svc.port = port;
      changed = true;
    }
  }

  if (!Array.isArray(config.comfyNodes)) {
    config.comfyNodes = [];
    changed = true;
  }
  config.comfyNodes = config.comfyNodes.filter((node) => {
    if (!node?.url) return false;
    try {
      node.url = normalizeBaseUrl(node.url);
    } catch {
      return false;
    }
    if (node.openUrl) {
      try {
        node.openUrl = normalizeBaseUrl(node.openUrl);
      } catch {
        node.openUrl = "";
      }
    }
    node.name = String(node.name || "ComfyUI 节点").trim() || "ComfyUI 节点";
    node.weight = Number.isFinite(Number(node.weight)) ? Math.max(0.1, Number(node.weight)) : 1;
    node.maxConcurrency = Number.isFinite(Number(node.maxConcurrency))
      ? Math.max(1, Math.round(Number(node.maxConcurrency)))
      : 1;
    node.enabled = node.enabled !== false;
    return true;
  });

  if (!config.dispatcher || typeof config.dispatcher !== "object") {
    config.dispatcher = {};
    changed = true;
  }
  const dispatcher = config.dispatcher;
  if (dispatcher.enabled === undefined) {
    dispatcher.enabled = true;
    changed = true;
  }
  if (!dispatcher.host) {
    dispatcher.host = "127.0.0.1";
    changed = true;
  }
  if (!Number.isFinite(Number(dispatcher.port))) {
    dispatcher.port = 18090;
    changed = true;
  }
  if (!dispatcher.outputDir) {
    dispatcher.outputDir = "data/dispatch";
    changed = true;
  }
  if (!Number.isFinite(Number(dispatcher.pollIntervalMs))) {
    dispatcher.pollIntervalMs = 1000;
    changed = true;
  }
  if (!Number.isFinite(Number(dispatcher.submitTimeoutMs))) {
    dispatcher.submitTimeoutMs = 30000;
    changed = true;
  }
  if (!Number.isFinite(Number(dispatcher.downloadTimeoutMs))) {
    dispatcher.downloadTimeoutMs = 120000;
    changed = true;
  }

  if (!config.cloud || typeof config.cloud !== "object") {
    config.cloud = {};
    changed = true;
  }
  const cloud = config.cloud;
  if (!cloud.provider) {
    cloud.provider = "compshare";
    changed = true;
  }
  if (!cloud.apiBase) {
    cloud.apiBase = "https://api.compshare.cn";
    changed = true;
  }
  if (!cloud.region) {
    cloud.region = "cn-wlcb";
    changed = true;
  }
  if (cloud.zone === undefined) {
    cloud.zone = "";
    changed = true;
  }
  if (cloud.projectId === undefined) {
    cloud.projectId = "";
    changed = true;
  }
  if (cloud.autoManage === undefined) {
    cloud.autoManage = false;
    changed = true;
  }
  if (!cloud.ssh || typeof cloud.ssh !== "object") {
    cloud.ssh = {};
    changed = true;
  }
  if (!cloud.ssh.user) {
    cloud.ssh.user = "root";
    changed = true;
  }
  if (!Number.isFinite(Number(cloud.ssh.port))) {
    cloud.ssh.port = 22;
    changed = true;
  }
  if (cloud.ssh.keyPath === undefined) {
    cloud.ssh.keyPath = "";
    changed = true;
  }

  if (changed) saveConfig();
}

normalizeConfig();

const cloudManager = createCloudManager({
  config,
  saveConfig,
  secretsPath: process.env.BEEFTV_CLOUD_SECRETS || path.join(DIR, "cloud-secrets.json"),
});

// ---------- 硬件状态 ----------

const hw = {
  cpu: { usage: 0, cores: os.cpus().length, speedMHz: os.cpus()[0]?.speed || 0 },
  memory: { total: 0, used: 0, percent: 0 },
  network: { rxBps: 0, txBps: 0 },
  gpu: null,
  gpus: [],
  sampledAt: 0,
};

let prevCpu = os.cpus().map((c) => ({
  idle: c.times.idle,
  total: Object.values(c.times).reduce((a, b) => a + b, 0),
}));

function sampleCpuMem() {
  const cur = os.cpus().map((c) => ({
    idle: c.times.idle,
    total: Object.values(c.times).reduce((a, b) => a + b, 0),
  }));
  let idle = 0;
  let total = 0;
  for (let i = 0; i < cur.length; i += 1) {
    idle += cur[i].idle - (prevCpu[i]?.idle || 0);
    total += cur[i].total - (prevCpu[i]?.total || 0);
  }
  prevCpu = cur;
  if (total > 0) hw.cpu.usage = Math.round((1 - idle / total) * 1000) / 10;
  hw.cpu.speedMHz = os.cpus()[0]?.speed || 0;

  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  hw.memory = {
    total: totalMem,
    used: totalMem - freeMem,
    percent: Math.round((1 - freeMem / totalMem) * 1000) / 10,
  };
  hw.sampledAt = Date.now();
}

let prevNet = null;
let prevNetAt = 0;

function sampleNetwork() {
  execFile(
    "powershell.exe",
    [
      "-NoProfile",
      "-Command",
      "$s=(Get-NetAdapterStatistics | Measure-Object -Property ReceivedBytes,SentBytes -Sum).Sum; '{0},{1}' -f [double]$s[0],[double]$s[1]",
    ],
    { windowsHide: true },
    (err, stdout) => {
      if (err) return;
      const [rx, tx] = String(stdout).trim().split(",").map(Number);
      if (!Number.isFinite(rx) || !Number.isFinite(tx)) return;
      const now = Date.now();
      if (prevNet && now > prevNetAt) {
        const dt = (now - prevNetAt) / 1000;
        hw.network = {
          rxBps: Math.max(0, Math.round((rx - prevNet.rx) / dt)),
          txBps: Math.max(0, Math.round((tx - prevNet.tx) / dt)),
        };
      }
      prevNet = { rx, tx };
      prevNetAt = now;
    },
  );
}

function sampleGpu() {
  execFile(
    "nvidia-smi",
    [
      "--query-gpu=index,name,utilization.gpu,memory.used,memory.total,temperature.gpu",
      "--format=csv,noheader,nounits",
    ],
    { windowsHide: true },
    (err, stdout) => {
      if (err) return;
      const lines = String(stdout).trim().split(/\r?\n/).filter(Boolean);
      const gpus = lines
        .map((line) => {
          const [index, name, util, used, total, temp] = line.split(",").map((s) => String(s).trim());
          if (!Number.isFinite(Number(util))) return null;
          return {
            index: Number(index) || 0,
            name: name || `GPU ${Number(index) || 0}`,
            utilization: Number(util),
            memoryUsedMB: Number(used),
            memoryTotalMB: Number(total),
            temperatureC: Number(temp),
          };
        })
        .filter(Boolean)
        .sort((a, b) => a.index - b.index);
      if (!gpus.length) return;
      hw.gpus = gpus;
      hw.gpu = gpus[0];
    },
  );
}

function gpuAt(index) {
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0) return null;
  return Array.isArray(hw.gpus) ? hw.gpus[i] || null : null;
}

setInterval(sampleCpuMem, 2000);
sampleCpuMem();
setInterval(sampleNetwork, 3000);
sampleNetwork();
setInterval(sampleGpu, 3000);
sampleGpu();

function freeVramMB(gpuIndex = 0) {
  const gpu = gpuAt(gpuIndex);
  if (!gpu || !gpu.memoryTotalMB) return null;
  return Math.max(0, gpu.memoryTotalMB - gpu.memoryUsedMB);
}

function canFit(svc) {
  const need = Number(svc.vramNeedMB || 0);
  const free = freeVramMB(Number(svc.gpuIndex || 0));
  if (!need || free === null) return true;
  return free >= need;
}

// ---------- 网络探测 ----------

function portOpen(port, timeout = 600) {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port: Number(port) });
    const done = (ok) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout, () => done(false));
    socket.on("connect", () => done(true));
    socket.on("error", () => done(false));
  });
}

async function fetchText(url, timeout = 1600) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "GET",
      signal: controller.signal,
      cache: "no-store",
      headers: { accept: "application/json,text/plain,*/*" },
    });
    const text = await res.text();
    return {
      status: res.status,
      ok: res.ok,
      text,
      latencyMs: Date.now() - started,
      error: "",
    };
  } catch (err) {
    return {
      status: 0,
      ok: false,
      text: "",
      latencyMs: Date.now() - started,
      error: String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

async function probeHttp(url, timeout = 1600) {
  const r = await fetchText(url, timeout);
  const reachable = r.status > 0 && r.status < 500;
  return {
    online: reachable,
    needsAuth: r.status === 401 || r.status === 403,
    latencyMs: r.latencyMs,
    status: r.status,
    error: r.error,
  };
}

function comfyServices() {
  return services().filter((svc) => svc.kind === "comfy");
}

function comfyNodeFromService(serviceOrId = "comfyui") {
  const list = comfyServices();
  const svc =
    (typeof serviceOrId === "string" ? findService(serviceOrId) : serviceOrId) ||
    findService("comfyui") ||
    list[0];
  if (!svc || svc.kind !== "comfy") return null;
  const index = Math.max(0, list.findIndex((item) => item.id === svc.id));
  const multi = list.length > 1;
  const local = isLocalUrl(svc.url);
  return {
    id: index === 0 ? "local-comfyui" : `local-${svc.id}`,
    serviceId: svc.id,
    name: multi ? `ComfyUI ${String(index + 1).padStart(2, "0")}` : "ComfyUI",
    url: svc.url,
    managed: true,
    enabled: true,
    weight: Number(svc.weight || 1),
    maxConcurrency: Number(svc.maxConcurrency || 1),
    kind: local ? "local" : "remote",
    gpuIndex: Number(svc.gpuIndex ?? index),
  };
}

function allComfyNodes() {
  return [
    ...comfyServices().map((svc) => comfyNodeFromService(svc)),
    ...extraNodes().map((n) => ({ ...n, managed: false, kind: n.kind || "remote" })),
  ].filter(Boolean);
}

function findManagedNode(id) {
  return allComfyNodes().find((node) => node.managed && node.id === id) || null;
}

function comfyApiBase(node) {
  return String(node.url || "").replace(/\/$/, "");
}

function comfyApiUrl(node, suffix) {
  try {
    const base = new URL(comfyApiBase(node));
    const [pathPart, searchPart = ""] = String(suffix).split("?");
    base.pathname = `${base.pathname.replace(/\/$/, "")}/${pathPart.replace(/^\//, "")}`;
    const params = new URLSearchParams(searchPart);
    for (const [key, value] of base.searchParams) {
      if (!params.has(key)) params.set(key, value);
    }
    if (node.openUrl) {
      const open = new URL(node.openUrl);
      const token = open.searchParams.get("token");
      if (token && !params.has("token")) params.set("token", token);
    }
    base.search = params.toString();
    return base.toString();
  } catch {
    return `${comfyApiBase(node)}/${String(suffix).replace(/^\//, "")}`;
  }
}

async function probeComfyNode(node) {
  const stats = await fetchText(comfyApiUrl(node, "system_stats"), 1800);
  if (!stats.status) {
    return {
      online: false,
      needsAuth: false,
      latencyMs: stats.latencyMs,
      error: stats.error,
      queueRunning: 0,
      queuePending: 0,
      gpu: null,
    };
  }
  const reachable = stats.status < 500;
  const needsAuth = stats.status === 401 || stats.status === 403;
  const statsJson = parseJson(stats.text);
  const device = statsJson?.devices?.[0] || null;
  const totalBytes = Number(device?.vram_total || 0);
  const freeBytes = Number(device?.vram_free || 0);

  let queueRunning = 0;
  let queuePending = 0;
  if (reachable && !needsAuth) {
    const queue = await fetchText(comfyApiUrl(node, "queue"), 1600);
    const queueJson = parseJson(queue.text);
    if (Array.isArray(queueJson?.queue_running)) queueRunning = queueJson.queue_running.length;
    if (Array.isArray(queueJson?.queue_pending)) queuePending = queueJson.queue_pending.length;
  }

  return {
    online: reachable,
    needsAuth,
    latencyMs: stats.latencyMs,
    error: "",
    queueRunning,
    queuePending,
    gpu: device
      ? {
          name: String(device.name || ""),
          vramTotalMB: totalBytes ? Math.round(totalBytes / 1024 / 1024) : null,
          vramFreeMB: freeBytes ? Math.round(freeBytes / 1024 / 1024) : null,
        }
      : null,
  };
}

function serviceProbeUrl(svc) {
  if (svc.kind === "llm") return joinUrl(svc.url, "models");
  return svc.url;
}

async function serviceStatus(svc) {
  const local = isLocalUrl(svc.url);
  let running = false;
  let online = false;
  let latencyMs = null;
  let needsAuth = false;
  let error = "";

  if (svc.kind === "comfy") {
    const node = allComfyNodes().find((n) => n.serviceId === svc.id);
    const probe = node ? await probeComfyNode(node) : null;
    running = await portOpen(svc.port);
    if (!local) running = !!probe?.online;
    online = !!probe?.online;
    latencyMs = probe?.latencyMs ?? null;
    needsAuth = !!probe?.needsAuth;
    error = probe?.error || "";
  } else if (local) {
    running = await portOpen(svc.port);
    if (running) {
      const probe = await probeHttp(serviceProbeUrl(svc));
      online = probe.online;
      latencyMs = probe.latencyMs;
      needsAuth = probe.needsAuth;
      error = probe.error;
    }
  } else {
    const probe = await probeHttp(serviceProbeUrl(svc));
    running = probe.online;
    online = probe.online;
    latencyMs = probe.latencyMs;
    needsAuth = probe.needsAuth;
    error = probe.error;
  }

  return {
    id: svc.id,
    name: svc.name,
    kind: svc.kind,
    url: svc.url,
    port: svc.port,
    local,
    fixedPort: !!svc.fixedPort,
    parallel: svc.parallel ?? null,
    autoStart: !!svc.autoStart,
    lazyStart: !!svc.lazyStart,
    idleStopSeconds: svc.idleStopSeconds ?? null,
    gpuIndex: svc.kind === "comfy" ? Number(svc.gpuIndex ?? 0) : null,
    gpuPresent: svc.kind === "comfy" ? Boolean(gpuAt(Number(svc.gpuIndex ?? 0))) : null,
    gpuName: svc.kind === "comfy" ? gpuAt(Number(svc.gpuIndex ?? 0))?.name || "" : "",
    models: [...(svc.models || [])],
    configured: launchReady(svc).ok,
    setup: svc.launch
      ? {
          mode: "exe",
          exe: String(svc.launch.exe || ""),
          cwd: String(svc.launch.cwd || ""),
          args: [...(svc.launch.args || [])],
        }
      : svc.start
        ? { mode: "script", start: String(svc.start || ""), stop: String(svc.stop || "") }
        : { mode: "none", exe: "", cwd: "", args: [] },
    requireGpu: !!svc.requireGpu,
    installDir: svc.kind === "comfy" ? String(svc.installDir || "") : "",
    running,
    online,
    needsAuth,
    latencyMs,
    error,
  };
}

function serviceStatusError(svc, err) {
  const gpuIndex = svc.kind === "comfy" ? Number(svc.gpuIndex ?? 0) : null;
  return {
    id: svc.id,
    name: svc.name,
    kind: svc.kind,
    url: svc.url,
    port: svc.port,
    local: isLocalUrl(svc.url),
    fixedPort: !!svc.fixedPort,
    parallel: svc.parallel ?? null,
    autoStart: !!svc.autoStart,
    lazyStart: !!svc.lazyStart,
    idleStopSeconds: svc.idleStopSeconds ?? null,
    gpuIndex,
    gpuPresent: svc.kind === "comfy" ? Boolean(gpuAt(gpuIndex)) : null,
    gpuName: svc.kind === "comfy" ? gpuAt(gpuIndex)?.name || "" : "",
    models: [...(svc.models || [])],
    configured: launchReady(svc).ok,
    setup: svc.launch
      ? {
          mode: "exe",
          exe: String(svc.launch.exe || ""),
          cwd: String(svc.launch.cwd || ""),
          args: [...(svc.launch.args || [])],
        }
      : svc.start
        ? { mode: "script", start: String(svc.start || ""), stop: String(svc.stop || "") }
        : { mode: "none", exe: "", cwd: "", args: [] },
    requireGpu: !!svc.requireGpu,
    installDir: svc.kind === "comfy" ? String(svc.installDir || "") : "",
    running: false,
    online: false,
    needsAuth: false,
    latencyMs: null,
    error: String(err?.message || err || "状态探测失败"),
  };
}

function nodeStatusError(node, err) {
  return {
    id: node.id,
    serviceId: node.serviceId || null,
    name: node.name,
    url: node.url,
    openUrl: node.openUrl || "",
    managed: !!node.managed,
    enabled: node.enabled !== false,
    weight: Number(node.weight || 1),
    maxConcurrency: Number(node.maxConcurrency || 1),
    kind: node.kind || "remote",
    gpuIndex: Number.isInteger(Number(node.gpuIndex)) ? Number(node.gpuIndex) : null,
    online: false,
    needsAuth: false,
    latencyMs: null,
    queueRunning: 0,
    queuePending: 0,
    gpu: null,
    error: String(err?.message || err || "状态探测失败"),
  };
}

async function nodeStatus(node) {
  const probe = await probeComfyNode(node);
  return {
    id: node.id,
    serviceId: node.serviceId || null,
    name: node.name,
    url: node.url,
    openUrl: node.openUrl || "",
    managed: !!node.managed,
    enabled: node.enabled !== false,
    weight: Number(node.weight || 1),
    maxConcurrency: Number(node.maxConcurrency || 1),
    kind: node.kind || "remote",
    gpuIndex: Number.isInteger(Number(node.gpuIndex)) ? Number(node.gpuIndex) : null,
    online: !!probe.online,
    needsAuth: !!probe.needsAuth,
    latencyMs: probe.latencyMs ?? null,
    queueRunning: probe.queueRunning || 0,
    queuePending: probe.queuePending || 0,
    gpu: probe.gpu || null,
    error: probe.error || "",
  };
}

// ---------- 进程管理 ----------

function pidOnPort(port) {
  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `(Get-NetTCPConnection -LocalPort ${Number(port)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty OwningProcess)`,
      ],
      { windowsHide: true },
      (err, stdout) => resolve(Number.parseInt(String(stdout).trim(), 10) || null),
    );
  });
}

function taskkill(pid) {
  return new Promise((resolve) => {
    if (!pid) return resolve(false);
    execFile("taskkill", ["/PID", String(pid), "/T", "/F"], { windowsHide: true }, () => resolve(true));
  });
}

function waitPort(port, timeoutMs = 90000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const tick = async () => {
      if (await portOpen(port)) return resolve(true);
      if (Date.now() > deadline) return resolve(false);
      setTimeout(tick, 700);
    };
    tick();
  });
}

function spawnScript(script, args) {
  const child = spawn(
    "powershell.exe",
    ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", script, ...args],
    { detached: true, windowsHide: true, stdio: "ignore" },
  );
  child.unref();
  return child;
}

function windowlessPython(exe) {
  if (process.platform !== "win32" || !exe) return exe;
  if (!/python\.exe$/i.test(exe)) return exe;
  const pythonw = path.join(path.dirname(exe), "pythonw.exe");
  return fs.existsSync(pythonw) ? pythonw : exe;
}

function fileExists(p) {
  try {
    return Boolean(p) && fs.existsSync(p);
  } catch {
    return false;
  }
}

// 判断这张卡有没有可用的启动方式：程序路径填了且文件在，或脚本路径填了且文件在。
function launchReady(svc) {
  if (svc.launch) {
    const exe = String(svc.launch.exe || "").trim();
    if (!exe) return { ok: false, reason: "还没配置启动程序" };
    if (!fileExists(exe)) return { ok: false, reason: `启动程序不存在：${exe}` };
    return { ok: true };
  }
  const start = String(svc.start || "").trim();
  if (!start) return { ok: false, reason: "还没配置启动方式" };
  if (!fileExists(start)) return { ok: false, reason: `启动脚本不存在：${start}` };
  return { ok: true };
}

// 只给一个 ComfyUI 安装目录，推导出 python、main.py、参数。
// 兼容便携版（python_embeded\python.exe + ComfyUI\main.py）与解压版（python\python.exe + main.py）。
function deriveComfySpec(installDir, dataDir) {
  const dir = String(installDir || "").trim().replace(/[\\/]+$/, "");
  if (!dir) throw new Error("先填 ComfyUI 安装目录");
  if (!path.isAbsolute(dir)) throw new Error("ComfyUI 安装目录要填绝对路径");
  if (!fileExists(dir)) throw new Error(`ComfyUI 安装目录不存在：${dir}`);
  const main = fileExists(path.join(dir, "ComfyUI", "main.py"))
    ? path.join(dir, "ComfyUI", "main.py")
    : fileExists(path.join(dir, "main.py"))
      ? path.join(dir, "main.py")
      : "";
  if (!main) throw new Error(`没在这个目录里找到 main.py：${dir}\\ComfyUI\\main.py`);
  const python = [
    path.join(dir, "python_embeded", "python.exe"),
    path.join(dir, "python", "python.exe"),
    path.join(dir, "venv", "Scripts", "python.exe"),
    path.join(dir, ".venv", "Scripts", "python.exe"),
  ].find((item) => fileExists(item));
  if (!python) {
    throw new Error(`没在这个目录里找到 python.exe（便携版是 python_embeded\\python.exe）：${dir}`);
  }
  const args = ["-s", main, "--listen", "127.0.0.1", "--port", "{port}"];
  const dirs = [];
  const data = String(dataDir || "").trim();
  if (data) {
    if (!path.isAbsolute(data)) throw new Error("实例数据目录要填绝对路径");
    for (const name of ["input", "output", "temp", "user"]) dirs.push(path.join(data, name));
    args.push("--input-directory", path.join(data, "input"));
    args.push("--output-directory", path.join(data, "output"));
    args.push("--temp-directory", path.join(data, "temp"));
    args.push("--user-directory", path.join(data, "user"));
  }
  return { exe: python, cwd: path.dirname(main), args, dirs };
}

// 在给定目录里按文件名找常见启动程序，供前端「探测」按钮回填。
function scanPaths(inputDir) {
  const root = String(inputDir || "").trim();
  if (!root) throw new Error("先填一个目录，再点探测");
  if (!path.isAbsolute(root)) throw new Error("探测目录要填绝对路径");
  if (!fileExists(root)) throw new Error(`目录不存在：${root}`);
  const found = { llamaServer: [], python: [], mainPy: [], startPs1: [], stopPs1: [], gguf: [] };
  const stack = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (stack.length && visited < 6000) {
    const cur = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(cur.dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const item of entries) {
      visited += 1;
      if (visited > 6000) break;
      const full = path.join(cur.dir, item.name);
      if (item.isDirectory()) {
        if (cur.depth < 3 && !/^node_modules$/i.test(item.name)) stack.push({ dir: full, depth: cur.depth + 1 });
        continue;
      }
      const lower = item.name.toLowerCase();
      if (lower === "llama-server.exe" && found.llamaServer.length < 5) found.llamaServer.push(full);
      else if (lower === "python.exe" && found.python.length < 5) found.python.push(full);
      else if (lower === "main.py" && found.mainPy.length < 5) found.mainPy.push(full);
      else if (lower === "start.ps1" && found.startPs1.length < 5) found.startPs1.push(full);
      else if (lower === "stop.ps1" && found.stopPs1.length < 5) found.stopPs1.push(full);
      else if (lower.endsWith(".gguf") && found.gguf.length < 5) found.gguf.push(full);
    }
  }
  return { root, ...found };
}

function startService(svc) {
  if (!isLocalUrl(svc.url)) return { ok: false, error: "远程地址不能由本机启动" };
  const ready = launchReady(svc);
  if (!ready.ok) {
    return { ok: false, error: `「${svc.name}」${ready.reason}。点这张卡上的「配置」填好路径后再启动` };
  }
  const gpuIndex = Number(svc.gpuIndex);
  if (Number.isInteger(gpuIndex) && gpuIndex >= 0 && svc.requireGpu) {
    const gpu = gpuAt(gpuIndex);
    if (!gpu) {
      return {
        ok: false,
        error: `没有检测到 GPU ${gpuIndex}。请先插好第二张显卡，确认 nvidia-smi 能看到它后再启动 ${svc.name}`,
      };
    }
  }
  if (svc.launch) {
    const spec = svc.launch;
    const args = (spec.args || []).map((a) =>
      String(a)
        .replaceAll("{port}", String(svc.port))
        .replaceAll("{parallel}", String(svc.parallel ?? 1)),
    );
    for (const dir of Array.isArray(spec.dirs) ? spec.dirs : []) {
      if (dir) fs.mkdirSync(dir, { recursive: true });
    }
    const logPath = spec.log || path.join(DIR, `${svc.id}.log`);
    const errPath = spec.errLog || logPath;
    fs.mkdirSync(path.dirname(logPath), { recursive: true });
    const out = fs.openSync(logPath, "a");
    const err = fs.openSync(errPath, "a");
    // pythonw 没有控制台，能同时压掉 Python multiprocessing 子进程弹出的黑窗。
    const child = spawn(windowlessPython(spec.exe), args, {
      cwd: spec.cwd,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", out, err],
      env: { ...process.env, ...(spec.env || {}) },
    });
    child.on("error", (e) => {
      console.error(`[service-manager] failed to launch ${svc.id}: ${e.message}`);
    });
    child.unref();
    fs.closeSync(out);
    fs.closeSync(err);
    launched.set(svc.id, child);
    return { ok: true, pid: child.pid };
  }
  if (svc.start) {
    spawnScript(svc.start, ["-Port", String(svc.port), "-Parallel", String(svc.parallel ?? 1)]);
    return { ok: true, delegated: true };
  }
  return { ok: false, error: "没有配置启动方式" };
}

async function stopService(svc) {
  if (!isLocalUrl(svc.url)) return { ok: false, error: "远程地址不能由本机停止" };
  const child = launched.get(svc.id);
  if (child?.pid) {
    await taskkill(child.pid);
    launched.delete(svc.id);
  }
  const pid = await pidOnPort(svc.port);
  if (pid) await taskkill(pid);
  if (svc.stop) spawnScript(svc.stop, ["-Port", String(svc.port)]);
  return { ok: true };
}

// ---------- 驻留模型清理 ----------

function serviceGpuIndex(svc) {
  const index = Number(svc?.gpuIndex);
  return Number.isInteger(index) && index >= 0 ? index : 0;
}

async function freeComfyResidentModels(svc) {
  const node = comfyNodeFromService(svc);
  const running = await portOpen(svc.port);
  if (!running) {
    return { id: svc.id, name: svc.name, kind: "comfy", gpuIndex: serviceGpuIndex(svc), action: "free", status: "offline", message: "未运行" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(comfyApiUrl(node, "free"), {
      method: "POST",
      signal: controller.signal,
      headers: { "content-type": "application/json", accept: "application/json,text/plain,*/*" },
      body: JSON.stringify({ unload_models: true, free_memory: true }),
    });
    const text = await res.text();
    if (!res.ok) {
      return {
        id: svc.id,
        name: svc.name,
        kind: "comfy",
        gpuIndex: serviceGpuIndex(svc),
        action: "free",
        status: "error",
        message: `HTTP ${res.status}${text ? `：${text.slice(0, 120)}` : ""}`,
      };
    }
    return { id: svc.id, name: svc.name, kind: "comfy", gpuIndex: serviceGpuIndex(svc), action: "free", status: "ok", message: "已卸载" };
  } catch (err) {
    return {
      id: svc.id,
      name: svc.name,
      kind: "comfy",
      gpuIndex: serviceGpuIndex(svc),
      action: "free",
      status: "error",
      message: String(err?.message || err),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function purgeResidentModels(body = {}) {
  const scope = body.scope === "gpu" ? "gpu" : "all";
  const gpuIndex = Number(body.gpuIndex);
  if (scope === "gpu" && (!Number.isInteger(gpuIndex) || gpuIndex < 0)) {
    throw new Error("清理指定显卡时必须提供有效的 gpuIndex");
  }
  const candidates = services()
    .filter((svc) => isLocalUrl(svc.url) && (svc.kind === "comfy" || svc.kind === "llm"))
    .filter((svc) => scope === "all" || serviceGpuIndex(svc) === gpuIndex);
  if (candidates.length === 0) {
    throw new Error(scope === "all" ? "没有可清理的本机模型服务" : `GPU ${gpuIndex} 上没有登记本机模型服务`);
  }

  const results = await Promise.all(
    candidates.map(async (svc) => {
      if (svc.kind === "comfy") return freeComfyResidentModels(svc);
      const running = await portOpen(svc.port);
      if (!running) {
        return { id: svc.id, name: svc.name, kind: svc.kind, gpuIndex: serviceGpuIndex(svc), action: "stop", status: "offline", message: "未运行" };
      }
      try {
        const stopped = await stopService(svc);
        return {
          id: svc.id,
          name: svc.name,
          kind: svc.kind,
          gpuIndex: serviceGpuIndex(svc),
          action: "stop",
          status: stopped.ok ? "ok" : "error",
          message: stopped.ok ? "已停止，释放驻留模型" : stopped.error || "停止失败",
        };
      } catch (err) {
        return {
          id: svc.id,
          name: svc.name,
          kind: svc.kind,
          gpuIndex: serviceGpuIndex(svc),
          action: "stop",
          status: "error",
          message: String(err?.message || err),
        };
      }
    }),
  );

  const errors = results.filter((item) => item.status === "error");
  const done = results.filter((item) => item.status === "ok");
  const offline = results.filter((item) => item.status === "offline");
  const label = (item) => `${item.name}${item.kind === "llm" ? "（停止）" : "（卸载）"}`;
  const message = errors.length
    ? `${done.length} 个已清理，${errors.length} 个失败：${errors.map((item) => `${item.name} ${item.message}`).join("；")}`
    : done.length
      ? `已清空 ${done.map(label).join("、")}${offline.length ? `；${offline.map((item) => item.name).join("、")}未运行` : ""}`
      : `没有需要清理的驻留模型${offline.length ? `（${offline.map((item) => item.name).join("、")}未运行）` : ""}`;
  return { ok: errors.length === 0, scope, gpuIndex: scope === "gpu" ? gpuIndex : null, results, message };
}

async function autoStartServices() {
  const list = services()
    .filter((svc) => svc.autoStart && isLocalUrl(svc.url))
    .sort((a, b) => (a.startOrder ?? 99) - (b.startOrder ?? 99));
  for (const svc of list) {
    if (await portOpen(svc.port)) continue;
    if (!canFit(svc)) {
      console.log(
        `[service-manager] skip auto start ${svc.name}: free VRAM ${freeVramMB(Number(svc.gpuIndex || 0)) ?? "?"}MB < need ${svc.vramNeedMB}MB`,
      );
      continue;
    }
    console.log(`[service-manager] auto start ${svc.name} on ${svc.port}`);
    startService(svc);
    await waitPort(svc.port, Number(svc.startTimeoutMs || 60000));
    await new Promise((resolve) =>
      setTimeout(resolve, Number(svc.startDelayMs ?? config.manager?.autoStartDelayMs ?? 1500)),
    );
  }
}

const COMFY_DATA_FLAGS = {
  "--input-directory": "input",
  "--output-directory": "output",
  "--temp-directory": "temp",
  "--user-directory": "user",
  "--previews-directory": "previews",
};

function comfyOrdinalOf(svc, fallback = 0) {
  for (const value of [svc?.name, svc?.id]) {
    const match = String(value || "").match(/(\d+)/);
    if (match && Number(match[1]) > 0) return Number(match[1]);
  }
  return fallback;
}

function nextComfyOrdinal() {
  const used = new Set();
  comfyServices().forEach((svc, index) => {
    used.add(comfyOrdinalOf(svc, index + 1));
  });
  let ordinal = 1;
  while (used.has(ordinal)) ordinal += 1;
  return ordinal;
}

function comfyArgValue(args, flag) {
  const list = Array.isArray(args) ? args : [];
  for (let index = 0; index < list.length; index += 1) {
    const token = String(list[index] ?? "");
    if (token === flag) return String(list[index + 1] ?? "");
    if (token.startsWith(`${flag}=`)) return token.slice(flag.length + 1);
  }
  return "";
}

function defaultComfyDataRoot(base, ordinal) {
  const inputDir = comfyArgValue(base?.launch?.args, "--input-directory");
  if (inputDir) {
    const currentRoot = path.dirname(inputDir);
    const dataParent = path.dirname(currentRoot);
    return path.join(dataParent, ordinal === 1 ? "comfy" : `comfy-${ordinal}`);
  }
  const anchor = base?.launch?.cwd || process.cwd();
  return path.resolve(anchor, "..", "..", "data", ordinal === 1 ? "comfy" : `comfy-${ordinal}`);
}

function uniqueComfyId(ordinal) {
  let candidateOrdinal = ordinal;
  let id = candidateOrdinal === 1 ? "comfyui" : `comfyui-${candidateOrdinal}`;
  while (findService(id)) {
    candidateOrdinal += 1;
    id = `comfyui-${candidateOrdinal}`;
  }
  return { id, ordinal: candidateOrdinal };
}

function normalizeComfyInstallDir(raw) {
  const text = String(raw ?? "").trim();
  if (!text) throw new Error("部署位置不能为空");
  if (text.includes("\0")) throw new Error("部署位置包含非法字符");
  if (!path.isAbsolute(text)) throw new Error("部署位置必须是绝对路径，例如 D:\\ComfyUI\\data\\comfy-3");
  if (process.platform === "win32" && !/^[A-Za-z]:[\\/]/.test(text) && !/^\\\\/.test(text)) {
    throw new Error("Windows 部署位置必须带盘符，例如 D:\\ComfyUI\\data\\comfy-3");
  }
  return path.resolve(text);
}

function remapComfyArgs(args, dataRoot) {
  const list = Array.isArray(args) ? args : [];
  const out = [];
  for (let index = 0; index < list.length; index += 1) {
    const token = String(list[index] ?? "");
    const eq = token.indexOf("=");
    const flag = eq > 0 ? token.slice(0, eq) : token;
    const sub = COMFY_DATA_FLAGS[flag];
    if (!sub) {
      out.push(token);
      continue;
    }
    const nextValue = path.join(dataRoot, sub);
    if (eq > 0) {
      out.push(`${flag}=${nextValue}`);
    } else {
      out.push(token);
      if (index + 1 < list.length) {
        out.push(nextValue);
        index += 1;
      }
    }
  }
  return out;
}

function comfyGpuForOrdinal(ordinal) {
  const count = Array.isArray(hw.gpus) ? hw.gpus.length : 0;
  if (!count) return { gpuIndex: 0, gpuCount: 0 };
  return { gpuIndex: (Math.max(1, ordinal) - 1) % count, gpuCount: count };
}

async function nextFreeComfyPort(startPort, extraUsed = new Set()) {
  const used = new Set(services().map((svc) => Number(svc.port)).filter((port) => Number.isInteger(port)));
  for (const port of extraUsed) used.add(Number(port));
  let port = Math.max(1024, Number(startPort) || 8188);
  for (let tries = 0; tries < 200; tries += 1, port += 1) {
    if (port > 65535) break;
    if (used.has(port)) continue;
    if (await portOpen(port)) continue;
    return port;
  }
  throw new Error("没有找到可用端口，请手动指定一个端口");
}

async function describeNextLocalComfy() {
  const base = findService("comfyui") || comfyServices()[0];
  if (!base?.launch) throw new Error("没有找到可复用的 ComfyUI 服务配置");
  const ordinal = nextComfyOrdinal();
  const { id } = uniqueComfyId(ordinal);
  const comfyPorts = comfyServices().map((svc) => Number(svc.port)).filter((port) => Number.isInteger(port));
  const startPort = comfyPorts.length ? Math.max(8188, ...comfyPorts) + 1 : 8188;
  const port = await nextFreeComfyPort(startPort);
  const { gpuIndex, gpuCount } = comfyGpuForOrdinal(ordinal);
  return {
    ordinal,
    id,
    name: `ComfyUI ${String(ordinal).padStart(2, "0")}`,
    installDir: defaultComfyDataRoot(base, ordinal),
    port,
    gpuIndex,
    gpuCount,
    baseName: base.name || "ComfyUI",
  };
}

function createLocalComfyService(options = {}) {
  const base = findService("comfyui") || comfyServices()[0];
  if (!base?.launch) throw new Error("没有找到可复用的 ComfyUI 服务配置");
  let ordinal = Number(options.ordinal);
  if (!Number.isInteger(ordinal) || ordinal < 1) ordinal = nextComfyOrdinal();
  const unique = uniqueComfyId(ordinal);
  ordinal = unique.ordinal;
  const id = unique.id;

  const installDir = normalizeComfyInstallDir(
    options.installDir || defaultComfyDataRoot(base, ordinal),
  );
  const port = Number(options.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error("端口必须是 1024-65535 之间的整数");
  }
  const portOwner = services().find((svc) => Number(svc.port) === port);
  if (portOwner) throw new Error(`端口 ${port} 已被 ${portOwner.name} 占用`);

  const { gpuIndex, gpuCount } = comfyGpuForOrdinal(ordinal);
  const dirs = Object.values(COMFY_DATA_FLAGS).map((sub) => path.join(installDir, sub));
  const logDir = path.join(installDir, "logs");
  for (const dir of [...dirs, logDir]) fs.mkdirSync(dir, { recursive: true });
  const args = remapComfyArgs(base.launch.args, installDir);
  if (!args.some((arg) => String(arg) === "--port")) args.push("--port", "{port}");

  const service = {
    id,
    name: `ComfyUI ${String(ordinal).padStart(2, "0")}`,
    kind: "comfy",
    autoStart: false,
    lazyStart: true,
    startOrder: Number(base.startOrder || 1) + ordinal / 100,
    startTimeoutMs: Number(base.startTimeoutMs || 120000),
    vramNeedMB: Number(base.vramNeedMB || 800),
    port,
    parallel: null,
    models: [],
    gpuIndex,
    requireGpu: gpuCount > 0,
    dataRoot: installDir,
    launch: {
      ...base.launch,
      args,
      dirs,
      env: { ...(base.launch.env || {}), CUDA_VISIBLE_DEVICES: String(gpuIndex) },
      log: path.join(logDir, `${id}.log`),
      errLog: path.join(logDir, `${id}.err.log`),
    },
    url: `http://127.0.0.1:${port}`,
    weight: 1,
    maxConcurrency: 1,
  };
  config.services.push(service);
  saveConfig();
  return { service, created: true };
}

function createSecondComfyService() {
  const existing = findService("comfyui-2");
  if (existing) return { service: existing, created: false };
  const base = findService("comfyui") || comfyServices()[0];
  if (!base?.launch) throw new Error("没有找到可复用的 ComfyUI 服务配置");
  return createLocalComfyService({
    ordinal: 2,
    installDir: defaultComfyDataRoot(base, 2),
    port: 8189,
  });
}

// ---------- 管理接口 ----------

function findExtraNode(id) {
  return extraNodes().find((node) => node.id === id) || null;
}

function nodeDraft(body, previous = {}) {
  const url = normalizeBaseUrl(body.url ?? previous.url);
  const name = String(body.name ?? previous.name ?? "ComfyUI 节点").trim() || "ComfyUI 节点";
  const weight = Number(body.weight ?? previous.weight ?? 1);
  const maxConcurrency = Number(body.maxConcurrency ?? previous.maxConcurrency ?? 1);
  if (!Number.isFinite(weight) || weight < 0.1 || weight > 100) {
    throw new Error("权重必须在 0.1-100 之间");
  }
  if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 16) {
    throw new Error("最大并发必须是 1-16 的整数");
  }
  let openUrl = String(body.openUrl ?? previous.openUrl ?? "").trim();
  const filesTarget = String(body.filesTarget ?? previous.filesTarget ?? "").trim();
  const kind = body.kind === "cloud" ? "cloud" : body.kind === "remote" ? "remote" : previous.kind === "cloud" ? "cloud" : "remote";
  if (openUrl) {
    try {
      openUrl = normalizeBaseUrl(openUrl);
    } catch {
      throw new Error("打开地址格式不正确");
    }
  }
  return {
    ...previous,
    id: previous.id || `node-${Date.now().toString(36)}`,
    name,
    url,
    openUrl,
    filesTarget,
    kind,
    weight,
    maxConcurrency,
    enabled: body.enabled === undefined ? previous.enabled !== false : !!body.enabled,
  };
}

function comfyOutputParent(serviceId = "comfyui") {
  const svc = findService(serviceId) || findService("comfyui");
  const args = Array.isArray(svc?.launch?.args) ? svc.launch.args : [];
  const index = args.findIndex((item) => String(item) === "--output-directory");
  const output = index >= 0 ? String(args[index + 1] || "").trim() : "";
  return output ? path.dirname(path.normalize(output)) : "";
}

function folderTargetForNode(node) {
  if (!node) throw new Error("节点不存在");
  const custom = String(node.filesTarget || "").trim();
  if (custom && !/^https?:\/\//i.test(custom)) return custom;
  if (node.kind === "cloud") {
    throw new Error("云端节点请使用 JupyterLab 文件管理");
  }
  if (node.managed && isLocalUrl(node.url)) {
    const parent = comfyOutputParent(node.serviceId || "comfyui");
    if (!parent) throw new Error("没有找到 ComfyUI 的 --output-directory 配置");
    return parent;
  }
  try {
    const host = new URL(node.url).hostname;
    if (host) return `\\\\${host}\\`;
  } catch {
    /* ignore */
  }
  throw new Error("没有可用的文件目录，请在节点编辑里填写文件管理目录");
}

function openFolderInExplorer(folder) {
  const target = String(folder || "").trim();
  if (!target) throw new Error("文件目录为空");
  const isUnc = target.startsWith("\\\\");
  if (!isUnc && !fs.existsSync(target)) throw new Error(`目录不存在：${target}`);
  const explorer = process.env.BEEFTV_EXPLORER_BIN || "explorer.exe";
  return new Promise((resolve, reject) => {
    const child = spawn(explorer, [target], {
      detached: true,
      stdio: "ignore",
      windowsHide: false,
    });
    let settled = false;
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      reject(new Error(`打开文件管理器失败：${err?.message || err}`));
    });
    child.once("spawn", () => {
      if (settled) return;
      settled = true;
      child.unref();
      resolve();
    });
  });
}

async function handleAdmin(req, res, url) {
  const p = url.pathname;

  // 写操作后不要继续返回旧的状态快照；下一次 /admin/status 立即重新探测。
  if (req.method !== "GET") statusCache = { at: 0, payload: null };

  if (p === "/admin/hardware/purge" && req.method === "POST") {
    try {
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      return json(res, 200, await purgeResidentModels(body));
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/status" && req.method === "GET") {
    if (statusCache.payload && Date.now() - statusCache.at < STATUS_CACHE_MS) {
      return json(res, 200, statusCache.payload);
    }
    const [serviceList, nodeList] = await Promise.all([
      Promise.all(
        services().map(async (svc) => {
          try {
            return await serviceStatus(svc);
          } catch (err) {
            return serviceStatusError(svc, err);
          }
        }),
      ),
      Promise.all(
        allComfyNodes().map(async (node) => {
          try {
            return await nodeStatus(node);
          } catch (err) {
            return nodeStatusError(node, err);
          }
        }),
      ),
    ]);
    const payload = {
      manager: {
        host: HOST,
        port: PORT,
        uptimeSeconds: Math.round(process.uptime()),
      },
      services: serviceList,
      comfyNodes: nodeList,
      cloud: cloudManager.status(),
      dispatcher: dispatcher
        ? dispatcher.status()
        : {
            enabled: false,
            listening: false,
            host: config.dispatcher?.host || "127.0.0.1",
            port: Number(config.dispatcher?.port || 18090),
            url: `http://${config.dispatcher?.host || "127.0.0.1"}:${Number(config.dispatcher?.port || 18090)}`,
            counts: { total: 0, pending: 0, queued: 0, running: 0, completed: 0, failed: 0, canceled: 0 },
            jobs: [],
            lastError: "调度器未启动",
          },
      hardware: hw,
    };
    statusCache = { at: Date.now(), payload };
    return json(res, 200, payload);
  }

  if (p === "/admin/config" && req.method === "GET") {
    return json(res, 200, config);
  }

  if (p === "/admin/cloud" && req.method === "GET") {
    return json(res, 200, cloudManager.status());
  }

  if (p === "/admin/cloud/config" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    try {
      return json(res, 200, { ok: true, cloud: cloudManager.updateConfig(body) });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/cloud/test" && req.method === "POST") {
    try {
      return json(res, 200, await cloudManager.test());
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/cloud/instances" && req.method === "GET") {
    try {
      const refresh = url.searchParams.get("refresh") === "1";
      return json(res, 200, await cloudManager.listInstances({ refresh }));
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const cloudMetrics = p.match(/^\/admin\/cloud\/instances\/([^/]+)\/metrics$/);
  if (cloudMetrics && req.method === "GET") {
    try {
      const id = decodeURIComponent(cloudMetrics[1]);
      const force = url.searchParams.get("refresh") === "1";
      return json(res, 200, await cloudManager.metrics(id, { force }));
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const cloudToken = p.match(/^\/admin\/cloud\/instances\/([^/]+)\/token$/);
  if (cloudToken && req.method === "POST") {
    try {
      const id = decodeURIComponent(cloudToken[1]);
      const force = url.searchParams.get("refresh") !== "0";
      return json(res, 200, await cloudManager.readToken(id, { force }));
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const cloudSoftware = p.match(/^\/admin\/cloud\/instances\/([^/]+)\/software-url$/);
  if (cloudSoftware && req.method === "POST") {
    try {
      const id = decodeURIComponent(cloudSoftware[1]);
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      return json(res, 200, await cloudManager.softwareUrl(id, body.software || "JupyterLab"));
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const cloudAction = p.match(/^\/admin\/cloud\/instances\/([^/]+)\/(start|stop)$/);
  if (cloudAction && req.method === "POST") {
    try {
      const id = decodeURIComponent(cloudAction[1]);
      const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
      const options = {};
      if (cloudAction[2] === "start" && (body.withoutGpuSpec || body.withoutGpu)) {
        options.withoutGpuSpec = body.withoutGpuSpec || "A";
      }
      const result =
        cloudAction[2] === "start"
          ? await cloudManager.start(id, options)
          : await cloudManager.stop(id);
      return json(res, 200, result);
    } catch (err) {
      const payload = { error: String(err?.message || err) };
      if (Number(err?.code)) payload.code = Number(err.code);
      return json(res, 400, payload);
    }
  }

  if (p === "/admin/jobs" && req.method === "GET") {
    const state = url.searchParams.get("state") || "";
    return json(res, 200, dispatcher ? dispatcher.listJobs(state) : { jobs: [], counts: {} });
  }

  if ((p === "/admin/queue/clear" || p === "/admin/jobs/clear") && req.method === "POST") {
    if (!dispatcher) return json(res, 400, { error: "调度器未启动" });
    const cleared = dispatcher.clearPending();
    return json(res, 200, { ok: true, cleared });
  }

  const jobMatch = p.match(/^\/admin\/jobs\/([^/]+)$/);
  if (jobMatch && req.method === "GET") {
    if (!dispatcher) return json(res, 404, { error: "调度器未启动" });
    const job = dispatcher.getJob(decodeURIComponent(jobMatch[1]));
    if (!job) return json(res, 404, { error: "job not found" });
    const summary = dispatcher.listJobs().jobs.find((item) => item.id === job.id) || null;
    return json(res, 200, {
      job: summary,
      uploads: job.uploads,
      history: job.history,
    });
  }

  if (jobMatch && req.method === "DELETE") {
    if (!dispatcher) return json(res, 404, { error: "调度器未启动" });
    const result = dispatcher.cancelJob(decodeURIComponent(jobMatch[1]));
    if (!result.ok) return json(res, 400, { error: result.error || "取消失败" });
    return json(res, 200, { ok: true });
  }

  const action = p.match(/^\/admin\/services\/([^/]+)\/(start|stop)$/);
  if (action && req.method === "POST") {
    const svc = findService(decodeURIComponent(action[1]));
    if (!svc) return json(res, 404, { error: "service not found" });
    if (action[2] === "start") {
      if (await portOpen(svc.port)) return json(res, 200, { ok: true, alreadyRunning: true });
      return json(res, 200, startService(svc));
    }
    return json(res, 200, await stopService(svc));
  }

  if (p === "/admin/local-comfyui/defaults" && req.method === "GET") {
    try {
      const defaults = await describeNextLocalComfy();
      return json(res, 200, { ok: true, ...defaults });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/services" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    if (!["local-comfyui", "local-comfyui-2"].includes(body.template)) {
      return json(res, 400, { error: "只支持添加本地 ComfyUI" });
    }
    try {
      if (body.template === "local-comfyui-2" && !body.installDir && body.port === undefined) {
        const existing = findService("comfyui-2");
        if (existing) return json(res, 200, { ok: true, service: existing, created: false });
        if (await portOpen(8189)) {
          const owner = services().find((svc) => Number(svc.port) === 8189);
          throw new Error(owner ? `端口 8189 已被 ${owner.name} 占用` : "端口 8189 已被其他程序占用");
        }
        const result = createSecondComfyService();
        return json(res, 200, { ok: true, ...result });
      }

      const defaults = await describeNextLocalComfy();
      const port = body.port === undefined || body.port === "" ? defaults.port : Number(body.port);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        throw new Error("端口必须是 1024-65535 之间的整数");
      }
      if (await portOpen(port)) {
        const owner = services().find((svc) => Number(svc.port) === port);
        throw new Error(owner ? `端口 ${port} 已被 ${owner.name} 占用` : `端口 ${port} 已被其他程序占用`);
      }
      const result = createLocalComfyService({
        ordinal: defaults.ordinal,
        installDir: body.installDir || defaults.installDir,
        port,
      });
      return json(res, 200, { ok: true, ...result });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/detect" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    try {
      return json(res, 200, { ok: true, ...scanPaths(body.dir) });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const patch = p.match(/^\/admin\/services\/([^/]+)$/);
  if (patch && req.method === "PATCH") {
    const svc = findService(decodeURIComponent(patch[1]));
    if (!svc) return json(res, 404, { error: "service not found" });
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    const wasRunning = await portOpen(svc.port);
    const before = JSON.parse(JSON.stringify(svc));

    try {
      let nextUrl = svc.url;
      if (body.url !== undefined) nextUrl = normalizeBaseUrl(body.url);
      else if (body.port !== undefined) {
        const parsed = new URL(svc.url);
        parsed.port = String(Number(body.port));
        nextUrl = normalizeBaseUrl(parsed.toString());
      }
      if (body.url !== undefined || body.port !== undefined) {
        const nextPort = portOfUrl(nextUrl);
        if (svc.fixedPort && nextPort !== svc.port) {
          return json(res, 400, { error: `${svc.name} 的端口固定，不能修改` });
        }
        svc.url = nextUrl;
        svc.port = nextPort;
      }
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }

    if (body.parallel !== undefined && svc.kind === "llm") {
      const parallel = Number(body.parallel);
      if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8) {
        return json(res, 400, { error: "并行数必须是 1-8 的整数" });
      }
      svc.parallel = parallel;
    }
    if (body.autoStart !== undefined) svc.autoStart = !!body.autoStart;
    if (body.weight !== undefined) {
      const weight = Number(body.weight);
      if (!Number.isFinite(weight) || weight < 0.1 || weight > 100) {
        return json(res, 400, { error: "权重必须在 0.1-100 之间" });
      }
      svc.weight = weight;
    }
    if (body.maxConcurrency !== undefined) {
      const maxConcurrency = Number(body.maxConcurrency);
      if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 16) {
        return json(res, 400, { error: "最大并发必须是 1-16 的整数" });
      }
      svc.maxConcurrency = maxConcurrency;
    }
    try {
      if (body.installDir !== undefined && svc.kind === "comfy") {
        const spec = deriveComfySpec(body.installDir, body.dataDir);
        svc.installDir = String(body.installDir || "").trim().replace(/[\\/]+$/, "");
        svc.launch = { ...(svc.launch || {}), ...spec };
        if (!svc.launch.log) svc.launch.log = path.join(DIR, `${svc.id}.log`);
        if (!svc.launch.errLog) svc.launch.errLog = path.join(DIR, `${svc.id}.err.log`);
      }
      if (body.launch !== undefined) {
        const spec = body.launch || {};
        const exe = String(spec.exe || "").trim();
        const cwd = String(spec.cwd || "").trim();
        const args = Array.isArray(spec.args) ? spec.args.map((item) => String(item)) : [];
        if (!exe) throw new Error("启动程序不能为空");
        if (!path.isAbsolute(exe)) throw new Error("启动程序要填绝对路径，例如 D:\\llama.cpp\\llama-server.exe");
        if (!fileExists(exe)) throw new Error(`启动程序不存在：${exe}`);
        if (cwd && !path.isAbsolute(cwd)) throw new Error("工作目录要填绝对路径");
        if (cwd && !fileExists(cwd)) throw new Error(`工作目录不存在：${cwd}`);
        svc.launch = { ...(svc.launch || {}), exe, cwd: cwd || path.dirname(exe), args };
        if (!svc.launch.log) svc.launch.log = path.join(DIR, `${svc.id}.log`);
        if (!svc.launch.errLog) svc.launch.errLog = path.join(DIR, `${svc.id}.err.log`);
      }
      if (body.start !== undefined) {
        const start = String(body.start || "").trim();
        if (!start) delete svc.start;
        else {
          if (!path.isAbsolute(start)) throw new Error("启动脚本要填绝对路径");
          if (!fileExists(start)) throw new Error(`启动脚本不存在：${start}`);
          svc.start = start;
        }
      }
      if (body.stop !== undefined) {
        const stop = String(body.stop || "").trim();
        if (!stop) delete svc.stop;
        else {
          if (!path.isAbsolute(stop)) throw new Error("停止脚本要填绝对路径");
          if (!fileExists(stop)) throw new Error(`停止脚本不存在：${stop}`);
          svc.stop = stop;
        }
      }
      if (body.gpuIndex !== undefined && (svc.kind === "comfy" || svc.kind === "llm")) {
        if (body.gpuIndex === null || body.gpuIndex === "") {
          delete svc.gpuIndex;
          delete svc.requireGpu;
          if (svc.launch?.env) {
            const env = { ...svc.launch.env };
            delete env.CUDA_VISIBLE_DEVICES;
            svc.launch.env = env;
          }
        } else {
          const index = Number(body.gpuIndex);
          if (!Number.isInteger(index) || index < 0 || index > 15) throw new Error("GPU 槽位要填 0-15 的整数");
          svc.gpuIndex = index;
          svc.requireGpu = index > 0;
          if (svc.launch) {
            svc.launch.env = { ...(svc.launch.env || {}), CUDA_VISIBLE_DEVICES: String(index) };
          }
        }
      }
    } catch (err) {
      for (const key of Object.keys(svc)) delete svc[key];
      Object.assign(svc, before);
      return json(res, 400, { error: String(err?.message || err) });
    }
    saveConfig();
    return json(res, 200, { ok: true, service: svc, restartRequired: wasRunning || (await portOpen(svc.port)) });
  }

  const nodeFiles = p.match(/^\/admin\/nodes\/([^/]+)\/open-files$/);
  if (nodeFiles && req.method === "POST") {
    const id = decodeURIComponent(nodeFiles[1]);
    const node = allComfyNodes().find((item) => item.id === id) || findExtraNode(id);
    if (!node) return json(res, 404, { error: "node not found" });
    try {
      const target = folderTargetForNode(node);
      const dry = url.searchParams.get("dry") === "1";
      if (!dry) await openFolderInExplorer(target);
      return json(res, 200, { ok: true, path: target, dry });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (p === "/admin/nodes" && req.method === "POST") {
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    try {
      const node = nodeDraft(body);
      if (node.id === "local-comfyui") throw new Error("该节点 ID 是保留的");
      config.comfyNodes.push(node);
      saveConfig();
      return json(res, 200, { ok: true, node });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  const nodePatch = p.match(/^\/admin\/nodes\/([^/]+)$/);
  if (nodePatch && req.method === "PATCH") {
    const id = decodeURIComponent(nodePatch[1]);
    const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    const managedNode = findManagedNode(id);
    if (managedNode) {
      try {
        const weight = Number(body.weight);
        if (!Number.isFinite(weight) || weight < 0.1 || weight > 100) {
          throw new Error("权重必须在 0.1-100 之间");
        }
        const svc = findService(managedNode.serviceId);
        if (!svc) throw new Error("没有找到 ComfyUI 服务");
        svc.weight = weight;
        if (body.maxConcurrency !== undefined) {
          const maxConcurrency = Number(body.maxConcurrency);
          if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 16) {
            throw new Error("最大并发必须是 1-16 的整数");
          }
          svc.maxConcurrency = maxConcurrency;
        }
        saveConfig();
        return json(res, 200, { ok: true, node: comfyNodeFromService(svc) });
      } catch (err) {
        return json(res, 400, { error: String(err?.message || err) });
      }
    }
    const node = findExtraNode(id);
    if (!node) return json(res, 404, { error: "node not found" });
    try {
      Object.assign(node, nodeDraft(body, node));
      saveConfig();
      return json(res, 200, { ok: true, node });
    } catch (err) {
      return json(res, 400, { error: String(err?.message || err) });
    }
  }

  if (nodePatch && req.method === "DELETE") {
    const id = decodeURIComponent(nodePatch[1]);
    if (id === "local-comfyui") return json(res, 400, { error: "本机节点不能删除" });
    const index = extraNodes().findIndex((node) => node.id === id);
    if (index < 0) return json(res, 404, { error: "node not found" });
    config.comfyNodes.splice(index, 1);
    saveConfig();
    return json(res, 200, { ok: true });
  }

  return json(res, 404, { error: "not found" });
}

// ---------- HTTP 入口 ----------

const server = http.createServer(async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,PUT,DELETE,OPTIONS");
  res.setHeader("Access-Control-Allow-Private-Network", "true");

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    return res.end();
  }

  const url = new URL(req.url, `http://${req.headers.host || `${HOST}:${PORT}`}`);
  const p = url.pathname;

  try {
    if (p === "/health") {
      return json(res, 200, {
        ok: true,
        manager: true,
        services: services().map((svc) => ({
          id: svc.id,
          url: svc.url,
          local: isLocalUrl(svc.url),
        })),
        comfyNodes: allComfyNodes().map((node) => ({ id: node.id, url: node.url })),
      });
    }

    if (p.startsWith("/admin/")) return await handleAdmin(req, res, url);

    return json(res, 404, { error: "not found", path: p });
  } catch (err) {
    return json(res, 500, { error: String(err?.message || err) });
  }
});

// 浏览器会复用 localhost 的长连接；Node 默认 keepAliveTimeout 只有 5 秒，
// 轮询请求偶尔会撞上服务端关闭空闲连接的瞬间，表现为一次 failed to fetch，
// 下一次轮询又自动恢复。把空闲连接保持时间拉长到 65 秒，避开这个竞态。
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

server.listen(PORT, HOST, () => {
  console.log(`[service-manager] listening on http://${HOST}:${PORT}`);
  if (config.dispatcher?.enabled !== false && !dispatcher) {
    dispatcher = createDispatcher({
      config: config.dispatcher,
      baseDir: path.resolve(DIR, ".."),
      getNodes: () => allComfyNodes(),
      probeNode: (node) => probeComfyNode(node),
      log: (...args) => console.log("[dispatcher]", ...args),
    });
    dispatcher.start().catch((err) => {
      console.error(`[dispatcher] failed to start: ${err?.message || err}`);
    });
  }
  setTimeout(() => {
    autoStartServices().catch((err) =>
      console.error(`[service-manager] auto start failed: ${err?.message || err}`),
    );
  }, 800);
});

server.on("error", (err) => {
  console.error(`[service-manager] failed: ${err.message}`);
  process.exit(1);
});
