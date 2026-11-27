#!/usr/bin/env node
import { codexTurn } from "./codex_turn.mjs";

try {
  process.exitCode = codexTurn(true, process.argv.slice(2));
} catch (error) {
  console.error("[resume_codex_thread] " + error.message);
  process.exitCode = 2;
}
