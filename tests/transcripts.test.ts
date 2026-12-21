import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { learningDataDir, pluginDataDir } from "../scripts/transcripts.ts";

test("the scripts look in LearnHarness's own data folder on each system", () => {
  assert.equal(learningDataDir("win32", { APPDATA: "roaming" }, "home"), join("roaming", "LearnHarness", "data"));
  assert.equal(learningDataDir("win32", {}, "home"), join("home", "AppData", "Roaming", "LearnHarness", "data"));
  assert.equal(learningDataDir("darwin", {}, "home"), join("home", "Library", "Application Support", "LearnHarness", "data"));
  assert.equal(learningDataDir("linux", {}, "home"), join("home", ".config", "LearnHarness", "data"));
  assert.equal(learningDataDir("linux", { XDG_CONFIG_HOME: "xdg" }, "home"), join("xdg", "LearnHarness", "data"));
});

test("the plugin's data is found beside the chats, so --chats also works for a test profile", () => {
  assert.equal(pluginDataDir(join("profile", "data", "chats")), resolve("profile", "data", "plugins", "rederive-lh", "data"));
});
