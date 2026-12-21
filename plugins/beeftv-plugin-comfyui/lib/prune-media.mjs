// 按工作流作者显式标记的空占位符，删除本次没有传入素材的加载节点。
// 默认仍然保留官方原有行为：少传素材时继续使用加载节点里保存的文件。

export const EMPTY_MEDIA_SLOT = "__beeftv_empty__";

const MEDIA_EXTENSIONS = new Set([
  "png", "jpg", "jpeg", "webp", "gif", "bmp",
  "mp4", "webm", "mov", "m4v", "mkv", "avi",
  "mp3", "wav", "flac", "ogg", "opus", "m4a", "aac",
]);

function isLink(value) {
  return Array.isArray(value)
    && value.length === 2
    && typeof value[0] === "string"
    && typeof value[1] === "number";
}

/**
 * 判断加载节点的文件名是否是 BeefTV 可裁剪的显式空槽标记。
 * 支持 `__beeftv_empty__`、`__beeftv_empty__.png`、`beeftv/__beeftv_empty__.mp4` 等形式。
 * 普通默认文件名不会被当作空槽，避免改变老工作流行为。
 */
export function isEmptyMediaPlaceholder(value) {
  if (typeof value !== "string") return false;
  const normalized = value.trim().replace(/\\/g, "/");
  if (!normalized) return true;

  const filename = normalized.split("/").pop().toLowerCase();
  if (filename === EMPTY_MEDIA_SLOT) return true;

  const dot = filename.lastIndexOf(".");
  if (dot <= 0) return false;
  const stem = filename.slice(0, dot);
  const extension = filename.slice(dot + 1);
  return stem === EMPTY_MEDIA_SLOT && MEDIA_EXTENSIONS.has(extension);
}

function inputDefinition(objectInfo, classType, inputName) {
  const input = objectInfo?.[classType]?.input;
  if (!input || typeof input !== "object") return { known: false };

  const required = input.required ?? {};
  const optional = input.optional ?? {};

  if (Object.prototype.hasOwnProperty.call(required, inputName)) {
    return { known: true, omittable: false, required: true };
  }
  if (Object.prototype.hasOwnProperty.call(optional, inputName)) {
    return { known: true, omittable: true, required: false };
  }

  // ComfyUI autogrow 动态输入在 object_info 里通常只暴露父字段，例如
  // optional.ref_images，而实际 prompt 字段是 ref_images.ref_image_0。
  const dot = inputName.indexOf(".");
  if (dot > 0) {
    const rootName = inputName.slice(0, dot);
    if (Object.prototype.hasOwnProperty.call(optional, rootName)) {
      return { known: true, omittable: true, required: false, dynamic: true, rootName };
    }
    if (Object.prototype.hasOwnProperty.call(required, rootName)) {
      return { known: true, omittable: false, required: true, dynamic: true, rootName };
    }
  }

  return { known: false };
}

/**
 * 找出排在本次传入素材之后、且工作流中显式标记为空的槽位。
 * 前 suppliedCount 个槽位已经由 provider 上传并覆盖，不参与裁剪。
 */
export function unusedPlaceholderRemovals(graph, targets, suppliedCounts) {
  const removals = [];
  for (const kind of ["image", "video", "audio"]) {
    const slots = targets?.media?.[kind] ?? [];
    const suppliedCount = Math.max(0, Math.min(suppliedCounts?.[kind] ?? 0, slots.length));

    slots.forEach((slot, index) => {
      if (index < suppliedCount) return;
      const value = graph?.[slot.nodeId]?.inputs?.[slot.widget];
      if (!isEmptyMediaPlaceholder(value)) return;
      removals.push({ ...slot, kind, slotIndex: index });
    });
  }
  return removals;
}

/**
 * 删除空加载节点，以及其他节点上指向这些节点的可选输入。
 *
 * 先完成全部引用检查再改图：只要有一个必填引用无法安全删除，就保留原图并返回错误，
 * 避免出现删了一半节点、ComfyUI 校验信息又难以理解的情况。
 */
export function pruneMediaLoaders(graph, removals, objectInfo) {
  const removedNodeIds = [...new Set((removals ?? []).map((item) => String(item.nodeId)))];
  const removedSet = new Set(removedNodeIds);
  const inputDeletions = [];
  const errors = [];

  for (const [destinationId, destinationNode] of Object.entries(graph ?? {})) {
    if (removedSet.has(destinationId) || !destinationNode?.inputs) continue;

    for (const [inputName, inputValue] of Object.entries(destinationNode.inputs)) {
      if (!isLink(inputValue) || !removedSet.has(inputValue[0])) continue;

      const definition = inputDefinition(objectInfo, destinationNode.class_type, inputName);
      if (!definition.known) {
        errors.push(
          `节点 ${destinationId}（${destinationNode.class_type}）的输入 ${inputName} 无法确认是否可选，已保留空素材槽`,
        );
        continue;
      }

      if (!definition.omittable) {
        errors.push(
          `节点 ${destinationId}（${destinationNode.class_type}）的必填输入 ${inputName} 仍连接空素材槽，不能自动移除`,
        );
        continue;
      }

      inputDeletions.push([destinationId, inputName]);
    }
  }

  if (errors.length > 0) {
    return {
      ok: false,
      message: `${errors.slice(0, 3).join("；")}。请始终提供该素材，或调整工作流连线后再试。`,
      removedNodeIds: [],
      removedInputs: [],
    };
  }

  const removedInputs = [];
  for (const [nodeId, inputName] of inputDeletions) {
    if (graph[nodeId]?.inputs && Object.prototype.hasOwnProperty.call(graph[nodeId].inputs, inputName)) {
      delete graph[nodeId].inputs[inputName];
      removedInputs.push({ nodeId, inputName });
    }
  }

  for (const nodeId of removedNodeIds) {
    if (graph[nodeId]) delete graph[nodeId];
  }

  return { ok: true, removedNodeIds, removedInputs };
}

/**
 * 按本次素材数量裁剪显式空槽。没有标记空槽时完全不改图。
 */
export function pruneUnusedMediaSlots(graph, targets, suppliedCounts, objectInfo) {
  const removals = unusedPlaceholderRemovals(graph, targets, suppliedCounts);
  if (removals.length === 0) {
    return { ok: true, removals: [], removedNodeIds: [], removedInputs: [] };
  }

  const result = pruneMediaLoaders(graph, removals, objectInfo);
  return { ...result, removals };
}
