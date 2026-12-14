// 把一份 ComfyUI 工作流变成这一次生成要提交的图：找出提示词和素材该填到哪里、
// 换掉种子、记下要取哪些输出。节点分类表参考 Node Banana 的 src/lib/comfy/graph.ts（MIT）。

import { collectGraphComboOptions, convertEditorGraph, editorNodeTypes, extractAppMode, isEditorFormat } from "./editor.mjs";
import { applyWorkflowParameters as applyParameters } from "./parameters.mjs";

// 读素材的节点，以及存文件名的控件和路径传递模式。
// annotated: ComfyUI /upload/image 返回相对于 input 目录的 `beeftv/...`；
// url: VHS_LoadVideoPath / VHS_LoadAudio 验证真实文件路径或 HTTP URL，传 `/api/view?...&type=input`。
const LOADERS = {
  LoadImage: { kind: "image", widget: "image", mode: "annotated" },
  LoadImageMask: { kind: "image", widget: "image", mode: "annotated" },
  LoadImageOutput: { kind: "image", widget: "image", mode: "annotated" },
  LoadVideo: { kind: "video", widget: "file", mode: "annotated" },
  VHS_LoadVideo: { kind: "video", widget: "video", mode: "annotated" },
  VHS_LoadVideoPath: { kind: "video", widget: "video", mode: "url" },
  LoadAudio: { kind: "audio", widget: "audio", mode: "annotated" },
  VHS_LoadAudio: { kind: "audio", widget: "audio_file", mode: "url" },
  VHS_LoadAudioUpload: { kind: "audio", widget: "audio", mode: "annotated" },
};

// 产出结果的节点。
const OUTPUTS = {
  SaveImage: "image",
  PreviewImage: "image",
  SaveAnimatedWEBP: "image",
  SaveAnimatedPNG: "image",
  Image_Save: "image",
  SaveVideo: "video",
  PreviewVideo: "video",
  SaveAnimatedMP4: "video",
  SaveWEBM: "video",
  VHS_VideoCombine: "video",
  SaveAudio: "audio",
  SaveAudioMP3: "audio",
  SaveAudioOpus: "audio",
  PreviewAudio: "audio",
};

const PROMPT_KEY = /(^|_)(prompt|text|caption|description|instruction)(_|$)/i;
const NON_USER_PROMPT_KEY = /(^|_)(negative|neg_prompt|system_prompt|sys_prompt|system_instruction|template|chat_template)(_|$)/i;
const POSITIVE_TITLE = /^(提示词|正向提示词|正向|用户提示词|prompt|positive(\s+prompt)?|user\s+prompt)$/i;
const NON_USER_TITLE = /(反向|负面|negative|system\s*prompt|系统提示词)/i;
const PROMPT_LINK_KEY = /^(positive|conditioning|guider|prompt|user_prompt|positive_prompt|raw_prompt|extra_prompt|text|text_g|text_l|t5xxl|clip_l|caption|description|instruction|value|content|topic|query|user_input|input_text|string(?:_[a-z0-9]+)?|text_[a-z0-9]+)$/i;
const TEXT_ENCODER_CLASS = /CLIPTextEncode|TextEncode|StringConstant|PrimitiveString|Text Multiline|CR Text/i;

function leafKey(name) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? name : name.slice(dot + 1);
}

function isLink(value) {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string" && typeof value[1] === "number";
}

function isSeedKey(name) {
  const leaf = leafKey(name);
  return leaf === "seed" || leaf === "noise_seed" || leaf.endsWith("_seed");
}

function isPromptWidget(node, name) {
  const leaf = leafKey(name);
  if (NON_USER_PROMPT_KEY.test(leaf)) return false;
  return TEXT_ENCODER_CLASS.test(node.class_type) || PROMPT_KEY.test(leaf);
}

function promptWidgetRank(name) {
  const leaf = leafKey(name).toLowerCase();
  if (leaf === "prompt" || leaf === "user_prompt" || leaf === "positive_prompt") return 0;
  if (leaf === "text" || leaf === "value") return 1;
  if (PROMPT_KEY.test(leaf) && leaf !== "instruction" && leaf !== "description") return 2;
  if (leaf === "instruction" || leaf === "description") return 4;
  return 3;
}

function byNodeId(a, b) {
  const partsA = String(a).split(":");
  const partsB = String(b).split(":");
  const len = Math.min(partsA.length, partsB.length);
  for (let i = 0; i < len; i += 1) {
    const na = Number(partsA[i]);
    const nb = Number(partsB[i]);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
    if (partsA[i] !== partsB[i]) return partsA[i].localeCompare(partsB[i]);
  }
  return partsA.length - partsB.length;
}

function outputKindOf(classType) {
  return OUTPUTS[classType] ?? null;
}

/**
 * 工作流产出什么：有视频算视频，其次图片，再其次音频；什么都不产出返回 null。
 * 只看节点类型，不需要节点目录，「读取模型」时用。App Mode 选了输出时只看选中的。
 */
export function workflowOutputKind(raw) {
  let classes;
  if (isEditorFormat(raw)) {
    const live = raw.nodes.filter((node) => node.mode !== 2 && node.mode !== 4);
    const picked = new Set(
      [...(raw.extra?.linearData?.outputs ?? raw.extra?.appMode?.outputs ?? [])].map((entry) =>
        String(typeof entry === "object" && entry !== null ? entry.id ?? entry.nodeId : entry),
      ),
    );
    const selected = picked.size > 0 && raw.extra?.linearMode !== false ? live.filter((node) => picked.has(String(node.id))) : [];
    classes = (selected.length > 0 ? selected : live).map((node) => node.type);
    for (const def of raw.definitions?.subgraphs ?? []) {
      if (selected.length === 0) classes.push(...(def.nodes ?? []).filter((node) => node.mode !== 2 && node.mode !== 4).map((node) => node.type));
    }
  } else if (raw && typeof raw === "object") {
    classes = Object.values(raw).map((node) => node?.class_type);
  } else {
    return null;
  }
  const kinds = new Set(classes.map(outputKindOf).filter(Boolean));
  for (const kind of ["video", "image", "audio"]) if (kinds.has(kind)) return kind;
  return null;
}

/** 界面格式需要节点目录；返回目录里缺的节点类型。 */
export function missingNodeTypes(raw, objectInfo) {
  return isEditorFormat(raw) ? editorNodeTypes(raw).filter((type) => !objectInfo?.[type]) : [];
}

export function needsObjectInfo(raw) {
  return isEditorFormat(raw);
}

/** 读出可执行的图、App Mode 设置和作者固定住的种子。 */
export function prepareWorkflow(raw, objectInfo) {
  if (isEditorFormat(raw)) {
    const { graph, fixedSeeds, comboOptions } = convertEditorGraph(raw, objectInfo ?? {});
    return { graph, appMode: extractAppMode(raw, Object.keys(graph)), fixedSeeds, comboOptions, objectInfo: objectInfo ?? null };
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("工作流文件不是 ComfyUI 的格式");
  const graph = {};
  for (const [id, node] of Object.entries(raw)) {
    if (node && typeof node === "object" && typeof node.class_type === "string") {
      graph[id] = { ...node, inputs: { ...(node.inputs ?? {}) } };
    }
  }
  if (Object.keys(graph).length === 0) throw new Error("工作流文件里没有能执行的节点");
  return { graph, appMode: null, fixedSeeds: new Set(), comboOptions: objectInfo ? collectGraphComboOptions(graph, objectInfo) : {}, objectInfo: objectInfo ?? null };
}

function computeReachableFromOutputs(graph, activeOutputIds) {
  const seeds = (activeOutputIds ?? []).filter((id) => Boolean(graph[id]));
  if (seeds.length === 0) return null;
  const reachable = new Set(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const current = queue.shift();
    const node = graph[current];
    if (!node) continue;
    for (const value of Object.values(node.inputs ?? {})) {
      if (isLink(value) && graph[value[0]] && !reachable.has(value[0])) {
        reachable.add(value[0]);
        queue.push(value[0]);
      }
    }
  }
  return reachable;
}

// 没设 App Mode 时，仅从有效输出节点向上可达的节点集合中寻找正向提示词；
// 优先沿采样器 positive / guider / conditioning 口向上追踪；经过子图扩写或条件节点时，继续穿透到最上游的用户文本输入。
function positivePromptTarget(graph, activeOutputIds) {
  const isNonUserNode = (node) => NON_USER_TITLE.test(String(node?._meta?.title ?? "").trim());
  const textWidget = (nodeId, depth = 0, visited = new Set()) => {
    const node = graph[nodeId];
    if (!node || depth > 12 || visited.has(nodeId)) return null;
    visited.add(nodeId);

    const entries = Object.entries(node.inputs ?? {});
    const linkEntries = entries
      .filter(([name, value]) => isLink(value) && !NON_USER_PROMPT_KEY.test(leafKey(name)) && (isPromptWidget(node, name) || PROMPT_LINK_KEY.test(leafKey(name))))
      .sort(([a], [b]) => promptWidgetRank(a) - promptWidgetRank(b));

    for (const [, value] of linkEntries) {
      const upstream = textWidget(value[0], depth + 1, new Set(visited));
      if (upstream) return upstream;
    }

    if (isNonUserNode(node)) return null;

    const stringWidgets = entries
      .filter(([name, value]) => typeof value === "string" && isPromptWidget(node, name))
      .sort(([a], [b]) => promptWidgetRank(a) - promptWidgetRank(b));
    if (stringWidgets.length > 0) {
      return { nodeId, widget: stringWidgets[0][0] };
    }
    return null;
  };

  const reachable = computeReachableFromOutputs(graph, activeOutputIds);
  const allIds = Object.keys(graph).sort(byNodeId);
  const ids = reachable ? allIds.filter((id) => reachable.has(id)) : allIds;
  const negatives = new Set();
  const markNegative = (nodeId, depth = 0) => {
    const node = graph[nodeId];
    if (!nodeId || depth > 4 || negatives.has(nodeId) || !node) return;
    if (/ZeroOut/i.test(node.class_type || "")) return;
    negatives.add(nodeId);
    for (const [name, value] of Object.entries(node.inputs ?? {})) {
      if (isLink(value) && (isPromptWidget(node, name) || PROMPT_LINK_KEY.test(leafKey(name)))) {
        markNegative(value[0], depth + 1);
      }
    }
  };
  for (const id of ids) {
    const negative = graph[id].inputs?.negative;
    if (isLink(negative)) markNegative(negative[0]);
  }

  const traced = [];
  for (const rootKey of ["positive", "guider", "conditioning"]) {
    for (const id of ids) {
      const link = graph[id].inputs?.[rootKey];
      if (!isLink(link)) continue;
      if (rootKey === "conditioning" && negatives.has(link[0])) continue;
      const target = textWidget(link[0]);
      if (target && !isNonUserNode(graph[target.nodeId]) && (rootKey === "positive" || rootKey === "guider" || !negatives.has(target.nodeId))) {
        traced.push(target);
      }
    }
    if (traced.length > 0) break;
  }

  const scoreTarget = (candidate) => {
    const title = String(graph[candidate.nodeId]?._meta?.title ?? "").trim();
    const isPositiveTitle = POSITIVE_TITLE.test(title) ? 0 : 1;
    const isTopLevel = !candidate.nodeId.includes(":") ? 0 : 1;
    return [isPositiveTitle, isTopLevel, promptWidgetRank(candidate.widget)];
  };
  const compareTargets = (a, b) => {
    const sa = scoreTarget(a);
    const sb = scoreTarget(b);
    for (let i = 0; i < sa.length; i += 1) {
      if (sa[i] !== sb[i]) return sa[i] - sb[i];
    }
    return byNodeId(a.nodeId, b.nodeId);
  };

  if (traced.length > 0) {
    traced.sort(compareTargets);
    return traced[0];
  }

  const fallbacks = [];
  for (const id of ids) {
    const node = graph[id];
    if (negatives.has(id) || isNonUserNode(node) || !TEXT_ENCODER_CLASS.test(node.class_type)) continue;
    const widgets = Object.entries(node.inputs ?? {})
      .filter(([name, value]) => typeof value === "string" && isPromptWidget(node, name))
      .sort(([a], [b]) => promptWidgetRank(a) - promptWidgetRank(b));
    if (widgets.length > 0) fallbacks.push({ nodeId: id, widget: widgets[0][0] });
  }
  if (fallbacks.length > 0) {
    fallbacks.sort(compareTargets);
    return fallbacks[0];
  }
  return null;
}

/**
 * 这次生成能填的位置：prompt 是提示词的位置（可能没有），media 按 image / video / audio
 * 列出素材节点。设了 App Mode 时只用作者挑出来的输入，否则自动找。
 */
export function inputTargets(prepared) {
  const { graph, appMode } = prepared;
  const media = { image: [], video: [], audio: [] };
  let prompt = null;
  if (appMode) {
    for (const input of appMode.inputs) {
      const node = graph[input.nodeId];
      if (!node) continue;
      const loader = LOADERS[node.class_type];
      if (loader && loader.widget === input.widget) {
        media[loader.kind].push({ nodeId: input.nodeId, widget: input.widget, mode: loader.mode ?? "annotated" });
      } else if (!prompt && typeof node.inputs[input.widget] === "string" && isPromptWidget(node, input.widget)) {
        prompt = { nodeId: input.nodeId, widget: input.widget, alsoBind: input.alsoBind ?? [] };
      }
    }
    return { prompt, media };
  }
  for (const id of Object.keys(graph).sort(byNodeId)) {
    const loader = LOADERS[graph[id].class_type];
    if (loader && loader.widget in graph[id].inputs) {
      media[loader.kind].push({ nodeId: id, widget: loader.widget, mode: loader.mode ?? "annotated" });
    }
  }
  return { prompt: positivePromptTarget(graph, outputNodeIds(prepared)), media };
}

/** 要取结果的输出节点：App Mode 选了就用选中的，否则用所有产出图片、视频、音频的节点。 */
export function outputNodeIds(prepared) {
  const picked = (prepared.appMode?.outputNodeIds ?? []).filter((id) => prepared.graph[id]);
  if (picked.length > 0) return picked;
  return Object.keys(prepared.graph)
    .filter((id) => outputKindOf(prepared.graph[id].class_type))
    .sort(byNodeId);
}

/** 每次提交换新种子，作者设成「固定」的除外；不然同样的输入 ComfyUI 会直接返回上次的结果。 */
export function randomizeSeeds(prepared, random = Math.random) {
  for (const [id, node] of Object.entries(prepared.graph)) {
    for (const [name, value] of Object.entries(node.inputs)) {
      if (!isSeedKey(name) || typeof value !== "number" || prepared.fixedSeeds.has(`${id}.${name}`)) continue;
      node.inputs[name] = Math.floor(random() * 2 ** 48);
    }
  }
}

export function setInput(graph, target, value) {
  for (const bound of [target, ...(target.alsoBind ?? [])]) {
    if (graph[bound.nodeId]) graph[bound.nodeId].inputs[bound.widget] = value;
  }
}

export function applyWorkflowParameters(prepared, request) {
  return applyParameters(prepared, request, {
    loaders: LOADERS,
    outputs: OUTPUTS,
    computeReachableFromOutputs,
    outputNodeIds,
  });
}
