#define WIN32_LEAN_AND_MEAN
#define UNICODE
#define _UNICODE
#define _WIN32_WINNT 0x0601

#include <windows.h>
#include <shellapi.h>
#include <stdint.h>
#include <stdio.h>
#include <stddef.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>
#include <limits.h>
#include <wincrypt.h>

#pragma comment(lib, "Shell32.lib")
#pragma comment(lib, "Advapi32.lib")

#define CANCELLED_EXIT_CODE 130
#define FAILURE_EXIT_CODE 125
#define INVALID_REQUEST_EXIT_CODE 64
#define MAXIMUM_CONTROL_PAYLOAD_BYTES (16u * 1024u * 1024u)
#define MAXIMUM_COMMAND_LINE_CHARACTERS 32767u

typedef struct ChildInputWriterContext {
  HANDLE pipe;
  BYTE *payload;
  DWORD payloadLength;
} ChildInputWriterContext;

/** Đọc đủ số byte giao thức; EOF trước dữ liệu hoàn tất nghĩa là kênh điều khiển đã mất. */
static BOOL read_exact(HANDLE handle, BYTE *buffer, DWORD length) {
  DWORD offset = 0;
  while (offset < length) {
    DWORD bytesRead = 0;
    if (!ReadFile(handle, buffer + offset, length - offset, &bytesRead, NULL) || bytesRead == 0) return FALSE;
    offset += bytesRead;
  }
  return TRUE;
}

/** Chỉ chấp nhận chữ S mở lượt; chữ C hoặc EOF dừng trước khi tạo tiến trình đích. */
static int read_start_request(HANDLE controlPipe, BYTE **payload, DWORD *payloadLength) {
  BYTE command = 0;
  BYTE lengthBytes[4] = { 0, 0, 0, 0 };
  if (!read_exact(controlPipe, &command, 1)) return CANCELLED_EXIT_CODE;
  if (command == 'C' || command == 'c') return CANCELLED_EXIT_CODE;
  if (command != 'S' && command != 's') return INVALID_REQUEST_EXIT_CODE;
  if (!read_exact(controlPipe, lengthBytes, sizeof(lengthBytes))) return CANCELLED_EXIT_CODE;

  *payloadLength = (DWORD)lengthBytes[0]
    | ((DWORD)lengthBytes[1] << 8)
    | ((DWORD)lengthBytes[2] << 16)
    | ((DWORD)lengthBytes[3] << 24);
  if (*payloadLength > MAXIMUM_CONTROL_PAYLOAD_BYTES) return INVALID_REQUEST_EXIT_CODE;
  if (*payloadLength == 0) return 0;

  *payload = (BYTE *)HeapAlloc(GetProcessHeap(), 0, *payloadLength);
  if (*payload == NULL) return FAILURE_EXIT_CODE;
  if (!read_exact(controlPipe, *payload, *payloadLength)) {
    HeapFree(GetProcessHeap(), 0, *payload);
    *payload = NULL;
    return CANCELLED_EXIT_CODE;
  }
  return 0;
}

/** Nhận diện đường dẫn ổ đĩa hoặc UNC tuyệt đối để chặn executable tương đối. */
static BOOL is_absolute_windows_path(const wchar_t *path) {
  if (path == NULL || path[0] == L'\0') return FALSE;
  if (((path[0] >= L'A' && path[0] <= L'Z') || (path[0] >= L'a' && path[0] <= L'z'))
    && path[1] == L':' && (path[2] == L'\\' || path[2] == L'/')) return TRUE;
  return path[0] == L'\\' && path[1] == L'\\' && path[2] != L'\0' && path[2] != L'\\';
}

/** Thêm một ký tự nhưng luôn giữ chỗ cho ký tự kết thúc chuỗi lệnh. */
static BOOL append_character(wchar_t *buffer, size_t capacity, size_t *used, wchar_t value) {
  if (*used + 1 >= capacity) return FALSE;
  buffer[(*used)++] = value;
  buffer[*used] = L'\0';
  return TRUE;
}

/** Quote một đối số theo quy tắc Windows, gồm dấu gạch chéo ngược đứng trước dấu nháy. */
static BOOL append_quoted_argument(wchar_t *buffer, size_t capacity, size_t *used, const wchar_t *argument) {
  size_t backslashCount = 0;
  if (*used > 0 && !append_character(buffer, capacity, used, L' ')) return FALSE;
  if (*argument != L'\0' && wcspbrk(argument, L" \t\r\n\"") == NULL) {
    for (const wchar_t *current = argument; *current != L'\0'; current++) {
      if (!append_character(buffer, capacity, used, *current)) return FALSE;
    }
    return TRUE;
  }
  if (!append_character(buffer, capacity, used, L'"')) return FALSE;

  for (const wchar_t *current = argument; *current != L'\0'; current++) {
    if (*current == L'\\') {
      backslashCount++;
      continue;
    }
    if (*current == L'"') {
      for (size_t index = 0; index < backslashCount * 2 + 1; index++) {
        if (!append_character(buffer, capacity, used, L'\\')) return FALSE;
      }
      if (!append_character(buffer, capacity, used, L'"')) return FALSE;
    } else {
      for (size_t index = 0; index < backslashCount; index++) {
        if (!append_character(buffer, capacity, used, L'\\')) return FALSE;
      }
      if (!append_character(buffer, capacity, used, *current)) return FALSE;
    }
    backslashCount = 0;
  }

  for (size_t index = 0; index < backslashCount * 2; index++) {
    if (!append_character(buffer, capacity, used, L'\\')) return FALSE;
  }
  return append_character(buffer, capacity, used, L'"');
}

/** Dựng command line từ argv đã phân tích; không ghép qua shell hay diễn giải lệnh. */
static wchar_t *build_command_line(int argumentCount, wchar_t **arguments) {
  const size_t capacity = MAXIMUM_COMMAND_LINE_CHARACTERS;
  size_t used = 0;
  wchar_t *commandLine = (wchar_t *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, capacity * sizeof(wchar_t));
  if (commandLine == NULL) return NULL;

  for (int argumentIndex = 2; argumentIndex < argumentCount; argumentIndex++) {
    if (!append_quoted_argument(commandLine, capacity, &used, arguments[argumentIndex])) {
      HeapFree(GetProcessHeap(), 0, commandLine);
      return NULL;
    }
  }
  return commandLine;
}

/** Gửi payload stdin tới chương trình đích rồi đóng đầu ghi để báo EOF. */
static DWORD WINAPI write_child_input(LPVOID rawContext) {
  ChildInputWriterContext *context = (ChildInputWriterContext *)rawContext;
  DWORD offset = 0;
  while (offset < context->payloadLength) {
    DWORD bytesWritten = 0;
    DWORD remaining = context->payloadLength - offset;
    if (!WriteFile(context->pipe, context->payload + offset, remaining, &bytesWritten, NULL) || bytesWritten == 0) break;
    offset += bytesWritten;
  }
  CloseHandle(context->pipe);
  if (context->payload != NULL) HeapFree(GetProcessHeap(), 0, context->payload);
  HeapFree(GetProcessHeap(), 0, context);
  return 0;
}

/** Đọc một lệnh hủy đang chờ; mất kênh điều khiển được xử lý như yêu cầu hủy. */
static int read_pending_control(HANDLE controlPipe) {
  DWORD availableBytes = 0;
  if (!PeekNamedPipe(controlPipe, NULL, 0, NULL, &availableBytes, NULL)) return 1;
  if (availableBytes == 0) return 0;

  BYTE command = 0;
  DWORD bytesRead = 0;
  if (!ReadFile(controlPipe, &command, 1, &bytesRead, NULL) || bytesRead == 0) return 1;
  return command == 'C' || command == 'c' ? 1 : 2;
}

/** Đợi tới khi Job không còn tiến trình; không xác nhận hủy chỉ dựa vào tiến trình cha. */
static BOOL wait_for_empty_job(HANDLE job) {
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
  for (;;) {
    ZeroMemory(&accounting, sizeof(accounting));
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), NULL)) return FALSE;
    if (accounting.ActiveProcesses == 0) return TRUE;
    Sleep(10);
  }
}

/** Giết cả Job và chờ kernel xác nhận đã rỗng trước khi helper báo kết quả. */
static BOOL terminate_and_wait(HANDLE job, DWORD exitCode) {
  JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
  ZeroMemory(&accounting, sizeof(accounting));
  if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), NULL)) return FALSE;
  if (accounting.ActiveProcesses == 0) return TRUE;
  if (!TerminateJobObject(job, exitCode)) return FALSE;
  return wait_for_empty_job(job);
}

/** Báo lỗi hệ thống ở stderr của helper mà không trộn dữ liệu vào stdout của CLI. */
static int report_failure(const wchar_t *operation, DWORD errorCode) {
  fwprintf(stderr, L"windows_m4_guard: %ls failed (%lu)\n", operation, errorCode);
  return FAILURE_EXIT_CODE;
}

#define MAXIMUM_FILE_PATH_CHARACTERS 32768u
#define MAXIMUM_DIRECTORY_HANDLES 256u
#define FILE_MUTATION_CONFLICT_EXIT_CODE 2

typedef struct GuardedFileExpectation {
  DWORD volumeSerialNumber;
  ULONGLONG fileIndex;
  BYTE sha256[32];
  wchar_t volumeSerialText[16];
  wchar_t fileIndexText[32];
  char sha256Text[65];
} GuardedFileExpectation;

typedef struct PhysicalDirectoryChain {
  HANDLE handles[MAXIMUM_DIRECTORY_HANDLES];
  BY_HANDLE_FILE_INFORMATION identities[MAXIMUM_DIRECTORY_HANDLES];
  DWORD count;
  DWORD volumeSerialNumber;
} PhysicalDirectoryChain;

/** Đọc số thập phân không dấu, từ chối ký tự thừa và phép nhân gây tràn. */
static BOOL parse_unsigned_decimal(const wchar_t *text, ULONGLONG *value) {
  ULONGLONG parsedValue = 0;
  if (text == NULL || text[0] == L'\0') return FALSE;

  // Chỉ chấp nhận chữ số ASCII để giá trị nhận dạng không phụ thuộc locale của máy.
  for (const wchar_t *current = text; *current != L'\0'; current++) {
    if (*current < L'0' || *current > L'9') return FALSE;
    ULONGLONG digitValue = (ULONGLONG)(*current - L'0');
    if (parsedValue > (ULLONG_MAX - digitValue) / 10u) return FALSE;
    parsedValue = parsedValue * 10u + digitValue;
  }

  *value = parsedValue;
  return TRUE;
}

/** Đổi một chữ số hex ASCII thành byte nibble; chữ hoa và chữ thường đều hợp lệ. */
static BOOL parse_hex_digit(wchar_t character, BYTE *value) {
  if (character >= L'0' && character <= L'9') {
    *value = (BYTE)(character - L'0');
    return TRUE;
  }
  if (character >= L'a' && character <= L'f') {
    *value = (BYTE)(character - L'a' + 10);
    return TRUE;
  }
  if (character >= L'A' && character <= L'F') {
    *value = (BYTE)(character - L'A' + 10);
    return TRUE;
  }
  return FALSE;
}

/** Đọc dev, ino và SHA-256 đã lưu trước thao tác để Win32 đối chiếu ngay trên handle. */
static BOOL parse_guarded_file_expectation(
  const wchar_t *volumeSerialText,
  const wchar_t *fileIndexText,
  const wchar_t *sha256Text,
  GuardedFileExpectation *expectation
) {
  ULONGLONG parsedVolumeSerial = 0;
  ULONGLONG parsedFileIndex = 0;
  if (!parse_unsigned_decimal(volumeSerialText, &parsedVolumeSerial) ||
    parsedVolumeSerial > MAXDWORD ||
    !parse_unsigned_decimal(fileIndexText, &parsedFileIndex) ||
    sha256Text == NULL || wcslen(sha256Text) != 64) return FALSE;

  // Đọc từng cặp ký tự vì SHA-256 có đúng 32 byte và giao thức truyền đúng 64 chữ số hex.
  for (size_t byteIndex = 0; byteIndex < sizeof(expectation->sha256); byteIndex++) {
    BYTE highNibble = 0;
    BYTE lowNibble = 0;
    if (!parse_hex_digit(sha256Text[byteIndex * 2], &highNibble) ||
      !parse_hex_digit(sha256Text[byteIndex * 2 + 1], &lowNibble)) return FALSE;
    expectation->sha256[byteIndex] = (BYTE)((highNibble << 4) | lowNibble);
  }

  expectation->volumeSerialNumber = (DWORD)parsedVolumeSerial;
  expectation->fileIndex = parsedFileIndex;
  swprintf_s(expectation->volumeSerialText, _countof(expectation->volumeSerialText), L"%llu",
    (unsigned long long)parsedVolumeSerial);
  swprintf_s(expectation->fileIndexText, _countof(expectation->fileIndexText), L"%llu",
    (unsigned long long)parsedFileIndex);
  // Chuẩn hóa mã băm sang chữ thường để kết quả JSON ổn định giữa các lần chạy.
  for (size_t byteIndex = 0; byteIndex < sizeof(expectation->sha256); byteIndex++) {
    static const char hexadecimalDigits[] = "0123456789abcdef";
    expectation->sha256Text[byteIndex * 2] = hexadecimalDigits[expectation->sha256[byteIndex] >> 4];
    expectation->sha256Text[byteIndex * 2 + 1] =
      hexadecimalDigits[expectation->sha256[byteIndex] & 0x0f];
  }
  expectation->sha256Text[64] = '\0';
  return TRUE;
}

/** Trả độ dài thư mục gốc của đường dẫn ổ đĩa hoặc UNC đã chuẩn hóa. */
static BOOL get_windows_path_root_length(const wchar_t *path, size_t *rootLength) {
  if (path == NULL || rootLength == NULL) return FALSE;
  size_t pathLength = wcslen(path);
  BOOL hasDriveRoot = pathLength >= 3 &&
    (((path[0] >= L'A' && path[0] <= L'Z') ||
      (path[0] >= L'a' && path[0] <= L'z')) &&
      path[1] == L':' && path[2] == L'\\');
  if (pathLength >= 3 && hasDriveRoot) {
    *rootLength = 3;
    return TRUE;
  }
  if (pathLength < 5 || path[0] != L'\\' || path[1] != L'\\' ||
    path[2] == L'?' || path[2] == L'.') return FALSE;

  const wchar_t *serverEnd = wcschr(path + 2, L'\\');
  if (serverEnd == NULL || serverEnd == path + 2 || serverEnd[1] == L'\0') return FALSE;
  const wchar_t *shareEnd = wcschr(serverEnd + 1, L'\\');
  if (shareEnd == serverEnd + 1) return FALSE;
  *rootLength = shareEnd == NULL ? pathLength : (size_t)(shareEnd - path) + 1;
  return TRUE;
}

/** Chuẩn hóa đường dẫn tuyệt đối rồi từ chối tên thiết bị, ADS và đoạn tên không hợp lệ. */
static BOOL normalize_guarded_file_path(const wchar_t *inputPath, wchar_t *normalizedPath) {
  DWORD resolvedLength = 0;
  size_t rootLength = 0;
  size_t inputLength = 0;
  if (inputPath == NULL || normalizedPath == NULL) return FALSE;
  inputLength = wcslen(inputPath);
  if (inputLength < 3 || inputLength >= MAXIMUM_FILE_PATH_CHARACTERS ||
    !(((inputPath[0] >= L'A' && inputPath[0] <= L'Z') ||
      (inputPath[0] >= L'a' && inputPath[0] <= L'z')) &&
      inputPath[1] == L':' && (inputPath[2] == L'\\' || inputPath[2] == L'/')) &&
    !(inputPath[0] == L'\\' && inputPath[1] == L'\\' && inputPath[2] != L'?' &&
      inputPath[2] != L'.')) {
    SetLastError(ERROR_INVALID_NAME);
    return FALSE;
  }

  wchar_t absoluteInputPath[MAXIMUM_FILE_PATH_CHARACTERS];
  // Windows accepts either separator; normalize both to backslash before resolving dot segments.
  for (size_t characterIndex = 0; characterIndex < inputLength; characterIndex++) {
    absoluteInputPath[characterIndex] = inputPath[characterIndex] == L'/'
      ? L'\\'
      : inputPath[characterIndex];
  }
  absoluteInputPath[inputLength] = L'\0';
  if (absoluteInputPath[0] == L'\\' && absoluteInputPath[1] == L'\\' &&
    (absoluteInputPath[2] == L'?' || absoluteInputPath[2] == L'.')) {
    SetLastError(ERROR_INVALID_NAME);
    return FALSE;
  }

  resolvedLength = GetFullPathNameW(absoluteInputPath,
    MAXIMUM_FILE_PATH_CHARACTERS, normalizedPath, NULL);
  if (resolvedLength == 0 || resolvedLength >= MAXIMUM_FILE_PATH_CHARACTERS ||
    !get_windows_path_root_length(normalizedPath, &rootLength) ||
    normalizedPath[resolvedLength - 1] == L'\\') {
    if (resolvedLength != 0) SetLastError(ERROR_INVALID_NAME);
    return FALSE;
  }

  // Kiểm tra từng tên để không cho thiết bị DOS hoặc alternate data stream đi vào primitive.
  size_t segmentStart = rootLength;
  for (size_t characterIndex = rootLength; characterIndex <= resolvedLength; characterIndex++) {
    if (normalizedPath[characterIndex] != L'\\' && normalizedPath[characterIndex] != L'\0') continue;
    size_t segmentLength = characterIndex - segmentStart;
    if (segmentLength == 0 || segmentLength > 255 ||
      normalizedPath[characterIndex - 1] == L'.' || normalizedPath[characterIndex - 1] == L' ' ||
      wmemchr(normalizedPath + segmentStart, L':', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'<', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'>', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'"', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'|', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'?', segmentLength) != NULL ||
      wmemchr(normalizedPath + segmentStart, L'*', segmentLength) != NULL) {
      SetLastError(ERROR_INVALID_NAME);
      return FALSE;
    }
    segmentStart = characterIndex + 1;
  }
  return TRUE;
}

/** Tách tên cuối khỏi đường dẫn để đổi tên tương đối qua handle thư mục đã ghim. */
static BOOL split_guarded_file_path(
  const wchar_t *path,
  wchar_t *parentPath,
  wchar_t *leafName
) {
  const wchar_t *lastSeparator = wcsrchr(path, L'\\');
  if (lastSeparator == NULL || lastSeparator[1] == L'\0') return FALSE;
  size_t rootLength = 0;
  if (!get_windows_path_root_length(path, &rootLength)) return FALSE;
  size_t parentLength = (size_t)(lastSeparator - path);
  if (parentLength < rootLength) parentLength = rootLength;
  size_t leafLength = wcslen(lastSeparator + 1);
  if (parentLength >= MAXIMUM_FILE_PATH_CHARACTERS ||
    leafLength >= MAXIMUM_FILE_PATH_CHARACTERS) return FALSE;
  wmemcpy(parentPath, path, parentLength);
  parentPath[parentLength] = L'\0';
  wmemcpy(leafName, lastSeparator + 1, leafLength + 1);
  return TRUE;
}

/** Đọc danh tính và thuộc tính thư mục từ handle, đồng thời từ chối mọi reparse point. */
static BOOL read_physical_directory_information(
  HANDLE directoryHandle,
  BY_HANDLE_FILE_INFORMATION *directoryInformation
) {
  if (!GetFileInformationByHandle(directoryHandle, directoryInformation)) return FALSE;
  if ((directoryInformation->dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
    SetLastError(ERROR_REPARSE_TAG_INVALID);
    return FALSE;
  }
  if ((directoryInformation->dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) == 0) {
    SetLastError(ERROR_DIRECTORY);
    return FALSE;
  }
  return TRUE;
}

/** Mở từng thư mục cha và chặn đổi tên chúng cho tới khi thao tác kết thúc. */
static BOOL open_physical_directory_chain(
  const wchar_t *directoryPath,
  PhysicalDirectoryChain *directoryChain,
  BOOL leafDirectoryNeedsFlushAccess
) {
  size_t rootLength = 0;
  if (!get_windows_path_root_length(directoryPath, &rootLength)) {
    SetLastError(ERROR_INVALID_NAME);
    return FALSE;
  }
  ZeroMemory(directoryChain, sizeof(*directoryChain));
  size_t directoryPathLength = wcslen(directoryPath);

  wchar_t rootPath[MAXIMUM_FILE_PATH_CHARACTERS];
  wmemcpy(rootPath, directoryPath, rootLength);
  rootPath[rootLength] = L'\0';
  if (rootLength == 3 && rootPath[2] == L'\\') {
    rootPath[3] = L'\0';
  }
  DWORD rootAccess = FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY | SYNCHRONIZE;
  if (leafDirectoryNeedsFlushAccess && rootLength == directoryPathLength) {
    rootAccess |= GENERIC_WRITE;
  }
  HANDLE rootHandle = CreateFileW(rootPath,
    rootAccess,
    FILE_SHARE_READ | FILE_SHARE_WRITE,
    NULL,
    OPEN_EXISTING,
    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
    NULL);
  if (rootHandle == INVALID_HANDLE_VALUE) return FALSE;

  BY_HANDLE_FILE_INFORMATION rootInformation;
  if (!read_physical_directory_information(rootHandle, &rootInformation)) {
    DWORD errorCode = GetLastError();
    CloseHandle(rootHandle);
    SetLastError(errorCode);
    return FALSE;
  }
  directoryChain->handles[0] = rootHandle;
  directoryChain->identities[0] = rootInformation;
  directoryChain->count = 1;
  directoryChain->volumeSerialNumber = rootInformation.dwVolumeSerialNumber;

  wchar_t currentPrefix[MAXIMUM_FILE_PATH_CHARACTERS];
  wmemcpy(currentPrefix, directoryPath, rootLength);
  currentPrefix[rootLength] = L'\0';
  size_t currentPrefixLength = rootLength;
  size_t segmentStart = rootLength;
  // Mở lần lượt từng cấp để kiểm tra thuộc tính trước khi đi sâu vào thư mục con.
  while (segmentStart < directoryPathLength) {
    while (segmentStart < directoryPathLength && directoryPath[segmentStart] == L'\\') {
      segmentStart++;
    }
    if (segmentStart >= directoryPathLength) break;
    size_t segmentEnd = segmentStart;
    while (segmentEnd < directoryPathLength && directoryPath[segmentEnd] != L'\\') {
      segmentEnd++;
    }
    size_t segmentLength = segmentEnd - segmentStart;
    BOOL prefixHasSeparator = currentPrefixLength > 0 &&
      currentPrefix[currentPrefixLength - 1] == L'\\';
    size_t requiredLength = currentPrefixLength + (prefixHasSeparator ? 0u : 1u) + segmentLength;
    if (directoryChain->count >= MAXIMUM_DIRECTORY_HANDLES ||
      requiredLength >= MAXIMUM_FILE_PATH_CHARACTERS) {
      SetLastError(ERROR_FILENAME_EXCED_RANGE);
      return FALSE;
    }
    if (!prefixHasSeparator) currentPrefix[currentPrefixLength++] = L'\\';
    wmemcpy(currentPrefix + currentPrefixLength, directoryPath + segmentStart, segmentLength);
    currentPrefixLength += segmentLength;
    currentPrefix[currentPrefixLength] = L'\0';

    DWORD directoryAccess = FILE_READ_ATTRIBUTES | FILE_LIST_DIRECTORY | SYNCHRONIZE;
    if (leafDirectoryNeedsFlushAccess && segmentEnd == directoryPathLength) {
      directoryAccess |= GENERIC_WRITE;
    }
    HANDLE directoryHandle = CreateFileW(currentPrefix,
      directoryAccess,
      FILE_SHARE_READ | FILE_SHARE_WRITE,
      NULL,
      OPEN_EXISTING,
      FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
      NULL);
    if (directoryHandle == INVALID_HANDLE_VALUE) return FALSE;
    BY_HANDLE_FILE_INFORMATION directoryInformation;
    if (!read_physical_directory_information(directoryHandle, &directoryInformation)) {
      DWORD errorCode = GetLastError();
      CloseHandle(directoryHandle);
      SetLastError(errorCode);
      return FALSE;
    }
    if (directoryInformation.dwVolumeSerialNumber != directoryChain->volumeSerialNumber) {
      CloseHandle(directoryHandle);
      SetLastError(ERROR_NOT_SAME_DEVICE);
      return FALSE;
    }
    DWORD handleIndex = directoryChain->count++;
    directoryChain->handles[handleIndex] = directoryHandle;
    directoryChain->identities[handleIndex] = directoryInformation;
    segmentStart = segmentEnd + 1;
  }
  return TRUE;
}

/** Kiểm tra các thư mục đang giữ vẫn là cùng thư mục vật lý đã mở lúc bắt đầu. */
static BOOL verify_physical_directory_chain(const PhysicalDirectoryChain *directoryChain) {
  // Đọc lại từng handle để phát hiện loại mục hoặc danh tính thay đổi trước khi đổi tên.
  for (DWORD directoryIndex = 0; directoryIndex < directoryChain->count; directoryIndex++) {
    BY_HANDLE_FILE_INFORMATION currentInformation;
    if (!read_physical_directory_information(directoryChain->handles[directoryIndex],
      &currentInformation)) return FALSE;
    const BY_HANDLE_FILE_INFORMATION *expectedInformation =
      &directoryChain->identities[directoryIndex];
    if (currentInformation.dwVolumeSerialNumber != expectedInformation->dwVolumeSerialNumber ||
      currentInformation.nFileIndexHigh != expectedInformation->nFileIndexHigh ||
      currentInformation.nFileIndexLow != expectedInformation->nFileIndexLow) {
      SetLastError(ERROR_REVISION_MISMATCH);
      return FALSE;
    }
  }
  return TRUE;
}

/** Đóng các handle thư mục từ trong ra ngoài sau khi mutation đã có kết quả. */
static void close_physical_directory_chain(PhysicalDirectoryChain *directoryChain) {
  // Đóng mọi cấp đã mở, kể cả khi bước mở sâu hơn dừng giữa đường.
  while (directoryChain->count > 0) {
    directoryChain->count--;
    CloseHandle(directoryChain->handles[directoryChain->count]);
    directoryChain->handles[directoryChain->count] = NULL;
  }
}

/** Tạo CryptoAPI SHA-256 từ byte đọc qua file handle đang khóa chia sẻ. */
static BOOL calculate_handle_sha256(HANDLE fileHandle, BYTE *digest) {
  HCRYPTPROV cryptoProvider = 0;
  HCRYPTHASH cryptoHash = 0;
  LARGE_INTEGER beginningOfFile;
  beginningOfFile.QuadPart = 0;
  if (!CryptAcquireContextW(&cryptoProvider, NULL, MS_ENH_RSA_AES_PROV_W,
    PROV_RSA_AES, CRYPT_VERIFYCONTEXT)) return FALSE;
  if (!CryptCreateHash(cryptoProvider, CALG_SHA_256, 0, 0, &cryptoHash)) {
    DWORD errorCode = GetLastError();
    CryptReleaseContext(cryptoProvider, 0);
    SetLastError(errorCode);
    return FALSE;
  }
  if (!SetFilePointerEx(fileHandle, beginningOfFile, NULL, FILE_BEGIN)) {
    DWORD errorCode = GetLastError();
    CryptDestroyHash(cryptoHash);
    CryptReleaseContext(cryptoProvider, 0);
    SetLastError(errorCode);
    return FALSE;
  }

  BYTE inputBuffer[64u * 1024u];
  BOOL hashSucceeded = TRUE;
  DWORD hashFailureCode = ERROR_SUCCESS;
  // Băm tuần tự từng khối để tệp lớn không cần được nạp toàn bộ vào bộ nhớ.
  for (;;) {
    DWORD bytesRead = 0;
    if (!ReadFile(fileHandle, inputBuffer, sizeof(inputBuffer), &bytesRead, NULL)) {
      hashSucceeded = FALSE;
      hashFailureCode = GetLastError();
      break;
    }
    if (bytesRead == 0) break;
    if (!CryptHashData(cryptoHash, inputBuffer, bytesRead, 0)) {
      hashSucceeded = FALSE;
      hashFailureCode = GetLastError();
      break;
    }
  }

  DWORD digestLength = 32;
  if (hashSucceeded && !CryptGetHashParam(cryptoHash, HP_HASHVAL, digest, &digestLength, 0)) {
    hashSucceeded = FALSE;
    hashFailureCode = GetLastError();
  }
  if (hashSucceeded && digestLength != 32) {
    hashSucceeded = FALSE;
    hashFailureCode = ERROR_INVALID_DATA;
  }
  CryptDestroyHash(cryptoHash);
  CryptReleaseContext(cryptoProvider, 0);
  if (!hashSucceeded) SetLastError(hashFailureCode);
  return hashSucceeded;
}

/** So sánh volume và file index lấy từ cùng một handle với danh tính đã lưu trong WAL. */
static BOOL file_information_matches_expectation(
  const BY_HANDLE_FILE_INFORMATION *fileInformation,
  const GuardedFileExpectation *expectation
) {
  ULONGLONG fileIndex = ((ULONGLONG)fileInformation->nFileIndexHigh << 32) |
    (ULONGLONG)fileInformation->nFileIndexLow;
  return fileInformation->dwVolumeSerialNumber == expectation->volumeSerialNumber &&
    fileIndex == expectation->fileIndex;
}

/** Mở tệp thường bằng handle cấm ghi hoặc rename từ bên ngoài trong suốt thao tác. */
static HANDLE open_guarded_regular_file(
  const wchar_t *filePath,
  const PhysicalDirectoryChain *parentChain,
  const GuardedFileExpectation *expectation
) {
  HANDLE fileHandle = CreateFileW(filePath,
    GENERIC_READ | GENERIC_WRITE | DELETE | FILE_READ_ATTRIBUTES | SYNCHRONIZE,
    FILE_SHARE_READ,
    NULL,
    OPEN_EXISTING,
    FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_SEQUENTIAL_SCAN,
    NULL);
  if (fileHandle == INVALID_HANDLE_VALUE) return INVALID_HANDLE_VALUE;

  BY_HANDLE_FILE_INFORMATION fileInformation;
  if (!GetFileInformationByHandle(fileHandle, &fileInformation)) {
    DWORD errorCode = GetLastError();
    CloseHandle(fileHandle);
    SetLastError(errorCode);
    return INVALID_HANDLE_VALUE;
  }
  if ((fileInformation.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT) != 0) {
    CloseHandle(fileHandle);
    SetLastError(ERROR_REPARSE_TAG_INVALID);
    return INVALID_HANDLE_VALUE;
  }
  if ((fileInformation.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0 ||
    GetFileType(fileHandle) != FILE_TYPE_DISK) {
    CloseHandle(fileHandle);
    SetLastError(ERROR_INVALID_PARAMETER);
    return INVALID_HANDLE_VALUE;
  }
  if (fileInformation.dwVolumeSerialNumber != parentChain->volumeSerialNumber ||
    !file_information_matches_expectation(&fileInformation, expectation)) {
    CloseHandle(fileHandle);
    SetLastError(ERROR_REVISION_MISMATCH);
    return INVALID_HANDLE_VALUE;
  }

  BYTE actualSha256[32];
  if (!calculate_handle_sha256(fileHandle, actualSha256)) {
    DWORD errorCode = GetLastError();
    CloseHandle(fileHandle);
    SetLastError(errorCode);
    return INVALID_HANDLE_VALUE;
  }
  BY_HANDLE_FILE_INFORMATION informationAfterHash;
  if (!GetFileInformationByHandle(fileHandle, &informationAfterHash)) {
    DWORD errorCode = GetLastError();
    CloseHandle(fileHandle);
    SetLastError(errorCode);
    return INVALID_HANDLE_VALUE;
  }
  if (!file_information_matches_expectation(&informationAfterHash, expectation) ||
    informationAfterHash.nFileSizeHigh != fileInformation.nFileSizeHigh ||
    informationAfterHash.nFileSizeLow != fileInformation.nFileSizeLow ||
    memcmp(actualSha256, expectation->sha256, sizeof(actualSha256)) != 0) {
    CloseHandle(fileHandle);
    SetLastError(ERROR_REVISION_MISMATCH);
    return INVALID_HANDLE_VALUE;
  }
  return fileHandle;
}

/** Đổi tên file handle sang tên trong thư mục đã ghim, luôn giữ chính sách không thay thế. */
static BOOL rename_file_handle_without_replacement(
  HANDLE fileHandle,
  const wchar_t *normalizedDestinationPath
) {
  size_t destinationPathLength = wcslen(normalizedDestinationPath);
  size_t fileNameBytes = destinationPathLength * sizeof(wchar_t);
  size_t zeroTerminatedFileNameBytes = (destinationPathLength + 1) * sizeof(wchar_t);
  size_t renameBufferBytes = sizeof(FILE_RENAME_INFO) + zeroTerminatedFileNameBytes;
  if (destinationPathLength == 0 || fileNameBytes > MAXDWORD || renameBufferBytes > MAXDWORD) {
    SetLastError(ERROR_FILENAME_EXCED_RANGE);
    return FALSE;
  }
  FILE_RENAME_INFO *renameInformation =
    (FILE_RENAME_INFO *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, renameBufferBytes);
  if (renameInformation == NULL) {
    SetLastError(ERROR_NOT_ENOUGH_MEMORY);
    return FALSE;
  }
  renameInformation->ReplaceIfExists = FALSE;
  renameInformation->RootDirectory = NULL;
  renameInformation->FileNameLength = (DWORD)fileNameBytes;
  wmemcpy(renameInformation->FileName, normalizedDestinationPath, destinationPathLength + 1);
  BOOL renameSucceeded = SetFileInformationByHandle(fileHandle, FileRenameInfo,
    renameInformation, (DWORD)renameBufferBytes);
  DWORD errorCode = renameSucceeded ? ERROR_SUCCESS : GetLastError();
  HeapFree(GetProcessHeap(), 0, renameInformation);
  if (!renameSucceeded) SetLastError(errorCode);
  return renameSucceeded;
}

/** Phân loại xung đột tệp để caller giữ nguyên dữ liệu và xử lý bằng WAL. */
static BOOL is_guarded_file_conflict_error(DWORD errorCode) {
  return errorCode == ERROR_FILE_EXISTS || errorCode == ERROR_ALREADY_EXISTS ||
    errorCode == ERROR_SHARING_VIOLATION || errorCode == ERROR_LOCK_VIOLATION ||
    errorCode == ERROR_REVISION_MISMATCH || errorCode == ERROR_REPARSE_TAG_INVALID ||
    errorCode == ERROR_NOT_SAME_DEVICE || errorCode == ERROR_FILE_NOT_FOUND ||
    errorCode == ERROR_PATH_NOT_FOUND;
}

/** Gửi đúng một object JSON về protocol channel và giữ Win32 error nguyên số. */
static int write_guarded_file_result(
  const char *operation,
  const char *status,
  const char *reason,
  const char *phase,
  DWORD errorCode,
  BOOL sourceRetained,
  const GuardedFileExpectation *expectation
) {
  if (expectation == NULL) {
    printf("{\"protocol\":\"m4-file-v1\",\"operation\":\"%s\",\"status\":\"%s\","
      "\"reason\":\"%s\",\"phase\":\"%s\",\"win32Error\":%lu,"
      "\"sourceRetained\":%s,\"sourceDev\":null,\"sourceIno\":null,\"sourceSha256\":null}\n",
      operation, status, reason, phase, (unsigned long)errorCode,
      sourceRetained ? "true" : "false");
  } else {
    printf("{\"protocol\":\"m4-file-v1\",\"operation\":\"%s\",\"status\":\"%s\","
      "\"reason\":\"%s\",\"phase\":\"%s\",\"win32Error\":%lu,"
      "\"sourceRetained\":%s,\"sourceDev\":\"%ls\",\"sourceIno\":\"%ls\","
      "\"sourceSha256\":\"%s\"}\n",
      operation, status, reason, phase, (unsigned long)errorCode,
      sourceRetained ? "true" : "false", expectation->volumeSerialText,
      expectation->fileIndexText, expectation->sha256Text);
  }
  fflush(stdout);
  if (strcmp(status, "applied") == 0) return 0;
  if (strcmp(status, "conflict") == 0) return FILE_MUTATION_CONFLICT_EXIT_CODE;
  if (strcmp(status, "invalid") == 0) return INVALID_REQUEST_EXIT_CODE;
  return FAILURE_EXIT_CODE;
}

/** Trả mã ổ đĩa và file index mà hệ điều hành báo cho handle đang giữ. */
static BOOL read_file_identity(HANDLE fileHandle, DWORD *volumeSerialNumber, ULONGLONG *fileIndex) {
  BY_HANDLE_FILE_INFORMATION fileInformation;
  if (!GetFileInformationByHandle(fileHandle, &fileInformation)) return FALSE;
  *volumeSerialNumber = fileInformation.dwVolumeSerialNumber;
  *fileIndex = ((ULONGLONG)fileInformation.nFileIndexHigh << 32) |
    (ULONGLONG)fileInformation.nFileIndexLow;
  return TRUE;
}

/** Kiểm tra hai đường dẫn khác nhau khi Windows so tên không phân biệt hoa/thường. */
static BOOL guarded_paths_are_equal(const wchar_t *firstPath, const wchar_t *secondPath) {
  return CompareStringOrdinal(firstPath, -1, secondPath, -1, TRUE) == CSTR_EQUAL;
}

/** Chạy retire hoặc publish qua handle; protocol v1 không gọi Node.js hay shell. */
static int run_guarded_file_request(int argumentCount, wchar_t **arguments) {
  const wchar_t *operationArgument = argumentCount > 2 ? arguments[2] : L"unknown";
  const char *operationName = "unknown";
  BOOL isRetireOperation = wcscmp(operationArgument, L"retire") == 0;
  BOOL isPublishOperation = wcscmp(operationArgument, L"publish") == 0;
  if (isRetireOperation) operationName = "retire";
  if (isPublishOperation) operationName = "publish";

  int expectedArgumentCount = 8;
  if ((!isRetireOperation && !isPublishOperation) || argumentCount != expectedArgumentCount) {
    return write_guarded_file_result(operationName, "invalid", "invalid-request",
      "before-mutation", ERROR_INVALID_PARAMETER, TRUE, NULL);
  }

  GuardedFileExpectation expectation;
  ZeroMemory(&expectation, sizeof(expectation));
  if (!parse_guarded_file_expectation(arguments[5], arguments[6], arguments[7], &expectation)) {
    return write_guarded_file_result(operationName, "invalid", "invalid-request",
      "before-mutation", ERROR_INVALID_PARAMETER, TRUE, NULL);
  }

  wchar_t sourcePath[MAXIMUM_FILE_PATH_CHARACTERS];
  wchar_t destinationPath[MAXIMUM_FILE_PATH_CHARACTERS];
  wchar_t sourceParentPath[MAXIMUM_FILE_PATH_CHARACTERS];
  wchar_t destinationParentPath[MAXIMUM_FILE_PATH_CHARACTERS];
  wchar_t sourceLeafName[MAXIMUM_FILE_PATH_CHARACTERS];
  wchar_t destinationLeafName[MAXIMUM_FILE_PATH_CHARACTERS];
  const wchar_t *sourceArgument = arguments[3];
  const wchar_t *destinationArgument = arguments[4];
  if (!normalize_guarded_file_path(sourceArgument, sourcePath) ||
    !normalize_guarded_file_path(destinationArgument, destinationPath) ||
    !split_guarded_file_path(sourcePath, sourceParentPath, sourceLeafName) ||
    !split_guarded_file_path(destinationPath, destinationParentPath, destinationLeafName) ||
    guarded_paths_are_equal(sourcePath, destinationPath)) {
    DWORD errorCode = GetLastError();
    if (errorCode == ERROR_SUCCESS) errorCode = ERROR_INVALID_NAME;
    return write_guarded_file_result(operationName, "invalid", "invalid-path",
      "before-mutation", errorCode, TRUE, &expectation);
  }

  PhysicalDirectoryChain sourceParentChain;
  PhysicalDirectoryChain destinationParentChain;
  ZeroMemory(&sourceParentChain, sizeof(sourceParentChain));
  ZeroMemory(&destinationParentChain, sizeof(destinationParentChain));
  HANDLE sourceFileHandle = INVALID_HANDLE_VALUE;
  const char *failureReason = "system-error";
  const char *operationPhase = "before-mutation";
  BOOL sourceRetained = TRUE;
  int resultCode = FAILURE_EXIT_CODE;

  if (!open_physical_directory_chain(sourceParentPath, &sourceParentChain, FALSE)) {
    DWORD errorCode = GetLastError();
    failureReason = errorCode == ERROR_REPARSE_TAG_INVALID ? "reparse-path" : "parent-open-failed";
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (!open_physical_directory_chain(destinationParentPath, &destinationParentChain, TRUE)) {
    DWORD errorCode = GetLastError();
    failureReason = errorCode == ERROR_REPARSE_TAG_INVALID ? "reparse-path" : "parent-open-failed";
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (sourceParentChain.volumeSerialNumber != destinationParentChain.volumeSerialNumber) {
    resultCode = write_guarded_file_result(operationName, "conflict", "cross-volume-path",
      operationPhase, ERROR_NOT_SAME_DEVICE, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (isRetireOperation &&
    !verify_physical_directory_chain(&sourceParentChain)) {
    DWORD errorCode = GetLastError();
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", "parent-changed",
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", "parent-check-failed",
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (isPublishOperation &&
    !verify_physical_directory_chain(&destinationParentChain)) {
    DWORD errorCode = GetLastError();
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", "parent-changed",
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", "parent-check-failed",
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }

  sourceFileHandle = open_guarded_regular_file(sourcePath, &sourceParentChain, &expectation);
  if (sourceFileHandle == INVALID_HANDLE_VALUE) {
    DWORD errorCode = GetLastError();
    if (errorCode == ERROR_REVISION_MISMATCH) failureReason = "expected-state-mismatch";
    else if (errorCode == ERROR_SHARING_VIOLATION || errorCode == ERROR_LOCK_VIOLATION) {
      failureReason = "sharing-conflict";
    } else if (errorCode == ERROR_REPARSE_TAG_INVALID) failureReason = "reparse-file";
    else if (errorCode == ERROR_FILE_NOT_FOUND || errorCode == ERROR_PATH_NOT_FOUND) {
      failureReason = "source-missing";
    } else failureReason = "source-open-failed";
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }

  DWORD sourceVolumeSerialNumber = 0;
  ULONGLONG sourceFileIndex = 0;
  if (!read_file_identity(sourceFileHandle, &sourceVolumeSerialNumber, &sourceFileIndex)) {
    DWORD errorCode = GetLastError();
    resultCode = write_guarded_file_result(operationName, "error", "identity-read-failed",
      operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (sourceVolumeSerialNumber != destinationParentChain.volumeSerialNumber ||
    sourceFileIndex != expectation.fileIndex) {
    resultCode = write_guarded_file_result(operationName, "conflict", "cross-volume-file",
      operationPhase,
      sourceVolumeSerialNumber != destinationParentChain.volumeSerialNumber
        ? ERROR_NOT_SAME_DEVICE
        : ERROR_REVISION_MISMATCH,
      sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }

  // Flush dữ liệu đã kiểm tra trước khi thay tên để staging có nội dung có thể phục hồi.
  if (!FlushFileBuffers(sourceFileHandle)) {
    DWORD errorCode = GetLastError();
    resultCode = write_guarded_file_result(operationName, "error", "source-flush-failed",
      operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  if (!verify_physical_directory_chain(&sourceParentChain) ||
    !verify_physical_directory_chain(&destinationParentChain)) {
    DWORD errorCode = GetLastError();
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", "parent-changed",
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", "parent-check-failed",
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }

  HANDLE destinationDirectoryHandle =
    destinationParentChain.handles[destinationParentChain.count - 1];
  if (!rename_file_handle_without_replacement(
    sourceFileHandle,
    destinationPath)) {
    DWORD errorCode = GetLastError();
    if (errorCode == ERROR_SHARING_VIOLATION || errorCode == ERROR_LOCK_VIOLATION) {
      failureReason = "sharing-conflict";
    } else if (errorCode == ERROR_FILE_EXISTS || errorCode == ERROR_ALREADY_EXISTS) {
      failureReason = "destination-exists";
    } else if (errorCode == ERROR_NOT_SAME_DEVICE) failureReason = "cross-volume-path";
    else failureReason = "rename-failed";
    resultCode = is_guarded_file_conflict_error(errorCode)
      ? write_guarded_file_result(operationName, "conflict", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation)
      : write_guarded_file_result(operationName, "error", failureReason,
        operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }

  sourceRetained = FALSE;
  operationPhase = isRetireOperation ? "retired" : "published";
  if (!FlushFileBuffers(sourceFileHandle) || !FlushFileBuffers(destinationDirectoryHandle)) {
    DWORD errorCode = GetLastError();
    resultCode = write_guarded_file_result(operationName, "error", "mutation-flush-failed",
      operationPhase, errorCode, sourceRetained, &expectation);
    goto cleanup_guarded_file_request;
  }
  resultCode = write_guarded_file_result(operationName, "applied", "none",
    operationPhase, ERROR_SUCCESS, sourceRetained, &expectation);

cleanup_guarded_file_request:
  if (sourceFileHandle != INVALID_HANDLE_VALUE) CloseHandle(sourceFileHandle);
  close_physical_directory_chain(&destinationParentChain);
  close_physical_directory_chain(&sourceParentChain);
  return resultCode;
}

int wmain(void) {
  int argumentCount = 0;
  wchar_t **arguments = CommandLineToArgvW(GetCommandLineW(), &argumentCount);
  HANDLE controlPipe = GetStdHandle(STD_INPUT_HANDLE);
  BYTE *payload = NULL;
  DWORD payloadLength = 0;
  HANDLE job = NULL;
  HANDLE childInputRead = NULL;
  HANDLE childInputWrite = NULL;
  HANDLE writerThread = NULL;
  PROCESS_INFORMATION processInfo;
  STARTUPINFOEXW startupInfo;
  SIZE_T attributeListBytes = 0;
  LPPROC_THREAD_ATTRIBUTE_LIST attributeList = NULL;
  wchar_t *commandLine = NULL;
  int resultCode = FAILURE_EXIT_CODE;
  BOOL processWasAssigned = FALSE;

  ZeroMemory(&processInfo, sizeof(processInfo));
  ZeroMemory(&startupInfo, sizeof(startupInfo));
  if (arguments == NULL) return report_failure(L"CommandLineToArgvW", GetLastError());
  if (argumentCount >= 2 && wcscmp(arguments[1], L"--m4-file-v1") == 0) {
    resultCode = run_guarded_file_request(argumentCount, arguments);
    LocalFree(arguments);
    return resultCode;
  }
  if (argumentCount < 3 || wcscmp(arguments[1], L"--m4-run-v1") != 0 || !is_absolute_windows_path(arguments[2])) {
    resultCode = INVALID_REQUEST_EXIT_CODE;
    goto cleanup;
  }

  DWORD attributes = GetFileAttributesW(arguments[2]);
  if (attributes == INVALID_FILE_ATTRIBUTES || (attributes & FILE_ATTRIBUTE_DIRECTORY) != 0) {
    resultCode = report_failure(L"validate executable", GetLastError());
    goto cleanup;
  }

  resultCode = read_start_request(controlPipe, &payload, &payloadLength);
  if (resultCode != 0) goto cleanup;
  commandLine = build_command_line(argumentCount, arguments);
  if (commandLine == NULL) {
    resultCode = report_failure(L"build command line", ERROR_INSUFFICIENT_BUFFER);
    goto cleanup;
  }

  job = CreateJobObjectW(NULL, NULL);
  if (job == NULL) {
    resultCode = report_failure(L"CreateJobObjectW", GetLastError());
    goto cleanup;
  }
  JOBOBJECT_EXTENDED_LIMIT_INFORMATION jobLimits;
  ZeroMemory(&jobLimits, sizeof(jobLimits));
  jobLimits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
  if (!SetInformationJobObject(job, JobObjectExtendedLimitInformation, &jobLimits, sizeof(jobLimits))) {
    resultCode = report_failure(L"SetInformationJobObject", GetLastError());
    goto cleanup;
  }

  SECURITY_ATTRIBUTES inheritableHandles;
  inheritableHandles.nLength = sizeof(inheritableHandles);
  inheritableHandles.lpSecurityDescriptor = NULL;
  inheritableHandles.bInheritHandle = TRUE;
  if (!CreatePipe(&childInputRead, &childInputWrite, &inheritableHandles, 0) ||
    !SetHandleInformation(childInputWrite, HANDLE_FLAG_INHERIT, 0)) {
    resultCode = report_failure(L"create child stdin", GetLastError());
    goto cleanup;
  }

  InitializeProcThreadAttributeList(NULL, 1, 0, &attributeListBytes);
  attributeList = (LPPROC_THREAD_ATTRIBUTE_LIST)HeapAlloc(GetProcessHeap(), 0, attributeListBytes);
  if (attributeList == NULL || !InitializeProcThreadAttributeList(attributeList, 1, 0, &attributeListBytes)) {
    resultCode = report_failure(L"InitializeProcThreadAttributeList", GetLastError());
    goto cleanup;
  }
  HANDLE inheritedChildHandles[3] = { childInputRead, GetStdHandle(STD_OUTPUT_HANDLE), GetStdHandle(STD_ERROR_HANDLE) };
  if (inheritedChildHandles[1] == NULL || inheritedChildHandles[1] == INVALID_HANDLE_VALUE ||
    inheritedChildHandles[2] == NULL || inheritedChildHandles[2] == INVALID_HANDLE_VALUE ||
    !UpdateProcThreadAttribute(attributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inheritedChildHandles,
      sizeof(inheritedChildHandles), NULL, NULL)) {
    resultCode = report_failure(L"UpdateProcThreadAttribute", GetLastError());
    goto cleanup;
  }
  startupInfo.StartupInfo.cb = sizeof(startupInfo);
  startupInfo.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
  startupInfo.StartupInfo.hStdInput = childInputRead;
  startupInfo.StartupInfo.hStdOutput = inheritedChildHandles[1];
  startupInfo.StartupInfo.hStdError = inheritedChildHandles[2];
  startupInfo.lpAttributeList = attributeList;

  if (!CreateProcessW(arguments[2], commandLine, NULL, NULL, TRUE,
    CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT,
    NULL, NULL, &startupInfo.StartupInfo, &processInfo)) {
    resultCode = report_failure(L"CreateProcessW", GetLastError());
    goto cleanup;
  }
  CloseHandle(childInputRead);
  childInputRead = NULL;

  if (!AssignProcessToJobObject(job, processInfo.hProcess)) {
    DWORD errorCode = GetLastError();
    TerminateProcess(processInfo.hProcess, FAILURE_EXIT_CODE);
    WaitForSingleObject(processInfo.hProcess, INFINITE);
    resultCode = report_failure(L"AssignProcessToJobObject", errorCode);
    goto cleanup;
  }
  processWasAssigned = TRUE;

  int pendingControl = read_pending_control(controlPipe);
  if (pendingControl != 0) {
    resultCode = terminate_and_wait(job, CANCELLED_EXIT_CODE) ? CANCELLED_EXIT_CODE : report_failure(L"cancel before resume", GetLastError());
    goto cleanup;
  }
  if (ResumeThread(processInfo.hThread) == (DWORD)-1) {
    DWORD errorCode = GetLastError();
    terminate_and_wait(job, FAILURE_EXIT_CODE);
    resultCode = report_failure(L"ResumeThread", errorCode);
    goto cleanup;
  }
  CloseHandle(processInfo.hThread);
  processInfo.hThread = NULL;

  if (payloadLength > 0) {
    ChildInputWriterContext *writerContext = (ChildInputWriterContext *)HeapAlloc(GetProcessHeap(), HEAP_ZERO_MEMORY, sizeof(ChildInputWriterContext));
    if (writerContext == NULL) {
      terminate_and_wait(job, FAILURE_EXIT_CODE);
      resultCode = report_failure(L"allocate stdin writer", ERROR_NOT_ENOUGH_MEMORY);
      goto cleanup;
    }
    writerContext->pipe = childInputWrite;
    writerContext->payload = payload;
    writerContext->payloadLength = payloadLength;
    writerThread = CreateThread(NULL, 0, write_child_input, writerContext, 0, NULL);
    if (writerThread == NULL) {
      DWORD errorCode = GetLastError();
      CloseHandle(childInputWrite);
      childInputWrite = NULL;
      HeapFree(GetProcessHeap(), 0, writerContext);
      terminate_and_wait(job, FAILURE_EXIT_CODE);
      resultCode = report_failure(L"CreateThread stdin writer", errorCode);
      goto cleanup;
    }
    childInputWrite = NULL;
    payload = NULL;
  } else {
    CloseHandle(childInputWrite);
    childInputWrite = NULL;
  }

  for (;;) {
    int controlState = read_pending_control(controlPipe);
    if (controlState != 0) {
      if (!terminate_and_wait(job, CANCELLED_EXIT_CODE)) {
        resultCode = report_failure(L"terminate job", GetLastError());
        goto cleanup;
      }
      resultCode = CANCELLED_EXIT_CODE;
      break;
    }

    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
    ZeroMemory(&accounting, sizeof(accounting));
    if (!QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), NULL)) {
      DWORD errorCode = GetLastError();
      terminate_and_wait(job, FAILURE_EXIT_CODE);
      resultCode = report_failure(L"QueryInformationJobObject", errorCode);
      goto cleanup;
    }
    if (accounting.ActiveProcesses == 0) {
      DWORD childExitCode = FAILURE_EXIT_CODE;
      if (GetExitCodeProcess(processInfo.hProcess, &childExitCode)) resultCode = (int)childExitCode;
      else resultCode = report_failure(L"GetExitCodeProcess", GetLastError());
      break;
    }
    Sleep(10);
  }

  if (writerThread != NULL) WaitForSingleObject(writerThread, INFINITE);

cleanup:
  if (processWasAssigned && job != NULL) {
    JOBOBJECT_BASIC_ACCOUNTING_INFORMATION accounting;
    if (QueryInformationJobObject(job, JobObjectBasicAccountingInformation, &accounting, sizeof(accounting), NULL) &&
      accounting.ActiveProcesses > 0) {
      terminate_and_wait(job, FAILURE_EXIT_CODE);
    }
  }
  if (writerThread != NULL) CloseHandle(writerThread);
  if (childInputRead != NULL) CloseHandle(childInputRead);
  if (childInputWrite != NULL) CloseHandle(childInputWrite);
  if (processInfo.hThread != NULL) CloseHandle(processInfo.hThread);
  if (processInfo.hProcess != NULL) CloseHandle(processInfo.hProcess);
  if (job != NULL) CloseHandle(job);
  if (attributeList != NULL) {
    DeleteProcThreadAttributeList(attributeList);
    HeapFree(GetProcessHeap(), 0, attributeList);
  }
  if (commandLine != NULL) HeapFree(GetProcessHeap(), 0, commandLine);
  if (payload != NULL) HeapFree(GetProcessHeap(), 0, payload);
  if (arguments != NULL) LocalFree(arguments);
  return resultCode;
}
