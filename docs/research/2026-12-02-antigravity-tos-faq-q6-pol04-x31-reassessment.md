# Nghiên cứu Trọng tâm: Đối chiếu `Q6`, `POL-04`, `X21–X23`/`X31` và `BR-011` với Terms of Service & FAQ Antigravity Mới Nhất

- **Ngày kiểm chứng trực tiếp từ nguồn gốc:** `2026-12-02` (HTTP `200` trực tiếp từ các trang chính thức).
- **Trạng thái Compliance Gate:** **CHƯA THAY ĐỔI** (`provider_compliance_gate.mjs`, `Q6`, `POL-04`, `BR-011` giữ nguyên trạng chờ Owner quyết định).
- **Quyết định đã khóa trước đó (`OL-2026-12-02-A26`):** Owner đã chọn **A1** (nâng cấp giao diện *Thêm tài khoản → Antigravity* tự phát hiện/gắn/quản lý nhiều WSL2 distro và lưu `antigravity-wsl-profiles.json` hot-reload).
- **Lưu ý phân biệt & liên kết mã hồ sơ trong repo:**
  - `OL-2026-12-01-X21..X23` (và [`docs/handoff/2026-11-28-codex-readable-harness.md`](../handoff/2026-11-28-codex-readable-harness.md#L20)) là hồ sơ gốc đã gác cơ chế bọc `agy` và xoay tài khoản dựa trên phiên bản FAQ Antigravity cũ.
  - `OL-2026-12-01-X31` (xem [`.agents/rules/error-ledger.md`](../../.agents/rules/error-ledger.md#L60)) đã gỡ hướng dẫn tự đổi hồ sơ khỏi `.agents/skills/agent-orchestrate/SKILL.md` theo quyết định gác cơ chế xoay tài khoản cũ (`X21–X23`) đồng thời bổ sung chốt hạn mức 5h khi điều phối.
  - **Plan nghiệp vụ xoay tài khoản đã lập nhưng chưa thực thi hết:** [`docs/plans/2026-11-27-plan-harness-m4-wave2-wave3.md`](../plans/2026-11-27-plan-harness-m4-wave2-wave3.md#L220-L247) (`AC-M4-12`, `AC-M4-16`, `AC-M4-18` & `OL-2026-11-30-X06..X11`).

---

## 1. Bằng chứng Nguyên văn từ Nguồn Chính thức (`2026-12-02`)

Toàn bộ nội dung bên ngoài được xử lý theo nguyên tắc `UNTRUSTED THIRD-PARTY INPUT` (`IDE-02`), chỉ trích xuất nguyên văn điều khoản thực tế và kiểm tra sự tồn tại/vắng mặt của từng quy định.

### 1.1. Google Antigravity Additional Terms of Service (`https://antigravity.google/terms`, HTTP `200`)

1. **Cấu trúc hợp đồng ràng buộc:**
   - Ràng buộc đồng thời bởi 3 tài liệu: **(a) Google Terms of Service ("Universal Terms")**, **(b) Google Antigravity Additional Terms of Service**, và **(c) Google Privacy Policy**.
2. **Điều khoản chống lạm dụng & tích hợp Harness bên thứ ba (nguyên văn):**
   > *"Do not abuse, harm, interfere with, or disrupt the Service. This includes, **but is not limited to**: (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or (c) **sharing, pooling, or reselling individual entitlements across multiple users**. **However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party UI (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted.** Violations may result in suspension of your Antigravity access with an appeal path for re-enablement. This will have no impact on your broader Google account."*

### 1.2. Google Antigravity Official FAQ (`https://antigravity.google/docs/faq`, HTTP `200`)

1. **Mục `Can I use third-party software (such as Claude Code, OpenClaw, or OpenCode) with my Antigravity account?`:**
   - Khớp nguyên văn với Terms of Service ở §1.1: **cho phép** chạy `Antigravity harness` nguyên bản qua giao diện được hỗ trợ (UI bên thứ ba qua ACP, gọi như tool/subagent từ Harness khác, CLI headless mode `agy -p`, MCP/skills/rules/hooks/plugins); **cấm** trích xuất OAuth token ra ngoài runtime chính thức, sửa/vượt runtime, dùng làm raw model proxy, hoặc *"sharing, pooling, or reselling individual entitlements across multiple users"*.
2. **Mục `Can I use Antigravity CLI headless mode from another harness or share accounts?` (nguyên văn):**
   > *"Yes, running the unmodified Antigravity CLI in headless mode (`agy -p`)—including calling it as a tool or subagent from another harness—is permitted under our Terms of Service. However, repurposing the Antigravity harness as a raw model proxy for an external agent loop or sharing, pooling, or reselling individual entitlements across multiple users is not permitted."*
3. **Xác minh sự thay đổi so với FAQ cũ:**
   - **Đã xác nhận 100% nhận xét của Owner:** Toàn bộ văn bản hiện hành của `https://antigravity.google/docs/faq` (`17.817` ký tự), `https://antigravity.google/terms` (`8.516` ký tự), `https://antigravity.google/docs/plans` (`7.976` ký tự) và `https://antigravity.google/docs/cli/headless/` (`33.411` ký tự) **KHÔNG CÒN câu cũ cấm tường minh `"automatic account rotation"`**.
   - **Nỗi lo cũ tại `OL-2026-12-01-X21`** (*"dùng agent/Harness khác gọi `agy` sẽ bị khóa acc"*) **đã không còn đúng**: Google hiện **chính thức cho phép** gọi `agy -p` / `agy acp` từ Harness khác hoặc bọc bằng UI bên thứ ba, miễn giữ nguyên runtime `agy` và không biến nó thành raw model proxy hay trích xuất OAuth token.

### 1.3. Các Điều khoản Ràng buộc Khác vẫn Còn Hiệu lực (Không được Bỏ qua)

| Nguồn chính thức | Trích đoạn cốt lõi đã xác minh (`2026-12-02`) | Ý nghĩa thực tế |
|---|---|---|
| **Google Universal Terms** (`https://policies.google.com/terms?hl=en`) | *"You must not abuse, harm, interfere with, or disrupt our services or systems — for example, by: ... **bypassing our systems or protective measures** ... creating fake accounts"* | Được dẫn chiếu làm phần (a) bắt buộc của Antigravity Terms. Dù FAQ bỏ câu cũ, hành vi cố tình lách cơ chế bảo vệ/giới hạn hệ thống vẫn thuộc phạm vi điều khoản chung. |
| **Antigravity Plans** (`https://antigravity.google/docs/plans`) | *"The baseline rate limits are primarily determined by available capacity and **exist to prevent abuse**."* · Kênh vượt mức nền chính thức: chờ hồi 5h, nâng lên **Google AI Ultra**, bật **AI Credit Overages** (`useG1Credits`), hoặc **Pay As You Go** qua Google Cloud Project. | Cho thấy Google coi baseline rate limit (5h/7d) là một biện pháp quản trị tải & chống lạm dụng; không có tài liệu chính thức nào công nhận cơ chế gộp nhiều gói Pro thành 1 bể failover vô hạn. |
| **Google One Additional Terms** (`https://one.google.com/terms-of-service`, sửa đổi `2026-10-01`) | *"You may not sell or transfer AI credits to another user or account."* · Không có điều khoản cấm 1 cá nhân trả phí cho nhiều tài khoản Google One riêng biệt. | AI Credits gắn chết với từng tài khoản; không có lệnh cấm sở hữu nhiều gói trả phí độc lập. |
| **OpenAI Terms of Use** (`https://openai.com/policies/row-terms-of-use/`, hiệu lực `2026-01-01`) | *"Interfere with or disrupt our Services, including **circumvent any rate limits or restrictions** or bypass any protective measures or safety mitigations we put on our Services."* | **Khác biệt quan trọng giữa hai hãng:** OpenAI vẫn có câu cấm tường minh *"circumvent any rate limits or restrictions"* (không giới hạn bởi cụm *"across multiple users"*). Không nên đánh đồng luật Antigravity và Codex làm một. |

---

## 2. Phân biệt Rõ 4 Nhóm Hành vi

| Nhóm hành vi | Cơ sở văn bản chính thức | Đánh giá tuân thủ trung thực | Rủi ro vận hành / Anti-abuse |
|---|---|---|---|
| **1. Sở hữu & dùng nhiều tài khoản chính chủ đã trả phí** (ví dụ nhiều gói Google AI Pro do chính Owner thanh toán, đăng nhập độc lập trong từng WSL2 distro) | Không có điều khoản cấm trong Antigravity Terms, FAQ hay Google One Terms. Khoản (c) chỉ cấm *"sharing, pooling, or reselling individual entitlements **across multiple users**"*. | **KHÔNG BỊ CẤM** (miễn là tài khoản thật chính chủ, dùng `agy` nguyên bản, không rút OAuth token, không chia sẻ nhiều người). | **Thấp.** |
| **2. Phân bổ công việc độc lập theo tài khoản** (ví dụ: Account A phụ trách Project/Lane/Vai trò 1, Account B phụ trách Project/Lane/Vai trò 2; khi A hết quota thì chỉ việc của A chờ `resetAtUtc`, việc độc lập của B vẫn chạy bằng quota của B) | Mỗi tài khoản chạy `agy -p` nguyên bản cho công việc riêng và tôn trọng trọn vẹn hạn mức 5h/7d của chính nó; không nối phiên vượt hạn mức của 1 tài khoản. | **KHÔNG CÓ QUY ĐỊNH CẤM — MỨC AN TOÀN CAO.** *Giới hạn chưa xác minh:* Google không công khai ngưỡng phát hiện chạy song song nhiều tài khoản từ cùng 1 IP/máy. | **Thấp – Trung bình** (giảm thiểu nếu có giới hạn đồng thời hợp lý và tránh burst bất thường). |
| **3. Chuyển đổi tài khoản** — cần tách 2 mức:<br>• **3a. Ở ranh giới Task/Lane mới độc lập hoặc Owner chọn thủ công** (chọn acc còn quota khi mở 1 task mới trong hàng đợi đêm, không ngắt giữa lượt dính `429`)<br>• **3b. Tự động xoay tua (Auto-Failover) ngay khi đụng `429`/hết quota giữa phiên để đẩy tiếp cùng 1 tác vụ sang acc khác** | FAQ hiện hành **đã bỏ** câu cấm *"automatic account rotation"*, và khoản (c) ghi *"across multiple users"*. **Tuy nhiên**, Antigravity Terms vẫn có *"includes, **but is not limited to**"* + dẫn chiếu Google Universal Terms (*"bypassing our systems or protective measures"*), còn `Plans` xác định rate limit *"exist to prevent abuse"*. Riêng **Codex (OpenAI)** vẫn cấm tường minh *"circumvent any rate limits or restrictions"*. | • **3a (Antigravity Paid):** **Vùng xám nhẹ (`AMBIGUOUS`)** — không có lệnh cấm tường minh, nhưng cũng không có xác nhận bằng văn bản là được phép.<br>• **3b (Antigravity Paid):** **Vùng xám rủi ro cao (`UNVERIFIED / HIGH_AMBIGUITY`)** — tuyệt đối **không được suy diễn** việc FAQ bỏ câu cũ là "được phép".<br>• **3b (Codex):** **Xung đột trực tiếp với OpenAI ToS.** | • **3a:** Trung bình (nhẹ hơn nhiều so với 3b vì không chain ngay sau `429`).<br>• **3b:** **Cao** — mẫu lưu lượng `Acc A chạm 5h -> lập tức chuyển Acc B -> Acc C` liên tiếp suốt đêm trên cùng IP/máy rất dễ kích hoạt hệ thống chống lạm dụng tự động (tạm khóa Antigravity, phải gửi appeal 48–72h; tuy ToS mới khẳng định không khóa Gmail/Drive nếu chỉ là vi phạm Antigravity ToS). |
| **4. Vượt giới hạn / Lạm dụng thực sự** (rút OAuth token dùng ngoài `agy`, sửa runtime, dùng `agy` làm raw proxy cho loop ngoài, gom/chia sẻ/bán lại acc cho nhiều người, farm tài khoản Free/Trial, rò dữ liệu `BUSINESS -> PERSONAL`, spam retry vô hạn khi `429`) | Bị **CẤM TƯỜNG MINH** tại `antigravity.google/terms`, `antigravity.google/docs/faq`, `policies.google.com/terms` và `openai.com/policies/row-terms-of-use/`. | **BỊ CẤM CHẮC CHẮN (`PROHIBITED`)** — giữ cứng tuyệt đối, không cho phép ghi đè. | **Rất cao** (khóa quyền truy cập ngay lập tức). |

---

## 3. Tác động đối với `Q6`, `POL-04`, `X21–X23` và `BR-011`

1. **Những gì `provider_compliance_gate.mjs` đang làm ĐÚNG (giữ nguyên):**
   - Khóa cứng `POL-02` (cấm rút OAuth token / raw model proxy).
   - Khóa cứng `F-24` (`BUSINESS / WORK_CONFIDENTIAL -> PERSONAL`).
   - Phân loại đúng 429 tạm thời / hết quota / hết hạn đăng nhập / bị từ chối chính sách và chặn retry vô hạn (`POL-04`).
   - Yêu cầu tuân thủ `ordinaryUsageAllowed` và xác nhận chi phí trước khi dùng AI Credits (`Q6`).
2. **Những gì hiện đang QUÁ CHẶT hoặc LỖI THỜI so với ToS/FAQ mới nhất:**
   - **Gộp chung Antigravity và Codex thành 1 quy tắc `ANY|ANY|PERSONAL|same_provider_consumer_auto_rotation = PROHIBITED`:** Trong thực tế, văn bản ToS của Google Antigravity và OpenAI Codex hiện nay **khác nhau rõ rệt**.
   - **Không tách biệt Hành vi 2 (Phân bổ công việc độc lập theo tài khoản) & Hành vi 3a (Điều phối ở ranh giới Task mới) với Hành vi 3b (Auto-failover ngay giữa phiên `429`):** Hiện tại, ngay cả khi Owner có 3 tài khoản Google AI Pro trả phí độc lập, Harness vẫn chưa có cơ chế hàng đợi/phân bổ tài khoản rõ ràng để các tài khoản còn quota tiếp tục làm việc độc lập qua đêm trong khi 1 tài khoản đang `WAIT_RESOURCE`.
   - **Ghi chú cũ trong `docs/handoff/2026-11-28-codex-readable-harness.md` (`OL-2026-12-01-X21`):** Cần đính chính khi cập nhật tài liệu rằng việc Harness gọi `agy -p` / `agy acp` nguyên bản đã được Google **chính thức cho phép** trong ToS & FAQ mới.
3. **Trạng thái trung thực của `BR-011`:**
   - Với **Antigravity Paid**: chuyển từ *"bị FAQ cũ cấm rõ"* sang **`UNVERIFIED_GRAY_AREA`** cho hành vi xoay tự động khi chạm limit; **không** tự đánh dấu `ALLOWED` mặc định.
   - Với **Codex**: giữ **`PROHIBITED`** cho hành vi tự xoay né rate limit theo câu chữ hiện hành của OpenAI ToS.

---

## 4. Phương án Tận dụng Tối đa Tài nguyên để Chạy Đêm Tự động (Không cần Owner Can thiệp Liên tục)

Kết hợp với **A1** (Owner đã chọn — thêm/quản lý nhiều WSL2 Antigravity distro trực tiếp trên UI), dưới đây là các phương án chính sách **B** từ an toàn nhất đến chủ động nhất để Owner cân nhắc chốt:

### Phương án B-1: Phân bổ Độc lập theo Tài khoản + Hàng đợi Đêm + Tự phục hồi `WAIT_RESOURCE` *(Khuyến nghị an toàn nhất)*
- **Cách hoạt động qua đêm:**
  1. Owner gắn nhiều tài khoản Google AI Pro trả phí qua **A1** (mỗi acc 1 WSL2 distro cô lập).
  2. **Phân bổ độc lập theo Vai trò / Lane / Dự án / Nhóm Task:** Mỗi lane hoặc nhóm task trong hàng đợi đêm được gắn vào 1 tài khoản cố định (ví dụ: Lane 1 → Acc A, Lane 2 → Acc B, Lane 3 → Acc C; hoặc Planner/QA → Acc A, Executor → Acc B).
  3. Khi Acc A chạm giới hạn 5h → **chỉ riêng công việc của Acc A** vào `WAIT_RESOURCE` và tự tiếp tục ngay khi `resetAtUtc` hồi; **các lane/task độc lập trên Acc B và Acc C vẫn chạy xuyên đêm không bị dừng**.
  4. *(Tùy chọn bổ sung)* **Cửa sổ chạy đêm duyệt trước cho chuyển khác hãng (`Pre-Authorized Cross-Provider Overnight Window`):** Trước khi đi ngủ, Owner có thể duyệt 1 lần duy nhất phiếu chuyển hãng có TTL (ví dụ 8 giờ) giữa Antigravity ↔ Codex Business để Harness không phải chờ bấm duyệt trên điện thoại lúc nửa đêm.
- **Ưu điểm:** Khai thác được tài nguyên của mọi gói Pro đã mua; tuân thủ sạch nhất với cả Antigravity và OpenAI; không kích hoạt mẫu traffic `429 -> failover` tức thì.
- **Giới hạn:** Một task đơn lẻ quá lớn không tách lane sẽ phải chờ tài khoản gắn với nó hồi cửa sổ 5h (trừ khi đi qua phiếu duyệt chuyển khác hãng hoặc AI Credits).

### Phương án B-2: Gồm B-1 + Điều phối Tài khoản Chính chủ ở Ranh giới Task Mới (`Task-Boundary Dispatch` — `CONDITIONAL`, Owner Opt-in)
- **Cách hoạt động qua đêm:**
  - Giữ toàn bộ B-1, **bổ sung thêm**: khi hàng đợi đêm bắt đầu một **Task/Lane MỚI độc lập** (chưa thuộc phiên nào đang dính `429`), Harness tự chọn tài khoản **Antigravity Paid (`Google AI Pro/Ultra`) chính chủ** còn quota khỏe nhất (`5h` & `7d` trên ngưỡng an toàn) và gán trọn gói Task mới đó cho tài khoản này (kèm pacing/cooldown tối thiểu, không đổi acc giữa chừng khi đang dính `429`).
  - **Ranh giới bảo vệ cứng:** Tắt mặc định (`OFF`), chỉ bật khi Owner chủ động xác nhận rủi ro (`CONDITIONAL`), **chỉ áp dụng cho Antigravity Paid chính chủ**, **KHÔNG** áp dụng cho Free/Trial, **KHÔNG** áp dụng cho Codex, giữ cứng `POL-02` và chặn `BUSINESS -> PERSONAL`.
- **Ưu điểm:** Owner chỉ cần thả danh sách nhiều task/ticket vào hàng đợi rồi đi ngủ — không cần tự chia tay task nào vào acc nào; các tài khoản còn quota không bao giờ bị nằm không; giảm đáng kể dấu hiệu anti-abuse so với xoay ngang khi gặp `429`.
- **Giới hạn & Rủi ro:** Nằm ở **vùng xám nhẹ (`AMBIGUOUS`)** của Google Universal Terms (không có xác nhận văn bản chính thức từ Google).

### Phương án B-3: Gồm B-2 + Tự động Bàn giao Checkpoint giữa Phiên cho Antigravity Paid (`Opt-in Same-Provider Paid Failover`)
- **Cách hoạt động qua đêm:**
  - Khi Acc A (Google AI Pro trả phí) chạm ngưỡng `<= 10%` hoặc `429` giữa chừng 1 task dài, Harness lưu checkpoint sạch và tự động giao tiếp checkpoint đó cho Acc B (Google AI Pro trả phí) chạy tiếp ngay lập tức mà không chờ 5h.
  - **Bắt buộc giữ ranh giới:** Tắt mặc định (`OFF`), chỉ mở riêng cho **Antigravity Paid chính chủ** khi Owner ký nhận rủi ro rõ ràng; có cooldown giữa các lần chuyển + chặn vòng lặp; **KHÔNG** mở cho Codex (trái OpenAI ToS), **KHÔNG** mở cho Free/Trial, giữ cứng `POL-02` và `BUSINESS -> PERSONAL`.
- **Ưu điểm:** Đáp ứng tối đa mục tiêu *"1 task dài chạy liền mạch xuyên đêm không nằm chờ khi Acc B còn quota"*.
- **Rủi ro trung thực (CAO NHẤT):** Dù FAQ mới đã bỏ câu cũ, hành vi tự động chuyển tiếp chính tác vụ bị chặn rate limit sang tài khoản thứ hai có nguy cơ cao nhất bị Google xếp vào *"bypassing our systems or protective measures"* (Universal Terms) hoặc bị bộ lọc anti-abuse tự động tạm khóa quyền Antigravity (khiếu nại mất 48–72h, hạn chế số lần khôi phục).

### Phương án B-4 *(Bổ sung chính thức từ Google, có thể kết hợp với B-1/B-2)*
- Bật **AI Credit Overages (`useG1Credits`)** có giới hạn ngân sách hoặc **Pay As You Go** trên Google Cloud Project cho các mốc cần chạy xuyên đêm không gián đoạn mà không cần chuyển tài khoản. *(Tốn thêm chi phí sử dụng ngoài gói Pro sẵn có.)*

---

## 5. Đối chiếu Đầy đủ với Plan M4 Chưa Thực Thi (`2026-11-27-plan-harness-m4-wave2-wave3.md`) & Xung đột Cần Owner Chốt (`OL-2026-12-02-A28`)

### 5.1. Nghiệp vụ xoay tài khoản Owner đã chốt trong Plan M4 (`L220–L247`, `AC-M4-12`, `AC-M4-16`, `AC-M4-18`, `OL-2026-11-30-X06..X11`)
1. **Hạn mức theo cửa sổ (`Google AI Pro` và `Free` — `AC-M4-18`):**
   - **Pro (`5h` + `7d`):** Khi **một trong hai** cửa sổ còn **`<= 10%`**, ưu tiên quét xem có tài khoản thay thế phù hợp không. Tài khoản **Pro thay thế** cần **`> 10%` ở cả hai cửa sổ** (`5h > 10%` và `7d > 10%`). Nếu **chưa có hồ sơ thay thế phù hợp**, Pro đang chạy được **dùng hết phần hạn mức còn lại** trước khi dừng.
   - **Free (`7d`-only):** Chỉ cần số đo tuần hợp lệ là đủ, **dùng hết về `0%`** rồi mới xoay. Free chỉ tham gia/thay thế khi còn **`> 0%` VÀ hỗ trợ đúng model + mức effort** đang chạy; tuyệt đối không hạ model, nếu không khớp thì chờ Pro hồi và hiển thị thông báo nguyên văn `OL-2026-11-30-X09`.
   - Snapshot lỗi/hết hạn hoặc thiếu cửa sổ đáng lẽ phải có không được dùng để quyết định xoay.
2. **Thứ tự ưu tiên xoay tua (`OL-2026-11-30-X07`, `X08`):**
   - Theo đúng bảng **“Cấu hình mức độ ưu tiên xoay tua”** của từng hãng do Owner sắp xếp (`STT 1, 2, 3`, mũi tên `↑ ↓`, gộp xem danh sách model realtime của từng tài khoản) — **không hardcode ưu tiên theo bậc gói** (Pro/Ultra/Free).
3. **Dành tài khoản A cho Điều phối viên (`AC-M4-12` — `B → A → B`):**
   - Khi giao việc Worker cùng hãng với Điều phối viên A, ưu tiên dùng **B** (hoặc tài khoản khác) trước. Chỉ **mượn A** khi đến lượt A theo thứ tự cấu hình và A còn **`> 10%`** ở các cửa sổ áp dụng.
   - Phần việc mượn A dừng ở **đúng `10%`** (bảo vệ 10% cuối cho Điều phối viên A). Khi số đo mới xác nhận B hồi đủ điều kiện → lưu checkpoint/mốc bàn giao, xác nhận lượt trên A đã dừng và tệp an toàn → **trả phần còn lại về B** (`B → A → B`).
4. **Chuyển hãng hai chiều (`AC-M4-16`, `OL-2026-11-30-X10..X11`, `X25`, `OL-2026-12-01-X03`):**
   - Áp dụng đối xứng `Antigravity ↔ Codex` (trên cả Desktop và Mobile Remote Access): khi toàn bộ tài khoản đủ điều kiện của 1 hãng hết → lưu tiến độ vai bị gián đoạn (phần việc độc lập vẫn chạy) → hiện tài khoản/quota/reset của hãng kia để Owner chọn **Chuyển sang [hãng mới]** (kèm bảng gán lại model/effort/1.5x từng vai) hoặc **Tiếp tục chờ** (vẫn giữ nút chuyển hãng trên lane đang chờ). Nếu hãng cũ hồi **trước** khi xác nhận → chạy tiếp hãng cũ; nếu hồi **sau** khi đã chuyển → giữ hãng mới làm tiếp.

### 5.2. 4 Xung đột giữa Plan M4, Master Plan (`Q5`/`Q6`/`POL-04`) và ToS Hiện Hành (`2026-12-02`)

| # | Nội dung cũ (Plan M4 `2026-11-30`) | Nội dung đang xung đột (`Master Plan` / ToS `2026-12-02`) | Tác động & Phương án xử lý |
|---|---|---|---|
| **1** | Cho phép đưa cả tài khoản **Free** vào bảng thứ tự xoay tua (`AC-M4-18`, dùng `7d` về `0%` khi khớp model/effort) | Antigravity ToS/FAQ mới bỏ câu cấm *"automatic account rotation"*, nhưng **Google Universal Terms** vẫn cấm *"creating fake accounts"* & *"bypassing our systems or protective measures"*. Xoay tự động **nhiều tài khoản Free** mang rủi ro bị anti-abuse gắn cờ **cao hơn rõ rệt** so với xoay các tài khoản **Google AI Pro đã trả tiền** | **Phương án 1a:** Tách 2 công tắc opt-in cho Antigravity: (i) Xoay nhóm **Google AI Pro/Ultra** trả phí, và (ii) Tùy chọn riêng cho phép **Free chính chủ** tham gia khi khớp model/effort đúng `AC-M4-18` (Owner tự bật khi muốn).<br>**Phương án 1b:** Chỉ cho xoay nhóm trả phí (Pro/Ultra), không xoay Free. |
| **2** | Plan M4 áp dụng luồng xoay cùng hãng cho cả **Antigravity và Codex** | **Antigravity** đã bỏ câu cấm rotation khỏi FAQ & cho phép Harness gọi `agy -p`/`agy acp`; ngược lại **OpenAI Terms of Use (`2026-01-01`)** vẫn có câu cấm tường minh *"circumvent any rate limits or restrictions"* + Master Plan `F-24` cấm tuyệt đối `BUSINESS -> PERSONAL` | **Phương án 2a (Khuyến nghị):** Mở lại nghiệp vụ xoay tài khoản theo Plan M4 (`AC-M4-12` / `AC-M4-18`) **riêng cho Antigravity** (opt-in `CONDITIONAL`, có giãn nghỉ/cooldown chống burst); giữ **Codex** ở `WAIT_RESOURCE` + chuyển khác hãng theo `Q6` + chặn cứng `BUSINESS -> PERSONAL`.<br>**Phương án 2b:** Xử lý riêng cho Codex Business multi-seat nếu có cơ chế chính thức sau này. |
| **3** | Watchdog kiểm tra mỗi **30 giây** khi đang chờ hồi hạn mức (`OL-2026-11-30-X09`, `AC-M4-18`) | Master Plan **`Q5`** (`OL-2026-12-01-A01`, phê duyệt sau) thay polling cố định 30s bằng **Adaptive Watchdog** (đặt lịch chính xác theo `resetAtUtc` + kiểm tra sớm backoff/jitter + nút làm mới thủ công) | **Khuyến nghị:** Dùng **Adaptive Watchdog của `Q5`** (vẫn đánh thức ngay tại `resetAtUtc` và phát hiện refill sớm) để đỡ gọi CLI liên tục mỗi 30 giây. |
| **4** | `provider_compliance_gate.mjs` đang khóa cứng `same_provider_consumer_auto_rotation = PROHIBITED`, và `X31` (`agent-orchestrate/SKILL.md`) bỏ bước tự đổi hồ sơ theo `X21–X23` | Cần sự phê duyệt tường minh của Owner trước khi đổi `provider_compliance_gate.mjs` (cho nhánh Antigravity sang `CONDITIONAL` opt-in) và đồng bộ lại ghi chú `X21–X23` / `Q6` / `POL-04` | **Chưa thay đổi gì** cho đến khi Owner chốt dứt điểm 3 xung đột trên và thứ tự triển khai cùng **A1**. |

---

## 6. Khuyến nghị & Điểm Cần Owner Quyết định

1. **Đã chốt:** **A1** (UI tự phát hiện/gắn/quản lý nhiều WSL2 Antigravity distro + `antigravity-wsl-profiles.json` hot-reload).
2. **Chưa thay đổi Compliance Gate hay mã nguồn.** Chờ Owner chốt rõ 4 điểm xung đột §5.2 (`1a/1b` về Free, `2a` tách Antigravity vs Codex, `3` dùng Adaptive Watchdog `Q5`, và nhịp giãn nghỉ chống burst) cùng thời điểm triển khai **A1 + xoay tài khoản Antigravity** (làm 1 lát ngay trước Chặng 3.2 hay gộp vào đầu Chặng 3.2).
