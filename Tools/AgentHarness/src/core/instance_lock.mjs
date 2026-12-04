
/**
 * Core chọn một tiến trình được mở máy chủ Harness cho mỗi thư mục dữ liệu.
 * Các tiến trình mở cùng lúc dùng tệp xin lượt để phân thứ tự trước khi công bố cổng nội bộ.
 */
import fileSystem from 'node:fs';
import http from 'node:http';
import { get as sendEncryptedGet, Server as EncryptedServer } from 'node:https';
import filePath from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { writeFileAtomicallyOnSameVolume, createFileSystemError, isSafeId, readFileStatusOrNullWhenMissing, requirePhysicalDirectory } from './safe_file_system_operation.mjs';

export const defaultInstancePorts = Object.freeze(Array.from({ length: 10 }, (_, i) => 4790 + i));
const STARTUP_TIMEOUT_MS = 5_000;
const POLL_INTERVAL_MS = 50;
const HEALTH_TIMEOUT_MS = 500;
const MAX_HEALTH_BODY_LENGTH = 4096;
/** Kiểm tra cổng là số nguyên trong phạm vi cổng TCP, kể cả giá trị 0 dùng để chọn tự động. */
const portValid = (port) => Number.isInteger(port) && port >= 0 && port <= 65535;
/** Chỉ nhận PID dương trong phạm vi số nguyên an toàn mà tệp khóa hỗ trợ. */
const pidValid = (pid) => Number.isSafeInteger(pid) && pid > 0 && pid <= 0x7fffffff;
/** Tạo URL loopback theo giao thức HTTP hoặc HTTPS từ cổng nội bộ của Harness. */
const loopbackUrl = (port, protocol = 'http') => protocol + '://127.0.0.1:' + port;
/** Kiểm tra URL công bố khớp đúng cổng loopback với HTTP hoặc HTTPS. */
const isMatchingLoopbackAddress = (address, port) =>
  address === loopbackUrl(port, 'http') || address === loopbackUrl(port, 'https');
const claimNamePattern = /^([1-9]\d*)-([a-f0-9-]{36})\.json$/;

/** Kiểm tra PID mà không dừng tiến trình; phân biệt tiến trình vắng mặt với quyền bị từ chối. */
function defaultIsPidAlive(pid) {
  try {
    // process.kill(pid, 0) chỉ kiểm tra PID, không dừng tiến trình.
    // ESRCH nghĩa là không có tiến trình mang PID này. EPERM nghĩa là tiến trình tồn tại,
    // nhưng Harness không có quyền gửi tín hiệu nên vẫn được xem là đang chạy.
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if (error.code === 'ESRCH') return false;
    if (error.code === 'EPERM') return true;
    throw error;
  }
}

/**
 * Đọc `/api/health` của máy chủ loopback trong thời hạn và giới hạn kích thước đã đặt.
 * @param url URL máy chủ cần xác minh.
 * @returns Promise chứa JSON health hoặc null nếu máy chủ không phản hồi hợp lệ.
 */
function defaultProbeHealth(url) {
  return new Promise((resolve) => {
    const isEncrypted = typeof url === 'string' && url.startsWith('https://');
    const requestOptions = {
      agent: false,
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
      ...(isEncrypted ? { rejectUnauthorized: false } : {}),
    };
    const sendHealthProbe = isEncrypted ? sendEncryptedGet : http.get;
    const request = sendHealthProbe(url + '/api/health', requestOptions, (response) => {
      if (response.statusCode !== 200) {
        response.destroy();
        resolve(null);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', (chunk) => {
        body += chunk;
        if (body.length > MAX_HEALTH_BODY_LENGTH) response.destroy();
      });
      response.once('close', () => resolve(null));
      response.once('error', () => resolve(null));
      response.once('end', () => {
        try { resolve(JSON.parse(body)); } catch { resolve(null); }
      });
    });
    request.once('error', () => resolve(null));
  });
}

/** Đọc JSON từ file thường không phải symlink; trả null nếu thiếu hoặc JSON hỏng. */
function readJson(file) {
  const stat = readFileStatusOrNullWhenMissing(file);
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) throw createFileSystemError('ERR_FS_UNSAFE_PATH', { path: file });
  try {
    return JSON.parse(fileSystem.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error instanceof SyntaxError || error.code === 'ENOENT') return null;
    throw error;
  }
}

/** Xóa file nếu có và bỏ qua riêng trường hợp file đã biến mất. */
function remove(file) {
  try {
    fileSystem.unlinkSync(file);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

/** Kiểm tra phiên bản, PID, cổng, URL loopback và ID trong bản công bố máy chủ. */
function validLock(lock) {
  return lock?.version === 1 && pidValid(lock.pid) && portValid(lock.port) && lock.port !== 0 &&
    isMatchingLoopbackAddress(lock.url, lock.port) && isSafeId(lock.instanceId);
}

/**
 * Chờ callback kiểm tra health tối đa 500 ms hoặc phần thời gian khởi động còn lại.
 * @param probe Hàm gửi yêu cầu health.
 * @param url URL loopback cần hỏi.
 * @param remaining Thời gian còn lại tính bằng mili giây.
 * @returns Kết quả probe hoặc null khi hết thời gian.
 */
async function probeWithin(probe, url, remaining) {
  const controller = new AbortController();
  try {
    return await Promise.race([
      Promise.resolve().then(() => probe(url)).catch(() => null),
      delay(Math.max(0, Math.min(HEALTH_TIMEOUT_MS, remaining)), null, { signal: controller.signal }),
    ]);
  } finally {
    controller.abort();
  }
}

/**
 * Tạo claim để một máy chủ Harness chiếm lượt cho thư mục dữ liệu dùng chung.
 * @param options.dataDir Đường dẫn tuyệt đối của thư mục dùng chung cho DB và tệp xin lượt.
 * @param [options.preferredPorts] Cổng máy chủ mới sẽ thử theo thứ tự.
 * @returns `EXISTING_INSTANCE` kèm URL hoặc `NEW_INSTANCE` kèm `publish` và `release`.
 * @throws `ERR_INSTANCE_UNVERIFIED` nếu tiến trình cũ còn sống nhưng không xác thực được khi hết hạn.
 */
export async function acquireSingleInstanceLock({
  dataDir, preferredPorts = defaultInstancePorts, isPidAlive = defaultIsPidAlive, probeHealth = defaultProbeHealth,
} = {}) {
  if (typeof dataDir !== 'string' || !filePath.isAbsolute(dataDir) || !Array.isArray(preferredPorts) ||
    !preferredPorts.every(portValid) || typeof isPidAlive !== 'function' || typeof probeHealth !== 'function') {
    throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  }
  fileSystem.mkdirSync(dataDir, { recursive: true });
  const physical = requirePhysicalDirectory(dataDir);
  const claimsDir = filePath.join(physical, '.harness_instance_claims');
  try {
    fileSystem.mkdirSync(claimsDir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  requirePhysicalDirectory(claimsDir);
  const lockPath = filePath.join(physical, 'harness_instance.lock.json');
  const instanceId = randomUUID();
  const pid = process.pid;
  const claimName = pid + '-' + instanceId + '.json';
  const claimPath = filePath.join(claimsDir, claimName);
  const deadline = performance.now() + STARTUP_TIMEOUT_MS;
  /** Trả số mili giây còn lại trước hạn chọn instance duy nhất. */
  const remaining = () => deadline - performance.now();
  let ownClaim = false;
  let held = false;

  /** Chỉ xác nhận instance cũ khi PID còn sống và health trả đúng PID cùng instanceId. */
  async function readPublic() {
    const lock = readJson(lockPath);
    if (!validLock(lock) || !(await isPidAlive(lock.pid))) return { live: false };
    const health = await probeWithin(probeHealth, lock.url, remaining());
    if (health?.ok === true && health.service === 'agent-harness' && health.pid === lock.pid && health.instanceId === lock.instanceId) {
      return { live: true, existing: { mode: 'EXISTING_INSTANCE', url: lock.url, pid: lock.pid, port: lock.port } };
    }
    return { live: true };
  }

  /** Thu các claim còn sống của tiến trình khác và xóa claim có PID đã kết thúc. */
  async function liveClaims() {
    const claims = [];
    // Xét claim của các tiến trình khác; xóa PID đã chết và chỉ thu claim còn sống hợp lệ.
    for (const name of fileSystem.readdirSync(claimsDir)) {
      const match = claimNamePattern.exec(name);
      if (!match || name === claimName || !pidValid(Number(match[1]))) continue;
      const otherPath = filePath.join(claimsDir, name);
      if (!(await isPidAlive(Number(match[1])))) {
        remove(otherPath);
        continue;
      }
      const other = readJson(otherPath);
      if (other === null && !readFileStatusOrNullWhenMissing(otherPath)) continue;
      claims.push({
        instanceId: match[2],
        choosing: other?.choosing !== false || !Number.isSafeInteger(other.ticket) || other.ticket < 1,
        ticket: Number.isSafeInteger(other?.ticket) && other.ticket > 0 ? other.ticket : null,
      });
    }
    return claims;
  }

  try {
    const published = await readPublic();
    if (published.existing) return published.existing;
    // Báo đang chọn số trước. Tiến trình khác phải chờ, kể cả khi số của nó đã được ghi.
    writeFileAtomicallyOnSameVolume(claimPath, JSON.stringify({ choosing: true, ticket: null }));
    ownClaim = true;
    const ticket = (await liveClaims()).reduce((max, claim) => Math.max(max, claim.ticket ?? 0), 0) + 1;
    if (!Number.isSafeInteger(ticket)) throw createFileSystemError('ERR_INSTANCE_START_TIMEOUT');
    writeFileAtomicallyOnSameVolume(claimPath, JSON.stringify({ choosing: false, ticket }));
    let publicState = published;
    // Chờ trong thời gian còn lại; trả instance đã công bố hoặc nhận khóa khi không còn claim nào đứng trước.
    while (remaining() > 0) {
      publicState = await readPublic();
      if (publicState.existing) return publicState.existing;
      if (!publicState.live) {
        const claims = await liveClaims();
        const hasEarlierClaim = claims.some((claim) => {
          if (claim.choosing || claim.ticket < ticket) return true;
          return claim.ticket === ticket && claim.instanceId < instanceId;
        });
        if (!hasEarlierClaim) {
          // Kiểm tra lại sau khi đọc danh sách vì phiên được mở trước có thể vừa công bố cổng.
          const current = await readPublic();
          if (current.existing) return current.existing;
          publicState = current;
          if (!current.live) {
            remove(lockPath);
            held = true;
            break;
          }
        }
      }
      const waitMs = Math.min(POLL_INTERVAL_MS, remaining());
      if (waitMs > 0) await delay(waitMs);
    }
    if (!held) throw createFileSystemError(publicState.live ? 'ERR_INSTANCE_UNVERIFIED' : 'ERR_INSTANCE_START_TIMEOUT');
  } finally {
    if (ownClaim && !held) remove(claimPath);
  }
  let publishAttempted = false;
  let released = false;
  const ports = [...preferredPorts];
  /** Nhả claim và chỉ xóa lock công khai nếu nó vẫn thuộc instance này. */
  const release = async () => {
    if (released) return;
    try {
      const current = readJson(lockPath);
      if (current?.pid === pid && current.instanceId === instanceId) remove(lockPath);
    } finally {
      remove(claimPath);
      released = true;
    }
  };
  /** Công bố cổng loopback đúng một lần sau khi xác nhận claim của instance còn tồn tại. */
  const publish = async ({ host, port, url } = {}) => {
    if (publishAttempted || released || host !== '127.0.0.1' || !portValid(port) || port === 0 ||
      !isMatchingLoopbackAddress(url, port)) throw createFileSystemError('ERR_INVALID_ARG_VALUE');
    publishAttempted = true;
    if (!readFileStatusOrNullWhenMissing(claimPath)?.isFile()) throw createFileSystemError('ERR_INSTANCE_START_TIMEOUT');
    writeFileAtomicallyOnSameVolume(lockPath, JSON.stringify({ version: 1, pid, port, url, instanceId }) + '\n');
  };
  return { mode: 'NEW_INSTANCE', dataDir: physical, lockPath, instanceId, pid, ports, publish, release };
}

/** Nhả khóa khi handle báo NEW_INSTANCE và có hàm release gọi được. */
export async function releaseSingleInstanceLock(handle) {
  if (handle?.mode !== 'NEW_INSTANCE' || typeof handle.release !== 'function') throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  await handle.release();
}

/** Mở máy chủ ở cổng đầu tiên còn trống và trả cổng thực tế, kể cả khi hệ điều hành chọn cổng cho giá trị `0`. */
export async function listenOnDynamicPort(server, { host = '127.0.0.1', ports = defaultInstancePorts } = {}) {
  if (typeof host !== 'string' || !Array.isArray(ports) || !ports.every(portValid)) throw createFileSystemError('ERR_INVALID_ARG_VALUE');
  // Thử cổng theo thứ tự; tiếp tục khi cổng bận và dừng khi nghe được hoặc gặp lỗi khác.
  for (const port of ports) {
    try {
      await new Promise((resolve, reject) => {
        /** Gỡ hai listener một lần trước khi Promise kết thúc theo sự kiện nào đến trước. */
        const cleanup = () => {
          server.off('error', onError);
          server.off('listening', onListening);
        };
        /** Dọn listener rồi trả lỗi bind cổng cho vòng thử bên ngoài. */
        const onError = (error) => { cleanup(); reject(error); };
        /** Dọn listener rồi báo server đã mở cổng thành công. */
        const onListening = () => { cleanup(); resolve(); };
        server.once('error', onError);
        server.once('listening', onListening);
        try {
          server.listen(port, host);
        } catch (error) {
          onError(error);
        }
      });
      const bound = server.address();
      const originHost = host.includes(':') ? '[' + host + ']' : host;
      const protocol = server instanceof EncryptedServer ? 'https' : 'http';
      return { host, port: bound.port, url: protocol + '://' + originHost + ':' + bound.port };
    } catch (error) {
      if (error.code !== 'EADDRINUSE') throw error;
    }
  }
  throw createFileSystemError('ERR_INSTANCE_NO_FREE_PORT', { ports: [...ports] });
}
