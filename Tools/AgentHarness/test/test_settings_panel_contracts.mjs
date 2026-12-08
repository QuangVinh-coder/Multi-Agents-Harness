/** Kiểm hợp đồng SettingsPanel, hàm lọc danh mục, cấu hình Giao diện và chuẩn port Orchestrator. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  SETTINGS_CATEGORIES,
  buildAppearanceSettingsRows,
  filterSettingsCategories,
} from '../frontend/src/panels/settings/settings_helpers.ts';

test('filterSettingsCategories trả về đủ 5 danh mục khi rỗng và lọc chính xác theo từ khóa có dấu/không dấu', () => {
  const allCategories = filterSettingsCategories('');
  assert.equal(allCategories.length, 5);
  assert.deepEqual(
    allCategories.map((category) => category.key),
    ['appearance', 'accounts', 'routing', 'remote', 'tools'],
  );

  const appearanceMatches = filterSettingsCategories('giao dien');
  assert.equal(appearanceMatches.length, 1);
  assert.equal(appearanceMatches[0]?.key, 'appearance');

  const accountsMatches = filterSettingsCategories('hạn mức');
  assert.equal(accountsMatches.length, 1);
  assert.equal(accountsMatches[0]?.key, 'accounts');

  const remoteMatches = filterSettingsCategories('tailscale');
  assert.equal(remoteMatches.length, 1);
  assert.equal(remoteMatches[0]?.key, 'remote');

  const emptyMatches = filterSettingsCategories('khong-ton-tai-xyz');
  assert.equal(emptyMatches.length, 0);
});

test('buildAppearanceSettingsRows ánh xạ đúng trạng thái Control Center, Sidebar và Focus mode', () => {
  const defaultRows = buildAppearanceSettingsRows({
    version: 1,
    theme: 'dark',
    sidebarWidth: 244,
    controlWidth: 310,
    sidebarCollapsed: false,
    controlCollapsed: false,
    fullscreen: 'none',
  });

  assert.equal(defaultRows.length, 3);
  assert.equal(defaultRows[0]?.testId, 'settings-toggle-control-collapsed');
  assert.equal(defaultRows[0]?.checked, true);
  assert.deepEqual(defaultRows[0]?.buildPreferencePatch(false), {
    controlCollapsed: true,
    fullscreen: 'none',
  });

  assert.equal(defaultRows[1]?.testId, 'settings-toggle-sidebar-collapsed');
  assert.equal(defaultRows[1]?.checked, true);
  assert.deepEqual(defaultRows[1]?.buildPreferencePatch(false), {
    sidebarCollapsed: true,
    fullscreen: 'none',
  });

  assert.equal(defaultRows[2]?.testId, 'settings-toggle-focus-mode');
  assert.equal(defaultRows[2]?.checked, false);
  assert.deepEqual(defaultRows[2]?.buildPreferencePatch(true), {
    fullscreen: 'chat',
  });
});

test('Các tệp cài đặt port từ Orchestrator giữ relative import, Apache-2.0 §4(b) và đủ data-testid', () => {
  const panelSource = readFileSync(
    new URL('../frontend/src/panels/settings_panel.tsx', import.meta.url),
    'utf8',
  );
  const paneSource = readFileSync(
    new URL('../frontend/src/orchestrator/settings/settings_pane.tsx', import.meta.url),
    'utf8',
  );
  const primitivesSource = readFileSync(
    new URL('../frontend/src/orchestrator/settings/settings_primitives.tsx', import.meta.url),
    'utf8',
  );
  const searchSource = readFileSync(
    new URL('../frontend/src/orchestrator/settings/settings_search.tsx', import.meta.url),
    'utf8',
  );

  for (const sourceText of [panelSource, paneSource, primitivesSource, searchSource]) {
    assert.equal(sourceText.includes('@orchestrator'), false);
    assert.equal(sourceText.includes('useTranslation('), false);
    assert.equal(sourceText.includes('aoBridge.'), false);
  }

  for (const portedSource of [paneSource, primitivesSource, searchSource]) {
    assert.ok(portedSource.includes('Apache-2.0'));
    assert.ok(portedSource.includes('3bb5062'));
  }

  assert.ok(panelSource.includes('export interface SettingsPanelProperties'));
  assert.ok(panelSource.includes('data-testid="settings-appearance-section"'));
  assert.ok(panelSource.includes('data-testid="settings-theme-dark"'));
  assert.ok(panelSource.includes('data-testid="settings-theme-light"'));
  assert.ok(panelSource.includes('settings-nav-${category.key}'));
  assert.ok(paneSource.includes('data-testid="settings-close"'));
  assert.ok(primitivesSource.includes('settings-grouped-rows'));
  assert.ok(primitivesSource.includes('settings-row-bar'));
  assert.equal(SETTINGS_CATEGORIES.length, 5);
});
