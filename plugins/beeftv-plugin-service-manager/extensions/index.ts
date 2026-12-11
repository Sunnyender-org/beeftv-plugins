import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { execFile, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const MANAGER_HOST = "127.0.0.1";
const MANAGER_PORT = 18080;
const PROTOCOL_KEY = "HKCU\\Software\\Classes\\beeftv-service-manager";
const PLUGIN_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function logBootstrap(message) {
  try {
    ensureDir(path.join(PLUGIN_ROOT, "manager"));
    fs.appendFileSync(
      path.join(PLUGIN_ROOT, "manager", "bootstrap.log"),
      `[${new Date().toISOString()}] ${message}\n`,
      "utf8",
    );
  } catch {
    // Diagnostics must never break the host's extension loader.
  }
}

function ensureDir(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {
    // The manager itself will report a useful error if the directory is not writable.
  }
}

function writeRuntimeNodePath() {
  const managerDir = path.join(PLUGIN_ROOT, "manager");
  ensureDir(managerDir);
  const runtimePath = path.join(managerDir, "runtime.json");
  const payload = JSON.stringify(
    {
      node: process.execPath,
      updatedAt: new Date().toISOString(),
    },
    null,
    2,
  );
  try {
    const previous = fs.existsSync(runtimePath) ? fs.readFileSync(runtimePath, "utf8") : "";
    if (previous !== payload) fs.writeFileSync(runtimePath, payload, "utf8");
  } catch {
    // Non-fatal: start-manager.ps1 still has its normal Node lookup fallbacks.
  }
}

function runReg(args) {
  return new Promise((resolve) => {
    execFile("reg.exe", args, { windowsHide: true }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        error: error ? String(error.message || error) : "",
      });
    });
  });
}

async function ensureProtocolRegistration() {
  const vbsPath = path.join(PLUGIN_ROOT, "scripts", "start-manager.vbs");
  if (!fs.existsSync(vbsPath)) {
    return { ok: false, reason: "start-manager.vbs not found" };
  }

  const systemRoot = process.env.SystemRoot || "C:\\Windows";
  const wscriptPath = path.join(systemRoot, "System32", "wscript.exe");
  const command = `"${wscriptPath}" "${vbsPath}" "%1"`;

  const steps = [
    await runReg(["add", PROTOCOL_KEY, "/ve", "/d", "URL:BeefTV Local Service Manager", "/f"]),
    await runReg(["add", PROTOCOL_KEY, "/v", "URL Protocol", "/t", "REG_SZ", "/d", "", "/f"]),
    await runReg(["add", `${PROTOCOL_KEY}\\shell\\open\\command`, "/ve", "/d", command, "/f"]),
  ];

  return {
    ok: steps.every((step) => step.ok),
    command,
    steps,
  };
}

function isManagerListening() {
  return new Promise((resolve) => {
    const socket = net.connect({ host: MANAGER_HOST, port: MANAGER_PORT });
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(1200);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

async function startManagerIfNeeded() {
  if (await isManagerListening()) {
    return { started: false, reason: "already-running" };
  }

  const serverPath = path.join(PLUGIN_ROOT, "manager", "server.mjs");
  if (!fs.existsSync(serverPath)) {
    return { started: false, reason: "manager/server.mjs not found" };
  }

  // Start the manager directly with the exact Node runtime that is running
  // the BeefTV agent host. This avoids relying on PATH, a fixed BeefTV
  // install drive, or a PowerShell child process when the plugin is copied
  // to another computer.
  const outPath = path.join(PLUGIN_ROOT, "manager.log");
  const errPath = path.join(PLUGIN_ROOT, "manager.err.log");
  let outFd;
  let errFd;
  try {
    outFd = fs.openSync(outPath, "a");
    errFd = fs.openSync(errPath, "a");
    const child = spawn(process.execPath, [serverPath], {
      cwd: PLUGIN_ROOT,
      detached: true,
      windowsHide: true,
      stdio: ["ignore", outFd, errFd],
      env: {
        ...process.env,
        BEEFTV_SERVICE_MANAGER_BOOTSTRAP: "1",
      },
    });
    child.on("error", (error) => logBootstrap(`manager spawn error: ${String(error?.stack || error)}`));
    child.unref();
    return { started: true, pid: child.pid, mode: "node-direct" };
  } finally {
    if (typeof outFd === "number") {
      try {
        fs.closeSync(outFd);
      } catch {
        // Child already owns its duplicated handle.
      }
    }
    if (typeof errFd === "number") {
      try {
        fs.closeSync(errFd);
      } catch {
        // Child already owns its duplicated handle.
      }
    }
  }
}

async function bootstrap() {
  if (process.platform !== "win32") return { skipped: "non-windows" };

  logBootstrap(`bootstrap start; root=${PLUGIN_ROOT}; node=${process.execPath}`);
  writeRuntimeNodePath();

  const protocol = await ensureProtocolRegistration();
  logBootstrap(`protocol ok=${protocol.ok} ${protocol.reason || ""}`.trim());
  const manager = await startManagerIfNeeded();
  logBootstrap(`manager ${JSON.stringify(manager)}`);

  return { ok: protocol.ok && manager.started !== false, protocol, manager };
}

export default function registerServiceManagerExtension() {
  // This extension is intentionally side-effect-only. It runs inside the
  // BeefTV agent host at startup, so a copied or published plugin becomes
  // usable without running install-protocol.ps1 manually.
  void bootstrap().catch((error) => {
    try {
      ensureDir(path.join(PLUGIN_ROOT, "manager"));
      fs.appendFileSync(
        path.join(PLUGIN_ROOT, "manager", "bootstrap.log"),
        `[${new Date().toISOString()}] ${String(error?.stack || error)}\n`,
        "utf8",
      );
    } catch {
      // Never let bootstrap diagnostics break the host's extension loader.
    }
  });
}
