# Báo cáo QA S4 Độc lập R3 (`FAIL`) — `reform-w0-gemini-turn-fix2`
- **QA Tester:** `codex:gpt-6.2-astra-high-qa` (`threadId: 01a23c68-156c-7b60-b8f0-a003d86549ce` · `readOnlyVerified: true`)
- **Candidate Revision:** `32e37bb817a9e3af191c309fd23fbe07e7f6667df90ec3da5ee8b6d885cc556e`

**QA-W0-R3-01 (`TIER_B/C`):** Tại dòng 200–205 của `gemini_turn.mjs`, `RESOLV_SNAPSHOT="/tmp/.ah-resolv-$"` dùng đường dẫn cố định dùng chung trên `/tmp`. Khi hai lượt chạy chồng nhau trên cùng distro WSL2, một lượt có thể xóa `/tmp/.ah-resolv-$` trước khi lượt kia kiểm `-s` và chép vào `/mnt/wsl/resolv.conf`, làm mất DNS sau `remount,ro /mnt`. Đồng thời cập nhật dòng C80 trong `BRANCH_HANDOFF.md` khớp đúng tổng số dòng tệp.

QA_VERDICT: QA_FAIL
