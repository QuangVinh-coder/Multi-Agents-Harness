# Plan Fix UX M3.3 â€” HoÃ n thiá»‡n 8 háº¡ng má»¥c UX thá»±c táº¿ (Chá»n thÆ° má»¥c Windows, Remote Ä‘iá»‡n thoáº¡i qua Tailscale/QR, Merge Rules/Skills khÃ´ng ghi Ä‘Ã¨, Trang Usage chung, Sá»­a `+ Add account`, KÃ©o giÃ£n cáº¡nh khung & Lá»‹ch sá»­ chat)

> **TRáº NG THÃI: ACTIVE** â€” ÄÃ£ Ä‘Æ°á»£c Owner duyá»‡t cháº¡y Äá»£t 1 (`OL-2026-11-27-A29`) theo PhÆ°Æ¡ng Ã¡n A (2 lane nhá» `<= 4` tá»‡p/lane: Lane A API/Core + Lane B UI/CDP + xuáº¥t láº¡i Windows Portable `FINAL_RELEASE`); Äá»£t 2 & Äá»£t 3 láº­p thÃ nh plan riÃªng `docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md` â€” cáº­p nháº­t 2026-11-27

## Context

Tá»« quÃ¡ trÃ¬nh cháº¡y thá»­ thá»±c táº¿ báº£n Windows Portable M3.3 (`OL-2026-11-27-A23` kÃ¨m 3 áº£nh chá»¥p mÃ n hÃ¬nh) vÃ  trao Ä‘á»•i lÃ m rÃµ (`OL-2026-11-27-A25`, `A26`), cÃ³ **8 háº¡ng má»¥c UX thá»±c chiáº¿n** cáº§n hoÃ n thiá»‡n Ä‘á»ƒ Agent Harness v3 dÃ¹ng mÆ°á»£t háº±ng ngÃ y trÃªn cáº£ PC láº«n Ä‘iá»‡n thoáº¡i:

1. **`+ Open Project` má»Ÿ há»™p thoáº¡i chá»n thÆ° má»¥c Windows:** ThÃªm nÃºt **`Chá»n thÆ° má»¥c trÃªn Windows...`** (`FolderBrowserDialog`) Ä‘iá»n sáºµn Ä‘Æ°á»ng dáº«n (váº«n giá»¯ dÃ¡n tay).
2. **Remote Ä‘iá»‡n thoáº¡i Ä‘Æ¡n giáº£n & tiá»‡n nháº¥t (0 cáº§n build app Android):**
   - **CÃ¡ch chÃ­nh khuyÃªn dÃ¹ng:** Má»Ÿ tháº³ng Web App cá»§a Harness trÃªn **Chrome Ä‘iá»‡n thoáº¡i** qua **Tailscale** (máº¡ng riÃªng tÆ° mÃ£ hÃ³a miá»…n phÃ­, IP cá»‘ Ä‘á»‹nh dÃ¹ng cáº£ Wi-Fi/4G, báº¥m *"ThÃªm vÃ o mÃ n hÃ¬nh chÃ­nh"* thÃ nh icon app PWA, khÃ´ng pháº£i build hay cÃ i láº¡i APK khi nÃ¢ng cáº¥p Harness).
   - TrÃªn panel **`Automation & Remote`**: thÃªm cÃ´ng táº¯c **Báº­t / Táº¯t Remote Access (Tailscale / LAN)** (máº·c Ä‘á»‹nh **Táº®T** â€” khÃ³a cá»©ng `127.0.0.1`; khi báº­t chá»‰ cháº¥p nháº­n host cá»¥c bá»™/Tailscale/LAN vÃ  váº«n báº¯t buá»™c Ä‘Äƒng nháº­p `owner_local_secret.key`), hiá»‡n sáºµn **URL truy cáº­p + mÃ£ QR (SVG ná»™i sinh `0 node_modules`)** Ä‘á»ƒ giÆ¡ Ä‘iá»‡n thoáº¡i quÃ©t 1 cháº¡m, nÃºt báº­t/táº¯t **`SmartKeepAwake`**, tÃ¹y chá»n phá»¥ **`agy remote-control start --session` / `stop`**, vÃ  nÃºt **`ðŸŽ™ NÃ³i tiáº¿ng Viá»‡t`** (`SpeechRecognition` `vi-VN`) cho Voice-to-Ticket.
3. **Sá»­a khÃ³a má» `+ Add account` + tá»± táº¡o `authDir`:** TÃ¡ch Account Pool dÃ¹ng `policy.projectId` toÃ n cá»¥c â†’ **`+ Add account` luÃ´n má»Ÿ** ká»ƒ cáº£ khi má»Ÿ `Do an 3` hay dá»± Ã¡n khÃ¡c tá»« báº£n Portable; tá»± táº¡o `<dataDir>/profiles/<provider>-<profileId>` khi Ä‘á»ƒ trá»‘ng `authDir` (kÃ¨m nÃºt Browse náº¿u muá»‘n trá» thÆ° má»¥c cÃ³ sáºµn).
4. **Trang tá»•ng quan `Accounts & Usage` chung cho má»i tÃ i khoáº£n:** ThÃªm má»¥c **`Accounts & Usage`** ngay trÃªn thanh Ä‘iá»u hÆ°á»›ng Sidebar má»Ÿ báº£ng tá»•ng quan gom toÃ n bá»™ tÃ i khoáº£n phÃ¢n rÃµ theo tá»«ng Agent (**OpenAI Codex CLI** â€” tá»«ng workspace `BUSINESS`/`PERSONAL`, **Google Antigravity (Gemini 4)** `5h`/`7d`, **Anthropic Claude Code**, vÃ  cÃ¡c profile ngÆ°á»i dÃ¹ng tá»± thÃªm) vá»›i thanh **`5h`/`7d`**, **giá» reset**, tráº¡ng thÃ¡i, bá»™ chá»n **`âš¡ Fast 1.5x`**, nÃºt **`+ Add account`** vÃ  nÃºt **LÃ m má»›i táº¥t cáº£**.
5. **Merge song song (KHÃ”NG ghi Ä‘Ã¨) giá»¯a `Harness Global Core` vÃ  `Project-Local` (`OL-2026-11-27-A26`):**
   - Khi má»Ÿ dá»± Ã¡n hoÃ n toÃ n má»›i (chÆ°a cÃ³ `.agents/`), Harness tá»± náº¡p bá»™ **Harness Global Core** (cÃ¡c luáº­t/ká»¹ nÄƒng Ä‘iá»u phá»‘i Ä‘a-agent & báº£o máº­t ná»n khÃ´ng phá»¥ thuá»™c Unity + skills global `~/.agents/skills/*`), **KHÃ”NG trá»™n luáº­t riÃªng cá»§a game Unity `Do an 3`** vÃ o dá»± Ã¡n khÃ¡c.
   - Khi má»Ÿ dá»± Ã¡n Ä‘Ã£ cÃ³ `.agents/rules/**`, `.agents/skills/**`, `AGENTS.md`, `CLAUDE.md` riÃªng: **MERGE Cáº¢ HAI Lá»šP TRONG Bá»˜ NHá»š NGá»® Cáº¢NH â€” TUYá»†T Äá»I KHÃ”NG GHI ÄÃˆ HAY XÃ“A LUáº¬T Cá»¦A Dá»° ÃN** vÃ  khÃ´ng sá»­a file nÃ o trong repo dá»± Ã¡n!
   - Náº¿u trÃ¹ng tÃªn tá»‡p/skill giá»¯a Global Core vÃ  Project-Local: **giá»¯ nguyÃªn cáº£ 2 nguá»“n** (`core/<tÃªn>` vÃ  `project/<tÃªn>`), gáº¯n nhÃ£n **`TrÃ¹ng tÃªn Â· ÄÃ£ gá»™p cáº£ 2`** trong panel `Rules & Skills` (luáº­t nghiá»‡p vá»¥ dá»± Ã¡n khÃ´ng bá»‹ máº¥t; khi cÃ³ xung Ä‘á»™t ná»™i dung rÃµ rÃ ng thÃ¬ hiá»ƒn thá»‹ cáº£nh bÃ¡o Ä‘á»ƒ Owner biáº¿t), kÃ¨m cÃ´ng táº¯c báº­t/táº¯t káº¿ thá»«a Global Core cho tá»«ng dá»± Ã¡n.
6. **Sá»­a tay kÃ©o giÃ£n khung chat lÃªn Ä‘Ãºng cáº¡nh viá»n trÃªn `.composer`:** Äáº·t `resize: none` cho `<textarea>` (bá» hoÃ n toÃ n dáº¥u `â‹°` lÆ¡ lá»­ng gÃ³c pháº£i trong khung chat), báº­t **auto-grow** khi gÃµ, vÃ  thÃªm thanh kÃ©o **`.composer-resizer`** (`cursor: ns-resize`) sÃ¡t mÃ©p viá»n trÃªn cá»§a khung `.composer`.
7. **Khu vá»±c `Lá»‹ch sá»­ Ä‘oáº¡n chat` tÃ¡ch riÃªng, rÃµ rÃ ng trÃªn Sidebar trÃ¡i:** Hiá»ƒn thá»‹ ngay dÆ°á»›i `+ New Session`, liá»‡t kÃª cÃ¡c Ä‘oáº¡n chat cá»§a dá»± Ã¡n Ä‘ang chá»n kÃ¨m tiÃªu Ä‘á», tráº¡ng thÃ¡i, thá»i gian, báº¥m 1 cháº¡m má»Ÿ láº¡i Ä‘Ãºng máº¡ch há»™i thoáº¡i.
8. **ÄÃ³ng gÃ³i láº¡i báº£n Windows Portable `FINAL_RELEASE` má»›i** vÃ  xÃ¡c minh 100% kiá»ƒm thá»­ sá»‘ng (gá»“m `Ca 20b` CDP má»Ÿ rá»™ng + toÃ n bá»™ há»“i quy M2/M3.1/M3.2/M3.3).

---

### Files read in full (C80)
- `Tools/AgentHarness/src/public/app.js` (1161 dÃ²ng), `Tools/AgentHarness/src/public/styles.css` (305 dÃ²ng), `Tools/AgentHarness/src/public/index.html` (25 dÃ²ng)
- `Tools/AgentHarness/src/server.mjs` (513 dÃ²ng), `Tools/AgentHarness/src/core/harness_engine.mjs` (`scanProjectRulesAndSkillsSync:373-405`, `getRemoteControlStatus:1942-2024`, `getUsageSnapshot:2172-2225`, `createOrchestration:2360-2748`), `Tools/AgentHarness/src/core/usage_probes.mjs` (343 dÃ²ng)
- `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` (745 dÃ²ng)

### Evidence basis
| Kind | File / Command read | What it says | Step | Supports/contradicts |
|---|---|---|---|---|
| code | `Tools/AgentHarness/src/core/harness_engine.mjs:373-405` | `scanProjectRulesAndSkillsSync()` hiá»‡n chá»‰ Ä‘á»c `<projectPath>/.agents/rules` & `.agents/skills` (dá»± Ã¡n má»›i = `0 Rules Â· 0 Skills`) | Háº¡ng má»¥c #5 | Supports |
| image + code | áº¢nh UAT #2 + `app.js:752-765,933-945` | `projectId !== policy.projectId` khÃ³a má» `+ Add account` sau khi má»Ÿ dá»± Ã¡n khÃ¡c; chá»‰ hiá»‡n há»™p nhá» `"Quota cá»¥c bá»™"`, chÆ°a cÃ³ trang tá»•ng quan Usage theo Agent | Háº¡ng má»¥c #3, #4 | Supports |
| image + code | áº¢nh UAT #1 + `app.js:1016-1065` + `agy remote-control start --help` | Panel chá»‰ Ä‘á»c `NOT_REGISTERED`/`Standby`; chÆ°a cÃ³ cÃ´ng táº¯c Remote Web/Tailscale + QR, nÃºt báº­t `agy remote-control start --session` hay micro tiáº¿ng Viá»‡t | Háº¡ng má»¥c #2 | Supports |
| code | `Tools/AgentHarness/src/public/app.js:989-999` | `drawOpenProject` chÆ°a cÃ³ nÃºt má»Ÿ há»™p thoáº¡i chá»n thÆ° má»¥c Windows | Háº¡ng má»¥c #1 | Supports |
| image + code | áº¢nh UAT #3 + `styles.css:38,237` + `app.js:488-507` | `textarea { resize: vertical }` táº¡o dáº¥u `â‹°` giá»¯a khung; lá»‹ch sá»­ chat bá»‹ lá»“ng áº©n trong `ul.project-list` | Háº¡ng má»¥c #6, #7 | Supports |

### Owner questions
- KhÃ´ng cÃ²n cÃ¢u há»i má»Ÿ nÃ o sau `OL-2026-11-27-A26`. Chá»‰ chá» Owner duyá»‡t Plan nÃ y Ä‘á»ƒ triá»ƒn khai 2 lane gá»n vÃ  xuáº¥t láº¡i báº£n Windows Portable má»›i.

---

### Gate 1 â€” Context & Milestone boundary
- **Cá»¡ task:** **Vá»ªA** â€” chia thÃ nh **2 Lane tuáº§n tá»± nhá» gá»n** (má»—i lane `<= 4` tá»‡p, tá»‘i Ä‘a `1` tá»‡p má»›i `<= 6` theo tráº§n `OL-2026-11-27-A19`, `Threat Tier: TIER_A` + `TIER_C` cho ranh giá»›i Remote Host/Auth):
  - **Lane A (`lane1-harness-m3-3-ux-api`, `2` tá»‡p má»›i + `2` tá»‡p sá»­a):**
    1. *(Má»›i)* `Tools/AgentHarness/src/core/harness_ux_helpers.mjs` â€” gom 3 tiá»‡n Ã­ch thuáº§n Node 24 (`0 node_modules`):
       - **Global Harness Core + Project-Local Non-Destructive Merger:** Ä‘Ã³ng gÃ³i danh sÃ¡ch tÃ i liá»‡u lÃµi Ä‘iá»u phá»‘i trung láº­p (khÃ´ng dÃ­nh Unity/Do an 3) + Ä‘á»c `~/.agents/skills/*/SKILL.md` (chá»‰ Ä‘á»c) vÃ  merge khÃ´ng ghi Ä‘Ã¨ vá»›i Project-Local (`mergedRules`, `mergedSkills`, `overlapWarnings`, `inheritGlobalCore: true`).
       - **Native SVG QR Generator (Byte-mode QR v1â€“v4 thuáº§n JS):** táº¡o SVG QR sáº¡ch cho URL Tailscale/LAN (`0 node_modules`, dÃ¹ng `<svg>` + `<path>` an toÃ n, khÃ´ng dÃ¹ng `innerHTML`).
       - **Tailscale / LAN Network Address Inspector:** Ä‘á»c `os.networkInterfaces()` tÃ¬m Ä‘á»‹a chá»‰ Tailscale (`100.64.0.0/10`) vÃ  LAN ná»™i bá»™ (`192.168.x.x` / `10.x.x.x`) + kiá»ƒm tra host an toÃ n (cháº·n host cÃ´ng cá»™ng láº¡ khi khÃ´ng náº±m trong allowlist).
    2. *(Sá»­a)* `Tools/AgentHarness/src/core/harness_engine.mjs` â€” ná»‘i:
       - `discoverLocalCliAccounts(token)` Ä‘á»c sá»‘ng Codex (`probeCodexAppServerLive`), Antigravity (`probeAgyUsageLive` cache `>= 60s`), Claude CLI vÃ  gom cÃ¹ng `account_profiles`.
       - `getMergedRulesAndSkills(projectPath, { inheritGlobalCore })` giá»¯ nguyÃªn cÃ¡c trÆ°á»ng cÅ© (`rulesCount`, `skillsCount`, `rules`, `skills`, `systemInstructionBrief`) cho `Ca 10` M2 GUARD vÃ  bá»• sung trÆ°á»ng additive (`globalCore`, `projectLocal`, `merged`, `overlapNames`).
       - `controlRemoteDaemon(token, { action, instanceName })` (`agy.exe remote-control start --session --name ...` / `stop`, `shell: false`) & `controlKeepAwake(token, { action })`.
    3. *(Sá»­a)* `Tools/AgentHarness/src/server.mjs` â€” thÃªm cÃ¡c route (táº¥t cáº£ yÃªu cáº§u Bearer Owner):
       - `POST /api/system/pick-folder` (Windows `FolderBrowserDialog` qua `powershell.exe -NoProfile -STA`, script tÄ©nh khÃ´ng ná»™i suy input, cÃ³ hook mock `system.pickFolder` cho test).
       - `GET /api/accounts/discovered` (tráº£ danh sÃ¡ch tÃ i khoáº£n theo tá»«ng Agent kÃ¨m `5h`/`7d` tháº­t).
       - `POST /api/account-profiles`: há»— trá»£ tá»± táº¡o `<dataDir>/profiles/<provider>-<profileId>` an toÃ n khi `authDir` Ä‘á»ƒ trá»‘ng hoáº·c `autoCreateAuthDir: true` (giá»¯ nguyÃªn tÆ°Æ¡ng thÃ­ch ngÆ°á»£c `Ca 19` & `Ca 20b.5`!).
       - `POST /api/remote/control`, `POST /api/remote/keep-awake`, `GET/POST /api/remote/web-access` (cÃ´ng táº¯c báº­t/táº¯t Remote Web Access qua Tailscale/LAN + tráº£ URL + QR SVG; **máº·c Ä‘á»‹nh Táº®T** Ä‘á»ƒ giá»¯ nguyÃªn 100% `Ca 1` M2 GUARD `LOCAL_HOST_REQUIRED` `403`!).
    4. *(Má»›i)* `Tools/AgentHarness/test/test-m3-3-ux-api.mjs` â€” unit/integration test `RED -> GREEN` cho: merge khÃ´ng ghi Ä‘Ã¨ (gá»“m ca trÃ¹ng tÃªn giá»¯ cáº£ 2 báº£n & khÃ´ng chá»©a luáº­t Unity á»Ÿ dá»± Ã¡n má»›i), `discoverLocalCliAccounts`, tá»± táº¡o `authDir`, `pick-folder` mock/cancel, cÃ´ng táº¯c Remote Web Access (táº¯t = cháº·n `403`, báº­t = chá»‰ cho IPv4 Tailscale/LAN há»£p lá»‡ + váº«n báº¯t buá»™c Bearer), vÃ  QR SVG.
  - **Lane B (`lane2-harness-m3-3-ux-ui`, `0` tá»‡p má»›i + `4` tá»‡p sá»­a):**
    1. *(Sá»­a)* `Tools/AgentHarness/src/public/index.html` â€” giá»¯ `<div id="app">`, thÃªm meta PWA cÆ¡ báº£n (`apple-mobile-web-app-capable`, `theme-color`) Ä‘á»ƒ *"ThÃªm vÃ o mÃ n hÃ¬nh chÃ­nh"* trÃªn Android/iOS gá»n Ä‘áº¹p.
    2. *(Sá»­a)* `Tools/AgentHarness/src/public/styles.css` â€” `resize: none` cho `.composer textarea`, thanh kÃ©o `.composer-resizer` sÃ¡t cáº¡nh trÃªn `.composer`, layout gá»n cho má»¥c `Lá»‹ch sá»­ Ä‘oáº¡n chat`, báº£ng `Accounts & Usage` toÃ n mÃ n hÃ¬nh, khá»‘i `Rules & Skills` 2 nhÃ³m (Global Core + Project-Local + nhÃ£n trÃ¹ng tÃªn Ä‘Ã£ gá»™p), vÃ  khá»‘i QR Remote Ä‘iá»‡n thoáº¡i.
    3. *(Sá»­a)* `Tools/AgentHarness/src/public/app.js` â€” triá»ƒn khai Ä‘á»§ toÃ n bá»™ giao diá»‡n cho 7 háº¡ng má»¥c UX (váº«n giá»¯ 100% `buildWorkspaceViewModel`, `buildUiActionPayload`, Negative DOM `EC-M3-07`, `0` `innerHTML` cho dá»¯ liá»‡u Ä‘á»™ng).
    4. *(Sá»­a)* `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` â€” má»Ÿ rá»™ng `Ca 20b.6` kiá»ƒm DOM tháº­t trÃªn Edge/Chrome Headless CDP cho Ä‘á»§ cáº£ 7 Ä‘iá»ƒm UX (Browse thÆ° má»¥c Windows mock, Remote Access + QR + nÃºt báº­t `agy remote-control` + micro, trang `Accounts & Usage` chung + `+ Add account` sÃ¡ng sau khi má»Ÿ dá»± Ã¡n thá»© 2 + tá»± táº¡o `authDir`, Rules & Skills hiá»ƒn thá»‹ cáº£ Global Core láº«n Project-Local Ä‘Ã£ merge, `resize: none` + kÃ©o `.composer-resizer`, vÃ  má»¥c `Lá»‹ch sá»­ Ä‘oáº¡n chat`).
  - **TUYá»†T Äá»I KHÃ”NG CHáº M:** `Assets/**`, `Packages/**`, `ProjectSettings/**`, `AGENTS.md`, `.agents/rules/**`, `unity-2d-project-guardian`, `harness_db.mjs` (giá»¯ `user_version = 24`), `package_windows.mjs`, `clean_room_smoke_test.mjs`, `test-harness-e2e.mjs`.

---

### Current-code evidence
| file:line | Symbol / caller | Current behaviour | Target UX M3.3 |
|---|---|---|---|
| `Tools/AgentHarness/src/core/harness_engine.mjs:373-405` | `scanProjectRulesAndSkillsSync` | Chá»‰ quÃ©t `.agents/` trong dá»± Ã¡n Ä‘ang má»Ÿ (dá»± Ã¡n má»›i = `0/0`) | Giá»¯ nguyÃªn trÆ°á»ng cÅ© + bá»• sung lá»›p merge khÃ´ng ghi Ä‘Ã¨ `Global Core + Project-Local` (giá»¯ cáº£ 2 náº¿u trÃ¹ng tÃªn, khÃ´ng sá»­a file dá»± Ã¡n) |
| `Tools/AgentHarness/src/public/app.js:452-458,752-765,933-945` | `sidebar`, `connectProject`, `drawAccounts` | Chá»‰ cÃ³ há»™p nhá» `Account & Quota`; khÃ³a `+ Add account` khi Ä‘á»•i dá»± Ã¡n; khÃ´ng cÃ³ trang Usage chung | ThÃªm má»¥c `Accounts & Usage` dashboard Ä‘áº§y Ä‘á»§ theo tá»«ng Agent (`Codex`/`Antigravity`/`Claude`); tÃ¡ch Account Pool theo `policy.projectId` + tá»± táº¡o `authDir` |
| `Tools/AgentHarness/src/public/app.js:989-999` | `drawOpenProject` | Chá»‰ cÃ³ Ã´ nháº­p text dÃ¡n tay | ThÃªm nÃºt `Chá»n thÆ° má»¥c trÃªn Windows...` (`POST /api/system/pick-folder`) |
| `Tools/AgentHarness/src/public/app.js:1016-1065` | `drawRemote` | Chá»‰ hiá»‡n `NOT_REGISTERED` / `Standby` | ThÃªm cÃ´ng táº¯c Remote Web (Tailscale/LAN) + URL + mÃ£ QR SVG quÃ©t 1 cháº¡m, nÃºt báº­t/táº¯t `SmartKeepAwake`, nÃºt `agy remote-control`, nÃºt micro `ðŸŽ™ NÃ³i tiáº¿ng Viá»‡t` |
| `Tools/AgentHarness/src/public/styles.css:38,237` | `textarea` | `resize: vertical` lÃ m dáº¥u `â‹°` lÆ¡ lá»­ng giá»¯a khung | `resize: none` + auto-grow + thanh kÃ©o `.composer-resizer` ngay mÃ©p viá»n trÃªn `.composer` |
| `Tools/AgentHarness/src/public/app.js:488-507` | `drawProjects` | NhÃ©t thread con áº©n bÃªn dÆ°á»›i dá»± Ã¡n | TÃ¡ch má»¥c riÃªng `Lá»‹ch sá»­ Ä‘oáº¡n chat` ná»•i báº­t trÃªn Sidebar trÃ¡i |

### Reachability & UCC fit
- 100% Node.js 24 ESM + HTML/CSS/SVG/DOM thuáº§n (`0` `node_modules` ngoÃ i), khÃ´ng Ä‘á»•i SQLite schema `user_version = 24`, báº£o toÃ n tuyá»‡t Ä‘á»‘i `16/16` M2 GUARD (`Ca 1` host guard, `Ca 6` view model, `Ca 10` rules/skills), `30/30` M3.2, `17/17` M3.3 Stacks vÃ  `100%` Clean-Room Smoke Test.

### Edge cases
| Case | Input / State | Rule | Expected |
|---|---|---|---|
| `EC-UX-01` | Má»Ÿ dá»± Ã¡n má»›i hoÃ n toÃ n (chÆ°a cÃ³ `.agents/`) | `getMergedRulesAndSkills` báº­t `inheritGlobalCore: true` | Náº¡p bá»™ Harness Core Ä‘iá»u phá»‘i chung (`>0` rules/skills), **0 luáº­t Unity/Do an 3 bá»‹ rÃ² vÃ o**, `0` file ghi vÃ o repo dá»± Ã¡n |
| `EC-UX-02` | Má»Ÿ dá»± Ã¡n cÃ³ file `.agents/rules/secure-coding.md` trÃ¹ng tÃªn vá»›i Harness Core | Non-Destructive Merge (`OL-2026-11-27-A26`) | **Giá»¯ nguyÃªn Cáº¢ HAI** (`core/secure-coding.md` vÃ  `project/secure-coding.md`), gáº¯n nhÃ£n `TrÃ¹ng tÃªn Â· ÄÃ£ gá»™p cáº£ 2`, khÃ´ng xÃ³a hay ghi Ä‘Ã¨ luáº­t dá»± Ã¡n |
| `EC-UX-03` | Má»Ÿ báº£n Portable, má»Ÿ thÃªm dá»± Ã¡n `Do an 3`, báº¥m `+ Add account` Ä‘á»ƒ trá»‘ng `authDir` | Account Pool neo theo `policy.projectId` + auto-create `<dataDir>/profiles/<provider>-<profileId>` | NÃºt `+ Add account` luÃ´n sÃ¡ng, Ä‘Äƒng kÃ½ thÃ nh cÃ´ng `201` mÃ  khÃ´ng cáº§n gÃµ tay `authDir` |
| `EC-UX-04` | ChÆ°a báº­t Remote Access mÃ  cÃ³ request `Host: 100.64.1.2:4790` hoáº·c `evil.com` | Máº·c Ä‘á»‹nh khÃ³a `127.0.0.1` (`Ca 1` M2 GUARD) | Tráº£ `403 LOCAL_HOST_REQUIRED`; chá»‰ khi Owner báº­t Remote Access má»›i má»Ÿ thÃªm IP Tailscale `100.64.0.0/10` / LAN ná»™i bá»™ (luÃ´n cháº·n domain cÃ´ng cá»™ng láº¡ & luÃ´n yÃªu cáº§u Bearer token) |
| `EC-UX-05` | Báº¥m `Chá»n thÆ° má»¥c trÃªn Windows...` rá»“i báº¥m Cancel | `POST /api/system/pick-folder` tráº£ `{ cancelled: true, path: null }` | KhÃ´ng bÃ¡o lá»—i Ä‘á»; giá»¯ nguyÃªn giÃ¡ trá»‹ Ã´ nháº­p |
| `EC-UX-06` | KÃ©o `.composer-resizer` quÃ¡ giá»›i háº¡n hoáº·c gÃµ nhiá»u dÃ²ng | Káº¹p chiá»u cao `[56px, 55vh]` + `textarea { resize: none }` | KhÃ´ng cÃ²n dáº¥u `â‹°` trong khung; khung khÃ´ng vá»¡ bá»‘ cá»¥c desktop/mobile |

### Tests that must change
- **GUARD:** `test-m3-3-stacks.mjs` (`17/17`), `test-m3-2-orchestration.mjs` (`30/30`), `test-harness-e2e.mjs` (`16/16`), `clean_room_smoke_test.mjs` (`100%`).
- **NEW (`RED -> GREEN`):**
  - `Tools/AgentHarness/test/test-m3-3-ux-api.mjs` (Lane A): kiá»ƒm merge khÃ´ng ghi Ä‘Ã¨ (dá»± Ã¡n má»›i + trÃ¹ng tÃªn giá»¯ cáº£ 2 + 0 file ghi vÃ o repo), `discoverLocalCliAccounts`, tá»± táº¡o `authDir`, `pick-folder` mock/cancel, Remote Access toggle + host allowlist + QR SVG.
  - `Ca 20b.6` trong `Tools/AgentHarness/test/test-m3-3-ui-cdp.mjs` (Lane B): kiá»ƒm DOM tháº­t trÃªn Edge/Chrome Headless CDP Ä‘á»§ 7 háº¡ng má»¥c UX (Browse thÆ° má»¥c, Remote Tailscale/QR + `agy remote-control` + micro, trang `Accounts & Usage` chung + `+ Add account` sÃ¡ng sau khi má»Ÿ dá»± Ã¡n 2, `Rules & Skills` hiá»ƒn thá»‹ cáº£ Global Core + Project-Local Ä‘Ã£ merge, `resize: none` + kÃ©o `.composer-resizer`, vÃ  má»¥c `Lá»‹ch sá»­ Ä‘oáº¡n chat`).

### Gate 7 â€” Independent Plan Scan
- Káº¿ thá»«a trá»±c tiáº¿p káº¿t quáº£ rÃ  soÃ¡t Ä‘á»™c láº­p cá»§a LÃ¡t M3.3 táº¡i `docs/research/2026-11-26-plan-for-harness/research-03-m3-3.md` (`Gemini 4 Neon High`, `read_only_verified: true`) vÃ  Ä‘Ã£ Ä‘á»‘i chiáº¿u trá»±c tiáº¿p mÃ£ nguá»“n tháº­t (`C80`) cho 4 rá»§i ro bá»• sung cá»§a gÃ³i Plan Fix UX trÆ°á»›c khi viáº¿t code:
  1. **An toÃ n máº¡ng Remote (`TIER_C`):** Máº·c Ä‘á»‹nh server chá»‰ nghe `127.0.0.1` vÃ  cháº·n má»i `Host` ngoÃ i loopback (`Ca 1` M2 GUARD). Khi Owner chá»§ Ä‘á»™ng báº¥m **Báº­t Remote Access**, chá»‰ cho phÃ©p `Host` lÃ  loopback, IPv4 dáº£i Tailscale (`100.64.0.0/10`) hoáº·c LAN ná»™i bá»™ (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) vÃ  **báº¯t buá»™c xÃ¡c thá»±c Bearer token** (chá»‘ng DNS rebinding & truy cáº­p trÃ¡i phÃ©p).
  2. **An toÃ n `pick-folder` (`IDE-07`):** Script PowerShell cá»‘ Ä‘á»‹nh 100%, khÃ´ng ná»™i suy báº¥t ká»³ input nÃ o, chá»‰ cháº¡y khi ngÆ°á»i dÃ¹ng báº¥m nÃºt trÃªn UI, cÃ³ mock Ä‘á»ƒ test tá»± Ä‘á»™ng khÃ´ng bao giá» má»Ÿ cá»­a sá»• tháº­t.
  3. **Merge khÃ´ng ghi Ä‘Ã¨ (`OL-2026-11-27-A26`):** Bá»™ merge hoÃ n toÃ n chá»‰ Ä‘á»c (read-only), khÃ´ng ghi 1 byte nÃ o sang thÆ° má»¥c dá»± Ã¡n, giá»¯ nguyÃªn cÃ¡c trÆ°á»ng M2 (`rulesCount`, `skillsCount`) Ä‘á»ƒ `Ca 10` khÃ´ng bao giá» vá»¡.
  4. **Chá»‘ng láº·p (`OL-2026-11-27-A19`/`A21`):** TÃ¡ch 2 lane cá»±c gá»n (`Lane A` 4 file, `Lane B` 4 file), khÃ³a CTO sau `QA_PASS`, tá»± phÃ¢n xá»­ táº¡i `Escalation Cap = 2`.

---

## CÃ¡c phÆ°Æ¡ng Ã¡n Ä‘á» xuáº¥t (Cá»¡ Vá»ªA â€” 2 phÆ°Æ¡ng Ã¡n tháº­t)
1. **PhÆ°Æ¡ng Ã¡n A (KhuyÃªn dÃ¹ng â€” 2 Lane gá»n hoÃ n thiá»‡n Ä‘á»§ 8 háº¡ng má»¥c UX + Remote Tailscale/QR PWA + Merge Rules/Skills khÃ´ng ghi Ä‘Ã¨ + Trang Usage chung):** ÄÃ¡p á»©ng trá»n váº¹n 100% pháº£n há»“i UAT & 3 cÃ¢u há»i cá»§a Owner, `0` APK cáº§n build, `0 node_modules`, xuáº¥t láº¡i Windows Portable `FINAL_RELEASE`.
2. **PhÆ°Æ¡ng Ã¡n B (Chá»‰ vÃ¡ 5 Ä‘iá»ƒm UAT ban Ä‘áº§u, bá» qua Global Core Merge & trang Usage chung):** Bá» sÃ³t viá»‡c dÃ¹ng Harness cho dá»± Ã¡n má»›i vÃ  thiáº¿u trang xem Usage tá»•ng quan.

## Pháº£n biá»‡n 5 giai Ä‘oáº¡n (CE-03)
1. **BiÃªn dá»‹ch & phá»¥ thuá»™c:** 100% Node.js 24 ESM + HTML/CSS/SVG thuáº§n (`0` `node_modules`).
2. **Dá»¯ liá»‡u serialize & wiring:** KhÃ´ng Ä‘á»•i SQLite `user_version = 24`; `authDir` tá»± táº¡o an toÃ n trong `<dataDir>/profiles/`; má»i trÆ°á»ng má»›i trÃªn `/api/project/rules-and-skills` Ä‘á»u additive.
3. **Runtime:** Cache usage `>= 60s` trÃ¡nh spam CLI; QR SVG sinh tá»©c thá»i `< 2ms`; táº¯t Remote Access Ä‘Ã³ng ngay listener má»Ÿ rá»™ng vá» `127.0.0.1`.
4. **Authority & Báº£o máº­t:** Má»i endpoint má»›i yÃªu cáº§u Bearer Owner; host allowlist cháº·t khi báº­t Remote; `shell: false` cho má»i `spawn`; chá»‘ng XSS `textContent` (QR dá»±ng báº±ng `document.createElementNS` SVG thuáº§n, `0 innerHTML`).
5. **Báº£o trÃ¬ & má»Ÿ rá»™ng:** Chia 2 lane tÃ¡ch biá»‡t (`Lane A` API/core, `Lane B` UI/CDP), khÃ´ng cháº¡m `Assets/**`.

## TiÃªu chÃ­ nghiá»‡m thu Ä‘o Ä‘Æ°á»£c (`CE-09`)
| AC | Lane | HÃ nh vi | Äo báº±ng | NgÆ°á»¡ng Ä‘áº¡t | CÃ¡ch kiá»ƒm | Báº±ng chá»©ng |
|---|---|---|---|---|---|---|
| `AC-UX-01` | A+B | `+ Open Project` cÃ³ nÃºt chá»n thÆ° má»¥c Windows (`pick-folder`) + xá»­ lÃ½ Cancel sáº¡ch | `test-m3-3-ux-api.mjs` + `Ca 20b.6` | `100% PASS` | Node test + CDP | Test log |
| `AC-UX-02` | A+B | `Automation & Remote` cÃ³ cÃ´ng táº¯c Remote Web (Tailscale/LAN) + URL + QR SVG + hÆ°á»›ng dáº«n PWA, nÃºt `SmartKeepAwake`, nÃºt `agy remote-control`, nÃºt `ðŸŽ™ NÃ³i tiáº¿ng Viá»‡t` | `test-m3-3-ux-api.mjs` + `Ca 20b.6` | Máº·c Ä‘á»‹nh khÃ³a `127.0.0.1`; báº­t lÃªn hiá»‡n QR + allowlist cháº·t | Node test + CDP | Test log |
| `AC-UX-03` | A+B | `+ Add account` luÃ´n sÃ¡ng ká»ƒ cáº£ khi má»Ÿ dá»± Ã¡n khÃ¡c + tá»± táº¡o `authDir` khi Ä‘á»ƒ trá»‘ng | `Ca 20b.3` + `Ca 20b.5` + `Ca 20b.6` | `disabled === false` sau khi má»Ÿ dá»± Ã¡n 2; Ä‘Äƒng kÃ½ `201` khÃ´ng cáº§n gÃµ `authDir` | CDP | Test log |
| `AC-UX-04` | A+B | Trang tá»•ng quan **`Accounts & Usage`** hiá»ƒn thá»‹ Ä‘áº§y Ä‘á»§ tÃ i khoáº£n theo tá»«ng Agent (`Codex`, `Antigravity`, `Claude`) kÃ¨m `5h`/`7d`, giá» reset, `âš¡ Fast 1.5x` | `test-m3-3-ux-api.mjs` + `Ca 20b.6` | Hiá»‡n Ä‘á»§ badge Agent + thanh `5h`/`7d` + nÃºt LÃ m má»›i táº¥t cáº£ | Node test + CDP | Test log |
| `AC-UX-05` | A+B | Merge **khÃ´ng ghi Ä‘Ã¨** `Global Harness Core + Project-Local` (dá»± Ã¡n má»›i cÃ³ Core, khÃ´ng rÃ² luáº­t Unity; trÃ¹ng tÃªn giá»¯ cáº£ 2 báº£n; `0` file ghi vÃ o repo) | `test-m3-3-ux-api.mjs` + `Ca 20b.6` | `0` ghi Ä‘Ã¨; dá»± Ã¡n má»›i `core > 0`, `unity = 0`; trÃ¹ng tÃªn giá»¯ cáº£ 2 | Node test + CDP | Test log |
| `AC-UX-06` | B | Bá» dáº¥u `â‹°` lÆ¡ lá»­ng (`resize: none`), kÃ©o giÃ£n tá»« cáº¡nh trÃªn `.composer-resizer` + auto-grow | `Ca 20b.6` | `resize === 'none'` + kÃ©o resizer Ä‘á»•i chiá»u cao trong `[56px, 55vh]` | CDP | Test log |
| `AC-UX-07` | B | Má»¥c `Lá»‹ch sá»­ Ä‘oáº¡n chat` riÃªng biá»‡t trÃªn Sidebar trÃ¡i hiá»ƒn thá»‹ & má»Ÿ láº¡i Ä‘Ãºng Ä‘oáº¡n chat | `Ca 20b.6` | Hiá»‡n Ä‘Ãºng danh sÃ¡ch theo dá»± Ã¡n vÃ  khÃ´i phá»¥c há»™i thoáº¡i | CDP | Test log |
| `AC-UX-08` | A+B | Báº£o toÃ n há»“i quy 100% + xuáº¥t láº¡i Windows Portable `FINAL_RELEASE` | Full suites + Clean-Room | `17/17` Stacks + `30/30` M3.2 + `16/16` M2 GUARD + `100%` Clean-Room | `node --test` + smoke | Smoke JSON |

## Recommended model/effort per milestone (Delegation Briefs â€” `CPG-02` / `model-policy.json`)

| Lane / Slot | Vai trÃ² | Provider / Model / Effort | Fast 1.5x | `maxTurns` | Pháº¡m vi |
| --- | --- | --- | --- | --- | --- |
| `S1` | **ORCHESTRATOR** | `Antigravity` â€” `Gemini 4 Neon (High)` | â€” | PhiÃªn chÃ­nh | Má»Ÿ khÃ³a, cháº¡y tuáº§n tá»± Lane A â†’ Lane B, Host Shell verification, tÃ­ch há»£p, Ä‘Ã³ng gÃ³i láº¡i Windows Portable `FINAL_RELEASE` |
| `LA-S3` | **EXECUTOR (Lane A)** | `Codex` â€” `gpt-6.2-sol (high)` | Báº¬T | `3` | `harness_ux_helpers.mjs`, `harness_engine.mjs`, `server.mjs`, `test-m3-3-ux-api.mjs` |
| `LA-S4` | **TESTER (Lane A)** | `Codex` â€” `gpt-6.2-sol (high)` *(khÃ¡c `authorLineage`)* | Báº¬T | `2` | Kiá»ƒm Ä‘á»™c láº­p Lane A (Ä‘áº·c biá»‡t Remote host allowlist `TIER_C` & Merge khÃ´ng ghi Ä‘Ã¨), kÃ½ `company-qa PASS` |
| `LA-S5` | **CTO (Lane A)** | `Codex` â€” `gpt-6.2-astra (medium)` | Báº¬T | `2` | Cháº¥m G1â€“G10, kÃ½ `company-cto APPROVE` |
| `LB-S3` | **EXECUTOR (Lane B)** | `Codex` â€” `gpt-6.2-sol (high)` | Báº¬T | `3` | `index.html`, `styles.css`, `app.js`, `test-m3-3-ui-cdp.mjs` (`Ca 20b.6`) |
| `LB-S4` | **TESTER (Lane B)** | `Codex` â€” `gpt-6.2-sol (high)` *(khÃ¡c `authorLineage`)* | Báº¬T | `2` | Kiá»ƒm Ä‘á»™c láº­p Lane B (`Ca 20b.1..20b.6` CDP + M2 GUARD + Clean-Room), kÃ½ `company-qa PASS` |
| `LB-S5` | **CTO (Lane B)** | `Codex` â€” `gpt-6.2-astra (medium)` | Báº¬T | `2` | Cháº¥m G1â€“G10, kÃ½ `company-cto APPROVE` |

