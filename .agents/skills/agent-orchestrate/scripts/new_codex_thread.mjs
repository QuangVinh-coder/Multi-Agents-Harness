#!/usr/bin/env node
import { codexTurn } from "./codex_turn.mjs";

// Lượt mở phiên mới chưa có thread ID cần đối chiếu.
try {
  process.exitCode = await codexTurn(false, process.argv.slice(2));
} catch (error) {
  console.error("[new_codex_thread] " + error.message);
  process.exitCode = 2;
}
