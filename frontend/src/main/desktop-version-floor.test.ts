// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const hostResourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");

describe("checkDesktopVersionFloor", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    if (hostResourcesPath) Object.defineProperty(process, "resourcesPath", hostResourcesPath);
    else Reflect.deleteProperty(process, "resourcesPath");
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.resetModules();
  });

  async function importModule(options: {
    isPackaged?: boolean;
    appUpdateYml?: string | null;
    version?: string;
    floor?: { min?: string; latest?: string; downloadUrl?: string };
    fetchError?: boolean;
    fetchStatus?: number;
  } = {}) {
    const resourcesDir = mkdtempSync(path.join(os.tmpdir(), "ao-version-floor-"));
    tempDirs.push(resourcesDir);
    const ymlContent = options.appUpdateYml === undefined
      ? "provider: github\nowner: test-org\nrepo: test-harness\n"
      : options.appUpdateYml;
    if (ymlContent !== null) {
      writeFileSync(path.join(resourcesDir, "app-update.yml"), ymlContent);
    }
    Object.defineProperty(process, "resourcesPath", { configurable: true, value: resourcesDir });

    const dialog = { showMessageBox: vi.fn(() => Promise.resolve({ response: 1 })) };
    const shellMock = { openExternal: vi.fn(() => Promise.resolve()) };
    const quit = vi.fn();
    vi.doMock("electron", () => ({
      app: {
        isPackaged: options.isPackaged ?? true,
        getVersion: () => options.version ?? "0.12.12",
        quit,
      },
      dialog,
      shell: shellMock,
    }));

    const fetchMock = vi.fn(async () => {
      if (options.fetchError) throw new Error("network error");
      return {
        ok: (options.fetchStatus ?? 200) === 200,
        status: options.fetchStatus ?? 200,
        json: async () => options.floor ?? { min: "", latest: "" },
      } as unknown as Response;
    });
    vi.stubGlobal("fetch", fetchMock);

    const mod = await import("./desktop-version-floor");
    return { mod, dialog, shellMock, quit, fetchMock };
  }

  it("does nothing when app is not packaged", async () => {
    const { mod, fetchMock } = await importModule({ isPackaged: false });
    await mod.checkDesktopVersionFloor();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["missing app-update.yml", null],
    ["disabled app-update.yml", "disabled: true\nowner:\nrepo:\nupdaterCacheDirName: agent-orchestrator-updater\n"],
    ["empty quoted owner/repo", 'provider: github\nowner: ""\nrepo: ""\n'],
  ] as const)("does nothing without calling fetch when packaged with %s", async (_label, appUpdateYml) => {
    const { mod, dialog, quit, fetchMock } = await importModule({
      isPackaged: true,
      appUpdateYml,
      version: "0.12.12",
      floor: { min: "9.9.9" },
    });
    await mod.checkDesktopVersionFloor();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("derives floor URL and default download URL from configured app-update.yml", async () => {
    const { mod, dialog, shellMock, quit, fetchMock } = await importModule({
      appUpdateYml: "provider: github\nowner: custom-org\nrepo: custom-harness\n",
      version: "0.12.12",
      floor: { min: "0.12.13" },
    });
    dialog.showMessageBox.mockResolvedValue({ response: 0 });
    await mod.checkDesktopVersionFloor();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://raw.githubusercontent.com/custom-org/custom-harness/main/desktop-version-floor.json",
      expect.any(Object),
    );
    expect(shellMock.openExternal).toHaveBeenCalledWith("https://github.com/custom-org/custom-harness/releases/latest");
    expect(quit).toHaveBeenCalled();
  });

  it("does nothing when floor is empty", async () => {
    const { mod, dialog } = await importModule({ floor: { min: "", latest: "" } });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("does nothing when fetch fails", async () => {
    const { mod, dialog } = await importModule({ fetchError: true });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("does nothing when fetch returns non-200", async () => {
    const { mod, dialog } = await importModule({ fetchStatus: 404 });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("does nothing when running version is at or above min", async () => {
    const { mod, dialog } = await importModule({
      version: "0.12.13",
      floor: { min: "0.12.13" },
    });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("shows a blocking dialog and quits when below min", async () => {
    const { mod, dialog, quit } = await importModule({
      version: "0.12.12",
      floor: { min: "0.12.13" },
    });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        title: "Update Required",
      }),
    );
    expect(quit).toHaveBeenCalled();
  });

  it("attaches the dialog to the window and quits through the given quit", async () => {
    const { mod, dialog, quit } = await importModule({
      version: "0.12.12",
      floor: { min: "0.12.13" },
    });
    const parent = { isDestroyed: () => false };
    const quitCompletely = vi.fn();
    await mod.checkDesktopVersionFloor({ parent: () => parent as never, quit: quitCompletely });
    expect(dialog.showMessageBox).toHaveBeenCalledWith(parent, expect.objectContaining({ title: "Update Required" }));
    expect(quitCompletely).toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
  });

  it("asks again when the required-update quit was cancelled", async () => {
    vi.useFakeTimers();
    try {
      const { mod, dialog, quit } = await importModule({
        version: "0.12.12",
        floor: { min: "0.12.13" },
      });
      await mod.checkDesktopVersionFloor();
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dialog.showMessageBox).toHaveBeenCalledTimes(2);
      expect(quit).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows the update nudge without a parent once the window is gone", async () => {
    const { mod, dialog } = await importModule({
      version: "0.12.12",
      floor: { latest: "0.12.13" },
    });
    await mod.checkDesktopVersionFloor({ parent: () => ({ isDestroyed: () => true }) as never });
    expect(dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ title: "Update Available" }));
  });

  it("opens the download URL when user clicks Download on required update", async () => {
    const { mod, dialog, shellMock, quit } = await importModule({
      version: "0.12.12",
      floor: { min: "0.12.13", downloadUrl: "https://github.com/test-org/test-harness/releases/tag/v0.12.13" },
    });
    dialog.showMessageBox.mockResolvedValue({ response: 0 });
    await mod.checkDesktopVersionFloor();
    expect(shellMock.openExternal).toHaveBeenCalledWith("https://github.com/test-org/test-harness/releases/tag/v0.12.13");
    expect(quit).toHaveBeenCalled();
  });

  it("shows a dismissible dialog when below latest but at or above min", async () => {
    const { mod, dialog, quit } = await importModule({
      version: "0.12.12",
      floor: { min: "0.12.11", latest: "0.12.13" },
    });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "info",
        title: "Update Available",
      }),
    );
    expect(quit).not.toHaveBeenCalled();
  });

  it("does not show the latest nudge when at or above latest", async () => {
    const { mod, dialog } = await importModule({
      version: "0.12.14",
      floor: { latest: "0.12.13" },
    });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });

  it("ignores malformed version strings in the floor", async () => {
    const { mod, dialog } = await importModule({
      version: "0.12.12",
      floor: { min: "not-a-version", latest: "also bad" },
    });
    await mod.checkDesktopVersionFloor();
    expect(dialog.showMessageBox).not.toHaveBeenCalled();
  });
});
