# Rà chú thích đầu hàm trong JavaScript của Harness

Căn cứ yêu cầu `OL-2026-11-28-X18`. Kiểm cây làm việc trước khi sửa supervisor. Phép rà đọc toàn bộ 51 tệp JavaScript đang có trong repo, gồm 31 tệp mã chạy và 20 tệp công cụ, đóng gói, test. Danh mục lấy từ tệp Git theo dõi hoặc tệp chưa bị ignore đang có trên đĩa. Phạm vi không gồm bản sao nhánh ảo, bản Portable sinh ra, tài liệu hay ví dụ nằm trong chuỗi của fixture.

## Kết quả

| Nhóm | Tệp đã rà | Tệp có hàm thiếu chú thích đầu khai báo | Số hàm, phương thức đã rà | Số thiếu chú thích đầu khai báo |
|---|---:|---:|---:|---:|
| Mã chạy | 31 | 26 | 781 | 535 |
| Kiểm thử | 7 | 7 | 225 | 221 |
| Đóng gói và clean-room | 2 | 2 | 11 | 9 |
| AIControlPlane | 3 | 3 | 39 | 32 |
| Công cụ đi kèm skill | 8 | 6 | 102 | 98 |
| **Tổng** | **51** | **44** | **1.158** | **895** |

Phép rà dùng cây cú pháp JavaScript để nhận diện khai báo hàm, hàm gán cho biến hoặc thuộc tính, phương thức lớp và đối tượng, kể cả hàm bên trong một hàm khác. Một chú thích được ghi nhận nếu nằm ngay trước khai báo, cách tối đa một dòng trống, với khoảng trắng hoặc từ khóa export giữa hai vị trí. Số liệu trên đo mức thiếu chú thích đầu khai báo. Callback viết tại chỗ chưa được tính vào tổng. VCS-02 còn yêu cầu đối chiếu nội dung, tham số, giá trị trả về, lỗi, tác dụng phụ và các bước bên trong. Một tệp có số thiếu bằng 0 vẫn cần lượt rà nội dung.

Trong `harness_supervisor.mjs`, 23/24 hàm và phương thức thiếu chú thích đầu khai báo ở thời điểm chụp. Khối của `createHarnessSupervisor` mô tả khôi phục lịch và ba đầu vào `broker`, `probes`, `workers`. Khối đó còn thiếu giải thích đầu vào `db`, nguồn giờ `now`, lịch `schedule`, nhận diện tiến trình `ownerIdentity`, kênh `publish` và ngưỡng `quotaFloorPct`. Ví dụ `evaluatePool` chỉ xét tài khoản `ACTIVE` cùng dự án, nhà cung cấp và loại workspace. Sau khi lọc, hàm duyệt theo độ ưu tiên, quota và ID để chọn tài khoản đầu tiên giữ được quyền dùng. `transition429` cần giải thích báo lỗi lặp được nhận biết bằng checkpoint và khi có cảnh báo mới thì tăng thế hệ phiên. `wakeOrchestrator` cần cho biết khi thiếu tài khoản Harness giữ nguyên trạng thái ngủ và có thể đặt lịch mới.

Một ví dụ có chú thích nhưng còn thiếu hợp đồng là `startup_doctor.mjs`. Đầu `runStartupDoctor` chưa giải thích `projectRoot`, `dataDir`, bản đồ tùy chọn `executables`, thời hạn mặc định 3.000 mili giây và điều kiện trả lỗi `ERR_INVALID_DOCTOR_OPTIONS`. Trường hợp như vậy nằm ngoài cột đếm thiếu chú thích. [Chuẩn VCS-02](../../.agents/rules/vietnamese-comment-standard.md#vcs-02--chú-thích-hàm-khai-báo-khó-hiểu-và-từng-vòng-lặp)

## Vì sao lọt qua X17

- Đối chiếu hai cây ứng viên của làn vòng lặp cho thấy thay đổi ở `harness_supervisor.mjs` chỉ thêm sáu dòng chú thích, mỗi dòng ngay trước một vòng lặp. Đầu các hàm được giữ nguyên. [Bằng chứng QA X17](2026-11-28-x17-style-loops-qa.md)
- QA và CTO X17 đã đo 193/193 **vòng lặp** có chú thích, đối chiếu mã chạy và chạy hồi quy. Scanner hiện kiểm cú pháp, đường dẫn import, phân lớp MVC, API chèn HTML, tùy chọn shell và danh sách tài nguyên. Các phép kiểm này không theo dõi hợp đồng đầu từng hàm. [Bảng chấm X17](2026-11-28-x17-style-loops-cto.md) · [Các kiểm tra JSCC](../../.agents/rules/coding-convention.md#jscc-10--cổng-máy-và-tiêu-chí-review)
- VCS-02 và VCS-05 đã yêu cầu chú thích cả hàm công khai và nội bộ. Kế hoạch cũ cũng yêu cầu mỗi tệp có kết luận. Phần thiếu là bảng bằng chứng theo tệp và loại kiểm, phạm vi bao gồm cả mã có sẵn khi Owner yêu cầu toàn cây, cùng điều kiện kết thúc khi các làn con đã phủ đủ phạm vi. Việc ghi READY_FOR_REVIEW cho hồ sơ refactor rộng đã đi trước việc xác minh đó. [Kế hoạch X17](../plans/2026-11-28-codex-readable-harness.md#plan-fix-x17--dùng-tên-tệp-chuẩn-và-thu-hồi-đường-dẫn-cũ)
- X18 bổ sung bằng chứng nghiệm thu theo VCS-07 và G7/G9. Làn chỉ rà vòng lặp có thể đạt riêng. Yêu cầu chuẩn hóa cả tệp hoặc toàn cây còn cần bằng chứng đầu hàm, khai báo khó hiểu và nhánh nghiệp vụ trên đúng revision. [VCS-07](../../.agents/rules/vietnamese-comment-standard.md#vcs-07--phạm-vi-áp-dụng) · [Mẫu bảng](../../.agents/skills/vietnamese-code-comments/references/review-rubric.md#bảng-dùng-khi-ký-nghiệm-thu)

## Danh mục theo tệp

Dòng trong cột ví dụ thuộc cây ban đầu trước lượt sửa X18. Tên trong dấu ngoặc là phương thức, biến giữ hàm hoặc vị trí gán tùy tệp. Các tệp có số thiếu bằng 0 vẫn xuất hiện để đối chiếu phạm vi.

Sau khi tích hợp bản sửa supervisor trên Main, 24/24 hàm và phương thức trong tệp có JSDoc. Sáu vòng lặp tiếp tục có chú thích liền trước. 3.134 token thực thi và cây cú pháp khớp bản nền. Năm ca fixture chạy trên bản nền và bản sửa đều đạt. Rà lại toàn cây còn 43 tệp có ít nhất một hàm thiếu chú thích đầu khai báo, trong đó có 25 tệp mã chạy. Các tệp đó được kiểm kê trong X18. [QA vòng 1](2026-11-28-x18-supervisor-qa-r1.md) · [QA vòng 2](2026-11-28-x18-supervisor-qa.md) · [CTO](2026-11-28-x18-supervisor-cto.md)

### Mã chạy

| Tệp | Hàm, phương thức | Thiếu đầu khai báo | Ví dụ (tối đa 3) |
|---|---:|---:|---|
| [controllers/browser/chat_controller.js](../../Tools/AgentHarness/src/controllers/browser/chat_controller.js) | 33 | 30 | `clientRequestId` (dòng 14), `resizeComposer` (dòng 27), `maxHeight` (dòng 28) |
| [controllers/browser/workspace_controller.js](../../Tools/AgentHarness/src/controllers/browser/workspace_controller.js) | 51 | 48 | `fallbackSlot` (dòng 14), `preset` (dòng 23), `endpoint` (dòng 58) |
| [controllers/hypertext_transfer_protocol_controller.mjs](../../Tools/AgentHarness/src/controllers/hypertext_transfer_protocol_controller.mjs) | 11 | 8 | `fail` (dòng 72), `sendJson` (dòng 86), `getBearerToken` (dòng 120) |
| [controllers/remote_access.mjs](../../Tools/AgentHarness/src/controllers/remote_access.mjs) | 21 | 15 | `getStatus` (dòng 21), `stopCompanion` (dòng 38), `createCompanion` (dòng 64) |
| [core/data_directory_resolver.mjs](../../Tools/AgentHarness/src/core/data_directory_resolver.mjs) | 21 | 1 | `isValidFileSystemCounter` (dòng 165) |
| [core/harness_supervisor.mjs](../../Tools/AgentHarness/src/core/harness_supervisor.mjs) | 24 | 23 | `view` (dòng 14), `iso` (dòng 34), `status` (dòng 36) |
| [core/instance_lock.mjs](../../Tools/AgentHarness/src/core/instance_lock.mjs) | 20 | 18 | `portValid` (dòng 18), `pidValid` (dòng 19), `loopbackUrl` (dòng 20) |
| [core/integration_receipt_bridge.mjs](../../Tools/AgentHarness/src/core/integration_receipt_bridge.mjs) | 19 | 16 | `normalizedManifest` (dòng 14), `invalid` (dòng 15), `hash` (dòng 31) |
| [core/model_policy.mjs](../../Tools/AgentHarness/src/core/model_policy.mjs) | 20 | 14 | `record` (dòng 155), `string` (dòng 156), `strings` (dòng 157) |
| [core/profile_broker.mjs](../../Tools/AgentHarness/src/core/profile_broker.mjs) | 21 | 18 | `pidOk` (dòng 14), `processTimeOk` (dòng 15), `busy` (dòng 16) |
| [core/rollback_journal.mjs](../../Tools/AgentHarness/src/core/rollback_journal.mjs) | 50 | 5 | `createUnsafePathError` (dòng 783), `verifyTemporaryFile` (dòng 784), `beforeRename` (dòng 916) |
| [core/rules_and_skills_catalog.mjs](../../Tools/AgentHarness/src/core/rules_and_skills_catalog.mjs) | 5 | 4 | `coreEntries` (dòng 8), `readUserSkills` (dòng 37), `mergeEntries` (dòng 59) |
| [core/safe_file_system_operation.mjs](../../Tools/AgentHarness/src/core/safe_file_system_operation.mjs) | 55 | 0 | — |
| [core/stack_adapter.mjs](../../Tools/AgentHarness/src/core/stack_adapter.mjs) | 14 | 0 | — |
| [core/startup_doctor.mjs](../../Tools/AgentHarness/src/core/startup_doctor.mjs) | 1 | 0 | — |
| [core/steering_router.mjs](../../Tools/AgentHarness/src/core/steering_router.mjs) | 11 | 10 | `view` (dòng 17), `iso` (dòng 29), `rows` (dòng 30) |
| [core/storage_janitor.mjs](../../Tools/AgentHarness/src/core/storage_janitor.mjs) | 12 | 11 | `busy` (dòng 15), `eligible` (dòng 44), `archiveError` (dòng 59) |
| [core/three_way_synchronization.mjs](../../Tools/AgentHarness/src/core/three_way_synchronization.mjs) | 25 | 5 | `verifyMainState` (dòng 478), `beforeRename` (dòng 507), `afterRename` (dòng 510) |
| [core/usage_probes.mjs](../../Tools/AgentHarness/src/core/usage_probes.mjs) | 30 | 27 | `iso` (dòng 20), `isValidPercentageValue` (dòng 21), `stopTree` (dòng 31) |
| [core/version_control_adapter.mjs](../../Tools/AgentHarness/src/core/version_control_adapter.mjs) | 12 | 0 | — |
| [core/worker_supervisor.mjs](../../Tools/AgentHarness/src/core/worker_supervisor.mjs) | 22 | 21 | `view` (dòng 18), `iso` (dòng 40), `identity` (dòng 42) |
| [core/workspace_isolation.mjs](../../Tools/AgentHarness/src/core/workspace_isolation.mjs) | 12 | 0 | — |
| [models/harness_database.mjs](../../Tools/AgentHarness/src/models/harness_database.mjs) | 8 | 5 | `addColumns` (dòng 274), `migrateLegacySchema` (dòng 284), `withTransaction` (dòng 350) |
| [models/harness_engine.mjs](../../Tools/AgentHarness/src/models/harness_engine.mjs) | 121 | 113 | `timestamp` (dòng 55), `sha256` (dòng 56), `success` (dòng 57) |
| [models/orchestration/event_stream.mjs](../../Tools/AgentHarness/src/models/orchestration/event_stream.mjs) | 11 | 9 | `encode` (dòng 13), `cursor` (dòng 29), `send` (dòng 31) |
| [models/orchestration/orchestration_runtime.mjs](../../Tools/AgentHarness/src/models/orchestration/orchestration_runtime.mjs) | 42 | 38 | `success` (dòng 22), `hasText` (dòng 23), `isRecord` (dòng 24) |
| [server.mjs](../../Tools/AgentHarness/src/server.mjs) | 11 | 7 | `runtimeDataDir` (dòng 23), `preferredPorts` (dòng 75), `report` (dòng 90) |
| [views/format_display.js](../../Tools/AgentHarness/src/views/format_display.js) | 5 | 1 | `stackLabel` (dòng 9) |
| [views/harness_application.js](../../Tools/AgentHarness/src/views/harness_application.js) | 24 | 21 | `getUi` (dòng 27), `closeMobile` (dòng 28), `closePanel` (dòng 32) |
| [views/panels.js](../../Tools/AgentHarness/src/views/panels.js) | 32 | 31 | `profileFastSelector` (dòng 18), `drawAccounts` (dòng 30), `forMinutes` (dòng 37) |
| [views/workspace_view.js](../../Tools/AgentHarness/src/views/workspace_view.js) | 37 | 36 | `list` (dòng 28), `normalizeProject` (dòng 38), `projectKey` (dòng 61) |

### Kiểm thử

| Tệp | Hàm, phương thức | Thiếu đầu khai báo | Ví dụ (tối đa 3) |
|---|---:|---:|---|
| [test_browser_interface.mjs](../../Tools/AgentHarness/test/test_browser_interface.mjs) | 50 | 49 | `byId` (dòng 24), `actualRepoRoot` (dòng 26), `eventually` (dòng 56) |
| [test_foundation.mjs](../../Tools/AgentHarness/test/test_foundation.mjs) | 47 | 47 | `hash` (dòng 16), `put` (dòng 17), `get` (dòng 22) |
| [test_harness_end_to_end.mjs](../../Tools/AgentHarness/test/test_harness_end_to_end.mjs) | 15 | 14 | `start` (dòng 24), `stop` (dòng 32), `request` (dòng 38) |
| [test_javascript_rules_scanner.mjs](../../Tools/AgentHarness/test/test_javascript_rules_scanner.mjs) | 4 | 4 | `writeFiles` (dòng 13), `withFixture` (dòng 21), `scanFixture` (dòng 31) |
| [test_orchestration.mjs](../../Tools/AgentHarness/test/test_orchestration.mjs) | 66 | 65 | `alwaysAlive` (dòng 42), `fixtureRoot` (dòng 46), `httpFixture` (dòng 52) |
| [test_project_stacks.mjs](../../Tools/AgentHarness/test/test_project_stacks.mjs) | 16 | 15 | `metaText` (dòng 19), `temp` (dòng 23), `put` (dòng 29) |
| [test_user_experience_endpoints.mjs](../../Tools/AgentHarness/test/test_user_experience_endpoints.mjs) | 27 | 27 | `policyPath` (dòng 19), `request` (dòng 30), `fixture` (dòng 59) |

### Đóng gói và clean-room

| Tệp | Hàm, phương thức | Thiếu đầu khai báo | Ví dụ (tối đa 3) |
|---|---:|---:|---|
| [clean_room_smoke_test.mjs](../../Tools/AgentHarness/scripts/clean_room_smoke_test.mjs) | 6 | 5 | `verifyManifest` (dòng 11), `visit` (dòng 14), `removeTempDir` (dòng 51) |
| [package_windows.mjs](../../Tools/AgentHarness/scripts/package_windows.mjs) | 5 | 4 | `packageFiles` (dòng 30), `walk` (dòng 32), `isWithin` (dòng 53) |

### AIControlPlane

| Tệp | Hàm, phương thức | Thiếu đầu khai báo | Ví dụ (tối đa 3) |
|---|---:|---:|---|
| [log_owner_dialogue.mjs](../../Tools/AIControlPlane/log_owner_dialogue.mjs) | 7 | 4 | `formatOffsetTimestamp` (dòng 33), `pad` (dòng 34), `sleepSync` (dòng 48) |
| [scan_javascript_rules.mjs](../../Tools/AIControlPlane/scan_javascript_rules.mjs) | 26 | 25 | `isFile` (dòng 19), `baselineRoot` (dòng 28), `sourceFiles` (dòng 40) |
| [scan_secrets.mjs](../../Tools/AIControlPlane/scan_secrets.mjs) | 6 | 3 | `isPlaceholder` (dòng 68), `looksLikeLabel` (dòng 75), `entropy` (dòng 85) |

### Công cụ đi kèm skill

| Tệp | Hàm, phương thức | Thiếu đầu khai báo | Ví dụ (tối đa 3) |
|---|---:|---:|---|
| [agent-orchestrate/scripts/assignment_grant.mjs](../../.agents/skills/agent-orchestrate/scripts/assignment_grant.mjs) | 16 | 15 | `requireRule` (dòng 32), `isArgonRetired` (dòng 40), `resolveArgonModel` (dòng 46) |
| [agent-orchestrate/scripts/codex_turn.mjs](../../.agents/skills/agent-orchestrate/scripts/codex_turn.mjs) | 8 | 7 | `checkedPath` (dòng 14), `checkLaneTree` (dòng 25), `atomicWrite` (dòng 36) |
| [agent-orchestrate/scripts/company_merge.mjs](../../.agents/skills/agent-orchestrate/scripts/company_merge.mjs) | 43 | 42 | `hash` (dòng 12), `time` (dòng 13), `registryKey` (dòng 14) |
| [agent-orchestrate/scripts/manage_virtual_branch.mjs](../../.agents/skills/agent-orchestrate/scripts/manage_virtual_branch.mjs) | 20 | 20 | `fail` (dòng 61), `norm` (dòng 66), `sha256File` (dòng 70) |
| [agent-orchestrate/scripts/new_codex_thread.mjs](../../.agents/skills/agent-orchestrate/scripts/new_codex_thread.mjs) | 0 | 0 | — |
| [agent-orchestrate/scripts/resume_codex_thread.mjs](../../.agents/skills/agent-orchestrate/scripts/resume_codex_thread.mjs) | 0 | 0 | — |
| [agent-orchestrate/scripts/watchdog_runner.mjs](../../.agents/skills/agent-orchestrate/scripts/watchdog_runner.mjs) | 8 | 8 | `inferMarkerExitCode` (dòng 24), `killProcessTree` (dòng 43), `getFileSizeSafe` (dòng 61) |
| [agent-research/scripts/run_research.mjs](../../.agents/skills/agent-research/scripts/run_research.mjs) | 7 | 6 | `fail` (dòng 48), `isVerifiedReportOnDisk` (dòng 111), `checkOutput` (dòng 147) |
