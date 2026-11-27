**CTO app S5 · `TASK-2026-1127-HARNESS-M3-1` · v6**

**Giữ hành vi fail-closed của F-05. Từ chối tích hợp v6 vì một đường rollback khác vẫn có thể xóa tệp ngoại lai.** Bằng chứng quyết định nằm ngay trong Ca 24.9 đã chạy xanh trên Host Shell. Fixture tạo lại một tệp chứa bốn byte đầu của preimage, gọi rollback, rồi xác nhận tệp vừa tạo đã biến mất.

### Phân xử F-05

Vòng 5 và Vòng 6 kiểm hai thuộc tính khác nhau. Vòng 5 chứng minh việc đoán quyền sở hữu từ một byte `_` có thể làm mất dữ liệu. Vòng 6 chứng minh một lần ngắt thật sau `open('wx')` hoặc giữa lúc ghi sentinel có thể khiến rollback không tự hoàn tất. **Cả hai quan sát đều đúng.** Điểm cần phân xử là Harness có đủ bằng chứng để xóa tệp hay không.

Trong v6, có hai phép nhận dạng riêng. Placeholder được nhận dạng bằng **toàn bộ sentinel 61 byte** khớp token trong WAL. Tệp nguồn đã qua chặng rename thứ nhất được nhận dạng bằng **marker đúng pha, Main vắng, raw hash và `(dev, ino)` của nguồn**. Định danh nguồn không chứng minh quyền sở hữu placeholder 0 hoặc 13 byte trước marker. Ở điểm đó, giữ Main vắng, giữ temp, để WAL mở và chặn run kế tiếp là quyết định đúng. Bốn ca `truncated` xác nhận giới hạn phục hồi tự động này. Ca 24.8 vẫn chứng minh hoàn tác một lần gọi cho kịch bản crash file 3/10 mà hợp đồng quy định. [Phân loại temp trong v6](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-1/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/rollback_journal.mjs:447>) · [Hợp đồng rollback](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-1-contract.md:318>) · [Quyết định A08 của Owner](<D:/UnityProject/Do an 3/Do an 3/docs/owner-log/2026-11.md:3594>)

Có hướng thiết kế đáp ứng cả hai mục tiêu. Harness có thể chuẩn bị reservation trong vùng staging riêng cùng volume, ghi và đồng bộ đầy đủ, lưu định danh bền trước khi công bố nó tại tên temp trong Main bằng primitive từ chối ghi đè. Khi đó không còn cửa sổ tạo placeholder công khai 0/13 byte do ghi dở. Phương án này cần kiểm chứng trên NTFS ở cả hai phía của bước công bố. Chỉ thêm một lần ghi `(dev, ino)` vào WAL **sau** `open('wx')` vẫn để hở khoảng ngắt giữa hai thao tác.

### Finding chặn tích hợp · Required · `writeTempPath` của rollback

`rollbackStep` tại dòng 553 cho phép dọn `.ah_tmp__…` khi nội dung hiện tại là **bất kỳ tiền tố nào** của preimage. Hàm `isPrefix` tại dòng 24 chấp nhận cả tệp rỗng. Sau khi kiểm kiểu file, cách viết tên và tiền tố, `removeInterruptedTemp` gọi `unlinkSync` tại dòng 441. WAL có tên temp, nhưng đường này không đối chiếu định danh của tệp đang chiếm tên đó. Việc xóa còn xảy ra **trước** bước phân loại Main tại dòng 559. [Điều kiện xóa](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-1/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/rollback_journal.mjs:553>) · [Thao tác unlink](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-1/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/rollback_journal.mjs:441>)

**Bằng chứng thực thi.** Trong Ca 24.9, fixture xóa temp gốc, lần lượt đặt junction và tệp chứa `unrelated bytes` vào cùng tên. Rollback giữ cả hai như mong đợi. Sau đó fixture xóa tệp ngoại lai, **tạo tệp mới bằng `wx`** chứa `orig` — bốn byte đầu của `original preimage`. Rollback trả `ROLLED_BACK`, thư mục chỉ còn `file.txt` và lần gọi tiếp theo trả `ALREADY_ROLLED_BACK`. Như vậy, byte trùng tiền tố đủ để cho phép xóa một tệp mới do bên ngoài bộ ghi rollback tạo ra. Log Host Shell v6 ghi chính ca này PASS. Đây là bằng chứng trên filesystem của fixture Windows và không hàm ý máy Owner đã mất dữ liệu thực tế. [Fixture tạo lại tệp và kiểm kết quả](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-1/codex-gpt-6.2-sol-high/Tools/AgentHarness/test/test-m3-1-foundation.mjs:1357>) · [Log Host Shell, Ca 24.9](<C:/Users/Vinh/AppData/Local/Temp/m3-1-green-v6.txt:179>)

**Điều kiện đóng finding:** Giữ nguyên quyền phục hồi temp thực sự thuộc run khi chứng minh được quyền sở hữu. Với tệp thay thế cùng tên chứa 0 byte, một byte khớp hoặc `orig`, phải giữ nguyên tệp, bảo toàn Main, để WAL mở và chặn run mới. Ca 24.9 cần kiểm riêng trường hợp tiếp tục trên chính temp cũ và trường hợp một tệp mới chiếm tên cũ. F-01–F-04 vẫn có bằng chứng cho các tình huống QA đã đóng.

### Revision, phạm vi và bằng chứng chạy

Tôi đã chạy `company-revision`. Kết quả khớp `f4a61b2b9848dbdb3d78bcdacaad225a4dc6826c77f381b758397e4026ee33da`, lineage `["codex-sol-exec-m3-1"]` và **11/11 đường dẫn cùng SHA-256** trong yêu cầu. Diff ứng viên gồm bảy module, `server.mjs`, `package_windows.mjs` và hai file test. Toàn bộ nằm dưới `Tools/AgentHarness/**`. Nhánh không có thư mục `node_modules`, `package.json` không khai báo thư viện ngoài. Không có đường dẫn thuộc `Assets/**`, `Packages/**`, `ProjectSettings/**` hoặc guardian skill trong diff ứng viên. `cm status --short` bị từ chối đọc `.plastic`, nên kết luận phạm vi áp dụng cho **nhánh ứng viên**; trạng thái pending toàn cây chính chưa được xác minh độc lập. [Manifest nhánh](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-1/codex-gpt-6.2-sol-high/BRANCH_MANIFEST.json:17>)

| Kiểm tra | Bằng chứng đúng v6 |
|---|---|
| Syntax và scanner | S5 tự chạy trên Node `v24.14.0`. `node --check` đạt **11/11**. `scan-secrets.mjs` quét **20 tệp**, **0 chắc chắn, 0 nghi vấn**. |
| M3.1 Foundation | Log Host Shell gốc ghi **73/73**, 0 fail, 0 skip, exit 0, chạy từ nhánh ứng viên. [Foundation](<C:/Users/Vinh/AppData/Local/Temp/m3-1-green-v6.txt>) |
| M2 GUARD | Log gốc ghi **16/16**, 0 skip, exit 0. `cwd` là gốc Unity, `argv` trỏ thẳng tới suite của ứng viên. [M2 GUARD](<C:/Users/Vinh/AppData/Local/Temp/m3-1-m2-v6.txt>) |
| Windows Clean-Room | `ok`, `manifestVerified`, `cleanRoomE2ePassed` đều `true`. SHA-256 gói `8cbe5cb6933b605e3f754a83d72c8ead08dfdf1c798abf621ebf3b04ef0327b4`. [Clean-Room](<C:/Users/Vinh/AppData/Local/Temp/m3-1-cleanroom-v6.txt>) |

Tôi đã đối chiếu revision, Node, `cwd`, `argv`, exit code và signal trong bốn log gốc. Foundation, M2 và Clean-Room cần tạo file hoặc DB nên S5 dùng kết quả Host Shell trong phiên chỉ đọc này. Ca crash chứng minh phục hồi sau khi tiến trình chết trên Windows; mất điện vật lý chưa được đo.

### Gate 7 và nghiệm thu

| Mục | Kết quả | Căn cứ |
|---|---|---|
| R-01 | PASS | Factory giữ `dataDir` của caller và `listen(0)`. CLI lấy khóa trước khi mở app/DB. Ca 23.6–23.7 chạy hai CLI và kiểm mở lại. |
| R-02 | PASS | Ca 23.1–23.4 kiểm ENV lỗi, Portable fallback, đích vật lý xuyên junction, probe và ngưỡng 12 GiB. |
| R-03 | PASS | Ca 24.1–24.2 kiểm snapshot, deny-list, junction, inventory/hash nguồn và ngắt khi thư mục cha đổi danh tính. |
| R-04 | PASS | Ca 20a.1–20a.3 kiểm marker gần nhất, `argv`, `shell: false`, UTF-8 chia chunk và ánh xạ lỗi qua `spawnImpl`. |
| R-05 | PASS | Ca 24.3–24.7 kiểm B/L/M, binary, BOM/EOL, case rename và hash bản Owner lưu trước commit hoặc trong retry. |
| R-06 | **FAIL** | Ca 24.8–24.9 chứng minh WAL phục hồi file 3/10 và giữ bản Owner sửa sau crash. Cũng chính Ca 24.9 chứng minh đường dọn `writeTempPath` xóa tệp thay thế chỉ vì khớp tiền tố. |
| R-07 | PASS | Ca 23.5–23.7 kiểm cổng bận, URL bind thực, mở lại qua khóa và launcher. Lệnh mở trình duyệt được kiểm bằng stub. |
| AC-M3-01 | PASS | Ca 20a và 23 đạt trên Host Shell. |
| AC-M3-02 | **FAIL** | Hai kịch bản sống còn đạt. Điều kiện **0 byte của Owner bị mất** vẫn bị vi phạm bởi đường xóa tệp thay thế nêu trên. |
| AC-M3-06 | PASS | M2 GUARD 16/16 và Clean-Room đạt trên đúng revision. |

### Bảng điểm G1–G10

Theo RS-01 và RS-02, **G1 là quy trình, G5 là truy vết nghiệm thu**. Miễn `COMMENTER` theo TW-10 áp dụng cho phần C#/comment tại G7. [Chuẩn chấm điểm](<D:/UnityProject/Do an 3/Do an 3/.agents/rules/review-scorecard.md>)

| Cổng | Kết quả | Căn cứ |
|---|---|---|
| G1 · Quy trình | **BLOCKED** | Đã xác minh plan `ACTIVE`, phân vai, lineage, A05/A08 và phản biện năm phần. Hồ sơ đọc được chưa đủ để xác nhận báo cáo CE-07 đủ 12 trường cho v6. |
| G2 · Compile | PASS | S5 tự chạy `node --check` trên cả 11 file. Clean-Room v6 xác nhận gói chạy được. |
| G3 · Test | PASS | Foundation 73/73 và GUARD 16/16 theo log Host Shell. Kết quả này bao gồm assertion có kỳ vọng sai đã chỉ ra ở G9. |
| G4 · RED → GREEN | **BLOCKED** | Có RED hành vi launcher trên baseline và RED của bốn biến thể F-05 trên v5, sau đó GREEN trên v6. Chưa xác minh được cặp RED/GREEN cho **từng** test mới như ngưỡng RS-02. [RED baseline](<C:/Users/Vinh/AppData/Local/Temp/m3-1-red-output.txt>) · [RED Turn 7](<C:/Users/Vinh/AppData/Local/Temp/ah-m31-turn7-red.log>) |
| G5 · Truy vết AC | PASS | Cả ba AC có bằng chứng và kết quả riêng ở bảng trên, gồm cả bằng chứng khiến AC-M3-02 trượt. |
| G6 · Phạm vi | PASS | Đúng 11 file ứng viên được xác nhận bằng `company-revision`; không có vùng cấm trong diff. Giới hạn đối với cây chính đã ghi ở trên. |
| G7 · Rủi ro tĩnh | PASS | Scanner S5 chạy lại báo 0/0, syntax đạt. C# scanner và comment-guard N/A theo TW-10. |
| G8 · Tài liệu và trạng thái | **FAIL** | S5 chạy validator được `PASS=50, FAIL=0, WARN=0`. Tuy nhiên handoff sống còn ghi v5, 66/66 và chờ Owner chọn hướng; QA trên đĩa đã là Vòng 6 và Owner đã quyết A08. [Handoff hiện hành](<D:/UnityProject/Do an 3/Do an 3/docs/handoff/2026-11-27-harness-m3-1.md:33>) · [QA v6](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-1-qa.md:3>) |
| G9 · Finding nặng | **FAIL** | Còn một finding Required về mất dữ liệu tệp thay thế tại `rollback_journal.mjs:553`, với thao tác xóa tại dòng 441 và bằng chứng thực thi Ca 24.9. |
| G10 · Unity Play Mode | N/A | Lát này chỉ đổi Node ESM và launcher. Bằng chứng runtime Windows nằm ở Foundation, GUARD và Clean-Room. |

VERDICT: CTO_REJECT