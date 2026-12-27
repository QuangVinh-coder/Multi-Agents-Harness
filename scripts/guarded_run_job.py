"""Runs one command inside a Windows job object and watches its limits (used by scripts/guarded_run.py).

A job object is a group of processes that Windows itself keeps together: whatever a member starts is a member
too, Windows refuses a process or memory above the limits, and it ends all members when the last handle to the
group is closed, also when the wrapper is killed.
Not covered: a program that asks a Windows service (Task Scheduler, WMI) to start something, because the
service starts it and not the command.
"""

import ctypes
import msvcrt
import os
import shutil
import subprocess
import time
from ctypes import wintypes
from dataclasses import dataclass

import guarded_run_windows as windows

REASON_FINISHED = "command finished"
REASON_PROCESS_LIMIT = "process limit"
REASON_MEMORY_LIMIT = "memory limit"
REASON_TIME_LIMIT = "time limit"
REASON_INTERRUPTED = "interrupted"

MILLISECONDS_BETWEEN_LOOKS = 50
# After the command has ended; short, because the caller is waiting for the exit code.
MILLISECONDS_BETWEEN_LAST_LOOKS = 2
MESSAGES_PER_LOOK = 1000
# Programs that are already on their way out when the command ends should not be reported as left over.
SECONDS_FOR_LAST_PROCESSES = 0.5
SECONDS_TO_END_ALL_PROCESSES = 30
SECONDS_BETWEEN_END_ORDERS = 0.02
EXIT_CODE_OF_ENDED_PROCESSES = 1

BATCH_FILE_SUFFIXES = (".cmd", ".bat")
# Every other ASCII character makes the Windows command interpreter need quotes around the argument.
CHARACTERS_SAFE_IN_BATCH_ARGUMENTS = "#$*+-./:?@\\_"


class CommandCannotStart(Exception):
    """The command does not exist, is not a program, or has an argument that Windows cannot pass on."""


@dataclass
class Limits:
    """How much one run may use before all of its processes are ended."""

    process_count: int
    memory_bytes: int
    seconds: float


@dataclass
class RunResult:
    """What happened in one run. The exit code is the command's own, or None when the wrapper ended it."""

    reason: str
    command_exit_code: int
    seconds: float
    peak_processes: int
    total_processes: int
    peak_memory_bytes: int
    processes_ended_at_end: int
    processes_still_alive: int


class ProcessGroup:
    """One job object with its limits and the port on which Windows reports what happens in it.

    WARNING: no process may inherit or receive a handle to the job. Windows ends the processes when the last
    handle closes, so a second one would keep a runaway command alive after the wrapper was killed.
    """

    def __init__(self, limits):
        self.job = windows.require(windows.create_job_object(None, None))
        self.message_port = windows.require(
            windows.create_completion_port(windows.INVALID_HANDLE, None, 0, 1))
        extended_limits = windows.JobExtendedLimits()
        extended_limits.BasicLimitInformation.LimitFlags = (
            windows.JOB_LIMIT_KILL_ON_JOB_CLOSE | windows.JOB_LIMIT_ACTIVE_PROCESS | windows.JOB_LIMIT_JOB_MEMORY)
        extended_limits.BasicLimitInformation.ActiveProcessLimit = limits.process_count
        extended_limits.JobMemoryLimit = limits.memory_bytes
        windows.require(windows.set_job_information(
            self.job, windows.JOB_EXTENDED_LIMIT_INFORMATION,
            ctypes.byref(extended_limits), ctypes.sizeof(extended_limits)))
        # WARNING: connect the port while the job is still empty; a message sent before that is lost.
        port_information = windows.JobCompletionPort(None, self.message_port)
        windows.require(windows.set_job_information(
            self.job, windows.JOB_ASSOCIATE_COMPLETION_PORT_INFORMATION,
            ctypes.byref(port_information), ctypes.sizeof(port_information)))

    def read_messages(self, milliseconds):
        """Waits this long for the first message from Windows and returns all that are there, at most 1,000.

        The upper number keeps a command that starts and ends processes very fast from holding the wrapper in
        here, where it would not notice the time limit.
        """
        messages = []
        milliseconds_to_wait = milliseconds
        while len(messages) < MESSAGES_PER_LOOK:
            message = self.next_message(milliseconds_to_wait)
            if message is None:
                break
            messages.append(message)
            milliseconds_to_wait = 0
        return messages

    def next_message(self, milliseconds):
        """Returns the number of the next message from Windows, or None when none came in this time."""
        message = wintypes.DWORD()
        completion_key = windows.SizeType()
        process_number = ctypes.c_void_p()
        is_message = windows.get_completion_status(
            self.message_port, ctypes.byref(message), ctypes.byref(completion_key),
            ctypes.byref(process_number), milliseconds)
        if is_message:
            return message.value
        return None

    def read_accounting(self):
        """Returns how many processes the job has now and had in total."""
        accounting = windows.JobAccounting()
        windows.require(windows.query_job_information(
            self.job, windows.JOB_BASIC_ACCOUNTING_INFORMATION,
            ctypes.byref(accounting), ctypes.sizeof(accounting), None))
        return accounting

    def read_peak_memory_bytes(self):
        """Returns the most memory that all processes together had committed, or wanted to, at one moment.

        A request that Windows refused counts too (seen on Windows 11), so a peak above the limit means that
        the limit was reached.
        """
        extended_limits = windows.JobExtendedLimits()
        windows.require(windows.query_job_information(
            self.job, windows.JOB_EXTENDED_LIMIT_INFORMATION,
            ctypes.byref(extended_limits), ctypes.sizeof(extended_limits), None))
        return extended_limits.PeakJobMemoryUsed

    def end_all_processes(self):
        """Ends every process of the job and returns how many are still alive after 30 seconds, normally 0.

        The order is repeated, because a process that is just being created could be missed by a single one.
        """
        give_up_at = time.monotonic() + SECONDS_TO_END_ALL_PROCESSES
        while self.read_accounting().ActiveProcesses > 0 and time.monotonic() < give_up_at:
            windows.require(windows.terminate_job_object(self.job, EXIT_CODE_OF_ENDED_PROCESSES))
            time.sleep(SECONDS_BETWEEN_END_ORDERS)
        return self.read_accounting().ActiveProcesses

    def close(self):
        """Gives the job back; Windows ends whatever is still in it."""
        windows.close_handle(self.job)
        windows.close_handle(self.message_port)


def run_command(command, limits, interruption, output_file=None):
    """Runs the command until it ends, reaches a limit, or the user interrupts it, and returns a RunResult.

    When this function returns or raises, no process of the command is left. The command writes to the
    wrapper's own output, or to output_file when the wrapper itself has to read the answer.
    """
    application_path, command_line = build_command_line(command)
    group = ProcessGroup(limits)
    try:
        process = start_in_group(group, application_path, command_line, output_file)
        try:
            return watch_until_end(group, process, limits, interruption)
        finally:
            windows.close_handle(process)
    finally:
        group.close()


def watch_until_end(group, process, limits, interruption):
    """Waits for the first reason to stop, then ends what is left and collects the numbers."""
    started_at = time.monotonic()
    running_processes = 0
    peak_processes = 0
    command_ended_at = None
    reason = None
    while reason is None:
        # WARNING: first look whether the command has ended, then read the messages. A command that breaks down
        # at a limit ends by itself; in the other order the message about the limit could come in between and
        # be overlooked, and the run would pass as a normal end.
        if command_ended_at is None and windows.wait_for_object(process, 0) == windows.WAIT_SIGNALED:
            command_ended_at = time.monotonic()
        milliseconds_to_wait = MILLISECONDS_BETWEEN_LOOKS
        if command_ended_at is not None:
            milliseconds_to_wait = MILLISECONDS_BETWEEN_LAST_LOOKS
        messages = group.read_messages(milliseconds_to_wait)
        active_processes = group.read_accounting().ActiveProcesses
        # The messages also show a peak that begins and ends between two looks at the counter.
        for message in messages:
            if message == windows.JOB_MESSAGE_NEW_PROCESS:
                running_processes += 1
            if message in (windows.JOB_MESSAGE_EXIT_PROCESS, windows.JOB_MESSAGE_ABNORMAL_EXIT_PROCESS):
                running_processes -= 1
            peak_processes = max(peak_processes, running_processes)
        peak_processes = max(peak_processes, active_processes)
        is_memory_limit_reached = group.read_peak_memory_bytes() > limits.memory_bytes

        now = time.monotonic()
        if windows.JOB_MESSAGE_PROCESS_LIMIT in messages:
            reason = REASON_PROCESS_LIMIT
        elif windows.JOB_MESSAGE_MEMORY_LIMIT in messages or is_memory_limit_reached:
            reason = REASON_MEMORY_LIMIT
        elif interruption.requested:
            reason = REASON_INTERRUPTED
        elif command_ended_at is not None:
            if active_processes == 0 or now - command_ended_at >= SECONDS_FOR_LAST_PROCESSES:
                reason = REASON_FINISHED
        elif now - started_at >= limits.seconds:
            reason = REASON_TIME_LIMIT

    accounting = group.read_accounting()
    processes_still_alive = group.end_all_processes()
    command_exit_code = None
    if reason == REASON_FINISHED:
        exit_code = wintypes.DWORD()
        windows.require(windows.get_exit_code(process, ctypes.byref(exit_code)))
        command_exit_code = exit_code.value
    return RunResult(
        reason=reason,
        command_exit_code=command_exit_code,
        seconds=time.monotonic() - started_at,
        peak_processes=peak_processes,
        total_processes=accounting.TotalProcesses,
        peak_memory_bytes=group.read_peak_memory_bytes(),
        processes_ended_at_end=accounting.ActiveProcesses,
        processes_still_alive=processes_still_alive,
    )


def start_in_group(group, application_path, command_line, output_file):
    """Starts the program as the first member of the job and returns its process handle.

    WARNING: the program is created suspended and as a member of the job in one step, and runs only after
    that. Adding it to the job after its creation would leave a moment in which a killed wrapper leaves it
    behind, or in which it starts a process outside the limits.
    """
    standard_handles = StandardHandles(output_file)
    try:
        handles_to_inherit = standard_handles.list_usable()
        attribute_count = 1
        if handles_to_inherit:
            attribute_count = 2
        attribute_list_size = windows.SizeType(0)
        windows.initialize_attribute_list(None, attribute_count, 0, ctypes.byref(attribute_list_size))
        attribute_list = ctypes.create_string_buffer(attribute_list_size.value)
        windows.require(windows.initialize_attribute_list(
            attribute_list, attribute_count, 0, ctypes.byref(attribute_list_size)))
        try:
            job_list = (wintypes.HANDLE * 1)(group.job)
            windows.require(windows.update_attribute(
                attribute_list, 0, windows.ATTRIBUTE_JOB_LIST, job_list, ctypes.sizeof(job_list), None, None))
            if handles_to_inherit:
                # Only these three reach the command, whatever else the wrapper has open.
                handle_list = (wintypes.HANDLE * len(handles_to_inherit))(*handles_to_inherit)
                windows.require(windows.update_attribute(
                    attribute_list, 0, windows.ATTRIBUTE_HANDLE_LIST,
                    handle_list, ctypes.sizeof(handle_list), None, None))

            startup = windows.ExtendedStartupInformation()
            startup.StartupInfo.cb = ctypes.sizeof(startup)
            startup.StartupInfo.dwFlags = windows.STARTUP_USES_STANDARD_HANDLES
            startup.StartupInfo.hStdInput = standard_handles.input
            startup.StartupInfo.hStdOutput = standard_handles.output
            startup.StartupInfo.hStdError = standard_handles.error
            startup.lpAttributeList = ctypes.cast(attribute_list, ctypes.c_void_p)

            created = windows.ProcessInformation()
            is_created = windows.create_process(
                application_path, ctypes.create_unicode_buffer(command_line), None, None,
                bool(handles_to_inherit),
                windows.CREATE_SUSPENDED | windows.EXTENDED_STARTUP_INFORMATION_PRESENT,
                None, None, ctypes.byref(startup), ctypes.byref(created))
            if not is_created:
                start_error = ctypes.WinError(ctypes.get_last_error())
                raise CommandCannotStart(f"Windows cannot start {application_path}: {start_error.strerror}")
        finally:
            windows.delete_attribute_list(attribute_list)
    finally:
        standard_handles.close()
    if windows.resume_thread(created.hThread) == windows.RESUME_FAILED:
        raise ctypes.WinError(ctypes.get_last_error())
    windows.close_handle(created.hThread)
    return created.hProcess


class StandardHandles:
    """Copies of the wrapper's input, output, and error output that the command may inherit."""

    def __init__(self, output_file):
        self.input = copy_for_command(windows.get_standard_handle(windows.STANDARD_INPUT))
        if output_file is None:
            self.output = copy_for_command(windows.get_standard_handle(windows.STANDARD_OUTPUT))
        else:
            self.output = copy_for_command(msvcrt.get_osfhandle(output_file.fileno()))
        self.error = copy_for_command(windows.get_standard_handle(windows.STANDARD_ERROR))

    def list_usable(self):
        """Returns the copies that exist; a wrapper started without a console can miss some."""
        usable_handles = []
        for handle in (self.input, self.output, self.error):
            if handle is not None:
                usable_handles.append(handle)
        return usable_handles

    def close(self):
        """Closes the wrapper's copies; the command keeps its own."""
        for handle in self.list_usable():
            windows.close_handle(handle)


def copy_for_command(handle):
    """Returns an inheritable copy of the handle, or None when there is nothing to copy."""
    if handle is None or handle == windows.INVALID_HANDLE:
        return None
    this_process = windows.get_current_process()
    handle_copy = wintypes.HANDLE()
    is_copied = windows.duplicate_handle(
        this_process, handle, this_process, ctypes.byref(handle_copy), 0, True, windows.DUPLICATE_SAME_ACCESS)
    if not is_copied:
        return None
    return handle_copy.value


def find_program(name):
    """Returns the full path of a program, found by its short name as in a terminal: npx is npx.cmd."""
    endings = [ending for ending in os.environ.get("PATHEXT", ".EXE;.CMD;.BAT").lower().split(";") if ending]
    names_to_try = [name]
    if os.path.dirname(name) and not name.lower().endswith(tuple(endings)):
        # Python before 3.12 does not add the endings to a name with a folder in it.
        names_to_try = [name + ending for ending in endings]
    for name_to_try in names_to_try:
        program_path = shutil.which(name_to_try)
        if program_path is not None:
            return os.path.abspath(program_path)
    raise CommandCannotStart(f"the program {name!r} was not found")


def build_command_line(command):
    """Returns the program file and the command line that carry the arguments unchanged to the command.

    Windows starts a program with one single text, not with a list, so each argument needs the right quotes.
    npx and npm are batch files (.cmd): the command interpreter reads their arguments with other rules.
    """
    for argument in command:
        if "\0" in argument:
            raise CommandCannotStart("an argument holds a NUL character")
    program_path = find_program(command[0])
    if not program_path.lower().endswith(BATCH_FILE_SUFFIXES):
        return program_path, subprocess.list2cmdline(command)
    interpreter_path = os.path.join(windows.read_system_directory(), "cmd.exe")
    quoted_parts = [f'"{program_path}"']
    for argument in command[1:]:
        quoted_parts.append(quote_for_batch_file(argument))
    # /e:ON is needed for the percent sign below, /v:OFF keeps exclamation marks, /d skips startup commands of
    # the registry, and /c removes the outer pair of quotes.
    return interpreter_path, f'cmd.exe /e:ON /v:OFF /d /c "{" ".join(quoted_parts)}"'


def quote_for_batch_file(argument):
    """Returns the argument in the form that reaches a program behind a batch file unchanged.

    WARNING: the normal Windows quoting is not enough here. The command interpreter would read characters such
    as & or | in an argument as a second command and run it.
    """
    if "\n" in argument or "\r" in argument:
        raise CommandCannotStart("a batch file (.cmd, .bat) cannot receive an argument with a line break")
    needs_quotes = argument == "" or argument.endswith("\\")
    quoted_text = ""
    backslashes_before = 0
    for character in argument:
        is_plain = character.isalnum() or character in CHARACTERS_SAFE_IN_BATCH_ARGUMENTS
        if character.isascii() and not is_plain:
            needs_quotes = True
        if character == '"':
            # Backslashes before a quote count double, and a doubled quote stands for one quote.
            quoted_text += "\\" * backslashes_before + '""'
        elif character == "%":
            # %cd:~,% is an empty piece of a variable that always exists. It separates the percent signs, so
            # that %NAME% is not replaced by the value of a variable.
            quoted_text += "%%cd:~,%"
        else:
            quoted_text += character
        if character == "\\":
            backslashes_before += 1
        else:
            backslashes_before = 0
    if not needs_quotes:
        return quoted_text
    return '"' + quoted_text + "\\" * backslashes_before + '"'
