#!/usr/bin/env node
import { codexTurn } from "./codex_turn.mjs";

try {
  process.exitCode = codexTurn(false, process.argv.slice(2));
} catch (error) {
  console.error("[new_codex_thread] " + error.message);
  process.exitCode = 2;
}
