---
trigger: model_decision
description: "SC-01..16: viết code an toàn cho client, Dedicated Server và công cụ Node — kiểm input/RPC, kẹp giá trị, cooldown phía server, bí mật, chống dịch ngược, log. Đọc trước khi viết hoặc review code nhận dữ liệu từ client, mạng, file hay biến môi trường."
---
# Viết code an toàn (SC-01..16)

Luật dùng chung cho mọi agent. Canonical: `.agents/rules/secure-coding.md`. Owner cho tạo ở `OL-2026-11-13-C07`.

Phạm vi: code C# chạy trên client và Dedicated Server (DS), công cụ Node (`Tools/**`), backend. Bổ sung, không thay thế, `server-authority-and-security.md` (SA: ai quyết định gì) và `unity-networking-conventions.md` (UN: authority trong Fusion). SA/UN trả lời "ai được quyết"; file này trả lời "phía được quyết phải kiểm những gì trước khi tin".

**Nguồn gốc (SG-08):** các điều dưới đây là `GENERIC_BEST_PRACTICE` đã được ánh xạ vào thiết kế đã duyệt (kiến trúc §9.5, OD-21) và bài học có thật của repo (ghi ở từng điều). Tên API Fusion nêu trong file này phải được executor kiểm lại với SDK đang import theo UN-06 trước khi dùng.

## Giả định về kẻ tấn công (đọc trước)

```text
BẢN CLIENT LÀ CỦA KẺ TẤN CÔNG.
```

- Client build bằng Mono (`ProjectSettings.asset` → `scriptingBackend: Standalone: 0`, `REPOSITORY_VERIFIED` 2026-11-13). Mọi C# trong bản client đọc lại được gần như nguyên văn bằng dnSpy/ILSpy, sửa được và chạy lại được. IL2CPP hay obfuscation chỉ làm chậm, không ngăn.
- Kẻ tấn công thấy mọi gói tin client gửi và nhận, gửi được gói tùy ý với tần suất tùy ý, và gọi thẳng mọi HTTP API mà client biết địa chỉ.
- Vì vậy an toàn **không** được dựa vào: code client "không gọi tới", giao diện "không cho bấm", giá trị "client đã kiểm rồi", hay việc kẻ tấn công "không biết" tên RPC, tên trường, địa chỉ.

## SC-01 — Mọi dữ liệu từ ngoài tiến trình là không đáng tin

Nguồn không đáng tin: input và RPC từ client, tham số dòng lệnh, biến môi trường, body và header HTTP, webhook, file trên đĩa client, kết quả từ dịch vụ bên thứ ba. Phía authority kiểm **mọi** trường trước khi dùng: kiểu, khoảng giá trị, độ dài, tập giá trị cho phép (allowlist), và quyền của người gửi đối với đối tượng được nhắc tới.

Kiểm bằng allowlist (liệt kê cái được phép), không bằng denylist (liệt kê cái cấm). Ví dụ có thật: orchestrator chỉ nhận `level` nằm trong danh sách đã khai (test R13).

## SC-02 — Input di chuyển và hành động: kẹp trên server

Trong code đọc input của client phía authority (vd `GetInput` trong `FixedUpdateNetwork`):

- vector di chuyển phải được kẹp độ lớn về tối đa 1 trước khi nhân tốc độ;
- góc ngắm, chỉ số ô lưới, chỉ số slot phải kiểm trong khoảng hợp lệ;
- tốc độ, tầm, sát thương **không** lấy từ input; server tự tra từ dữ liệu của nó.

Bài học có thật: `PlayerControllerPhotonFusion` không kẹp `move` (SRC1, `CODEBASE_MAP.md` §9.12; OD-21).

## SC-03 — RPC và yêu cầu từ client

Mỗi RPC/yêu cầu client → authority phải có đủ:

1. **Nguồn hẹp nhất có thể, luôn khai tường minh.** `[Rpc]` không khai nguồn thì mặc định nhận từ mọi peer (`Fusion.Runtime.xml` của SDK 2.0.12 đang cài: "Default is RpcSources.All"). Object thuộc một người chơi (nhân vật của họ): chỉ người có Input Authority của object đó được gọi. Object của scene (quản lý wave, cửa hàng, lưới, nhà chính trong `Online_LevelN_Main`) không thuộc người chơi nào, nên RPC giới hạn theo Input Authority sẽ không client nào gọi được (theo đọc SDK của cross-audit 2026-11-13; `NEEDS_RUNTIME_VERIFICATION` bằng hai tiến trình thật). Với loại này chọn một trong hai và ghi lý do: (a) đặt RPC ý định trên object của người chơi, rồi authority gọi sang hệ thống của scene; hoặc (b) mở nguồn rộng hơn **và** bắt buộc nhận thông tin người gửi do runtime cung cấp, từ chối khi không xác định được người gửi.
2. **Danh tính lấy từ kết nối, không lấy từ tham số.** Không nhận `playerId`/`accountId` do client tự khai; lấy từ thông tin người gửi mà runtime cung cấp. Định danh người chơi của Fusion (`PlayerRef`) chỉ là số chỗ trong phiên và được dùng lại khi người khác vào: nó **không phải** `accountId`. Authority giữ bảng `PlayerRef → accountId`, điền lúc kiểm vé kết nối và xóa khi người chơi rời; mọi thao tác chạm dữ liệu durable tra qua bảng này (thiết kế, chưa code: `RK-009`).
3. **Kiểm quyền trên đối tượng:** item đó có thuộc người gửi không, ô đó có trong tầm không, người gửi còn sống và ở đúng pha của ván không.
4. **Kiểm trạng thái:** hành động có hợp lệ ở trạng thái hiện tại không (không mua khi wave đang chạy nếu luật game cấm, không dùng item đã hết).
5. **Giới hạn tần suất** theo SC-04.
6. **Từ chối im lặng và rẻ:** yêu cầu sai thì bỏ qua và đếm, không ném exception, không cấp phát lớn, không trả lời chi tiết giúp kẻ tấn công dò luật.

## SC-04 — Cooldown và giới hạn tần suất nằm ở authority

Mọi hành động lặp được (bắn, đặt/phá block, dùng item, mua, làm mới số dư, tạo phòng) phải có cooldown hoặc bộ đếm tần suất **do authority giữ**, tính theo tick hoặc đồng hồ của authority. Cooldown phía client chỉ để hiển thị.

Chỉ ngắt kết nối người chơi khi vượt ngưỡng rõ ràng và kéo dài (OD-21: không đá nhầm người bị dồn gói). Ngưỡng là quyết định sản phẩm: chưa có số được duyệt thì ghi `TBD`, không tự đặt (SA-08).

Bài học có thật: sandbox spawn đạn mỗi tick không cooldown (SRC1).

## SC-05 — Số học an toàn

Trước khi dùng một số đến từ ngoài hoặc từ phép tính có thể hỏng:

- `float`: từ chối `NaN` và vô cực (`float.IsFinite` hoặc tương đương) — một `NaN` lọt vào vị trí/HP sẽ lan ra mọi phép tính sau;
- số lượng, giá, chỉ số: từ chối giá trị ≤ 0 hoặc âm khi nghiệp vụ không cho; kiểm trần;
- phép nhân giá × số lượng: kiểm tràn trước khi nhân, hoặc dùng kiểu rộng hơn rồi kiểm trần;
- tiền và Gold: số nguyên, không `float`;
- chia: kiểm mẫu số khác 0.

Bài học có thật: `purchaseQuantity <= 0` không bị chặn ở cửa hàng offline; bài thi cửa hàng `Assets/Test` phải thêm kiểm `IsFinite`.

## SC-06 — Thứ tự kiểm rồi mới đổi trạng thái; không kiểm một nơi, dùng nơi khác

Kiểm mọi điều kiện xong mới bắt đầu đổi trạng thái; đã đổi thì đổi trọn hoặc hoàn lại trọn. Không trừ Gold rồi mới phát hiện kho đầy. Giá trị đã kiểm phải là giá trị được dùng: không kiểm một bản rồi đọc lại bản khác có thể đã đổi (lỗi kiểm-lúc-này-dùng-lúc-khác). Với dữ liệu durable ở backend, việc này phải nằm trong một giao dịch (`backend-api-and-payment.md` BE-05).

## SC-07 — Bí mật không bao giờ nằm trong bản client, trong repo, trong log

- Bí mật = mật khẩu, token dịch vụ, khóa ký, chuỗi kết nối DB, khóa PayOS, secret của Photon Custom Auth, khóa HMAC của `ConnectionToken`.
- Bí mật chỉ đến tiến trình qua biến môi trường hoặc file ngoài repo, chỉ ở phía server. Thiếu bí mật bắt buộc thì tiến trình **từ chối khởi động** (fail-closed), không chạy ở chế độ "không kiểm". Bài học có thật: orchestrator cũ `if (!orchestratorToken) return true`.
- Thứ client buộc phải biết (Photon AppId, địa chỉ backend công khai) **không giữ kín được** trước người có bản client; không dựng an toàn trên việc giấu chúng. Dù vậy agent vẫn không chép giá trị AppId thật vào tài liệu, log, handoff hay sổ lời owner (`owner-dialogue-log.md` OL-03); chặn người lạ dùng AppId là việc của Custom Authentication.
- So sánh bí mật bằng phép so thời gian hằng (vd `crypto.timingSafeEqual` trên hai buffer cùng độ dài), không dùng `===`. `REPORT`: orchestrator hiện so thường; chấp nhận được khi chỉ nghe `127.0.0.1`, phải sửa trước khi ra mạng.
- Bí mật đã từng vào lịch sử VCS coi như đã lộ: phải đổi (rotate), không chỉ xóa dòng. `REPORT`: chuỗi kết nối Atlas ở cs:301.
- Chạy `node Tools/AIControlPlane/scan-secrets.mjs` trước khi báo done với task chạm config, công cụ Node, hoặc code khởi động.

## SC-08 — Code chỉ dành cho server không được nằm trong bản client

Bản client không được chứa: logic xác thực vé, khóa và thuật toán ký, lời gọi tới orchestrator hay API nội bộ của backend, token dịch vụ, bảng tỉ lệ rơi đồ/phần thưởng mà client không cần để hiển thị, công cụ debug và lệnh cheat.

Cách làm trong repo này: bọc bằng `#if UNITY_SERVER` (đã dùng ở `Assets/Scripts/PhotonScripts/Server/DedicatedServerStatusReporter.cs`), và khi lượng code server lớn lên thì tách assembly riêng chỉ đưa vào build server. Tách assembly là thay đổi cấu trúc ⇒ task LỚN, cần owner duyệt.

**Cấm:** trong một class có mặt ở cả bản server lẫn bản client, không đặt khối `#if UNITY_SERVER` / `#if !UNITY_SERVER` bao quanh property `[Networked]`, hàm `[Rpc]`, hay field được serialize (`[SerializeField]`, field public). Hai bản build phải có cùng danh sách state mạng, cùng danh sách RPC và cùng dữ liệu serialize; lệch nhau thì hai bên đọc sai dữ liệu của nhau (cross-audit 2026-11-13 đọc trình sinh mã của Fusion: thứ tự state và RPC được đánh số lúc biên dịch; chưa có bằng chứng runtime của dự án). Chỉ bọc **thân hàm** và biến C# thuần không serialize, hoặc tách hẳn sang class chỉ có ở server.

Kiểm: executor kiểm tĩnh (khối `#if`, cấu hình assembly). Soi bản client **vừa build mới** để xác nhận code chỉ-server không nằm trong đó là bước `OWNER-ONLY` sau khi owner build; bản build cũ trên đĩa không chứng minh gì (`FILE EXISTS != PRODUCTION BEHAVIOR EXISTS`).

Điều này **không** thay thế SC-01..06: kẻ tấn công vẫn đoán được luật bằng thử sai. Nó chỉ lấy đi bản đồ.

## SC-09 — Log và thông báo lỗi

- Không log bí mật, token, header `Authorization`, mật khẩu, chuỗi kết nối, nội dung thanh toán đầy đủ. Log định danh ngắn (id phiên, 6 ký tự cuối) khi cần đối chiếu.
- Không trả cho client: stack trace, đường dẫn file, câu truy vấn, tên bảng, phiên bản thư viện. Client nhận mã lỗi ổn định; chi tiết nằm ở log server.
- Dữ liệu client đưa vào log phải được cắt độ dài và thay ký tự xuống dòng, để không giả được dòng log. Đã làm ở `PhotonSessionBootstrap` (thay CR/LF trong `ErrorMessage`).
- Log lỗi phải đủ để chẩn đoán: kèm lý do, không chỉ tên kiểu lỗi (bài học R14 và góp ý 2 của review G0-PRE).

## SC-10 — Hỏng thì đóng, không mở

Khi không kiểm được (backend không trả lời, token không đọc được, cấu hình thiếu): từ chối hành động. Không có nhánh "tạm cho qua". Mọi `catch` phải hoặc xử lý được, hoặc ghi log có lý do rồi từ chối; không nuốt lỗi.

## SC-11 — Giới hạn tài nguyên cho mọi thứ kẻ tấn công điều khiển được

Mọi vòng lặp, bộ đệm, danh sách, body, số kết nối, số phiên mà dữ liệu ngoài quyết định kích thước đều phải có trần cứng và hành vi rõ khi chạm trần. Đã làm: orchestrator giới hạn body, trần số ván, kiểm RAM trước khi spawn (PRE-6). Không cấp phát theo con số client gửi lên.

## SC-12 — Code client chạy nhầm trên server và ngược lại

DS chạy headless: không camera, không UI, không input cục bộ. Trước khi một script vào scene online, trả lời: nó có chạy trên DS không, và nếu có thì nó làm gì ở đó. Script tự gắn bằng `RuntimeInitializeOnLoadMethod` chạy ở **mọi** tiến trình. `REPORT`: `ShopInputHandler`, `PlayerInteractionController` tự gắn trên DS.

## SC-13 — Ngẫu nhiên và thời gian

Kết quả có giá trị (rơi đồ, chí mạng, phần thưởng) do authority tung, bằng nguồn ngẫu nhiên client không đoán và không điều khiển được. Mã thông báo, id phiên, nonce dùng bộ sinh ngẫu nhiên mật mã (`crypto.randomBytes`/`randomUUID`), không dùng `Math.random`. Authority không tin đồng hồ của client.

## SC-14 — Thư viện bên thứ ba

Không thêm package/dependency khi owner chưa duyệt (`AGENTS.md` §1). Dependency đã duyệt phải ghim phiên bản chính xác và có lockfile được version; chi tiết ở `backend-api-and-payment.md` BE-12. Orchestrator hiện **không có dependency ngoài** (`REPOSITORY_VERIFIED`: `package.json` không có `dependencies`) — giữ như vậy khi có thể.

## SC-15 — Ca lạm dụng là một phần của tiêu chí nghiệm thu

Task VỪA/LỚN có đường dữ liệu từ client hoặc từ mạng phải ghi trong plan ít nhất một ca lạm dụng đo được cho mỗi đường (CE-09), theo `.claude/handoff/security-abuse-checklist.md`, và báo cáo cuối phải ghi kết quả từng ca: đã chạy, hay `NEEDS_RUNTIME_VERIFICATION`. Ca mẫu đã có: kiến trúc §9.5.5 T-01..T-10.

## SC-16 — Cách dùng luật này

- Áp cho code **đang viết hoặc sửa** trong task. Không phải giấy phép quét và sửa hàng loạt code cũ (cùng tinh thần SA-09); lỗ hổng thấy ngoài phạm vi → `REPORT ONLY` + thêm vào `docs/RISK_REGISTER.md` (`risk-register.md`).
- Không sửa 17 script sandbox Photon (OD-34); bài học từ chúng áp cho code port mới.
- Vi phạm SC ở code trong phạm vi task là finding theo `code-audit.md`: SC-01..08, SC-10 trên đường có giá trị (HP, Gold, item, thanh toán, xác thực) tối thiểu `Required`.
- Máy quét (`scan-csharp-rules.mjs` nhóm SC, `scan-secrets.mjs`) chỉ đánh dấu chỗ cần người đọc; sạch máy quét không chứng minh code an toàn. Dòng nhóm SC đã được người đọc và xác nhận đúng có thể tắt bằng chú thích `// sc-scan: allow SC-xx <lý do>` trên chính dòng đó hoặc dòng ngay trên; reviewer đọc mọi chú thích tắt mới xuất hiện trong thay đổi, chú thích không có lý do không có hiệu lực.
