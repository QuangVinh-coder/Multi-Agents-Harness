# Bổ sung Bằng chứng Host Shell Đủ 6 Bộ Test — R2 (`2970df4d56ee4912f1fd7922b531afb12e592438e7fb4f91b117785aa0c39c40`)

- **Ticket / Lane:** `TASK-2026-1128-HARNESS-MVC-R2` · `lane3-mvc-r2-controllers-http`
- **Candidate Revision xác minh:** `2970df4d56ee4912f1fd7922b531afb12e592438e7fb4f91b117785aa0c39c40` (`company-revision` xác nhận ngay trước khi dựng bản ghép tạm Main + R2).
- **Mục đích:** Đáp ứng yêu cầu bổ sung bằng chứng `G3`/`G5` (`AC-MVC-03` & `Gate 5`) từ CTO `R2-S5` ([2026-11-28-mvc-r2-cto.md](2026-11-28-mvc-r2-cto.md)) — không thay đổi bất kỳ byte mã nguồn nào của ứng viên R2.

## Bảng tổng hợp đủ 6 bộ test + Clean-Room + Quét tĩnh trên Revision `2970df4d...`

| Bộ kiểm thử / Công cụ | Kết quả trên Main + R2 (`2970df4d...`) | Ghi nhận trung thực |
|---|---|---|
| 1. `test-m3-3-ux-api.mjs` | **`14/14` PASS** (`0` fail, `0` skip, `11.7s`) | Đạt 100%, `AC-MVC-03` xanh (`38ms`), `F-01` đóng. |
| 2. `test-m3-3-stacks.mjs` | **`17/17` PASS** (`0` fail, `0` skip, `79.6s`) | Đạt 100%. |
| 3. `test-m3-2-orchestration.mjs` | **`33/33` PASS** (`0` fail, `0` skip, `40.7s`) | Đạt 100% (gồm 3 ca R1). |
| 4. `test-m3-3-ui-cdp.mjs` | **`7/7` PASS** (`0` fail, `0` skip, `15.0s`) | Đạt 100% trên Edge/Chrome CDP thật. |
| 5. `test-harness-e2e.mjs` | **`15/16` PASS**, `1` fail điều kiện môi trường, `0` skip (`14.3s`) | Duy nhất `Ca 13:1309` kích hoạt Circuit-Breaker thật vì quota 7 ngày tài khoản Codex trên Host hiện còn **`14% < 15%`** (giống hệt R1, không phải hồi quy R2; `Ca 1–12, 14–16` PASS `100%`, gồm `Ca 8` Windows Portable clean room). |
| 6. `test-m3-1-foundation.mjs` | **`23/24` ca mức cao (`72/73` gồm subtest) PASS**, `1` lỗi nền M3.1→M3.2 có sẵn trên Main, `0` skip | `Ca 20a.1–23.7` (**`8/8` PASS**, gồm `Ca 23.7 launcher package và factory M2`), `Ca 24.1` (`1/1`), `Ca 24.2` (`2/2`), `Ca 24.3` (`1/1`), `Ca 24.4` (`1 + 4 + 9 + 26 + 13 = 53/53`), `Ca 24.5` (`1/1`), `Ca 24.7` (`1/1`), `Ca 24.8` (`2/2`), `Ca 24.9` (`3/3`) đều **PASS 100%**. Duy nhất `Ca 23.6–23.7 hai CLI` (`test-m3-1-foundation.mjs:499`) lỗi nền có sẵn trên Main trước R2 (đã xác minh chạy trực tiếp trên Main ra đúng lỗi y hệt: `[{ dbPid: 2780 }, { dbPid: 2780 }]` vs `[{ dbPid: 2780 }]` vì từ M3.2 tiến trình thắng khóa mở 2 DB `WAL` là `harness_state.db` + `profile_broker.db` cùng `pid`, tiến trình thua không mở DB nào). |
| 7. `clean_room_smoke_test.mjs` | **`100%` PASS** | `ok: true`, `manifestVerified: true`, `cleanRoomE2ePassed: true`. |
| 8. `scan-js-rules.mjs` & `scan-secrets.mjs` | **`29` tệp · `0` blocker · `2` advisory** & **`0/0` secret** | Exit `0`. |

## Kết luận
- **`0` regression** từ ứng viên **R2 (`2970df4d...`)** trên toàn bộ 6 bộ test + Clean-Room + quét tĩnh.
- Hai điểm lệch nền (`E2E Ca 13` do quota Host `14% < 15%`, và `Foundation Ca 23.6–23.7 hai CLI` do M3.2 mở 2 DB `WAL` cùng winner PID trên Main trước R2) đều đã đối chiếu trực tiếp trên Main baseline và nằm ngoài phạm vi R2 (`ADVISORY` / ghi sổ rủi ro nếu cần xử lý riêng).
