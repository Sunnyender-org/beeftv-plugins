import assert from "node:assert/strict";
import test from "node:test";

import {
  isEmptyMediaPlaceholder,
  pruneUnusedMediaSlots,
} from "../lib/prune-media.mjs";

const directorInfo = {
  MiniMaxH3DirectorGroupReferenceToVideo: {
    input: {
      required: {
        prompt: ["STRING"],
        duration_sec: ["FLOAT"],
        ref_image_size: [["match"]],
      },
      optional: {
        ref_images: ["COMFY_AUTOGROW_V3", {}],
        ref_videos: ["COMFY_AUTOGROW_V3", {}],
        ref_video_audios: ["COMFY_AUTOGROW_V3", {}],
        ref_audios: ["COMFY_AUTOGROW_V3", {}],
      },
    },
  },
};

function imageTargets(count) {
  return {
    media: {
      image: Array.from({ length: count }, (_, index) => ({
        nodeId: String(901 + index),
        widget: "image",
        mode: "annotated",
      })),
      video: [],
      audio: [],
    },
  };
}

test("recognizes only explicit empty placeholders", () => {
  assert.equal(isEmptyMediaPlaceholder(""), true);
  assert.equal(isEmptyMediaPlaceholder("__beeftv_empty__"), true);
  assert.equal(isEmptyMediaPlaceholder("beeftv/__beeftv_empty__.png"), true);
  assert.equal(isEmptyMediaPlaceholder("C:\\input\\__beeftv_empty__.mp4"), true);
  assert.equal(isEmptyMediaPlaceholder("example.png"), false);
  assert.equal(isEmptyMediaPlaceholder("beeftv/uploaded.png"), false);
});

test("removes unfilled marked image slots and optional autogrow links", () => {
  const graph = {
    900: {
      class_type: "MiniMaxH3DirectorGroupReferenceToVideo",
      inputs: {
        prompt: "test",
        duration_sec: 8,
        ref_image_size: "match",
        "ref_images.ref_image_0": ["901", 0],
        "ref_images.ref_image_1": ["902", 0],
        "ref_images.ref_image_2": ["903", 0],
      },
    },
    901: { class_type: "LoadImage", inputs: { image: "uploaded-1.png" } },
    902: { class_type: "LoadImage", inputs: { image: "__beeftv_empty__.png" } },
    903: { class_type: "LoadImage", inputs: { image: "__beeftv_empty__" } },
  };

  const result = pruneUnusedMediaSlots(graph, imageTargets(3), { image: 1 }, directorInfo);

  assert.equal(result.ok, true);
  assert.deepEqual(result.removedNodeIds.sort(), ["902", "903"]);
  assert.equal(graph[902], undefined);
  assert.equal(graph[903], undefined);
  assert.equal(graph[900].inputs["ref_images.ref_image_0"][0], "901");
  assert.equal(Object.hasOwn(graph[900].inputs, "ref_images.ref_image_1"), false);
  assert.equal(Object.hasOwn(graph[900].inputs, "ref_images.ref_image_2"), false);
});

test("keeps ordinary default files for unfilled slots", () => {
  const graph = {
    900: {
      class_type: "MiniMaxH3DirectorGroupReferenceToVideo",
      inputs: {
        "ref_images.ref_image_0": ["901", 0],
        "ref_images.ref_image_1": ["902", 0],
      },
    },
    901: { class_type: "LoadImage", inputs: { image: "uploaded-1.png" } },
    902: { class_type: "LoadImage", inputs: { image: "intentional-default.png" } },
  };

  const result = pruneUnusedMediaSlots(graph, imageTargets(2), { image: 1 }, directorInfo);

  assert.equal(result.ok, true);
  assert.deepEqual(result.removedNodeIds, []);
  assert.equal(graph[902].inputs.image, "intentional-default.png");
  assert.ok(graph[900].inputs["ref_images.ref_image_1"]);
});

test("blocks pruning when a loader feeds a required input and does not mutate graph", () => {
  const graph = {
    10: { class_type: "ImageScale", inputs: { image: ["901", 0] } },
    901: { class_type: "LoadImage", inputs: { image: "__beeftv_empty__.png" } },
  };
  const info = {
    ImageScale: {
      input: {
        required: {
          image: ["IMAGE"],
          width: ["INT"],
          height: ["INT"],
        },
      },
    },
  };

  const result = pruneUnusedMediaSlots(graph, imageTargets(1), { image: 0 }, info);

  assert.equal(result.ok, false);
  assert.match(result.message, /必填输入 image/);
  assert.ok(graph[901]);
  assert.ok(graph[10].inputs.image);
});

test("removes paired video and video-audio autogrow fields together", () => {
  const targets = {
    media: {
      image: [],
      video: [{ nodeId: "920", widget: "video", mode: "annotated" }],
      audio: [],
    },
  };
  const graph = {
    900: {
      class_type: "MiniMaxH3DirectorGroupReferenceToVideo",
      inputs: {
        "ref_videos.ref_video_0": ["920", 0],
        "ref_video_audios.ref_video_audio_0": ["920", 2],
      },
    },
    920: { class_type: "VHS_LoadVideo", inputs: { video: "__beeftv_empty__.mp4" } },
  };

  const result = pruneUnusedMediaSlots(graph, targets, { video: 0 }, directorInfo);

  assert.equal(result.ok, true);
  assert.equal(graph[920], undefined);
  assert.equal(Object.hasOwn(graph[900].inputs, "ref_videos.ref_video_0"), false);
  assert.equal(Object.hasOwn(graph[900].inputs, "ref_video_audios.ref_video_audio_0"), false);
});
