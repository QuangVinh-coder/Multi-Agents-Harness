#!/usr/bin/env node
import { codexTurn } from "./codex_turn.mjs";

// Lượt tiếp tục truyền thread ID. Launcher đối chiếu với hồ sơ khi có nhánh.
try {
  process.exitCode = await codexTurn(true, process.argv.slice(2));
} catch (error) {
  console.error("[resume_codex_thread] " + error.message);
  process.exitCode = 2;
}
