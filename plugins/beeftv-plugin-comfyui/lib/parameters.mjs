// 将 BeefTV 统一生成参数（画幅比例、分辨率、时长）映射到 ComfyUI 工作流节点，
// 兼容直接潜空间控件、ResolutionSelector、PrimitiveInt/Float、ComfyMathExpression 以及常见视频模型节点。

const SIZE_GENERATOR_NODE = /^(Empty.*Latent|.*(?:LatentVideo|VideoLatent|LatentAV|EmptyLatent|EmptyEmbeds)|(?:Wan\d*|Hunyuan|HyVideo|LTXV?|MiniMaxH3|Cosmos|Kandinsky\d*|ARVideo|CogVideo|Mochi|SkyReels).*(?:ToVideo|Latent|Embeds|Encode|I2V|T2V|R2V|FL2V|Sampler|Director))/i;
const VIDEO_FRAME_NODE = /^(Empty.*(?:LatentVideo|Video\d*Latent|LatentAV)|.*(?:LatentVideo|VideoLatent|LatentAV|EmptyEmbeds|ImageToVideo|ImgToVideo|ReferenceToVideo|VideoToVideo|ToVideo|LatentAudio)|(?:Wan\d*|Hunyuan|HyVideo|LTXV?|MiniMaxH3|Cosmos|Kandinsky\d*|ARVideo|CogVideo|Mochi|SkyReels).*(?:Latent|Embeds|Encode|I2V|T2V|R2V|FL2V|Sampler|Director))/i;
const NON_SIZE_GENERATOR_CLASS = /(Crop|Trim|Tile|Slice|Split|Save|Preview|Load)/i;
const FRAME_COUNT_KEYS = ["length", "num_frames", "frames", "frames_number", "video_length", "total_frames"];
const DURATION_KEYS = new Set(["seconds", "duration", "video_duration", "duration_seconds", "total_second_length", "clip_duration"]);
const SCALAR_PRIMITIVE_CLASS = /^(Primitive(?:Int|Float)|(?:INT|Float|Number)Constant|easy (?:int|float)|mxSlider|JW(?:Integer|Float)|CR (?:Integer|Float))$/i;
const SCALAR_VALUE_KEYS = ["value", "number", "int", "float", "val", "Xi", "Xf"];
const MATH_EXPR_CLASS = /^(ComfyMathExpression|MathExpression(?:\|.*)?|SimpleMath\+?)$/i;
const RESIZE_IMAGE_CLASS = /^(ResizeImageMaskNode|ImageResize.*|ImageScale|ResizeAndPadImage)$/i;
const FPS_TITLE = /(?:(?:^|[\s(_-])(?:fps|frame[\s_-]*rate)(?:$|[\s)_-])|帧率|每秒帧数)/i;
const DURATION_TITLE = /(?:(?:^|[\s(_-])(?:duration|seconds?)(?:$|[\s)_-])|时长|秒数|(?:^|[\s（(_-])秒(?:$|[\s）)_-]))/i;

const RESOLUTION_SELECTOR_RATIOS = {
  "1:1": "1:1 (Square)",
  "2:3": "2:3 (Portrait Photo)",
  "3:2": "3:2 (Photo)",
  "3:4": "3:4 (Portrait Standard)",
  "4:3": "4:3 (Standard)",
  "9:16": "9:16 (Portrait Widescreen)",
  "16:9": "16:9 (Widescreen)",
  "21:9": "21:9 (Ultrawide)",
};

const IMAGE_STANDARD_SIZES = {
  "1:1": ["1024x1024", "2048x2048", "2880x2880"],
  "16:9": ["1824x1024", "2752x1536", "3840x2160"],
  "9:16": ["1024x1824", "1536x2752", "2160x3840"],
  "4:3": ["1360x1024", "2304x1728", "3264x2448"],
  "3:4": ["1024x1360", "1728x2304", "2448x3264"],
  "3:2": ["1536x1024", "2496x1664", "3504x2336"],
  "2:3": ["1024x1536", "1664x2496", "2336x3504"],
  "4:5": ["1024x1280", "1792x2240", "2560x3200"],
  "5:4": ["1280x1024", "2240x1792", "3200x2560"],
  "21:9": ["2048x880", "3136x1344", "3808x1632"],
};

const PRESET_SIZE_TO_RATIO_TEXT = new Map(
  Object.entries(IMAGE_STANDARD_SIZES).flatMap(([ratioText, sizes]) => sizes.map((sz) => [sz, ratioText])),
);

function leafKey(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? name : name.slice(dot + 1);
}

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "number";
}

function roundToStep(value, step) {
  return Math.max(step, Math.round(value / step) * step);
}

function gcd(a, b) {
  let x = Math.abs(Math.round(a));
  let y = Math.abs(Math.round(b));
  if (!Number.isFinite(x) || !Number.isFinite(y)) return 1;
  while (y !== 0) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

function simplifyRatioText(w, h) {
  const presetRatio = PRESET_SIZE_TO_RATIO_TEXT.get(`${Math.round(w)}x${Math.round(h)}`);
  if (presetRatio) return presetRatio;
  const divisor = gcd(w, h);
  return `${Math.round(w / divisor)}:${Math.round(h / divisor)}`;
}

function parseAspectRatio(raw) {
  const match = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(raw);
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!(w > 0 && h > 0)) return null;
  return { ratio: w / h, text: `${match[1]}:${match[2]}` };
}

function extractAspectRatio(raw) {
  const match = /(?:^|[^\d.])(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)(?=$|[^\d.])/.exec(String(raw ?? ""));
  if (!match) return null;
  const w = Number(match[1]);
  const h = Number(match[2]);
  if (!(w > 0 && h > 0)) return null;
  return { ratio: w / h, text: `${match[1]}:${match[2]}` };
}

function comboContainsAspectRatios(allowed) {
  return allowed.some((opt) => extractAspectRatio(opt) !== null);
}

function matchAspectRatioOption(allowed, ratioText, targetRatio, resCheck) {
  const lower = ratioText.toLowerCase();
  const exact = allowed.find((opt) => opt.trim().toLowerCase() === lower);
  if (exact !== undefined) return exact;
  const candidates = [];
  for (const opt of allowed) {
    const parsed = extractAspectRatio(opt);
    if (!parsed) continue;
    const textMatch = parsed.text.toLowerCase() === lower;
    if (!textMatch && !(Math.abs(parsed.ratio - targetRatio) < 0.015)) continue;
    const px = /(\d{3,5})\s*[xX×]\s*(\d{3,5})/.exec(opt);
    candidates.push({ opt, textMatch, w: px ? Number(px[1]) : 0, h: px ? Number(px[2]) : 0 });
  }
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) return candidates[0].opt;
  const targetShort = resCheck?.exactW && resCheck?.exactH ? Math.min(resCheck.exactW, resCheck.exactH) : (resCheck?.shortSide ?? 0);
  candidates.sort((a, b) => {
    if (a.textMatch !== b.textMatch) return a.textMatch ? -1 : 1;
    if (targetShort > 0 && a.w && a.h && b.w && b.h) {
      return Math.abs(Math.min(a.w, a.h) - targetShort) - Math.abs(Math.min(b.w, b.h) - targetShort);
    }
    return 0;
  });
  return candidates[0].opt;
}

function matchDurationOption(allowed, duration) {
  for (const opt of allowed) {
    const match = /^\s*(\d+(?:\.\d+)?)\s*(?:s|sec|seconds?)?\s*$/i.exec(String(opt));
    if (match && Number(match[1]) === duration) return opt;
  }
  return undefined;
}

function parseExactPixels(raw) {
  const exact = /^\s*(\d+)\s*[xX×]\s*(\d+)\s*$/.exec(String(raw || ""));
  if (!exact) return null;
  const w = Number(exact[1]);
  const h = Number(exact[2]);
  return w > 0 && h > 0 ? { exactW: w, exactH: h } : null;
}

function imageTierIndex(raw) {
  const key = String(raw || "").trim().toLowerCase();
  if (key === "1k" || key === "low") return 0;
  if (key === "2k" || key === "medium") return 1;
  if (key === "4k" || key === "high") return 2;
  return -1;
}

function resolveImageTierSize(tierIdx, ratioValue, ratioText) {
  const canonical = ratioText && IMAGE_STANDARD_SIZES[ratioText]
    ? ratioText
    : Object.keys(IMAGE_STANDARD_SIZES).find((candidate) => {
        const [cw, ch] = candidate.split(":").map(Number);
        return Math.abs(cw / ch - ratioValue) < 0.015;
      });
  const standard = canonical ? IMAGE_STANDARD_SIZES[canonical]?.[tierIdx] : undefined;
  if (standard) {
    const [exactW, exactH] = standard.split("x").map(Number);
    return { exactW, exactH };
  }
  const pixels = [1_048_576, 4_194_304, 8_294_400][tierIdx];
  let width = Math.round(Math.sqrt(pixels * ratioValue) / 16) * 16;
  let height = Math.round((width / ratioValue) / 16) * 16;
  while (width * height > pixels || Math.max(width, height) > 3840) {
    if (width >= height) {
      width -= 16;
      height = Math.round((width / ratioValue) / 16) * 16;
    } else {
      height -= 16;
      width = Math.round((height * ratioValue) / 16) * 16;
    }
  }
  return { exactW: Math.max(16, width), exactH: Math.max(16, height) };
}

function resolveLatentStep(classType, isVideo, objectInfo) {
  const declaredStep = Number(objectInfo?.[classType]?.input?.required?.width?.[1]?.step);
  if (Number.isFinite(declaredStep) && declaredStep > 0) return declaredStep;
  if (/LTX|MiniMaxH3|Wan22ImageToVideoLatent/i.test(classType)) return 32;
  if (isVideo || /(?:SD3|Flux|Hunyuan|HyVideo|Wan|Mochi|Lumina|AuraFlow|Chroma|Qwen|Cosmos|StepVideo|SkyReels|CogVideo|Kandinsky|ARVideo)/i.test(classType)) {
    return 16;
  }
  return 8;
}

function resolveRequestedDimensions({ exactPixels, resRaw, isVideo, effectiveRatio, effectiveRatioText }) {
  if (exactPixels) return exactPixels;
  const key = String(resRaw || "").trim().toLowerCase();
  if (!key || key === "auto") return null;
  if (!isVideo) {
    const tierIdx = imageTierIndex(key);
    if (tierIdx >= 0) {
      return resolveImageTierSize(tierIdx, effectiveRatio, effectiveRatioText);
    }
  }
  const square = effectiveRatio !== null && Math.abs(effectiveRatio - 1) < 0.01;
  if (key === "1k") return { shortSide: square ? 1024 : 1080 };
  if (key === "2k") return { shortSide: square ? 2048 : 1440 };
  if (key === "4k") return { shortSide: square ? 4096 : 2160 };
  const map = {
    "480": 480,
    "480p": 480,
    "720": 720,
    "720p": 720,
    "768": 768,
    "768p": 768,
    "1080": 1080,
    "1080p": 1080,
    "1440": 1440,
    "1440p": 1440,
    "2160": 2160,
    "2160p": 2160,
  };
  return map[key] ? { shortSide: map[key] } : null;
}

function hasNumericOrLink(inputs, key) {
  const val = inputs?.[key];
  return (typeof val === "number" && Number.isFinite(val)) || isLink(val);
}

function isVideoDimensionNode(node, classType, loaders, outputs) {
  if (!node || classType in loaders || outputs[classType] || NON_SIZE_GENERATOR_CLASS.test(classType)) return false;
  const inputs = node.inputs ?? {};
  return hasNumericOrLink(inputs, "width") && hasNumericOrLink(inputs, "height") && FRAME_COUNT_KEYS.some((k) => hasNumericOrLink(inputs, k));
}

function findScalarWidget(node) {
  if (!node) return null;
  const inputs = node.inputs ?? {};
  const classType = String(node.class_type ?? "");
  if (SCALAR_PRIMITIVE_CLASS.test(classType)) {
    for (const key of SCALAR_VALUE_KEYS) {
      if (typeof inputs[key] === "number" && Number.isFinite(inputs[key])) return { widget: key, value: inputs[key] };
    }
    return null;
  }
  if (Object.values(inputs).some(isLink)) return null;
  const numericKeys = SCALAR_VALUE_KEYS.filter((key) => typeof inputs[key] === "number" && Number.isFinite(inputs[key]));
  if (numericKeys.length === 1 && Object.keys(inputs).length === 1) {
    return { widget: numericKeys[0], value: inputs[numericKeys[0]] };
  }
  return null;
}

function findScalarLinkKey(node) {
  if (!node || !SCALAR_PRIMITIVE_CLASS.test(String(node.class_type ?? ""))) return null;
  const inputs = node.inputs ?? {};
  return SCALAR_VALUE_KEYS.find((key) => isLink(inputs[key])) ?? null;
}

// 沿着串联的 PrimitiveInt/PrimitiveFloat 向上找最终标量源，同时保留沿途节点标题（用于识别 Duration/FPS）。
function resolveScalarPrimitive(graph, nodeId, depth = 0, visited = new Set()) {
  if (!nodeId || depth > 6 || visited.has(nodeId)) return null;
  const node = graph[nodeId];
  if (!node) return null;
  const title = String(node?._meta?.title ?? "").trim();
  const direct = findScalarWidget(node);
  if (direct) return { nodeId, widget: direct.widget, value: direct.value, titles: title ? [title] : [] };
  const linkKey = findScalarLinkKey(node);
  if (!linkKey) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(nodeId);
  const upstream = resolveScalarPrimitive(graph, node.inputs[linkKey][0], depth + 1, nextVisited);
  if (!upstream) return null;
  return { ...upstream, titles: title ? [title, ...upstream.titles] : upstream.titles };
}

function parseLinearMathExpr(expr) {
  let s = String(expr ?? "").trim();
  while (/^\(([^()]*)\)$/.test(s)) s = s.slice(1, -1).trim();
  const wrapped = /^(?:int|float|floor|round|ceil)\s*\(([^()]*)\)$/i.exec(s);
  if (wrapped) s = wrapped[1].trim();
  if (/^[a-z]$/i.test(s)) return { varName: s, divisor: 1, multiplier: 1 };
  const divMatch = /^([a-z])\s*\/\/?\s*(\d+(?:\.\d+)?)$/i.exec(s);
  if (divMatch) {
    const divisor = Number(divMatch[2]);
    if (Number.isFinite(divisor) && divisor > 0) return { varName: divMatch[1], divisor, multiplier: 1 };
  }
  const mulMatch = /^(?:([a-z])\s*\*\s*(\d+(?:\.\d+)?)|(\d+(?:\.\d+)?)\s*\*\s*([a-z]))$/i.exec(s);
  if (mulMatch) {
    const varName = mulMatch[1] || mulMatch[4];
    const factor = Number(mulMatch[2] || mulMatch[3]);
    if (Number.isFinite(factor) && factor > 0) {
      return factor < 1 ? { varName, divisor: 1 / factor, multiplier: 1 } : { varName, divisor: 1, multiplier: factor };
    }
  }
  return null;
}

function findMathVarInput(node, varName) {
  const inputs = node?.inputs ?? {};
  return inputs[`values.${varName}`] ?? inputs[varName];
}

function resolveNumericValue(graph, rawValue, depth = 0, visited = new Set()) {
  if (typeof rawValue === "number" && Number.isFinite(rawValue)) return rawValue;
  if (!isLink(rawValue) || depth > 6 || visited.has(rawValue[0])) return null;
  const srcId = rawValue[0];
  const src = graph[srcId];
  if (!src) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(srcId);
  const scalar = resolveScalarPrimitive(graph, srcId, depth, visited);
  if (scalar) return scalar.value;
  if (MATH_EXPR_CLASS.test(String(src.class_type ?? ""))) {
    const linear = parseLinearMathExpr(src.inputs?.expression ?? src.inputs?.value);
    if (linear) {
      const upstream = resolveNumericValue(graph, findMathVarInput(src, linear.varName), depth + 1, nextVisited);
      if (upstream !== null) return (upstream * linear.multiplier) / linear.divisor;
    }
  }
  return null;
}

function detectWorkflowFps(graph, reachableIds) {
  let hasLtx = false;
  let hasWan = false;
  const entries = Object.entries(graph).filter(([id]) => !reachableIds || reachableIds.has(id));
  for (const [, node] of entries) {
    const type = String(node.class_type ?? "");
    if (/LTX/i.test(type)) hasLtx = true;
    if (/Wan/i.test(type)) hasWan = true;
    for (const key of ["fps", "frame_rate"]) {
      const resolved = resolveNumericValue(graph, node.inputs?.[key]);
      if (resolved !== null && resolved > 0) return resolved;
    }
  }
  if (hasLtx) return 25;
  if (hasWan) return 16;
  return 24;
}

function collectFpsSourceNodes(graph) {
  const fpsNodes = new Set();
  const markUpstream = (rawValue, depth = 0) => {
    if (!isLink(rawValue) || depth > 6 || fpsNodes.has(rawValue[0])) return;
    const srcId = rawValue[0];
    const src = graph[srcId];
    if (!src) return;
    fpsNodes.add(srcId);
    const scalarLink = findScalarLinkKey(src);
    if (scalarLink) {
      markUpstream(src.inputs[scalarLink], depth + 1);
      return;
    }
    if (MATH_EXPR_CLASS.test(String(src.class_type ?? ""))) {
      const linear = parseLinearMathExpr(src.inputs?.expression ?? src.inputs?.value);
      if (linear) markUpstream(findMathVarInput(src, linear.varName), depth + 1);
    }
  };
  for (const [id, node] of Object.entries(graph)) {
    if (FPS_TITLE.test(String(node?._meta?.title ?? "").trim())) {
      fpsNodes.add(id);
      const scalarLink = findScalarLinkKey(node);
      if (scalarLink) markUpstream(node.inputs[scalarLink]);
    }
    for (const key of ["fps", "frame_rate"]) {
      if (isLink(node.inputs?.[key])) markUpstream(node.inputs[key]);
    }
  }
  return fpsNodes;
}

function isResolutionSelectorNode(node) {
  if (!node) return false;
  const classType = String(node.class_type ?? "");
  const inputs = node.inputs ?? {};
  return classType === "ResolutionSelector" || (typeof inputs.megapixels === "number" && ("aspect_ratio" in inputs || "ratio" in inputs));
}

function resolveDimensionTarget(graph, nodeId, key, depth = 0, visited = new Set(), axis = key) {
  const node = graph[nodeId];
  if (!node || depth > 6) return null;
  const raw = node.inputs?.[key];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { kind: "direct", nodeId, widget: key, value: raw, scaleDivisor: 1 };
  }
  if (!isLink(raw) || visited.has(raw[0])) return null;
  const srcId = raw[0];
  const src = graph[srcId];
  if (!src) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(srcId);
  if (isResolutionSelectorNode(src)) return { kind: "selector", nodeId: srcId };
  const scalar = findScalarWidget(src);
  if (scalar) return { kind: "primitive", nodeId: srcId, widget: scalar.widget, value: scalar.value, scaleDivisor: 1 };
  const scalarLink = findScalarLinkKey(src);
  if (scalarLink) return resolveDimensionTarget(graph, srcId, scalarLink, depth + 1, nextVisited, axis);
  const srcClass = String(src.class_type ?? "");
  if (MATH_EXPR_CLASS.test(srcClass)) {
    const linear = parseLinearMathExpr(src.inputs?.expression ?? src.inputs?.value);
    if (linear && linear.multiplier === 1 && linear.divisor >= 1) {
      const varKey = `values.${linear.varName}` in (src.inputs ?? {}) ? `values.${linear.varName}` : linear.varName;
      const upstream = resolveDimensionTarget(graph, srcId, varKey, depth + 1, nextVisited, axis);
      if (upstream && (upstream.kind === "direct" || upstream.kind === "primitive")) {
        return { ...upstream, scaleDivisor: upstream.scaleDivisor * linear.divisor };
      }
      return upstream;
    }
  }
  if (/^GetImageSize/i.test(srcClass) && isLink(src.inputs?.image)) {
    const imgId = src.inputs.image[0];
    const imgNode = graph[imgId];
    if (imgNode && RESIZE_IMAGE_CLASS.test(String(imgNode.class_type ?? ""))) {
      const targetAxis =
        /^GetImageSize\+?$/i.test(srcClass) && (raw[1] === 0 || raw[1] === 1)
          ? (raw[1] === 0 ? "width" : "height")
          : axis;
      const dimKey = Object.keys(imgNode.inputs ?? {}).find((k) => leafKey(k) === targetAxis);
      if (dimKey) return resolveDimensionTarget(graph, imgId, dimKey, depth + 1, nextVisited, targetAxis);
    }
  }
  return null;
}

function expressionUsesSecondsToFrames(expr, varName, fpsVars) {
  for (const fpsVar of fpsVars) {
    const varPair = new RegExp(`(?:\\b${varName}\\b\\s*\\*\\s*\\b${fpsVar}\\b|\\b${fpsVar}\\b\\s*\\*\\s*\\b${varName}\\b)`);
    if (varPair.test(expr)) return true;
  }
  const litMul = new RegExp(`(?:\\b${varName}\\b\\s*\\*\\s*(\\d+(?:\\.\\d+)?)|(\\d+(?:\\.\\d+)?)\\s*\\*\\s*\\b${varName}\\b)`, "g");
  for (const match of expr.matchAll(litMul)) {
    const factor = Number(match[1] || match[2]);
    if (Number.isFinite(factor) && factor >= 12 && factor <= 120) return true;
  }
  return false;
}

function resolveFrameCountTarget(graph, nodeId, frameKey, fpsSourceNodes, depth = 0, visited = new Set()) {
  const node = graph[nodeId];
  if (!node || depth > 6) return null;
  const raw = node.inputs?.[frameKey];
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { kind: "frames", nodeId, widget: frameKey, currentFrames: raw };
  }
  if (!isLink(raw) || visited.has(raw[0])) return null;
  const srcId = raw[0];
  const src = graph[srcId];
  if (!src) return null;
  const nextVisited = new Set(visited);
  nextVisited.add(srcId);
  const scalar = resolveScalarPrimitive(graph, srcId, depth, visited);
  if (scalar) {
    if (fpsSourceNodes.has(srcId) || fpsSourceNodes.has(scalar.nodeId)) {
      return depth === 0 ? { kind: "frames", nodeId, widget: frameKey, currentFrames: scalar.value } : null;
    }
    return { kind: "frames", nodeId: scalar.nodeId, widget: scalar.widget, currentFrames: scalar.value };
  }
  if (MATH_EXPR_CLASS.test(String(src.class_type ?? ""))) {
    const expr = String(src.inputs?.expression ?? src.inputs?.value ?? "");
    const linear = parseLinearMathExpr(expr);
    if (linear && linear.divisor === 1 && linear.multiplier === 1) {
      const varKey = `values.${linear.varName}` in (src.inputs ?? {}) ? `values.${linear.varName}` : linear.varName;
      return resolveFrameCountTarget(graph, srcId, varKey, fpsSourceNodes, depth + 1, nextVisited);
    }
    const fpsVars = new Set();
    const candidates = [];
    for (const [inputKey, inputVal] of Object.entries(src.inputs ?? {})) {
      if (!isLink(inputVal)) continue;
      const varName = leafKey(inputKey);
      if (!/^[a-z]$/i.test(varName)) continue;
      const upId = inputVal[0];
      if (fpsSourceNodes.has(upId)) {
        fpsVars.add(varName);
        continue;
      }
      const upScalar = resolveScalarPrimitive(graph, upId, depth + 1, nextVisited);
      if (upScalar) {
        if (fpsSourceNodes.has(upScalar.nodeId)) {
          fpsVars.add(varName);
        } else {
          candidates.push({
            varName,
            nodeId: upScalar.nodeId,
            widget: upScalar.widget,
            titles: upScalar.titles,
          });
        }
      }
    }
    const titled = candidates.find((c) => c.titles.some((t) => DURATION_TITLE.test(t)));
    if (titled) return { kind: "seconds", nodeId: titled.nodeId, widget: titled.widget };
    if (candidates.length === 1 && expressionUsesSecondsToFrames(expr, candidates[0].varName, fpsVars)) {
      return { kind: "seconds", nodeId: candidates[0].nodeId, widget: candidates[0].widget };
    }
  }
  return null;
}

function alignVideoFrameCount(rawFrames, classType, frameKey, currentFrames, objectInfo) {
  const spec =
    objectInfo?.[classType]?.input?.required?.[frameKey]?.[1] ??
    objectInfo?.[classType]?.input?.optional?.[frameKey]?.[1];
  const specStep = spec?.step != null ? Number(spec.step) : NaN;
  const specMin = spec?.min != null ? Number(spec.min) : NaN;
  const specMax = spec?.max != null ? Number(spec.max) : NaN;
  const hasSpecMin = Number.isFinite(specMin) && specMin > 0;
  const hasSpecMax = Number.isFinite(specMax) && specMax > 0;
  let step = 1;
  let min = 1;
  let offset = 1;
  if (Number.isFinite(specStep) && specStep > 1) {
    step = specStep;
    min = hasSpecMin ? specMin : 1;
    offset = min % step;
  } else if (/MiniMaxH3/i.test(classType)) {
    step = 17;
    min = 5;
    offset = 5;
  } else if (/LTXV|Cosmos(?!Predict2)/i.test(classType)) {
    step = 8;
    min = 1;
    offset = 1;
  } else if (/Mochi/i.test(classType)) {
    step = 6;
    min = 7;
    offset = 1;
  } else if (/Wan|Hunyuan|HyVideo|Kandinsky|ARVideo|CosmosPredict2/i.test(classType) || (Number.isFinite(currentFrames) && currentFrames > 1 && (currentFrames - 1) % 4 === 0)) {
    step = 4;
    min = 5;
    offset = 1;
  }
  if (hasSpecMin) min = Math.max(min, specMin);
  if (step > 1) {
    const minAligned = min <= offset ? offset : Math.ceil((min - offset) / step) * step + offset;
    let frames = Math.max(minAligned, Math.round((rawFrames - offset) / step) * step + offset);
    if (hasSpecMax && frames > specMax) {
      frames = Math.max(minAligned, Math.floor((specMax - offset) / step) * step + offset);
    }
    return frames;
  }
  let frames = Math.max(min, Math.round(rawFrames));
  if (hasSpecMax && frames > specMax) {
    frames = Math.max(min, Math.floor(specMax));
  }
  return frames;
}

/**
 * 将 BeefTV 统一请求里的宽高比、分辨率、时长映射到工作流节点参数。
 * 请求未指定对应字段时保留工作流原值。
 */
export function applyWorkflowParameters(prepared, request, { loaders, outputs, computeReachableFromOutputs, outputNodeIds }) {
  const aspectRaw = String(request?.aspectRatio || request?.output?.aspectRatio || "").trim();
  const resRaw = String(request?.resolution || request?.output?.resolution || "").trim();
  const duration = Number(request?.duration || request?.output?.duration || 0);
  const { graph, appMode, comboOptions, objectInfo } = prepared;
  const graphClasses = Object.values(graph).map((node) => node?.class_type);
  const inferredKind = ["video", "image", "audio"].find((kind) => graphClasses.some((cls) => outputs[cls] === kind)) ?? "";
  const capability = String(request?.capability || inferredKind).trim().toLowerCase();
  const isVideo = capability === "video";

  const ratioInfo = parseAspectRatio(aspectRaw);
  const exactPixels = parseExactPixels(resRaw) ?? parseExactPixels(aspectRaw);
  const exactRatio = exactPixels
    ? { ratio: exactPixels.exactW / exactPixels.exactH, text: simplifyRatioText(exactPixels.exactW, exactPixels.exactH) }
    : null;
  const effectiveRatioInfo = exactRatio ?? ratioInfo;
  const resCheck = resolveRequestedDimensions({
    exactPixels,
    resRaw,
    isVideo,
    effectiveRatio: effectiveRatioInfo?.ratio ?? 1,
    effectiveRatioText: effectiveRatioInfo?.text ?? "",
  });
  const hasDuration = Number.isFinite(duration) && duration > 0;
  if (!effectiveRatioInfo && !resCheck && !hasDuration) return;

  const appModeWidgets = new Set((appMode?.inputs ?? []).map((item) => `${item.nodeId}.${item.widget}`));
  const appModeSizeNodes = new Set(
    (appMode?.inputs ?? [])
      .filter((item) => item.widget === "width" || item.widget === "height")
      .map((item) => item.nodeId),
  );
  const appModeRatioNodes = new Set(
    (appMode?.inputs ?? [])
      .filter((item) => item.widget === "aspect_ratio" || item.widget === "ratio")
      .map((item) => item.nodeId),
  );
  const appModeRatioLinkedNodes = new Set(appModeRatioNodes);
  if (appModeRatioLinkedNodes.size > 0) {
    let changed = true;
    while (changed) {
      changed = false;
      for (const [id, node] of Object.entries(graph)) {
        if (appModeRatioLinkedNodes.has(id)) continue;
        for (const value of Object.values(node?.inputs ?? {})) {
          if (isLink(value) && appModeRatioLinkedNodes.has(String(value[0]))) {
            appModeRatioLinkedNodes.add(id);
            changed = true;
            break;
          }
        }
      }
    }
  }
  const hasAppModeInputs = Boolean(appMode?.inputs?.length);
  const reachableIds = computeReachableFromOutputs(graph, outputNodeIds(prepared));
  const workflowFps = isVideo && hasDuration ? detectWorkflowFps(graph, reachableIds) : 24;
  const fpsSourceNodes = isVideo && hasDuration ? collectFpsSourceNodes(graph) : new Set();

  // 先处理各节点的比例下拉约束，再统一计算潜空间宽高，避免节点顺序影响比例一致性。
  const keptNodeRatio = new Map();
  let anyRatioAccepted = false;
  let anyRatioRejected = false;
  let workflowRejectedRatio;
  if (effectiveRatioInfo) {
    for (const [id, node] of Object.entries(graph)) {
      const inputs = node.inputs ?? {};
      const classType = String(node.class_type ?? "");
      for (const key of Object.keys(inputs)) {
        const leaf = leafKey(key);
        if (leaf !== "aspect_ratio" && leaf !== "ratio") continue;
        const explicitAppWidget = appModeWidgets.has(`${id}.${key}`) || appModeWidgets.has(`${id}.${leaf}`);
        if (reachableIds && !reachableIds.has(id) && !explicitAppWidget) continue;
        const allowAutoRatio = isVideo || !hasAppModeInputs;
        if (!allowAutoRatio && !explicitAppWidget) continue;
        if (typeof inputs[key] !== "string") continue;
        const allowed = comboOptions?.[`${id}.${key}`] ?? (classType === "ResolutionSelector" ? Object.values(RESOLUTION_SELECTOR_RATIOS) : null);
        if (Array.isArray(allowed) && allowed.length > 0) {
          if (!comboContainsAspectRatios(allowed)) continue;
          const matched = matchAspectRatioOption(allowed, effectiveRatioInfo.text, effectiveRatioInfo.ratio, resCheck);
          if (matched !== undefined) {
            inputs[key] = matched;
            anyRatioAccepted = true;
          } else {
            const kept = extractAspectRatio(inputs[key])?.ratio ?? null;
            keptNodeRatio.set(id, kept);
            if (!anyRatioRejected) {
              anyRatioRejected = true;
              workflowRejectedRatio = kept;
            }
          }
          continue;
        }
        if (/^(\d+(?:\.\d+)?:\d+(?:\.\d+)?|auto|adaptive)$/i.test(inputs[key].trim())) {
          inputs[key] = effectiveRatioInfo.text;
          anyRatioAccepted = true;
        }
      }
    }
  }

  const updatedDimTargets = new Set();
  const updatedFrameTargets = new Set();
  for (const [id, node] of Object.entries(graph)) {
    const inputs = node.inputs ?? {};
    const classType = String(node.class_type ?? "");
    const reachable = !reachableIds || reachableIds.has(id);

    // ResolutionSelector（ComfyUI 核心节点）由 aspect_ratio + megapixels 驱动输出宽高。
    if (resCheck && isResolutionSelectorNode(node) && typeof inputs.megapixels === "number") {
      const explicitSelector = appModeRatioNodes.has(id) || appModeWidgets.has(`${id}.megapixels`);
      if ((reachable && (isVideo || !hasAppModeInputs)) || explicitSelector) {
        const selectorRatio = extractAspectRatio(inputs.aspect_ratio ?? inputs.ratio)?.ratio ?? effectiveRatioInfo?.ratio ?? 1;
        const selectorRatioText = extractAspectRatio(inputs.aspect_ratio ?? inputs.ratio)?.text ?? effectiveRatioInfo?.text ?? "";
        const selectorRes = resolveRequestedDimensions({
          exactPixels,
          resRaw,
          isVideo,
          effectiveRatio: selectorRatio,
          effectiveRatioText: selectorRatioText,
        });
        let targetPixels = 0;
        if (!keptNodeRatio.has(id) && selectorRes?.exactW && selectorRes?.exactH) {
          targetPixels = selectorRes.exactW * selectorRes.exactH;
        } else {
          const shortSide = selectorRes?.shortSide ?? (selectorRes?.exactW && selectorRes?.exactH ? Math.min(selectorRes.exactW, selectorRes.exactH) : 0);
          if (shortSide > 0) {
            const w = selectorRatio >= 1 ? shortSide * selectorRatio : shortSide;
            const h = selectorRatio >= 1 ? shortSide : shortSide / selectorRatio;
            targetPixels = w * h;
          }
        }
        if (targetPixels > 0) {
          const mpSpec = objectInfo?.[classType]?.input?.required?.megapixels?.[1];
          const minMp = mpSpec?.min != null && Number.isFinite(Number(mpSpec.min)) ? Number(mpSpec.min) : 0.1;
          const maxMp = mpSpec?.max != null && Number.isFinite(Number(mpSpec.max)) && Number(mpSpec.max) > 0 ? Number(mpSpec.max) : 16;
          const stepMp = mpSpec?.step != null && Number.isFinite(Number(mpSpec.step)) && Number(mpSpec.step) > 0 ? Number(mpSpec.step) : 0.01;
          const rawMp = Math.min(maxMp, Math.max(minMp, targetPixels / (1024 * 1024)));
          inputs.megapixels = Number((Math.round(rawMp / stepMp) * stepMp).toFixed(4));
        }
      }
    }

    const allowImageLatent = !hasAppModeInputs && reachable;
    const isNonSizeNode = NON_SIZE_GENERATOR_CLASS.test(classType);
    const matchesSizeNode = !isNonSizeNode && (SIZE_GENERATOR_NODE.test(classType) || (isVideo && reachable && isVideoDimensionNode(node, classType, loaders, outputs)));
    const shouldResizeLatent =
      (((isVideo && reachable) || allowImageLatent) && matchesSizeNode) ||
      appModeSizeNodes.has(id) ||
      (appModeRatioLinkedNodes.has(id) && matchesSizeNode) ||
      appModeRatioNodes.has(id);

    if ((effectiveRatioInfo || resCheck) && shouldResizeLatent && hasNumericOrLink(inputs, "width") && hasNumericOrLink(inputs, "height")) {
      const widthTarget = resolveDimensionTarget(graph, id, "width");
      const heightTarget = resolveDimensionTarget(graph, id, "height");
      if (
        widthTarget &&
        heightTarget &&
        widthTarget.kind !== "selector" &&
        heightTarget.kind !== "selector"
      ) {
        const wKey = `${widthTarget.nodeId}.${widthTarget.widget}`;
        const hKey = `${heightTarget.nodeId}.${heightTarget.widget}`;
        if (!updatedDimTargets.has(wKey) || !updatedDimTargets.has(hKey)) {
          const keptOverride = keptNodeRatio.has(id)
            ? keptNodeRatio.get(id)
            : ((isVideo || !hasAppModeInputs || appModeRatioLinkedNodes.has(id)) && anyRatioRejected && !anyRatioAccepted ? workflowRejectedRatio : undefined);
          const ratioRejected = keptOverride !== undefined;
          const rawW = widthTarget.value / Math.max(1, widthTarget.scaleDivisor);
          const rawH = heightTarget.value / Math.max(1, heightTarget.scaleDivisor);
          const hasValidDims = Number.isFinite(rawW) && rawW > 0 && Number.isFinite(rawH) && rawH > 0;
          const fallbackRatio = hasValidDims ? rawW / rawH : null;
          const effectiveRatio = ratioRejected ? (keptOverride ?? fallbackRatio) : (effectiveRatioInfo?.ratio ?? fallbackRatio);
          if (effectiveRatio !== null && Number.isFinite(effectiveRatio) && effectiveRatio > 0) {
            const effectiveRatioText = ratioRejected ? simplifyRatioText(effectiveRatio * 1000, 1000) : (effectiveRatioInfo?.text ?? "");
            const baseStep = resolveLatentStep(classType, isVideo, objectInfo);
            const stepW = Math.max(baseStep, Math.round(baseStep * widthTarget.scaleDivisor));
            const stepH = Math.max(baseStep, Math.round(baseStep * heightTarget.scaleDivisor));
            const nodeResInfo = resolveRequestedDimensions({
              exactPixels,
              resRaw,
              isVideo,
              effectiveRatio,
              effectiveRatioText,
            });
            const shortSide = nodeResInfo?.shortSide ?? (ratioRejected && nodeResInfo?.exactW && nodeResInfo?.exactH ? Math.min(nodeResInfo.exactW, nodeResInfo.exactH) : null);
            let nextW = null;
            let nextH = null;
            if (!ratioRejected && nodeResInfo?.exactW && nodeResInfo?.exactH) {
              nextW = roundToStep(nodeResInfo.exactW, stepW);
              nextH = roundToStep(nodeResInfo.exactH, stepH);
            } else if (shortSide) {
              if (effectiveRatio >= 1) {
                nextH = roundToStep(shortSide, stepH);
                nextW = roundToStep(shortSide * effectiveRatio, stepW);
              } else {
                nextW = roundToStep(shortSide, stepW);
                nextH = roundToStep(shortSide / effectiveRatio, stepH);
              }
            } else if (effectiveRatioInfo && !ratioRejected) {
              const maxSide = Math.max(widthTarget.value, heightTarget.value);
              const areaBase = hasValidDims
                ? widthTarget.value * heightTarget.value
                : (Number.isFinite(maxSide) && maxSide > 0 ? maxSide ** 2 : 0);
              if (areaBase > 0) {
                const area = Math.max(stepW * stepH, areaBase);
                nextW = roundToStep(Math.sqrt(area * effectiveRatio), stepW);
                nextH = roundToStep(Math.sqrt(area / effectiveRatio), stepH);
              }
            }
            if (Number.isFinite(nextW) && nextW > 0 && Number.isFinite(nextH) && nextH > 0) {
              const sharedPrimitive = widthTarget.nodeId === heightTarget.nodeId && widthTarget.widget === heightTarget.widget && nextW !== nextH;
              if (sharedPrimitive) {
                inputs.width = roundToStep(nextW / widthTarget.scaleDivisor, baseStep);
                inputs.height = roundToStep(nextH / heightTarget.scaleDivisor, baseStep);
              } else {
                graph[widthTarget.nodeId].inputs[widthTarget.widget] = nextW;
                graph[heightTarget.nodeId].inputs[heightTarget.widget] = nextH;
                updatedDimTargets.add(wKey);
                updatedDimTargets.add(hKey);
              }
            }
          }
        }
      }
    }

    if (isVideo && hasDuration && reachable && !(classType in loaders)) {
      for (const key of Object.keys(inputs)) {
        if (!DURATION_KEYS.has(leafKey(key))) continue;
        const val = inputs[key];
        const allowed = comboOptions?.[`${id}.${key}`];
        if (typeof val === "number" && Number.isFinite(val)) {
          if (Array.isArray(allowed) && allowed.length > 0) {
            const matched = matchDurationOption(allowed, duration);
            if (matched !== undefined) inputs[key] = duration;
          } else {
            inputs[key] = duration;
          }
        } else if (typeof val === "string") {
          if (Array.isArray(allowed) && allowed.length > 0) {
            const matched = matchDurationOption(allowed, duration);
            if (matched !== undefined) inputs[key] = matched;
          } else {
            const unitMatch = /^\s*\d+(?:\.\d+)?(\s*(?:s|sec|seconds?))?\s*$/i.exec(val);
            if (unitMatch) inputs[key] = `${duration}${unitMatch[1] ?? ""}`;
          }
        } else if (isLink(val)) {
          const scalar = resolveScalarPrimitive(graph, val[0]);
          if (scalar && !fpsSourceNodes.has(val[0]) && !fpsSourceNodes.has(scalar.nodeId)) {
            graph[scalar.nodeId].inputs[scalar.widget] = duration;
          }
        }
      }
      if (!isNonSizeNode && (VIDEO_FRAME_NODE.test(classType) || isVideoDimensionNode(node, classType, loaders, outputs))) {
        const frameKey = FRAME_COUNT_KEYS.find((k) => hasNumericOrLink(inputs, k));
        if (frameKey) {
          const target = resolveFrameCountTarget(graph, id, frameKey, fpsSourceNodes);
          const fKey = target ? `${target.nodeId}.${target.widget}` : "";
          if (target && !updatedFrameTargets.has(fKey)) {
            if (target.kind === "seconds") {
              graph[target.nodeId].inputs[target.widget] = duration;
              updatedFrameTargets.add(fKey);
            } else if (target.kind === "frames") {
              const localFps = resolveNumericValue(graph, inputs.frame_rate) ?? resolveNumericValue(graph, inputs.fps) ?? workflowFps;
              const aligned = alignVideoFrameCount(duration * localFps, classType, frameKey, target.currentFrames, objectInfo);
              graph[target.nodeId].inputs[target.widget] = aligned;
              updatedFrameTargets.add(fKey);
            }
          }
        }
      }
    }
  }
}
