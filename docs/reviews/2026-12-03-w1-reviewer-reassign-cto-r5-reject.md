# Báo cáo Domain CTO S5 R5 — `reform-w1-reviewer-reassign`
- **Domain CTO:** `codex:gpt-6.2-sol-xhigh-cto` (`threadId: 01a23bc1-f4a5-7320-840e-3d572df08200` · `readOnlyVerified: true`)
- **Candidate Revision:** `7a06a75113da0393c46caeea0908eb06ad6aa80bf5e228dfb33ee204f7237363`
- **Findings:**
  - `CTO-R5-01` (`Required · TIER_C`): Cưỡng chế độc lập `provider:model` đã chuẩn hóa giữa reviewer mới với toàn bộ `authorLineage` (gồm cả model nhánh tác giả) và với các reviewer khác (`qa` / `ctos`), không chỉ so chuỗi chữ thường thô trong `checkGrant`, trước khi xoay khóa.
  - `G4`: Dùng đúng nguyên bản byte của R1 (`de02bda4605c2a213bb1dc382c549955573ef6ee4ad2057c3067e7e4ffbbdada`) khi tái hiện RED cho `F-01`/`F-02`, cùng snapshot R5 (`7a06a751...`) khi tái hiện RED cho `CTO-R5-01`.

CTO_VERDICT: CTO_REJECT
