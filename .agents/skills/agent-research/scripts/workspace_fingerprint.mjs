/**
 * Ghi dấu cây dự án trước và sau lượt nghiên cứu để phát hiện thay đổi ngoài báo cáo.
 * Dùng trạng thái và chỉ mục của công cụ quản lý mã nguồn khi dự án có kho.
 */
import fileSystem from "node:fs";
import filePath from "node:path";
import { createHash } from "node:crypto";
import { detectProjectVersionControl, runVersionControlCommand } from "../../../../Tools/AgentHarness/src/core/version_control_adapter.mjs";
import { detectProjectStack, isStackExcludedPath } from "../../../../Tools/AgentHarness/src/core/stack_adapter.mjs";
import { isPathWithin, pathKey, readRegularFile } from "../../../../Tools/AgentHarness/src/core/safe_file_system_operation.mjs";

/** Ghi hash của tệp thường và đích của liên kết mà không đọc nội dung qua liên kết. */
function fingerprintEntry(projectRoot, absolutePath) {
  if (!isPathWithin(projectRoot, absolutePath)) throw new Error("Đường dẫn nằm ngoài dự án.");
  try {
    const status = fileSystem.lstatSync(absolutePath, { bigint: true });
    /** Chặn thư mục cha vừa bị chuyển hướng trước và sau khi đọc tệp. */
    function verifyParent() {
      const parentDirectory = filePath.dirname(absolutePath);
      if (pathKey(fileSystem.realpathSync.native(parentDirectory)) !== pathKey(parentDirectory)) {
        throw new Error("Thư mục chụp trạng thái chứa liên kết.");
      }
    }
    verifyParent();
    if (status.isSymbolicLink()) return ["link", fileSystem.readlinkSync(absolutePath)];
    if (status.isDirectory()) return ["directory"];
    if (!status.isFile()) throw new Error("Không thể ghi dấu mục hệ thống đặc biệt.");
    const contentHash = createHash("sha256").update(readRegularFile(absolutePath, status, verifyParent)).digest("hex");
    return ["file", Number(status.mode), contentHash];
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return ["missing"];
    throw error;
  }
}

/** Ghi dấu các mục vào danh sách chung, loại cache theo adapter của stack đang mở. */
function fingerprintDirectory(projectRoot, directory, projectStack, result) {
  if (pathKey(fileSystem.realpathSync.native(directory)) !== pathKey(directory)) {
    throw new Error("Thư mục chụp trạng thái chứa liên kết.");
  }
  const entries = fileSystem.readdirSync(directory, { withFileTypes: true });
  // Duyệt tên theo thứ tự ổn định để hai lần chụp cùng nội dung cho cùng kết quả.
  for (const entry of entries.sort((left, right) => (left.name > right.name) - (left.name < right.name))) {
    const absolutePath = filePath.join(directory, entry.name);
    const relativePath = filePath.relative(projectRoot, absolutePath).split(filePath.sep).join("/");
    const entryType = entry.isDirectory() ? "directory" : "file";
    if (isStackExcludedPath(relativePath, projectStack, entryType)) continue;
    const fingerprint = fingerprintEntry(projectRoot, absolutePath);
    result.push([relativePath, fingerprint]);
    if (fingerprint[0] === "directory") fingerprintDirectory(projectRoot, absolutePath, projectStack, result);
  }
}

/** Đọc một lệnh trạng thái bằng adapter VCS và dừng nếu không lấy được bằng chứng. */
async function readVersionControlSnapshot(versionControlType, projectRoot, commandArguments) {
  const result = await runVersionControlCommand(versionControlType, commandArguments, { cwd: projectRoot });
  if (!result.ok) throw new Error("Không lấy được trạng thái " + versionControlType + ": " + result.errorCode);
  return result.stdout;
}

/** Chụp trạng thái đọc lại được sau lượt Researcher, gồm cả byte của tệp pending. */
export async function captureWorkspaceFingerprint(requestedProjectRoot) {
  const projectRoot = fileSystem.realpathSync.native(requestedProjectRoot);
  const { vcsType: versionControlType, root: repositoryRoot } = detectProjectVersionControl(projectRoot);

  if (versionControlType === "git") {
    const readOnlyFlags = ["--no-optional-locks", "-c", "core.fsmonitor=false"];
    const [status, index, revision] = await Promise.all([
      readVersionControlSnapshot(versionControlType, projectRoot, [
        ...readOnlyFlags, "status", "--porcelain=v1", "-z", "--untracked-files=all", "--no-renames", "--", ".",
      ]),
      readVersionControlSnapshot(versionControlType, projectRoot, [...readOnlyFlags, "ls-files", "--stage", "-z", "--", "."]),
      readVersionControlSnapshot(versionControlType, projectRoot, [...readOnlyFlags, "rev-parse", "--revs-only", "HEAD"]),
    ]);
    const entries = [];
    // Bản ghi NUL của Git giữ nguyên khoảng trắng và tên Unicode, kể cả khi có tệp đã xóa.
    for (const entry of status.split("\0").filter(Boolean).sort()) {
      if (entry[2] !== " " || !entry.slice(3)) throw new Error("Git trả trạng thái không đúng định dạng.");
      const absolutePath = filePath.resolve(repositoryRoot, entry.slice(3));
      const fingerprint = fingerprintEntry(projectRoot, absolutePath);
      entries.push([entry, fingerprint]);
      if (fingerprint[0] === "directory") {
        fingerprintDirectory(projectRoot, absolutePath, detectProjectStack(absolutePath).stack, entries);
      }
    }
    return JSON.stringify({ status, index, revision, entries });
  }

  const status = versionControlType === "plastic"
    ? await readVersionControlSnapshot(versionControlType, projectRoot, ["status", "--short"])
    : null;
  const projectStack = detectProjectStack(projectRoot).stack;
  const entries = [];
  fingerprintDirectory(projectRoot, projectRoot, projectStack, entries);
  return JSON.stringify({ status, entries });
}
