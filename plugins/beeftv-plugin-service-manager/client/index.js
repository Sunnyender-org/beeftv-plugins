// BeefTV 端口整合插件 —— 前端入口（V1.0）
// 左侧导航「端口管理」→ 独立工作台 /p/beeftv-plugin-service-manager
// 完整 URL 管理服务、ComfyUI 多节点、18090 调度任务和排队明细。

const API = "http://127.0.0.1:18080";

const C = {
  bg: "#101216",
  panel: "#17191e",
  panel2: "#1d2026",
  panel3: "#14161a",
  line: "#282b31",
  lineSoft: "#202329",
  text: "#e8eaee",
  dim: "#9299a3",
  faint: "#636974",
  green: "#3ddc84",
  red: "#ff5d55",
  amber: "#f5a623",
  blue: "#5b8def",
  purple: "#a678ff",
};

const CLOUD_ERROR_TEXT = {
  226601: "实例已欠费，请先支付欠费订单",
  226602: "实例已过期，请先续费",
  226603: "所选镜像不支持该卡型，请换一个卡型",
  226604: "当前没有可用的 GPU 资源，请稍后再试",
  226606: "账号未实名认证，请先完成实名认证",
  8357: "当前 GPU 资源已售罄，请稍后再试",
  8095: "GPU 配额不足，请联系优云运营增加配额",
  8429: "云主机已过期，请先续费",
  8433: "优云服务异常，请稍后再试",
};

const HTTP_ERROR_TEXT = {
  400: "请求参数错误（400）",
  401: "需要登录（401）",
  403: "没有访问权限（403）",
  404: "接口或地址不存在（404）",
  409: "状态冲突（409）",
  429: "请求太频繁（429）",
  500: "服务内部错误（500）",
  502: "网关错误（502）",
  503: "服务暂不可用（503）",
  504: "网关超时（504）",
};

function friendlyError(value) {
  let text = String(value?.message ?? value ?? "").trim();
  if (!text) return "未知错误";
  text = text.replace(/^(?:TypeError|Error|FetchError):\s*/i, "");
  const replacements = [
    [/connect ECONNREFUSED/gi, "连接被拒绝（服务未启动或端口未监听）"],
    [/getaddrinfo ENOTFOUND/gi, "地址解析失败（请检查服务地址）"],
    [/fetch failed/gi, "连接失败（服务未启动或端口未监听）"],
    [/failed to fetch/gi, "连接失败（服务未启动或端口未监听）"],
    [/network request failed|networkerror/gi, "网络连接失败"],
    [/load failed/gi, "连接失败（服务未启动或端口未监听）"],
    [/econnrefused/gi, "连接被拒绝（服务未启动或端口未监听）"],
    [/enotfound/gi, "地址解析失败（请检查服务地址）"],
    [/etimedout|connect timeout|timed out|timeout/gi, "连接超时（服务响应太慢）"],
    [/econnreset|socket hang up/gi, "连接被中断（服务可能刚重启）"],
    [/operation was aborted|request aborted/gi, "请求已取消或超时"],
    [/\beaddrinuse\b/gi, "端口已被占用"],
    [/\benoent\b/gi, "文件或目录不存在"],
    [/\beacces\b/gi, "没有文件访问权限"],
    [/model not found/gi, "模型不存在"],
    [/workflow not found/gi, "工作流不存在"],
    [/prompt not found/gi, "任务不存在"],
    [/job not found/gi, "任务不存在"],
    [/node not found/gi, "节点不存在"],
    [/\bnot found\b/gi, "不存在"],
    [/\bunauthorized\b/gi, "需要登录（401）"],
    [/\bforbidden\b/gi, "没有访问权限（403）"],
    [/internal server error/gi, "服务内部错误（500）"],
    [/\bbad gateway\b/gi, "网关错误（502）"],
    [/service unavailable/gi, "服务暂不可用（503）"],
    [/gateway timeout/gi, "网关超时（504）"],
  ];
  for (const [pattern, replacement] of replacements) {
    text = text.replace(pattern, replacement);
  }
  text = text.replace(/HTTP\s*(\d{3})/gi, (_, code) => HTTP_ERROR_TEXT[code] || `请求失败（HTTP ${code}）`);
  return text;
}

function cloudErrorInfo(data, fallback = "") {
  const raw = friendlyError(String(data?.error || fallback || "云端操作失败"));
  const match = raw.match(/(?:RetCode|错误码)\s*([0-9]+)/i);
  const code = Number(data?.code || match?.[1] || 0);
  const mapped = CLOUD_ERROR_TEXT[code];
  if (mapped) return { text: `${mapped}（错误码 ${code}）`, code };
  if (code && !/错误码/.test(raw)) return { text: `${raw}（错误码 ${code}）`, code };
  return { text: raw, code: code || 0 };
}

const SCROLL_CSS = `
.bftv-scroll { scrollbar-width: thin; scrollbar-color: #3b424d rgba(255,255,255,.025); }
.bftv-scroll::-webkit-scrollbar { width: 8px; height: 8px; }
.bftv-scroll::-webkit-scrollbar-track { background: rgba(255,255,255,.025); border-radius: 999px; }
.bftv-scroll::-webkit-scrollbar-thumb {
  background: #3b424d;
  border: 2px solid #17191e;
  border-radius: 999px;
}
.bftv-scroll::-webkit-scrollbar-thumb:hover { background: #4a5360; }
.bftv-scroll::-webkit-scrollbar-corner { background: transparent; }
@keyframes bftv-pulse { 0%,100% { opacity: .55; } 50% { opacity: 1; } }
@keyframes bftv-toast-up {
  0% { opacity: 0; transform: translateY(12px); }
  10% { opacity: 1; transform: translateY(0); }
  82% { opacity: 1; transform: translateY(0); }
  100% { opacity: 0; transform: translateY(-14px); }
}
@keyframes bftv-drawer-in {
  from { opacity: 0; transform: translateX(22px); }
  to { opacity: 1; transform: translateX(0); }
}
.bftv-cloud-toast { top: -40px; }
@media (max-width: 1100px) {
  .bftv-cloud-toast { top: -88px; }
}
/* 双击放大浮层：浏览器会把 dialog 提到顶层，不受画布缩放影响，字号就是屏幕原生像素 */
.bftv-zoom-dialog::backdrop { background: rgba(0, 0, 0, .62); }
/* 节点框在屏幕上变窄时，双栏面板改成上下单栏，避免挤成一团看不清 */
@container (max-width: 940px) {
  .bftv-cluster { grid-template-columns: minmax(0, 1fr) !important; }
  .bftv-cluster > div { grid-column: 1 / -1 !important; grid-row: auto !important; }
  .bftv-jobs { grid-template-columns: minmax(0, 1fr) !important; }
  .bftv-jobs > div { border-right: none !important; }
}
`;

const S = {
  root: {
    height: "100vh",
    minHeight: 0,
    boxSizing: "border-box",
    overflowY: "auto",
    overflowX: "hidden",
    overscrollBehavior: "contain",
    background: C.bg,
    color: C.text,
    padding: "22px 26px 34px",
    fontFamily:
      '-apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif',
    boxSizing: "border-box",
  },
  shell: { maxWidth: 1540, margin: "0 auto" },
  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 16,
    marginBottom: 16,
  },
  h1: { margin: 0, fontSize: 24, fontWeight: 680, letterSpacing: 0.15 },
  sub: { marginTop: 7, fontSize: 10.5, color: C.dim, display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" },
  headerActions: { display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap", justifyContent: "flex-end" },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: 6,
    padding: "5px 9px",
    borderRadius: 999,
    fontSize: 10.5,
    border: `1px solid ${C.line}`,
    background: C.panel,
    color: C.dim,
    whiteSpace: "nowrap",
  },
  sectionHead: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-between",
    gap: 14,
    rowGap: 8,
    flexWrap: "wrap",
    width: "100%",
    maxWidth: "100%",
    minWidth: 0,
    boxSizing: "border-box",
    margin: "22px 0 9px",
  },
  sectionHeadMain: { minWidth: 0, flex: "1 1 240px" },
  sectionTitle: { fontSize: 13.5, color: C.text, fontWeight: 680, letterSpacing: 0.15 },
  sectionHint: { fontSize: 10, color: C.faint, lineHeight: 1.65, marginTop: 3 },
  sectionActions: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    flexWrap: "wrap",
    justifyContent: "flex-end",
    flex: "0 1 auto",
    minWidth: 0,
    maxWidth: "100%",
  },
  hwGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
    gap: 10,
  },
  hwCard: {
    position: "relative",
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    padding: "12px 13px 10px",
    minWidth: 0,
    minHeight: 84,
    boxSizing: "border-box",
  },
  hwHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 5, marginBottom: 7 },
  hwLabel: { fontSize: 10, color: C.dim, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  hwPurge: {
    border: `1px solid ${C.line}`,
    background: C.panel2,
    color: C.dim,
    borderRadius: 5,
    padding: "2px 5px",
    fontSize: 9,
    lineHeight: 1.2,
    cursor: "pointer",
    whiteSpace: "nowrap",
    flex: "0 0 auto",
  },
  hwPurgeBusy: { color: C.faint, cursor: "not-allowed", opacity: 0.55 },
  hwValue: { fontSize: 19, fontWeight: 650, lineHeight: 1.1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  hwMeta: { fontSize: 9.5, color: C.faint, marginTop: 5, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  bar: {
    height: 3,
    borderRadius: 2,
    background: "#2b2f35",
    marginTop: 9,
    overflow: "hidden",
  },
  barFill: { height: "100%", borderRadius: 2 },
  serviceGrid: {
    display: "flex",
    gap: 10,
    overflowX: "auto",
    overflowY: "hidden",
    paddingBottom: 8,
    paddingRight: 2,
    scrollbarGutter: "stable",
  },
  serviceCard: {
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    padding: 13,
    minWidth: 0,
    flex: "1 0 268px",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
  },
  serviceHead: { display: "flex", alignItems: "center", gap: 7, minWidth: 0, marginBottom: 8 },
  dot: (on, color) => ({
    width: 7,
    height: 7,
    borderRadius: 999,
    background: on ? color || C.green : C.faint,
    boxShadow: on ? `0 0 7px ${color || C.green}` : "none",
    flex: "none",
  }),
  serviceName: { fontSize: 12.5, fontWeight: 640, flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  tag: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 9.5,
    color: C.dim,
    border: `1px solid ${C.line}`,
    borderRadius: 5,
    padding: "2px 5px",
    whiteSpace: "nowrap",
  },
  tagBlue: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 9.5,
    color: "#a9c7f7",
    border: "1px solid rgba(91,141,239,.28)",
    background: "rgba(91,141,239,.08)",
    borderRadius: 5,
    padding: "2px 5px",
    whiteSpace: "nowrap",
  },
  tagGreen: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 9.5,
    color: "#9ee9bd",
    border: "1px solid rgba(61,220,132,.25)",
    background: "rgba(61,220,132,.06)",
    borderRadius: 5,
    padding: "2px 5px",
    whiteSpace: "nowrap",
  },
  tagRed: {
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 9.5,
    color: "#ff9f99",
    border: "1px solid rgba(255,93,85,.25)",
    background: "rgba(255,93,85,.06)",
    borderRadius: 5,
    padding: "2px 5px",
    whiteSpace: "nowrap",
  },
  serviceUrlBox: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    height: 30,
    boxSizing: "border-box",
    padding: "0 4px 0 8px",
    background: "#121419",
    border: `1px solid ${C.lineSoft}`,
    borderRadius: 7,
  },
  serviceUrlInput: {
    flex: 1,
    minWidth: 0,
    width: "100%",
    background: "transparent",
    border: 0,
    outline: "none",
    color: "#b9c2cf",
    fontFamily: "Consolas, monospace",
    fontSize: 10,
    padding: 0,
  },
  iconBtn: {
    width: 22,
    height: 22,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    border: `1px solid ${C.line}`,
    background: C.panel2,
    color: C.dim,
    borderRadius: 5,
    cursor: "pointer",
    fontSize: 12,
    padding: 0,
    flex: "none",
  },
  serviceMetaLine: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 8,
    fontSize: 9.5,
    color: C.faint,
    minWidth: 0,
  },
  serviceModel: {
    marginTop: 5,
    fontSize: 9.5,
    color: C.faint,
    lineHeight: 1.5,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  parallelWrap: { display: "inline-flex", alignItems: "center", gap: 4, color: C.faint, whiteSpace: "nowrap" },
  parallelInput: {
    width: 34,
    height: 22,
    boxSizing: "border-box",
    background: C.panel2,
    border: `1px solid ${C.line}`,
    borderRadius: 4,
    color: C.text,
    fontSize: 10,
    textAlign: "center",
    outline: "none",
    padding: 0,
  },
  serviceFooter: {
    marginTop: "auto",
    paddingTop: 10,
    borderTop: `1px solid ${C.lineSoft}`,
    display: "flex",
    alignItems: "center",
    gap: 5,
    flexWrap: "wrap",
  },
  autoCheck: {
    marginLeft: "auto",
    display: "inline-flex",
    alignItems: "center",
    gap: 4,
    fontSize: 9,
    color: C.faint,
    cursor: "pointer",
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  btn: (kind = "ghost", disabled = false) => ({
    border: `1px solid ${
      kind === "primary" ? "#3c6fc4" : kind === "danger" ? "rgba(255,93,85,.38)" : C.line
    }`,
    background: kind === "primary" ? "#2f65bd" : kind === "danger" ? "rgba(255,93,85,.07)" : C.panel2,
    color: disabled ? C.faint : kind === "danger" ? "#ff9f99" : C.text,
    borderRadius: 7,
    padding: "6px 12px",
    fontSize: 11,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.55 : 1,
    whiteSpace: "nowrap",
  }),
  btnSmall: (kind = "ghost", disabled = false) => ({
    border: `1px solid ${
      kind === "primary" ? "#3c6fc4" : kind === "danger" ? "rgba(255,93,85,.38)" : C.line
    }`,
    background: kind === "primary" ? "#2f65bd" : kind === "danger" ? "rgba(255,93,85,.07)" : C.panel2,
    color: disabled ? C.faint : kind === "danger" ? "#ff9f99" : C.dim,
    borderRadius: 6,
    padding: "4px 8px",
    fontSize: 10,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
    whiteSpace: "nowrap",
  }),
  clusterGrid: {
    display: "grid",
    gridTemplateColumns: "minmax(300px, 348px) minmax(0, 1fr)",
    gap: 10,
    alignItems: "stretch",
  },
  panel: {
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    padding: 13,
    minWidth: 0,
  },
  panelHead: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 10, marginBottom: 10 },
  panelTitle: { fontSize: 12.5, fontWeight: 650, color: C.text },
  panelHint: { fontSize: 9.5, color: C.faint, lineHeight: 1.55, marginTop: 3 },
  hero: {
    border: "1px solid #2b3e59",
    borderRadius: 9,
    padding: "10px 12px",
    background:
      "linear-gradient(120deg, rgba(45,86,148,.25) 0%, rgba(39,62,96,.12) 55%, rgba(23,25,30,.9) 100%)",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    minWidth: 0,
  },
  heroEyebrow: { fontSize: 9, letterSpacing: 1.1, color: "#8fb4e4", fontWeight: 650, marginBottom: 4 },
  heroUrl: {
    fontFamily: "Consolas, monospace",
    fontSize: 12.5,
    fontWeight: 600,
    color: "#e8f1ff",
    wordBreak: "break-all",
    lineHeight: 1.3,
  },
  heroStats: { display: "flex", alignItems: "center", gap: 9, flexWrap: "wrap", marginTop: 6 },
  heroStat: { fontSize: 9.5, color: C.dim, display: "inline-flex", alignItems: "center", gap: 4, whiteSpace: "nowrap" },
  heroStatB: { color: C.text, fontWeight: 600 },
  tableHead: {
    display: "grid",
    gridTemplateColumns: "1.0fr 1.38fr .64fr .5fr .46fr .42fr 1.12fr",
    gap: 7,
    padding: "9px 0 6px",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 9,
    color: C.faint,
    alignItems: "center",
  },
  tableScroll: {
    maxHeight: 190,
    overflowY: "auto",
    overflowX: "hidden",
    paddingRight: 2,
  },
  nodeRow: {
    display: "grid",
    gridTemplateColumns: "1.0fr 1.38fr .64fr .5fr .46fr .42fr 1.12fr",
    gap: 7,
    alignItems: "center",
    minHeight: 37,
    padding: "6px 0",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 10,
    color: C.dim,
    minWidth: 0,
  },
  nodeNameCell: { display: "flex", alignItems: "center", gap: 5, minWidth: 0 },
  nodeNameText: { fontSize: 10.5, color: C.text, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  nodeUrlText: {
    fontFamily: "Consolas, monospace",
    fontSize: 9.5,
    color: "#98a5b5",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  nodeState: { display: "inline-flex", alignItems: "center", gap: 4, fontSize: 9.5, whiteSpace: "nowrap" },
  nodeActions: { display: "flex", alignItems: "center", gap: 4, justifyContent: "flex-end" },
  nodeAddLink: {
    marginTop: 9,
    paddingTop: 9,
    borderTop: `1px solid ${C.lineSoft}`,
    fontSize: 10,
    color: "#8fb4e4",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    gap: 5,
    userSelect: "none",
  },
  policyCard: { display: "flex", flexDirection: "column", minHeight: "100%" },
  policyHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 10 },
  policyRow: { marginBottom: 8 },
  policyLabel: { fontSize: 9.5, color: C.faint, marginBottom: 4 },
  policyValue: {
    height: 27,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    padding: "0 8px",
    background: C.panel2,
    border: `1px solid ${C.line}`,
    borderRadius: 6,
    fontSize: 10.5,
    color: C.text,
    boxSizing: "border-box",
  },
  policyValueMuted: { color: C.faint, fontSize: 9.5 },
  policyDual: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 },
  policyDivider: { height: 1, background: C.lineSoft, margin: "9px 0 8px" },
  policySwitchRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    padding: "6px 0",
    fontSize: 10,
    color: C.dim,
  },
  switchOn: {
    width: 25,
    height: 14,
    borderRadius: 999,
    background: C.green,
    position: "relative",
    flex: "none",
    boxShadow: "0 0 8px rgba(61,220,132,.3)",
  },
  switchKnob: {
    position: "absolute",
    top: 2,
    right: 2,
    width: 10,
    height: 10,
    borderRadius: 999,
    background: "#0c1711",
  },
  policyNote: {
    marginTop: "auto",
    paddingTop: 9,
    borderTop: `1px solid ${C.lineSoft}`,
    fontSize: 9,
    color: C.faint,
    lineHeight: 1.65,
  },
  cloudGrid: {
    display: "grid",
    gridTemplateColumns: "minmax(300px, 348px) minmax(0, 1fr)",
    gap: 10,
    alignItems: "stretch",
  },
  cloudToast: {
    position: "absolute",
    left: 0,
    right: 0,
    width: "fit-content",
    maxWidth: "calc(100% - 24px)",
    margin: "0 auto",
    zIndex: 12,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: 30,
    padding: "5px 10px",
    boxSizing: "border-box",
    border: `1px solid ${C.red}66`,
    borderRadius: 6,
    background: "rgba(48, 24, 27, .96)",
    color: "#ffb7b2",
    fontSize: 10,
    fontWeight: 600,
    lineHeight: 1.4,
    textAlign: "center",
    whiteSpace: "normal",
    boxShadow: "0 8px 20px rgba(0,0,0,.4)",
    overflow: "hidden",
    pointerEvents: "none",
    animation: "bftv-toast-up 2s ease forwards",
  },
  cloudCard: {
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    padding: 13,
    minWidth: 0,
    minHeight: 340,
    display: "flex",
    flexDirection: "column",
  },
  cloudHead: { display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8, marginBottom: 9 },
  cloudTitle: { fontSize: 12.5, fontWeight: 650 },
  cloudHint: { fontSize: 9.5, color: C.faint, lineHeight: 1.55, marginTop: 3 },
  cloudForm: { display: "flex", flexDirection: "column", gap: 7 },
  cloudField: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  label: { fontSize: 9.5, color: C.faint },
  input: {
    width: "100%",
    boxSizing: "border-box",
    background: C.panel2,
    border: `1px solid ${C.line}`,
    borderRadius: 6,
    color: C.text,
    padding: "6px 8px",
    fontSize: 10.5,
    outline: "none",
    minWidth: 0,
  },
  cloudFields: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 7 },
  cloudActions: { display: "flex", gap: 6, flexWrap: "wrap", marginTop: 9 },
  cloudListScroll: {
    maxHeight: 280,
    minHeight: 250,
    flex: 1,
    overflowY: "auto",
    overflowX: "hidden",
    paddingRight: 2,
    display: "flex",
    flexDirection: "column",
    gap: 6,
  },
  cloudItem: {
    display: "grid",
    gridTemplateColumns: "minmax(250px, .92fr) minmax(270px, 1.08fr) auto",
    gap: 8,
    alignItems: "center",
    padding: "8px 9px",
    border: `1px solid ${C.lineSoft}`,
    borderRadius: 8,
    background: C.panel3,
    minWidth: 0,
  },
  cloudMain: { minWidth: 0 },
  cloudNameRow: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", minWidth: 0 },
  cloudName: { fontSize: 11.5, fontWeight: 640, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" },
  cloudMeta: { fontSize: 9, color: C.faint, lineHeight: 1.55, marginTop: 2, wordBreak: "break-all" },
  cloudItemActions: { display: "flex", gap: 4, flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center" },
  cloudLive: {
    minWidth: 0,
    border: `1px solid ${C.lineSoft}`,
    borderRadius: 7,
    background: "rgba(255,255,255,.015)",
    padding: "6px 7px 7px",
  },
  cloudLiveHead: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6, marginBottom: 5 },
  cloudLiveTitle: { fontSize: 8.5, color: C.faint, letterSpacing: .2, whiteSpace: "nowrap" },
  cloudRegionTag: {
    fontSize: 8.5,
    color: C.cyan,
    border: "1px solid rgba(74,222,255,.2)",
    background: "rgba(74,222,255,.06)",
    borderRadius: 999,
    padding: "1px 5px",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    maxWidth: 120,
  },
  cloudLiveGrid: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", gap: 5 },
  cloudLiveCell: { minWidth: 0 },
  cloudLiveLabel: { fontSize: 8, color: C.faint, whiteSpace: "nowrap" },
  cloudLiveValue: { fontSize: 10, color: C.text, fontWeight: 640, marginTop: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
  cloudLiveBar: { height: 3, borderRadius: 2, background: "rgba(255,255,255,.06)", overflow: "hidden", marginTop: 3 },
  cloudLiveBarFill: { height: "100%", borderRadius: 2 },
  cloudEmpty: {
    flex: 1,
    minHeight: 250,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
    padding: 16,
    textAlign: "center",
    color: C.faint,
    fontSize: 10,
    lineHeight: 1.8,
  },
  cloudError: {
    marginTop: 8,
    padding: "7px 9px",
    borderRadius: 7,
    background: "rgba(255,93,85,.07)",
    border: "1px solid rgba(255,93,85,.25)",
    color: "#ff9f99",
    fontSize: 9.5,
    lineHeight: 1.6,
  },
  jobsPanel: {
    marginTop: 10,
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    overflow: "hidden",
  },
  jobsHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "11px 13px",
    borderBottom: `1px solid ${C.lineSoft}`,
  },
  jobsTitle: { fontSize: 12.5, fontWeight: 650 },
  jobsSub: { fontSize: 9.5, color: C.faint, marginTop: 2 },
  jobsHeadMeta: { display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap", justifyContent: "flex-end", fontSize: 9.5, color: C.faint },
  jobsBody: { display: "grid", gridTemplateColumns: "minmax(0, 1.55fr) minmax(280px, 0.75fr)" },
  jobList: { padding: "0 13px 8px", borderRight: `1px solid ${C.lineSoft}`, minWidth: 0 },
  jobTableHead: {
    display: "grid",
    gridTemplateColumns: "64px minmax(90px, .9fr) minmax(130px, 1.2fr) 45px 62px",
    gap: 8,
    padding: "8px 0 6px",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 9,
    color: C.faint,
    alignItems: "center",
  },
  jobRow: {
    display: "grid",
    gridTemplateColumns: "64px minmax(90px, .9fr) minmax(130px, 1.2fr) 45px 62px",
    gap: 8,
    alignItems: "center",
    minHeight: 35,
    padding: "6px 0",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 10,
    color: C.dim,
    minWidth: 0,
  },
  jobScroll: { maxHeight: 250, overflowY: "auto", overflowX: "hidden", paddingRight: 2 },
  jobId: { fontFamily: "Consolas, monospace", color: "#c3cedd", fontSize: 9.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  jobTarget: { display: "flex", alignItems: "center", gap: 5, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontSize: 10 },
  jobProgress: { minWidth: 0 },
  jobBarTrack: { height: 4, background: "#2a2e35", borderRadius: 3, overflow: "hidden" },
  jobBarFill: { height: "100%", borderRadius: 3 },
  jobBarLabel: { fontSize: 9, color: C.faint, marginTop: 3, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  jobElapsed: { fontSize: 9.5, color: C.faint, textAlign: "right", whiteSpace: "nowrap" },
  jobOutput: {
    border: 0,
    background: "transparent",
    color: "#8fb4e4",
    padding: 0,
    fontSize: 9.5,
    cursor: "pointer",
    whiteSpace: "nowrap",
    textAlign: "right",
  },
  jobStatusText: { fontSize: 9, color: C.faint, textAlign: "right", whiteSpace: "nowrap" },
  jobSide: {
    padding: "10px 13px 11px",
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    maxHeight: 300,
    overflowY: "auto",
    overflowX: "hidden",
  },
  queueTitle: { fontSize: 9.5, color: C.faint, marginBottom: 7, letterSpacing: 0.2 },
  queueStat: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap", marginBottom: 9 },
  queueCount: { display: "flex", alignItems: "baseline", gap: 6, minWidth: 0 },
  queueCountB: { fontSize: 22, lineHeight: 1, color: C.text, fontWeight: 650 },
  queueCountSpan: { fontSize: 9.5, color: C.dim },
  queueActions: { display: "flex", alignItems: "center", gap: 4, flexWrap: "wrap", justifyContent: "flex-end" },
  queueBtn: (danger = false, disabled = false) => ({
    height: 24,
    padding: "0 7px",
    borderRadius: 5,
    border: `1px solid ${danger ? "rgba(255,93,85,.32)" : "rgba(91,141,239,.28)"}`,
    background: danger ? "rgba(255,93,85,.06)" : "rgba(91,141,239,.07)",
    color: disabled ? C.faint : danger ? "#ff9f99" : "#a9c7f7",
    fontSize: 9.5,
    cursor: disabled ? "not-allowed" : "pointer",
    opacity: disabled ? 0.5 : 1,
    whiteSpace: "nowrap",
  }),
  queueLine: {
    display: "flex",
    justifyContent: "space-between",
    gap: 8,
    padding: "4px 0",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 9.5,
    color: C.faint,
  },
  queueLineB: { color: C.text, fontWeight: 500, textAlign: "right", wordBreak: "break-all", maxWidth: "68%" },
  queueNodeRow: {
    display: "flex",
    alignItems: "center",
    gap: 5,
    padding: "5px 0",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 9.5,
    color: C.dim,
  },
  queueNodeName: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: C.text },
  queueNodeMeta: { color: C.faint, whiteSpace: "nowrap" },
  footerNote: { marginTop: 7, fontSize: 9, color: C.faint, lineHeight: 1.55 },
  emptyJob: { padding: "16px 0", color: C.faint, fontSize: 10 },
  modalOverlay: {
    position: "fixed",
    inset: 0,
    zIndex: 1000,
    background: "rgba(4,6,9,.72)",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  drawerOverlay: {
    position: "fixed",
    inset: 0,
    zIndex: 1100,
    background: "rgba(4,6,9,.55)",
    display: "flex",
    justifyContent: "flex-end",
  },
  drawer: {
    width: "min(430px, 94vw)",
    height: "100%",
    boxSizing: "border-box",
    background: C.panel,
    borderLeft: `1px solid ${C.line}`,
    boxShadow: "-24px 0 80px rgba(0,0,0,.55)",
    display: "flex",
    flexDirection: "column",
    animation: "bftv-drawer-in .2s ease-out",
  },
  drawerHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 12,
    padding: "16px 18px 13px",
    borderBottom: `1px solid ${C.lineSoft}`,
  },
  drawerTitle: { fontSize: 14, fontWeight: 660 },
  drawerSub: { marginTop: 4, fontSize: 9.5, color: C.faint, lineHeight: 1.65 },
  drawerClose: {
    border: 0,
    background: "transparent",
    color: C.dim,
    fontSize: 18,
    lineHeight: 1,
    cursor: "pointer",
    padding: "0 2px",
  },
  drawerBody: {
    flex: 1,
    overflowY: "auto",
    overflowX: "hidden",
    padding: "16px 18px",
    display: "flex",
    flexDirection: "column",
    gap: 14,
  },
  drawerFoot: {
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: 8,
    padding: "13px 18px 16px",
    borderTop: `1px solid ${C.lineSoft}`,
  },
  drawerField: { display: "flex", flexDirection: "column", gap: 5, minWidth: 0 },
  drawerLabel: { fontSize: 10.5, color: C.dim },
  drawerHint: { fontSize: 9, color: C.faint, lineHeight: 1.6 },
  drawerReadonly: {
    width: "100%",
    boxSizing: "border-box",
    background: C.panel3,
    border: `1px solid ${C.line}`,
    borderRadius: 6,
    color: C.dim,
    padding: "6px 8px",
    fontSize: 10.5,
    minWidth: 0,
    cursor: "default",
  },
  drawerCheck: { display: "flex", alignItems: "center", gap: 7, fontSize: 10.5, color: C.dim, cursor: "pointer" },
  drawerError: {
    padding: "8px 10px",
    borderRadius: 7,
    border: "1px solid rgba(255,93,85,.32)",
    background: "rgba(255,93,85,.07)",
    color: "#ff9f99",
    fontSize: 9.5,
    lineHeight: 1.6,
    wordBreak: "break-word",
  },
  modal: {
    width: "min(620px, 100%)",
    maxHeight: "84vh",
    overflow: "auto",
    background: C.panel,
    border: `1px solid ${C.line}`,
    borderRadius: 10,
    boxShadow: "0 24px 80px rgba(0,0,0,.55)",
  },
  modalHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    padding: "12px 14px",
    borderBottom: `1px solid ${C.lineSoft}`,
  },
  modalTitle: { fontSize: 13, fontWeight: 650 },
  modalBody: { padding: "12px 14px 14px" },
  modalGrid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 },
  modalField: { display: "flex", flexDirection: "column", gap: 4, minWidth: 0 },
  modalFooter: { display: "flex", alignItems: "center", justifyContent: "flex-end", gap: 6, marginTop: 12 },
  modalRow: {
    display: "grid",
    gridTemplateColumns: "80px minmax(100px, 1fr) 80px 70px",
    gap: 8,
    padding: "7px 0",
    borderBottom: `1px solid ${C.lineSoft}`,
    fontSize: 10,
    color: C.dim,
  },
  modalTh: { color: C.faint, fontSize: 9, padding: "7px 0 5px", borderBottom: `1px solid ${C.lineSoft}` },
  err: {
    marginTop: 12,
    padding: "8px 10px",
    borderRadius: 7,
    border: "1px solid rgba(255,93,85,.32)",
    background: "rgba(255,93,85,.07)",
    color: "#ff9f99",
    fontSize: 10,
    lineHeight: 1.6,
  },
  ok: {
    marginTop: 12,
    padding: "8px 10px",
    borderRadius: 7,
    border: "1px solid rgba(91,141,239,.32)",
    background: "rgba(91,141,239,.07)",
    color: "#a9c7f7",
    fontSize: 10,
    lineHeight: 1.6,
  },
  pageFoot: { marginTop: 12, fontSize: 9, color: C.faint, lineHeight: 1.65 },
  code: { color: C.text, fontFamily: "Consolas, monospace" },
};

function fmtBytes(n) {
  if (!Number.isFinite(n)) return "-";
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

function fmtBps(n) {
  if (!Number.isFinite(n)) return "-";
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(2)} MB/s`;
  if (n >= 1024) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${Math.round(n)} B/s`;
}

function fmtLatency(ms) {
  if (ms === null || ms === undefined || !Number.isFinite(Number(ms))) return "—";
  return `${Math.round(Number(ms))} ms`;
}

function fmtDuration(ms) {
  if (!Number.isFinite(Number(ms)) || Number(ms) <= 0) return "—";
  const total = Math.floor(Number(ms) / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
}

function jobStatusText(status) {
  return {
    pending: "排队中",
    submitting: "提交中",
    queued: "节点排队",
    running: "生成中",
    completed: "已回传",
    failed: "失败",
    canceled: "已取消",
  }[status] || status || "未知";
}

function jobStatusColor(status) {
  if (status === "completed") return C.green;
  if (status === "failed") return C.red;
  if (status === "canceled") return C.faint;
  if (status === "running") return C.blue;
  if (status === "queued" || status === "submitting") return C.amber;
  return C.dim;
}

function jobProgress(status) {
  if (status === "completed") return 100;
  if (status === "failed") return 100;
  if (status === "running") return 58;
  if (status === "queued" || status === "submitting") return 16;
  return 0;
}

function openExternal(url) {
  if (!url) return;
  try {
    const rt = window.runtime || window.parent?.runtime;
    if (typeof rt?.BrowserOpenURL === "function") {
      rt.BrowserOpenURL(url);
      return;
    }
  } catch {
    /* 运行时不可用，走 window.open */
  }
  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    /* ignore */
  }
}

function blankNode() {
  return { name: "", url: "", openUrl: "", filesTarget: "", kind: "remote", weight: 1, maxConcurrency: 1 };
}

export function activate(host) {
  const React = host.React;
  if (!React) return;
  const h = React.createElement;
  const { useState, useEffect, useCallback, useRef } = React;

  function Hardware() {
    const [status, setStatus] = useState(null);
    const [error, setError] = useState("");
    const autoStartRef = useRef(false);
    const refreshBusyRef = useRef(false);
    const missesRef = useRef(0);
    const hasStatusRef = useRef(false);

    const refresh = useCallback(async () => {
      if (refreshBusyRef.current) return true;
      refreshBusyRef.current = true;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`${API}/admin/status`, {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        setStatus(await res.json());
        missesRef.current = 0;
        hasStatusRef.current = true;
        setError("");
        return true;
      } catch (e) {
        missesRef.current += 1;
        // 单次轮询失败很常见（管理器忙、端口探测慢、页面刚启动），
        // 连续两次失败才显示离线，避免界面来回闪。
        if (!hasStatusRef.current || missesRef.current >= 2) {
          setError(friendlyError(e));
        }
        return false;
      } finally {
        clearTimeout(timer);
        refreshBusyRef.current = false;
      }
    }, []);

    const wakeManager = useCallback(() => {
      if (autoStartRef.current) return;
      autoStartRef.current = true;
      try {
        const rt = window.runtime || window.parent?.runtime;
        if (typeof rt?.BrowserOpenURL === "function") {
          rt.BrowserOpenURL("beeftv-service-manager://start");
        }
      } catch {
        /* 运行时不可用，保持离线提示 */
      }
    }, []);

    useEffect(() => {
      let stopped = false;
      const tick = async () => {
        const ok = await refresh();
        if (!ok && !stopped && (!hasStatusRef.current || missesRef.current >= 2)) {
          wakeManager();
        }
      };
      tick();
      const timer = setInterval(tick, 3000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    }, [refresh, wakeManager]);

    return { status, error, refresh };
  }

  function App({ embedded = false, onOpenFull = null } = {}) {
    const { status, error, refresh } = Hardware();
    const [drafts, setDrafts] = useState({});
    const [nodeDrafts, setNodeDrafts] = useState({});
    const [newNode, setNewNode] = useState(blankNode);
    const [busy, setBusy] = useState("");
    const [purgeBusy, setPurgeBusy] = useState("");
    const [notice, setNotice] = useState(null);
    const [queueOpen, setQueueOpen] = useState(false);
    const [nodeModal, setNodeModal] = useState(null);
    const [svcConfig, setSvcConfig] = useState(null);
    const [localComfyOpen, setLocalComfyOpen] = useState(false);
    const [localComfyDraft, setLocalComfyDraft] = useState({
      installDir: "",
      port: "",
      startAfter: true,
    });
    const [localComfyDefaults, setLocalComfyDefaults] = useState(null);
    const [localComfyError, setLocalComfyError] = useState("");
    const [localComfyLoading, setLocalComfyLoading] = useState(false);
    const [sshOpen, setSshOpen] = useState(false);
    const [sshDraft, setSshDraft] = useState({ user: "root", port: 22, keyPath: "" });
    const [tokenBusy, setTokenBusy] = useState("");
    const [tokenUrls, setTokenUrls] = useState({});
    const [fileBusy, setFileBusy] = useState("");
    const [cloudView, setCloudView] = useState(null);
    const [cloudDraft, setCloudDraft] = useState({
      publicKey: "",
      privateKey: "",
      region: "cn-wlcb",
      zone: "",
      projectId: "",
    });
    const [cloudBusy, setCloudBusy] = useState("");
    const [cloudError, setCloudError] = useState("");
    const [cloudToast, setCloudToast] = useState(null);
    const [cloudMetrics, setCloudMetrics] = useState({});
    const cloudToastTimer = useRef(null);
    const cloudDraftTouched = useRef(false);
    const draftsRef = useRef(drafts);
    const nodeDraftsRef = useRef(nodeDrafts);
    draftsRef.current = drafts;
    nodeDraftsRef.current = nodeDrafts;

    const rootStyle = embedded
      ? {
          ...S.root,
          height: "100%",
          minHeight: 0,
          flex: "1 1 auto",
          position: "relative",
          containerType: "inline-size",
          padding: "16px 18px 24px",
        }
      : S.root;
    const modalOverlayStyle = embedded
      ? { ...S.modalOverlay, position: "absolute", zIndex: 40 }
      : S.modalOverlay;
    const drawerOverlayStyle = embedded
      ? { ...S.drawerOverlay, position: "absolute", zIndex: 45 }
      : S.drawerOverlay;

    useEffect(() => {
      if (!localComfyOpen) return undefined;
      const onKeyDown = (event) => {
        if (event.key === "Escape") setLocalComfyOpen(false);
      };
      window.addEventListener("keydown", onKeyDown);
      return () => window.removeEventListener("keydown", onKeyDown);
    }, [localComfyOpen]);

    useEffect(() => {
      if (status?.cloud) setCloudView(status.cloud);
    }, [status?.cloud]);

    useEffect(() => {
      if (!status?.cloud || cloudDraftTouched.current) return;
      setCloudDraft((prev) => ({
        ...prev,
        region: status.cloud.region || "cn-wlcb",
        zone: status.cloud.zone || "",
        projectId: status.cloud.projectId || "",
      }));
    }, [status?.cloud?.region, status?.cloud?.zone, status?.cloud?.projectId]);

    useEffect(() => {
      if (!status?.services) return;
      setDrafts((prev) => {
        const next = { ...prev };
        for (const svc of status.services) {
          if (!next[svc.id]) {
            next[svc.id] = {
              url: svc.url || "",
              parallel: svc.parallel ?? 1,
              autoStart: !!svc.autoStart,
            };
          }
        }
        return next;
      });
    }, [status]);

    useEffect(() => {
      if (!status?.comfyNodes) return;
      setNodeDrafts((prev) => {
        const next = { ...prev };
        for (const node of status.comfyNodes) {
          if (node.managed) continue;
          if (!next[node.id]) {
            next[node.id] = {
              name: node.name || "",
              url: node.url || "",
              openUrl: node.openUrl || "",
              kind: node.kind || "remote",
              weight: node.weight ?? 1,
              maxConcurrency: node.maxConcurrency ?? 1,
            };
          }
        }
        return next;
      });
    }, [status]);

    const patchDraft = (id, key, value) =>
      setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }));

    const patchNodeDraft = (id, key, value) =>
      setNodeDrafts((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }));

    const say = (text, isError = false) =>
      setNotice({ text: isError ? friendlyError(text) : String(text ?? ""), isError });

    const purgeModels = async (scope, gpuIndex) => {
      const key = scope === "gpu" ? `gpu:${gpuIndex}` : "all";
      if (purgeBusy) return;
      const counts = status?.dispatcher?.counts || {};
      const active = Number(counts.running || 0) + Number(counts.queued || 0) + Number(counts.submitting || 0);
      if (active > 0 && !window.confirm(`当前还有 ${active} 个任务在途，清空驻留模型可能导致任务失败，继续？`)) return;
      setPurgeBusy(key);
      try {
        const res = await fetch(`${API}/admin/hardware/purge`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ scope, gpuIndex }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(data?.message || "已清空驻留模型");
        await refresh();
      } catch (err) {
        say(`清空驻留模型失败：${String(err?.message || err)}`, true);
      } finally {
        setPurgeBusy("");
      }
    };

    const saveService = async (svc) => {
      const draft = draftsRef.current[svc.id] || {};
      const body = {};
      if ((draft.url || "") !== svc.url) body.url = String(draft.url || "").trim();
      if (svc.kind === "llm" && Number(draft.parallel) !== svc.parallel) {
        body.parallel = Number(draft.parallel);
      }
      if (Boolean(draft.autoStart) !== Boolean(svc.autoStart)) {
        body.autoStart = !!draft.autoStart;
      }
      if (!Object.keys(body).length) {
        say(`${svc.name} 没有改动`);
        return;
      }
      setBusy(`${svc.id}:save`);
      say("");
      try {
        const res = await fetch(`${API}/admin/services/${svc.id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(
          data.restartRequired
            ? `${svc.name} 已保存；地址变了，需要停止后重新启动才生效`
            : `${svc.name} 已保存`,
        );
        refresh();
      } catch (e) {
        say(`保存失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const control = async (svc, action) => {
      setBusy(`${svc.id}:${action}`);
      say("");
      try {
        const res = await fetch(`${API}/admin/services/${svc.id}/${action}`, { method: "POST" });
        const data = await res.json();
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        say(action === "start" ? `${svc.name} 正在启动…` : `${svc.name} 已停止`);
        setTimeout(refresh, 1200);
      } catch (e) {
        say(`${action === "start" ? "启动" : "停止"}失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const splitArgsText = (text) =>
      (String(text || "").match(/"[^"]*"|[^\s"]+/g) || []).map((item) =>
        item.startsWith('"') && item.endsWith('"') ? item.slice(1, -1) : item,
      );

    const svcCfgDraft = (svc) => {
      const setup = svc.setup || { mode: "none", exe: "", cwd: "", args: [] };
      if (svc.kind === "comfy") {
        return {
          installDir: svc.installDir || "",
          dataDir: "",
          gpuIndex: svc.gpuIndex ?? "",
          mode: setup.mode || "none",
          exe: setup.exe || "",
          cwd: setup.cwd || "",
          argsText: (setup.args || []).join(" "),
        };
      }
      if (svc.kind === "llm") {
        return {
          exe: setup.exe || "",
          cwd: setup.cwd || "",
          argsText: (setup.args || []).join("\n") || "--host 127.0.0.1\n--port {port}\n--parallel {parallel}\n--ctx-size 8192\n--flash-attn on",
          gpuIndex: svc.gpuIndex ?? "",
        };
      }
      return { start: setup.start || "", stop: setup.stop || "", cwd: setup.cwd || "" };
    };

    const openSvcConfig = (svc) => {
      setSvcConfig({ id: svc.id, name: svc.name, kind: svc.kind, draft: svcCfgDraft(svc), error: "", busy: false });
    };

    const patchSvcCfg = (key, value) => {
      setSvcConfig((current) =>
        current ? { ...current, draft: { ...current.draft, [key]: value }, error: "" } : current,
      );
    };

    const detectSvcPath = async () => {
      if (!svcConfig) return;
      const draft = svcConfig.draft;
      const dir =
        svcConfig.kind === "comfy"
          ? String(draft.installDir || "").trim()
          : String(draft.cwd || "").trim() || String(draft.exe || "").trim();
      if (!dir) {
        setSvcConfig({ ...svcConfig, error: "先在弹窗里填一个目录，再点探测" });
        return;
      }
      setSvcConfig({ ...svcConfig, busy: true, error: "" });
      try {
        const res = await fetch(`${API}/admin/detect`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ dir }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        if (svcConfig.kind === "comfy") {
          const main = (data.mainPy || [])[0] || "";
          if (!main) throw new Error(`这个目录里没找到 main.py：${dir}`);
          const install = /\\ComfyUI\\main\.py$/i.test(main)
            ? main.replace(/\\ComfyUI\\main\.py$/i, "")
            : main.replace(/\\main\.py$/i, "");
          setSvcConfig({ ...svcConfig, busy: false, draft: { ...draft, installDir: install } });
        } else if (svcConfig.kind === "llm") {
          const exe = (data.llamaServer || [])[0] || "";
          if (!exe) throw new Error(`这个目录里没找到 llama-server.exe：${dir}`);
          const gguf = (data.gguf || [])[0] || "";
          let argsText = draft.argsText || "";
          if (gguf && !argsText.includes("--model")) argsText = `${argsText}\n--model "${gguf}"`.trim();
          setSvcConfig({
            ...svcConfig,
            busy: false,
            draft: { ...draft, exe, cwd: exe.replace(/\\[^\\]+$/, ""), argsText },
          });
        } else {
          const start = (data.startPs1 || [])[0] || "";
          if (!start) throw new Error(`这个目录里没找到 start.ps1：${dir}`);
          const stop = (data.stopPs1 || [])[0] || "";
          setSvcConfig({ ...svcConfig, busy: false, draft: { ...draft, start, stop } });
        }
      } catch (e) {
        setSvcConfig({ ...svcConfig, busy: false, error: `探测失败：${e?.message || e}` });
      }
    };

    const saveSvcConfig = async () => {
      if (!svcConfig) return;
      const { id, name, kind, draft } = svcConfig;
      const body = {};
      if (kind === "comfy") {
        const installDir = String(draft.installDir || "").trim();
        if (installDir) {
          body.installDir = installDir;
          const dataDir = String(draft.dataDir || "").trim();
          if (dataDir) body.dataDir = dataDir;
        } else if (!String(draft.exe || "").trim()) {
          setSvcConfig({ ...svcConfig, error: "先填 ComfyUI 安装目录" });
          return;
        }
      } else if (kind === "llm") {
        const exe = String(draft.exe || "").trim();
        if (!exe) {
          setSvcConfig((current) => (current ? { ...current, error: "先填 llama-server.exe 的完整路径" } : current));
          return;
        }
        body.launch = { exe, cwd: String(draft.cwd || "").trim(), args: splitArgsText(draft.argsText) };
      } else {
        const start = String(draft.start || "").trim();
        if (!start) {
          setSvcConfig((current) => (current ? { ...current, error: "先填启动脚本路径" } : current));
          return;
        }
        body.start = start;
        body.stop = String(draft.stop || "").trim();
      }
      if (kind === "comfy" || kind === "llm") {
        body.gpuIndex = String(draft.gpuIndex ?? "").trim() === "" ? null : Number(draft.gpuIndex);
      }
      setSvcConfig((current) => (current ? { ...current, busy: true, error: "" } : current));
      try {
        const res = await fetch(`${API}/admin/services/${id}`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        setSvcConfig(null);
        say(`${name} 配置已保存`);
        refresh();
      } catch (e) {
        setSvcConfig((current) =>
          current ? { ...current, busy: false, error: `保存失败：${e?.message || e}` } : current,
        );
      }
    };

    const openLocalComfy = async () => {
      setLocalComfyOpen(true);
      setLocalComfyError("");
      setLocalComfyDefaults(null);
      setLocalComfyDraft({ installDir: "", port: "", startAfter: true });
      setLocalComfyLoading(true);
      try {
        const res = await fetch(`${API}/admin/local-comfyui/defaults`, { cache: "no-store" });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        setLocalComfyDefaults(data);
        setLocalComfyDraft({
          installDir: data.installDir || "",
          port: String(data.port || ""),
          startAfter: true,
        });
      } catch (e) {
        setLocalComfyError(`读取默认部署参数失败：${friendlyError(e)}`);
      } finally {
        setLocalComfyLoading(false);
      }
    };

    const addLocalComfy = async () => {
      const installDir = String(localComfyDraft.installDir || "").trim();
      const port = Number(localComfyDraft.port);
      if (!installDir) {
        setLocalComfyError("请填写部署位置（实例数据目录）");
        return;
      }
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        setLocalComfyError("端口必须是 1024-65535 之间的整数");
        return;
      }
      setBusy("service:add-comfy");
      setLocalComfyError("");
      say("");
      try {
        const res = await fetch(`${API}/admin/services`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            template: "local-comfyui",
            installDir,
            port,
          }),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || data?.ok === false) throw new Error(data?.error || `HTTP ${res.status}`);
        const svc = data.service;
        setLocalComfyOpen(false);
        let message = `已添加 ${svc?.name || "本地 ComfyUI"}（端口 ${svc?.port || port}）`;
        let startFailed = false;
        if (localComfyDraft.startAfter && data.created && svc?.id) {
          const startRes = await fetch(`${API}/admin/services/${encodeURIComponent(svc.id)}/start`, {
            method: "POST",
          });
          const startData = await startRes.json().catch(() => null);
          if (!startRes.ok || startData?.ok === false) {
            startFailed = true;
            message += `，但启动失败：${friendlyError(startData?.error || `HTTP ${startRes.status}`)}`;
          } else {
            message += "，正在启动…";
          }
        } else {
          message += "，尚未启动";
        }
        say(message, startFailed);
        setTimeout(refresh, 900);
      } catch (e) {
        const text = friendlyError(e);
        setLocalComfyError(text);
        say(`添加本地 ComfyUI 失败：${text}`, true);
      } finally {
        setBusy("");
      }
    };

    const saveNode = async (node) => {
      const draft = nodeDraftsRef.current[node.id] || {};
      setBusy(`node:${node.id}:save`);
      say("");
      try {
        const managed = Boolean(node.managed);
        const endpoint = managed
          ? `${API}/admin/services/${encodeURIComponent(node.serviceId || "comfyui")}`
          : `${API}/admin/nodes/${encodeURIComponent(node.id)}`;
        const body = managed
          ? { weight: Number(draft.weight), maxConcurrency: Number(draft.maxConcurrency) }
          : {
              name: draft.name,
              url: draft.url,
              openUrl: draft.openUrl || "",
              filesTarget: draft.filesTarget || "",
              kind: draft.kind || "remote",
              weight: Number(draft.weight),
              maxConcurrency: Number(draft.maxConcurrency),
            };
        const res = await fetch(endpoint, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(managed ? "本机 ComfyUI 权重和最大并发已保存" : `节点 ${data.node?.name || node.name} 已保存`);
        setNodeModal(null);
        refresh();
      } catch (e) {
        say(`保存节点失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const addNode = async () => {
      if (!String(newNode.url || "").trim()) {
        say("请先填 ComfyUI 地址", true);
        return;
      }
      setBusy("node:add");
      say("");
      try {
        const res = await fetch(`${API}/admin/nodes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: newNode.name || "ComfyUI 节点",
            url: newNode.url,
            openUrl: newNode.openUrl || "",
            filesTarget: newNode.filesTarget || "",
            kind: newNode.kind || "remote",
            weight: Number(newNode.weight),
            maxConcurrency: Number(newNode.maxConcurrency),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(`已添加节点 ${data.node?.name || ""}`);
        setNewNode(blankNode());
        setNodeModal(null);
        refresh();
      } catch (e) {
        say(`添加节点失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const removeNode = async (node) => {
      if (!window.confirm(`删除节点「${node.name}」？只会移除地址记录，不会停止远端服务。`)) return;
      setBusy(`node:${node.id}:delete`);
      say("");
      try {
        const res = await fetch(`${API}/admin/nodes/${node.id}`, { method: "DELETE" });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(`已删除节点 ${node.name}`);
        setNodeModal(null);
        refresh();
      } catch (e) {
        say(`删除节点失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const dispatcher = status?.dispatcher;
    const jobs = dispatcher?.jobs || [];
    const latestJobAt = jobs.reduce((max, job) => Math.max(max, Number(job.createdAt) || 0), 0);
    const pendingJobs = jobs.filter((job) => job.status === "pending");
    const runningJobs = jobs.filter((job) => ["submitting", "queued", "running"].includes(job.status));
    const completedJobs = jobs.filter((job) => job.status === "completed");
    const failedJobs = jobs.filter((job) => job.status === "failed" && Number(job.createdAt) === latestJobAt);

    const clearQueue = async () => {
      if (!pendingJobs.length) {
        say("当前没有排队任务");
        return;
      }
      if (!window.confirm(`清除 ${pendingJobs.length} 个排队任务？不会打断正在运行的任务。`)) return;
      setBusy("queue:clear");
      say("");
      try {
        const res = await fetch(`${API}/admin/queue/clear`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
        say(data.cleared ? `已清除 ${data.cleared} 个排队任务` : "没有排队任务");
        setQueueOpen(false);
        refresh();
      } catch (e) {
        say(`清除排队失败：${e?.message || e}`, true);
      } finally {
        setBusy("");
      }
    };

    const openJobOutput = (job) => {
      const output = job.outputs?.[0];
      if (!output?.url) {
        say("这个任务还没有回传输出", true);
        return;
      }
      const base = dispatcher?.url || API;
      openExternal(/^https?:\/\//i.test(output.url) ? output.url : `${base}${output.url}`);
    };

    const hw = status?.hardware;
    const manager = status?.manager;
    const gpuList =
      Array.isArray(hw?.gpus) && hw.gpus.length
        ? hw.gpus.slice(0, 2)
        : hw?.gpu
          ? [hw.gpu]
          : [];
    const dualGpu = gpuList.length > 1;

    const hwCards = [
      {
        label: "CPU",
        value: hw ? `${hw.cpu.usage.toFixed(1)}%` : "—",
        meta: hw ? `${hw.cpu.cores} 核 · ${hw.cpu.speedMHz} MHz` : "等待数据",
        percent: hw?.cpu.usage || 0,
        color: C.blue,
      },
      {
        label: "内存",
        value: hw ? `${hw.memory.percent.toFixed(1)}%` : "—",
        meta: hw ? `${fmtBytes(hw.memory.used)} / ${fmtBytes(hw.memory.total)}` : "等待数据",
        percent: hw?.memory.percent || 0,
        color: C.green,
        purge: { scope: "all", tooltip: "卸载所有本机 ComfyUI 驻留模型，并停止文本/多模态服务，释放内存和显存" },
      },
      {
        label: "网络",
        value: hw ? `↓ ${fmtBps(hw.network.rxBps)}` : "—",
        meta: hw ? `↑ ${fmtBps(hw.network.txBps)}` : "等待数据",
        percent: 0,
        color: C.amber,
      },
      ...(gpuList.length ? gpuList : [null]).flatMap((gpu, index) => {
        const gpuMemPercent =
          gpu && gpu.memoryTotalMB > 0
            ? (gpu.memoryUsedMB / gpu.memoryTotalMB) * 100
            : 0;
        const suffix = dualGpu ? ` · GPU ${index}` : "";
        return [
          {
            label: `显存${suffix}`,
            value: gpu ? `${gpuMemPercent.toFixed(0)}%` : "—",
            meta: gpu
              ? `${gpu.memoryUsedMB} / ${gpu.memoryTotalMB} MB`
              : "nvidia-smi 不可用",
            percent: gpuMemPercent,
            color: C.purple,
            purge: {
              scope: "gpu",
              gpuIndex: index,
              tooltip: `清空 GPU ${index} 上的驻留模型：卸载绑定该卡的 ComfyUI 模型，并停止归属该卡的文本/多模态服务`,
            },
          },
          {
            label: `CUDA 核心${suffix}`,
            value: gpu ? `${gpu.utilization}%` : "—",
            meta: gpu ? `GPU 利用率 · ${gpu.temperatureC}°C` : "nvidia-smi 不可用",
            percent: gpu?.utilization || 0,
            color: "#ff8a3d",
          },
        ];
      }),
    ];

    const nodes = status?.comfyNodes || [];
    const nodeOnlineCount = nodes.filter((n) => n.online).length;
    const maxNodeConcurrency = nodes.length ? Math.max(...nodes.map((n) => Number(n.maxConcurrency) || 1)) : 1;

    const copyDispatcher = async () => {
      const url = dispatcher?.url || "http://127.0.0.1:18090";
      try {
        await navigator.clipboard.writeText(url);
        say("已复制调度地址");
      } catch {
        say(`调度地址：${url}`);
      }
    };

    const cloud = cloudView || status?.cloud || null;
    const cloudInstances = cloud?.instances || [];
    const cloudMetricsKey = cloudInstances
      .map((inst) => `${inst.id}:${inst.state}:${inst.publicIp || ""}`)
      .join("|");

    useEffect(() => {
      const active = cloudInstances.filter((inst) => inst.state === "Running" && inst.publicIp);
      if (!active.length) {
        setCloudMetrics({});
        return undefined;
      }
      let stopped = false;
      const load = async () => {
        const next = {};
        await Promise.all(
          active.map(async (inst) => {
            try {
              const res = await fetch(`${API}/admin/cloud/instances/${encodeURIComponent(inst.id)}/metrics`, {
                cache: "no-store",
              });
              const data = await res.json().catch(() => null);
              next[inst.id] = res.ok
                ? data
                : { available: false, error: data?.error || `HTTP ${res.status}` };
            } catch (err) {
              next[inst.id] = { available: false, error: String(err?.message || err) };
            }
          }),
        );
        if (!stopped) setCloudMetrics(next);
      };
      load();
      const timer = setInterval(load, 5000);
      return () => {
        stopped = true;
        clearInterval(timer);
      };
    }, [cloudMetricsKey]);

    useEffect(() => {
      return () => {
        if (cloudToastTimer.current) clearTimeout(cloudToastTimer.current);
      };
    }, []);

    const showCloudToast = (text, code = 0) => {
      if (cloudToastTimer.current) clearTimeout(cloudToastTimer.current);
      setCloudToast({ text: friendlyError(text || "云端操作失败"), code: Number(code) || 0, at: Date.now() });
      cloudToastTimer.current = setTimeout(() => setCloudToast(null), 2000);
    };

    const openSshSettings = () => {
      setSshDraft({
        user: cloud?.ssh?.user || "root",
        port: Number(cloud?.ssh?.port || 22),
        keyPath: cloud?.ssh?.keyPath || "",
      });
      setSshOpen(true);
    };

    const saveSsh = async () => {
      setCloudBusy("ssh");
      setCloudError("");
      try {
        const port = Number(sshDraft.port);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("SSH 端口必须是 1-65535 的整数");
        const res = await fetch(`${API}/admin/cloud/config`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            ssh: {
              user: String(sshDraft.user || "root").trim() || "root",
              port,
              keyPath: String(sshDraft.keyPath || "").trim(),
            },
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "保存 SSH 设置失败");
        setCloudView(data.cloud);
        setSshOpen(false);
        say("SSH 设置已保存");
        await refresh();
      } catch (err) {
        const message = String(err?.message || err);
        setCloudError(message);
        say(message, true);
      } finally {
        setCloudBusy("");
      }
    };

    const fetchCloudToken = async (inst, { quiet = false } = {}) => {
      setTokenBusy(inst.id);
      try {
        const res = await fetch(`${API}/admin/cloud/instances/${encodeURIComponent(inst.id)}/token`, {
          method: "POST",
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "SSH 密钥获取失败");
        setTokenUrls((prev) => ({
          ...prev,
          [inst.id]: { openUrl: data.openUrl, jupyterUrl: data.jupyterUrl || "", fetchedAt: data.fetchedAt },
        }));
        if (!quiet) {
          setCloudError("");
        }
        return data;
      } catch (err) {
        if (!quiet) {
          const message = String(err?.message || err);
          setCloudError(message);
          say(message, true);
        }
        return null;
      } finally {
        setTokenBusy("");
      }
    };

    const applyTokenToNode = async (inst, openUrl, jupyterUrl = "") => {
      const targetUrl = String(inst.comfyUrl || "").replace(/\/+$/, "");
      const node = nodes.find((item) => String(item.url || "").replace(/\/+$/, "") === targetUrl);
      if (!node || !openUrl) return false;
      const body = { openUrl };
      if (jupyterUrl) body.filesTarget = jupyterUrl;
      const res = await fetch(`${API}/admin/nodes/${encodeURIComponent(node.id)}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || "同步节点打开地址失败");
      await refresh();
      return true;
    };

    const readCloudToken = async (inst) => {
      setCloudError("");
      const data = await fetchCloudToken(inst);
      if (!data?.openUrl) return;
      try {
        const applied = await applyTokenToNode(inst, data.openUrl, data.jupyterUrl || "");
        if (applied) {
          say(
            data.jupyterUrl
              ? `${inst.name} SSH 密钥和 JupyterLab 地址已获取，已自动同步到节点`
              : `${inst.name} SSH 密钥已获取，已自动同步到节点${data.jupyterError ? `；JupyterLab 地址获取失败：${friendlyError(data.jupyterError)}` : ""}`,
          );
        } else {
          say(
            data.jupyterUrl
              ? `${inst.name} SSH 密钥和 JupyterLab 地址已获取；加入节点时会自动带上`
              : `${inst.name} SSH 密钥已获取；加入节点时会自动带上${data.jupyterError ? `；JupyterLab 地址获取失败：${friendlyError(data.jupyterError)}` : ""}`,
          );
        }
      } catch (err) {
        const message = `SSH 密钥已获取，但同步节点失败：${String(err?.message || err)}`;
        setCloudError(message);
        say(message, true);
      }
    };

    const patchCloudDraft = (key, value) => {
      cloudDraftTouched.current = true;
      setCloudDraft((prev) => ({ ...prev, [key]: value }));
    };

    const saveCloud = async () => {
      setCloudBusy("save");
      setCloudError("");
      try {
        const body = {
          region: cloudDraft.region,
          zone: cloudDraft.zone,
          projectId: cloudDraft.projectId,
        };
        if (cloudDraft.publicKey.trim()) body.publicKey = cloudDraft.publicKey.trim();
        if (cloudDraft.privateKey.trim()) body.privateKey = cloudDraft.privateKey.trim();
        const res = await fetch(`${API}/admin/cloud/config`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "保存失败");
        setCloudView(data.cloud);
        cloudDraftTouched.current = false;
        setCloudDraft((prev) => ({ ...prev, publicKey: "", privateKey: "" }));
        say("优云 API 配置已保存");
        await refresh();
      } catch (err) {
        setCloudError(String(err?.message || err));
      } finally {
        setCloudBusy("");
      }
    };

    const testCloud = async () => {
      setCloudBusy("test");
      setCloudError("");
      try {
        const res = await fetch(`${API}/admin/cloud/test`, { method: "POST" });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "连接失败");
        say(`优云 API 连接正常，账号下共有 ${data.total} 台实例`);
      } catch (err) {
        const message = String(err?.message || err);
        setCloudError(message);
        say(`优云 API 连接失败：${message}`, true);
      } finally {
        setCloudBusy("");
      }
    };

    const loadCloudInstances = async (force = false) => {
      setCloudBusy("list");
      setCloudError("");
      try {
        const res = await fetch(`${API}/admin/cloud/instances${force ? "?refresh=1" : ""}`);
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "读取实例失败");
        setCloudView(data);
        say(`已读取 ${data.instances?.length || 0} 台优云实例`);
      } catch (err) {
        setCloudError(String(err?.message || err));
      } finally {
        setCloudBusy("");
      }
    };

    const cloudAction = async (inst, action, options = {}) => {
      const key = options.key || `${inst.id}:${action}`;
      const withoutGpu = Boolean(options.withoutGpuSpec);
      setCloudBusy(key);
      setCloudError("");
      try {
        const payload = withoutGpu ? { withoutGpuSpec: options.withoutGpuSpec } : {};
        const res = await fetch(`${API}/admin/cloud/instances/${encodeURIComponent(inst.id)}/${action}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok) {
          const problem = cloudErrorInfo(data, "操作失败");
          showCloudToast(problem.text, problem.code);
          const error = new Error(problem.text);
          error.toastShown = true;
          throw error;
        }
        if (data.instance) {
          setCloudView((prev) =>
            prev
              ? {
                  ...prev,
                  instances: (prev.instances || []).map((item) => (item.id === data.instance.id ? data.instance : item)),
                }
              : prev,
          );
        }
        say(
          `${inst.name} ${
            action === "start" ? (withoutGpu ? "正在无卡启动" : "正在有卡启动") : "正在关机"
          }`,
        );
        await loadCloudInstances(true);
      } catch (err) {
        const message = String(err?.message || err);
        setCloudError(message);
        if (!err?.toastShown) showCloudToast(message);
        say(message, true);
      } finally {
        setCloudBusy("");
      }
    };

    const addCloudNode = async (inst) => {
      if (!inst.comfyUrl) return;
      setCloudBusy(`${inst.id}:node`);
      setCloudError("");
      try {
        let openUrl = tokenUrls[inst.id]?.openUrl || inst.comfyUrl;
        let jupyterUrl = tokenUrls[inst.id]?.jupyterUrl || "";
        let tokenRead = Boolean(tokenUrls[inst.id]?.openUrl);
        if (!tokenRead && inst.state === "Running" && inst.publicIp) {
          const tokenData = await fetchCloudToken(inst, { quiet: true });
          if (tokenData?.openUrl) {
            openUrl = tokenData.openUrl;
            jupyterUrl = tokenData.jupyterUrl || jupyterUrl;
            tokenRead = true;
          }
        }
        const res = await fetch(`${API}/admin/nodes`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: inst.name,
            url: inst.comfyUrl,
            openUrl,
            filesTarget: jupyterUrl,
            kind: "cloud",
            weight: 1,
            maxConcurrency: 1,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "添加节点失败");
        say(tokenRead ? `${inst.name} 已加入节点，并带上 SSH 密钥${jupyterUrl ? "和 JupyterLab 地址" : ""}` : `${inst.name} 已加入节点；未获取到 SSH 密钥，可稍后点「SSH密钥获取」`);
        await refresh();
      } catch (err) {
        const message = String(err?.message || err);
        setCloudError(message);
        say(message, true);
      } finally {
        setCloudBusy("");
      }
    };

    const copyCloudSsh = async (inst) => {
      if (!inst.sshCommand) return;
      try {
        await navigator.clipboard.writeText(inst.sshCommand);
        say("已复制 SSH 登录命令");
      } catch {
        say(`SSH：${inst.sshCommand}`);
      }
    };

    const cloudUpdatedText = cloud?.lastSyncAt
      ? new Date(cloud.lastSyncAt).toLocaleTimeString("zh-CN", { hour12: false })
      : "尚未同步";

    const openNodeFiles = async (node) => {
      setFileBusy(node.id);
      try {
        const custom = String(node.filesTarget || "").trim();
        if (/^https?:\/\//i.test(custom)) {
          openExternal(custom);
          say(`${node.name} 已打开文件管理`);
          return;
        }
        if (node.kind === "cloud") {
          const targetUrl = String(node.url || "").replace(/\/+$/, "");
          const inst = cloudInstances.find((item) => String(item.comfyUrl || "").replace(/\/+$/, "") === targetUrl);
          if (!inst) throw new Error("没有找到对应的云端实例，先点「刷新实例」");
          const res = await fetch(`${API}/admin/cloud/instances/${encodeURIComponent(inst.id)}/software-url`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ software: "JupyterLab" }),
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data?.error || "获取 JupyterLab 地址失败");
          openExternal(data.url);
          say(`${inst.name} 已打开 JupyterLab 文件管理`);
          return;
        }
        const res = await fetch(`${API}/admin/nodes/${encodeURIComponent(node.id)}/open-files`, {
          method: "POST",
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data?.error || "打开文件管理器失败");
        say(`已打开文件管理：${data.path}`);
      } catch (err) {
        say(String(err?.message || err), true);
      } finally {
        setFileBusy("");
      }
    };

    const openNodeEditor = (node = null) => {
      if (!node) {
        setNewNode(blankNode());
        setNodeModal({ mode: "add" });
        return;
      }
      setNodeDrafts((prev) =>
        prev[node.id]
          ? prev
          : {
              ...prev,
              [node.id]: {
                name: node.name || "",
                url: node.url || "",
                openUrl: node.openUrl || "",
                filesTarget: node.filesTarget || "",
                kind: node.kind || "remote",
                weight: node.weight ?? 1,
                maxConcurrency: node.maxConcurrency ?? 1,
              },
            },
      );
      setNodeModal({ mode: "edit", id: node.id });
    };

    const modalNode = nodeModal?.mode === "edit" ? nodes.find((n) => n.id === nodeModal.id) : null;
    const modalDraft =
      nodeModal?.mode === "edit"
        ? nodeDrafts[nodeModal.id] || (modalNode ? nodeDrafts[nodeModal.id] : null) || blankNode()
        : newNode;
    const patchModalNode = (key, value) => {
      if (nodeModal?.mode === "edit" && nodeModal.id) patchNodeDraft(nodeModal.id, key, value);
      else setNewNode((prev) => ({ ...prev, [key]: value }));
    };

    const sectionHead = (title, hint, actions) =>
      h(
        "div",
        { style: S.sectionHead },
        h(
          "div",
          { style: S.sectionHeadMain },
          h("div", { style: S.sectionTitle }, title),
          hint ? h("div", { style: S.sectionHint }, hint) : null,
        ),
        actions ? h("div", { style: S.sectionActions }, actions) : null,
      );

    const allServices = status?.services || [];
    const comfyServiceList = allServices
      .filter((svc) => svc.kind === "comfy")
      .sort((a, b) => Number(a.port || 0) - Number(b.port || 0));
    const orderedServices = [
      ...comfyServiceList,
      ...allServices.filter((svc) => svc.kind !== "comfy"),
    ];
    const hasSecondComfy = comfyServiceList.length > 1;

    const serviceCards = orderedServices.map((svc) => {
      const draft = drafts[svc.id] || {
        url: svc.url,
        parallel: svc.parallel ?? 1,
        autoStart: !!svc.autoStart,
      };
      const isBusy = busy.startsWith(`${svc.id}:`);
      const comfyIndex = comfyServiceList.findIndex((item) => item.id === svc.id);
      const displayName =
        svc.kind === "comfy"
          ? hasSecondComfy
            ? `ComfyUI ${String(comfyIndex + 1).padStart(2, "0")}`
            : "ComfyUI"
          : svc.name;
      const gpuMissing =
        svc.kind === "comfy" &&
        svc.gpuPresent === false;
      const statusText = gpuMissing ? "待插卡" : svc.online ? "在线" : svc.running ? "启动中" : "已停止";
      const statusTone = gpuMissing ? C.amber : svc.online ? C.green : svc.running ? C.amber : C.faint;
      return h(
        "div",
        { key: svc.id, style: S.serviceCard },
        h(
          "div",
          { style: S.serviceHead },
          h("span", { style: S.dot(svc.online, statusTone) }),
          h("div", { style: S.serviceName, title: displayName }, displayName),
          h(
            "span",
            { style: { ...S.tag, color: statusTone, borderColor: `${statusTone}44` } },
            statusText,
          ),
          h("span", { style: S.tagBlue }, svc.local ? "本机" : "远程"),
          !svc.configured
            ? h("span", { style: { ...S.tag, color: C.amber, borderColor: `${C.amber}44` }, title: "还没填启动程序或启动脚本" }, "待配置")
            : null,
        ),
        h(
          "div",
          { style: S.serviceUrlBox },
          h("input", {
            style: { ...S.serviceUrlInput, opacity: isBusy ? 0.55 : 1 },
            type: "text",
            spellCheck: false,
            disabled: isBusy,
            value: draft.url || "",
            onChange: (e) => patchDraft(svc.id, "url", e.target.value),
          }),
          h(
            "button",
            {
              style: S.iconBtn,
              title: "打开服务地址",
              disabled: isBusy || !draft.url,
              onClick: () => openExternal(draft.url),
            },
            "↗",
          ),
        ),
        h(
          "div",
          { style: S.serviceMetaLine },
          h(
            "span",
            null,
            `端口 ${svc.port}${svc.fixedPort ? "（固定）" : ""} · 延迟 ${fmtLatency(svc.latencyMs)}${
              svc.needsAuth ? " · 需登录" : ""
            }`,
          ),
          svc.kind === "comfy"
            ? h(
                "span",
                {
                  style: {
                    ...S.tagBlue,
                    color: gpuMissing ? C.amber : C.purple,
                    borderColor: gpuMissing ? "rgba(245,158,11,.3)" : "rgba(168,85,247,.3)",
                  },
                  title: svc.gpuName || `绑定 GPU ${Number(svc.gpuIndex ?? 0)}`,
                },
                `GPU ${Number(svc.gpuIndex ?? 0)}${gpuMissing ? " · 待插卡" : ""}`,
              )
            : svc.kind === "llm"
              ? h(
                  "span",
                  { style: S.parallelWrap },
                  "并发",
                  h("input", {
                    style: S.parallelInput,
                    type: "number",
                    min: 1,
                    max: 8,
                    disabled: isBusy,
                    value: draft.parallel,
                    onChange: (e) => patchDraft(svc.id, "parallel", e.target.value),
                  }),
                )
              : null,
        ),
        svc.kind === "comfy"
          ? h(
              "div",
              { style: S.serviceModel },
              hasSecondComfy ? "复用 ComfyUI 环境与模型 · 独立数据目录" : "本机 ComfyUI 引擎",
            )
          : svc.kind === "llm" && svc.models?.length
            ? h("div", { style: S.serviceModel, title: svc.models.join(" / ") }, `模型：${svc.models.join(" / ")}`)
            : null,
        svc.kind === "comfy" && gpuMissing
          ? h(
              "div",
              { style: { ...S.serviceModel, color: C.amber } },
              `未检测到 GPU ${Number(svc.gpuIndex ?? 0)}，插卡后可启动`,
            )
          : null,
        svc.error && !gpuMissing
          ? h("div", { style: { ...S.serviceModel, color: "#ff9f99" } }, friendlyError(svc.error))
          : null,
        h(
          "div",
          { style: S.serviceFooter },
          svc.local
            ? h(
                "button",
                {
                  style: S.btnSmall("primary", isBusy || svc.running || gpuMissing || !svc.configured),
                  disabled: isBusy || svc.running || gpuMissing || !svc.configured,
                  title: !svc.configured
                    ? "先点「配置」填好启动程序，才能启动"
                    : gpuMissing
                      ? "没有检测到第二张显卡，插卡后再启动"
                      : "启动本地服务",
                  onClick: () => control(svc, "start"),
                },
                gpuMissing ? "插卡后启动" : "启动",
              )
            : null,
          svc.local
            ? h(
                "button",
                {
                  style: S.btnSmall("ghost", isBusy || !svc.running),
                  disabled: isBusy || !svc.running,
                  onClick: () => control(svc, "stop"),
                },
                "停止",
              )
            : null,
          svc.local
            ? h(
                "button",
                {
                  style: S.btnSmall("ghost", isBusy),
                  disabled: isBusy,
                  title: svc.kind === "comfy" ? "填 ComfyUI 安装目录与实例数据目录" : "填启动程序、工作目录或启动脚本",
                  onClick: () => openSvcConfig(svc),
                },
                "配置",
              )
            : null,
          h("button", { style: S.btnSmall("ghost", isBusy), disabled: isBusy, onClick: () => saveService(svc) }, "保存"),
          svc.local
            ? h(
                "label",
                { style: S.autoCheck, title: "管理器启动时自动拉起" },
                h("input", {
                  type: "checkbox",
                  checked: !!draft.autoStart,
                  disabled: isBusy || gpuMissing,
                  onChange: (e) => patchDraft(svc.id, "autoStart", e.target.checked),
                }),
                "自动拉起",
              )
            : h("span", { style: { ...S.autoCheck, marginLeft: "auto" } }, "远程只探测"),
        ),
      );
    });

    const nodeRows = nodes.map((node) => {
      const isLocal = node.managed;
      const stateText = !node.enabled ? "已禁用" : node.online ? (node.needsAuth ? "需登录" : "在线") : "离线";
      const stateColor = !node.enabled ? C.faint : node.online ? (node.needsAuth ? C.amber : C.green) : C.faint;
      return h(
        "div",
        { key: node.id, style: S.nodeRow },
        h(
          "div",
          { style: S.nodeNameCell, title: node.name },
          h("span", { style: S.dot(node.enabled && node.online, stateColor) }),
          h("span", { style: S.nodeNameText }, node.name),
          h("span", { style: S.tagBlue }, isLocal ? "本机" : node.kind === "cloud" ? "云端" : "远程"),
          isLocal && Number.isInteger(Number(node.gpuIndex))
            ? h("span", { style: { ...S.tag, color: C.purple, borderColor: "rgba(168,85,247,.25)" } }, `GPU ${Number(node.gpuIndex)}`)
            : null,
        ),
        h("span", { style: S.nodeUrlText, title: node.url }, node.url),
        h(
          "span",
          { style: { ...S.nodeState, color: stateColor } },
          h("span", { style: S.dot(node.enabled && node.online, stateColor) }),
          stateText,
        ),
        h("span", null, `${node.queueRunning || 0} / ${node.queuePending || 0}`),
        h("span", null, fmtLatency(node.latencyMs)),
        h("span", null, Number(node.weight ?? 1).toFixed(1)),
        h(
          "div",
          { style: S.nodeActions },
          h(
            "button",
            {
              style: S.btnSmall("ghost", fileBusy === node.id),
              disabled: fileBusy === node.id,
              title: "打开 ComfyUI output 上一级目录；云端打开 JupyterLab",
              onClick: () => openNodeFiles(node),
            },
            fileBusy === node.id ? "打开中…" : "文件管理",
          ),
          h(
            "button",
            {
              style: S.btnSmall("ghost"),
              onClick: () => openExternal(node.openUrl || node.url),
            },
            "打开 ComfyUI",
          ),
          h(
            "button",
            {
              style: S.btnSmall("ghost"),
              onClick: () => openNodeEditor(node),
            },
            "编辑",
          ),
        ),
      );
    });

    const jobRows = jobs.length
      ? jobs.slice(0, 100).map((job) => {
          const progress = jobProgress(job.status);
          const color = jobStatusColor(job.status);
          const historicalFailure = job.status === "failed" && Number(job.createdAt) < latestJobAt;
          const barColor = historicalFailure ? "rgba(255,93,85,.45)" : color;
          return h(
            "div",
            { key: job.id, style: S.jobRow },
            h("span", { style: S.jobId, title: job.id }, `#${job.id.replace(/^job-/, "")}`),
            h(
              "span",
              { style: S.jobTarget, title: `${job.nodeName || "等待分配"}${job.error ? ` · ${friendlyError(job.error)}` : ""}${historicalFailure ? " · 历史失败记录" : ""}` },
              h("span", {
                style: S.dot(job.status === "running" || job.status === "completed", color),
              }),
              job.nodeName || "等待分配",
            ),
            h(
              "div",
              { style: S.jobProgress },
              h(
                "div",
                { style: S.jobBarTrack },
                h("div", {
                  style: {
                    ...S.jobBarFill,
                    width: `${progress}%`,
                    background: barColor,
                    animation: job.status === "running" ? "bftv-pulse 1.6s ease-in-out infinite" : "none",
                  },
                }),
              ),
              h("div", { style: { ...S.jobBarLabel, color: historicalFailure ? C.dim : color } }, historicalFailure ? "历史失败" : jobStatusText(job.status)),
            ),
            h("span", { style: S.jobElapsed }, fmtDuration(job.elapsedMs)),
            job.outputs?.length
              ? h(
                  "button",
                  {
                    style: S.jobOutput,
                    onClick: () => openJobOutput(job),
                    title: "打开回传输出",
                  },
                  "查看输出",
                )
              : h("span", { style: S.jobStatusText }, job.status === "pending" ? "排队" : "—"),
          );
        })
      : h("div", { style: S.emptyJob }, "还没有任务。把 BeefTV 的 ComfyUI 地址指向调度器后提交工作流即可。");

    return h(
      "div",
      { style: rootStyle, className: "bftv-scroll" },
      h("style", null, SCROLL_CSS),
      h(
        "div",
        { style: embedded ? { ...S.shell, maxWidth: "none", width: "100%" } : S.shell },
        h(
          "div",
          { style: S.header },
          h(
            "div",
            null,
            h("h1", { style: S.h1 }, "端口整合"),
            h(
              "div",
              { style: S.sub },
              manager && !error
                ? `端口整合管理器已连接 · 运行 ${manager.uptimeSeconds}s`
                : error
                  ? manager
                    ? "端口整合管理器连接中断，正在自动重连…"
                    : "端口整合管理器未连接"
                  : "正在连接端口整合管理器…",
              h("span", { style: { color: C.faint } }, "|"),
              h(
                "span",
                { style: { color: !error && dispatcher?.listening ? C.green : C.faint } },
                error ? "调度器状态未知" : dispatcher?.listening ? "调度器在线" : "调度器离线",
              ),
            ),
          ),
          h(
            "div",
            { style: S.headerActions },
            h(
              "span",
              {
                style: {
                  ...S.pill,
                  color: error ? (manager ? C.amber : C.red) : C.green,
                  borderColor: error
                    ? manager
                      ? "rgba(245,166,35,.35)"
                      : "rgba(255,93,85,.35)"
                    : "rgba(61,220,132,.28)",
                },
              },
              h("span", { style: S.dot(true, error ? (manager ? C.amber : C.red) : C.green) }),
              error ? (manager ? "管理服务重连中" : "管理服务离线") : "管理服务在线",
            ),
            embedded && onOpenFull
              ? h("button", { style: S.btn("ghost"), onClick: onOpenFull }, "独立页")
              : null,
            h("button", { style: S.btn("ghost"), onClick: () => refresh() }, "刷新"),
          ),
        ),

        error
          ? h(
              "div",
              { style: S.err },
              manager
                ? `端口整合管理器暂时连不上：${error}。页面正在自动重连，并保留最后一次状态数据。`
                : `连不上端口整合管理器：${error}。页面会自动尝试启动；若仍失败，请重新打开 BeefTV，或运行插件目录下的 scripts\\start-manager.vbs。`,
            )
          : null,

        h(
          "div",
          {
            style: {
              ...S.hwGrid,
              gridTemplateColumns: embedded
                ? "repeat(auto-fit, minmax(min(168px, 100%), 1fr))"
                : `repeat(${hwCards.length}, minmax(0, 1fr))`,
            },
          },
          hwCards.map((card) =>
            h(
              "div",
              { key: card.label, style: S.hwCard },
              h(
                "div",
                { style: S.hwHead },
                h("div", { style: S.hwLabel }, card.label),
                card.purge
                  ? h(
                      "button",
                      {
                        style: {
                          ...S.hwPurge,
                          ...(purgeBusy ? S.hwPurgeBusy : null),
                        },
                        disabled: Boolean(purgeBusy),
                        title: card.purge.tooltip,
                        onClick: () => purgeModels(card.purge.scope, card.purge.gpuIndex),
                      },
                      purgeBusy === (card.purge.scope === "gpu" ? `gpu:${card.purge.gpuIndex}` : "all")
                        ? "清理中…"
                        : "清空驻留模型",
                    )
                  : null,
              ),
              h("div", { style: S.hwValue }, card.value),
              h("div", { style: S.hwMeta }, card.meta),
              h(
                "div",
                { style: S.bar },
                h("div", {
                  style: {
                    ...S.barFill,
                    width: `${Math.max(0, Math.min(100, card.percent))}%`,
                    background: card.color,
                  },
                }),
              ),
            ),
          ),
        ),

        sectionHead(
          "本地服务",
          "ComfyUI 多实例优先排列；单卡显示 ComfyUI，多实例显示 ComfyUI 01 / 02 / 03… 并标注绑定的 GPU。",
          h(
            React.Fragment,
            null,
            h("span", { style: S.tag }, `${allServices.filter((s) => s.local).length} 个本机服务`),
            h(
              "button",
              {
                style: S.btnSmall("primary", busy === "service:add-comfy"),
                disabled: busy === "service:add-comfy",
                title: "选择部署位置和端口，自动创建下一个 ComfyUI 实例",
                onClick: openLocalComfy,
              },
              "+ 添加本地 ComfyUI",
            ),
          ),
        ),
        h(
          "div",
          {
            style: embedded
              ? {
                  display: "grid",
                  gridTemplateColumns: "repeat(auto-fit, minmax(min(240px, 100%), 1fr))",
                  gap: 10,
                  paddingRight: 2,
                }
              : S.serviceGrid,
            className: "bftv-scroll",
          },
          serviceCards,
        ),

        sectionHead(
          "ComfyUI 集群调度",
          "BeefTV 只认一个调度地址，调度器按节点队列、延迟、权重和最大并发分配任务。",
          h(
            React.Fragment,
            null,
            h("span", { style: S.tagBlue }, `在线节点 ${nodeOnlineCount}/${nodes.length}`),
            h(
              "span",
              { style: { ...S.tag, color: dispatcher?.listening ? C.green : C.red, borderColor: dispatcher?.listening ? "rgba(61,220,132,.25)" : "rgba(255,93,85,.25)" } },
              dispatcher?.listening ? "调度器在线" : "调度器离线",
            ),
          ),
        ),
        h(
          "div",
          { style: S.clusterGrid, className: "bftv-cluster" },
          h(
            "div",
            { style: { ...S.panel, gridColumn: 2, gridRow: 1 } },
            h(
              "div",
              { style: S.panelHead },
              h(
                "div",
                null,
                h("div", { style: S.panelTitle }, "节点与调度入口"),
                h(
                  "div",
                  { style: S.panelHint },
                  `共 ${nodes.length} 个节点 · 本机节点由上方 ComfyUI 服务卡启停，其他地址只探测`,
                ),
              ),
              h(
                "button",
                { style: S.btnSmall("ghost"), onClick: () => openNodeEditor(null) },
                "添加节点",
              ),
            ),
            h(
              "div",
              { style: S.hero },
              h(
                "div",
                { style: { minWidth: 0 } },
                h("div", { style: S.heroEyebrow }, "BEEFTV 统一调度入口"),
                h("div", { style: S.heroUrl }, dispatcher?.url || "http://127.0.0.1:18090"),
                h(
                  "div",
                  { style: S.heroStats },
                  h("span", { style: S.heroStat }, h("b", { style: S.heroStatB }, `在线 ${nodeOnlineCount}`)),
                  h("span", { style: S.heroStat }, h("b", { style: S.heroStatB }, `运行 ${runningJobs.length}`)),
                  h("span", { style: S.heroStat }, h("b", { style: S.heroStatB }, `排队 ${pendingJobs.length}`)),
                  h("span", { style: S.heroStat }, `本次完成 ${completedJobs.length}`),
                ),
              ),
              h(
                "button",
                { style: S.btnSmall("primary"), onClick: copyDispatcher },
                "复制 ComfyUI API",
              ),
            ),
            h(
              "div",
              { style: S.tableHead },
              h("span", null, "节点"),
              h("span", null, "ComfyUI 地址"),
              h("span", null, "状态"),
              h("span", null, "队列"),
              h("span", null, "延迟"),
              h("span", null, "权重"),
              h("span", { style: { textAlign: "right" } }, "操作"),
            ),
            h(
              "div",
              { style: embedded ? { ...S.tableScroll, maxHeight: "none" } : S.tableScroll, className: "bftv-scroll" },
              nodeRows,
            ),
            h(
              "div",
              { style: S.nodeAddLink, onClick: () => openNodeEditor(null) },
              "＋ 添加 ComfyUI 节点",
              h("span", { style: { color: C.faint, fontSize: 9 } }, "（本机多卡 / 局域网 / 云端）"),
            ),
          ),
          h(
            "div",
            { style: { ...S.panel, gridColumn: 1, gridRow: 1, height: "100%" } },
            h(
              "div",
              { style: S.policyCard },
              h(
                "div",
                { style: S.policyHead },
                h("div", { style: S.panelTitle }, "调度策略"),
                h(
                  "span",
                  { style: { ...S.tagGreen, color: dispatcher?.listening ? "#9ee9bd" : C.faint } },
                  dispatcher?.listening ? "运行中" : "已停止",
                ),
              ),
              h(
                "div",
                { style: S.policyRow },
                h("div", { style: S.policyLabel }, "分配策略"),
                h(
                  "div",
                  { style: S.policyValue },
                  "最少排队优先",
                  h("span", { style: S.policyValueMuted }, "⌄"),
                ),
              ),
              h(
                "div",
                { style: S.policyRow },
                h("div", { style: S.policyLabel }, "每节点最大并发"),
                h(
                  "div",
                  { style: S.policyDual },
                  h("div", { style: S.policyValue }, "1", h("span", { style: S.policyValueMuted }, "最小")),
                  h("div", { style: S.policyValue }, String(maxNodeConcurrency), h("span", { style: S.policyValueMuted }, "最大")),
                ),
              ),
              h(
                "div",
                { style: S.policyRow },
                h("div", { style: S.policyLabel }, "健康检查 / 超时"),
                h(
                  "div",
                  { style: S.policyDual },
                  h("div", { style: S.policyValue }, "3 s", h("span", { style: S.policyValueMuted }, "状态")),
                  h("div", { style: S.policyValue }, "90 s", h("span", { style: S.policyValueMuted }, "超时")),
                ),
              ),
              h(
                "div",
                { style: S.policyRow },
                h("div", { style: S.policyLabel }, "失败策略"),
                h(
                  "div",
                  { style: S.policyValue },
                  "故障节点跳过",
                  h("span", { style: S.policyValueMuted }, "自动重试 0 次"),
                ),
              ),
              h("div", { style: S.policyDivider }),
              h(
                "div",
                { style: S.policySwitchRow },
                "完成自动回传",
                h(
                  "span",
                  { style: S.tagGreen },
                  h("span", { style: S.switchOn }, h("span", { style: S.switchKnob })),
                  "已启用",
                ),
              ),
              h(
                "div",
                { style: S.policySwitchRow },
                "输出文件保留",
                h("span", { style: { ...S.tag, color: C.dim } }, "不自动清理"),
              ),
              h(
                "div",
                { style: S.policyNote },
                "调度器只接管 ComfyUI；文本、语音服务仍按各自地址直连。每节点最大并发是同时在途的任务名额，不是 ComfyUI 总队列长度。策略参数当前为只读展示，后续版本开放修改。",
              ),
            ),
          ),
        ),

        sectionHead(
          "云端实例",
          "接入优云智算：读取实例、无卡/有卡启动、关机，并把有公网 IP 的实例加入 ComfyUI 节点。",
          h(
            React.Fragment,
            null,
            h("span", { style: S.tagBlue }, "优云智算"),
            h("span", { style: S.tag }, cloud?.configured ? "API 已配置" : "API 待配置"),
            h(
              "button",
              {
                style: S.btnSmall("ghost", cloudBusy === "list" || !cloud?.configured),
                disabled: cloudBusy === "list" || !cloud?.configured,
                onClick: () => loadCloudInstances(true),
              },
              cloudBusy === "list" ? "刷新中…" : "刷新实例",
            ),
          ),
        ),
        h(
          "div",
          { style: { position: "relative" } },
          cloudToast
            ? h(
                "div",
                { key: cloudToast.at, style: S.cloudToast, className: "bftv-cloud-toast" },
                cloudToast.text,
              )
            : null,
          h(
            "div",
            { style: S.cloudGrid },
          h(
            "div",
            { style: S.cloudCard },
            h(
              "div",
              { style: S.cloudHead },
              h(
                "div",
                null,
                h("div", { style: S.cloudTitle }, "优云 Compshare API"),
                h("div", { style: S.cloudHint }, "控制台「账户中心 → API 密钥」获取 AccessKey ID / Secret AccessKey"),
              ),
              h(
                "div",
                { style: { display: "flex", gap: 6, alignItems: "center" } },
                h("button", { style: S.btnSmall("ghost"), onClick: openSshSettings }, "SSH 设置"),
                h("span", { style: S.tag }, cloud?.configured ? "已保存" : "未保存"),
              ),
            ),
            h(
              "div",
              { style: S.cloudForm },
              h(
                "div",
                { style: S.cloudField },
                h("span", { style: S.label }, "AccessKey ID"),
                h("input", {
                  style: S.input,
                  type: "text",
                  spellCheck: false,
                  placeholder: cloud?.publicKeyMasked || "粘贴 AccessKey ID",
                  value: cloudDraft.publicKey,
                  onChange: (e) => patchCloudDraft("publicKey", e.target.value),
                }),
              ),
              h(
                "div",
                { style: S.cloudField },
                h("span", { style: S.label }, "Secret AccessKey"),
                h("input", {
                  style: S.input,
                  type: "password",
                  spellCheck: false,
                  placeholder: cloud?.hasPrivateKey ? "已保存，留空不修改" : "粘贴 Secret AccessKey",
                  value: cloudDraft.privateKey,
                  onChange: (e) => patchCloudDraft("privateKey", e.target.value),
                }),
              ),
              h(
                "div",
                { style: S.cloudFields },
                h(
                  "div",
                  { style: S.cloudField },
                  h("span", { style: S.label }, "地域 Region"),
                  h("input", {
                    style: S.input,
                    type: "text",
                    spellCheck: false,
                    placeholder: "cn-wlcb",
                    value: cloudDraft.region,
                    onChange: (e) => patchCloudDraft("region", e.target.value),
                  }),
                ),
                h(
                  "div",
                  { style: S.cloudField },
                  h("span", { style: S.label }, "可用区 Zone"),
                  h("input", {
                    style: S.input,
                    type: "text",
                    spellCheck: false,
                    placeholder: "可选",
                    value: cloudDraft.zone,
                    onChange: (e) => patchCloudDraft("zone", e.target.value),
                  }),
                ),
              ),
              h(
                "div",
                { style: S.cloudField },
                h("span", { style: S.label }, "项目 ID（可选）"),
                h("input", {
                  style: S.input,
                  type: "text",
                  spellCheck: false,
                  placeholder: "org-xxxx；留空查询全部项目",
                  value: cloudDraft.projectId,
                  onChange: (e) => patchCloudDraft("projectId", e.target.value),
                }),
              ),
            ),
            h(
              "div",
              { style: S.cloudActions },
              h(
                "button",
                { style: S.btn("primary", cloudBusy === "save"), disabled: cloudBusy === "save", onClick: saveCloud },
                "保存配置",
              ),
              h(
                "button",
                {
                  style: S.btn("ghost", cloudBusy === "test" || !cloud?.configured),
                  disabled: cloudBusy === "test" || !cloud?.configured,
                  onClick: testCloud,
                },
                "测试连接",
              ),
              h(
                "button",
                {
                  style: S.btn("ghost", cloudBusy === "list" || !cloud?.configured),
                  disabled: cloudBusy === "list" || !cloud?.configured,
                  onClick: () => loadCloudInstances(true),
                },
                cloudBusy === "list" ? "读取中…" : "读取实例",
              ),
            ),
            h("div", { style: { ...S.cloudHint, marginTop: 8 } }, "密钥只保存在本机 manager/cloud-secrets.json，不会通过状态接口回传。"),
            cloudError ? h("div", { style: S.cloudError }, friendlyError(cloudError)) : null,
          ),
          h(
            "div",
            { style: S.cloudCard },
            h(
              "div",
              { style: S.cloudHead },
              h(
                "div",
                null,
                h("div", { style: S.cloudTitle }, `实例列表${cloudInstances.length ? ` · ${cloudInstances.length} 台` : ""}`),
                h("div", { style: S.cloudHint }, `上次同步 ${cloudUpdatedText} · 状态以优云 API 为准`),
              ),
              h("span", { style: S.tag }, "只读 / 手动启停"),
            ),
            h(
              "div",
              {
                style: {
                  ...S.cloudListScroll,
                  overflowY: cloudInstances.length > 3 ? "auto" : "hidden",
                },
                className: "bftv-scroll",
              },
              cloudInstances.length
                ? cloudInstances.map((inst) => {
                    const running = inst.state === "Running";
                    const stopping = cloudBusy === `${inst.id}:stop`;
                    const starting = cloudBusy === `${inst.id}:start`;
                    const noGpuStarting = cloudBusy === `${inst.id}:start:nogpu`;
                    const actionBusy = starting || stopping || noGpuStarting;
                    const nodeBusy = cloudBusy === `${inst.id}:node`;
                    const alreadyNode = nodes.some((node) => node.url === inst.comfyUrl);
                    const stateColor = running ? C.green : inst.state === "Stopped" ? C.faint : C.amber;
                    const live = cloudMetrics[inst.id] || null;
                    const liveAvailable = running && live?.available;
                    const metric = (key) =>
                      liveAvailable && Number.isFinite(Number(live?.[key])) ? Number(live[key]) : null;
                    const networkBps =
                      liveAvailable && Number.isFinite(Number(live?.networkRxBps)) && Number.isFinite(Number(live?.networkTxBps))
                        ? Number(live.networkRxBps) + Number(live.networkTxBps)
                        : null;
                    const liveCell = (label, value, percent, color, title = "") =>
                      h(
                        "div",
                        { style: S.cloudLiveCell, title },
                        h("div", { style: S.cloudLiveLabel }, label),
                        h("div", { style: S.cloudLiveValue }, value),
                        h(
                          "div",
                          { style: S.cloudLiveBar },
                          h("div", {
                            style: {
                              ...S.cloudLiveBarFill,
                              width: `${Math.max(0, Math.min(100, percent))}%`,
                              background: color,
                            },
                          }),
                        ),
                      );
                    return h(
                      "div",
                      { key: inst.id, style: S.cloudItem },
                      h(
                        "div",
                        { style: S.cloudMain },
                        h(
                          "div",
                          { style: S.cloudNameRow },
                          h("span", { style: S.dot(running, stateColor) }),
                          h("span", { style: S.cloudName, title: inst.name }, inst.name),
                          h(
                            "span",
                            { style: { ...S.tag, color: stateColor, borderColor: `${stateColor}55` } },
                            inst.stateLabel,
                          ),
                          alreadyNode ? h("span", { style: S.tagBlue }, "已加入节点") : null,
                          inst.tokenAvailable || tokenUrls[inst.id] ? h("span", { style: S.tagBlue }, "密钥已获取") : null,
                        ),
                        h(
                          "div",
                          { style: S.cloudMeta },
                          `${inst.id} · ${inst.gpu || 0} × ${inst.gpuType || "GPU"} · ${inst.cpu || 0} 核 / ${Math.round((inst.memoryMB || 0) / 1024)} GB · ${inst.zone || "—"}`,
                        ),
                        h(
                          "div",
                          { style: S.cloudMeta },
                          inst.publicIp
                            ? `公网 ${inst.publicIp} · ${inst.comfyUrl || "ComfyUI 地址待确认"}`
                            : "无公网 IP；关机状态或未绑定 EIP 时无法直连 ComfyUI",
                        ),
                        inst.sshCommand ? h("div", { style: S.cloudMeta }, inst.sshCommand) : null,
                      ),
                      h(
                        "div",
                        { style: S.cloudLive, title: live?.error || "" },
                        h(
                          "div",
                          { style: S.cloudLiveHead },
                          h("span", { style: S.cloudLiveTitle }, "实时状态"),
                          h(
                            "span",
                            { style: S.cloudRegionTag, title: `${inst.region || "—"} · ${inst.zone || "—"}` },
                            `${inst.region || "—"}${inst.zone ? ` · ${inst.zone}` : ""}`,
                          ),
                        ),
                        h(
                          "div",
                          { style: S.cloudLiveGrid },
                          liveCell(
                            "CPU",
                            metric("cpuPercent") === null ? "—" : `${Number(live.cpuPercent).toFixed(0)}%`,
                            metric("cpuPercent") || 0,
                            C.blue,
                            liveAvailable ? "实例 CPU 使用率" : live?.error || "实例未运行或 SSH 状态不可用",
                          ),
                          liveCell(
                            "内存",
                            metric("memoryPercent") === null ? "—" : `${Number(live.memoryPercent).toFixed(0)}%`,
                            metric("memoryPercent") || 0,
                            C.green,
                            metric("memoryUsedMB") !== null
                              ? `${metric("memoryUsedMB")} / ${metric("memoryTotalMB")} MB`
                              : "等待 SSH 数据",
                          ),
                          liveCell(
                            "网络",
                            networkBps === null ? "—" : fmtBps(networkBps),
                            networkBps === null ? 0 : Math.min(100, (networkBps / (10 * 1024 * 1024)) * 100),
                            C.amber,
                            metric("networkRxBps") !== null
                              ? `下行 ${fmtBps(metric("networkRxBps"))} / 上行 ${fmtBps(metric("networkTxBps"))}`
                              : "等待 SSH 数据",
                          ),
                          liveCell(
                            "GPU",
                            metric("gpuPercent") === null ? "—" : `${Number(live.gpuPercent).toFixed(0)}%`,
                            metric("gpuPercent") || 0,
                            C.purple,
                            metric("gpuPercent") !== null
                              ? `${live.gpuCount || 0} 卡${Number(live.gpuCount) > 1 ? "平均" : ""} · 显存 ${Number(live.gpuMemoryPercent || 0).toFixed(0)}%`
                              : "无 GPU 指标或实例未运行",
                          ),
                        ),
                      ),
                      h(
                        "div",
                        { style: S.cloudItemActions },
                        running && inst.publicIp
                          ? h(
                              "button",
                              {
                                style: S.btnSmall("ghost", tokenBusy === inst.id),
                                disabled: tokenBusy === inst.id,
                                title: "通过 SSH 读取 /root/.yanhuo/token，并同时获取 JupyterLab 地址",
                                onClick: () => readCloudToken(inst),
                              },
                              tokenBusy === inst.id ? "获取中…" : "SSH密钥获取",
                            )
                          : null,
                        inst.state === "Stopped"
                          ? h(
                              "button",
                              {
                                style: S.btnSmall("ghost", actionBusy || inst.supportWithoutGpuStart === false),
                                disabled: actionBusy || inst.supportWithoutGpuStart === false,
                                title: "无卡模式启动：默认 2核4G，只用于配置环境和取素材，不会启动 GPU/ComfyUI",
                                onClick: () =>
                                  cloudAction(inst, "start", {
                                    withoutGpuSpec: "A",
                                    key: `${inst.id}:start:nogpu`,
                                  }),
                              },
                              noGpuStarting ? "无卡启动中…" : "无卡启动",
                            )
                          : null,
                        h(
                          "button",
                          {
                            style: S.btnSmall(
                              running ? "danger" : "primary",
                              actionBusy || (running ? false : inst.state !== "Stopped"),
                            ),
                            disabled: actionBusy || (running ? false : inst.state !== "Stopped"),
                            onClick: () => cloudAction(inst, running ? "stop" : "start"),
                          },
                          starting ? "有卡启动中…" : stopping ? "关机中…" : running ? "关机" : inst.state === "Stopped" ? "有卡启动" : inst.stateLabel,
                        ),
                        inst.comfyUrl && !alreadyNode
                          ? h(
                              "button",
                              {
                                style: S.btnSmall("ghost", nodeBusy || !running),
                                disabled: nodeBusy || !running,
                                onClick: () => addCloudNode(inst),
                              },
                              nodeBusy ? "加入中…" : "加入节点",
                            )
                          : null,
                        inst.sshCommand
                          ? h(
                              "button",
                              { style: S.btnSmall("ghost"), title: "复制优云返回的 SSH 登录命令，不执行登录", onClick: () => copyCloudSsh(inst) },
                              "复制 SSH",
                            )
                          : null,
                      ),
                    );
                  })
                : h(
                    "div",
                    { style: S.cloudEmpty },
                    h("div", { style: { fontSize: 12, color: C.dim } }, cloud?.configured ? "还没有读取到实例" : "先保存优云 ACCKEY"),
                    h("div", null, cloud?.configured ? "点「刷新实例」从优云读取；列表会随实例数量在这里滚动。" : "保存 AccessKey ID 和 Secret AccessKey 后，再点「读取实例」。"),
                  ),
            ),
            h(
              "div",
              { style: { marginTop: 8, paddingTop: 8, borderTop: `1px solid ${C.lineSoft}`, fontSize: 9, color: C.faint, lineHeight: 1.6 } },
              "运行中实例可直接「加入节点」：SSH 配置可用时会自动带上 Token 打开地址和 JupyterLab 文件管理地址；关机实例先无卡/有卡启动，未绑定 EIP 的实例无法直连 ComfyUI。",
            ),
          ),
          ),
        ),

        h(
          "div",
          { style: S.jobsPanel },
          h(
            "div",
            { style: S.jobsHead },
            h(
              "div",
              null,
              h("div", { style: S.jobsTitle }, "任务与回传"),
              h("div", { style: S.jobsSub }, dispatcher ? `调度入口 ${dispatcher.url} · 只接管 ComfyUI · 最近 100 条，旧失败标记为历史` : "调度器未启动"),
            ),
            h(
              "div",
              { style: S.jobsHeadMeta },
              h("span", { style: S.tagBlue }, `运行中 ${runningJobs.length}`),
              h("span", { style: S.tag }, `排队 ${pendingJobs.length}`),
              h("span", { style: S.tagGreen }, `本次完成 ${completedJobs.length}`),
            ),
          ),
          h(
            "div",
            { style: S.jobsBody, className: "bftv-jobs" },
            h(
              "div",
              { style: S.jobList },
              h(
                "div",
                { style: S.jobTableHead },
                h("span", null, "任务"),
                h("span", null, "目标"),
                h("span", null, "进度"),
                h("span", { style: { textAlign: "right" } }, "耗时"),
                h("span", { style: { textAlign: "right" } }, "回传"),
              ),
              h(
                "div",
                { style: embedded ? { ...S.jobScroll, maxHeight: "none" } : S.jobScroll, className: "bftv-scroll" },
                jobRows,
              ),
            ),
            h(
              "div",
              { style: S.jobSide, className: "bftv-scroll" },
              h("div", { style: S.queueTitle }, "队列与回传"),
              h(
                "div",
                { style: S.queueStat },
                h(
                  "div",
                  { style: S.queueCount },
                  h("b", { style: S.queueCountB }, pendingJobs.length),
                  h("span", { style: S.queueCountSpan }, "个任务等待空闲节点"),
                ),
                h(
                  "div",
                  { style: S.queueActions },
                  h("button", { style: S.queueBtn(false, false), onClick: () => setQueueOpen(true) }, "排队明细"),
                  h(
                    "button",
                    {
                      style: S.queueBtn(true, busy === "queue:clear" || !pendingJobs.length),
                      disabled: busy === "queue:clear" || !pendingJobs.length,
                      onClick: clearQueue,
                    },
                    "一键清除",
                  ),
                ),
              ),
              h(
                "div",
                { style: S.queueLine },
                h("span", null, "调度入口"),
                h("b", { style: S.queueLineB }, dispatcher?.url || "—"),
              ),
              h(
                "div",
                { style: S.queueLine },
                h("span", null, "输出回传"),
                h("b", { style: S.queueLineB }, dispatcher?.outputDir || "data/dispatch"),
              ),
              h(
                "div",
                { style: S.queueLine },
                h("span", null, "访问方式"),
                h("b", { style: S.queueLineB }, "调度器 /view"),
              ),
              h(
                "div",
                { style: S.queueLine },
                h("span", null, "失败任务"),
                h("b", { style: { ...S.queueLineB, color: failedJobs.length ? C.red : C.green } }, failedJobs.length),
              ),
              h("div", { style: { ...S.queueTitle, marginTop: 10 } }, "节点负载"),
              nodes.length
                ? nodes.slice(0, 6).map((node) =>
                    h(
                      "div",
                      { key: node.id, style: S.queueNodeRow },
                      h("span", { style: S.dot(node.online && node.enabled) }),
                      h("span", { style: S.queueNodeName, title: node.name }, node.name),
                      h("span", { style: S.queueNodeMeta }, node.online ? `队列 ${node.queueRunning || 0}/${node.queuePending || 0}` : "离线"),
                    ),
                  )
                : h("div", { style: S.emptyJob }, "还没有登记节点。"),
              h("div", { style: S.footerNote }, "调度器只接管 ComfyUI；文本、语音服务仍按各自地址直连。"),
            ),
          ),
        ),

        h(
          "div",
          { style: S.pageFoot },
          "V1.0 自定义工作流与画布输出适配：密钥只保存在本机 manager/cloud-secrets.json，不通过状态接口回传。",
        ),

        queueOpen
          ? h(
              "div",
              { style: modalOverlayStyle, onClick: () => setQueueOpen(false) },
              h(
                "div",
                { style: S.modal, onClick: (event) => event.stopPropagation() },
                h(
                  "div",
                  { style: S.modalHead },
                  h("div", { style: S.modalTitle }, `排队任务明细 · ${pendingJobs.length}`),
                  h("button", { style: S.btnSmall("ghost"), onClick: () => setQueueOpen(false) }, "关闭"),
                ),
                h(
                  "div",
                  { style: S.modalBody },
                  pendingJobs.length
                    ? h(
                        "div",
                        null,
                        h(
                          "div",
                          { style: { ...S.modalRow, ...S.modalTh } },
                          h("span", null, "任务号"),
                          h("span", null, "目标"),
                          h("span", null, "提交时间"),
                          h("span", null, "已等待"),
                        ),
                        pendingJobs.map((job) =>
                          h(
                            "div",
                            { key: job.id, style: S.modalRow },
                            h("span", { style: S.jobId }, `#${job.id.replace(/^job-/, "")}`),
                            h("span", null, job.nodeName || "等待分配"),
                            h("span", null, new Date(job.createdAt).toLocaleTimeString("zh-CN", { hour12: false })),
                            h("span", null, fmtDuration(Date.now() - job.createdAt)),
                          ),
                        ),
                      )
                    : h("div", { style: S.emptyJob }, "当前没有排队任务。"),
                ),
              ),
            )
          : null,

        nodeModal
          ? h(
              "div",
              { style: modalOverlayStyle, onClick: () => setNodeModal(null) },
              h(
                "div",
                { style: S.modal, onClick: (event) => event.stopPropagation() },
                h(
                  "div",
                  { style: S.modalHead },
                  h("div", { style: S.modalTitle }, nodeModal.mode === "add" ? "添加 ComfyUI 节点" : modalNode?.managed ? "编辑本机节点" : "编辑 ComfyUI 节点"),
                  h("button", { style: S.btnSmall("ghost"), onClick: () => setNodeModal(null) }, "关闭"),
                ),
                h(
                  "div",
                  { style: S.modalBody },
                  modalNode?.managed
                    ? h(
                        "div",
                        { style: { fontSize: 10, color: C.dim, lineHeight: 1.7, marginBottom: 9 } },
                        "本机 ComfyUI 节点只允许修改调度权重和最大并发；名称、地址、打开地址和类型在 ComfyUI 服务卡里管理。",
                      )
                    : null,
                  h(
                    "div",
                    { style: S.modalGrid },
                    h(
                      "div",
                      { style: S.modalField },
                      h("span", { style: S.label }, "名称"),
                      h("input", {
                        style: S.input,
                        type: "text",
                        placeholder: "例如：4090 工位 / 云端 A",
                        disabled: modalNode?.managed,
                        value: modalDraft.name || "",
                        onChange: (e) => patchModalNode("name", e.target.value),
                      }),
                    ),
                    h(
                      "div",
                      { style: S.modalField },
                      h("span", { style: S.label }, "ComfyUI 地址"),
                      h("input", {
                        style: S.input,
                        type: "text",
                        spellCheck: false,
                        placeholder: "http://192.168.1.20:8188",
                        disabled: modalNode?.managed,
                        value: modalDraft.url || "",
                        onChange: (e) => patchModalNode("url", e.target.value),
                      }),
                    ),
                  ),
                  h(
                    "div",
                    { style: { ...S.modalField, marginTop: 8 } },
                    h("span", { style: S.label }, "打开地址（可选）"),
                    h("input", {
                      style: S.input,
                      type: "text",
                      spellCheck: false,
                      placeholder: "留空则打开 ComfyUI 地址；可填带 Token 的链接",
                      disabled: modalNode?.managed,
                      value: modalDraft.openUrl || "",
                      onChange: (e) => patchModalNode("openUrl", e.target.value),
                    }),
                  ),
                  !modalNode?.managed
                    ? h(
                        "div",
                        { style: { ...S.modalField, marginTop: 8 } },
                        h("span", { style: S.label }, "文件管理（可选）"),
                        h("input", {
                          style: S.input,
                          type: "text",
                          spellCheck: false,
                          placeholder: "局域网填 \\\\192.168.1.20\\ComfyUI；云端可留空自动取 JupyterLab",
                          value: modalDraft.filesTarget || "",
                          onChange: (e) => patchModalNode("filesTarget", e.target.value),
                        }),
                      )
                    : null,
                  h(
                    "div",
                    { style: { ...S.modalGrid, marginTop: 8 } },
                    h(
                      "div",
                      { style: S.modalField },
                      h("span", { style: S.label }, "类型"),
                      h(
                        "select",
                        {
                          style: S.input,
                          value: modalDraft.kind || "remote",
                          disabled: modalNode?.managed,
                          onChange: (e) => patchModalNode("kind", e.target.value),
                        },
                        h("option", { value: "remote" }, "局域网 / 远程"),
                        h("option", { value: "cloud" }, "云端"),
                      ),
                    ),
                    h(
                      "div",
                      { style: S.modalGrid },
                      h(
                        "div",
                        { style: S.modalField },
                        h("span", { style: S.label }, "权重（建议 1.0）"),
                        h("input", {
                          style: S.input,
                          type: "number",
                          min: 0.1,
                          max: 100,
                          step: 0.1,
                          value: modalDraft.weight,
                          onChange: (e) => patchModalNode("weight", e.target.value),
                        }),
                      ),
                      h(
                        "div",
                        { style: S.modalField },
                        h("span", { style: S.label }, "最大并发（单实例建议 1）"),
                        h("input", {
                          style: S.input,
                          type: "number",
                          min: 1,
                          max: 16,
                          value: modalDraft.maxConcurrency,
                          onChange: (e) => patchModalNode("maxConcurrency", e.target.value),
                        }),
                      ),
                    ),
                  ),
                  h(
                    "div",
                    { style: S.modalFooter },
                    nodeModal.mode === "edit" && !modalNode?.managed
                      ? h(
                          "button",
                          {
                            style: { ...S.btn("danger"), marginRight: "auto" },
                            disabled: busy.startsWith(`node:${nodeModal.id}:`),
                            onClick: () => removeNode(modalNode),
                          },
                          "删除节点",
                        )
                      : null,
                    h("button", { style: S.btn("ghost"), onClick: () => setNodeModal(null) }, "取消"),
                    h(
                      "button",
                      {
                        style: S.btn("primary", busy === "node:add" || (nodeModal.mode === "edit" && busy.startsWith(`node:${nodeModal.id}:`))),
                        disabled: busy === "node:add" || (nodeModal.mode === "edit" && busy.startsWith(`node:${nodeModal.id}:`)),
                        onClick: () => (nodeModal.mode === "add" ? addNode() : saveNode(modalNode)),
                      },
                      nodeModal.mode === "add" ? "添加节点" : modalNode?.managed ? "保存权重 / 并发" : "保存节点",
                    ),
                  ),
                ),
              ),
            )
          : null,

        svcConfig
          ? h(
              "div",
              { style: modalOverlayStyle, onClick: () => setSvcConfig(null) },
              h(
                "div",
                { style: { ...S.modal, width: 560, maxWidth: "92vw" }, onClick: (event) => event.stopPropagation() },
                h(
                  "div",
                  { style: S.modalHead },
                  h("div", { style: S.modalTitle }, `${svcConfig.name} · 配置启动方式`),
                  h("button", { style: S.btnSmall("ghost"), onClick: () => setSvcConfig(null) }, "关闭"),
                ),
                h(
                  "div",
                  { style: { ...S.modalBody, maxHeight: "70vh", overflowY: "auto" } },
                  svcConfig.kind === "comfy"
                    ? h(
                        "div",
                        null,
                        h(
                          "div",
                          { style: S.modalField },
                          h("span", { style: S.label }, "ComfyUI 安装目录"),
                          h("input", {
                            style: S.input,
                            type: "text",
                            spellCheck: false,
                            placeholder: svcConfig.draft.exe
                              ? "留空＝继续用现在的启动参数；填了会按安装目录重算"
                              : "例如 D:\\ComfyUI_windows_portable",
                            value: svcConfig.draft.installDir || "",
                            onChange: (e) => patchSvcCfg("installDir", e.target.value),
                          }),
                        ),
                        svcConfig.draft.exe
                          ? h(
                              "div",
                              { style: { ...S.modalField, marginTop: 8 } },
                              h("span", { style: S.label }, "当前启动参数"),
                              h(
                                "div",
                                { style: { fontSize: 10, color: C.dim, lineHeight: 1.8, wordBreak: "break-all" } },
                                h("div", null, `程序：${svcConfig.draft.exe}`),
                                h("div", null, `工作目录：${svcConfig.draft.cwd || "（程序所在目录）"}`),
                                h("div", null, `参数：${svcConfig.draft.argsText || "（无）"}`),
                              ),
                            )
                          : null,
                        h(
                          "div",
                          { style: { fontSize: 10, color: C.faint, lineHeight: 1.7, marginTop: 4 } },
                          "填含 ComfyUI\\main.py 的那一层。插件会自己找 python_embeded\\python.exe，并拼上 --listen 127.0.0.1 --port {port}；第二实例记得填独立数据目录。",
                        ),
                        h(
                          "div",
                          { style: { ...S.modalField, marginTop: 8 } },
                          h("span", { style: S.label }, "实例数据目录（可选）"),
                          h("input", {
                            style: S.input,
                            type: "text",
                            spellCheck: false,
                            placeholder: "留空用 ComfyUI 自带 output；第二实例建议填，例如 D:\\ComfyUI_data\\comfy-2",
                            value: svcConfig.draft.dataDir || "",
                            onChange: (e) => patchSvcCfg("dataDir", e.target.value),
                          }),
                        ),
                      )
                    : svcConfig.kind === "llm"
                      ? h(
                          "div",
                          null,
                          h(
                            "div",
                            { style: S.modalField },
                            h("span", { style: S.label }, "启动程序（llama-server.exe）"),
                            h("input", {
                              style: S.input,
                              type: "text",
                              spellCheck: false,
                              placeholder: "例如 D:\\llama.cpp\\build\\bin\\llama-server.exe",
                              value: svcConfig.draft.exe || "",
                              onChange: (e) => patchSvcCfg("exe", e.target.value),
                            }),
                          ),
                          h(
                            "div",
                            { style: { ...S.modalField, marginTop: 8 } },
                            h("span", { style: S.label }, "工作目录"),
                            h("input", {
                              style: S.input,
                              type: "text",
                              spellCheck: false,
                              placeholder: "留空就用启动程序所在目录",
                              value: svcConfig.draft.cwd || "",
                              onChange: (e) => patchSvcCfg("cwd", e.target.value),
                            }),
                          ),
                          h(
                            "div",
                            { style: { ...S.modalField, marginTop: 8 } },
                            h("span", { style: S.label }, "启动参数（一行一个；{port} 和 {parallel} 会按卡片上的值替换）"),
                            h("textarea", {
                              style: { ...S.input, minHeight: 130, resize: "vertical", lineHeight: 1.55 },
                              spellCheck: false,
                              value: svcConfig.draft.argsText || "",
                              onChange: (e) => patchSvcCfg("argsText", e.target.value),
                            }),
                          ),
                          h(
                            "div",
                            { style: { fontSize: 10, color: C.faint, lineHeight: 1.7, marginTop: 4 } },
                            "必须有一条 --model 指向你的 .gguf；路径带空格就用英文引号包起来。点「探测」会顺手把目录里第一个 gguf 填进 --model。",
                          ),
                        )
                      : h(
                          "div",
                          null,
                          h(
                            "div",
                            { style: S.modalField },
                            h("span", { style: S.label }, "启动脚本（start.ps1）"),
                            h("input", {
                              style: S.input,
                              type: "text",
                              spellCheck: false,
                              placeholder: "例如 D:\\tools\\whisper\\start.ps1",
                              value: svcConfig.draft.start || "",
                              onChange: (e) => patchSvcCfg("start", e.target.value),
                            }),
                          ),
                          h(
                            "div",
                            { style: { ...S.modalField, marginTop: 8 } },
                            h("span", { style: S.label }, "停止脚本（可选）"),
                            h("input", {
                              style: S.input,
                              type: "text",
                              spellCheck: false,
                              placeholder: "留空就按端口结束进程",
                              value: svcConfig.draft.stop || "",
                              onChange: (e) => patchSvcCfg("stop", e.target.value),
                            }),
                          ),
                          h(
                            "div",
                            { style: { fontSize: 10, color: C.faint, lineHeight: 1.7, marginTop: 4 } },
                            "启动时会给脚本传 -Port <端口> -Parallel <并发>；端口和地址按卡片上的值来。",
                          ),
                        ),
                  svcConfig.kind === "comfy" || svcConfig.kind === "llm"
                    ? h(
                        "div",
                        { style: { ...S.modalField, marginTop: 8 } },
                        h("span", { style: S.label }, "GPU 槽位（可选，0 是第一张卡）"),
                        h("input", {
                          style: S.input,
                          type: "number",
                          min: 0,
                          max: 15,
                          placeholder: "留空不绑定",
                          value: svcConfig.draft.gpuIndex ?? "",
                          onChange: (e) => patchSvcCfg("gpuIndex", e.target.value),
                        }),
                      )
                    : null,
                  svcConfig.error
                    ? h("div", { style: { color: "#ff9f99", fontSize: 11, marginTop: 9, lineHeight: 1.6 } }, svcConfig.error)
                    : null,
                  h(
                    "div",
                    { style: S.modalFooter },
                    h(
                      "button",
                      {
                        style: { ...S.btn("ghost"), marginRight: "auto" },
                        disabled: svcConfig.busy,
                        onClick: detectSvcPath,
                      },
                      svcConfig.kind === "comfy" ? "探测这个目录" : "探测目录",
                    ),
                    h("button", { style: S.btn("ghost"), onClick: () => setSvcConfig(null) }, "取消"),
                    h(
                      "button",
                      {
                        style: S.btn("primary", svcConfig.busy),
                        disabled: svcConfig.busy,
                        onClick: saveSvcConfig,
                      },
                      "保存配置",
                    ),
                  ),
                ),
              ),
            )
          : null,

        sshOpen
          ? h(
              "div",
              { style: modalOverlayStyle, onClick: () => setSshOpen(false) },
              h(
                "div",
                { style: S.modal, onClick: (event) => event.stopPropagation() },
                h(
                  "div",
                  { style: S.modalHead },
                  h("div", { style: S.modalTitle }, "SSH 设置 · 获取实例密钥"),
                  h("button", { style: S.btnSmall("ghost"), onClick: () => setSshOpen(false) }, "关闭"),
                ),
                h(
                  "div",
                  { style: S.modalBody },
                  h(
                    "div",
                    { style: S.modalGrid },
                    h(
                      "div",
                      { style: S.modalField },
                      h("span", { style: S.label }, "SSH 用户名"),
                      h("input", {
                        style: S.input,
                        type: "text",
                        spellCheck: false,
                        placeholder: "root",
                        value: sshDraft.user,
                        onChange: (e) => setSshDraft((prev) => ({ ...prev, user: e.target.value })),
                      }),
                    ),
                    h(
                      "div",
                      { style: S.modalField },
                      h("span", { style: S.label }, "SSH 端口"),
                      h("input", {
                        style: S.input,
                        type: "number",
                        min: 1,
                        max: 65535,
                        value: sshDraft.port,
                        onChange: (e) => setSshDraft((prev) => ({ ...prev, port: e.target.value })),
                      }),
                    ),
                  ),
                  h(
                    "div",
                    { style: { ...S.modalField, marginTop: 10 } },
                    h("span", { style: S.label }, "私钥路径"),
                    h("input", {
                      style: S.input,
                      type: "text",
                      spellCheck: false,
                      placeholder: "例如 C:\\Users\\Administrator\\.ssh\\id_ed25519",
                      value: sshDraft.keyPath,
                      onChange: (e) => setSshDraft((prev) => ({ ...prev, keyPath: e.target.value })),
                    }),
                  ),
                  h(
                    "div",
                    { style: { marginTop: 10, fontSize: 9, color: C.faint, lineHeight: 1.7 } },
                    "只使用本机 OpenSSH 和私钥登录，不支持密码登录。私钥路径留空时尝试系统默认密钥 / ssh-agent；实例的 SSH 端口优先从优云 SSH 命令里解析。密钥读取自 /root/.yanhuo/token，实例重启后建议重新点「SSH密钥获取」。",
                  ),
                ),
                h(
                  "div",
                  { style: S.modalFooter },
                  h("button", { style: S.btn("ghost"), onClick: () => setSshOpen(false) }, "取消"),
                  h(
                    "button",
                    { style: S.btn("primary", cloudBusy === "ssh"), disabled: cloudBusy === "ssh", onClick: saveSsh },
                    cloudBusy === "ssh" ? "保存中…" : "保存 SSH 设置",
                  ),
                ),
              ),
            )
          : null,

        localComfyOpen
          ? h(
              "div",
              { style: drawerOverlayStyle, onClick: () => setLocalComfyOpen(false) },
              h(
                "div",
                {
                  style: S.drawer,
                  onClick: (event) => event.stopPropagation(),
                },
                h(
                  "div",
                  { style: S.drawerHead },
                  h(
                    "div",
                    null,
                    h("div", { style: S.drawerTitle }, "添加本地 ComfyUI"),
                    h(
                      "div",
                      { style: S.drawerSub },
                      "复用现有 ComfyUI 引擎与模型，自动创建独立数据目录和端口。",
                    ),
                  ),
                  h(
                    "button",
                    {
                      style: S.drawerClose,
                      title: "关闭",
                      onClick: () => setLocalComfyOpen(false),
                    },
                    "×",
                  ),
                ),
                h(
                  "div",
                  { style: S.drawerBody },
                  h(
                    "div",
                    { style: S.drawerField },
                    h("div", { style: S.drawerLabel }, "服务名称（自动编号）"),
                    h("input", {
                      style: S.drawerReadonly,
                      readOnly: true,
                      value: localComfyDefaults?.name || (localComfyLoading ? "读取中…" : "自动生成"),
                    }),
                    h(
                      "div",
                      { style: S.drawerHint },
                      localComfyDefaults
                        ? `将在 ${localComfyDefaults.baseName || "现有 ComfyUI"} 基础上创建；编号 01 / 02 / 03… 不设上限。`
                        : "正在读取当前实例数量，也可以手动填写部署位置和端口。",
                    ),
                  ),
                  h(
                    "div",
                    { style: S.drawerField },
                    h("div", { style: S.drawerLabel }, "部署位置（实例数据目录）"),
                    h("input", {
                      style: S.input,
                      type: "text",
                      spellCheck: false,
                      placeholder: "例如 D:\\ComfyUI\\data\\comfy-3",
                      value: localComfyDraft.installDir,
                      onChange: (event) =>
                        setLocalComfyDraft((prev) => ({ ...prev, installDir: event.target.value })),
                    }),
                    h(
                      "div",
                      { style: S.drawerHint },
                      "会创建 input / output / temp / user / previews 和 logs 子目录；复用现有引擎，不需要重新安装 ComfyUI。",
                    ),
                  ),
                  h(
                    "div",
                    { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 } },
                    h(
                      "div",
                      { style: S.drawerField },
                      h("div", { style: S.drawerLabel }, "端口"),
                      h("input", {
                        style: S.input,
                        type: "number",
                        min: 1024,
                        max: 65535,
                        value: localComfyDraft.port,
                        onChange: (event) =>
                          setLocalComfyDraft((prev) => ({ ...prev, port: event.target.value })),
                      }),
                      h("div", { style: S.drawerHint }, "端口被占用时后端会拒绝创建。"),
                    ),
                    h(
                      "div",
                      { style: S.drawerField },
                      h("div", { style: S.drawerLabel }, "GPU"),
                      h("input", {
                        style: S.drawerReadonly,
                        readOnly: true,
                        value: localComfyDefaults
                          ? localComfyDefaults.gpuCount
                            ? `GPU ${localComfyDefaults.gpuIndex}`
                            : "未检测到 GPU"
                          : "自动分配",
                      }),
                      h(
                        "div",
                        { style: S.drawerHint },
                        localComfyDefaults?.gpuCount > 1
                          ? `检测到 ${localComfyDefaults.gpuCount} 张显卡，按实例顺序轮转分配。`
                          : "创建时自动选择可用显卡。",
                      ),
                    ),
                  ),
                  h(
                    "label",
                    { style: S.drawerCheck },
                    h("input", {
                      type: "checkbox",
                      checked: Boolean(localComfyDraft.startAfter),
                      onChange: (event) =>
                        setLocalComfyDraft((prev) => ({ ...prev, startAfter: event.target.checked })),
                    }),
                    "添加后立即启动",
                  ),
                  localComfyError ? h("div", { style: S.drawerError }, localComfyError) : null,
                ),
                h(
                  "div",
                  { style: S.drawerFoot },
                  h(
                    "button",
                    { style: S.btn("ghost"), onClick: () => setLocalComfyOpen(false) },
                    "取消",
                  ),
                  h(
                    "button",
                    {
                      style: S.btn("primary", busy === "service:add-comfy" || localComfyLoading),
                      disabled: busy === "service:add-comfy" || localComfyLoading,
                      onClick: addLocalComfy,
                    },
                    busy === "service:add-comfy" ? "部署中…" : "开始部署",
                  ),
                ),
              ),
            )
          : null,

        notice ? h("div", { style: notice.isError ? S.err : S.ok }, notice.text) : null,
      ),
    );
  }

  // 节点就是一个固定 1200×780 的框，内容按画布像素原生排版（字 13px 不动、不换算、不缩放），
  // 画布放大缩小的时候，框和里面的内容一起被画布等比放大缩小。
  // 画布缩得很小时框只有几十像素，双击节点弹出全屏浮层（<dialog> 会被浏览器提到顶层，不受画布缩放影响），
  // 浮层里字号是屏幕原生 13px，看得清、滚得动。
  function ServiceManagerCanvasNode() {
    const openFull = () => host.ui?.navigate?.("/p/beeftv-plugin-service-manager");
    const frameRef = useRef(null);
    const dialogRef = useRef(null);
    const [zoomOpen, setZoomOpen] = useState(false);

    // 滚轮：鼠标在节点框里时滚页面，不缩放画布（画布自己在 window/画布层监听滚轮做缩放，
    // 这里在 window 捕获阶段抢先把事件截住，再按当前画布缩放比换算成页面滚动距离）。
    useEffect(() => {
      const frame = frameRef.current;
      if (!frame) return undefined;
      const onWheel = (event) => {
        const dialog = dialogRef.current;
        // 浮层开着的时候，滚轮全部归浮层，别让画布跟着缩放
        if (dialog && dialog.open) {
          let delta = event.deltaY;
          if (event.deltaMode === 1) delta *= 16;
          event.preventDefault();
          event.stopImmediatePropagation();
          const page = dialog.querySelector(".bftv-scroll");
          if (page && page.scrollHeight > page.clientHeight + 2) page.scrollTop += delta;
          return;
        }
        if (!frame.contains(event.target)) return;
        const page = frame.querySelector(".bftv-scroll");
        if (!page || page.scrollHeight <= page.clientHeight + 2) return;
        const rect = frame.getBoundingClientRect();
        const viewScale =
          frame.clientWidth > 0 ? (rect.width || frame.clientWidth) / frame.clientWidth : 1;
        let delta = event.deltaY;
        if (event.deltaMode === 1) delta *= 16;
        else if (event.deltaMode === 2) delta *= page.clientHeight;
        event.preventDefault();
        event.stopImmediatePropagation();
        page.scrollTop += delta / Math.max(0.02, viewScale);
      };
      window.addEventListener("wheel", onWheel, { capture: true, passive: false });
      return () => window.removeEventListener("wheel", onWheel, { capture: true });
    }, []);

    useEffect(() => {
      const dialog = dialogRef.current;
      if (!zoomOpen || !dialog) return;
      if (!dialog.open) {
        try {
          dialog.showModal();
        } catch {
          dialog.setAttribute("open", "open");
        }
      }
    }, [zoomOpen]);

    const handleDoubleClick = (event) => {
      const target = event.target;
      if (target && target.closest && target.closest("button,input,textarea,select,a,summary")) return;
      setZoomOpen(true);
    };

    return h(
      "div",
      {
        ref: frameRef,
        onDoubleClick: handleDoubleClick,
        title: "双击放大查看",
        style: {
          width: "100%",
          height: "100%",
          minWidth: 0,
          minHeight: 0,
          overflow: "hidden",
          background: C.bg,
        },
      },
      h(App, { embedded: true, onOpenFull: openFull }),
      zoomOpen
        ? h(
            "dialog",
            {
              ref: dialogRef,
              className: "bftv-zoom-dialog",
              onClose: () => setZoomOpen(false),
              onClick: (event) => {
                if (event.target === dialogRef.current) setZoomOpen(false);
              },
              style: {
                position: "fixed",
                inset: 0,
                margin: "auto",
                width: "min(1480px, 94vw)",
                height: "92vh",
                maxWidth: "94vw",
                maxHeight: "92vh",
                padding: 0,
                border: `1px solid ${C.line}`,
                borderRadius: 14,
                background: C.bg,
                color: C.text,
                overflow: "hidden",
                boxShadow: "0 24px 80px rgba(0,0,0,.65)",
              },
            },
            h(App, {
              embedded: true,
              onOpenFull: () => {
                setZoomOpen(false);
                openFull();
              },
            }),
          )
        : null,
    );
  }

  host.contribute("canvas.node", {
    id: "service-manager",
    type: "service-manager",
    label: "端口管理",
    title: "端口管理",
    defaultTitle: "端口管理",
    // 节点框固定 1200×780，内容原生排版，框和内容一起随画布缩放，不做任何内部缩放。
    defaultSize: { width: 1200, height: 780 },
    minSize: { width: 1200, height: 780 },
    renderer: "client",
    render: ServiceManagerCanvasNode,
    component: ServiceManagerCanvasNode,
  });

  host.contribute("canvas.addNodeMenu", {
    id: "service-manager-add",
    label: "端口管理",
    title: "端口管理",
    nodeType: "service-manager",
    section: "node",
    defaultOrder: 60,
    onSelect: (ctx) => ctx?.handlers?.onAddExtensionNode?.("service-manager"),
    run: (ctx) => ctx?.handlers?.onAddExtensionNode?.("service-manager"),
  });

  host.contribute("canvas.toolbar.main", {
    id: "service-manager-toolbar",
    label: "端口管理",
    title: "在画布中添加端口管理节点",
    category: "create",
    defaultOrder: 60,
    onClick: (ctx) => {
      const add = ctx?.handlers?.onAddExtensionNode;
      if (add) add("service-manager");
      else host.ui?.navigate?.("/p/beeftv-plugin-service-manager");
    },
    run: (ctx) => {
      const add = ctx?.handlers?.onAddExtensionNode;
      if (add) add("service-manager");
      else host.ui?.navigate?.("/p/beeftv-plugin-service-manager");
    },
  });

  host.contribute("app.page", {
    id: "service-manager-page",
    path: "/p/beeftv-plugin-service-manager",
    title: "端口整合",
    label: "端口整合",
    render: () => h(App),
    component: () => h(App),
  });

  host.contribute("app.sidebar", {
    id: "service-manager-sidebar",
    label: "端口管理",
    path: "/p/beeftv-plugin-service-manager",
    order: 60,
  });
}
