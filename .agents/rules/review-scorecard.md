---
trigger: model_decision
description: "Bảng chấm G1–G10 khi review kết quả executor trong Unity + Plastic SCM: lệnh, ngưỡng, verdict, review comment theo chất lượng VCS-01..10 chứ không đếm comment."
---

# Bảng chấm review G1–G10 (Unity)

Canonical: `.agents/rules/review-scorecard.md`. Bổ sung `code-audit.md`, `evidence-and-claims.md`, `team-workflow.md`; áp dụng khi review kết quả executor trong Company Mode, Codex Direct Mode hoặc Claude → Codex Handoff. Với Company control-plane, dùng lệnh theo plan (Node/fixture nếu phù hợp) và ghi N/A có lý do cho cổng riêng Unity. Bảng kế thừa cách đánh giá bằng cổng của dự án `Capcut_Codex_Tool` nhưng sử dụng Unity và Plastic SCM: **không có `git worktree`, không có `pytest`; compile và test chạy bằng Unity; Play Mode do owner kiểm** (quyết định 2026-11-11, `OL-2026-11-11-C06`).

**Giới hạn thay đổi bản này:** Giữ các cổng G1–G10, lệnh, điều kiện nghiệm thu, mốc hiệu lực và verdict. Làm rõ cách chấm **comment** ở G7/G9 để thống nhất với `.agents/rules/vietnamese-comment-standard.md` VCS-01..10. Không hạ chuẩn compile, test, an toàn, scope hoặc Play Mode.

## RS-01 — Nguyên tắc

Company Mode theo `company-workflow.md`. Mỗi CTO chấm G1–G10 độc lập cho mảng mình trên cùng revision, đính kết quả QA độc lập (integration/system/security phòng thủ), finding và retest. Các cổng trạng thái không tự phát lệnh merge. Chỉ sau QA PASS (hoặc `company-arbitrate` hợp lệ cho tranh cãi `SUBJECTIVE_UX`), đủ CTO APPROVE cùng revision, đối chiếu **`Execution Attestation`** + **`Main-Tree Drift`** (`R-V2-03`) và lệnh CTO phụ trách, dịch vụ dưới khóa ghi mới tích hợp. AC bắt buộc chưa đo thì giữ mở.

- **Profile dự án (`R-V2-09`):** Task Unity C# chạy G2/G3 bằng Unity batchmode (`RS-03`) và G7 bằng `scan-csharp-rules.mjs`; task Node/Harness/Control-Plane ánh xạ G2 → `node --check`/syntax + build check, G3 → `node --test`, G7 → `scan-secrets.mjs` + lint/static check và ghi `N/A (non-Unity)` có lý do cho bước riêng Unity.
- **Baseline-Only G9, Pragmatic Threat Tier, No Moving Goalposts & Khóa CTO sau `QA_PASS` (`R-V2-02`, `OL-2026-11-26-A22`, `A32`, `OL-2026-11-27-A19`):** Mỗi revision mới mở **Fresh QA Thread**, nhưng bắt buộc truyền kèm `Frozen Finding Set` (từ Vòng 1) và `lockedDecisions` (Decision Ledger). Ở **Vòng 2+**, QA và CTO tái kiểm **chỉ** được mở `Critical`/`Required` cho: (a) finding `F-xx` đã mở ở Vòng 1 chưa đóng, (b) regression trực tiếp do chính diff mới tạo ra, hoặc (c) lỗi bảo mật/an toàn rõ ràng (`SECURITY_DEFECT`) **nằm đúng trong `Threat Tier A/B/C` của ticket**. Cấm nâng ý thích UX chủ quan (`SUBJECTIVE_UX`) hay kịch bản lý thuyết ~0% ngoài `Threat Tier` (như đoán UUID 128-bit local / TOCTOU micro-giây ở `TIER_A`) lên `QA_FAIL` hoặc `CTO_REJECT` — nhóm đó chỉ ghi `Advisory / Backlog`. **Khóa CTO sau `QA_PASS` (`OL-2026-11-27-A19`):** khi `S4` đã ký `QA_PASS` trên đúng revision và **100% bất biến `TIER_C` (hoặc luồng chính `TIER_B`) đã PASS**, `S5` CTO **chỉ** được đánh `CTO_REJECT` cho: *(1)* `SECURITY_DEFECT` / vi phạm `TIER_C`, *(2)* mất/hỏng dữ liệu hoặc crash thật trên luồng chính, hoặc *(3)* sai revision / vi phạm phạm vi `G6`; mọi ca biên phụ mới phát hiện ở `TIER_A` không gây mất dữ liệu **bắt buộc ghi `Advisory / Backlog` và ký `CTO_APPROVE`**, cấm mở vòng sửa mới. Khi gặp **mâu thuẫn vật lý (Trade-off)** không thể đồng thời thỏa mãn trên Windows/NTFS, dừng ngay và trình thẳng 2 phương án cho CTO/Owner chốt thay vì ping-pong. Với tranh cãi chạm `Escalation Cap = 2`, chuyển `company-arbitrate`.
- **UX Parity từ pha Plan (`R-V2-07`):** Mọi yêu cầu bố cục/hành vi giao diện web/Harness phải được chốt từ pha Plan và kiểm chứng bằng Headless Browser DOM test cục bộ (`127.0.0.1`) khi task chạm UI web.
- **Verdict suy ra từ bảng cổng**, không từ cảm nhận. Reviewer có thể ghi finding kèm bằng chứng/cách tái hiện, nhưng không miễn một cổng FAIL.
- **Reviewer tự chạy lại mọi lệnh được phép và chạy được**; không chép số từ báo cáo executor (`evidence-and-claims.md` EV-09). Nếu không chạy lại được, ghi “chưa tự chạy lại”, dùng bằng chứng executor đúng nhãn, không mạo nhận tự xác minh.
- Bảng này **bổ sung** `code-audit.md`, không thay finding contract hoặc severity của tài liệu đó.
- **Mốc hiệu lực của các yêu cầu bổ sung 2026-11-11:** các yêu cầu có mã `OL-` ở G1/G8, CE-09 ở G5, phản biện 5 giai đoạn ở G1 và cặp đỏ → xanh ở G4 chỉ chấm với task **bắt đầu sau 2026-11-11 00:50:41 +07:00**. “Bắt đầu” là bằng chứng sớm nhất của task (baseline, lần nhận khóa đầu, file đầu tiên bị sửa), không phải lúc STATUS bị cập nhật muộn. Task trước mốc: ghi `N/A` **cho riêng yêu cầu mới**, kèm lý do; các phần còn lại vẫn chấm. (Sửa mốc 2026-11-11 13:38 để tránh chấm hồi tố.)
- **VCS mới không dùng hồi tố để đòi sửa comment cũ:** VCS-07 chỉ áp dụng với dòng mới hoặc đang sửa trực tiếp. Việc đổi chính sách không tự biến mọi file thiếu summary theo chuẩn cũ thành finding mới.

## RS-02 — Bảng cổng

| Cổng | Đo gì | Cách đo | Đạt khi |
|---|---|---|---|
| **G1 Quy trình** | Báo cáo CE-07 theo Track (6 trường Track 1 / 12 trường Track 2 Vòng 1; Delta 4 trường ở Vòng 2+); đã qua đúng cổng CE-03; quyết định owner có mã `OL-` | Đọc báo cáo, mục Quyết định của handoff, đối chiếu `docs/owner-log/` | Đủ bằng chứng theo Track/vòng; thiếu trình bày hình thức trả về Orchestrator bổ sung, **không đẩy về Executor sửa code** |
| **G2 Compile** | Lỗi biên dịch C# | Log Unity batchmode (RS-03) không có `error CS`; **hoặc** owner xác nhận Console sạch sau khi Unity import xong (`OWNER-ONLY`) | `0 error CS`; `0` warning mới trỏ vào file task |
| **G3 Test EditMode** | Test passed/failed so với baseline | Lệnh RS-03; đọc `failed=` / `passed=` trong XML | `failed=0`; `passed ≥ baseline + số test mới`; không xóa test nếu plan không cho phép. Không có test → `N/A` kèm lý do |
| **G4 Test có thật** | Test mới cho tính năng/bug/hành vi chính phải đỏ trước khi sửa, xanh sau khi sửa | Executor chạy RED theo **nhóm hành vi / đợt sửa** trước khi viết/vá code sản phẩm, rồi chạy lại GREEN sau sửa (không đòi log RED tách rời cho từng micro-test lẻ hay ép chọc hỏng code đã xanh trên Plastic) | Có cặp RED → GREEN cho nhóm hành vi/bug chính; hoặc giải thích vì sao chỉ Play Mode kiểm được → `NEEDS_EDITOR_VERIFICATION` |
| **G5 Truy vết yêu cầu** | Mỗi tiêu chí nghiệm thu CE-09 có bằng chứng | Đối chiếu bảng tiêu chí plan và trường 7 “Requirements Check” | 100% dòng có bằng chứng hoặc gắn `OWNER-ONLY` |
| **G6 Phạm vi** | File thay đổi so với SCOPE | `cm status --short`, so với baseline handoff | `0` file ngoài SCOPE; `0` vùng cấm (`Library/`, `*.csproj`, guardian skill…); thư mục mới dưới `Assets/` có `.meta` (TW-02); scene/prefab/ScriptableObject chỉ sửa khi owner yêu cầu rõ |
| **G7 Rủi ro tĩnh** | Vi phạm UCC máy bắt được trong `.cs` mới/sửa | `node Tools/AIControlPlane/scan-csharp-rules.mjs <file hoặc thư mục của task>`; reviewer xác nhận nghi vấn bằng đọc code | `CHẮC=0` trong file mới; file cũ chỉ tính phần task thêm/sửa (VCS-07). Mọi `NGHI VẤN` phải xem thủ công. Riêng rule comment phải dùng VCS-01..10, **không áp quota comment cũ** |
| **G8 Tài liệu & trạng thái** | STATUS ↔ handoff, `CODEBASE_MAP.md` khi đổi hệ thống, bản dễ đọc nếu có (TW-09), quyết định `OL-` | `node Tools/AIControlPlane/validate-control-plane.mjs`; Orchestrator chạy Pre-CTO Sync trước khi gọi CTO | `FAIL=0`; lệch metadata số đếm trên `handoff.md` chưa đồng bộ trước merge ghi yêu cầu Orchestrator đồng bộ trước integrate, **không đánh `CTO_REJECT` chỉ vì lệch metadata** khi code/test đã xanh |
| **G9 Finding nặng** | Finding `Critical`/`Required` | Theo `code-audit.md`, có `file:line` + test/lệnh/bước tái hiện hoặc chứng cứ đọc code cụ thể | `0` finding nặng. Nghi vấn chưa tái hiện ghi “nghi vấn” và không tự chặn. Comment sai về hợp đồng/rủi ro có thể là finding theo hậu quả; **văn phong cứng hoặc thiếu comment cho `if` không tự là finding nặng** |
| **G10 Runtime** | Checklist Play Mode `OWNER-ONLY`: scene, từng bước, kết quả mong đợi | Owner tích từng dòng | Owner đã tích; chưa tích → `NEEDS_EDITOR_VERIFICATION`. Networking không claim `VERIFIED` cho G0 hạ tầng (`evidence-and-claims.md` EV-07) |

Mỗi cổng có đúng một kết quả: `PASS` · `FAIL` · `BLOCKED` (không đo được, có lý do) · `N/A` (không áp dụng, có lý do). **Không bao giờ ghi `PASS` cho cổng chưa đo.** Nhãn `NEEDS_EDITOR_VERIFICATION` là trạng thái/verdict đi kèm những bước owner chưa xác minh, **không** phải kết quả thứ năm của từng cổng; khi chưa thể chạy, đánh cổng tương ứng `BLOCKED` và ghi chi tiết chờ owner.

### RS-02A — Kiểm tra comment thủ công khi review G7/G9

1. Đọc method được sửa và caller liên quan; hỏi comment có đúng **hành vi hiện tại** không.
2. Comment có thêm thông tin quan trọng (lý do, ràng buộc, điều kiện biên, rủi ro, thứ tự), hay chỉ kể lại code?
3. Câu tiếng Việt có chủ thể và hậu quả cụ thể? Có tuyên bố sai về rollback, authority, thread-safety hoặc giao dịch không?
4. Đoạn rủi ro cao nhưng không có comment: liệu người đọc vẫn thấy rõ nguyên nhân qua tên/hợp đồng/cấu trúc? Nếu không, nêu nội dung cần bổ sung, **không** đòi comment mọi vòng lặp.
5. Không đánh `FAIL` chỉ bằng tỷ lệ comment/code hoặc sự vắng mặt của `summary` trong method đơn giản.

**Scanner và VCS (cập nhật 2026-11-13, `OL-2026-11-13-C04`):** `scan-csharp-rules.mjs` đã đổi các mẫu không tự kết luận được thành `NGHI VẤN`: thiếu `/// summary` (VCS-04 không bắt summary ở code tự giải thích), enum lồng trong class (UCC-22 cho phép kiểu lồng nhỏ chỉ class chủ dùng) và property `[Networked]` có `set` public (accessor của Fusion). Reviewer đọc từng `NGHI VẤN` theo RS-02A rồi kết luận; không đánh `FAIL` chỉ vì số lượng nghi vấn. Nếu sau này scanner lại gắn `CHẮC` cho mẫu mâu thuẫn với luật hiện hành, giữ output máy, ghi `G7 BLOCKED` kèm lý do và xin owner cho sửa scanner; `CHẮC` về rủi ro code khác vẫn bắt buộc xử lý.

## RS-03 — Lệnh Unity headless (compile + EditMode test)

Bằng chứng gốc đã chạy: Codex ngày 2026-11-10, Unity `6000.0.74f1`, `15/15` test; log/XML lưu trong `Assets/Test/.Verification/` của lần chạy trước. **Không coi số liệu đó là kết quả chạy cho task hiện tại.** Unity biên dịch script trước khi chạy EditMode test, nên một lệnh có thể cung cấp bằng chứng G2 và G3.

```powershell
& "C:\FileManager\UnityEditor\6000.0.74f1\Editor\Unity.exe" -batchmode -nographics `
  -projectPath "D:/UnityProject/Do an 3/Do an 3" `
  -runTests -testPlatform EditMode -assemblyNames <TênAssemblyTest> `
  -testResults "$env:TEMP\do-an-3-verify\EditModeResults.xml" `
  -logFile "$env:TEMP\do-an-3-verify\UnityBatch.log"
Select-String -Path "$env:TEMP\do-an-3-verify\UnityBatch.log" -Pattern 'error CS'
```

- **Unity Editor phải đóng project này** trước khi chạy batchmode; nếu owner đang mở, dùng Test Runner trong Editor (`OWNER-ONLY`) hoặc chờ owner đóng.
- **Log và XML phải nằm ngoài `Assets/`**, ví dụ `%TEMP%\do-an-3-verify\`. Ghi trong `Assets/` khiến Unity import và sinh `.meta` rác (đã từng có `Assets/Test/UnityBatch.log.meta`).
- Unity có thể tự ghi `Library/` khi chạy; agent **không** được sửa tay `Library/` (`AGENTS.md` §2).
- Đường dẫn `Unity.exe` là máy owner; máy khác phải xác minh lại. Không chạy lặp chỉ để lấy thêm output giống nhau.
- Reviewer Claude chỉ khởi động Unity trên máy owner nếu được owner cho phép **trong chính lần review**; nếu không, dùng bằng chứng executor và ghi “chưa tự chạy lại”.
- Nếu chưa có test assembly: G3 = `N/A`; G2 có thể kiểm bằng batchmode compile riêng (bỏ `-runTests …`, thêm `-quit`) hoặc owner kiểm Console.

## RS-04 — Suy ra verdict (theo `code-audit.md`)

1. Có ít nhất một cổng `FAIL` → **`Changes required`**.
2. Không có `FAIL` nhưng G2 chưa có bằng chứng (`BLOCKED`) → **`Unable to determine`** vì chưa biết code có biên dịch được không.
3. Còn lại → **`Conformant within audited scope`**, kèm danh sách mục owner chưa kiểm (thường là G10).

**Giới hạn trung thực bắt buộc trong báo cáo:** Bảng chỉ chứng minh code đáp ứng **các tiêu chí đã viết**, không chứng minh chúng đã đủ. Máy quét G7 chỉ bắt theo mẫu. Những điều như tên có khớp vai trò (UCC-02), kiến trúc phân tầng (UCC-31), vòng đời Job/NativeCollection, comment có **đúng và dễ hiểu** (VCS-08/09) và tính nhất quán giữa `TryPurchase()` ↔ `Deliver()` phải được reviewer đọc bằng mắt và đối chiếu code. Không sửa code chỉ để làm đẹp điểm comment.

## RS-05 — Báo cáo cho owner (tiếng Việt)

1. Bảng: cổng · giá trị đo · ngưỡng · `PASS/FAIL/BLOCKED/N/A` · lệnh chạy hoặc “chưa tự chạy lại”.
2. Finding theo `code-audit.md`, từ nặng đến nhẹ; finding chưa tái hiện được là “nghi vấn”. Nếu vấn đề chỉ là câu comment AI/khó hiểu, dẫn `file:line` và đề xuất câu mới ngắn, tự nhiên; không nâng severity vô căn cứ.
3. Một câu verdict suy ra **chỉ** từ RS-04.
4. Giới hạn trung thực ở RS-04.
5. Đóng review theo `team-workflow.md`: STATUS/ handoff `REVIEWED` hoặc trả lại `IN_PROGRESS`; thêm REVIEW vào `docs/DEVELOPMENT_HISTORY.md`; viết bản dễ đọc vào `docs/owner_review/` theo TW-09.
