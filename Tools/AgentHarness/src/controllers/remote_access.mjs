/**
 * Quản lý truy cập Remote từ Tailscale và LAN, lọc Host và cung cấp dữ liệu mã QR.
 * Khi máy chủ chính chỉ lắng nghe trên máy Owner, mở máy chủ phụ để nhận kết nối Remote.
 */
import plainTransport from 'node:http';
import { isIPv4 } from 'node:net';
import os from 'node:os';

/** Tạo bộ điều khiển Remote và listener phụ.
 * @param {object} options Cấu hình máy chủ, engine, handler và tiện ích hệ thống.
 * @param {object} options.server Listener HTTP chính.
 * @param {object} options.engine Xác thực Owner và chuẩn bị đăng nhập Remote.
 * @param {Function} options.serveRequest Handler dùng chung, listener phụ truyền `true` ở đối số thứ ba.
 * @param {object} [options.system] Cung cấp hộp thoại và danh sách card mạng.
 * @param {Function} options.createListener Tạo listener theo cấu hình TLS chung.
 * @param {boolean} options.tlsEnabled Cho biết cả hai listener dùng HTTPS.
 * @returns {object} Trạng thái và thao tác quản lý Remote.
 */
export function createRemoteAccessController({ server, engine, serveRequest, system,
  createListener = (handler) => plainTransport.createServer(handler), tlsEnabled = false }) {
  const remoteWebAccess = { enabled: false, companion: null };
  let remoteChange = Promise.resolve();
  let shuttingDown = false;

  /** Tạo trạng thái Remote gồm phạm vi bind, URL có thể dùng và mã QR nếu đã bật.
   * @returns {object} Trạng thái hiển thị cho panel Remote Access.
   */
  function getStatus() {
    const primary = server.address();
    const companion = remoteWebAccess.companion?.address();
    const scheme = tlsEnabled ? 'https://' : 'http://';
    const localUrl = primary?.port ? scheme + '127.0.0.1:' + primary.port : null;
    const remotePort = companion?.port ?? primary?.port;
    const urls = remoteWebAccess.enabled && remotePort ? discoverRemoteUrls({
      port: remotePort, networkInterfaces: system?.networkInterfaces?.(), tlsEnabled,
    }) : { preferredUrl: null, tailscaleUrls: [], lanUrls: [] };
    const { preferredUrl, tailscaleUrls, lanUrls } = urls;
    const bindScope = isCompanionActive() || ['0.0.0.0', '::'].includes(primary?.address) ? 'all_interfaces' : 'loopback_only';
    return {
      ok: true, enabled: remoteWebAccess.enabled, bindScope, preferredUrl, tailscaleUrls, lanUrls, localUrl, tlsEnabled,
      qrSvg: preferredUrl ? buildQrSvgModel(preferredUrl) : null,
      pwaInstructions: 'Kết nối điện thoại với Tailscale hoặc mạng LAN tin cậy, quét mã QR và đăng nhập bằng khóa Owner trong tệp owner_local_secret.key. Khi đã vào Harness, chọn “Thêm vào màn hình chính” trong menu trình duyệt.',
    };
  }

  /** Đóng máy chủ phụ dùng cho Remote và các kết nối của nó.
   * @param {import('node:http').ServerResponse|undefined} response Phản hồi của yêu cầu tắt Remote, nếu có.
   * @returns {Promise<void>} Thường chờ máy chủ phụ đóng. Nếu yêu cầu đến từ máy chủ phụ, hàm trả ngay để gửi hết phản hồi rồi mới đóng kết nối đó.
   * Promise báo lỗi nếu lần đóng đang được chờ thất bại. Với yêu cầu từ máy chủ phụ, lỗi đóng sau khi gửi phản hồi được bỏ qua.
   */
  function stopCompanion(response) {
    const companion = remoteWebAccess.companion;
    remoteWebAccess.companion = null;
    if (!companion) return Promise.resolve();
    const requestSocket = response?.req.socket;
    const onCompanion = requestSocket && companion.sockets.get(socketIdentity(requestSocket)) === requestSocket;
    const closed = new Promise((resolve, reject) => {
      companion.close((error) => error ? reject(error) : resolve());
    });
    if (onCompanion) {
      // Harness gửi hết phản hồi tắt Remote trước khi kết thúc socket của yêu cầu này.
      response.setHeader('Connection', 'close');
      // Đóng các socket khác, nhưng giữ socket đang gửi phản hồi tắt Remote.
      for (const socket of companion.sockets.values()) {
        if (socket !== requestSocket) socket.destroy();
      }
      response.once('finish', () => requestSocket.end());
      // Callback đóng listener còn chờ socket này. Chờ ở đây sẽ giữ lại chính phản hồi đang cần gửi.
      closed.catch(() => {});
      return Promise.resolve();
    }
    // Đóng mọi socket còn lại để companion.close có thể hoàn tất.
    for (const socket of companion.sockets.values()) socket.destroy();
    return closed;
  }

  /** Ghép socket TCP ban đầu với socket TLS bao ngoài trên cùng kết nối. */
  function socketIdentity(socket) {
    return socket.remoteAddress + ':' + socket.remotePort;
  }

  /** Tạo listener phụ dùng chung handler và theo dõi các kết nối kể cả trước khi bắt tay TLS.
   * @returns {import('node:http').Server} Máy chủ phụ chưa bắt đầu lắng nghe.
   */
  function createCompanion() {
    const companion = createListener((request, reply) => serveRequest(request, reply, true));
    companion.sockets = new Map();
    /** Sau khi bắt tay, giữ socket TLS để phản hồi yêu cầu tắt Remote trước khi đóng. */
    function trackSocket(socket) {
      const identity = socketIdentity(socket);
      companion.sockets.set(identity, socket);
      socket.once('close', () => {
        if (companion.sockets.get(identity) === socket) companion.sockets.delete(identity);
      });
    }
    companion.on('connection', trackSocket);
    if (tlsEnabled) companion.on('secureConnection', trackSocket);
    return companion;
  }

  /** Mở listener phụ trên mọi địa chỉ mạng với một cổng trống.
   * @param {import('node:http').Server} companion Máy chủ phụ cần mở.
   * @returns {Promise<void>} Hoàn tất khi máy chủ bắt đầu lắng nghe.
   * @throws {Error} Khi listener không mở được.
   */
  function listenCompanion(companion) {
    return new Promise((resolve, reject) => {
      companion.once('error', reject);
      companion.listen({ port: 0, host: '0.0.0.0' }, () => {
        companion.off('error', reject);
        // Giữ listener lỗi sau khi mở cổng để lỗi socket lúc vận hành không gây crash tiến trình.
        companion.on('error', () => {});
        resolve();
      });
    });
  }

  /** Kiểm tra lựa chọn bật/tắt rồi đưa yêu cầu vào hàng chờ. Khi tới lượt, kiểm tra máy chủ có đang đóng và xác thực Owner.
   * Khi bật, mở listener phụ nếu máy chủ chính chưa nghe trên mọi địa chỉ.
   * @param {string} token Token cần xác thực.
   * @param {object} options Lựa chọn bật hoặc tắt Remote.
   * @param {boolean} options.enabled Có cho phép truy cập từ xa hay không.
   * @param {import('node:http').ServerResponse|undefined} response Phản hồi hiện tại khi tắt Remote.
   * @returns {object|Promise<object>} Trạng thái Remote hoặc phản hồi lỗi.
   * Promise báo lỗi nếu lượt xử lý gặp lỗi khi đổi trạng thái hoặc đóng máy chủ phụ.
   */
  function setEnabled(token, { enabled }, response) {
    if (typeof enabled !== 'boolean') return { ok: false, status: 400, error: 'ERR_INVALID_REMOTE_WEB_ACCESS' };
    // Xếp hàng để lần bật sau không mở listener mới khi lần tắt trước còn đổi trạng thái.
    const change = remoteChange.then(async () => {
      if (shuttingDown) return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_CLOSING' };
      const auth = engine.requireOwner(token);
      if (!auth.ok) return auth;
      const wasEnabled = remoteWebAccess.enabled;
      if (enabled && !wasEnabled) {
        const primary = server.address();
        if (!primary?.port) return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_NOT_LISTENING' };
        engine.prepareRemoteLogin();
        if (!['0.0.0.0', '::'].includes(primary.address)) {
          const companion = createCompanion();
          try {
            await listenCompanion(companion);
          } catch {
            return { ok: false, status: 503, error: 'ERR_REMOTE_WEB_BIND_FAILED' };
          }
          remoteWebAccess.companion = companion;
        }
      }
      remoteWebAccess.enabled = enabled;
      if (!enabled) {
        engine.revokeRemoteSessions?.({ actorUsername: auth.session.username });
        await stopCompanion(response);
      }
      try { return getStatus(); }
      catch (error) {
        if (enabled && !wasEnabled) {
          remoteWebAccess.enabled = false;
          await stopCompanion(response);
        }
        throw error;
      }
    });
    // Trả lỗi cho yêu cầu hiện tại và cho phép yêu cầu kế tiếp tiếp tục qua hàng đợi.
    remoteChange = change.catch(() => {});
    return change;
  }

  /** Cho biết Owner đã bật Remote Access hay chưa.
   * @returns {boolean} Trạng thái bật Remote.
   */
  function isEnabled() {
    return remoteWebAccess.enabled;
  }

  /** Cho biết listener Remote phụ có đang tồn tại hay không.
   * @returns {boolean} Trạng thái của listener phụ.
   */
  function isCompanionActive() {
    return remoteWebAccess.companion !== null;
  }

  let closing;
  /** Ngăn thay đổi mới và đóng listener phụ sau khi thao tác đang xếp hàng kết thúc.
   * @returns {Promise<void>} Hoàn tất sau khi listener phụ và socket đã đóng.
   * @throws {Error} Khi listener phụ không thể đóng.
   */
  function close() {
    shuttingDown = true;
    closing ??= remoteChange.then(() => {
      remoteWebAccess.enabled = false;
      return stopCompanion();
    });
    return closing;
  }

  return { getStatus, setEnabled, isEnabled, isCompanionActive, close };
}

const QR_L_VERSIONS = [
  { dataCodewords: 19, eccCodewords: 7 },
  { dataCodewords: 34, eccCodewords: 10 },
  { dataCodewords: 55, eccCodewords: 15 },
  { dataCodewords: 80, eccCodewords: 20 },
];

/** Đóng gói byte UTF-8 thành codeword dữ liệu QR, gồm terminator và byte đệm.
 * @param {Uint8Array} payloadBytes Nội dung cần mã hóa.
 * @param {number} dataCodewordCapacity Sức chứa tính bằng số byte dữ liệu.
 * @returns {number[]} Các codeword trước khi thêm byte sửa lỗi.
 */
function qrData(payloadBytes, dataCodewordCapacity) {
  const bitValues = [];
  /** Thêm các bit thấp của giá trị vào luồng theo thứ tự từ bit cao xuống.
   * @param {number} bitValue Giá trị cần ghi.
   * @param {number} bitCount Số bit cần lấy.
   */
  const appendBits = (bitValue, bitCount) => {
    // Ghi từng bit từ vị trí cao xuống thấp để giữ đúng thứ tự của dữ liệu mã QR.
    for (let bitPosition = bitCount - 1; bitPosition >= 0; bitPosition--) {
      bitValues.push((bitValue >>> bitPosition) & 1);
    }
  };
  appendBits(0b0100, 4);
  appendBits(payloadBytes.length, 8);
  // Mỗi byte UTF-8 của nội dung QR được nối vào luồng dưới dạng đủ 8 bit.
  // Nối từng byte UTF-8 của nội dung QR vào luồng bit theo đúng thứ tự.
  for (const payloadByte of payloadBytes) appendBits(payloadByte, 8);
  appendBits(0, Math.min(4, dataCodewordCapacity * 8 - bitValues.length));
  appendBits(0, (8 - bitValues.length % 8) % 8);

  const dataCodewords = [];
  // Gom các bit từ đầu luồng thành từng nhóm 8 để tạo byte đưa vào mã QR.
  for (let bitOffset = 0; bitOffset < bitValues.length; bitOffset += 8) {
    dataCodewords.push(bitValues.slice(bitOffset, bitOffset + 8)
      .reduce((byteValue, bitValue) => byteValue * 2 + bitValue, 0));
  }
  // Luân phiên hai byte đệm đến khi số byte đạt đúng sức chứa của phiên bản QR đã chọn.
  for (let paddingCodewordIndex = 0; dataCodewords.length < dataCodewordCapacity; paddingCodewordIndex++) {
    dataCodewords.push(paddingCodewordIndex % 2 === 0 ? 0xec : 0x11);
  }
  return dataCodewords;
}

/** Nhân hai giá trị trong trường GF(256) dùng để tạo byte sửa lỗi Reed–Solomon.
 * @param {number} multiplicand Byte thứ nhất.
 * @param {number} multiplier Byte thứ hai.
 * @returns {number} Byte tích theo đa thức của mã QR.
 */
function qrFieldMultiply(multiplicand, multiplier) {
  let product = 0;
  // Xử lý multiplier từ bit thấp lên; mỗi bit 1 cộng multiplicand vào tích bằng XOR.
  while (multiplier !== 0) {
    if (multiplier & 1) product ^= multiplicand;
    multiplier >>>= 1;
    multiplicand = (multiplicand << 1) ^ (multiplicand & 0x80 ? 0x11d : 0);
  }
  return product;
}

// Mã QR kèm byte sửa lỗi Reed–Solomon để điện thoại đọc được khi một phần hình bị che.
function qrCorrection(dataCodewords, correctionDegree) {
  let generatorPolynomial = [1];
  // Mỗi lượt nhân đa thức hiện tại với một thừa số để tạo đủ hệ số sửa lỗi Reed–Solomon.
  for (let correctionTermIndex = 0, rootOfUnity = 1; correctionTermIndex < correctionDegree;
    correctionTermIndex++, rootOfUnity = qrFieldMultiply(rootOfUnity, 2)) {
    const nextPolynomial = new Array(generatorPolynomial.length + 1).fill(0);
    // Chuyển từng hệ số cũ sang đa thức mới và đưa tích với rootOfUnity vào vị trí kế bên.
    for (let coefficientIndex = 0; coefficientIndex < generatorPolynomial.length; coefficientIndex++) {
      nextPolynomial[coefficientIndex] ^= generatorPolynomial[coefficientIndex];
      nextPolynomial[coefficientIndex + 1] ^= qrFieldMultiply(generatorPolynomial[coefficientIndex], rootOfUnity);
    }
    generatorPolynomial = nextPolynomial;
  }
  const workingRemainder = [...dataCodewords, ...new Array(correctionDegree).fill(0)];
  // Lần lượt lấy từng byte dữ liệu làm hệ số đầu để chia đa thức và tính phần dư sửa lỗi.
  for (let dataCodewordIndex = 0; dataCodewordIndex < dataCodewords.length; dataCodewordIndex++) {
    const leadingFactor = workingRemainder[dataCodewordIndex];
    // Áp dụng từng hệ số đa thức sinh lên các vị trí phần dư bắt đầu từ byte hiện tại.
    for (let coefficientIndex = 0; coefficientIndex < generatorPolynomial.length; coefficientIndex++) {
      workingRemainder[dataCodewordIndex + coefficientIndex] ^=
        qrFieldMultiply(generatorPolynomial[coefficientIndex], leadingFactor);
    }
  }
  return workingRemainder.slice(dataCodewords.length);
}

/**
 * Sinh dữ liệu mã QR (mức sửa lỗi L, tối đa 78 byte UTF-8) để trình duyệt vẽ SVG thuần không cần thư viện ngoài.
 */
export function buildQrSvgModel(text) {
  if (typeof text !== 'string') throw new TypeError('QR payload must be a string');
  const payloadBytes = Buffer.from(text, 'utf8');
  const qrVersionIndex = QR_L_VERSIONS.findIndex(({ dataCodewords }) => payloadBytes.length <= dataCodewords - 2);
  if (qrVersionIndex < 0) throw new RangeError('QR payload exceeds 78 bytes');
  const { dataCodewords: dataCodewordCapacity, eccCodewords: correctionCodewordCount } = QR_L_VERSIONS[qrVersionIndex];
  const dataCodewords = qrData(payloadBytes, dataCodewordCapacity);
  const qrCodewords = [...dataCodewords, ...qrCorrection(dataCodewords, correctionCodewordCount)];
  const size = 21 + qrVersionIndex * 4;
  const modules = Array.from({ length: size }, () => new Array(size).fill(null));
  /** Ghi trạng thái tối/sáng vào ô có tọa độ cột và hàng đã cho.
   * @param {number} columnIndex Cột của ô trong ma trận.
   * @param {number} rowIndex Hàng của ô trong ma trận.
   * @param {boolean} isDarkModule `true` nếu ô cần tô đen.
   */
  const setModule = (columnIndex, rowIndex, isDarkModule) => {
    modules[rowIndex][columnIndex] = isDarkModule;
  };

  // Tạo hai đường nhịp xen kẽ đen trắng dọc cột 6 và ngang hàng 6 để máy quét căn lưới.
  for (let moduleIndex = 0; moduleIndex < size; moduleIndex++) {
    setModule(6, moduleIndex, moduleIndex % 2 === 0);
    setModule(moduleIndex, 6, moduleIndex % 2 === 0);
  }

  // Vẽ mẫu định vị ở ba góc: trên trái, trên phải và dưới trái.
  for (const [centerColumn, centerRow] of [[3, 3], [size - 4, 3], [3, size - 4]]) {
    // Xét chín hàng quanh tâm mẫu định vị, từ độ lệch -4 đến 4.
    for (let rowOffset = -4; rowOffset <= 4; rowOffset++) {
      // Xét chín cột của hàng hiện tại và tô vòng theo khoảng cách tới tâm.
      for (let columnOffset = -4; columnOffset <= 4; columnOffset++) {
        const columnIndex = centerColumn + columnOffset;
        const rowIndex = centerRow + rowOffset;
        const layerDistance = Math.max(Math.abs(columnOffset), Math.abs(rowOffset));
        if (columnIndex >= 0 && rowIndex >= 0 && columnIndex < size && rowIndex < size) {
          setModule(columnIndex, rowIndex, layerDistance !== 2 && layerDistance !== 4);
        }
      }
    }
  }

  if (qrVersionIndex > 0) {
    const alignmentCenterIndex = size - 7;
    // Mã từ phiên bản 2 trở đi có một mẫu căn chỉnh ở góc dưới phải; đi qua năm hàng của mẫu.
    for (let rowOffset = -2; rowOffset <= 2; rowOffset++) {
      // Đi qua năm cột của hàng hiện tại và để vành giữa thành ô sáng.
      for (let columnOffset = -2; columnOffset <= 2; columnOffset++) {
        setModule(alignmentCenterIndex + columnOffset, alignmentCenterIndex + rowOffset,
          Math.max(Math.abs(columnOffset), Math.abs(rowOffset)) !== 1);
      }
    }
  }

  const formatInformationLevelLMaskZero = 0x77c4;
  /** Đọc một bit của mẫu thông tin mức sửa lỗi L và mặt nạ 0.
   * @param {number} bitIndex Vị trí bit cần đọc.
   * @returns {boolean} Bit cần đặt trên ma trận QR.
   */
  const readFormatInformationBit = bitIndex => Boolean((formatInformationLevelLMaskZero >>> bitIndex) & 1);
  // Đặt sáu bit đầu dọc cột 8 cạnh mẫu định vị trên trái.
  for (let bitIndex = 0; bitIndex <= 5; bitIndex++) {
    setModule(8, bitIndex, readFormatInformationBit(bitIndex));
  }
  setModule(8, 7, readFormatInformationBit(6));
  setModule(8, 8, readFormatInformationBit(7));
  setModule(7, 8, readFormatInformationBit(8));
  // Đặt các bit 9–14 trên hàng 8, tiếp nối đoạn ngang cạnh mẫu định vị trên trái.
  for (let bitIndex = 9; bitIndex < 15; bitIndex++) {
    setModule(14 - bitIndex, 8, readFormatInformationBit(bitIndex));
  }
  // Ghi các bit 0–7 của bản sao thứ hai trên hàng 8 ở phía phải ma trận.
  for (let bitIndex = 0; bitIndex < 8; bitIndex++) {
    setModule(size - 1 - bitIndex, 8, readFormatInformationBit(bitIndex));
  }
  // Ghi các bit 8–14 còn lại của bản sao thứ hai dọc cột 8 phía dưới.
  for (let bitIndex = 8; bitIndex < 15; bitIndex++) {
    setModule(8, size - 15 + bitIndex, readFormatInformationBit(bitIndex));
  }
  setModule(8, size - 8, true);

  let qrDataBitIndex = 0;
  let scanUpward = true;
  // Ghi dữ liệu vào từng cặp cột từ phải sang trái. Sau mỗi cặp, đảo chiều quét lên hoặc xuống.
  // Chừa cột 6 cho mẫu ô sáng tối mà đầu đọc dùng để xác định lưới mã QR.
  for (let rightColumnPairIndex = size - 1; rightColumnPairIndex >= 1; rightColumnPairIndex -= 2) {
    if (rightColumnPairIndex === 6) rightColumnPairIndex = 5;
    // Với mỗi cặp cột, đi qua toàn bộ hàng theo chiều quét đang chọn.
    for (let rowOffset = 0; rowOffset < size; rowOffset++) {
      const rowIndex = scanUpward ? size - 1 - rowOffset : rowOffset;
      // Xét cột phải rồi cột trái của cặp; ô đã dùng cho mẫu cố định được bỏ qua.
      for (const columnIndex of [rightColumnPairIndex, rightColumnPairIndex - 1]) {
        if (modules[rowIndex][columnIndex] !== null) continue;
        const isDarkModule = Boolean(((qrCodewords[qrDataBitIndex >>> 3] ?? 0)
          >>> (7 - qrDataBitIndex % 8)) & 1);
        setModule(columnIndex, rowIndex, isDarkModule !== ((columnIndex + rowIndex) % 2 === 0));
        qrDataBitIndex++;
      }
    }
    scanUpward = !scanUpward;
  }

  const svgPathSegments = [];
  // Duyệt từng hàng của ma trận để tạo các lệnh SVG cho những ô cần vẽ.
  modules.forEach((moduleRow, rowIndex) => {
    // Trong hàng hiện tại, chỉ thêm lệnh đường dẫn cho ô tối; ô sáng không cần vẽ.
    moduleRow.forEach((isDarkModule, columnIndex) => {
      if (isDarkModule) svgPathSegments.push('M ' + columnIndex + ' ' + rowIndex + ' h1v1h-1z');
    });
  });
  return { size, modules, pathData: svgPathSegments.join(' ') };
}

const loopbackHostPattern = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?$/i;
/** Kiểm tra header Host có thuộc loopback (`localhost`, `127.0.0.1`, `[::1]`) kèm cổng hợp lệ hay không.
 * @param {string} hostHeader Giá trị Host nhận từ request.
 * @returns {boolean} Header có trỏ về máy đang chạy Harness hay không.
 */
export function isLoopbackHostHeader(hostHeader) {
  if (typeof hostHeader !== 'string') return false;
  const match = loopbackHostPattern.exec(hostHeader);
  if (!match) return false;
  if (match[1] === undefined) return true;
  const portNumber = Number(match[1]);
  return Number.isInteger(portNumber) && portNumber >= 1 && portNumber <= 65535;
}

// Dùng cùng dải IPv4 cho Host Remote và URL quảng bá để địa chỉ public không lọt vào hai luồng.
function ipv4Scope(address) {
  if (typeof address !== 'string' || !isIPv4(address)) return null;
  const [firstOctet, secondOctet] = address.split('.').map(Number);
  if (firstOctet === 100 && secondOctet >= 64 && secondOctet <= 127) return 'tailscale';
  if (firstOctet === 10) return 'lan';
  if (firstOctet === 172 && secondOctet >= 16 && secondOctet <= 31) return 'lan';
  if (firstOctet === 192 && secondOctet === 168) return 'lan';
  return null;
}

/** Kiểm tra Host có hostname và cổng hợp lệ, rồi trả hostname viết thường.
 * @param {string|undefined} value Giá trị header Host cần kiểm tra.
 * @returns {string|null} Hostname hợp lệ, không gồm cổng, hoặc `null`.
 */
function parseHostHeader(value) {
  if (typeof value !== 'string' || /[\s\x00-\x1f\x7f]/u.test(value)) return null;
  const internetProtocolVersionSixLoopbackMatch = /^(\[::1\])(?::(\d+))?$/i.exec(value);
  if (internetProtocolVersionSixLoopbackMatch) {
    if (
      internetProtocolVersionSixLoopbackMatch[2] !== undefined
      && (Number(internetProtocolVersionSixLoopbackMatch[2]) < 1 || Number(internetProtocolVersionSixLoopbackMatch[2]) > 65535)
    ) {
      return null;
    }
    return '[::1]';
  }
  const match = /^([a-z0-9-]+(?:\.[a-z0-9-]+)*)(?::(\d+))?$/i.exec(value);
  if (!match || match[2] !== undefined && (Number(match[2]) < 1 || Number(match[2]) > 65535)) return null;
  return match[1].toLowerCase();
}

/** Kiểm tra Host header có thuộc loopback, Tailscale (100.64/10) hoặc LAN riêng khi Remote đang bật hay không. */
export function isAllowedRemoteHostHeader(hostHeader, { remoteEnabled = false } = {}) {
  if (remoteEnabled !== true) return isLoopbackHostHeader(hostHeader);
  // Chỉ nhận Host hợp lệ thuộc loopback, dải Tailscale hoặc LAN riêng, kèm cổng hợp lệ nếu có.
  const hostname = parseHostHeader(hostHeader);
  return hostname !== null && (isLoopbackHostHeader(hostHeader) || ipv4Scope(hostname) !== null);
}

/** Quét các card mạng IPv4 hiện có để gom URL Tailscale và LAN riêng cho QR đăng nhập từ điện thoại. */
export function discoverRemoteUrls({ port, networkInterfaces = os.networkInterfaces(), tlsEnabled = false }) {
  const scheme = tlsEnabled ? 'https://' : 'http://';
  const tailscale = new Set();
  const lan = new Set();
  // Xét địa chỉ của từng card mạng để tìm URL Remote thuộc Tailscale hoặc LAN riêng.
  for (const records of Object.values(networkInterfaces)) {
    // Chỉ địa chỉ IPv4 ngoài máy này thuộc Tailscale hoặc LAN riêng mới được ghép với port thành URL.
    for (const entry of records ?? []) {
      if (entry.internal || entry.family !== 'IPv4') continue;
      const scope = ipv4Scope(entry.address);
      if (scope) (scope === 'tailscale' ? tailscale : lan).add(scheme + entry.address + ':' + port);
    }
  }
  const tailscaleUrls = [...tailscale];
  const lanUrls = [...lan];
  // Ưu tiên Tailscale khi máy có cả hai loại địa chỉ. Loopback dùng khi không có địa chỉ Remote.
  const localUrl = scheme + '127.0.0.1:' + port;
  return { preferredUrl: tailscaleUrls[0] ?? lanUrls[0] ?? localUrl, tailscaleUrls, lanUrls, localUrl };
}
