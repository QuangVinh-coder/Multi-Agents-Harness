"""The Windows functions that scripts/guarded_run.py needs, with their structures and numbers.

Importing this file works on Windows only. It holds no rules of its own: the limits and the exit codes are
in guarded_run.py, the life of a run in guarded_run_job.py, the temporary folders in guarded_run_folder.py.
"""

import ctypes
import threading
from ctypes import wintypes

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
userenv = ctypes.WinDLL("userenv", use_last_error=True)

SizeType = ctypes.c_size_t
HandlerRoutine = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.DWORD)

JOB_BASIC_ACCOUNTING_INFORMATION = 1
JOB_ASSOCIATE_COMPLETION_PORT_INFORMATION = 7
JOB_EXTENDED_LIMIT_INFORMATION = 9
JOB_LIMIT_ACTIVE_PROCESS = 0x0008
JOB_LIMIT_JOB_MEMORY = 0x0200
JOB_LIMIT_KILL_ON_JOB_CLOSE = 0x2000

JOB_MESSAGE_PROCESS_LIMIT = 3
JOB_MESSAGE_NEW_PROCESS = 6
JOB_MESSAGE_EXIT_PROCESS = 7
JOB_MESSAGE_ABNORMAL_EXIT_PROCESS = 8
JOB_MESSAGE_MEMORY_LIMIT = 10

CREATE_SUSPENDED = 0x00000004
EXTENDED_STARTUP_INFORMATION_PRESENT = 0x00080000
STARTUP_USES_STANDARD_HANDLES = 0x00000100
ATTRIBUTE_HANDLE_LIST = 0x00020002
ATTRIBUTE_JOB_LIST = 0x0002000D
DUPLICATE_SAME_ACCESS = 0x00000002
STANDARD_INPUT = -10
STANDARD_OUTPUT = -11
STANDARD_ERROR = -12
INVALID_HANDLE = ctypes.c_void_p(-1).value
RESUME_FAILED = 0xFFFFFFFF

WAIT_SIGNALED = 0x00000000
WAIT_ABANDONED = 0x00000080
ERROR_ACCESS_DENIED = 5
PROCESS_QUERY_LIMITED_INFORMATION = 0x00001000
SYNCHRONIZE = 0x00100000

DELETE_ACCESS = 0x00010000
SHARE_READ_WRITE_DELETE = 0x00000007
OPEN_EXISTING = 3
OPEN_LINK_ITSELF = 0x00200000
OPEN_FOLDERS_TOO = 0x02000000
FILE_DISPOSITION_INFORMATION_EXTENDED = 21
DISPOSITION_DELETE = 0x01
DISPOSITION_NAME_GONE_AT_ONCE = 0x02
DISPOSITION_IGNORE_READ_ONLY = 0x10

CONTROL_C_EVENT = 0
CONTROL_BREAK_EVENT = 1
# Windows ends a program about 5 seconds after its console window was closed.
SECONDS_LEFT_AFTER_WINDOW_CLOSED = 4.5

TOKEN_QUERY = 0x0008


class JobBasicLimits(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", SizeType), ("MaximumWorkingSetSize", SizeType),
        ("ActiveProcessLimit", wintypes.DWORD), ("Affinity", SizeType),
        ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD),
    ]


class JobExtendedLimits(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", JobBasicLimits), ("IoInfo", ctypes.c_uint64 * 6),
        ("ProcessMemoryLimit", SizeType), ("JobMemoryLimit", SizeType),
        ("PeakProcessMemoryUsed", SizeType), ("PeakJobMemoryUsed", SizeType),
    ]


class JobAccounting(ctypes.Structure):
    _fields_ = [
        ("TotalUserTime", ctypes.c_int64), ("TotalKernelTime", ctypes.c_int64),
        ("ThisPeriodTotalUserTime", ctypes.c_int64), ("ThisPeriodTotalKernelTime", ctypes.c_int64),
        ("TotalPageFaultCount", wintypes.DWORD), ("TotalProcesses", wintypes.DWORD),
        ("ActiveProcesses", wintypes.DWORD), ("TotalTerminatedProcesses", wintypes.DWORD),
    ]


class JobCompletionPort(ctypes.Structure):
    _fields_ = [("CompletionKey", ctypes.c_void_p), ("CompletionPort", wintypes.HANDLE)]


class StartupInformation(ctypes.Structure):
    _fields_ = [
        ("cb", wintypes.DWORD), ("lpReserved", wintypes.LPWSTR), ("lpDesktop", wintypes.LPWSTR),
        ("lpTitle", wintypes.LPWSTR), ("dwX", wintypes.DWORD), ("dwY", wintypes.DWORD),
        ("dwXSize", wintypes.DWORD), ("dwYSize", wintypes.DWORD), ("dwXCountChars", wintypes.DWORD),
        ("dwYCountChars", wintypes.DWORD), ("dwFillAttribute", wintypes.DWORD), ("dwFlags", wintypes.DWORD),
        ("wShowWindow", wintypes.WORD), ("cbReserved2", wintypes.WORD), ("lpReserved2", ctypes.c_void_p),
        ("hStdInput", wintypes.HANDLE), ("hStdOutput", wintypes.HANDLE), ("hStdError", wintypes.HANDLE),
    ]


class ExtendedStartupInformation(ctypes.Structure):
    _fields_ = [("StartupInfo", StartupInformation), ("lpAttributeList", ctypes.c_void_p)]


class ProcessInformation(ctypes.Structure):
    _fields_ = [
        ("hProcess", wintypes.HANDLE), ("hThread", wintypes.HANDLE),
        ("dwProcessId", wintypes.DWORD), ("dwThreadId", wintypes.DWORD),
    ]


def declare(library, name, result_type, *argument_types):
    """Tells ctypes the types of one function; without them it cuts 64-bit handles down to 32 bits."""
    function = getattr(library, name)
    function.restype = result_type
    function.argtypes = argument_types
    return function


create_job_object = declare(kernel32, "CreateJobObjectW", wintypes.HANDLE, ctypes.c_void_p, wintypes.LPCWSTR)
set_job_information = declare(
    kernel32, "SetInformationJobObject", wintypes.BOOL, wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
query_job_information = declare(
    kernel32, "QueryInformationJobObject", wintypes.BOOL,
    wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD, ctypes.c_void_p)
terminate_job_object = declare(kernel32, "TerminateJobObject", wintypes.BOOL, wintypes.HANDLE, wintypes.UINT)
create_completion_port = declare(
    kernel32, "CreateIoCompletionPort", wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE, SizeType, wintypes.DWORD)
get_completion_status = declare(
    kernel32, "GetQueuedCompletionStatus", wintypes.BOOL,
    wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD), ctypes.POINTER(SizeType),
    ctypes.POINTER(ctypes.c_void_p), wintypes.DWORD)
initialize_attribute_list = declare(
    kernel32, "InitializeProcThreadAttributeList", wintypes.BOOL,
    ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(SizeType))
update_attribute = declare(
    kernel32, "UpdateProcThreadAttribute", wintypes.BOOL,
    ctypes.c_void_p, wintypes.DWORD, SizeType, ctypes.c_void_p, SizeType, ctypes.c_void_p, ctypes.c_void_p)
delete_attribute_list = declare(kernel32, "DeleteProcThreadAttributeList", None, ctypes.c_void_p)
create_process = declare(
    kernel32, "CreateProcessW", wintypes.BOOL,
    wintypes.LPCWSTR, wintypes.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, wintypes.BOOL, wintypes.DWORD,
    ctypes.c_void_p, wintypes.LPCWSTR, ctypes.c_void_p, ctypes.POINTER(ProcessInformation))
resume_thread = declare(kernel32, "ResumeThread", wintypes.DWORD, wintypes.HANDLE)
get_standard_handle = declare(kernel32, "GetStdHandle", wintypes.HANDLE, wintypes.DWORD)
get_current_process = declare(kernel32, "GetCurrentProcess", wintypes.HANDLE)
duplicate_handle = declare(
    kernel32, "DuplicateHandle", wintypes.BOOL,
    wintypes.HANDLE, wintypes.HANDLE, wintypes.HANDLE, ctypes.POINTER(wintypes.HANDLE),
    wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
close_handle = declare(kernel32, "CloseHandle", wintypes.BOOL, wintypes.HANDLE)
wait_for_object = declare(kernel32, "WaitForSingleObject", wintypes.DWORD, wintypes.HANDLE, wintypes.DWORD)
get_exit_code = declare(
    kernel32, "GetExitCodeProcess", wintypes.BOOL, wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
open_process = declare(kernel32, "OpenProcess", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
get_process_times = declare(
    kernel32, "GetProcessTimes", wintypes.BOOL, wintypes.HANDLE, ctypes.POINTER(ctypes.c_uint64),
    ctypes.POINTER(ctypes.c_uint64), ctypes.POINTER(ctypes.c_uint64), ctypes.POINTER(ctypes.c_uint64))
create_mutex = declare(
    kernel32, "CreateMutexW", wintypes.HANDLE, ctypes.c_void_p, wintypes.BOOL, wintypes.LPCWSTR)
release_mutex = declare(kernel32, "ReleaseMutex", wintypes.BOOL, wintypes.HANDLE)
create_file = declare(
    kernel32, "CreateFileW", wintypes.HANDLE, wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
    ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
set_file_information = declare(
    kernel32, "SetFileInformationByHandle", wintypes.BOOL,
    wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD)
set_console_handler = declare(kernel32, "SetConsoleCtrlHandler", wintypes.BOOL, HandlerRoutine, wintypes.BOOL)
get_system_directory = declare(kernel32, "GetSystemDirectoryW", wintypes.UINT, wintypes.LPWSTR, wintypes.UINT)
open_process_token = declare(
    advapi32, "OpenProcessToken", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD, ctypes.POINTER(wintypes.HANDLE))
get_user_profile_directory = declare(
    userenv, "GetUserProfileDirectoryW", wintypes.BOOL,
    wintypes.HANDLE, wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD))


def require(result):
    """Returns the result of a Windows call, or raises the Windows error when the call failed."""
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


def read_system_directory():
    """Returns the folder of Windows' own programs, whatever the environment variables say."""
    buffer = ctypes.create_unicode_buffer(wintypes.MAX_PATH)
    require(get_system_directory(buffer, wintypes.MAX_PATH))
    return buffer.value


def read_user_folder():
    """Returns the folder of the signed-in user, for example C:\\Users\\Name, whatever the environment says.

    Many tests set USERPROFILE, and most ways to ask for this folder (SHGetKnownFolderPath too) follow it.
    """
    token = wintypes.HANDLE()
    require(open_process_token(get_current_process(), TOKEN_QUERY, ctypes.byref(token)))
    try:
        length = wintypes.DWORD(wintypes.MAX_PATH)
        buffer = ctypes.create_unicode_buffer(length.value)
        require(get_user_profile_directory(token, buffer, ctypes.byref(length)))
        return buffer.value
    finally:
        close_handle(token)


def read_running_process_start(process_number):
    """Returns the start time of a running process, or None when no process with this number runs.

    Windows gives the number of an ended process to a new one, so a number names a process only together
    with its start time.
    """
    process = open_process(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, False, process_number)
    if not process:
        return None
    try:
        if wait_for_object(process, 0) == WAIT_SIGNALED:
            return None
        start_time = ctypes.c_uint64()
        unused_time = ctypes.c_uint64()
        require(get_process_times(
            process, ctypes.byref(start_time), ctypes.byref(unused_time), ctypes.byref(unused_time),
            ctypes.byref(unused_time)))
        return start_time.value
    finally:
        close_handle(process)


class Interruption:
    """Remembers that the user pressed Ctrl+C or Ctrl+Break, or closed the console window.

    The run reads `requested` several times a second, ends its processes, and removes its folder. Without this,
    Python would raise KeyboardInterrupt at any line, also in the middle of that cleanup.
    """

    def __init__(self):
        self.requested = False
        self.cleanup_finished = threading.Event()
        # WARNING: Windows keeps only the address of this function. Without the reference in this field Python
        # would free it, and the next Ctrl+C would crash the wrapper before it has cleaned up.
        self.handler = HandlerRoutine(self.handle_console_event)
        require(set_console_handler(self.handler, True))

    def handle_console_event(self, event_number):
        """Runs in a thread of its own, started by Windows, and tells Windows that the event is taken care of."""
        self.requested = True
        if event_number not in (CONTROL_C_EVENT, CONTROL_BREAK_EVENT):
            # WARNING: after a closed window Windows ends the wrapper as soon as this function returns.
            # Returning before the cleanup is finished would leave the temporary folder behind.
            self.cleanup_finished.wait(SECONDS_LEFT_AFTER_WINDOW_CLOSED)
        return True
