"""Tests of scripts/guarded_run.py: real runs of the wrapper with small limits. Windows only.

    python scripts/guarded_run_test.py [name of a class or test]

Start it directly, never through the wrapper: each case starts the wrapper itself, and only one guarded run
is allowed at a time. The misbehaving programs are in guarded_run_samples.py; each of them has a limit of its
own, so a broken wrapper turns these tests red and does not harm the computer.
"""

import contextlib
import json
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

import guarded_run  # noqa: E402  (the line above has to come first)
import guarded_run_folder as folders  # noqa: E402
import guarded_run_go as go_rules  # noqa: E402
import guarded_run_job as jobs  # noqa: E402
import guarded_run_windows as windows  # noqa: E402

SCRIPTS_FOLDER = Path(__file__).resolve().parent
WRAPPER = str(SCRIPTS_FOLDER / "guarded_run.py")
SAMPLES = str(SCRIPTS_FOLDER / "guarded_run_samples.py")
SMALL_LIMITS = ["--processes", "16", "--memory", "1GB", "--timeout", "10s"]
# Shorter than the life of a sample (25 seconds), so a sample that ends by itself comes too late for a test.
SECONDS_UNTIL_LIMIT_IS_NOTICED = 15
SECONDS_FOR_PROCESSES_TO_END = 5
SECONDS_FOR_ONE_WRAPPER = 100
CREATE_NEW_CONSOLE = 0x00000010

GO_TEST_FILE = """package sample

import (
	"fmt"
	"os"
	"testing"
)

func TestAlpha(test *testing.T) {}

func TestBeta(test *testing.T) {
	if os.Getenv("SAMPLE_BETA_FAILS") != "" {
		test.Fatal("beta fails on purpose")
	}
}

func Example_gamma() {
	fmt.Println("gamma")
	// Output: gamma
}

func FuzzDelta(fuzz *testing.F) {
	fuzz.Fuzz(func(test *testing.T, number int) {})
}

func BenchmarkOmega(benchmark *testing.B) {}
"""


class WrapperTestCase(unittest.TestCase):
    """Gives every test its own folder and checks after it that no process and no temporary folder is left."""

    def setUp(self):
        self.work_folder = Path(tempfile.mkdtemp(prefix="guarded-run-test-"))
        self.records_folder = self.work_folder / "records"
        self.records_folder.mkdir()

    def tearDown(self):
        try:
            self.assert_no_process_left()
            self.assertFalse(os.path.lexists(folders.folders_root()), "a temporary folder is left")
        finally:
            self.assertTrue(folders.remove_tree(str(self.work_folder)))

    def sample(self, name, *arguments):
        """Returns the command that starts a sample program."""
        return [sys.executable, SAMPLES, name, str(self.records_folder), *arguments]

    def run_wrapper(self, *arguments, **settings):
        """Runs the wrapper to its end. Returns its exit code, output, and error output."""
        return subprocess.run(
            [sys.executable, WRAPPER, *arguments], capture_output=True, text=True, encoding="utf-8",
            timeout=SECONDS_FOR_ONE_WRAPPER, **settings)

    def start_wrapper(self, *arguments):
        """Starts the wrapper and does not wait for it."""
        wrapper = subprocess.Popen(
            [sys.executable, WRAPPER, *arguments],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8")
        self.addCleanup(end_wrapper, wrapper)
        return wrapper

    def count_records(self):
        return len(list(self.records_folder.glob("*.json")))

    def wait_until(self, condition, seconds, problem):
        """Waits until the condition is true and fails with the problem when it takes too long."""
        give_up_at = time.monotonic() + seconds
        while not condition():
            if time.monotonic() > give_up_at:
                self.fail(problem)
            time.sleep(0.02)

    def assert_no_process_left(self):
        """Checks every process that a sample has recorded."""
        for record_path in self.records_folder.glob("*.json"):
            record = json.loads(record_path.read_text(encoding="utf-8"))
            self.wait_until(
                lambda: windows.read_running_process_start(record["processNumber"]) != record["processStart"],
                SECONDS_FOR_PROCESSES_TO_END, f"process {record['processNumber']} is still running")

    def assert_stopped(self, result, exit_code, reason, message):
        self.assertEqual(result.returncode, exit_code, result.stderr)
        self.assertIn(message, result.stderr)
        self.assertIn(f"reason={reason}, exit code={exit_code}", result.stderr)


def end_wrapper(wrapper):
    """Ends a wrapper that a failed test has left running."""
    if wrapper.poll() is None:
        wrapper.kill()
    wrapper.communicate()


class LimitTest(WrapperTestCase):
    """A limit ends the whole run at once, with its own exit code and message."""

    def run_until_limit(self, *arguments):
        started_at = time.monotonic()
        result = self.run_wrapper(*arguments)
        self.assertLess(time.monotonic() - started_at, SECONDS_UNTIL_LIMIT_IS_NOTICED)
        return result

    def test_program_that_starts_itself_again(self):
        result = self.run_until_limit(*SMALL_LIMITS, "--", *self.sample("start-again", "24"))
        self.assert_stopped(
            result, 125, "process limit", "LIMIT REACHED, processes: the command wanted more than 16 at once")
        self.assertIn("peak processes=16", result.stderr)
        self.assertIn("processes ended at the end=16", result.stderr)
        self.assertGreater(self.count_records(), 10)

    def test_program_that_takes_all_memory(self):
        result = self.run_until_limit(*SMALL_LIMITS, "--", *self.sample("take-memory"))
        self.assert_stopped(
            result, 121, "memory limit", "LIMIT REACHED, memory: the command wanted more than 1 GB")

    def test_program_that_does_not_end(self):
        result = self.run_until_limit("--timeout", "3s", "--", *self.sample("sleep", "25"))
        self.assert_stopped(result, 124, "time limit", "LIMIT REACHED, time: the command ran longer than 3 s")

    def test_limit_hit_by_a_command_that_ends_at_once_without_an_error(self):
        result = self.run_until_limit("--processes", "3", "--", *self.sample("exceed-limit-and-end", "processes"))
        self.assert_stopped(result, 125, "process limit", "more than 3 at once")
        result = self.run_until_limit("--memory", "100MB", "--", *self.sample("exceed-limit-and-end", "memory"))
        self.assert_stopped(result, 121, "memory limit", "more than 100 MB")

    def test_message_about_a_limit_that_arrives_after_the_end_of_the_command(self):
        ended_program = subprocess.Popen([sys.executable, "-c", ""])
        ended_program.wait()
        group = mock.Mock()
        group.read_messages.return_value = [windows.JOB_MESSAGE_PROCESS_LIMIT, windows.JOB_MESSAGE_EXIT_PROCESS]
        group.read_accounting.return_value = windows.JobAccounting(ActiveProcesses=0)
        group.read_peak_memory_bytes.return_value = 0
        result = jobs.watch_until_end(
            group, int(ended_program._handle), jobs.Limits(2, 1, 10), mock.Mock(requested=False))
        self.assertEqual(result.reason, jobs.REASON_PROCESS_LIMIT)

    def test_default_limits_in_the_live_job(self):
        result = self.run_wrapper("--", *self.sample("print-job-limits"))
        limits = json.loads(result.stdout)
        self.assertEqual(limits["processes"], 128)
        self.assertEqual(limits["memoryBytes"], 12 * 1024 ** 3)
        # Exactly: kill on close, job memory, active processes. A flag that lets a process leave would show here.
        self.assertEqual(limits["flags"], 0x2208)


class NothingEscapesTest(WrapperTestCase):
    """No process and no file survives a run, and nothing outside the temporary folder is touched."""

    def test_detached_process_ends_with_the_command(self):
        result = self.run_wrapper(*SMALL_LIMITS, "--", *self.sample("leave-detached-process"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.count_records(), 1)
        self.assertIn("processes ended at the end=1", result.stderr)

    def test_killed_wrapper_takes_its_processes_along_and_the_next_run_cleans_up(self):
        wrapper = self.start_wrapper(*SMALL_LIMITS, "--", *self.sample("start-again", "3"))
        self.wait_until(lambda: self.count_records() == 3, 10, "the samples did not start")
        wrapper.kill()
        wrapper.wait()
        self.assert_no_process_left()
        root = Path(folders.folders_root())
        self.assertEqual(len(list(root.iterdir())), 2, "the folder and the record of the killed run")
        foreign_folder = root / "made-by-somebody-else"
        foreign_folder.mkdir()
        try:
            result = self.run_wrapper("--", *self.sample("sleep", "0"))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(list(root.iterdir()), [foreign_folder])
        finally:
            foreign_folder.rmdir()
            root.rmdir()

    def test_control_c_in_a_console(self):
        answer_path = self.work_folder / "answer.txt"
        hidden_window = subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW, wShowWindow=0)
        subprocess.run(
            self.sample("press-control-c", "3", str(answer_path),
                        sys.executable, WRAPPER, "--timeout", "20s", "--", *self.sample("start-again", "3")),
            creationflags=CREATE_NEW_CONSOLE, startupinfo=hidden_window, timeout=SECONDS_FOR_ONE_WRAPPER, check=True)
        messages = Path(f"{answer_path}.errors").read_text(encoding="utf-8")
        self.assertEqual(answer_path.read_text(encoding="utf-8"), "130", messages)
        self.assertIn("reason=interrupted, exit code=130", messages)

    def test_links_in_the_temporary_folder_are_not_followed(self):
        outside_folder = self.work_folder / "outside"
        outside_folder.mkdir()
        (outside_folder / "precious.txt").write_text("keep me", encoding="utf-8")
        read_only_file = outside_folder / "read-only.txt"
        read_only_file.write_text("keep me read-only", encoding="utf-8")
        read_only_file.chmod(0o444)
        result = self.run_wrapper("--", *self.sample("plant-links", str(outside_folder)))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("WARNING", result.stderr)
        self.assertEqual((outside_folder / "precious.txt").read_text(encoding="utf-8"), "keep me")
        self.assertEqual(read_only_file.read_text(encoding="utf-8"), "keep me read-only")
        self.assertFalse(os.access(read_only_file, os.W_OK), "the file outside lost its read-only mark")


class OneRunTest(WrapperTestCase):
    """One guarded run at a time on this computer."""

    def test_second_run_is_refused_and_names_the_first(self):
        first = self.start_wrapper(*SMALL_LIMITS, "--", *self.sample("sleep", "4"))
        self.wait_until(lambda: self.count_records() == 1, 10, "the first run did not start")
        second = self.run_wrapper("--", *self.sample("sleep", "0"))
        self.assertEqual(second.returncode, 123, second.stderr)
        self.assertIn(f"process {first.pid}, command: {' '.join(self.sample('sleep', '4'))}", second.stderr)
        self.assertEqual(self.count_records(), 1, "the refused command was started")
        self.assertEqual(first.wait(SECONDS_FOR_ONE_WRAPPER), 0)

    def test_run_inside_a_run_is_refused(self):
        result = self.run_wrapper("--", sys.executable, WRAPPER, "--", *self.sample("sleep", "0"))
        self.assertEqual(result.returncode, 123, result.stderr)
        self.assertEqual(self.count_records(), 0)

    def test_only_one_of_four_simultaneous_starts_runs(self):
        wrappers = []
        for _ in range(4):
            wrappers.append(self.start_wrapper(*SMALL_LIMITS, "--", *self.sample("sleep", "4")))
        messages_by_process = {}
        winners = []
        for wrapper in wrappers:
            messages_by_process[wrapper.pid] = wrapper.communicate(timeout=SECONDS_FOR_ONE_WRAPPER)[1]
            if wrapper.returncode == 0:
                winners.append(wrapper.pid)
        self.assertEqual(sorted(wrapper.returncode for wrapper in wrappers), [0, 123, 123, 123])
        self.assertEqual(self.count_records(), 1)
        for process_number, messages in messages_by_process.items():
            if process_number not in winners:
                self.assertIn(f"process {winners[0]}, command:", messages)


class UnchangedCommandTest(WrapperTestCase):
    """The command gets its arguments and input, and the caller its output and exit code, as without a wrapper."""

    ARGUMENTS = [
        "", " ", "two words", 'a "quoted" word', 'back\\"slash', "C:\\folder with space\\", "%PATH%", "100%", "a&b",
        "a|b", "a^b", "<in>out", "!wow!", "it's", "(group)", "a,b;c=d", "\u1ec7\u00e4", "*", "?", "--", "-run=^Test$",
    ]

    def compare_with_direct_start(self, exit_code, program):
        command = self.sample("print-arguments", str(exit_code), *self.ARGUMENTS)
        direct = subprocess.run(command, input="typed in", capture_output=True, text=True, encoding="utf-8")
        guarded = self.run_wrapper("--", *program, *command[1:], input="typed in")
        self.assertEqual(json.loads(guarded.stdout)["arguments"], self.ARGUMENTS)
        self.assertEqual(guarded.stdout, direct.stdout)
        self.assertEqual(guarded.returncode, direct.returncode)
        self.assertTrue(guarded.stderr.startswith(direct.stderr), guarded.stderr)
        self.assertIn(f"reason=command finished, exit code={exit_code},", guarded.stderr)

    def test_program_file(self):
        for exit_code in (0, 1, 125, 0xC0000005):
            with self.subTest(exit_code=exit_code):
                self.compare_with_direct_start(exit_code, [sys.executable])

    def test_batch_file_as_npx_uses_it(self):
        batch_file = self.work_folder / "run python.cmd"
        batch_file.write_text(f'@"{sys.executable}" %*\n', encoding="ascii")
        self.compare_with_direct_start(7, [str(batch_file.with_suffix(""))])


class WrongUseTest(WrapperTestCase):
    """Wrong use ends with 122, a sentence about the problem, and without starting the command."""

    def test_refused_options(self):
        refused = {
            "above the maximum of 128 processes": ["--processes", "129"],
            "above the maximum of 12 GB": ["--memory", "12.001GB"],
            "above the maximum of 30 min": ["--timeout", "30m1s"],
            "'0' is not a number of processes": ["--processes", "0"],
            "'-5' is not a number of processes": ["--processes=-5"],
            "'0GB' is not a memory size": ["--memory", "0GB"],
            "a run without a time limit": ["--timeout", "0"],
            "'20' is not a duration": ["--timeout", "20"],
            "unrecognized arguments: --process": ["--process", "5"],
        }
        for message, options in refused.items():
            with self.subTest(options=options):
                self.assert_refused(message, *options, "--", *self.sample("sleep", "0"))

    def test_refused_commands(self):
        self.assert_refused("unrecognized arguments", *self.sample("sleep", "0"))
        self.assert_refused("the command is missing")
        self.assert_refused("the command is missing", "--")
        self.assert_refused("'no-such-program' was not found", "--", "no-such-program")
        self.assert_refused("--shard works only with", "--shard", "^Test", "--", *self.sample("sleep", "0"))

    def test_go_settings_are_read_from_the_environment_and_from_the_settings_file_of_go(self):
        settings_file = self.work_folder / "go-settings"
        settings_file.write_text("GOFLAGS=-timeout=0\n", encoding="utf-8")
        from_file = dict(os.environ, GOENV=str(settings_file))
        from_file.pop("GOFLAGS", None)
        for environment in (dict(os.environ, GOFLAGS="-timeout=0"), from_file):
            # In a folder without Go code: a broken wrapper that does start the command has nothing to run.
            self.assert_refused(
                "switches the time limit of Go off", "--", "go", "test", "./...", env=environment,
                cwd=self.records_folder)

    def assert_refused(self, message, *arguments, **settings):
        result = self.run_wrapper(*arguments, **settings)
        self.assertEqual(result.returncode, 122, result.stderr)
        self.assertIn("REFUSED (exit code 122)", result.stderr)
        self.assertIn(message, result.stderr)
        self.assertEqual(self.count_records(), 0, "the refused command was started")


class GoTimeoutTest(unittest.TestCase):
    """A `go test` must stop a hanging test itself, with a stack trace, before the wrapper does."""

    REFUSED = [
        ("20m", "", "go test -timeout 0 ./..."), ("20m", "", "go test -timeout=0s ./..."),
        ("20m", "", "go test ./... --timeout=20m"), ("20m", "", "go test -test.timeout=25m ./..."),
        ("20m", "", "go.exe test -timeout -1s ./..."), ("20m", "", "go test -timeout 5m -timeout 0 ./..."),
        ("20m", "", "C:\\Go\\bin\\GO.EXE -C backend test -timeout 1h ./..."),
        ("20m", "", "go test -C backend -timeout 1h ./..."), ("20m", "", "go test ./pkg -custom value -timeout 0"),
        ("20m", "", "go test ./pkg -args -test.timeout=0"), ("20m", "", "go test -timeout soon ./..."),
        ("20m", "", "go test ./pkg -timeout"), ("20m", "-timeout=0", "go test ./..."),
        ("20m", "-race '-timeout=30m'", "go test ./..."), ("10m", "", "go test ./..."), ("9m", "", "go test"),
        ("5m", "", "go test -run -timeout ./pkg"),
    ]
    ACCEPTED = [
        ("20m", "", "go test ./..."), ("30m", "", "go test ./..."), ("10m1s", "", "go test ./..."),
        ("30m", "", "go test -timeout 28m ./..."), ("20m", "", "go test -timeout 0 -timeout 5m ./..."),
        ("20m", "-timeout=0", "go test -timeout 5m ./..."), ("20m", "-timeout=0", "go test ./... -test.timeout=5m"),
        ("20m", "", "go test ./pkg -args -timeout 0"), ("20m", "", "go test ./pkg -- -timeout 0"),
        ("20m", "", "go test ./pkg -v word -timeout 0"), ("20m", "", "go test -run -timeout ./pkg"),
        ("20s", "", "go test -timeout 19.5s ./pkg"),
    ]

    def check(self, wrapper_timeout, go_flags_text, command_text):
        go_test = go_rules.read_go_test_command(command_text.split())
        go_rules.check_test_timeout(go_test, go_flags_text, go_rules.parse_duration(wrapper_timeout))

    def test_refused(self):
        for case in self.REFUSED:
            with self.subTest(case=case), self.assertRaises(go_rules.WrongUse):
                self.check(*case)

    def test_accepted(self):
        for case in self.ACCEPTED:
            with self.subTest(case=case):
                self.check(*case)

    def test_other_commands_are_not_checked(self):
        for command_text in ("go build ./...", "go vet -timeout 0", "npx vitest run", "golangci-lint test", "go"):
            self.assertIsNone(go_rules.read_go_test_command(command_text.split()), command_text)


class ShardTest(WrapperTestCase):
    """--shard runs a package in parts, and only when the parts together are the whole."""

    def setUp(self):
        super().setUp()
        self.module_folder = self.work_folder / "module"
        self.module_folder.mkdir()
        (self.module_folder / "go.mod").write_text("module sample\n\ngo 1.21\n", encoding="utf-8")
        (self.module_folder / "sample_test.go").write_text(GO_TEST_FILE, encoding="utf-8")

    def run_shards(self, patterns, *test_arguments, **variables):
        options = []
        for pattern in patterns:
            options += ["--shard", pattern]
        environment = dict(os.environ, GOWORK="off", GOFLAGS="", GOTOOLCHAIN="local", **variables)
        return self.run_wrapper(
            *options, "--", "go", "test", "-count=1", *test_arguments, cwd=self.module_folder, env=environment)

    def test_every_test_runs_once(self):
        result = self.run_shards(["Alpha$", "^TestB|gamma", "^Fuzz"], "-v", ".")
        self.assertEqual(result.returncode, 0, result.stderr)
        for name in ("TestAlpha", "TestBeta", "Example_gamma", "FuzzDelta"):
            self.assertEqual(result.stdout.count(f"=== RUN   {name}\n"), 1, result.stdout)
        self.assertEqual(result.stderr.count("reason=command finished, exit code=0"), 3, result.stderr)

    def test_failing_test_gives_the_exit_code_and_does_not_stop_the_other_shards(self):
        result = self.run_shards(["Beta", "Alpha|gamma|Delta"], "-json", SAMPLE_BETA_FAILS="1")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn('"Action":"pass","Package":"sample","Test":"TestAlpha"', result.stdout)

    def test_refused_shards(self):
        refused = [
            (["^TestAlpha", "gamma|Delta"], [], "TestBeta is in no shard"),
            (["^Test", "Alpha", "gamma|Delta"], [], "TestAlpha is in 2 shards: '^Test', 'Alpha'"),
            (["^TestAlpha/some subtest", "Beta|gamma|Delta"], [], "holds a space"),
            (["^TestAlpha/subtest", "Beta|gamma|Delta"], [], "TestAlpha is in no shard"),
            (["Test|gamma|Delta", "Omega"], [], "the shard 'Omega' matches no test"),
            (["Test(", "gamma|Delta"], [], "Go does not accept the shard pattern 'Test('"),
            ([".*"], ["-run", "Alpha"], "take -run out"),
            ([".*"], ["-test.skip=Alpha"], "take -skip out"),
            ([".*"], [".", "-args", "-test.run=Alpha"], "take -run out"),
        ]
        for patterns, test_arguments, message in refused:
            with self.subTest(patterns=patterns, test_arguments=test_arguments):
                result = self.run_shards(patterns, *test_arguments)
                self.assertEqual(result.returncode, 122, result.stderr)
                self.assertIn(message, result.stderr)
                self.assertNotIn("exit code=0", result.stderr)

    def test_two_packages_are_refused(self):
        second_folder = self.module_folder / "second"
        second_folder.mkdir()
        (second_folder / "second_test.go").write_text(GO_TEST_FILE, encoding="utf-8")
        result = self.run_shards([".*"], "./...")
        self.assertEqual(result.returncode, 122, result.stderr)
        self.assertIn("exactly one Go package", result.stderr)

    def test_code_that_does_not_compile_keeps_the_exit_code_of_go(self):
        (self.module_folder / "broken.go").write_text("package sample\n\nfunc broken() { missing() }\n")
        result = self.run_shards([".*"])
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("undefined: missing", result.stderr)


class OtherSystemTest(unittest.TestCase):
    """Outside Windows the command replaces the wrapper unchanged, after a notice."""

    def test_command_runs_unchanged_with_a_notice(self):
        command = ["go", "test", "-timeout", "0", "./..."]
        messages = []
        with contextlib.ExitStack() as patches:
            patches.enter_context(mock.patch.object(guarded_run.sys, "platform", "linux"))
            patches.enter_context(mock.patch.object(guarded_run, "write_message", messages.append))
            start = patches.enter_context(mock.patch.object(guarded_run.os, "execvp", side_effect=SystemExit(9)))
            with self.assertRaises(SystemExit):
                guarded_run.main(["--timeout", "30m", "--", *command])
        start.assert_called_once_with("go", command)
        self.assertIn("NO limit for processes, memory, or time applies", messages[0])


def check_that_no_other_run_is_active():
    """Returns True when these tests can start; a guarded run of somebody else would turn all of them red."""
    lock = folders.ComputerLock()
    if not lock.take():
        guarded_run.report_active_run(folders.find_active_run())
        return False
    lock.free()
    return True


if __name__ == "__main__":
    if not check_that_no_other_run_is_active():
        sys.exit("FAILED: no test was run")
    test_result = unittest.main(exit=False, verbosity=2).result
    if test_result.testsRun == 0:
        sys.exit("FAILED: no test was run")
    if not test_result.wasSuccessful():
        sys.exit("FAILED")
