"""The rules of scripts/guarded_run.py for `go test`: its time limit, and splitting one package into shards.

This file only reads and builds command lines. It starts nothing, so it works on every system.
"""

import os
import re
from dataclasses import dataclass

# What Go uses when nobody sets -timeout (see `go help testflag`).
GO_DEFAULT_TIMEOUT_SECONDS = 10 * 60

GO_PROGRAM_NAME = re.compile(r"go(tip|\d[\w.]*?)?(\.exe)?", re.IGNORECASE)
GO_DURATION = re.compile(r"[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:ns|us|µs|μs|ms|s|m|h))+")
GO_DURATION_PART = re.compile(r"(\d+\.?\d*|\.\d+)(ns|us|µs|μs|ms|s|m|h)")
SECONDS_PER_UNIT = {
    "ns": 1e-9, "us": 1e-6, "µs": 1e-6, "μs": 1e-6, "ms": 1e-3, "s": 1.0, "m": 60.0, "h": 3600.0,
}

# The flags of `go test` as of Go 1.27. The difference matters: in `-run -timeout ./pkg` the word -timeout is
# the value of -run and sets no time limit. A flag in neither list belongs to the test program.
FLAGS_WITH_VALUE = frozenset("""
    C asmflags bench benchtime blockprofile blockprofilerate buildmode compiler count covermode coverpkg
    coverprofile cpu cpuprofile debug-actiongraph debug-runtime-trace debug-trace exec fuzz fuzzminimizetime
    fuzztime gccgoflags gcflags installsuffix ldflags list memprofile memprofilerate mod modfile mutexprofile
    mutexprofilefraction o outputdir overlay p parallel pgo pkgdir run shuffle skip tags timeout toolexec
    trace vet
""".split())
FLAGS_WITHOUT_VALUE = frozenset("""
    a artifacts asan benchmem buildvcs c cover failfast fullpath json linkshared modcacherw msan n race short
    trimpath v work x
""".split())

# With one of these the tests of a shard would not be the ones that the comparison has seen.
FLAGS_REFUSED_WITH_SHARDS = ("run", "skip", "list", "bench", "fuzz", "c", "n")

TEST_NAME = re.compile(r"(Test|Example|Fuzz|Benchmark)\w*")
PACKAGE_RESULT = re.compile(r"(ok|FAIL|\?)\s+\S+")


class WrongUse(Exception):
    """The command line cannot be run as it is; the text tells the user what to change."""


@dataclass
class GoFlag:
    """One flag of `go test`, without its dashes and without the prefix "test."."""

    name: str
    value: str
    first_word: int
    word_count: int


@dataclass
class GoTestCommand:
    """A `go test` command line, taken apart."""

    words: list
    first_flag_word: int
    flags: list
    words_for_test_program: list


def read_go_test_command(command):
    """Takes a `go test` command line apart, or returns None when the command is something else.

    Only a command that starts with Go itself is recognized, not one inside a shell or another script.
    """
    program_name = re.split(r"[\\/]", command[0])[-1]
    if GO_PROGRAM_NAME.fullmatch(program_name) is None:
        return None
    position = skip_folder_flag(command, 1)
    if position >= len(command) or command[position] != "test":
        return None
    first_flag_word = skip_folder_flag(command, position + 1)
    flags, words_for_test_program = read_test_flags(command, first_flag_word)
    return GoTestCommand(command, first_flag_word, flags, words_for_test_program)


def skip_folder_flag(command, position):
    """Steps over `-C folder`, which Go accepts only as the first flag."""
    if position < len(command):
        if command[position] in ("-C", "--C"):
            return position + 2
        if command[position].startswith(("-C=", "--C=")):
            return position + 1
    return position


def read_test_flags(command, position):
    """Returns the flags that Go itself reads, and the words that only the test program gets.

    It follows the order that Go uses: flags may stand before and after the package names, and after -args or
    a word that can be neither a flag, a value, nor a package, everything belongs to the test program.
    """
    flags = []
    is_reading_packages = False
    is_package_list_complete = False
    may_be_value_of_unknown_flag = False
    while position < len(command):
        word = command[position]
        flag = read_flag(command, position)
        if flag is None:
            if word == "--":
                return flags, command[position + 1:]
            if is_package_list_complete and not may_be_value_of_unknown_flag:
                return flags, command[position:]
            if not is_package_list_complete:
                is_reading_packages = True
            may_be_value_of_unknown_flag = False
            position += 1
            continue
        if is_reading_packages:
            is_reading_packages = False
            is_package_list_complete = True
        may_be_value_of_unknown_flag = False
        if word in ("-args", "--args"):
            return flags, command[position + 1:]
        if flag.name not in FLAGS_WITH_VALUE and flag.name not in FLAGS_WITHOUT_VALUE:
            is_package_list_complete = True
            may_be_value_of_unknown_flag = flag.value is None
        flags.append(flag)
        position += flag.word_count
    return flags, []


def read_flag(command, position):
    """Reads the flag at this position with its value, or returns None when the word is not a flag."""
    match = re.fullmatch(r"--?([^-=][^=]*)(?:=(.*))?", command[position], re.DOTALL)
    if match is None:
        return None
    name = match.group(1)
    value = match.group(2)
    if name.startswith("test."):
        name = name[len("test."):]
    word_count = 1
    if value is None and name in FLAGS_WITH_VALUE:
        if position + 1 >= len(command):
            raise WrongUse(f"the flag {command[position]} of `go test` needs a value")
        value = command[position + 1]
        word_count = 2
    return GoFlag(name, value, position, word_count)


def split_go_flags_variable(text):
    """Splits the value of GOFLAGS into its flags. A flag with spaces in it stands in quotes, as in Go."""
    words = []
    for match in re.finditer(r"\"([^\"]*)\"|'([^']*)'|(\S+)", text):
        words.append(match.group(1) or match.group(2) or match.group(3) or "")
    return words


def read_flags_from_variable(go_flags_text):
    """Returns the flags that GOFLAGS adds to every Go command."""
    flags = []
    for word in split_go_flags_variable(go_flags_text):
        # In GOFLAGS a value stands behind an equal sign, never in the next word. The empty second word makes
        # a flag without its value look empty instead of taking the next flag as the value.
        flag = read_flag([word, ""], 0)
        if flag is not None:
            flags.append(flag)
    return flags


def parse_duration(text):
    """Returns the seconds of a duration as Go writes it, such as 90s, 20m, or 1h30m, or raises ValueError."""
    if text in ("0", "+0", "-0"):
        return 0.0
    if GO_DURATION.fullmatch(text) is None:
        raise ValueError(f"{text!r} is not a duration such as 90s or 20m")
    seconds = 0.0
    for number_text, unit in GO_DURATION_PART.findall(text):
        seconds += float(number_text) * SECONDS_PER_UNIT[unit]
    if text.startswith("-"):
        return -seconds
    return seconds


def list_flags_for_tests(go_test, go_flags_text):
    """Returns all flags that steer the tests. When one comes twice, the later one counts, as in Go.

    GOFLAGS comes first, then the command line, then what the test program gets directly after -args. There
    only names with "test." count; a plain -timeout is a flag that the test program itself has defined.
    """
    flags = read_flags_from_variable(go_flags_text) + go_test.flags
    for position, word in enumerate(go_test.words_for_test_program):
        if re.match(r"--?test\.", word):
            flags.append(read_flag(go_test.words_for_test_program, position))
    return flags


def find_test_timeout(go_test, go_flags_text):
    """Returns the -timeout that will count for the tests, as it was written, or None when nobody set one."""
    timeout_text = None
    for flag in list_flags_for_tests(go_test, go_flags_text):
        if flag.name == "timeout":
            timeout_text = flag.value
    return timeout_text


def check_test_timeout(go_test, go_flags_text, wrapper_seconds):
    """Refuses a `go test` whose own time limit is off or does not end before the wrapper's.

    When a test hangs, Go's limit prints a stack trace of every goroutine and so names the hanging line. The
    wrapper can only end the processes, so Go has to come first.
    """
    timeout_text = find_test_timeout(go_test, go_flags_text)
    if timeout_text is None:
        timeout_seconds = GO_DEFAULT_TIMEOUT_SECONDS
        description = "without -timeout Go uses its default of 10m, which"
    else:
        try:
            timeout_seconds = parse_duration(timeout_text)
        except ValueError as parse_error:
            raise WrongUse(f"the -timeout of `go test` cannot be read: {parse_error}") from parse_error
        description = f"the -timeout {timeout_text} of `go test`"
    if timeout_seconds <= 0:
        raise WrongUse(
            f"{description} switches the time limit of Go off. A hanging test would then end without a stack "
            f"trace. Use a -timeout below {format_seconds(wrapper_seconds)}.")
    if timeout_seconds >= wrapper_seconds:
        raise WrongUse(
            f"{description} is not shorter than the {format_seconds(wrapper_seconds)} of this wrapper. A hanging "
            f"test would then end without a stack trace. Set a shorter -timeout for `go test`.")


def format_seconds(seconds):
    """Writes a duration for a message, for example "20 min" or "90 s"."""
    if seconds >= SECONDS_PER_UNIT["m"] and seconds % SECONDS_PER_UNIT["m"] == 0:
        return f"{seconds / SECONDS_PER_UNIT['m']:g} min"
    return f"{seconds:g} s"


def check_shard_use(go_test, go_flags_text, shard_patterns):
    """Refuses a command that cannot be split by test names."""
    if go_test is None:
        raise WrongUse("--shard works only with a command that starts with `go test`")
    for flag in list_flags_for_tests(go_test, go_flags_text):
        if flag.name in FLAGS_REFUSED_WITH_SHARDS:
            raise WrongUse(f"--shard chooses the tests itself; take -{flag.name} out of the command or GOFLAGS")
    for pattern in shard_patterns:
        if pattern == "" or re.search(r"\s", pattern):
            raise WrongUse(f"the shard pattern {pattern!r} is empty or holds a space; no test name does")


def protect_pattern(pattern):
    """Puts a pattern into a group, so that `-list` and `-run` read it in exactly the same way.

    -run cuts a pattern at each / and | outside of brackets and reads the pieces one by one; -list does not.
    """
    return f"(?:{pattern})"


def build_list_command(go_test, pattern):
    """Returns the command that prints the names of the tests that match a pattern and runs none of them.

    It keeps the packages and build flags of the real run, because a build tag changes which tests exist.
    -json is taken out: the names have to come as plain text.
    """
    words = list(go_test.words[:go_test.first_flag_word])
    words += ["-json=false", "-list", pattern]
    skipped_words = set()
    for flag in go_test.flags:
        if flag.name == "json":
            skipped_words.add(flag.first_word)
    for position in range(go_test.first_flag_word, len(go_test.words)):
        if position not in skipped_words:
            words.append(go_test.words[position])
    return words


def build_shard_command(go_test, pattern):
    """Returns the command that runs only the tests of one shard."""
    words = list(go_test.words)
    words[go_test.first_flag_word:go_test.first_flag_word] = ["-run", protect_pattern(pattern)]
    return words


def read_listed_names(list_output):
    """Returns the names that `go test -list` printed, without benchmarks: -run never runs those."""
    names = []
    for line in list_output.splitlines():
        if TEST_NAME.fullmatch(line) and not line.startswith("Benchmark"):
            names.append(line)
    return names


def count_listed_packages(list_output):
    """Returns how many packages answered; Go ends the answer of each one with a line such as "ok  name"."""
    package_count = 0
    for line in list_output.splitlines():
        if PACKAGE_RESULT.match(line):
            package_count += 1
    return package_count


def compare_shards(all_names, names_by_pattern):
    """Refuses shards that would leave a test out or run one twice, and names these tests.

    names_by_pattern holds one pair per shard: the pattern and the names that Go found for it.
    """
    problems = []
    for pattern, names in names_by_pattern:
        if not names:
            problems.append(f"the shard {pattern!r} matches no test")
    for name in all_names:
        matching_patterns = []
        for pattern, names in names_by_pattern:
            if name in names:
                matching_patterns.append(repr(pattern))
        if not matching_patterns:
            problems.append(f"{name} is in no shard")
        if len(matching_patterns) > 1:
            problems.append(f"{name} is in {len(matching_patterns)} shards: {', '.join(matching_patterns)}")
    if problems:
        raise WrongUse("the shards do not cover every test exactly once:" + "".join(
            f"{os.linesep}  - {problem}" for problem in problems))
