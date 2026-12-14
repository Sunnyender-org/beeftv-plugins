import assert from "node:assert/strict";
import test from "node:test";

import {
  applyWorkflowParameters,
  inputTargets,
  missingNodeTypes,
  needsObjectInfo,
  outputNodeIds,
  prepareWorkflow,
  randomizeSeeds,
  setInput,
  workflowOutputKind,
} from "../plugins/beeftv-plugin-comfyui/lib/workflow.mjs";
import { convertEditorGraph } from "../plugins/beeftv-plugin-comfyui/lib/editor.mjs";
import { models, query, submit } from "../plugins/beeftv-plugin-comfyui/provider.mjs";

const BASIC_API_GRAPH = {
  "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "model.safetensors" } },
  "2": { class_type: "CLIPTextEncode", _meta: { title: "正向提示词" }, inputs: { text: "old positive", clip: ["1", 1] } },
  "3": { class_type: "CLIPTextEncode", _meta: { title: "反向提示词" }, inputs: { text: "bad anatomy", clip: ["1", 1] } },
  "4": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
  "5": {
    class_type: "KSampler",
    inputs: {
      seed: 123,
      steps: 20,
      cfg: 7,
      model: ["1", 0],
      positive: ["2", 0],
      negative: ["3", 0],
      latent_image: ["4", 0],
    },
  },
  "6": { class_type: "VAEDecode", inputs: { samples: ["5", 0], vae: ["1", 2] } },
  "7": { class_type: "SaveImage", inputs: { images: ["6", 0], filename_prefix: "out" } },
};

test("workflowOutputKind & inputTargets pick positive prompt, loaders, outputs, and randomize seeds", () => {
  assert.equal(workflowOutputKind(BASIC_API_GRAPH), "image");
  assert.equal(needsObjectInfo(BASIC_API_GRAPH), false);
  const prepared = prepareWorkflow(BASIC_API_GRAPH, null);
  const targets = inputTargets(prepared);
  assert.deepEqual(targets.prompt, { nodeId: "2", widget: "text" });
  assert.deepEqual(outputNodeIds(prepared), ["7"]);

  setInput(prepared.graph, targets.prompt, "cinematic portrait");
  assert.equal(prepared.graph["2"].inputs.text, "cinematic portrait");

  randomizeSeeds(prepared, () => 0.5);
  assert.notEqual(prepared.graph["5"].inputs.seed, 123);

  applyWorkflowParameters(prepared, {});
  assert.equal(prepared.graph["4"].inputs.width, 512);
  assert.equal(prepared.graph["4"].inputs.height, 512);

  applyWorkflowParameters(prepared, {
    aspectRatio: "16:9",
    resolution: "720p",
  });
  assert.equal(prepared.graph["4"].inputs.width, 1280);
  assert.equal(prepared.graph["4"].inputs.height, 720);

  const exactImgPrepared = prepareWorkflow(BASIC_API_GRAPH, null);
  applyWorkflowParameters(exactImgPrepared, { resolution: "1920x1080" });
  assert.equal(exactImgPrepared.graph["4"].inputs.width, 1920);
  assert.equal(exactImgPrepared.graph["4"].inputs.height, 1080);

  const hostPixelAspectImg = prepareWorkflow(BASIC_API_GRAPH, null);
  applyWorkflowParameters(hostPixelAspectImg, { aspectRatio: "1824x1024", resolution: "auto", capability: "image" });
  assert.equal(hostPixelAspectImg.graph["4"].inputs.width, 1824);
  assert.equal(hostPixelAspectImg.graph["4"].inputs.height, 1024);

  const hostExactAspectImg = prepareWorkflow(BASIC_API_GRAPH, null);
  applyWorkflowParameters(hostExactAspectImg, { aspectRatio: "1920x1080", capability: "image" });
  assert.equal(hostExactAspectImg.graph["4"].inputs.width, 1920);
  assert.equal(hostExactAspectImg.graph["4"].inputs.height, 1080);

  for (const [tier, wantW, wantH] of [
    ["1k", 1824, 1024],
    ["2k", 2752, 1536],
    ["4k", 3840, 2160],
  ]) {
    const tierPrepared = prepareWorkflow(BASIC_API_GRAPH, null);
    applyWorkflowParameters(tierPrepared, { aspectRatio: "16:9", resolution: tier, capability: "image" });
    assert.equal(tierPrepared.graph["4"].inputs.width, wantW, `image tier ${tier} width`);
    assert.equal(tierPrepared.graph["4"].inputs.height, wantH, `image tier ${tier} height`);
  }

  const sd3Graph = structuredClone(BASIC_API_GRAPH);
  sd3Graph["4"].class_type = "EmptySD3LatentImage";
  const sd3Prepared = prepareWorkflow(sd3Graph, null);
  applyWorkflowParameters(sd3Prepared, { aspectRatio: "1920x1080", capability: "image" });
  assert.deepEqual([sd3Prepared.graph["4"].inputs.width, sd3Prepared.graph["4"].inputs.height], [1920, 1088]);

  const ltxPrepared = prepareWorkflow(
    { "1": { class_type: "EmptyLTXVLatentVideo", inputs: { width: 768, height: 512, length: 49 } }, "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } } },
    null,
  );
  applyWorkflowParameters(ltxPrepared, { resolution: "1808x1024", capability: "video" });
  assert.deepEqual([ltxPrepared.graph["1"].inputs.width, ltxPrepared.graph["1"].inputs.height], [1824, 1024]);

  const customStepPrepared = prepareWorkflow(BASIC_API_GRAPH, {
    EmptyLatentImage: { input: { required: { width: ["INT", { step: 64 }], height: ["INT", { step: 64 }] } } },
  });
  applyWorkflowParameters(customStepPrepared, { aspectRatio: "1808x1024", capability: "image" });
  assert.deepEqual([customStepPrepared.graph["4"].inputs.width, customStepPrepared.graph["4"].inputs.height], [1792, 1024]);

  const appModeImg = prepareWorkflow(BASIC_API_GRAPH, null);
  appModeImg.appMode = { inputs: [{ nodeId: "2", widget: "text" }], outputNodeIds: ["7"] };
  applyWorkflowParameters(appModeImg, { aspectRatio: "16:9", resolution: "720p" });
  assert.equal(appModeImg.graph["4"].inputs.width, 512);
  assert.equal(appModeImg.graph["4"].inputs.height, 512);

  const videoPrepared = prepareWorkflow(
    {
      "1": { class_type: "WanImageToVideo", inputs: { width: 832, height: 480, length: 81 } },
      "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
    },
    null,
  );
  applyWorkflowParameters(videoPrepared, { aspectRatio: "16:9", resolution: "720p", duration: 5 });
  assert.equal(videoPrepared.graph["1"].inputs.width, 1280);
  assert.equal(videoPrepared.graph["1"].inputs.height, 720);
});

test("regression: SamplerCustomAdvanced with BasicGuider resolves positive prompt node", () => {
  const graph = {
    "10": { class_type: "UNETLoader", inputs: { unet_name: "flux.safetensors" } },
    "11": { class_type: "CLIPTextEncode", _meta: { title: "Prompt" }, inputs: { text: "initial", clip: ["1", 0] } },
    "12": { class_type: "BasicGuider", inputs: { model: ["10", 0], conditioning: ["11", 0] } },
    "13": { class_type: "RandomNoise", inputs: { noise_seed: 42 } },
    "14": { class_type: "SamplerCustomAdvanced", inputs: { noise: ["13", 0], guider: ["12", 0], sampler: ["15", 0], sigmas: ["16", 0], latent_image: ["17", 0] } },
    "18": { class_type: "SaveImage", inputs: { images: ["14", 0] } },
  };
  const targets = inputTargets(prepareWorkflow(graph, null));
  assert.deepEqual(targets.prompt, { nodeId: "11", widget: "text" });
});

test("regression: subgraph LLM qwen3.5_9b upsampler resolves upstream top-level 提示词 node (#28) instead of subgraph instruction widget (#127:108)", () => {
  const graph = {
    "28": {
      class_type: "PrimitiveStringMultiline",
      _meta: { title: "提示词" },
      inputs: { value: "用户原始提示词" },
    },
    "127:10": {
      class_type: "Qwen3Loader",
      _meta: { title: "qwen3.5_9b" },
      inputs: { system_prompt: "You are a prompt upsampler", instruction: "Rewrite vividly" },
    },
    "127:108": {
      class_type: "PrimitiveStringMultiline",
      _meta: { title: "extra_prompt" },
      inputs: { value: "", prompt: ["28", 0] },
    },
    "127:115": {
      class_type: "TextPromptUpsampler",
      inputs: { model: ["127:10", 0], user_prompt: ["127:108", 0], text: "" },
    },
    "127:120": {
      class_type: "CLIPTextEncode",
      _meta: { title: "Positive" },
      inputs: { text: ["127:115", 0], clip: ["1", 0] },
    },
    "127:125": {
      class_type: "CLIPTextEncode",
      _meta: { title: "Negative" },
      inputs: { text: "blurry", clip: ["1", 0] },
    },
    "128": {
      class_type: "CFGGuider",
      inputs: { positive: ["127:120", 0], negative: ["127:125", 0] },
    },
    "129": {
      class_type: "SamplerCustomAdvanced",
      inputs: { guider: ["128", 0], noise: ["5", 0] },
    },
    "130": { class_type: "SaveImage", inputs: { images: ["129", 0] } },
  };
  const targets = inputTargets(prepareWorkflow(graph, null));
  assert.deepEqual(targets.prompt, { nodeId: "28", widget: "value" });
});

test("regression: ConditioningZeroOut fallback does not poison reachable positive CLIPTextEncode when positive uses ConditioningCombine", () => {
  const graph = {
    "6": { class_type: "CLIPTextEncode", inputs: { text: "hero shot", clip: ["1", 0] } },
    "7": { class_type: "ConditioningZeroOut", inputs: { conditioning: ["6", 0] } },
    "8": { class_type: "ConditioningCombine", inputs: { conditioning_1: ["6", 0], conditioning_2: ["6", 0] } },
    "9": { class_type: "KSampler", inputs: { seed: 1, positive: ["8", 0], negative: ["7", 0], latent_image: ["4", 0] } },
    "10": { class_type: "SaveImage", inputs: { images: ["9", 0] } },
  };
  const targets = inputTargets(prepareWorkflow(graph, null));
  assert.deepEqual(targets.prompt, { nodeId: "6", widget: "text" });
});

test("regression: unreachable titled prompt node never overrides output-reachable prompt in multi-sampler workflows", () => {
  const graph = {
    "2": { class_type: "CLIPTextEncode", inputs: { text: "USED", clip: ["1", 0] } },
    "3": { class_type: "KSampler", inputs: { seed: 1, positive: ["2", 0], negative: ["4", 0], latent_image: ["5", 0] } },
    "4": { class_type: "CLIPTextEncode", inputs: { text: "neg", clip: ["1", 0] } },
    "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: 1 } },
    "6": { class_type: "SaveImage", inputs: { images: ["3", 0] } },
    "8": { class_type: "CLIPTextEncode", _meta: { title: "提示词" }, inputs: { text: "UNUSED-TITLED", clip: ["1", 0] } },
    "9": { class_type: "KSampler", inputs: { seed: 2, positive: ["8", 0], negative: ["4", 0], latent_image: ["5", 0] } },
  };
  const targets = inputTargets(prepareWorkflow(graph, null));
  assert.deepEqual(targets.prompt, { nodeId: "2", widget: "text" });
});

test("editor format conversion handles PrimitiveNode, Reroute, Set/Get wireless nodes, dynamic combo, and missingNodeTypes", () => {
  const editorGraph = {
    nodes: [
      { id: 1, type: "PrimitiveNode", pos: [0, 0], size: [200, 100], outputs: [{ name: "STRING", type: "STRING", links: [10] }], widgets_values: ["a dog on the beach"] },
      { id: 10, type: "Reroute", pos: [150, 0], size: [80, 40], inputs: [{ name: "", type: "*", link: 10 }], outputs: [{ name: "", type: "*", links: [12] }] },
      { id: 11, type: "SetNode", pos: [200, 120], size: [120, 60], inputs: [{ name: "STRING", type: "STRING", link: 12 }], widgets_values: ["promptVar"] },
      { id: 12, type: "GetNode", pos: [250, 120], size: [120, 60], outputs: [{ name: "STRING", type: "STRING", links: [13] }], widgets_values: ["promptVar"] },
      { id: 2, type: "CLIPTextEncode", pos: [300, 0], size: [200, 100], inputs: [{ name: "text", type: "STRING", link: 13, widget: { name: "text" } }], outputs: [{ name: "CONDITIONING", type: "CONDITIONING", links: [11] }], widgets_values: [""] },
      { id: 4, type: "DynamicVideoModel", pos: [300, 200], size: [220, 140], outputs: [{ name: "VIDEO", type: "VIDEO", links: [14] }], widgets_values: ["fast_mode", "9:16", 1280, 720, "after-ui-slot"] },
      { id: 3, type: "SaveVideo", pos: [600, 0], size: [200, 100], inputs: [{ name: "video", type: "VIDEO", link: 14 }], widgets_values: ["Out"] },
    ],
    links: [
      [10, 1, 0, 10, 0, "STRING"],
      [12, 10, 0, 11, 0, "STRING"],
      [13, 12, 0, 2, 0, "STRING"],
      [11, 2, 0, 3, 0, "CONDITIONING"],
      [14, 4, 0, 3, 0, "VIDEO"],
    ],
  };
  const objectInfo = {
    CLIPTextEncode: { input: { required: { text: ["STRING", { multiline: true }], upload_tag: ["IMAGEUPLOAD"] } } },
    DynamicVideoModel: {
      input: {
        required: {
          model: [
            "COMFY_DYNAMICCOMBO_V3",
            {
              options: [
                {
                  key: "fast_mode",
                  inputs: {
                    required: {
                      aspect_ratio: ["COMBO", { options: ["16:9", "9:16", "1:1"] }],
                      width: ["INT", { default: 832 }],
                      height: ["INT", { default: 480 }],
                    },
                  },
                },
              ],
            },
          ],
          audio_preview: ["AUDIOUI"],
          upload_ui: ["IMAGEUPLOAD"],
          trailing_note: ["STRING", { default: "" }],
        },
      },
    },
    SaveVideo: { input: { required: { video: ["VIDEO"], filename_prefix: ["STRING", { default: "ComfyUI" }] } } },
    EmptyHunyuanLatentVideo: {
      input: { required: { width: ["INT", { default: 720 }], height: ["INT", { default: 1280 }], length: ["INT", { default: 25 }] } },
    },
  };
  assert.deepEqual(missingNodeTypes(editorGraph, objectInfo), []);
  const converted = convertEditorGraph(editorGraph, objectInfo);
  assert.equal(converted.graph["2"].inputs.text, "a dog on the beach");
  assert.equal(converted.graph["4"].inputs.trailing_note, "after-ui-slot");
  assert.deepEqual(converted.comboOptions["4.model.aspect_ratio"], ["16:9", "9:16", "1:1"]);

  const prepared = prepareWorkflow(editorGraph, objectInfo);
  applyWorkflowParameters(prepared, { aspectRatio: "16:9" });
  assert.equal(prepared.graph["4"].inputs["model.aspect_ratio"], "16:9");

  const exactResPrepared = prepareWorkflow(editorGraph, objectInfo);
  applyWorkflowParameters(exactResPrepared, { aspectRatio: "9:16", resolution: "1920x1080" });
  assert.equal(exactResPrepared.graph["4"].inputs["model.aspect_ratio"], "16:9");

  const constrainedObjectInfo = structuredClone(objectInfo);
  constrainedObjectInfo.DynamicVideoModel.input.required.model[1].options[0].inputs.required.aspect_ratio = [
    "COMBO",
    { options: ["9:16", "1:1"] },
  ];
  const videoLatentEditor = {
    nodes: [
      { id: 4, type: "DynamicVideoModel", pos: [0, 0], size: [220, 140], outputs: [{ name: "VIDEO", type: "VIDEO", links: [1] }], widgets_values: ["fast_mode", "9:16", 832, 480, "note"] },
      { id: 5, type: "EmptyHunyuanLatentVideo", pos: [300, 0], size: [220, 140], outputs: [{ name: "LATENT", type: "LATENT", links: [2] }], widgets_values: [720, 1280, 25] },
      { id: 3, type: "SaveVideo", pos: [600, 0], size: [200, 100], inputs: [{ name: "video", type: "VIDEO", link: 1 }, { name: "latent", type: "LATENT", link: 2 }], widgets_values: ["Out"] },
    ],
    links: [
      [1, 4, 0, 3, 0, "VIDEO"],
      [2, 5, 0, 3, 1, "LATENT"],
    ],
  };
  const acceptedExact = prepareWorkflow(videoLatentEditor, objectInfo);
  applyWorkflowParameters(acceptedExact, { aspectRatio: "9:16", resolution: "1920x1080", capability: "video" });
  assert.equal(acceptedExact.graph["4"].inputs["model.aspect_ratio"], "16:9");
  assert.equal(acceptedExact.graph["5"].inputs.width, 1920);
  assert.equal(acceptedExact.graph["5"].inputs.height, 1088);

  const rejectedExact = prepareWorkflow(videoLatentEditor, constrainedObjectInfo);
  applyWorkflowParameters(rejectedExact, { resolution: "1920x1080", capability: "video" });
  assert.equal(rejectedExact.graph["4"].inputs["model.aspect_ratio"], "9:16");
  assert.equal(rejectedExact.graph["5"].inputs.width, 1088);
  assert.equal(rejectedExact.graph["5"].inputs.height, 1920);
});

test("provider submit/query/models work with mocked fetch", async () => {
  const originalFetch = globalThis.fetch;
  try {
    globalThis.fetch = async (url) => {
      const target = String(url);
      if (target.endsWith("/api/userdata/workflows%2Fdemo.json")) {
        return new Response(JSON.stringify(BASIC_API_GRAPH), { status: 200 });
      }
      if (target.includes("/api/userdata?dir=workflows")) {
        return new Response(JSON.stringify(["demo.json"]), { status: 200 });
      }
      if (target.endsWith("/api/prompt")) {
        return new Response(JSON.stringify({ prompt_id: "job-1" }), { status: 200 });
      }
      if (target.endsWith("/api/history/job-1")) {
        return new Response(
          JSON.stringify({
            "job-1": {
              status: { status_str: "success", completed: true },
              outputs: { "7": { images: [{ filename: "out.png", subfolder: "", type: "output" }] } },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const ctx = { config: { baseUrl: "http://127.0.0.1:8188" }, log: () => {} };
    const list = await models(ctx);
    assert.equal(list[0].id, "demo.json");

    const submitted = await submit({ model: "demo.json", prompt: "neon samurai" }, ctx);
    assert.deepEqual(submitted, { taskId: "job-1", status: "pending" });

    const queried = await query("job-1", {}, ctx);
    assert.equal(queried.status, "succeeded");
    assert.equal(queried.result.images.length, 1);
    assert.match(queried.result.images[0].url, /filename=out\.png/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("video params (720p, 9:16, 15s): ResolutionSelector + MiniMaxH3 + ComfyMathExpression duration + RESOLUTION_PREVIEW widget skip", () => {
  const objectInfo = {
    ResolutionSelector: {
      input: {
        required: {
          aspect_ratio: [
            "COMBO",
            {
              options: [
                "1:1 (Square)",
                "2:3 (Portrait Photo)",
                "3:2 (Photo)",
                "3:4 (Portrait Standard)",
                "4:3 (Standard)",
                "9:16 (Portrait Widescreen)",
                "16:9 (Widescreen)",
                "21:9 (Ultrawide)",
              ],
              default: "1:1 (Square)",
            },
          ],
          megapixels: ["FLOAT", { default: 1.0, min: 0.1, max: 16.0, step: 0.01 }],
          preview: ["RESOLUTION_PREVIEW", { socketless: true }],
          multiple: ["INT", { default: 8, min: 8, max: 128, step: 4 }],
        },
      },
    },
    PrimitiveFloat: { input: { required: { value: ["FLOAT", { default: 0 }] } } },
    ComfyMathExpression: {
      input: {
        required: { expression: ["STRING", { default: "a + b", multiline: true }] },
        optional: { values: ["COMFY_AUTOGROW_V3", {}] },
      },
    },
    MiniMaxH3ReferenceToVideo: {
      input: {
        required: {
          prompt: ["STRING", { default: "", multiline: true }],
          width: ["INT", { default: 1344, min: 32, max: 16384, step: 32 }],
          height: ["INT", { default: 768, min: 32, max: 16384, step: 32 }],
          length: ["INT", { default: 124, min: 5, max: 3600, step: 17 }],
          ref_image_size: ["COMBO", { options: ["match", "original"] }],
        },
      },
    },
    CreateVideo: { input: { required: { images: ["IMAGE"], fps: ["FLOAT", { default: 24 }] } } },
    SaveVideo: { input: { required: { video: ["VIDEO"], filename_prefix: ["STRING", { default: "video/MiniMax_H3" }] } } },
  };

  const editorGraph = {
    nodes: [
      { id: 115, type: "ResolutionSelector", title: "Resolution Selector (Size)", outputs: [{ name: "width", type: "INT", links: [1] }, { name: "height", type: "INT", links: [2] }], widgets_values: ["16:9 (Widescreen)", 0.4, 32] },
      { id: 132, type: "PrimitiveFloat", title: "Float (Duration)", outputs: [{ name: "FLOAT", type: "FLOAT", links: [3] }], widgets_values: [5] },
      { id: 131, type: "ComfyMathExpression", inputs: [{ name: "values.a", type: "FLOAT,INT,BOOLEAN", link: 3 }], outputs: [{ name: "FLOAT", type: "FLOAT", links: [] }, { name: "INT", type: "INT", links: [4] }], widgets_values: ["max(5, round(a * 24)) + (5 - (max(5, round(a * 24)) % 17)) % 17"] },
      {
        id: 136,
        type: "MiniMaxH3ReferenceToVideo",
        inputs: [
          { name: "width", type: "INT", link: 1, widget: { name: "width" } },
          { name: "height", type: "INT", link: 2, widget: { name: "height" } },
          { name: "length", type: "INT", link: 4, widget: { name: "length" } },
        ],
        outputs: [{ name: "IMAGE", type: "IMAGE", links: [5] }],
        widgets_values: ["hero", 1344, 768, 124, "match"],
      },
      { id: 130, type: "CreateVideo", inputs: [{ name: "images", type: "IMAGE", link: 5 }], outputs: [{ name: "VIDEO", type: "VIDEO", links: [6] }], widgets_values: [24] },
      { id: 92, type: "SaveVideo", inputs: [{ name: "video", type: "VIDEO", link: 6 }], widgets_values: ["video/MiniMax_H3"] },
    ],
    links: [
      [1, 115, 0, 136, 0, "INT"],
      [2, 115, 1, 136, 1, "INT"],
      [3, 132, 0, 131, 0, "FLOAT"],
      [4, 131, 1, 136, 2, "INT"],
      [5, 136, 0, 130, 0, "IMAGE"],
      [6, 130, 0, 92, 0, "VIDEO"],
    ],
  };

  const prepared = prepareWorkflow(editorGraph, objectInfo);
  // RESOLUTION_PREVIEW must not shift `multiple` off index 2.
  assert.equal(prepared.graph["115"].inputs.multiple, 32);

  applyWorkflowParameters(prepared, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(prepared.graph["115"].inputs.aspect_ratio, "9:16 (Portrait Widescreen)");
  assert.equal(prepared.graph["115"].inputs.megapixels, 0.88);
  assert.equal(prepared.graph["132"].inputs.value, 15);
  // Links from ResolutionSelector and ComfyMathExpression stay intact.
  assert.deepEqual(prepared.graph["136"].inputs.width, ["115", 0]);
  assert.deepEqual(prepared.graph["136"].inputs.height, ["115", 1]);
  assert.deepEqual(prepared.graph["136"].inputs.length, ["131", 1]);

  // Ratio-only request preserves ResolutionSelector's existing megapixels.
  const ratioOnly = prepareWorkflow(editorGraph, objectInfo);
  applyWorkflowParameters(ratioOnly, { capability: "video", aspectRatio: "9:16" });
  assert.equal(ratioOnly.graph["115"].inputs.aspect_ratio, "9:16 (Portrait Widescreen)");
  assert.equal(ratioOnly.graph["115"].inputs.megapixels, 0.4);
});

test("video params (720p, 9:16, 15s): LTX-2.3 subgraph PrimitiveInt Width/Height through a/2 and Duration*FPS+1", () => {
  const objectInfo = {
    PrimitiveInt: { input: { required: { value: ["INT", { default: 0, control_after_generate: true }] } } },
    ComfyMathExpression: {
      input: {
        required: { expression: ["STRING", { default: "a + b" }] },
        optional: { values: ["COMFY_AUTOGROW_V3", {}] },
      },
    },
    EmptyLTXVLatentVideo: {
      input: {
        required: {
          width: ["INT", { default: 768, min: 64, step: 32 }],
          height: ["INT", { default: 512, min: 64, step: 32 }],
          length: ["INT", { default: 97, min: 1, step: 8 }],
          batch_size: ["INT", { default: 1 }],
        },
      },
    },
    LTXVEmptyLatentAudio: {
      input: {
        required: {
          frames_number: ["INT", { default: 97, min: 1, max: 1000, step: 1 }],
          frame_rate: ["FLOAT", { default: 25 }],
          batch_size: ["INT", { default: 1 }],
        },
      },
    },
    CreateVideo: { input: { required: { images: ["IMAGE"], fps: ["FLOAT", { default: 24 }] }, optional: { audio: ["AUDIO"] } } },
    SaveVideo: { input: { required: { video: ["VIDEO"], filename_prefix: ["STRING", { default: "out" }] } } },
  };

  const editorGraph = {
    nodes: [
      {
        id: 267,
        type: "sg-ltx23",
        inputs: [
          { name: "value_2", type: "INT", link: null, widget: { name: "value_2" } },
          { name: "value_3", type: "INT", link: null, widget: { name: "value_3" } },
          { name: "value_4", type: "INT", link: null, widget: { name: "value_4" } },
          { name: "value_1", type: "INT", link: null, widget: { name: "value_1" } },
        ],
        outputs: [{ name: "VIDEO", type: "VIDEO", links: [1] }],
        widgets_values: [1280, 720, 5, 25],
        widgets_values_named: { value_2: 1280, value_3: 720, value_4: 5, value_1: 25 },
      },
      { id: 75, type: "SaveVideo", inputs: [{ name: "video", type: "VIDEO", link: 1 }], widgets_values: ["video/LTX_2.3_t2v"] },
    ],
    links: [[1, 267, 0, 75, 0, "VIDEO"]],
    definitions: {
      subgraphs: [
        {
          id: "sg-ltx23",
          inputs: [
            { name: "value_2", type: "INT", linkIds: [10] },
            { name: "value_3", type: "INT", linkIds: [11] },
            { name: "value_4", type: "INT", linkIds: [12] },
            { name: "value_1", type: "INT", linkIds: [13] },
          ],
          outputs: [{ name: "VIDEO", type: "VIDEO", linkIds: [25] }],
          nodes: [
            { id: 257, type: "PrimitiveInt", title: "Width", inputs: [{ name: "value", type: "INT", link: 10, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [14] }], widgets_values: [1280, "fixed"] },
            { id: 258, type: "PrimitiveInt", title: "Height", inputs: [{ name: "value", type: "INT", link: 11, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [15] }], widgets_values: [720, "fixed"] },
            { id: 225, type: "PrimitiveInt", title: "Duration", inputs: [{ name: "value", type: "INT", link: 12, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [16] }], widgets_values: [5, "fixed"] },
            { id: 260, type: "PrimitiveInt", title: "Frame Rate", inputs: [{ name: "value", type: "INT", link: 13, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [17, 18] }], widgets_values: [25, "fixed"] },
            { id: 256, type: "ComfyMathExpression", inputs: [{ name: "values.a", type: "INT", link: 14 }], outputs: [{ name: "FLOAT", type: "FLOAT", links: [] }, { name: "INT", type: "INT", links: [19] }], widgets_values: ["a/2"] },
            { id: 259, type: "ComfyMathExpression", inputs: [{ name: "values.a", type: "INT", link: 15 }], outputs: [{ name: "FLOAT", type: "FLOAT", links: [] }, { name: "INT", type: "INT", links: [20] }], widgets_values: ["a/2"] },
            { id: 261, type: "ComfyMathExpression", inputs: [{ name: "values.a", type: "INT", link: 18 }], outputs: [{ name: "FLOAT", type: "FLOAT", links: [21, 22] }], widgets_values: ["a"] },
            { id: 277, type: "ComfyMathExpression", title: "Math Expression (length)", inputs: [{ name: "values.a", type: "INT", link: 16 }, { name: "values.b", type: "INT", link: 17 }], outputs: [{ name: "FLOAT", type: "FLOAT", links: [] }, { name: "INT", type: "INT", links: [23, 24] }], widgets_values: ["a * b + 1"] },
            { id: 228, type: "EmptyLTXVLatentVideo", inputs: [{ name: "width", type: "INT", link: 19, widget: { name: "width" } }, { name: "height", type: "INT", link: 20, widget: { name: "height" } }, { name: "length", type: "INT", link: 23, widget: { name: "length" } }], outputs: [{ name: "LATENT", type: "LATENT", links: [26] }], widgets_values: [768, 512, 97, 1] },
            { id: 214, type: "LTXVEmptyLatentAudio", inputs: [{ name: "frames_number", type: "INT", link: 24, widget: { name: "frames_number" } }, { name: "frame_rate", type: "FLOAT", link: 21, widget: { name: "frame_rate" } }], outputs: [{ name: "LATENT", type: "LATENT", links: [27] }], widgets_values: [97, 25, 1] },
            { id: 242, type: "CreateVideo", inputs: [{ name: "images", type: "IMAGE", link: 26 }, { name: "audio", type: "AUDIO", link: 27 }, { name: "fps", type: "FLOAT", link: 22, widget: { name: "fps" } }], outputs: [{ name: "VIDEO", type: "VIDEO", links: [25] }], widgets_values: [24] },
          ],
          links: [
            [10, -10, 0, 257, 0, "INT"],
            [11, -10, 1, 258, 0, "INT"],
            [12, -10, 2, 225, 0, "INT"],
            [13, -10, 3, 260, 0, "INT"],
            [14, 257, 0, 256, 0, "INT"],
            [15, 258, 0, 259, 0, "INT"],
            [16, 225, 0, 277, 0, "INT"],
            [17, 260, 0, 277, 1, "INT"],
            [18, 260, 0, 261, 0, "INT"],
            [19, 256, 1, 228, 0, "INT"],
            [20, 259, 1, 228, 1, "INT"],
            [21, 261, 0, 214, 1, "FLOAT"],
            [22, 261, 0, 242, 2, "FLOAT"],
            [23, 277, 1, 228, 2, "INT"],
            [24, 277, 1, 214, 0, "INT"],
            [26, 228, 0, 242, 0, "IMAGE"],
            [27, 214, 0, 242, 1, "AUDIO"],
            [25, 242, 0, -20, 0, "VIDEO"],
          ],
        },
      ],
    },
  };

  const prepared = prepareWorkflow(editorGraph, objectInfo);
  applyWorkflowParameters(prepared, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  // Because EmptyLTXVLatentVideo receives a/2 with step 32, upstream Width/Height align to step 64.
  assert.equal(prepared.graph["267:257"].inputs.value, 704);
  assert.equal(prepared.graph["267:258"].inputs.value, 1280);
  // Duration updated to 15s while Frame Rate stays 25fps.
  assert.equal(prepared.graph["267:225"].inputs.value, 15);
  assert.equal(prepared.graph["267:260"].inputs.value, 25);
});

test("video params (720p, 9:16, 15s): Wan 2.2 untitled duration/fps math, Hunyuan 1.5, Kijai WanVideoEmptyEmbeds, direct MiniMaxH3 & LTX audio", () => {
  // 1. Wan 2.2 T2V with untitled PrimitiveFloat duration & fps disambiguated by CreateVideo.fps
  const wan22 = prepareWorkflow(
    {
      "128:125": { class_type: "PrimitiveFloat", inputs: { value: 16 } },
      "128:126": { class_type: "PrimitiveFloat", inputs: { value: 5 } },
      "128:127": { class_type: "ComfyMathExpression", inputs: { expression: "floor(a * b) + 1", "values.a": ["128:126", 0], "values.b": ["128:125", 0] } },
      "128:74": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 720, length: ["128:127", 1], batch_size: 1 } },
      "128:88": { class_type: "CreateVideo", inputs: { images: ["128:74", 0], fps: ["128:125", 0] } },
      "80": { class_type: "SaveVideo", inputs: { video: ["128:88", 0] } },
    },
    null,
  );
  applyWorkflowParameters(wan22, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(wan22.graph["128:74"].inputs.width, 720);
  assert.equal(wan22.graph["128:74"].inputs.height, 1280);
  assert.equal(wan22.graph["128:126"].inputs.value, 15);
  assert.equal(wan22.graph["128:125"].inputs.value, 16);

  // 2. Hunyuan 1.5 T2V (EmptyHunyuanVideo15Latent)
  const hunyuan15 = prepareWorkflow(
    {
      "124": { class_type: "EmptyHunyuanVideo15Latent", inputs: { width: 1280, height: 720, length: 121, batch_size: 1 } },
      "101": { class_type: "CreateVideo", inputs: { images: ["124", 0], fps: 24 } },
      "102": { class_type: "SaveVideo", inputs: { video: ["101", 0] } },
    },
    null,
  );
  applyWorkflowParameters(hunyuan15, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(hunyuan15.graph["124"].inputs.width, 720);
  assert.equal(hunyuan15.graph["124"].inputs.height, 1280);
  assert.equal(hunyuan15.graph["124"].inputs.length, 361);

  // 3. Kijai WanVideoWrapper (WanVideoEmptyEmbeds)
  const kijaiWan = prepareWorkflow(
    {
      "1": { class_type: "WanVideoEmptyEmbeds", inputs: { width: 832, height: 480, num_frames: 81 } },
      "2": { class_type: "VHS_VideoCombine", inputs: { images: ["1", 0], frame_rate: 16 } },
    },
    null,
  );
  applyWorkflowParameters(kijaiWan, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(kijaiWan.graph["1"].inputs.width, 720);
  assert.equal(kijaiWan.graph["1"].inputs.height, 1280);
  assert.equal(kijaiWan.graph["1"].inputs.num_frames, 241);

  // 4. Direct MiniMaxH3ImageToVideo (step 32, 17k+5 frame grid at 24fps -> 362)
  const minimaxDirect = prepareWorkflow(
    {
      "1": { class_type: "MiniMaxH3ImageToVideo", inputs: { prompt: "x", width: 1344, height: 768, length: 124 } },
      "2": { class_type: "CreateVideo", inputs: { images: ["1", 0], fps: 24 } },
      "3": { class_type: "SaveVideo", inputs: { video: ["2", 0] } },
    },
    null,
  );
  applyWorkflowParameters(minimaxDirect, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(minimaxDirect.graph["1"].inputs.width, 736);
  assert.equal(minimaxDirect.graph["1"].inputs.height, 1280);
  assert.equal(minimaxDirect.graph["1"].inputs.length, 362);

  // 5. Direct EmptyLTXVLatentVideo + LTXVEmptyLatentAudio stay synchronized on 8k+1 grid
  const ltxDirect = prepareWorkflow(
    {
      "1": { class_type: "EmptyLTXVLatentVideo", inputs: { width: 1280, height: 720, length: 121, batch_size: 1 } },
      "2": { class_type: "LTXVEmptyLatentAudio", inputs: { frames_number: 121, frame_rate: 25, batch_size: 1 } },
      "3": { class_type: "CreateVideo", inputs: { images: ["1", 0], audio: ["2", 0], fps: 25 } },
      "4": { class_type: "SaveVideo", inputs: { video: ["3", 0] } },
    },
    null,
  );
  applyWorkflowParameters(ltxDirect, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(ltxDirect.graph["1"].inputs.width, 736);
  assert.equal(ltxDirect.graph["1"].inputs.height, 1280);
  assert.equal(ltxDirect.graph["1"].inputs.length, 377);
  assert.equal(ltxDirect.graph["2"].inputs.frames_number, 377);
});

test("video params edge cases: shared square primitive, non-aspect ratio combo does not poison resize, GetImageSize resize trace, string/combo duration", () => {
  // Shared square PrimitiveInt linked to both width & height detaches cleanly for 9:16
  const sharedSquare = prepareWorkflow(
    {
      "1": { class_type: "PrimitiveInt", inputs: { value: 640 } },
      "2": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: ["1", 0], height: ["1", 0], length: 81 } },
      "3": { class_type: "SaveVideo", inputs: { video: ["2", 0] } },
    },
    null,
  );
  applyWorkflowParameters(sharedSquare, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(sharedSquare.graph["2"].inputs.width, 720);
  assert.equal(sharedSquare.graph["2"].inputs.height, 1280);

  // Non-aspect ratio combo (e.g. crop mode) & unreachable ratio node must NOT poison latent resize
  const nonAspectObjectInfo = {
    ImageCropHelper: { input: { required: { ratio: ["COMBO", { options: ["original", "crop", "pad"] }] } } },
    UnusedRatioNode: { input: { required: { aspect_ratio: ["COMBO", { options: ["16:9"] }] } } },
  };
  const nonPoisoned = prepareWorkflow(
    {
      "1": { class_type: "ImageCropHelper", inputs: { ratio: "original" } },
      "2": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 720, length: 81, ref: ["1", 0] } },
      "3": { class_type: "SaveVideo", inputs: { video: ["2", 0] } },
      "9": { class_type: "UnusedRatioNode", inputs: { aspect_ratio: "16:9" } },
    },
    nonAspectObjectInfo,
  );
  applyWorkflowParameters(nonPoisoned, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(nonPoisoned.graph["2"].inputs.width, 720);
  assert.equal(nonPoisoned.graph["2"].inputs.height, 1280);

  // GetImageSize fed by ImageResizeKJv2 updates the upstream resize node
  const resizeLinked = prepareWorkflow(
    {
      "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
      "2": { class_type: "ImageResizeKJv2", inputs: { image: ["1", 0], width: 1280, height: 720 } },
      "3": { class_type: "GetImageSize", inputs: { image: ["2", 0] } },
      "4": { class_type: "WanImageToVideo", inputs: { start_image: ["2", 0], width: ["3", 0], height: ["3", 1], length: 81 } },
      "5": { class_type: "SaveVideo", inputs: { video: ["4", 0] } },
    },
    null,
  );
  applyWorkflowParameters(resizeLinked, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(resizeLinked.graph["2"].inputs.width, 720);
  assert.equal(resizeLinked.graph["2"].inputs.height, 1280);
  assert.equal(resizeLinked.graph["4"].inputs.length, 241);

  // String & combo duration widgets + linked duration primitive
  const durationComboInfo = {
    CloudVideoNode: { input: { required: { duration: ["COMBO", { options: ["5s", "10s", "15s"] }] } } },
  };
  const durationVariants = prepareWorkflow(
    {
      "1": { class_type: "CloudVideoNode", inputs: { duration: "5s" } },
      "2": { class_type: "PrimitiveInt", inputs: { value: 5 } },
      "3": { class_type: "CustomVideoNode", inputs: { duration: ["2", 0], total_second_length: 5, video: ["1", 0] } },
      "4": { class_type: "SaveVideo", inputs: { video: ["3", 0] } },
    },
    durationComboInfo,
  );
  applyWorkflowParameters(durationVariants, { capability: "video", duration: 15 });
  assert.equal(durationVariants.graph["1"].inputs.duration, "15s");
  assert.equal(durationVariants.graph["2"].inputs.value, 15);
  assert.equal(durationVariants.graph["3"].inputs.total_second_length, 15);

  // Chained outer PrimitiveInt -> subgraph PrimitiveInt & ResolutionSelector -> subgraph PrimitiveInt (LTX-2.5 topology)
  const chained = prepareWorkflow(
    {
      "1": { class_type: "ResolutionSelector", inputs: { aspect_ratio: "16:9 (Widescreen)", megapixels: 0.8, multiple: 32 } },
      "2": { class_type: "PrimitiveInt", inputs: { value: 5 } },
      "3": { class_type: "PrimitiveInt", inputs: { value: 24 } },
      "10:1": { class_type: "PrimitiveInt", _meta: { title: "Width" }, inputs: { value: ["1", 0] } },
      "10:2": { class_type: "PrimitiveInt", _meta: { title: "Height" }, inputs: { value: ["1", 1] } },
      "10:3": { class_type: "PrimitiveInt", _meta: { title: "Duration" }, inputs: { value: ["2", 0] } },
      "10:4": { class_type: "PrimitiveInt", _meta: { title: "Frame Rate" }, inputs: { value: ["3", 0] } },
      "10:5": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["10:1", 0] } },
      "10:6": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["10:2", 0] } },
      "10:7": { class_type: "ComfyMathExpression", inputs: { expression: "a * b + 1", "values.a": ["10:3", 0], "values.b": ["10:4", 0] } },
      "10:8": { class_type: "EmptyLTXVLatentVideo", inputs: { width: ["10:5", 1], height: ["10:6", 1], length: ["10:7", 1], batch_size: 1 } },
      "10:9": { class_type: "CreateVideo", inputs: { images: ["10:8", 0], fps: ["10:4", 0] } },
      "20": { class_type: "SaveVideo", inputs: { video: ["10:9", 0] } },
    },
    null,
  );
  applyWorkflowParameters(chained, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 15 });
  assert.equal(chained.graph["1"].inputs.aspect_ratio, "9:16 (Portrait Widescreen)");
  assert.equal(chained.graph["1"].inputs.megapixels, 0.88);
  assert.equal(chained.graph["2"].inputs.value, 15);
  assert.equal(chained.graph["3"].inputs.value, 24);
  assert.deepEqual(chained.graph["10:1"].inputs.value, ["1", 0]);
  assert.deepEqual(chained.graph["10:2"].inputs.value, ["1", 1]);
});

test("regression: zero/negative dimensions never produce Infinity, NaN, or collapsed sizes", () => {
  // 1. resolution-only with width=0 (ImageResizeKJv2 auto-preserve ratio) must skip instead of writing Infinity/null
  const zeroW = prepareWorkflow(
    {
      "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
      "2": { class_type: "ImageResizeKJv2", inputs: { image: ["1", 0], width: 0, height: 720 } },
      "3": { class_type: "GetImageSize", inputs: { image: ["2", 0] } },
      "4": { class_type: "WanImageToVideo", inputs: { start_image: ["2", 0], width: ["3", 0], height: ["3", 1], length: 81 } },
      "5": { class_type: "SaveVideo", inputs: { video: ["4", 0] } },
    },
    null,
  );
  applyWorkflowParameters(zeroW, { capability: "video", resolution: "720p" });
  assert.equal(zeroW.graph["2"].inputs.width, 0);
  assert.equal(zeroW.graph["2"].inputs.height, 720);

  // 2. resolution-only with height=0 must skip instead of computing 1280/1 -> 921600
  const zeroH = prepareWorkflow(
    {
      "1": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 0, length: 81 } },
      "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
    },
    null,
  );
  applyWorkflowParameters(zeroH, { capability: "video", resolution: "720p" });
  assert.equal(zeroH.graph["1"].inputs.width, 1280);
  assert.equal(zeroH.graph["1"].inputs.height, 0);

  // 3. image tier resolution-only with width=0 must skip (no NaN or gcd hang)
  const zeroImage = prepareWorkflow(
    {
      "1": { class_type: "EmptySD3LatentImage", inputs: { width: 0, height: 720, batch_size: 1 } },
      "2": { class_type: "SaveImage", inputs: { images: ["1", 0] } },
    },
    null,
  );
  applyWorkflowParameters(zeroImage, { capability: "image", resolution: "2k" });
  assert.equal(zeroImage.graph["1"].inputs.width, 0);
  assert.equal(zeroImage.graph["1"].inputs.height, 720);

  // 4. aspectRatio-only with one side > 0 uses maxSide**2 instead of collapsing to 16x32
  const aspectOneZero = prepareWorkflow(
    {
      "1": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 0, height: 720, length: 81 } },
      "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
    },
    null,
  );
  applyWorkflowParameters(aspectOneZero, { capability: "video", aspectRatio: "9:16" });
  assert.equal(aspectOneZero.graph["1"].inputs.width, 544);
  assert.equal(aspectOneZero.graph["1"].inputs.height, 960);

  // 5. aspectRatio-only with both sides 0 or negative skips cleanly
  for (const [w, h] of [[0, 0], [-1, -1]]) {
    const bothInvalid = prepareWorkflow(
      {
        "1": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: w, height: h, length: 81 } },
        "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
      },
      null,
    );
    applyWorkflowParameters(bothInvalid, { capability: "video", aspectRatio: "9:16" });
    assert.equal(bothInvalid.graph["1"].inputs.width, w);
    assert.equal(bothInvalid.graph["1"].inputs.height, h);
  }

  // 6. explicit aspectRatio + resolution still overrides zero-dimension placeholder cleanly
  const explicitOverride = prepareWorkflow(
    {
      "1": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 0, height: 720, length: 81 } },
      "2": { class_type: "SaveVideo", inputs: { video: ["1", 0] } },
    },
    null,
  );
  applyWorkflowParameters(explicitOverride, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(explicitOverride.graph["1"].inputs.width, 720);
  assert.equal(explicitOverride.graph["1"].inputs.height, 1280);
});

test("regression: GetImageSize preserves width/height axis through ComfyMathExpression and PrimitiveInt", () => {
  // 1. ImageResizeKJv2 -> GetImageSize -> ComfyMathExpression("a/2") -> EmptyLTXVLatentVideo
  const mathViaGetSize = prepareWorkflow(
    {
      "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
      "2": { class_type: "ImageResizeKJv2", inputs: { image: ["1", 0], width: 1280, height: 720 } },
      "3": { class_type: "GetImageSize", inputs: { image: ["2", 0] } },
      "4": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["3", 0] } },
      "5": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["3", 1] } },
      "6": { class_type: "EmptyLTXVLatentVideo", inputs: { width: ["4", 1], height: ["5", 1], length: 121 } },
      "7": { class_type: "SaveVideo", inputs: { video: ["6", 0] } },
    },
    null,
  );
  applyWorkflowParameters(mathViaGetSize, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(mathViaGetSize.graph["2"].inputs.width, 704);
  assert.equal(mathViaGetSize.graph["2"].inputs.height, 1280);
  assert.deepEqual(mathViaGetSize.graph["6"].inputs.width, ["4", 1]);
  assert.deepEqual(mathViaGetSize.graph["6"].inputs.height, ["5", 1]);

  // 2. ResizeImageMaskNode -> GetImageSize -> PrimitiveInt -> ComfyMathExpression("a/2") -> EmptyLTXVLatentVideo
  const primAndMathViaGetSize = prepareWorkflow(
    {
      "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
      "2": { class_type: "ResizeImageMaskNode", inputs: { input: ["1", 0], "resize_type.width": 1280, "resize_type.height": 720 } },
      "3": { class_type: "GetImageSize", inputs: { image: ["2", 0] } },
      "4": { class_type: "PrimitiveInt", inputs: { value: ["3", 0] } },
      "5": { class_type: "PrimitiveInt", inputs: { value: ["3", 1] } },
      "6": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["4", 0] } },
      "7": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["5", 0] } },
      "8": { class_type: "EmptyLTXVLatentVideo", inputs: { width: ["6", 1], height: ["7", 1], length: 121 } },
      "9": { class_type: "SaveVideo", inputs: { video: ["8", 0] } },
    },
    null,
  );
  applyWorkflowParameters(primAndMathViaGetSize, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(primAndMathViaGetSize.graph["2"].inputs["resize_type.width"], 704);
  assert.equal(primAndMathViaGetSize.graph["2"].inputs["resize_type.height"], 1280);

  // 3. GetImageSizeAndCount (slot 0=image, slot 1=width, slot 2=height) preserves axis without swapping
  const getSizeAndCount = prepareWorkflow(
    {
      "1": { class_type: "LoadImage", inputs: { image: "in.png" } },
      "2": { class_type: "ImageResizeKJv2", inputs: { image: ["1", 0], width: 1280, height: 720 } },
      "3": { class_type: "GetImageSizeAndCount", inputs: { image: ["2", 0] } },
      "4": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["3", 1] } },
      "5": { class_type: "ComfyMathExpression", inputs: { expression: "a/2", "values.a": ["3", 2] } },
      "6": { class_type: "EmptyLTXVLatentVideo", inputs: { width: ["4", 1], height: ["5", 1], length: 121 } },
      "7": { class_type: "SaveVideo", inputs: { video: ["6", 0] } },
    },
    null,
  );
  applyWorkflowParameters(getSizeAndCount, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(getSizeAndCount.graph["2"].inputs.width, 704);
  assert.equal(getSizeAndCount.graph["2"].inputs.height, 1280);
});

test("regression: empty widgets_values_named falls back to positional widgets_values in subgraphs", () => {
  const objectInfo = {
    PrimitiveInt: { input: { required: { value: ["INT", { default: 0, control_after_generate: true }] } } },
    EmptyHunyuanLatentVideo: { input: { required: { width: ["INT", {}], height: ["INT", {}], length: ["INT", {}], batch_size: ["INT", {}] } } },
    SaveVideo: { input: { required: { video: ["VIDEO", {}] } } },
  };
  const editorGraph = {
    nodes: [
      {
        id: 10,
        type: "sg-empty-named",
        inputs: [],
        outputs: [{ name: "VIDEO", type: "VIDEO", links: [1] }],
        widgets_values_named: {},
        widgets_values: [1280, 720],
      },
      { id: 20, type: "SaveVideo", inputs: [{ name: "video", type: "VIDEO", link: 1 }], outputs: [], widgets_values: [] },
    ],
    links: [[1, 10, 0, 20, 0, "VIDEO"]],
    definitions: {
      subgraphs: [
        {
          id: "sg-empty-named",
          inputs: [
            { name: "w", type: "INT", linkIds: [10] },
            { name: "h", type: "INT", linkIds: [11] },
          ],
          outputs: [{ name: "VIDEO", type: "VIDEO", linkIds: [14] }],
          nodes: [
            { id: 1, type: "PrimitiveInt", inputs: [{ name: "value", type: "INT", link: 10, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [12] }], widgets_values: [512, "fixed"] },
            { id: 2, type: "PrimitiveInt", inputs: [{ name: "value", type: "INT", link: 11, widget: { name: "value" } }], outputs: [{ name: "INT", type: "INT", links: [13] }], widgets_values: [512, "fixed"] },
            { id: 3, type: "EmptyHunyuanLatentVideo", inputs: [{ name: "width", type: "INT", link: 12, widget: { name: "width" } }, { name: "height", type: "INT", link: 13, widget: { name: "height" } }], outputs: [{ name: "LATENT", type: "LATENT", links: [14] }], widgets_values: [512, 512, 81, 1] },
          ],
          links: [
            [10, -10, 0, 1, 0, "INT"],
            [11, -10, 1, 2, 0, "INT"],
            [12, 1, 0, 3, 0, "INT"],
            [13, 2, 0, 3, 1, "INT"],
            [14, 3, 0, -20, 0, "VIDEO"],
          ],
        },
      ],
    },
  };
  const prepared = prepareWorkflow(editorGraph, objectInfo);
  assert.equal(prepared.graph["10:1"].inputs.value, 1280);
  assert.equal(prepared.graph["10:2"].inputs.value, 720);
  applyWorkflowParameters(prepared, { capability: "video", aspectRatio: "9:16", resolution: "720p" });
  assert.equal(prepared.graph["10:1"].inputs.value, 720);
  assert.equal(prepared.graph["10:2"].inputs.value, 1280);
});

test("regression: float(a) FPS tracing, FPS write protection, Chinese titles, null mpSpec, non-size nodes, and specMin", () => {
  // 1. float(a) in CreateVideo.fps traces FPS=25 and protects FPS primitive in a * b + 1
  const floatFps = prepareWorkflow(
    {
      "1": { class_type: "PrimitiveInt", inputs: { value: 25 } },
      "2": { class_type: "PrimitiveInt", inputs: { value: 5 } },
      "3": { class_type: "ComfyMathExpression", inputs: { expression: "float(a)", "values.a": ["1", 0] } },
      "4": { class_type: "ComfyMathExpression", inputs: { expression: "a * b + 1", "values.a": ["2", 0], "values.b": ["1", 0] } },
      "5": { class_type: "EmptyLTXVLatentVideo", inputs: { width: 1280, height: 720, length: ["4", 1] } },
      "6": { class_type: "CreateVideo", inputs: { images: ["5", 0], fps: ["3", 0] } },
      "7": { class_type: "SaveVideo", inputs: { video: ["6", 0] } },
    },
    null,
  );
  applyWorkflowParameters(floatFps, { capability: "video", duration: 15 });
  assert.equal(floatFps.graph["1"].inputs.value, 25);
  assert.equal(floatFps.graph["2"].inputs.value, 15);

  // 2. Untitled primitive chaining from a titled FPS primitive stays protected; direct length/duration linked to FPS never overwrites FPS
  const fpsGuard = prepareWorkflow(
    {
      "1": { class_type: "PrimitiveInt", _meta: { title: "Frame Rate" }, inputs: { value: 24 } },
      "2": { class_type: "PrimitiveInt", inputs: { value: ["1", 0] } },
      "3": { class_type: "PrimitiveInt", inputs: { value: 5 } },
      "4": { class_type: "ComfyMathExpression", inputs: { expression: "a * b + 1", "values.a": ["3", 0], "values.b": ["2", 0] } },
      "5": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 720, length: ["4", 1] } },
      "6": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 720, length: ["1", 0] } },
      "7": { class_type: "CustomVideoNode", inputs: { duration: ["1", 0], video: ["5", 0], aux: ["6", 0] } },
      "8": { class_type: "CreateVideo", inputs: { images: ["7", 0], fps: ["1", 0] } },
      "9": { class_type: "SaveVideo", inputs: { video: ["8", 0] } },
    },
    null,
  );
  applyWorkflowParameters(fpsGuard, { capability: "video", duration: 15 });
  assert.equal(fpsGuard.graph["1"].inputs.value, 24);
  assert.equal(fpsGuard.graph["3"].inputs.value, 15);
  assert.equal(fpsGuard.graph["6"].inputs.length, 361);

  // 3. Chinese titles without surrounding spaces (视频时长 / 视频帧率 / 时长（秒） / 每秒帧数)
  for (const [durTitle, fpsTitle] of [["视频时长", "视频帧率"], ["时长（秒）", "每秒帧数"]]) {
    const zhTitles = prepareWorkflow(
      {
        "1": { class_type: "PrimitiveInt", _meta: { title: fpsTitle }, inputs: { value: 25 } },
        "2": { class_type: "PrimitiveInt", _meta: { title: durTitle }, inputs: { value: 5 } },
        "3": { class_type: "ComfyMathExpression", inputs: { expression: "a * b + 1", "values.a": ["2", 0], "values.b": ["1", 0] } },
        "4": { class_type: "EmptyLTXVLatentVideo", inputs: { width: 1280, height: 720, length: ["3", 1] } },
        "5": { class_type: "SaveVideo", inputs: { video: ["4", 0] } },
      },
      null,
    );
    applyWorkflowParameters(zhTitles, { capability: "video", duration: 15 });
    assert.equal(zhTitles.graph["1"].inputs.value, 25);
    assert.equal(zhTitles.graph["2"].inputs.value, 15);
  }

  // 4. ResolutionSelector null mpSpec bounds, NON_SIZE_GENERATOR_CLASS exclusion, and specMin/specMax clamping
  const specObjectInfo = {
    ResolutionSelector: { input: { required: { megapixels: ["FLOAT", { min: null, max: null, step: null }] } } },
    EmptyHunyuanLatentVideo: { input: { required: { length: ["INT", { min: 17, max: 201 }] } } },
  };
  const miscGuards = prepareWorkflow(
    {
      "1": { class_type: "ResolutionSelector", inputs: { aspect_ratio: "16:9 (Widescreen)", megapixels: 0.8, multiple: 32 } },
      "2": { class_type: "WanImageToVideoCrop", inputs: { width: 512, height: 512, length: 49, ref: ["1", 0] } },
      "3": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 1280, height: 720, length: 81, ref: ["2", 0] } },
      "4": { class_type: "CreateVideo", inputs: { images: ["3", 0], fps: 16 } },
      "5": { class_type: "SaveVideo", inputs: { video: ["4", 0] } },
    },
    specObjectInfo,
  );
  applyWorkflowParameters(miscGuards, { capability: "video", aspectRatio: "9:16", resolution: "720p", duration: 0.5 });
  assert.equal(miscGuards.graph["1"].inputs.megapixels, 0.88);
  assert.equal(miscGuards.graph["2"].inputs.width, 512);
  assert.equal(miscGuards.graph["2"].inputs.height, 512);
  assert.equal(miscGuards.graph["2"].inputs.length, 49);
  assert.equal(miscGuards.graph["3"].inputs.length, 17);

  applyWorkflowParameters(miscGuards, { capability: "video", duration: 15 });
  assert.equal(miscGuards.graph["3"].inputs.length, 201);
});
