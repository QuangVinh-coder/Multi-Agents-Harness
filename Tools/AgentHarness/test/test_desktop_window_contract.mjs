/** Kiểm tên lệnh điều khiển cửa sổ và hợp đồng WindowTitlebar nối với cầu nối Tauri. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  closeDesktopWindow,
  createHarnessPlatformBridge,
  isDesktopShellAvailable,
  minimizeDesktopWindow,
  startDraggingDesktopWindow,
  toggleMaximizeDesktopWindow,
} from '../frontend/src/services/tauri_window.ts';

test('Frontend dùng lệnh cửa sổ chuẩn đã được cấp quyền cho cửa sổ main', async (testContext) => {
  const capabilityPath = new URL('../desktop/src-tauri/capabilities/default.json', import.meta.url);
  const capability = JSON.parse(readFileSync(capabilityPath, 'utf8'));
  assert.ok(capability.windows.includes('main'));
  const expectedCommands = [
    'plugin:window|minimize', 'plugin:window|toggle_maximize', 'plugin:window|close', 'plugin:window|start_dragging',
  ];
  assert.ok(expectedCommands.every((command) => capability.permissions.includes(
    `core:window:allow-${command.slice('plugin:window|'.length).replaceAll('_', '-')}`)));

  const invokedCommands = [];
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {} });
  testContext.after(() => { Reflect.deleteProperty(globalThis, 'window'); });
  assert.equal(isDesktopShellAvailable(), false);
  assert.equal(createHarnessPlatformBridge().isDesktopShell, false);
  minimizeDesktopWindow();
  globalThis.window.__TAURI_INTERNALS__ = {
    invoke(command) {
      invokedCommands.push(command);
      return Promise.resolve();
    },
  };

  assert.equal(isDesktopShellAvailable(), true);
  minimizeDesktopWindow();
  toggleMaximizeDesktopWindow();
  closeDesktopWindow();
  startDraggingDesktopWindow();
  assert.deepEqual(invokedCommands, expectedCommands);

  invokedCommands.length = 0;
  const platformBridge = createHarnessPlatformBridge();
  assert.equal(platformBridge.isDesktopShell, true);
  await platformBridge.minimizeWindow();
  await platformBridge.toggleMaximizeWindow();
  await platformBridge.closeWindow();
  await platformBridge.startWindowDrag();
  assert.deepEqual(invokedCommands, expectedCommands);
});

test('WindowTitlebar và DesktopWorkspace nối Tauri drag region, giữ BrandMark Harness và tách biệt focus mode', () => {
  const titlebarSource = readFileSync(
    new URL('../frontend/src/orchestrator/shell/window_titlebar.tsx', import.meta.url),
    'utf8',
  );
  const workspaceSource = readFileSync(
    new URL('../frontend/src/application/desktop_workspace.tsx', import.meta.url),
    'utf8',
  );

  assert.match(titlebarSource, /createHarnessPlatformBridge/);
  assert.match(titlebarSource, /startDraggingDesktopWindow/);
  assert.match(titlebarSource, /data-tauri-drag-region/);
  assert.match(titlebarSource, /onPointerDown/);
  assert.match(titlebarSource, /data-testid="toggle-sidebar"/);
  assert.match(titlebarSource, /data-testid="window-minimize"/);
  assert.match(titlebarSource, /data-testid="window-maximize"/);
  assert.match(titlebarSource, /data-testid="window-close"/);
  assert.match(titlebarSource, /BrandMark/);
  assert.equal(/AOMascot|window\.ao|aoBridge/u.test(titlebarSource), false);

  assert.match(workspaceSource, /WindowTitlebar/);
  assert.match(workspaceSource, /Multi-Agents-Harness/);
  assert.match(workspaceSource, /fullscreen:\s*chatFullscreen\s*\?\s*'none'\s*:\s*'chat'/);
  assert.match(workspaceSource, /setView\(identifier\s*\?\s*'board'\s*:\s*'chat'\)/);
});
