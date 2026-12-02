import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
  openPath: vi.fn(),
  showItemInFolder: vi.fn(),
  showErrorBox: vi.fn(),
  setApplicationMenu: vi.fn(),
  buildFromTemplate: vi.fn((t: unknown) => t),
  resolveLogDir: vi.fn(),
  readdirSync: vi.fn(),
  statSync: vi.fn(),
  app: { isPackaged: false, getName: () => 'LRD Chat', getVersion: () => '1.2.3', setAboutPanelOptions: vi.fn() },
}));

vi.mock('electron', () => ({
  app: m.app,
  dialog: { showErrorBox: m.showErrorBox },
  shell: { openPath: m.openPath, showItemInFolder: m.showItemInFolder },
  Menu: { setApplicationMenu: m.setApplicationMenu, buildFromTemplate: m.buildFromTemplate },
}));
vi.mock('../logging/logging.js', () => ({
  createLogger: () => ({ error: vi.fn() }),
  resolveLogDir: m.resolveLogDir,
}));
vi.mock('fs', () => ({
  readdirSync: m.readdirSync,
  statSync: m.statSync,
}));

import {
  buildMenuTemplate,
  installAppMenu,
  openLogsFolder,
  showLatestLogFile,
} from './menu.js';

type Item = { label?: string; role?: string; click?: () => void; submenu?: Item[] };

const fileItems = (): Item[] =>
  (buildMenuTemplate() as Item[]).find((i) => i.label === 'File')!.submenu!;

beforeEach(() => {
  vi.clearAllMocks();
  m.app.isPackaged = false;
  m.resolveLogDir.mockReturnValue('/logs');
  m.openPath.mockResolvedValue('');
});

describe('File menu', () => {
  it('has the log entries', () => {
    expect(fileItems().map((i) => i.label).filter(Boolean)).toEqual([
      'Open Logs Folder',
      'Show Latest Log File',
    ]);
  });

  it('Open Logs Folder opens the log dir', async () => {
    fileItems()[0].click!();
    await vi.waitFor(() => expect(m.openPath).toHaveBeenCalledWith('/logs'));
  });

  it('drops reload/devtools roles when packaged', () => {
    const roles = (): string[] =>
      ((buildMenuTemplate() as Item[]).find((i) => i.label === 'View')!.submenu ?? []).map(
        (i) => i.role ?? '',
      );
    expect(roles()).toContain('toggleDevTools');
    m.app.isPackaged = true;
    expect(roles()).not.toContain('toggleDevTools');
  });
});

describe('openLogsFolder', () => {
  it('shows an error when the log dir is unavailable', async () => {
    m.resolveLogDir.mockReturnValue(null);
    await openLogsFolder();
    expect(m.openPath).not.toHaveBeenCalled();
    expect(m.showErrorBox).toHaveBeenCalled();
  });

  it('shows an error when openPath returns one', async () => {
    m.openPath.mockResolvedValue('boom');
    await openLogsFolder();
    expect(m.showErrorBox).toHaveBeenCalledWith('Logs', expect.stringContaining('boom'));
  });
});

describe('showLatestLogFile', () => {
  it('reveals the newest log file', async () => {
    m.readdirSync.mockReturnValue(['lrd-chat-a.log', 'lrd-chat-b.log', 'x.txt', 'lrd-chat-c.log.gz']);
    m.statSync.mockImplementation((f: string) => ({ mtimeMs: f.endsWith('b.log') ? 2 : 1 }));
    await showLatestLogFile();
    expect(m.showItemInFolder).toHaveBeenCalledWith(expect.stringMatching(/lrd-chat-b\.log$/));
  });

  it('falls back to the folder when there are no log files', async () => {
    m.readdirSync.mockReturnValue(['lrd-chat-a.log.gz']);
    await showLatestLogFile();
    expect(m.showItemInFolder).not.toHaveBeenCalled();
    expect(m.openPath).toHaveBeenCalledWith('/logs');
  });
});

describe('installAppMenu', () => {
  it('sets the application menu', () => {
    installAppMenu();
    expect(m.setApplicationMenu).toHaveBeenCalledTimes(1);
  });

  it('shows the app version in the About panel', () => {
    installAppMenu();
    expect(m.app.setAboutPanelOptions).toHaveBeenCalledWith(
      expect.objectContaining({ applicationVersion: '1.2.3' }),
    );
  });
});
