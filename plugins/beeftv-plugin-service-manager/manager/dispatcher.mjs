// BeefTV ComfyUI 任务分发器（V1.0）
// 监听一个独立的 ComfyUI 兼容入口（默认 127.0.0.1:18090）：
// - 接收 /prompt，把任务排入调度队列
// - 按在线、队列、延迟、权重、最大并发选择节点
// - 把本机参考图 / 视频 / 音频先上传到目标节点，再改写 LoadImage 等素材输入后提交
// - 轮询节点 /history，下载输出到 data/dispatch/<jobId>/，并把输出改写为本地 /view 地址
// 不负责模型服务的启动/停止；节点来自管理器的 ComfyUI 节点列表。

import http from "node:http";
import fs from "node:fs";
import path from "node:path";

const ACTIVE_STATUSES = new Set(["pending", "submitting", "queued", "running"]);
const TERMINAL_STATUSES = new Set(["completed", "failed", "canceled"]);

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "access-control-allow-origin": "*",
  });
  res.end(body);
}

function text(res, code, str, type = "text/plain; charset=utf-8") {
  res.writeHead(code, {
    "content-type": type,
    "content-length": Buffer.byteLength(str),
    "access-control-allow-origin": "*",
  });
  res.end(str);
}

async function readBody(req, maxBytes = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > maxBytes) {
        reject(new Error("request body too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    return res;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchJson(url, options = {}, timeoutMs = 10000) {
  try {
    const res = await fetchWithTimeout(url, options, timeoutMs);
    const raw = await res.text();
    let data = null;
    try {
      data = raw ? JSON.parse(raw) : null;
    } catch {
      data = null;
    }
    return { ok: res.ok, status: res.status, data, raw, error: "" };
  } catch (err) {
    return { ok: false, status: 0, data: null, raw: "", error: String(err?.message || err) };
  }
}

function safeName(name, fallback = "output") {
  const base = path.basename(String(name || fallback)).replace(/[^\w.\-]+/g, "_");
  return base || fallback;
}

function safeSubfolder(value) {
  const raw = String(value || "")
    .replace(/\\/g, "/")
    .replace(/^\/+|\/+$/g, "");
  if (!raw) return "";
  const parts = raw.split("/").filter(Boolean);
  if (parts.some((part) => part === "." || part === ".." || /[<>:"|?*\x00-\x1f]/.test(part))) return "";
  return parts.join("/");
}

function isInside(root, target) {
  const base = path.resolve(root);
  const resolved = path.resolve(target);
  return resolved === base || resolved.startsWith(`${base}${path.sep}`);
}

function nodeRequestUrl(node, suffix) {
  try {
    const base = new URL(String(node.url));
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
    return `${String(node.url || "").replace(/\/$/, "")}/${String(suffix).replace(/^\//, "")}`;
  }
}

function contentTypeFor(file) {
  const ext = path.extname(file).toLowerCase();
  const map = {
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
    ".avi": "video/x-msvideo",
    ".m4v": "video/mp4",
    ".wav": "audio/wav",
    ".mp3": "audio/mpeg",
    ".flac": "audio/flac",
    ".m4a": "audio/mp4",
    ".ogg": "audio/ogg",
    ".txt": "text/plain; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };
  return map[ext] || "application/octet-stream";
}

function queueEntry(job) {
  return [0, job.id, job.prompt || {}, job.extraData || { client_id: job.clientId || job.id }, []];
}

function queueHasPrompt(list, promptId) {
  return (Array.isArray(list) ? list : []).some((item) => {
    if (Array.isArray(item)) return item[1] === promptId;
    return item?.prompt_id === promptId || item?.id === promptId;
  });
}

export function createDispatcher(options = {}) {
  const {
    config = {},
    baseDir = process.cwd(),
    getNodes = () => [],
    probeNode = async () => ({ online: false }),
    log = (...args) => console.log("[dispatcher]", ...args),
  } = options;

  const host = config.host || "127.0.0.1";
  const port = Number(config.port || 18090);
  const outputRoot = path.resolve(baseDir, config.outputDir || "data/dispatch");
  const uploadDir = path.join(outputRoot, "uploads");
  const pollIntervalMs = Math.max(600, Number(config.pollIntervalMs || 1000));
  const submitTimeoutMs = Math.max(5000, Number(config.submitTimeoutMs || 30000));
  const downloadTimeoutMs = Math.max(5000, Number(config.downloadTimeoutMs || 120000));
  fs.mkdirSync(uploadDir, { recursive: true });

  const jobs = new Map();
  const pending = [];
  const nodeCache = new Map();
  let server = null;
  let timer = null;
  let ticking = false;
  let started = false;
  let lastError = "";
  let seq = 0;

  function logError(...args) {
    lastError = String(args[0] || "");
    log(...args);
  }

  function insertPending(id) {
    if (!pending.includes(id)) pending.push(id);
  }

  function removePending(id) {
    const index = pending.indexOf(id);
    if (index >= 0) pending.splice(index, 1);
  }

  function jobSummary(job) {
    const now = Date.now();
    const elapsed = job.startedAt ? (job.finishedAt || now) - job.startedAt : 0;
    return {
      id: job.id,
      clientId: job.clientId || "",
      status: job.status,
      nodeId: job.nodeId || "",
      nodeName: job.nodeName || "",
      nodeUrl: job.nodeUrl || "",
      createdAt: job.createdAt,
      submittedAt: job.submittedAt || null,
      startedAt: job.startedAt || null,
      finishedAt: job.finishedAt || null,
      elapsedMs: elapsed,
      error: job.error || "",
      outputCount: job.outputs.length,
      outputs: job.outputs.map((item) => ({ ...item })),
    };
  }

  function counts() {
    const result = {
      total: jobs.size,
      pending: 0,
      submitting: 0,
      queued: 0,
      running: 0,
      completed: 0,
      failed: 0,
      canceled: 0,
    };
    for (const job of jobs.values()) {
      if (result[job.status] !== undefined) result[job.status] += 1;
    }
    return result;
  }

  function status() {
    const list = [...jobs.values()]
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 100)
      .map(jobSummary);
    return {
      enabled: !!config.enabled,
      listening: started,
      host,
      port,
      url: `http://${host}:${port}`,
      outputDir: outputRoot,
      lastError,
      counts: counts(),
      jobs: list,
    };
  }

  function listJobs(state = "") {
    const list = [...jobs.values()]
      .filter((job) => !state || job.status === state)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(jobSummary);
    return { jobs: list, counts: counts() };
  }

  function findJob(id) {
    const direct = jobs.get(id);
    if (direct) return direct;
    for (const job of jobs.values()) {
      if (job.nodePromptId === id) return job;
    }
    return null;
  }

  function createJob(body) {
    if (!body || typeof body !== "object" || !body.prompt || typeof body.prompt !== "object") {
      throw new Error("请求体必须是 ComfyUI 格式：{ prompt: { ... }, client_id?: string }");
    }
    const id = `job-${Date.now().toString(36)}-${(seq += 1).toString(36)}`;
    const job = {
      id,
      prompt: body.prompt,
      clientId: String(body.client_id || body.clientId || ""),
      extraData: body.extra_data && typeof body.extra_data === "object" ? body.extra_data : null,
      extraPngInfo: body.extra_pnginfo && typeof body.extra_pnginfo === "object" ? body.extra_pnginfo : null,
      status: "pending",
      error: "",
      createdAt: Date.now(),
      submittedAt: null,
      startedAt: null,
      finishedAt: null,
      nodeId: "",
      nodeName: "",
      nodeUrl: "",
      nodePromptId: "",
      history: null,
      outputs: [],
      outputErrors: [],
      uploads: [],
    };
    jobs.set(id, job);
    insertPending(id);
    return job;
  }

  async function probeCached(node) {
    const key = node.id || node.url;
    const cached = nodeCache.get(key);
    if (cached && Date.now() - cached.at < 1300) return cached.value;
    let probe = { online: false, needsAuth: false, latencyMs: null, queueRunning: 0, queuePending: 0, error: "" };
    try {
      const result = await probeNode(node);
      probe = { ...probe, ...result };
    } catch (err) {
      probe = { ...probe, online: false, error: String(err?.message || err) };
    }
    const value = {
      ...probe,
      id: node.id,
      name: node.name,
      url: node.url,
      openUrl: node.openUrl || "",
      maxConcurrency: Math.max(1, Number(node.maxConcurrency || 1)),
      weight: Math.max(0.1, Number(node.weight || 1)),
      enabled: node.enabled !== false,
    };
    nodeCache.set(key, { at: Date.now(), value });
    return value;
  }

  function nodeById(id) {
    return getNodes().find((node) => node.id === id) || null;
  }

  function inflightOnNode(nodeId) {
    let count = 0;
    for (const job of jobs.values()) {
      if (job.nodeId === nodeId && ["submitting", "queued", "running"].includes(job.status)) count += 1;
    }
    return count;
  }

  function chooseAndAssign(infos) {
    const pendingJobs = pending
      .map((id) => jobs.get(id))
      .filter((job) => job && job.status === "pending");
    while (pendingJobs.length) {
      let best = null;
      for (const job of pendingJobs) {
        for (const info of infos) {
          if (!info.enabled || !info.online || info.needsAuth) continue;
          const inflight = inflightOnNode(info.id);
          const max = Math.max(1, Number(info.maxConcurrency || 1));
          if (inflight >= max) continue;
          const queueDepth = Number(info.queueRunning || 0) + Number(info.queuePending || 0);
          if (queueDepth >= max * 2) continue;
          const load = (inflight + queueDepth * 0.55) / max;
          const score = load / Math.max(0.1, Number(info.weight || 1)) + Number(info.latencyMs || 0) / 12000;
          if (!best || score < best.score) best = { job, node: info, score };
        }
      }
      if (!best) break;
      const index = pendingJobs.indexOf(best.job);
      if (index >= 0) pendingJobs.splice(index, 1);
      removePending(best.job.id);
      assign(best.job, best.node);
    }
  }

  function assign(job, node) {
    job.status = "submitting";
    job.nodeId = node.id;
    job.nodeName = node.name || node.id;
    job.nodeUrl = node.url;
    job.submittedAt = Date.now();
    job.error = "";
    removePending(job.id);
    submitJob(job, node).catch((err) => {
      failJob(job, `提交到 ${job.nodeName} 失败：${err?.message || err}`);
    });
  }

  function failJob(job, message) {
    job.status = "failed";
    job.error = String(message || "未知错误");
    job.finishedAt = Date.now();
    removePending(job.id);
    logError(`[${job.id}] ${job.error}`);
  }

  function resolveLocalAsset(value) {
    if (!value || typeof value !== "string") return null;
    const dataMatch = value.match(/^data:([^;,]+);base64,(.*)$/s);
    if (dataMatch) {
      const mime = dataMatch[1].toLowerCase();
      if (!/^(image|video|audio)\//.test(mime) && mime !== "application/octet-stream") return null;
      const ext =
        {
          "image/jpeg": "jpg",
          "image/svg+xml": "svg",
          "video/quicktime": "mov",
          "video/x-matroska": "mkv",
          "audio/mpeg": "mp3",
          "audio/wav": "wav",
        }[mime] || mime.split("/")[1] || "bin";
      const file = path.join(uploadDir, `upload-${Date.now().toString(36)}-${(seq += 1).toString(36)}.${ext}`);
      fs.writeFileSync(file, Buffer.from(dataMatch[2], "base64"));
      return file;
    }
    if (/^https?:\/\//i.test(value)) return null;
    if (path.isAbsolute(value) && fs.existsSync(value)) return value;
    const candidates = [
      path.resolve(baseDir, value),
      path.resolve(uploadDir, value),
      path.join(uploadDir, path.basename(value)),
    ];
    for (const candidate of candidates) {
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
    }
    return null;
  }

  function isAssetInputKey(key) {
    const name = String(key || "").toLowerCase();
    if (!name) return false;
    if (
      /^(image|images|mask|masks|video|videos|audio|audio_1|sound|file|files|filename|filenames|reference|references|ref|refs|init_image|input_image|input_video|reference_image|reference_images|ref_image|ref_images)$/.test(
        name,
      )
    ) {
      return true;
    }
    return (
      /(^|_)(image|images|mask|masks|video|videos|audio|sound|file|files|filename|reference|ref)(_|$)/.test(name) ||
      /(image|video|audio|mask|file)\d+$/.test(name)
    );
  }

  async function uploadAssetToNode(node, file, uploadName) {
    const buffer = fs.readFileSync(file);
    const form = new FormData();
    form.append("image", new Blob([buffer], { type: contentTypeFor(file) }), uploadName || path.basename(file));
    form.append("type", "input");
    form.append("overwrite", "true");
    const res = await fetchWithTimeout(
      `${nodeRequestUrl(node, "/upload/image")}`,
      { method: "POST", body: form },
      submitTimeoutMs,
    );
    const raw = await res.text();
    let data = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (!res.ok || !data?.name) {
      throw new Error(`节点上传素材失败 HTTP ${res.status}`);
    }
    return data;
  }

  function collectInputAssets(nodeId, value, key, parent, tasks) {
    if (typeof value === "string") {
      if (!isAssetInputKey(key)) return;
      const local = resolveLocalAsset(value);
      if (local) tasks.push({ nodeId, parent, key, local, workflowInput: key });
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((item, index) => {
        if (typeof item === "string") {
          if (!isAssetInputKey(key)) return;
          const local = resolveLocalAsset(item);
          if (local) {
            tasks.push({
              nodeId,
              parent: value,
              key: index,
              local,
              workflowInput: `${key}[${index}]`,
            });
          }
          return;
        }
        collectInputAssets(nodeId, item, key, value, tasks);
      });
      return;
    }
    if (value && typeof value === "object") {
      for (const [childKey, childValue] of Object.entries(value)) {
        collectInputAssets(nodeId, childValue, childKey, value, tasks);
      }
    }
  }

  async function preparePrompt(job, node) {
    const prepared = JSON.parse(JSON.stringify(job.prompt));
    const tasks = [];
    for (const [nodeId, entry] of Object.entries(prepared)) {
      if (!entry || typeof entry !== "object" || !entry.inputs || typeof entry.inputs !== "object") continue;
      for (const [key, value] of Object.entries(entry.inputs)) {
        collectInputAssets(nodeId, value, key, entry.inputs, tasks);
      }
    }
    for (const task of tasks) {
      const uploaded = await uploadAssetToNode(node, task.local, path.basename(task.local));
      task.parent[task.key] = uploaded.name;
      job.uploads.push({
        workflowNode: task.nodeId,
        workflowInput: task.workflowInput,
        source: path.basename(task.local),
        name: uploaded.name,
        subfolder: uploaded.subfolder || "",
      });
    }
    return prepared;
  }

  async function submitJob(job, node) {
    const prepared = await preparePrompt(job, node);
    const payload = {
      prompt: prepared,
      client_id: job.clientId || job.id,
    };
    if (job.extraData) payload.extra_data = job.extraData;
    if (job.extraPngInfo) payload.extra_pnginfo = job.extraPngInfo;
    const response = await fetchJson(
      `${nodeRequestUrl(node, "/prompt")}`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
      submitTimeoutMs,
    );
    if (!response.ok) {
      throw new Error(response.error || `节点返回 HTTP ${response.status}`);
    }
    if (response.data?.node_errors && Object.keys(response.data.node_errors).length) {
      throw new Error(`节点拒绝工作流：${JSON.stringify(response.data.node_errors).slice(0, 500)}`);
    }
    if (!response.data?.prompt_id) {
      throw new Error("节点没有返回 prompt_id");
    }
    job.nodePromptId = String(response.data.prompt_id);
    job.status = "queued";
    job.startedAt = Date.now();
    log(`[${job.id}] submitted to ${node.name || node.id}, prompt=${job.nodePromptId}`);
  }

  async function downloadOutput(job, node, item, index) {
    if (!item || !item.filename) return null;
    const sourceName = safeName(item.filename, `output-${index}`);
    const jobDir = path.join(outputRoot, job.id);
    fs.mkdirSync(jobDir, { recursive: true });
    let fileName = sourceName;
    let target = path.join(jobDir, fileName);
    let suffix = 1;
    while (fs.existsSync(target)) {
      const ext = path.extname(sourceName);
      fileName = `${path.basename(sourceName, ext)}-${suffix}${ext}`;
      target = path.join(jobDir, fileName);
      suffix += 1;
    }
    const query = new URLSearchParams({
      filename: String(item.filename),
      subfolder: String(item.subfolder || ""),
      type: String(item.type || "output"),
    });
    const res = await fetchWithTimeout(
      nodeRequestUrl(node, `/view?${query.toString()}`),
      { method: "GET" },
      downloadTimeoutMs,
    );
    if (!res.ok) throw new Error(`下载输出失败 HTTP ${res.status}`);
    const buffer = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(target, buffer);
    const relative = `${job.id}/${fileName}`;
    return {
      filename: relative,
      subfolder: "",
      type: "output",
      url: `/view?filename=${encodeURIComponent(relative)}&subfolder=&type=output`,
      bytes: buffer.length,
    };
  }

  async function persistOutputItem(job, node, targetList, item, counter) {
    if (!item || typeof item !== "object" || !item.filename) {
      targetList.push(item);
      return;
    }
    try {
      const saved = await downloadOutput(job, node, item, counter.index++);
      if (saved) {
        targetList.push({ ...item, ...saved });
        job.outputs.push(saved);
      } else {
        targetList.push(item);
      }
    } catch (err) {
      job.outputErrors.push(`${item.filename}: ${String(err?.message || err)}`);
      targetList.push(item);
    }
  }

  async function completeJob(job, node, entry) {
    const history = JSON.parse(JSON.stringify(entry || {}));
    const executionError = (() => {
      if (!history?.status) return "";
      if (history.status.status_str === "error") {
        for (const message of history.status.messages || []) {
          if (message?.[0] === "execution_error") {
            const detail = message[1] || {};
            const where = detail.node_type ? `节点 ${detail.node_type} 出错：` : "";
            return `${where}${detail.exception_message || "ComfyUI 运行失败"}`.trim();
          }
          if (message?.[0] === "execution_interrupted") return "任务在 ComfyUI 里被中断了";
        }
        return "ComfyUI 运行失败";
      }
      if (history.status.completed === false) return "ComfyUI 执行未完成";
      return "";
    })();
    job.history = history;
    if (executionError) {
      job.status = "failed";
      job.error = executionError;
      job.finishedAt = Date.now();
      logError(`[${job.id}] ${executionError}`);
      return;
    }
    const outputs = history.outputs && typeof history.outputs === "object" ? history.outputs : {};
    const wanted = Array.isArray(job.extraData?.beeftv?.outputs)
      ? new Set(job.extraData.beeftv.outputs.map((id) => String(id)))
      : null;
    const rewritten = {};
    job.outputs = [];
    job.outputErrors = [];
    const counter = { index: 0 };
    for (const [key, list] of Object.entries(outputs)) {
      // BeefTV 画布会在 extra_data.beeftv.outputs 里声明要哪几个输出节点；
      // 只下载选中的节点，避免多输出工作流把预览图、中间图也一起回传。
      if (wanted && wanted.size > 0 && !wanted.has(String(key))) continue;
      // 兼容两种历史结构：
      // 1) 旧/简化格式：outputs[nodeId] 直接是文件描述符数组；
      // 2) 标准 ComfyUI 格式：outputs[nodeId] = { images: [...], gifs: [...], audio: [...] }。
      if (Array.isArray(list)) {
        const next = [];
        rewritten[key] = next;
        for (const item of list) await persistOutputItem(job, node, next, item, counter);
        continue;
      }
      if (list && typeof list === "object") {
        const next = {};
        rewritten[key] = next;
        for (const [channel, items] of Object.entries(list)) {
          if (!Array.isArray(items)) {
            next[channel] = items;
            continue;
          }
          const nextItems = [];
          next[channel] = nextItems;
          for (const item of items) await persistOutputItem(job, node, nextItems, item, counter);
        }
        continue;
      }
      rewritten[key] = list;
    }
    history.outputs = rewritten;
    job.history = history;
    job.status = "completed";
    job.finishedAt = Date.now();
    log(`[${job.id}] completed, outputs=${job.outputs.length}`);
  }

  async function refreshJob(job, infos) {
    if (!job.nodeId || !job.nodePromptId) return;
    const node = infos.find((item) => item.id === job.nodeId) || nodeById(job.nodeId);
    if (!node?.url) {
      failJob(job, "任务所在节点已不存在");
      return;
    }
    const history = await fetchJson(
      nodeRequestUrl(node, `/history/${encodeURIComponent(job.nodePromptId)}`),
      { method: "GET" },
      5000,
    );
    if (history.ok && history.data && history.data[job.nodePromptId]) {
      await completeJob(job, node, history.data[job.nodePromptId]);
      return;
    }
    const queue = await fetchJson(nodeRequestUrl(node, "/queue"), { method: "GET" }, 5000);
    if (queue.ok && queue.data) {
      if (queueHasPrompt(queue.data.queue_running, job.nodePromptId)) {
        job.status = "running";
      } else if (queueHasPrompt(queue.data.queue_pending, job.nodePromptId)) {
        job.status = "queued";
      }
    }
  }

  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const nodes = getNodes().filter((node) => node.enabled !== false);
      const infos = await Promise.all(nodes.map((node) => probeCached(node)));
      for (const job of jobs.values()) {
        if (job.status === "queued" || job.status === "running") {
          await refreshJob(job, infos);
        }
      }
      chooseAndAssign(infos);
      lastError = "";
    } catch (err) {
      logError(`调度循环失败：${String(err?.message || err)}`);
    } finally {
      ticking = false;
    }
  }

  function clearPending() {
    let cleared = 0;
    for (const id of [...pending]) {
      const job = jobs.get(id);
      if (!job || job.status !== "pending") continue;
      job.status = "canceled";
      job.error = "已由用户清除排队";
      job.finishedAt = Date.now();
      removePending(id);
      cleared += 1;
    }
    return cleared;
  }

  function cancelJob(id) {
    const job = findJob(id);
    if (!job) return { ok: false, error: "job not found" };
    if (job.status !== "pending") {
      return { ok: false, error: "只能取消排队中的任务，运行中的任务请在节点上中断" };
    }
    job.status = "canceled";
    job.error = "已取消";
    job.finishedAt = Date.now();
    removePending(job.id);
    return { ok: true };
  }

  async function proxyGet(req, res, pathname, search) {
    const nodes = getNodes().filter((node) => node.enabled !== false);
    const infos = await Promise.all(nodes.map((node) => probeCached(node)));
    const candidate = infos.find((node) => node.online && !node.needsAuth) || infos.find((node) => node.online);
    if (!candidate) return json(res, 503, { error: "没有在线的 ComfyUI 节点" });
    try {
      const upstream = await fetchWithTimeout(
        nodeRequestUrl(candidate, `${pathname}${search}`),
        { method: req.method === "HEAD" ? "HEAD" : "GET" },
        15000,
      );
      const contentType = upstream.headers.get("content-type") || "application/octet-stream";
      const buffer = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, {
        "content-type": contentType,
        "content-length": buffer.length,
        "access-control-allow-origin": "*",
      });
      res.end(buffer);
    } catch (err) {
      return json(res, 502, { error: `代理 ${pathname} 失败：${String(err?.message || err)}` });
    }
  }

  async function handleUpload(req, res) {
    const contentType = String(req.headers["content-type"] || "");
    if (!contentType.includes("multipart/form-data")) {
      return json(res, 400, { error: "upload/image 需要 multipart/form-data" });
    }
    try {
      const body = await readBody(req);
      const form = await new Response(body, {
        headers: { "content-type": contentType },
      }).formData();
      const file = form.get("image");
      if (!file || typeof file.arrayBuffer !== "function") {
        return json(res, 400, { error: "没有收到 image 文件" });
      }
      const original = safeName(file.name || "upload.png", "upload.png");
      const subfolder = safeSubfolder(form.get("subfolder"));
      const dir = subfolder ? path.join(uploadDir, subfolder) : uploadDir;
      fs.mkdirSync(dir, { recursive: true });
      const dot = original.lastIndexOf(".");
      const stem = dot > 0 ? original.slice(0, dot) : original;
      const ext = dot > 0 ? original.slice(dot) : ".png";
      let name = `${stem}-${Date.now().toString(36)}${ext}`;
      let target = path.join(dir, name);
      let suffix = 1;
      while (fs.existsSync(target)) {
        name = `${stem}-${Date.now().toString(36)}-${suffix}${ext}`;
        target = path.join(dir, name);
        suffix += 1;
      }
      fs.writeFileSync(target, Buffer.from(await file.arrayBuffer()));
      return json(res, 200, { name, subfolder, type: "input" });
    } catch (err) {
      return json(res, 400, { error: `上传失败：${String(err?.message || err)}` });
    }
  }

  function serveFile(res, file) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return false;
    const stat = fs.statSync(file);
    res.writeHead(200, {
      "content-type": contentTypeFor(file),
      "content-length": stat.size,
      "access-control-allow-origin": "*",
    });
    fs.createReadStream(file).pipe(res);
    return true;
  }

  async function handle(req, res) {
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-headers", "*");
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    if (req.method === "OPTIONS") {
      res.writeHead(204);
      return res.end();
    }

    const url = new URL(req.url, `http://${req.headers.host || `${host}:${port}`}`);
    let p = url.pathname;
    // BeefTV 的 ComfyUI 插件给所有接口都加了 /api 前缀，这里统一剥掉再走同一套路由，
    // 否则 POST /api/prompt 会落到 404，插件按「提交结果不明」处理。
    if (p === "/api") p = "/";
    else if (p.startsWith("/api/")) p = p.slice(4);

    if (p === "/prompt" && req.method === "POST") {
      try {
        const body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
        const job = createJob(body);
        setTimeout(tick, 20);
        return json(res, 200, {
          prompt_id: job.id,
          number: pending.length,
          node_errors: {},
        });
      } catch (err) {
        return json(res, 400, { error: String(err?.message || err), node_errors: {} });
      }
    }

    if (p === "/upload/image" && req.method === "POST") {
      return handleUpload(req, res);
    }

    if (p === "/queue" && req.method === "GET") {
      const all = [...jobs.values()];
      const running = all.filter((job) => job.status === "running").map(queueEntry);
      const queued = all
        .filter((job) => job.status === "pending" || job.status === "submitting" || job.status === "queued")
        .map(queueEntry);
      return json(res, 200, { queue_running: running, queue_pending: queued });
    }

    if (p.startsWith("/history/") && req.method === "GET") {
      const id = decodeURIComponent(p.slice("/history/".length));
      const job = findJob(id);
      if (!job || !job.history) return json(res, 200, {});
      return json(res, 200, { [job.id]: job.history });
    }

    if (p === "/history" && req.method === "GET") {
      const result = {};
      for (const job of jobs.values()) {
        if (job.history) result[job.id] = job.history;
      }
      return json(res, 200, result);
    }

    if (p === "/view" && req.method === "GET") {
      const filename = url.searchParams.get("filename") || "";
      const subfolder = safeSubfolder(url.searchParams.get("subfolder"));
      const type = String(url.searchParams.get("type") || "").toLowerCase();
      const clean = filename.replace(/\\/g, "/").replace(/^\/+/, "");
      const candidates = [];
      if (type === "input") candidates.push(path.resolve(uploadDir, subfolder, clean));
      if (type === "output") candidates.push(path.resolve(outputRoot, subfolder, clean));
      candidates.push(path.resolve(outputRoot, clean));
      candidates.push(path.resolve(uploadDir, clean));
      for (const target of candidates) {
        const allowed = isInside(outputRoot, target) || isInside(uploadDir, target);
        if (allowed && serveFile(res, target)) return;
      }
      return text(res, 404, "output not found");
    }

    if (p === "/admin/jobs" && req.method === "GET") {
      const state = url.searchParams.get("state") || "";
      return json(res, 200, listJobs(state));
    }

    if (p === "/admin/queue/clear" && req.method === "POST") {
      const cleared = clearPending();
      return json(res, 200, { ok: true, cleared });
    }

    if (p === "/admin/jobs/clear" && req.method === "POST") {
      const cleared = clearPending();
      return json(res, 200, { ok: true, cleared });
    }

    const jobMatch = p.match(/^\/admin\/jobs\/([^/]+)$/);
    if (jobMatch && req.method === "GET") {
      const job = findJob(decodeURIComponent(jobMatch[1]));
      if (!job) return json(res, 404, { error: "job not found" });
      return json(res, 200, {
        job: jobSummary(job),
        uploads: job.uploads,
        history: job.history,
      });
    }

    if (jobMatch && req.method === "DELETE") {
      const job = findJob(decodeURIComponent(jobMatch[1]));
      if (!job) return json(res, 404, { error: "job not found" });
      if (job.status === "pending") {
        removePending(job.id);
        job.status = "canceled";
        job.error = "已取消";
        job.finishedAt = Date.now();
        return json(res, 200, { ok: true, canceled: true });
      }
      return json(res, 400, { error: "只能取消排队中的任务，运行中的任务请在节点上中断" });
    }

    if (p === "/object_info" && req.method === "GET") {
      return proxyGet(req, res, p, url.search);
    }

    if (p === "/system_stats" && req.method === "GET") {
      return proxyGet(req, res, p, url.search);
    }

    if (req.method === "GET" && !p.startsWith("/admin/")) {
      return proxyGet(req, res, p, url.search);
    }

    return json(res, 404, { error: "not found", path: p });
  }

  function start() {
    if (server) return Promise.resolve();
    return new Promise((resolve, reject) => {
      server = http.createServer((req, res) => {
        handle(req, res).catch((err) => {
          lastError = String(err?.message || err);
          if (!res.headersSent) json(res, 500, { error: lastError });
          else res.end();
        });
      });
      server.on("error", (err) => {
        lastError = String(err?.message || err);
        started = false;
        reject(err);
      });
      server.listen(port, host, () => {
        started = true;
        log(`listening on http://${host}:${port}`);
        timer = setInterval(() => tick(), pollIntervalMs);
        tick();
        resolve();
      });
    });
  }

  function stop() {
    if (timer) clearInterval(timer);
    timer = null;
    if (server) {
      server.close();
      server = null;
    }
    started = false;
  }

  return {
    start,
    stop,
    status,
    listJobs,
    getJob: findJob,
    clearPending,
    cancelJob,
    isRunning: () => started,
  };
}
