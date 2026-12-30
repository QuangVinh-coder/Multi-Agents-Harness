"""Small, harmless programs that scripts/guarded_run_test.py starts through scripts/guarded_run.py.

    python scripts/guarded_run_samples.py <sample> <records folder> [arguments]

Each one misbehaves in one way on purpose: it starts itself again, takes memory, or does not end.
WARNING: every sample has a limit of its own (processes, memory, and seconds below). When the wrapper is
broken, or a sample is started without it, the sample still ends and the computer stays usable. Keep these
limits, and never let this file run tests: a sample started by mistake must not start the test file again.
"""

import ctypes
import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True

import guarded_run_windows as windows  # noqa: E402  (the line above has to come first)

HIGHEST_NUMBER_OF_PROCESSES = 24
HIGHEST_MEMORY_BYTES = 1536 * 1024 ** 2
MEMORY_STEP_BYTES = 32 * 1024 ** 2
LONGEST_LIFE_SECONDS = 25
SECONDS_BETWEEN_LOOKS = 0.02

DETACHED_PROCESS = 0x00000008
CREATE_NEW_PROCESS_GROUP = 0x00000200


def write_record(records_folder):
    """Leaves the process number and start time, so that the test can check later that this process is gone."""
    record = {"processNumber": os.getpid(), "processStart": windows.read_running_process_start(os.getpid())}
    unfinished_path = Path(records_folder) / f"{os.getpid()}.unfinished"
    unfinished_path.write_text(json.dumps(record), encoding="utf-8")
    unfinished_path.rename(unfinished_path.with_suffix(".json"))


def wait_for_records(records_folder, count):
    """Waits until this many sample processes have written their record."""
    give_up_at = time.monotonic() + LONGEST_LIFE_SECONDS
    while len(list(Path(records_folder).glob("*.json"))) < count:
        if time.monotonic() > give_up_at:
            raise TimeoutError(f"fewer than {count} sample processes started")
        time.sleep(SECONDS_BETWEEN_LOOKS)


def sleep_at_most(seconds):
    """Sleeps, but never longer than a sample may live."""
    time.sleep(min(seconds, LONGEST_LIFE_SECONDS))


def start_again(records_folder, remaining_text):
    """Starts itself again until the number is used up, like the test program that crashed the computer.

    When Windows refuses the next process, this one keeps living and ends without an error. Only a wrapper
    that notices the limit itself can therefore stop the run early.
    """
    remaining = min(int(remaining_text), HIGHEST_NUMBER_OF_PROCESSES)
    write_record(records_folder)
    if remaining > 1:
        try:
            subprocess.Popen([sys.executable, __file__, "start-again", records_folder, str(remaining - 1)])
        except OSError:
            pass
    sleep_at_most(LONGEST_LIFE_SECONDS)


def take_memory(records_folder):
    """Takes more and more memory; when Windows refuses more, it keeps living and ends without an error."""
    write_record(records_folder)
    blocks = []
    try:
        while len(blocks) * MEMORY_STEP_BYTES < HIGHEST_MEMORY_BYTES:
            blocks.append(bytearray(MEMORY_STEP_BYTES))
    except MemoryError:
        pass
    sleep_at_most(LONGEST_LIFE_SECONDS)


def exceed_limit_and_end(records_folder, what):
    """Asks once for more than a small limit allows and ends at once without an error, as if nothing happened."""
    write_record(records_folder)
    if what == "memory":
        try:
            bytearray(HIGHEST_MEMORY_BYTES)
        except MemoryError:
            pass
        return
    for _ in range(3):
        try:
            subprocess.Popen([sys.executable, __file__, "sleep", records_folder, "10"])
        except OSError:
            pass


def sleep(records_folder, seconds_text):
    """Does nothing for some seconds."""
    write_record(records_folder)
    sleep_at_most(float(seconds_text))


def leave_detached_process(records_folder):
    """Starts a process without a console and in a group of its own, then ends normally before it."""
    subprocess.Popen(
        [sys.executable, __file__, "sleep", records_folder, str(LONGEST_LIFE_SECONDS)],
        creationflags=DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP,
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    wait_for_records(records_folder, 1)


def print_job_limits(records_folder):
    """Prints the limits that Windows itself applies to this process, read from its job."""
    limits = windows.JobExtendedLimits()
    windows.require(windows.query_job_information(
        None, windows.JOB_EXTENDED_LIMIT_INFORMATION, ctypes.byref(limits), ctypes.sizeof(limits), None))
    print(json.dumps({
        "processes": limits.BasicLimitInformation.ActiveProcessLimit,
        "memoryBytes": limits.JobMemoryLimit,
        "flags": limits.BasicLimitInformation.LimitFlags,
    }))


def print_arguments(records_folder, exit_code_text, *arguments):
    """Prints its arguments, its input, and a line on the error output, then ends with the given exit code."""
    print(json.dumps({"arguments": arguments, "input": sys.stdin.read()}), flush=True)
    print("a line on the error output", file=sys.stderr, flush=True)
    windows.kernel32.ExitProcess(ctypes.c_uint(int(exit_code_text)))


def plant_links(records_folder, outside_folder):
    """Fills the temporary folder with everything that is dangerous or difficult to remove."""
    import _winapi

    temporary_folder = Path(os.environ["TEMP"])
    outside = Path(outside_folder)
    _winapi.CreateJunction(str(outside), str(temporary_folder / "junction"))
    nested_folder = temporary_folder / "module" / "cache"
    nested_folder.mkdir(parents=True)
    _winapi.CreateJunction(str(outside), str(nested_folder / "deep-junction"))
    os.link(outside / "read-only.txt", nested_folder / "hard-link.txt")
    read_only_file = nested_folder / "read-only.txt"
    read_only_file.write_text("made read-only, as Go does in its module cache", encoding="utf-8")
    read_only_file.chmod(0o444)
    long_folder = "\\\\?\\" + str(temporary_folder / Path(*["a-long-folder-name-" * 5] * 4))
    os.makedirs(long_folder)
    Path(long_folder, "file. ").write_text("a name that normal Windows paths cannot reach", encoding="utf-8")
    try:
        os.symlink(outside, temporary_folder / "symbolic-link", target_is_directory=True)
    except OSError:
        print("no symbolic link: this Windows account may not create one")


def press_control_c(records_folder, record_count_text, answer_path, *wrapper_command):
    """Starts the wrapper in this console, waits for its processes, and presses Ctrl+C for the whole console."""
    # A parent can have switched Ctrl+C off, and children inherit that. Here it has to work.
    windows.require(windows.set_console_handler(windows.HandlerRoutine(0), False))
    signal.signal(signal.SIGINT, lambda signal_number, frame: None)
    with open(answer_path + ".errors", "wb") as error_file:
        wrapper = subprocess.Popen(wrapper_command, stdout=error_file, stderr=error_file)
        wait_for_records(records_folder, int(record_count_text))
        windows.require(windows.kernel32.GenerateConsoleCtrlEvent(windows.CONTROL_C_EVENT, 0))
        exit_code = wrapper.wait(LONGEST_LIFE_SECONDS)
    Path(answer_path).write_text(str(exit_code), encoding="utf-8")


SAMPLES = {
    "start-again": start_again,
    "take-memory": take_memory,
    "exceed-limit-and-end": exceed_limit_and_end,
    "sleep": sleep,
    "leave-detached-process": leave_detached_process,
    "print-job-limits": print_job_limits,
    "print-arguments": print_arguments,
    "plant-links": plant_links,
    "press-control-c": press_control_c,
}


if __name__ == "__main__":
    if len(sys.argv) < 3 or sys.argv[1] not in SAMPLES:
        sys.exit(f"usage: guarded_run_samples.py <{'|'.join(SAMPLES)}> <records folder> [arguments]")
    SAMPLES[sys.argv[1]](*sys.argv[2:])
