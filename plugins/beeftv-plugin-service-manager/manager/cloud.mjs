// 优云智算 Compshare 实例 API（V1.0）
// - PublicKey / PrivateKey 只保存在本机 secrets 文件，不进入 status / config 接口
// - 使用 UCloud OpenAPI v1 签名：参数名排序后拼接 key+value，末尾追加 PrivateKey，SHA1 hex
// - 只做实例查询、开机、关机；不删除实例，不上传密钥到任何第三方

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const DEFAULT_API_BASE = "https://api.compshare.cn";
const CACHE_TTL_MS = 12_000;
const TOKEN_CACHE_MS = 10 * 60 * 1000;
const STATE_LABELS = {
  Running: "运行中",
  Stopped: "已关机",
  Starting: "启动中",
  Stopping: "关机中",
  Install: "安装中",
  Rebooting: "重启中",
};

function clean(value) {
  return String(value ?? "").trim();
}

function maskKey(value) {
  const text = clean(value);
  if (!text) return "";
  if (text.length <= 8) return "••••••••";
  return `${text.slice(0, 4)}••••••••${text.slice(-4)}`;
}

function readSecrets(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return {
      publicKey: clean(data.publicKey),
      privateKey: clean(data.privateKey),
    };
  } catch {
    return { publicKey: "", privateKey: "" };
  }
}

function writeSecrets(file, secrets) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(secrets, null, 2), { encoding: "utf8", mode: 0o600 });
}

function signValue(value) {
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) return value.join(",");
  return String(value ?? "");
}

function stateLabel(state) {
  return STATE_LABELS[state] || state || "未知";
}

function parseCpuLine(line) {
  const fields = String(line || "").trim().split(/\s+/).slice(1).map(Number);
  if (fields.length < 4 || fields.some((n) => !Number.isFinite(n))) return null;
  const idle = fields[3] + (fields[4] || 0);
  const total = fields.slice(0, 8).reduce((sum, n) => sum + n, 0);
  return { idle, total };
}

function parseNetDev(lines) {
  let rx = 0;
  let tx = 0;
  for (const line of lines) {
    const match = String(line).match(/^\s*([^:]+):\s*(.+)$/);
    if (!match || match[1].trim() === "lo") continue;
    const fields = match[2].trim().split(/\s+/).map(Number);
    if (fields.length < 9) continue;
    rx += Number(fields[0]) || 0;
    tx += Number(fields[8]) || 0;
  }
  return { rx, tx };
}

function parseLinuxMetrics(text) {
  const result = {
    cpu1: null,
    cpu2: null,
    memTotalKB: 0,
    memAvailableKB: 0,
    net1: { rx: 0, tx: 0 },
    net2: { rx: 0, tx: 0 },
    gpuLines: [],
  };
  let section = "";
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (["CPU1", "MEM", "NET1", "CPU2", "NET2", "GPU"].includes(line)) {
      section = line;
      continue;
    }
    if (section === "CPU1") result.cpu1 = parseCpuLine(line);
    else if (section === "CPU2") result.cpu2 = parseCpuLine(line);
    else if (section === "MEM") {
      const match = line.match(/^(MemTotal|MemAvailable):\s+(\d+)/);
      if (match) {
        if (match[1] === "MemTotal") result.memTotalKB = Number(match[2]);
        else result.memAvailableKB = Number(match[2]);
      }
    } else if (section === "NET1") {
      const one = parseNetDev([line]);
      result.net1.rx += one.rx;
      result.net1.tx += one.tx;
    } else if (section === "NET2") {
      const one = parseNetDev([line]);
      result.net2.rx += one.rx;
      result.net2.tx += one.tx;
    } else if (section === "GPU") {
      const fields = line.split(",").map((part) => part.trim());
      if (fields.length >= 3) {
        const util = Number(fields[0]);
        const used = Number(fields[1]);
        const total = Number(fields[2]);
        if (Number.isFinite(util) && Number.isFinite(used) && Number.isFinite(total)) {
          result.gpuLines.push({ util, used, total, name: fields[3] || "" });
        }
      }
    }
  }
  return result;
}

function metricsCommand() {
  return [
    "LC_ALL=C sh -lc '",
    "echo CPU1; grep \"^cpu \" /proc/stat; ",
    "echo MEM; grep -E \"^(MemTotal|MemAvailable):\" /proc/meminfo; ",
    "echo NET1; cat /proc/net/dev; ",
    "sleep 1; ",
    "echo CPU2; grep \"^cpu \" /proc/stat; ",
    "echo NET2; cat /proc/net/dev; ",
    "echo GPU; nvidia-smi --query-gpu=utilization.gpu,memory.used,memory.total,name --format=csv,noheader,nounits 2>/dev/null || true",
    "'",
  ].join("");
}

function parseSshTarget(command, fallback = {}) {
  const text = clean(command);
  const hostMatch = text.match(/(?:^|\s)([A-Za-z0-9._-]+)@([A-Za-z0-9.:-]+)/);
  const portMatch = text.match(/(?:^|\s)-p\s+(\d{1,5})(?:\s|$)/);
  return {
    user: hostMatch?.[1] || clean(fallback.user) || "root",
    port: Number(portMatch?.[1] || fallback.port || 22),
  };
}

function saneToken(raw) {
  const lines = String(raw ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^["']|["']$/g, ""))
    .filter(Boolean);
  const token = lines.length ? lines[lines.length - 1] : "";
  if (!token) throw new Error("SSH 返回为空，没有读到 /root/.yanhuo/token");
  if (token.length > 512) throw new Error("读到的 Token 过长，请确认 /root/.yanhuo/token 内容");
  if (/[\s]/.test(token)) throw new Error("Token 中包含空白字符，已拒绝写入");
  return token;
}

function tokenUrlFor(instance, token) {
  const base = clean(instance?.comfyUrl) || (instance?.publicIp ? `http://${instance.publicIp}:8188` : "");
  if (!base) throw new Error("实例没有 ComfyUI 地址，无法生成 Token 链接");
  const url = new URL(base);
  url.searchParams.set("token", token);
  return url.toString();
}

function sshBinary() {
  const custom = clean(process.env.BEEFTV_SSH_BIN);
  if (custom) return custom;
  if (process.platform === "win32") {
    const bundled = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "OpenSSH", "ssh.exe");
    if (fs.existsSync(bundled)) return bundled;
  }
  return "ssh";
}

function defaultSshRunner(args, timeoutMs = 15_000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(sshBinary(), args, {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      reject(new Error(`无法启动 ssh：${err?.message || err}`));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(reject, new Error(`SSH 密钥获取超时（${Math.round(timeoutMs / 1000)}s）`));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", (err) => finish(reject, new Error(`无法启动 ssh：${err?.message || err}`)));
    child.on("close", (code) => {
      if (code === 0) finish(resolve, { stdout, stderr });
      else finish(reject, new Error(clean(stderr) || `SSH 退出码 ${code}`));
    });
  });
}

function publicIpOf(raw) {
  const ips = Array.isArray(raw?.IPSet) ? raw.IPSet : [];
  const ip = ips.map((item) => clean(item?.IP)).find(Boolean) || "";
  return ip;
}

function softwareOf(raw) {
  const list = Array.isArray(raw?.Softwares) ? raw.Softwares : [];
  return list.map((item) => ({
    name: clean(item?.Name || item?.SoftwareName),
    port: Number(item?.Port || 0),
    url: clean(item?.Url || item?.URL),
  }));
}

function mapInstance(raw) {
  const ip = publicIpOf(raw);
  const softwares = softwareOf(raw);
  const comfy = softwares.find((item) => /comfy/i.test(`${item.name} ${item.url}`)) || null;
  const comfyUrl = comfy?.url || (ip ? `http://${ip}:8188` : "");
  return {
    id: clean(raw?.UHostId),
    name: clean(raw?.Name) || "未命名实例",
    state: clean(raw?.State),
    stateLabel: stateLabel(raw?.State),
    region: clean(raw?.Region),
    zone: clean(raw?.Zone),
    cpu: Number(raw?.CPU || 0),
    memoryMB: Number(raw?.Memory || 0),
    gpu: Number(raw?.GPU || 0),
    gpuType: clean(raw?.GpuType),
    osType: clean(raw?.OsType),
    imageName: clean(raw?.CompShareImageName),
    chargeType: clean(raw?.ChargeType),
    publicIp: ip,
    ips: Array.isArray(raw?.IPSet) ? raw.IPSet.map((item) => clean(item?.IP)).filter(Boolean) : [],
    sshCommand: clean(raw?.SshLoginCommand),
    comfyUrl,
    softwares,
    price: Number(raw?.InstancePrice || 0),
    expireTime: Number(raw?.ExpireTime || 0),
    schedulerStopTime: Number(raw?.SchedulerStopTime || 0),
    supportWithoutGpuStart:
      raw?.SupportWithoutGpuStart == null
        ? true
        : !["false", "0"].includes(String(raw.SupportWithoutGpuStart).toLowerCase()),
    isSpot: !!raw?.IsSpot,
    isExpire: clean(raw?.IsExpire),
  };
}

export function createCloudManager({ config, saveConfig, secretsPath, sshRunner = null }) {
  const cloudConfig = () => {
    if (!config.cloud || typeof config.cloud !== "object") config.cloud = {};
    const cloud = config.cloud;
    if (!cloud.provider) cloud.provider = "compshare";
    if (!cloud.apiBase) cloud.apiBase = DEFAULT_API_BASE;
    if (!cloud.region) cloud.region = "cn-wlcb";
    if (!cloud.zone) cloud.zone = "";
    if (!cloud.projectId) cloud.projectId = "";
    if (cloud.autoManage === undefined) cloud.autoManage = false;
    if (!cloud.ssh || typeof cloud.ssh !== "object") cloud.ssh = {};
    if (!cloud.ssh.user) cloud.ssh.user = "root";
    if (!Number.isFinite(Number(cloud.ssh.port))) cloud.ssh.port = 22;
    if (!cloud.ssh.keyPath) cloud.ssh.keyPath = "";
    return cloud;
  };

  cloudConfig();

  let secrets = readSecrets(secretsPath);
  let cache = { instances: [], updatedAt: 0, error: "" };
  let loading = null;
  const tokenCache = new Map();
  const metricsCache = new Map();
  const metricsLoading = new Map();

  function configured() {
    return Boolean(secrets.publicKey && secrets.privateKey);
  }

  function withTokenMeta(instance) {
    const token = instance.state === "Running" && instance.publicIp ? tokenCache.get(instance.id) : null;
    return {
      ...instance,
      tokenAvailable: Boolean(token),
      tokenUpdatedAt: token?.fetchedAt || 0,
    };
  }

  function status() {
    const cloud = cloudConfig();
    return {
      provider: cloud.provider,
      apiBase: cloud.apiBase,
      region: cloud.region,
      zone: cloud.zone,
      projectId: cloud.projectId,
      autoManage: !!cloud.autoManage,
      ssh: {
        user: cloud.ssh.user,
        port: Number(cloud.ssh.port || 22),
        keyPath: cloud.ssh.keyPath || "",
      },
      configured: configured(),
      publicKeyMasked: maskKey(secrets.publicKey),
      hasPrivateKey: Boolean(secrets.privateKey),
      instances: cache.instances.map(withTokenMeta),
      lastSyncAt: cache.updatedAt,
      lastError: cache.error,
    };
  }

  function updateConfig(body = {}) {
    const cloud = cloudConfig();
    let credentialsChanged = false;
    let scopeChanged = false;
    let sshChanged = false;

    if (body.clearCredentials) {
      secrets = { publicKey: "", privateKey: "" };
      writeSecrets(secretsPath, secrets);
      credentialsChanged = true;
    } else {
      let changed = false;
      if (clean(body.publicKey) && clean(body.publicKey) !== secrets.publicKey) {
        secrets.publicKey = clean(body.publicKey);
        changed = true;
      }
      if (clean(body.privateKey) && clean(body.privateKey) !== secrets.privateKey) {
        secrets.privateKey = clean(body.privateKey);
        changed = true;
      }
      if (changed) {
        writeSecrets(secretsPath, secrets);
        credentialsChanged = true;
      }
    }

    if (body.region !== undefined) {
      const region = clean(body.region) || "cn-wlcb";
      if (region !== cloud.region) scopeChanged = true;
      cloud.region = region;
    }
    if (body.zone !== undefined) {
      const zone = clean(body.zone);
      if (zone !== cloud.zone) scopeChanged = true;
      cloud.zone = zone;
    }
    if (body.projectId !== undefined) {
      const projectId = clean(body.projectId);
      if (projectId !== cloud.projectId) scopeChanged = true;
      cloud.projectId = projectId;
    }
    if (body.autoManage !== undefined) cloud.autoManage = !!body.autoManage;
    if (body.ssh && typeof body.ssh === "object") {
      if (body.ssh.user !== undefined) {
        const user = clean(body.ssh.user) || "root";
        if (user !== cloud.ssh.user) sshChanged = true;
        cloud.ssh.user = user;
      }
      if (body.ssh.port !== undefined) {
        const port = Number(body.ssh.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SSH 端口必须是 1-65535 的整数");
        if (port !== Number(cloud.ssh.port)) sshChanged = true;
        cloud.ssh.port = port;
      }
      if (body.ssh.keyPath !== undefined) {
        const keyPath = clean(body.ssh.keyPath);
        if (keyPath !== cloud.ssh.keyPath) sshChanged = true;
        cloud.ssh.keyPath = keyPath;
      }
    }
    if (credentialsChanged || scopeChanged) cache = { instances: [], updatedAt: 0, error: "" };
    if (credentialsChanged || sshChanged) tokenCache.clear();
    saveConfig();
    return status();
  }

  async function callApi(action, params = {}) {
    if (!configured()) throw new Error("请先保存优云 AccessKey ID 和 Secret AccessKey");
    const cloud = cloudConfig();
    const request = {
      Action: action,
      PublicKey: secrets.publicKey,
      ...params,
    };
    const keys = Object.keys(request).sort();
    const signText = keys.map((key) => key + signValue(request[key])).join("") + secrets.privateKey;
    const signature = crypto.createHash("sha1").update(signText, "utf8").digest("hex");
    const body = JSON.stringify({ ...request, Signature: signature });

    let response;
    try {
      response = await fetch(cloud.apiBase || DEFAULT_API_BASE, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(25_000),
      });
    } catch (err) {
      throw new Error(`请求优云 API 失败：${err?.message || err}`);
    }

    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`优云 API 返回非 JSON（HTTP ${response.status}）`);
    }
    if (!response.ok) {
      throw new Error(data?.Message || `优云 API HTTP ${response.status}`);
    }
    if (Number(data?.RetCode) !== 0) {
      const error = new Error(`${data?.Message || "优云 API 返回错误"}（RetCode ${data?.RetCode}）`);
      error.code = Number(data?.RetCode) || 0;
      error.apiMessage = clean(data?.Message);
      throw error;
    }
    return data;
  }

  function baseParams() {
    const cloud = cloudConfig();
    const params = {};
    if (cloud.region) params.Region = cloud.region;
    if (cloud.zone) params.Zone = cloud.zone;
    if (cloud.projectId) params.ProjectId = cloud.projectId;
    return params;
  }

  async function fetchAllInstances() {
    const all = [];
    let offset = 0;
    for (let page = 0; page < 10; page += 1) {
      const data = await callApi("DescribeCompShareInstance", {
        ...baseParams(),
        Limit: 100,
        Offset: offset,
        IncludeShareBandwidth: true,
      });
      const rows = Array.isArray(data?.UHostSet) ? data.UHostSet : [];
      all.push(...rows);
      const total = Number(data?.TotalCount || 0);
      offset += rows.length;
      if (!rows.length || offset >= total) break;
    }
    return all.map(mapInstance);
  }

  async function listInstances({ refresh = false } = {}) {
    const now = Date.now();
    if (!refresh && cache.instances.length && now - cache.updatedAt < CACHE_TTL_MS) {
      return { ...status(), cached: true };
    }
    if (loading) return loading;
    loading = (async () => {
      try {
        const instances = await fetchAllInstances();
        cache = { instances, updatedAt: Date.now(), error: "" };
        return { ...status(), cached: false };
      } catch (err) {
        cache.error = String(err?.message || err);
        throw err;
      } finally {
        loading = null;
      }
    })();
    return loading;
  }

  async function refreshOne(id) {
    const instances = await fetchAllInstances();
    const inst = instances.find((item) => item.id === id);
    if (!inst) throw new Error("实例不存在或当前密钥无权访问");
    cache = { instances, updatedAt: Date.now(), error: "" };
    return inst;
  }

  async function action(id, kind, options = {}) {
    const existing = cache.instances.find((item) => item.id === id);
    const inst = existing || (await refreshOne(id));
    if (!inst.zone) throw new Error("实例缺少可用区信息，请先刷新实例列表");
    const withoutGpuSpec = kind === "start" ? String(options.withoutGpuSpec || "").trim().toUpperCase() : "";
    if (withoutGpuSpec && !["A", "B"].includes(withoutGpuSpec)) {
      throw new Error("无卡启动规格只能是 A（2核4G）或 B（8核16G）");
    }
    const params = {
      Region: inst.region || cloudConfig().region || "cn-wlcb",
      Zone: inst.zone,
      UHostId: inst.id,
    };
    if (withoutGpuSpec) params.WithoutGpuSpec = withoutGpuSpec;
    await callApi(kind === "start" ? "StartCompShareInstance" : "StopCompShareInstance", params);
    const nextState = kind === "start" ? "Starting" : "Stopping";
    tokenCache.delete(inst.id);
    metricsCache.delete(inst.id);
    cache.instances = cache.instances.map((item) =>
      item.id === inst.id
        ? { ...item, state: nextState, stateLabel: withoutGpuSpec ? "无卡启动中" : stateLabel(nextState) }
        : item,
    );
    cache.updatedAt = Date.now();
    return { ok: true, withoutGpuSpec: withoutGpuSpec || undefined, instance: cache.instances.find((item) => item.id === inst.id) || inst };
  }

  async function readToken(id, { force = true } = {}) {
    const inst = cache.instances.find((item) => item.id === id) || (await refreshOne(id));
    if (inst.state !== "Running") throw new Error("实例还没有运行，先开机并等 ComfyUI 就绪");
    if (!inst.publicIp) throw new Error("实例没有公网 IP，无法通过 SSH 获取密钥");

    const cached = tokenCache.get(id);
    if (!force && cached && Date.now() - cached.fetchedAt < TOKEN_CACHE_MS) {
      return {
        ok: true,
        cached: true,
        token: cached.token,
        openUrl: cached.openUrl,
        jupyterUrl: cached.jupyterUrl || "",
        jupyterError: "",
        fetchedAt: cached.fetchedAt,
        instance: withTokenMeta(inst),
        ssh: { ...parseSshTarget(inst.sshCommand, cloudConfig().ssh) },
      };
    }

    const ssh = parseSshTarget(inst.sshCommand, cloudConfig().ssh);
    const args = [
      "-o",
      "BatchMode=yes",
      "-o",
      "StrictHostKeyChecking=accept-new",
      "-o",
      "ConnectTimeout=8",
      "-o",
      "LogLevel=ERROR",
      "-p",
      String(ssh.port),
    ];
    const keyPath = clean(cloudConfig().ssh.keyPath);
    if (keyPath) args.push("-i", keyPath);
    args.push(`${ssh.user}@${inst.publicIp}`, "cat /root/.yanhuo/token");

    let output;
    try {
      output = sshRunner ? await sshRunner(args) : await defaultSshRunner(args);
    } catch (err) {
      throw new Error(
        `SSH 密钥获取失败：${String(err?.message || err).trim() || "请检查 SSH 私钥和实例防火墙"}；可在「SSH 设置」检查私钥路径和端口`,
      );
    }
    const stdout = typeof output === "string" ? output : output?.stdout || "";
    const token = saneToken(stdout);
    const openUrl = tokenUrlFor(inst, token);
    const fetchedAt = Date.now();
    let jupyterUrl = "";
    let jupyterError = "";
    try {
      const software = await softwareUrl(id, "JupyterLab");
      jupyterUrl = software.url;
    } catch (err) {
      jupyterError = String(err?.message || err);
    }
    tokenCache.set(id, { token, openUrl, jupyterUrl, fetchedAt });
    return {
      ok: true,
      cached: false,
      token,
      openUrl,
      jupyterUrl,
      jupyterError,
      fetchedAt,
      instance: withTokenMeta(inst),
      ssh,
    };
  }

  async function softwareUrl(id, software = "JupyterLab") {
    const inst = cache.instances.find((item) => item.id === id) || (await refreshOne(id));
    if (inst.state !== "Running") throw new Error("实例还没有运行，先开机再打开 JupyterLab");
    const name = clean(software) || "JupyterLab";
    if (!/^[A-Za-z0-9_-]+$/.test(name)) throw new Error("软件名称格式不正确");
    const data = await callApi("GetSoftwareURL", {
      Region: inst.region || cloudConfig().region || "cn-wlcb",
      UHostId: inst.id,
      Software: name,
    });
    const url = clean(data?.URL);
    if (!url) throw new Error("优云没有返回软件访问地址");
    return { ok: true, url, software: name, instance: withTokenMeta(inst) };
  }

  async function metrics(id, { force = false } = {}) {
    const inst = cache.instances.find((item) => item.id === id) || (await refreshOne(id));
    const base = {
      id: inst.id,
      region: inst.region,
      zone: inst.zone,
      sampledAt: Date.now(),
      source: "ssh",
    };
    if (inst.state !== "Running") {
      return { ...base, available: false, reason: "instance_not_running" };
    }
    if (!inst.publicIp) {
      return { ...base, available: false, reason: "no_public_ip" };
    }
    const cached = metricsCache.get(id);
    if (!force && cached && Date.now() - cached.sampledAt < 4500) return cached;
    if (metricsLoading.has(id)) return metricsLoading.get(id);

    const task = (async () => {
      const ssh = parseSshTarget(inst.sshCommand, cloudConfig().ssh);
      const args = [
        "-o",
        "BatchMode=yes",
        "-o",
        "StrictHostKeyChecking=accept-new",
        "-o",
        "ConnectTimeout=6",
        "-o",
        "LogLevel=ERROR",
        "-p",
        String(ssh.port),
      ];
      const keyPath = clean(cloudConfig().ssh.keyPath);
      if (keyPath) args.push("-i", keyPath);
      args.push(`${ssh.user}@${inst.publicIp}`, metricsCommand());
      let output;
      try {
        output = sshRunner ? await sshRunner(args, 18_000) : await defaultSshRunner(args, 18_000);
      } catch (err) {
        return {
          ...base,
          available: false,
          error: `SSH 读取云端状态失败：${String(err?.message || err).trim()}`,
        };
      }
      const stdout = typeof output === "string" ? output : output?.stdout || "";
      const parsed = parseLinuxMetrics(stdout);
      const cpu1 = parsed.cpu1;
      const cpu2 = parsed.cpu2;
      const cpuPercent =
        cpu1 && cpu2 && cpu2.total > cpu1.total
          ? Math.round((1 - (cpu2.idle - cpu1.idle) / (cpu2.total - cpu1.total)) * 1000) / 10
          : null;
      const memoryTotalMB = parsed.memTotalKB ? Math.round(parsed.memTotalKB / 1024) : null;
      const memoryUsedMB =
        parsed.memTotalKB && parsed.memAvailableKB
          ? Math.round((parsed.memTotalKB - parsed.memAvailableKB) / 1024)
          : null;
      const memoryPercent =
        parsed.memTotalKB && parsed.memAvailableKB
          ? Math.round((1 - parsed.memAvailableKB / parsed.memTotalKB) * 1000) / 10
          : null;
      const gpuCount = parsed.gpuLines.length;
      const gpuPercent = gpuCount
        ? Math.round(
            (parsed.gpuLines.reduce((sum, item) => sum + item.util, 0) / gpuCount) * 10,
          ) / 10
        : null;
      const gpuUsed = parsed.gpuLines.reduce((sum, item) => sum + item.used, 0);
      const gpuTotal = parsed.gpuLines.reduce((sum, item) => sum + item.total, 0);
      const data = {
        ...base,
        available: true,
        cpuPercent,
        memoryPercent,
        memoryUsedMB,
        memoryTotalMB,
        networkRxBps: Math.max(0, parsed.net2.rx - parsed.net1.rx),
        networkTxBps: Math.max(0, parsed.net2.tx - parsed.net1.tx),
        gpuPercent,
        gpuMemoryPercent: gpuTotal ? Math.round((gpuUsed / gpuTotal) * 1000) / 10 : null,
        gpuCount,
        gpuName: parsed.gpuLines[0]?.name || "",
        sampledAt: Date.now(),
      };
      metricsCache.set(id, data);
      return data;
    })();
    metricsLoading.set(id, task);
    try {
      return await task;
    } finally {
      metricsLoading.delete(id);
    }
  }

  return {
    status,
    updateConfig,
    test: async () => {
      const data = await callApi("DescribeCompShareInstance", {
        ...baseParams(),
        Limit: 1,
        Offset: 0,
      });
      return { ok: true, total: Number(data?.TotalCount || 0) };
    },
    listInstances,
    start: (id, options) => action(id, "start", options),
    stop: (id) => action(id, "stop"),
    refreshOne,
    readToken,
    softwareUrl,
    metrics,
  };
}
