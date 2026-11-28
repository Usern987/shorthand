import assert from "node:assert/strict";
import test from "node:test";
import {
  assertPublicUrl,
  classify,
  dailymotionId,
  loomId,
  vimeoId,
  youtubeId,
  youtubeStart,
} from "./url.ts";

test("reads youtube ids from the usual links", () => {
  assert.equal(youtubeId(new URL("https://www.youtube.com/watch?v=jNQXAC9IVRw")), "jNQXAC9IVRw");
  assert.equal(youtubeId(new URL("https://youtu.be/jNQXAC9IVRw")), "jNQXAC9IVRw");
  assert.equal(youtubeId(new URL("https://www.youtube.com/shorts/jNQXAC9IVRw")), "jNQXAC9IVRw");
  assert.equal(youtubeId(new URL("https://www.youtube.com/embed/jNQXAC9IVRw")), "jNQXAC9IVRw");
  assert.equal(youtubeId(new URL("https://www.youtube.com/live/jNQXAC9IVRw")), "jNQXAC9IVRw");
});

test("reads a start time", () => {
  assert.equal(youtubeStart(new URL("https://youtu.be/jNQXAC9IVRw?t=90")), 90);
  assert.equal(youtubeStart(new URL("https://www.youtube.com/watch?v=jNQXAC9IVRw&t=1m30s")), 90);
});

test("classifies hosts", () => {
  assert.equal(classify(new URL("https://vimeo.com/123456")), "vimeo");
  assert.equal(vimeoId(new URL("https://player.vimeo.com/video/123456")), "123456");
  assert.equal(dailymotionId(new URL("https://www.dailymotion.com/video/x8abcde")), "x8abcde");
  assert.equal(loomId(new URL("https://www.loom.com/share/abcdef123")), "abcdef123");
  assert.equal(classify(new URL("https://cdn.example.com/talk.mp3")), "direct");
  assert.equal(classify(new URL("https://example.com/story")), "page");
  assert.equal(classify(new URL("https://www.tiktok.com/@a/video/1")), "tiktok");
  assert.equal(classify(new URL("https://www.netflix.com/watch/1")), "locked");
});

test("rejects private links", () => {
  assert.throws(() => assertPublicUrl("http://127.0.0.1/a"), /can't be opened/);
  assert.throws(() => assertPublicUrl("http://192.168.0.4/a"), /can't be opened/);
  assert.throws(() => assertPublicUrl("file:///tmp/a.mp4"), /http/);
  assert.equal(assertPublicUrl("https://youtu.be/jNQXAC9IVRw").hostname, "youtu.be");
});
