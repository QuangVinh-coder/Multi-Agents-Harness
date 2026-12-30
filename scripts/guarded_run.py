#!/usr/bin/env python3
"""Runs one command, normally a test run, inside fixed limits that Windows itself enforces.

    python scripts/guarded_run.py [options] -- <command> [arguments]

Why it exists: a Go test program once started itself again and again, reached 2,567 processes and 121.8 GB of
memory, and crashed the computer. Inside this wrapper such a run is cut off at once, and a limit reached is
a failure to investigate, not a number to raise.

What it promises on Windows:
  - However the run ends, none of its processes is left, also when this wrapper is killed.
  - Only one run at a time on this computer.
  - The run gets its own temporary folder (TEMP, TMP, GOTMPDIR), which is removed afterwards.
  - Output and exit code of the command stay unchanged. A last line on the error output sums up the run.
Exit codes of the wrapper: 121 memory limit, 122 wrong use, 123 another run is active, 124 time limit,
125 process limit, 130 interrupted with Ctrl+C.
On other systems no limit applies; the command runs unchanged after a notice.

It needs Python 3.10 or newer and nothing else. Its parts: guarded_run_job.py (limits and processes),
guarded_run_folder.py (lock and temporary folder), guarded_run_go.py (rules for `go test`),
guarded_run_windows.py (Windows functions). Its test: python scripts/guarded_run_test.py
"""

import argparse
import os
import re
import sys

# Importing the parts below must not leave a __pycache__ folder in the repository.
sys.dont_write_bytecode = True

import guarded_run_go as go_rules  # noqa: E402  (the line above has to come first)

if sys.platform == "win32":
    import guarded_run_folder as folders  # noqa: E402
    import guarded_run_job as jobs  # noqa: E402
    import guarded_run_windows as windows  # noqa: E402

BYTES_PER_UNIT = {"MB": 1024 ** 2, "GB": 1024 ** 3}

# WARNING: never raise these numbers to get a green result. A complete `go test ./...` of this repository was
# measured with at most 60 processes and 4.0 GB, so a run that reaches them is broken.
MAXIMUM_PROCESSES = 128
MAXIMUM_MEMORY_BYTES = 12 * BYTES_PER_UNIT["GB"]
DEFAULT_TIMEOUT_SECONDS = 20 * 60
MAXIMUM_TIMEOUT_SECONDS = 30 * 60

EXIT_CODE_MEMORY_LIMIT = 121
EXIT_CODE_WRONG_USE = 122
EXIT_CODE_OTHER_RUN_ACTIVE = 123
EXIT_CODE_TIME_LIMIT = 124
EXIT_CODE_PROCESS_LIMIT = 125
# The number that Unix shells use for a program ended with Ctrl+C.
EXIT_CODE_INTERRUPTED = 130

HIGHEST_POSITIVE_EXIT_CODE = 2 ** 31 - 1
NUMBER_OF_EXIT_CODES = 2 ** 32


def write_message(text):
    """Writes one message of the wrapper to the error output, never to the output of the command.

    A closed error output (for example behind `| head`) is ignored: it must not change the exit code.
    """
    line = f"guarded_run: {text}{os.linesep}"
    try:
        os.write(2, line.encode("ascii", "backslashreplace"))
    except OSError:
        pass


class OptionParser(argparse.ArgumentParser):
    """Reports a wrong option as WrongUse, because the usual exit code 2 could also come from the command."""

    def error(self, message):
        raise go_rules.WrongUse(message)


def read_process_count(text):
    """Reads --processes: a number from 1 to the maximum."""
    if not re.fullmatch(r"\d{1,9}", text) or int(text) == 0:
        raise argparse.ArgumentTypeError(f"{text!r} is not a number of processes")
    if int(text) > MAXIMUM_PROCESSES:
        raise argparse.ArgumentTypeError(f"{text} is above the maximum of {MAXIMUM_PROCESSES} processes")
    return int(text)


def read_memory_size(text):
    """Reads --memory, for example 512MB or 1GB, up to the maximum. Returns bytes."""
    match = re.fullmatch(r"(\d{1,9}(?:\.\d{1,3})?)(MB|GB)", text.upper())
    if match is None or float(match.group(1)) == 0:
        raise argparse.ArgumentTypeError(f"{text!r} is not a memory size such as 512MB or 1GB")
    memory_bytes = int(float(match.group(1)) * BYTES_PER_UNIT[match.group(2)])
    if memory_bytes > MAXIMUM_MEMORY_BYTES:
        raise argparse.ArgumentTypeError(f"{text} is above the maximum of {format_memory(MAXIMUM_MEMORY_BYTES)}")
    return memory_bytes


def read_timeout(text):
    """Reads --timeout, for example 90s or 25m, up to the maximum. Returns seconds."""
    try:
        seconds = go_rules.parse_duration(text)
    except ValueError as parse_error:
        raise argparse.ArgumentTypeError(str(parse_error)) from parse_error
    if seconds <= 0:
        raise argparse.ArgumentTypeError("a run without a time limit is not possible")
    if seconds > MAXIMUM_TIMEOUT_SECONDS:
        raise argparse.ArgumentTypeError(
            f"{text} is above the maximum of {go_rules.format_seconds(MAXIMUM_TIMEOUT_SECONDS)}")
    return seconds


def format_memory(memory_bytes):
    """Writes a memory size for a message, for example "512 MB" or "4.01 GB"."""
    if memory_bytes < BYTES_PER_UNIT["GB"]:
        return f"{memory_bytes / BYTES_PER_UNIT['MB']:.0f} MB"
    return f"{memory_bytes / BYTES_PER_UNIT['GB']:.3g} GB"


def read_command_line(arguments):
    """Splits the arguments at the first "--" into the options and the command, and checks the options."""
    parser = OptionParser(
        prog="guarded_run.py", usage="python scripts/guarded_run.py [options] -- <command> [arguments]",
        description="Runs one command inside fixed limits for processes, memory, and time (Windows).",
        epilog="Exit codes: 121 memory limit, 122 wrong use, 123 another run is active, 124 time limit, "
               "125 process limit, 130 Ctrl+C; otherwise the exit code of the command.",
        allow_abbrev=False)
    parser.add_argument(
        "--processes", type=read_process_count, default=MAXIMUM_PROCESSES, metavar="NUMBER",
        help=f"processes at once, at most and by default {MAXIMUM_PROCESSES}")
    parser.add_argument(
        "--memory", type=read_memory_size, default=MAXIMUM_MEMORY_BYTES, metavar="SIZE",
        help="committed memory of all processes together, for example 1GB; "
             f"at most and by default {format_memory(MAXIMUM_MEMORY_BYTES)}")
    parser.add_argument(
        "--timeout", type=read_timeout, default=DEFAULT_TIMEOUT_SECONDS, metavar="DURATION",
        help="time for the command, for example 90s or 25m; "
             f"by default {go_rules.format_seconds(DEFAULT_TIMEOUT_SECONDS)}, "
             f"at most {go_rules.format_seconds(MAXIMUM_TIMEOUT_SECONDS)}")
    parser.add_argument(
        "--shard", action="append", default=[], metavar="PATTERN",
        help="repeat it to split the tests of one Go package: the command (a `go test` for that package) runs "
             "once per pattern, each time with the full limits, if every test is in exactly one shard")
    if "--" in arguments:
        separator_position = arguments.index("--")
        options = parser.parse_args(arguments[:separator_position])
        options.command = arguments[separator_position + 1:]
    else:
        options = parser.parse_args(arguments)
        options.command = []
    if not options.command:
        raise go_rules.WrongUse("the command is missing; write it after two dashes: guarded_run.py -- <command>")
    return options


def run_without_limits(command):
    """Replaces this program by the command on systems where the limits do not exist."""
    write_message(
        "NOTICE: this is not Windows, so NO limit for processes, memory, or time applies. "
        "The command runs unchanged.")
    try:
        os.execvp(command[0], command)
    except OSError as start_error:
        raise go_rules.WrongUse(f"cannot start {command[0]!r}: {start_error.strerror}") from start_error


def run_on_windows(options):
    """Takes the lock, prepares the temporary folder, runs the command, and cleans up. Returns the exit code."""
    # From here on Ctrl+C is only remembered, so it can never break off the cleanup below.
    interruption = windows.Interruption()
    lock = folders.ComputerLock()
    if not lock.take():
        report_active_run(folders.find_active_run())
        return EXIT_CODE_OTHER_RUN_ACTIVE
    try:
        # The own record comes first, so that a second wrapper can name this run also during the cleanup.
        run_folder = folders.create_run_folder(options.command)
        try:
            for remaining_path in folders.remove_leftover_folders(run_folder):
                write_message(f"WARNING: {remaining_path} is left from an earlier run and could not be removed")
            for variable_name in ("TEMP", "TMP", "GOTMPDIR"):
                os.environ[variable_name] = run_folder.path
            return GuardedRun(options, interruption, run_folder.path).run()
        finally:
            if not run_folder.remove():
                write_message(
                    f"WARNING: {run_folder.path} could not be removed completely; the next run tries again")
    finally:
        lock.free()
        interruption.cleanup_finished.set()


def report_active_run(record):
    """Tells the user which run has to end first."""
    if record is None:
        write_message(
            "REFUSED (exit code 123): another guarded run is active on this computer. Its process number is not "
            "readable from here; it can belong to another Windows user or to a terminal with administrator rights.")
        return
    write_message(
        f"REFUSED (exit code 123): another guarded run is active on this computer: process "
        f"{record['processNumber']}, command: {' '.join(record['command'])}")


class GuardedRun:
    """The steps of one run, all under the lock and with the same temporary folder."""

    def __init__(self, options, interruption, folder_path):
        self.command = options.command
        self.shard_patterns = options.shard
        self.limits = jobs.Limits(options.processes, options.memory, options.timeout)
        self.interruption = interruption
        self.folder_path = folder_path

    def run(self):
        """Checks a `go test`, then runs the command, in shards when asked for. Returns the exit code."""
        try:
            go_test = go_rules.read_go_test_command(self.command)
            go_flags_text = ""
            if go_test is not None:
                go_flags_text = self.read_go_flags_variable()
                go_rules.check_test_timeout(go_test, go_flags_text, self.limits.seconds)
            if not self.shard_patterns:
                return self.report_result(self.run_command(self.command), "summary")
            go_rules.check_shard_use(go_test, go_flags_text, self.shard_patterns)
            self.check_shards(go_test)
            return self.run_shards(go_test)
        except jobs.CommandCannotStart as start_error:
            raise go_rules.WrongUse(str(start_error)) from start_error

    def read_go_flags_variable(self):
        """Asks Go for GOFLAGS, which can come from the environment or from Go's own settings file."""
        exit_code, answer = self.run_and_read([self.command[0], "env", "GOFLAGS"])
        if exit_code != 0:
            raise go_rules.WrongUse("`go env GOFLAGS` failed, so the -timeout of the tests cannot be checked")
        return answer.strip()

    def check_shards(self, go_test):
        """Lets Go list all tests and those of each shard, and refuses shards that do not fit together."""
        list_exit_code, all_names = self.list_tests(go_test, ".")
        if list_exit_code != 0:
            write_message("the tests could not be listed, so no shard was run")
            raise RunEndedEarly(list_exit_code)
        if not all_names:
            raise go_rules.WrongUse("the package has no tests, so there is nothing to split")
        names_by_pattern = []
        for pattern in self.shard_patterns:
            # Go compares the names itself: its patterns are not the same as those of Python.
            list_exit_code, names = self.list_tests(go_test, go_rules.protect_pattern(pattern))
            if list_exit_code != 0:
                raise go_rules.WrongUse(f"Go does not accept the shard pattern {pattern!r}")
            names_by_pattern.append((pattern, names))
        go_rules.compare_shards(all_names, names_by_pattern)

    def list_tests(self, go_test, pattern):
        """Returns the exit code of `go test -list` and the names of the tests that match the pattern."""
        exit_code, answer = self.run_and_read(go_rules.build_list_command(go_test, pattern))
        if exit_code != 0:
            write_message(f"`go test -list` failed:{os.linesep}{answer.rstrip()}")
            return exit_code, []
        if go_rules.count_listed_packages(answer) != 1:
            raise go_rules.WrongUse("--shard needs a command for exactly one Go package")
        return exit_code, go_rules.read_listed_names(answer)

    def run_shards(self, go_test):
        """Runs one shard after another and returns the first exit code that is not 0.

        A shard with a failing test does not stop the others, so one run shows all red tests. A limit or
        Ctrl+C does stop them.
        """
        first_bad_exit_code = 0
        for shard_number, pattern in enumerate(self.shard_patterns, start=1):
            title = f"shard {shard_number} of {len(self.shard_patterns)} {pattern!r}"
            result = self.run_command(go_rules.build_shard_command(go_test, pattern))
            exit_code = self.report_result(result, title)
            if result.command_exit_code is None:
                return exit_code
            if first_bad_exit_code == 0:
                first_bad_exit_code = exit_code
        write_message(f"all {len(self.shard_patterns)} shards ended, exit code={first_bad_exit_code}")
        return first_bad_exit_code

    def run_command(self, command, output_file=None):
        """Runs one command under the limits."""
        return jobs.run_command(command, self.limits, self.interruption, output_file)

    def run_and_read(self, command):
        """Runs a short question to Go under the same limits. Returns its exit code and the text it printed."""
        answer_path = os.path.join(self.folder_path, "guarded-run-answer.txt")
        with open(answer_path, "w+b") as answer_file:
            result = self.run_command(command, answer_file)
            answer_file.seek(0)
            answer = answer_file.read().decode("utf-8", "replace")
        os.remove(answer_path)
        if result.command_exit_code is None:
            raise RunEndedEarly(self.report_result(result, f"summary of `{' '.join(command)}`"))
        return result.command_exit_code, answer

    def report_result(self, result, title):
        """Names a limit that was reached, writes the summary line, and returns the exit code of the wrapper."""
        exit_code = result.command_exit_code
        if exit_code is None:
            exit_code, limit_text = self.describe_stop(result.reason)
            write_message(f"STOPPED (exit code {exit_code}): {limit_text} All processes of the run were ended.")
        if result.processes_still_alive > 0:
            write_message(
                f"WARNING: Windows could not end {result.processes_still_alive} processes within "
                f"{jobs.SECONDS_TO_END_ALL_PROCESSES} seconds")
        write_message(
            f"{title}: reason={result.reason}, exit code={exit_code}, time={result.seconds:.1f} s, "
            f"peak processes={result.peak_processes}, total processes={result.total_processes}, "
            f"peak memory={format_memory(result.peak_memory_bytes)}, "
            f"processes ended at the end={result.processes_ended_at_end}")
        return exit_code

    def describe_stop(self, reason):
        """Returns the exit code and the sentence for a run that the wrapper itself ended."""
        advice = "This is a failure to investigate; do not raise the limit."
        if reason == jobs.REASON_PROCESS_LIMIT:
            return EXIT_CODE_PROCESS_LIMIT, (
                f"LIMIT REACHED, processes: the command wanted more than {self.limits.process_count} at once. "
                f"{advice}")
        if reason == jobs.REASON_MEMORY_LIMIT:
            return EXIT_CODE_MEMORY_LIMIT, (
                f"LIMIT REACHED, memory: the command wanted more than "
                f"{format_memory(self.limits.memory_bytes)}. {advice}")
        if reason == jobs.REASON_TIME_LIMIT:
            return EXIT_CODE_TIME_LIMIT, (
                f"LIMIT REACHED, time: the command ran longer than "
                f"{go_rules.format_seconds(self.limits.seconds)}. {advice}")
        return EXIT_CODE_INTERRUPTED, "The run was interrupted from the keyboard or by closing the window."


class RunEndedEarly(Exception):
    """A question to Go before the real run failed, reached a limit, or was interrupted; holds the exit code."""

    def __init__(self, exit_code):
        super().__init__(exit_code)
        self.exit_code = exit_code


def main(arguments):
    """Runs the wrapper with these arguments and returns its exit code."""
    try:
        options = read_command_line(arguments)
        if sys.platform != "win32":
            run_without_limits(options.command)
        return run_on_windows(options)
    except go_rules.WrongUse as refusal:
        write_message(f"REFUSED (exit code {EXIT_CODE_WRONG_USE}): {refusal}")
        return EXIT_CODE_WRONG_USE
    except RunEndedEarly as ended:
        return ended.exit_code


if __name__ == "__main__":
    final_exit_code = main(sys.argv[1:])
    # Windows exit codes such as 0xC0000005 do not fit into the signed number that Python passes on.
    if final_exit_code > HIGHEST_POSITIVE_EXIT_CODE:
        final_exit_code -= NUMBER_OF_EXIT_CODES
    sys.exit(final_exit_code)
