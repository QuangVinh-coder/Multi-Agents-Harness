# Báo cáo S5 CTO `app` — TASK-2026-1127-HARNESS-M3-2

**Chưa duyệt tích hợp.** S5 xác nhận QA R3 đã ký `PASS` trên đúng revision và cả năm lượt Host Shell đều đạt. Tuy nhiên, S5 đo được một lỗi `Required` thuộc `TIER_A`: sau khi ingest lại nguyên nội dung một batch đã `PRUNED`, janitor có thể trả `deferred: true` mãi cho batch đó. Lỗi thuộc luồng retry của F-07 và ingest lại của F-08, trong phạm vi Ca 22 và AC-M3-04.

## Revision và tính độc lập

| Mục | Kết quả đối chiếu |
|---|---|
| Candidate Company | `a2a3748bb844973413bb5adf6d8d082a5f54480c3ebebb756f25cda02b6e4de6`. S5 tính lại SHA-256 của **18/18 file đổi**, khớp từng đường dẫn và hash trong log R3. |
| Phạm vi nhánh | S5 đếm **29 file Harness**, cả 29 thuộc allowlist. `75e6baaba5f9d7da195d9a096ed29f7a4944c319d970619a655b6f1a71458b74` là hash tập 29 file S3 ghi trong handoff. |
| Độc lập | Registry ghi `authorLineage = ["codex-sol-exec-m3-2"]`, QA `codex-sol-tester-m3-2`, CTO `app` `codex-astra-cto-m3-2`. Ba actor khác nhau. |
| Pre-CTO Sync | S5 tự chạy `company-pre-cto-check`. Kết quả trả đúng revision, `dirtyFileCount: 18`, QA `PASS`, `readyForCto: true`, `missing: []`. Lệnh `company-revision` riêng báo `Writer lock unavailable`. |
| Lịch sử QA | R1 `FAIL`, khóa 9 finding. R2 `FAIL`, đóng 7/9, còn F-05 và F-06. R3 `PASS`, S4 đóng 9/9. Finding dưới đây là kết quả kiểm độc lập của S5 trên R3. |

[Manifest nhánh](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-2/codex-gpt-6.2-sol-high/BRANCH_MANIFEST.json>) · [Registry và lịch sử chữ ký](<D:/UnityProject/Do an 3/Do an 3/agents/branches/.control/merge/5409bdba58476d6cfecb4fc0d60b5700dc93b1e85bebfd87b90cfcc96acf7f24.json>) · [Handoff S1](<D:/UnityProject/Do an 3/Do an 3/docs/handoff/2026-11-27-harness-m3-2.md:54>)

## Finding chặn — F-07/F-08, `TIER_A`, `Required`

Đường ingest giữ `rowid`, `step_id` và `created_at` khi đưa một hàng đã archive trở lại bảng hot. Khi toàn bộ nội dung batch trùng bản đã prune, janitor tính lại đúng `archive_id` cũ. Lệnh `INSERT … ON CONFLICT DO NOTHING` giữ catalog ở `PRUNED`. Bước tiếp theo chỉ prune khi catalog ở `READY`, nên trả 0 trước khi xử lý hàng hot. Lần retry sau gặp lại cùng điều kiện. [Đường ingest](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-2/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/harness_engine.mjs:1687>) · [Đường ghi catalog và prune](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-2/codex-gpt-6.2-sol-high/Tools/AgentHarness/src/core/storage_janitor.mjs:125>)

**S5 tự chạy** `openStorageJanitor().runOnce()` của candidate với SQLite trong bộ nhớ. Fixture mô phỏng I/O file archive bằng cùng một chuỗi byte đã kiểm hash. Sau lần prune đầu, fixture dùng SQL đặt lại hàng hot với nguyên identity và nội dung để kiểm riêng đường retry. Hành vi ingest qua HTTP được đối chiếu tĩnh với mã nguồn.

| Lượt đo | `archivedRows` | `prunedRows` | `deferred` | Trạng thái |
|---|---:|---:|---|---|
| Prune ban đầu | 1 | 1 | `false` | Catalog `PRUNED` |
| Retry sau khi đưa lại hàng giống hệt | 0 | 0 | `true` | Cùng `archive_id` |
| Retry lần hai | 0 | 0 | `true` | Còn 1 hàng hot, catalog vẫn `PRUNED` |

Ca 22 của Host Shell đã chứng minh replay giữ đủ 415 hàng và đúng identity qua một lần prune xen giữa. Assertion cuối của ca này xác nhận còn **1 hàng hot** sau ingest. Test kết thúc tại đó. Lỗi S5 đo được nằm ở lần chạy janitor kế tiếp khi **cả batch** trùng archive cũ. Hậu quả quan sát được là batch đủ điều kiện vẫn nằm trong bảng hot qua các lần retry. [Fixture Ca 22](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-2/codex-gpt-6.2-sol-high/Tools/AgentHarness/test/test-m3-2-orchestration.mjs:914>) · [Hợp đồng S2 §3.8](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-2-contract.md:143>)

**Điều kiện đóng:** chạy qua HTTP chuỗi ingest → prune → ingest lại cùng payload → janitor → đọc timeline. Sau lượt janitor, số hàng hot trùng phải bằng 0, timeline còn đúng một bản với identity gốc, và lượt janitor tiếp theo kết thúc với `deferred: false`. Giữ phép xác minh archive, eligibility và nội dung hiện tại của hàng hot trước mọi thao tác xóa.

## Scorecard G1–G10

| Cổng | Kết quả | Bằng chứng và giới hạn |
|---|---|---|
| G1 · Quy trình | Đạt hồ sơ S1–S4; C80 của S5 chưa hoàn tất | S3 có 12 trường CE-07, mục C80, tự phản biện và delta R2/R3. S5 đã kiểm độc lập actor, revision và các đường mã liên quan đến finding. S5 chưa xác nhận đã đọc trọn mọi caller/callee theo C80. |
| G2 · Cú pháp và build | PASS theo bằng chứng kết hợp | S5 tự chạy `node --check`, **18/18** file đổi đạt. Host Shell R3 xác minh manifest và chạy Clean-Room Smoke **100%**. |
| G3 · Bộ test | PASS cho các suite đã ghi | Host Shell đạt **30/30 M3.2**, **16/16 M2 GUARD**, **73/73 M3.1 Foundation**, cả ba exit `0`. S5 tự chạy thêm **3/3** test hiện có về SSE, Merkle và F-02 loopback. |
| G4 · RED → GREEN | PASS theo hồ sơ | S3 ghi các nhóm RED trước sửa, gồm Ca 10 `15 !== 14`, cùng lệnh, assertion và GREEN. R2/R3 có cặp bằng chứng sửa finding. S5 đối chiếu hồ sơ và GREEN Host Shell, chưa tự chạy lại các snapshot RED. |
| G5 · Truy vết AC | **FAIL** | Ca 17/19 có fixture cho AC-M3-03, quota live trên profile thật vẫn ở trạng thái chưa xác minh. Ca 18/21 và phần replay của Ca 22 có bằng chứng Host Shell. **AC-M3-04 còn lỗi retry batch trùng**. AC-M3-06 đạt các mốc hồi quy và Clean-Room. |
| G6 · Phạm vi | PASS | 29/29 file Harness thuộc allowlist, 18/18 file đổi khớp log. Cả 18 file đổi đều là `.mjs`. TW-10 miễn COMMENTER. |
| G7 · Rủi ro tĩnh | PASS cho phép quét | S5 tự chạy `scan-secrets.mjs` trên nhánh, **29 file, 0 chắc, 0 nghi vấn**. Kiểm C# không áp dụng. |
| G8 · Control-plane | PASS | S5 tự chạy validator, **50 PASS, 0 WARN, 0 FAIL**. Pre-CTO Sync, registry và handoff thống nhất về revision và QA R3. |
| G9 · Finding nghiêm trọng | **FAIL** | Còn **1 Required TIER_A** ở đường retry F-07/F-08. Phép đo dùng batch cuối một hàng, hợp lệ theo §3.8. |
| G10 · Runtime | N/A cho Unity Play Mode; có bằng chứng Windows | Host Shell ghi cả năm lượt exit `0` ngay lần đầu, gồm Clean-Room và scanner. S5 chưa chạy lại toàn bộ suite Windows/Clean-Room trong phiên chỉ đọc. |

[Báo cáo CE-07 và bảng RED/GREEN](<D:/UnityProject/Do an 3/Do an 3/agents/branches/feature/lane1-harness-m3-2/codex-gpt-6.2-sol-high/BRANCH_HANDOFF.md:71>) · [Log Host Shell R3, SHA-256 `9d09007b…8013e40`](<C:/Users/Vinh/AppData/Local/Temp/m3-2-host-shell-evidence-r3.txt>)

## Đối chiếu invariant theo Threat Tier

| Invariant | Kết luận trên R3 |
|---|---|
| **F-01 · TIER_C** | Đường cleanup chuyển claim sang `QUARANTINED`. Broker kiểm identity các thành viên trước khi cấp lại. Host Shell đạt cả fixture cleanup thất bại và fixture dọn cây Windows. |
| **F-02 · TIER_C** | S5 tự chạy test `ServerResponse` loopback. Reader chậm bị ngắt trong trần **524.288 byte**, reader khỏe tiếp tục nhận event. |
| **F-03 · TIER_C** | Đường dispatch đối chiếu lại executable đã duyệt bằng đích vật lý và `(dev, ino)` trước spawn. Host Shell đạt fixture thay executable. |
| **F-04 · TIER_C** | Hai chốt dispatch dùng provider và khóa auth vật lý cho quota/workspace. Host Shell đạt fixture alias và profile độc lập. |
| **F-06 · TIER_C** | S5 đối chiếu nhánh gia hạn claim `IDLE` của cùng owner khi đang `PROBING`. Kiểm tra quarantine vẫn chạy. S4 đã đo giữ `ACTIVE`, profile và generation khi owner hợp lệ, hạ `IDLE` và tăng generation khi lease đổi chủ. |
| **F-09 · TIER_C** | Façade lọc actor theo vai trong registry. Bridge kiểm lineage, revision, QA, đủ miền CTO, manifest và byte đích. Host Shell đạt cả ca từ chối verdict tự khai lẫn ca receipt hợp lệ. |
| **F-05 · TIER_A** | Đường nhận steering kiểm `ACTIVE`, `session_id` và generation trước CAS `READY → CONSUMED`. S4 kiểm phiên `IDLE` và nhận đúng một lần. Host Shell xác nhận failover cùng hãng giữ hai PID, cạn pool thì `HIBERNATED_WAITING_RESET`, đúng A12. |
| **F-07/F-08 · TIER_A** | Host Shell đạt drift hàng hot, temp dở và replay 415 hàng. S5 xác nhận lỗi retry batch trùng nêu trên. |
| **RK-030 · TIER_A** | Hook ghi identity temp vào WAL trước byte preimage đầu. Host Shell đạt các ca giữ temp khác inode, temp rỗng, thiếu record và phục hồi với WAL hợp lệ. Khoảng `wx` → WAL `fsync` giữ fail-closed theo A09 và §5. |
| **Ca 10 · TIER_A** | Test dùng số rule/skill đếm từ filesystem để đối chiếu tại các chốt scan, tạo task, chat và dispatch. Host Shell ghi Ca 10 đạt trong bộ M2 16/16. |

[QA R1](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-2-qa-r1.md>) · [QA R2](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-2-qa-r2.md>) · [QA R3](<D:/UnityProject/Do an 3/Do an 3/docs/reviews/2026-11-27-harness-m3-2-qa-r3.md>)

Báo cáo được giao trong phản hồi này. Do phiên S5 chỉ đọc, file báo cáo và chữ ký `company-cto` chưa được ghi vào workspace hoặc registry.

VERDICT: CTO_REJECT