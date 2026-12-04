# Hợp đồng tích hợp cải tổ Harness

`contractRevision: "v1"` · `OL-2026-12-03-A08..A12`

Wave 0 đóng băng tên trường, mã lỗi và thứ tự kiểm tra cho các lane 1A–1D và 2A–2B. Dấu thời gian trao đổi dùng ISO 8601 UTC. Giá trị chưa có bằng chứng dùng `null` hoặc trạng thái chưa xác minh tương ứng. Mã băm SHA-256 là 64 ký tự hex và được so sánh không phân biệt hoa thường.

## 1. Khả dụng model theo hồ sơ

```ts
type ModelAvailabilityStatus =
  | 'AVAILABLE' | 'POLICY_BLOCKED' | 'UNSUPPORTED_BY_ACCOUNT' | 'ENTITLEMENT_UNVERIFIED'

type CatalogModel = {
  modelId: string
  label: string
  supportedEfforts: string[]
  defaultEffort: string | null
  fastSupported: boolean
}

type CapabilitySnapshot = {
  schemaVersion: 2
  profileId: string
  provider: string
  transportKind: 'native' | 'windows_subsystem_linux' | 'app_server'
  workspaceIdentifier: string | null
  identityRevision: string
  snapshotRevision: string
  observedAtUtc: string
  validUntilUtc: string
  catalog: {
    source: string
    scope: string
    completeness: 'COMPLETE' | 'PARTIAL' | 'FAILED'
    models: CatalogModel[]
  }
  entitlement: {
    source: string
    status: 'VERIFIED' | 'UNVERIFIED' | 'FAILED'
    verifiedGroupDescriptions: string[]
    verifiedModelIdentifiers: string[]
    explicitlyRejectedModels?: string[]
    reasonCode: string | null
  }
}

type ModelChoice = {
  profileId: string
  provider: string
  providerLabel: string
  modelId: string
  label: string
  status: ModelAvailabilityStatus
  reasonCode: string
  reasonMessage: string | null
  efforts: Array<{
    value: string
    status: ModelAvailabilityStatus
    reasonCode: string
    fastStatus: ModelAvailabilityStatus
    fastReasonCode: string
  }>
  defaultEffort: string | null
  fastStatus: ModelAvailabilityStatus
  fastReasonCode: string
  snapshotRevision: string | null
  policyRevision: string
}
```

1. Discovery ghi danh mục Tầng 1 theo đúng transport, danh tính và workspace đang dùng. Nguồn Codex xác thực dùng `source: 'CODEX_MODEL_LIST'`, `scope: 'PROFILE_WORKSPACE'`. Chỉ xác nhận `COMPLETE` sau khi kiểm danh tính và đọc hết các trang. Antigravity dùng `AGY_MODELS` cho danh mục và `AGY_USAGE_GROUPS` cho nguồn quyền. Bên phát hành snapshot phải loại kết quả khi `identityRevision` đã đổi.
2. Tầng 2 kiểm ban, sunset, phân loại bảo mật, vai và effort. Một lần từ chối trả `POLICY_BLOCKED` trước khi xét dữ liệu quyền.
3. Tầng 3 xác minh hồ sơ, hạn snapshot và tính đầy đủ của danh mục. Với Codex, vắng khỏi danh mục workspace xác thực đầy đủ trả `UNSUPPORTED_BY_ACCOUNT` với `NOT_IN_AUTHENTICATED_CATALOG`. Với Antigravity, model có trong `agy models` nhưng vắng trong `agy usage` `command.data.groups` trả `ENTITLEMENT_UNVERIFIED` với `MISSING_FROM_USAGE_QUOTA_GROUP`. Khi nguồn quyền xác nhận từ chối, dùng `EXPLICIT_ENTITLEMENT_REJECTED`. Nhóm quota thiếu tên model chưa đủ bằng chứng từ chối quyền.
4. Selector dùng các effort thực sự có trong danh mục và được policy cho phép. Danh mục thiếu effort cho ra danh sách rỗng và `defaultEffort: null`. Nếu default của provider bị chặn, lấy effort đầu tiên còn lại theo thứ tự danh mục. Fast cần cả policy tại thời điểm giao việc và `fastSupported: true`.
5. Dữ liệu tài nguyên trả ở trường `quotaStatus` riêng, nhận `QUOTA_OK | WAIT_RESOURCE | QUOTA_THRESHOLD_BLOCKED`. Bên hiển thị và dispatcher giữ nguyên `ModelChoice.status` khi quota thay đổi. Khóa lựa chọn theo `(profileId, provider, modelId, effort, fastMode)`.

## 2. Business Graph, bằng chứng và niêm phong Pre-H1

Lane 1A sinh `business-graph.json` từ `BUSINESS_SPECIFICATION.md`. Ba workflow nhận `CURRENT | DESTINATION | TRANSITION`, lần lượt mô tả hành vi đã quan sát, đích đã duyệt và các bước chuyển đến đích.

`BusinessRequirementNode` có `reqId` dạng `REQ-*`, `workflow`, `domain`, `title`, `decisionRefs`, `planRef`, `authorityEvidence` (có thể `null`), `vcsKind`, `projectProfile`, `siblingPaths`, `codeRefs`, `testRefs` và `evidenceRefs`. Danh sách đường anh em dùng chung trong phân tích tác động đa hop. Giữ `relations.dependsOn`, `relations.constrains`, `relations.sharedContracts`, `scheduledAfter`, `supersededBy`, `supersedingOlId` và `designConstraintsToPreserve` khi có căn cứ. Hai trường dự án `vcsKind` và `projectProfile` mô tả dự án đích, có thể để `null` khi yêu cầu dùng chung.

| Chiều | Trường và ý nghĩa |
|---|---|
| Thẩm quyền | `authorityStatus`, ví dụ `OWNER_APPROVED` hoặc `PROPOSED_UNAPPROVED` |
| Vòng đời | `lifecycleStatus`, gồm `ACTIVE`, `DEFERRED`, `SUPERSEDED` |
| Lịch thực hiện | `schedulingStatus`, gồm `CURRENT_PHASE`, `FUTURE_PHASE` |
| Triển khai | `implementationStatus`, ví dụ `IN_PROGRESS` |
| Tích hợp | `integrationStatus`, ví dụ `PARTIAL_STUB` |
| Kiểm chứng | `verificationStatus`, ví dụ `PARTIAL` |

Mọi quyết định `DEFERRED` hoặc `SUPERSEDED` cần `authorityEvidence { olId, decisionKind, verbatimExcerpt, excerptSha256, targetKeywords, dispositionVerb }`. `targetKeywords` là danh sách chuỗi, các trường còn lại là chuỗi. `decisionKind` thuộc `APPROVAL | DECISION | CORRECTION | DIRECTION`. Chuẩn hóa xuống dòng thành LF và bỏ khoảng trắng ở hai đầu trích đoạn trước khi băm UTF-8. Đối chiếu trích đoạn trong đúng mục Owner, sau đó kiểm đối tượng và động từ xử lý. Trường hợp máy chưa kết luận được ngữ nghĩa cần bằng chứng Gate 7 độc lập.

| Chốt trước grant | Điều kiện |
|---|---|
| `ERR_MISSING_IMPACTED_REQ` | Thiếu yêu cầu `ACTIVE` và `CURRENT_PHASE` từ đồ thị tác động của `plannedFiles` và các miền liên quan |
| `ERR_FUTURE_SCOPE_CREEP` | Triển khai sớm mục `FUTURE_PHASE` khi Owner chưa mở mốc |
| `ERR_INVALID_OL_AUTHORITY` | Mục Owner vắng, sai loại quyết định, trích đoạn hoặc hash sai |
| `ERR_SEMANTIC_AUTHORITY_MISMATCH` | Trích đoạn có thật nhưng sai đối tượng hoặc quyết định xử lý |
| `ERR_PRESERVED_NO_REGRESSION_PLAN` | `PRESERVED_UNCHANGED` thiếu `baselineRef` hoặc `regressionCommand` |
| `NEEDS_SEMANTIC_GATE7_AUDIT` | Chờ đối chiếu ngữ nghĩa độc lập trước khi cấp grant |

Sau thực thi, kiểm `ERR_PRESERVED_MISSING_EXECUTION_LOG` nếu thiếu log hồi quy đúng revision, exit code và hash thực. Kiểm `ERR_ACTUAL_DIFF_UNCOVERED_REQ` nếu phân tích chiều ngược của `actualDiff` phát hiện yêu cầu chưa được bao phủ.

Gói bằng chứng schema v2 bắt buộc `evidenceClass` cho từng tiêu chí và giữ `requireAllVerifierKinds`. Các giá trị gồm `VALIDATOR_DETERMINISTIC_TEST`, `RUNTIME_SYSTEM_VERIFICATION`, `LIVE_LLM_BEHAVIOR_EVAL`, `GENERALIZATION_HELD_OUT_EVAL` và `OWNER_UAT_PENDING`. Sai lớp trả `ERROR_EVIDENCE_CLASS_MISMATCH`. Gói schema v1 có thể vắng trường này. `OWNER_UAT_PENDING` giữ trạng thái chờ Owner.

`PRE_H1_BOOTSTRAP_SUBTICKETS` gồm đúng `reform-w0-bootstrap`, `reform-w1-lane1a`, `reform-w1-lane1b`, `reform-w1-lane1c`, `reform-w1-lane1d`. Cờ bootstrap và giá trị `BOOTSTRAP_PRE_H1` cùng đi qua chốt allowlist. Neo khóa một chiều gồm `docs/architecture/business-graph.json`, dấu `agents/branches/.control/h1_governance_sealed.json` và hoạt động của `reform-h1-maintainer`, `reform-w2-*`, `reform-w3-*` trong receipt/state. Bất kỳ neo đã hình thành hoặc ticket ngoài allowlist đều trả `ERR_BOOTSTRAP_PERMANENTLY_SEALED`. Dấu seal lỗi đọc, lỗi định dạng hoặc thiếu `sealedAtUtc` trả `ERR_BOOTSTRAP_SEAL_CORRUPTED`. Chế độ thường đối chiếu SHA-256 đồ thị trên đĩa, thiếu hoặc lệch trả `ERR_BUSINESS_GRAPH_DRIFT`.

## 3. SQLite v29 → v30

Lane 1B tạo bản sao bằng `VACUUM INTO` rồi chạy `PRAGMA integrity_check` trên bản sao trước khi mở `BEGIN IMMEDIATE`. Trong giao dịch migration, dùng `addColumns()` dựa trên `PRAGMA table_info`, tạo ba bảng bằng `CREATE TABLE IF NOT EXISTS`, rồi nâng `PRAGMA user_version = 30` trước commit. Sao lưu và kiểm toàn vẹn phải thành công trước khi sửa schema.

| Bảng mới | Dữ liệu dùng giữa các lane |
|---|---|
| `lane_dependency_edges` | Dự án, lane phụ thuộc, lane/hợp đồng tiên quyết, revision cần có và trạng thái đã thỏa |
| `lane_resume_intents` | Dự án, lane, checkpoint revision, grant, định danh yêu cầu xác định và trạng thái claim. Khóa `UNIQUE(project_id, lane_id, checkpoint_revision, grant_id)` |
| `decision_records` | `predeclared_criteria_json`, `provenance_summary_json`, `verdict_kind` thuộc `APPROVE | REJECT_BOTH | ABSTAIN | ESCALATE`, `residual_risk`, `dissent_note` |

Mở rộng các bảng hiện hữu bằng cột nullable. Các cột định danh, nhãn, hash và JSON dùng `TEXT`, `envelope_version` dùng `INTEGER`.

| Bảng hiện hữu | Cột mở rộng |
|---|---|
| `messages` | `envelope_version`, `authority_level`, `content_sha256`, `business_graph_sha256`, `contract_revision`, `canonical_issue_id`, `sync_intent_id` |
| `audit_events`, `timeline_events` | `correlation_id`, `first_divergence_step_id`, `escape_gate`, `failure_family`, `canonical_failure_pattern_id`, `context_digest`, `business_graph_sha256`, `sync_intent_id` |
| `remediation_attempt_records` | `sync_intent_id`, `channel_kind`, `canonical_issue_id`, `issue_alias_json`, `event_sequence_json` |

`channel_kind` nhận `QA_REMEDIATION | COLLABORATION_DISPUTE`. Các lane tiếp tục dùng `verdicts` và `shadow_diffs` hiện hữu cho đối chứng và lưu lịch sử.

## 4. WAIT_DEPENDENCY và nhật ký hai kho

- `integration_receipt_bridge.mjs:recordIntegration` sở hữu một `BEGIN IMMEDIATE` để ghi `INTEGRATED`, cập nhật `edges` khớp hợp đồng/revision và sinh `intents` khi mọi điều kiện đã thỏa. Cạnh thiếu hoặc sai revision giữ lane ở `WAIT_DEPENDENCY`. Chu trình trả `ERR_DEPENDENCY_CYCLE_DETECTED`, giữ alias `ERR_WORKFLOW_DEPENDENCY_CYCLE` cho caller cũ.
- Coordinator tạo `deterministicIntentRequestId` ổn định từ định danh duy nhất của intent. Trong cùng `BEGIN IMMEDIATE`, tiến trình thắng `CLAIM` phải chèn `worker_runs.RESERVED` với `request_id = deterministicIntentRequestId`. Chỉ được `spawn()` sau khi giao dịch này commit. Retry tiếp tục theo trạng thái bền vững của intent và reservation.
- Ghi append-only `qa_verdict_events` và `remediation_attempt_events` bằng `eventId` và thứ tự nhân quả cố định. Dưới khóa grant, ghi bền vững intent `PREPARED` vào JSON, commit SQLite với cùng `sync_intent_id` và định danh sự kiện, rồi đóng dấu `COMMITTED` trong JSON.
- `reconcileCrossStoreLedger()` chạy trước cấp grant, merge, bridge và startup. Hợp nhất các sự kiện theo `eventId` để giữ `attemptCount`, `totalQaFails` và `distinctStrategies`. Tính `consecutiveQaFails` từ đuôi chuỗi verdict theo thứ tự nhân quả. Với `consumedByGrantId`, hợp `null` với giá trị đã ghi, giữ giá trị trùng nhau và từ chối hai giá trị khác nhau. Payload cùng `eventId` mà mâu thuẫn hoặc quyền tiêu lượt xung đột trả `ERR_LEDGER_DIVERGENCE`.

## 5. Khám phá chủ động và thống kê độ tin cậy

`--discover-unknown-patterns` quét trace từ `audit_events`, `timeline_events`, `verdicts`, `messages`, `remediation_attempt_records` và `BRANCH_MANIFEST.json`. Kết quả giữ đường dẫn bằng chứng cho sai lệch hoặc sự cố suýt xảy ra chưa có `canonical_failure_pattern_id`.

Vòng đời mẫu đi qua `DISCOVERED → VERIFIED → GENERALIZED → HARDENED → INDEPENDENTLY_VALIDATED_ON_NOVEL_CASE`. Mỗi bước cần bằng chứng tương ứng. Bước cuối cần ca mới ngoài tập đã dùng để phát hiện và sửa, do người kiểm độc lập xác nhận.

Báo cáo gắn `evidenceClass`, cỡ mẫu và `confidenceScope: 'BOUNDED_SCENARIO_SAMPLE_ONLY'`. `tokens_used IS NULL` hiển thị `NOT_MEASURED`. Tỷ lệ chỉ có nghĩa trên mẫu kịch bản đã đo.
