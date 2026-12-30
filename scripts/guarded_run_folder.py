"""The lock and the temporary folder of a guarded run (Windows only, used by scripts/guarded_run.py).

Everything lies in one folder, AppData\\Local\\Temp\\gr of the signed-in user:
    4f2a          the temporary folder of one run
    4f2a.json     its record: which wrapper made the folder, and for which command
The place is asked from Windows, never read from TEMP. A guarded command has its own TEMP, so a wrapper
started inside a run, or in a terminal with another TEMP, would otherwise look in the wrong place.
"""

import ctypes
import json
import os
import secrets
import stat
import time

import guarded_run_windows as windows

# One name for the whole computer ("Global" covers every signed-in user), so two copies of the repository
# also exclude each other.
LOCK_NAME = "Global\\multi-agents-harness-guarded-run"
# Short, because many programs refuse paths above 260 characters: a test that just fits into the normal
# temporary folder should still fit into this one.
FOLDERS_ROOT_NAME = "gr"
FOLDER_NAME_BYTES = 2
RECORD_SUFFIX = ".json"

# Windows frees the files of ended processes a moment later, and a virus scanner can hold a new file.
SECONDS_TO_RETRY_REMOVAL = 10
SECONDS_BETWEEN_REMOVALS = 0.2
# The holder writes its record right after it takes the lock, so a second wrapper started at the same moment
# has to wait briefly before it can name the first one.
SECONDS_TO_WAIT_FOR_RECORD = 3
SECONDS_BETWEEN_RECORD_READS = 0.05


class ComputerLock:
    """Allows one guarded run at a time on this computer.

    Windows itself frees the lock when its holder ends, however it ends, so a killed wrapper never blocks
    the next one. WARNING: take and free it in the main thread only; Windows ties it to the thread.
    """

    def __init__(self):
        self.mutex = None

    def take(self):
        """Returns True when this wrapper now holds the lock, False when another run is active."""
        mutex = windows.create_mutex(None, False, LOCK_NAME)
        if not mutex:
            if ctypes.get_last_error() == windows.ERROR_ACCESS_DENIED:
                # The lock belongs to another Windows user or to a terminal with administrator rights.
                return False
            raise ctypes.WinError(ctypes.get_last_error())
        # "Abandoned" means that the last holder was killed. The lock is ours then, too.
        if windows.wait_for_object(mutex, 0) in (windows.WAIT_SIGNALED, windows.WAIT_ABANDONED):
            self.mutex = mutex
            return True
        windows.close_handle(mutex)
        return False

    def free(self):
        """Lets the next run start."""
        windows.release_mutex(self.mutex)
        windows.close_handle(self.mutex)
        self.mutex = None


def folders_root():
    """Returns the folder that holds the temporary folders of all runs of this user."""
    return os.path.join(windows.read_user_folder(), "AppData", "Local", "Temp", FOLDERS_ROOT_NAME)


class RunFolder:
    """The temporary folder of one run and the record that proves whose folder it is."""

    def __init__(self, folder_path):
        self.path = folder_path
        self.record_path = folder_path + RECORD_SUFFIX

    def create(self, command):
        """Writes the record and makes the empty folder.

        WARNING: the record comes first. A wrapper killed between the two steps then leaves a record without
        a folder, which the next run removes. The other order would leave a folder that nobody may touch.
        """
        record = {
            "processNumber": os.getpid(),
            "processStart": windows.read_running_process_start(os.getpid()),
            "command": command,
        }
        with open(self.record_path, "x", encoding="utf-8") as record_file:
            json.dump(record, record_file)
        os.mkdir(self.path)

    def remove(self):
        """Removes the folder, then the record. Returns False when something could not be removed.

        The record stays in that case, so that the next run tries again.
        """
        give_up_at = time.monotonic() + SECONDS_TO_RETRY_REMOVAL
        while True:
            is_removed = remove_tree(self.path)
            if is_removed:
                is_removed = remove_tree(self.record_path)
            if is_removed:
                break
            if time.monotonic() >= give_up_at:
                return False
            time.sleep(SECONDS_BETWEEN_REMOVALS)
        remove_empty_root()
        return True


def create_run_folder(command):
    """Makes the temporary folder for a run of this command and returns it."""
    root = folders_root()
    os.makedirs(root, exist_ok=True)
    while True:
        run_folder = RunFolder(os.path.join(root, secrets.token_hex(FOLDER_NAME_BYTES)))
        if os.path.lexists(run_folder.path) or os.path.lexists(run_folder.record_path):
            continue
        run_folder.create(command)
        return run_folder


def remove_empty_root():
    """Removes the shared folder too when no run has anything left in it."""
    try:
        os.rmdir(folders_root())
    except OSError:
        # Something of another run is still in it, for example a folder that could not be removed.
        pass


def remove_leftover_folders(own_folder):
    """Removes what killed wrappers left behind, but not the folder of this run.

    A folder counts as left over only when its readable record lies beside it; anything else in there was not
    made by a wrapper and stays. Returns the paths that could not be removed.
    WARNING: call this only while holding the lock. Without it the folder of a living run would be removed.
    """
    root = folders_root()
    remaining_paths = []
    for entry_name in sorted(os.listdir(root)):
        if not entry_name.endswith(RECORD_SUFFIX):
            continue
        run_folder = RunFolder(os.path.join(root, entry_name[:-len(RECORD_SUFFIX)]))
        if run_folder.path == own_folder.path:
            continue
        is_unfinished_record = read_record(run_folder.record_path) is None
        if is_unfinished_record and os.path.lexists(run_folder.path):
            remaining_paths.append(run_folder.path)
        elif not run_folder.remove():
            remaining_paths.append(run_folder.path)
    return remaining_paths


def read_record(record_path):
    """Returns the content of a record, or None when it is missing or incomplete."""
    try:
        with open(record_path, encoding="utf-8") as record_file:
            record = json.load(record_file)
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or not isinstance(record.get("command"), list):
        return None
    if not isinstance(record.get("processNumber"), int):
        return None
    return record


def find_active_run():
    """Returns the record of the run that holds the lock, or None when it left none that this user can read."""
    give_up_at = time.monotonic() + SECONDS_TO_WAIT_FOR_RECORD
    while time.monotonic() < give_up_at:
        for record in read_all_records():
            process_start = windows.read_running_process_start(record["processNumber"])
            if process_start is not None and process_start == record.get("processStart"):
                return record
        time.sleep(SECONDS_BETWEEN_RECORD_READS)
    return None


def read_all_records():
    """Returns every readable record, those of killed wrappers included."""
    root = folders_root()
    records = []
    if os.path.isdir(root):
        for entry_name in os.listdir(root):
            if entry_name.endswith(RECORD_SUFFIX):
                record = read_record(os.path.join(root, entry_name))
                if record is not None:
                    records.append(record)
    return records


def remove_tree(top_path):
    """Removes a folder with everything in it. Returns False when something is still there.

    WARNING: a link or junction is removed as an entry of its own and never entered. Tests put such links to
    real folders into their temporary folder, and entering one would delete the files behind it.
    """
    if not os.path.lexists(without_length_limit(top_path)):
        return True
    found_paths = []
    unread_paths = [without_length_limit(top_path)]
    while unread_paths:
        current_path = unread_paths.pop()
        found_paths.append(current_path)
        if is_real_folder(current_path):
            unread_paths.extend(list_folder(current_path))
    is_everything_removed = True
    # Every folder was found before its content, so the reverse order empties it first.
    for found_path in reversed(found_paths):
        try:
            remove_entry(found_path)
        except OSError:
            is_everything_removed = False
    return is_everything_removed


def without_length_limit(path):
    """Returns the path in the form that Windows accepts above 260 characters and with any name in it."""
    if path.startswith("\\\\?\\"):
        return path
    return "\\\\?\\" + os.path.abspath(path)


def is_real_folder(path):
    """Tells whether the path is a folder and not a link, a junction, or a file."""
    try:
        attributes = os.lstat(path).st_file_attributes
    except OSError:
        return False
    is_folder = attributes & stat.FILE_ATTRIBUTE_DIRECTORY
    is_link = attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
    return bool(is_folder) and not is_link


def list_folder(folder_path):
    """Returns the full paths in a folder; none when it cannot be read, so its removal fails visibly later."""
    try:
        return [os.path.join(folder_path, entry_name) for entry_name in os.listdir(folder_path)]
    except OSError:
        return []


def remove_entry(path):
    """Removes one file, empty folder, link, or junction, also when it is read-only.

    Go writes read-only files. Taking that mark away first, the usual way, would also change a file outside
    the temporary folder when both names belong to one file (a hard link, as `git clone` makes them).
    """
    # WARNING: without OPEN_LINK_ITSELF Windows would open, and delete, the target of a link.
    file_handle = windows.create_file(
        without_length_limit(path), windows.DELETE_ACCESS, windows.SHARE_READ_WRITE_DELETE, None,
        windows.OPEN_EXISTING, windows.OPEN_LINK_ITSELF | windows.OPEN_FOLDERS_TOO, None)
    if file_handle == windows.INVALID_HANDLE:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        disposition = ctypes.c_uint32(
            windows.DISPOSITION_DELETE | windows.DISPOSITION_NAME_GONE_AT_ONCE
            | windows.DISPOSITION_IGNORE_READ_ONLY)
        windows.require(windows.set_file_information(
            file_handle, windows.FILE_DISPOSITION_INFORMATION_EXTENDED,
            ctypes.byref(disposition), ctypes.sizeof(disposition)))
    finally:
        windows.close_handle(file_handle)
