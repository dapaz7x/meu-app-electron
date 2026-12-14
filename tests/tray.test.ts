import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(import.meta.dirname, '..');
const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8');

async function desktop({ first = true, trayAvailable = true } = {}) {
  let windows = 0;
  let stopped = false;
  let quit = false;
  let answer = 0;
  let installs = 0;
  let menu: any[] = [];
  let fileMenu: any[] = [{ label: 'Exit', click: () => app.quit() }];
  const tray = new EventEmitter();
  const win = new EventEmitter();
  let visible = true;
  let minimized = false;
  const close = () => {
    let prevented = false;
    win.emit('close', { preventDefault: () => { prevented = true; } });
    return prevented;
  };
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => first, whenReady: () => Promise.resolve(),
    setAppUserModelId() {}, getPath: () => root,
    quit() {
      app.emit('before-quit', {});
      if (!windows || !close()) { app.emit('will-quit', {}); quit = true; }
    }
  });
  const electron = {
    app, ipcMain: { handle() {} }, dialog: { showMessageBox: async () => ({ response: answer }) },
    Menu: {
      buildFromTemplate: (items: any[]) => items,
      getApplicationMenu: () => ({ items: [{ role: 'filemenu', submenu: fileMenu }, { role: 'editmenu' }] }),
      setApplicationMenu: (items: any[]) => { fileMenu = items[0].submenu; }
    },
    Tray: class {
      constructor() {
        if (!trayAvailable) throw Error('Sem bandeja');
        return Object.assign(tray, {
          setToolTip() {}, setContextMenu(items: any[]) { menu = items; },
          destroy() {}, isDestroyed: () => false
        });
      }
    },
    BrowserWindow: class {
      constructor() {
        windows++;
        return Object.assign(win, {
          loadFile() {}, focus() {}, isDestroyed: () => false, isVisible: () => visible,
          hide() { visible = false; }, show() { visible = true; },
          isMinimized: () => minimized, minimize() { minimized = true; }, restore() { minimized = false; }
        });
      }
    }
  };
  const updater = Object.assign(new EventEmitter(), {
    quitAndInstall() { installs++; app.quit(); }
  });
  const context = vm.createContext({
    process: { platform: 'win32' }, __dirname: root, console: { error() {} },
    setInterval() {}, setTimeout() {},
    require(id: string) {
      if (id === 'electron') return electron;
      if (id === 'electron-updater') return { autoUpdater: updater };
      if (id === './reports.cjs') return { createReportStore: () => ({ sync() {} }) };
      if (id === 'fs') return { readFileSync: (file: string) => file.endsWith('rede.json') ? '{"mode":"host"}' : '[]', appendFileSync() {} };
      if (id === 'http') return { createServer: () => Object.assign(new EventEmitter(), {
        listening: true, listen(_port: number, _host: string, ready: Function) { ready(); },
        close(done: Function) { stopped = true; done(); }
      }) };
      return require(id);
    }
  });
  vm.runInContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  return { app, tray, win, close, updater, state: () => ({ windows, visible, minimized, quit, stopped }),
    async downloaded(response: number) {
      answer = response;
      updater.emit('update-downloaded', { version: '1.0.25' });
      await new Promise(resolve => setImmediate(resolve));
      return installs;
    },
    async exit(response: number, fromWindow = false) {
      answer = response;
      await (fromWindow ? fileMenu : menu).find(item => /^(Sair|Exit)/.test(item.label)).click();
    }
  };
}

test('X mantém o servidor, restaura a janela existente e só encerra o principal após confirmação', async () => {
  const pc = await desktop();
  assert.equal(pc.close(), true);
  assert.deepEqual(pc.state(), { windows: 1, visible: false, minimized: false, quit: false, stopped: false });
  pc.tray.emit('click');
  assert.equal(pc.state().visible, true);
  pc.close();
  pc.app.emit('second-instance');
  assert.equal(pc.state().visible, true);
  assert.equal(pc.state().windows, 1);
  await pc.exit(0);
  assert.equal(pc.state().stopped, false);
  await pc.exit(1);
  assert.equal(pc.state().quit, true);
  assert.equal(pc.state().stopped, true);
});

test('abrir o atalho de novo não inicia um segundo servidor ou janela', async () => {
  const pc = await desktop({ first: false });
  assert.equal(pc.state().windows, 0);
  assert.equal(pc.state().quit, true);
});

test('sem ícone da bandeja, X minimiza e o encerramento real continua disponível', async () => {
  const pc = await desktop({ trayAvailable: false });
  assert.equal(pc.close(), true);
  assert.equal(pc.state().minimized, true);
  assert.equal(pc.state().stopped, false);
  await pc.exit(0, true);
  assert.equal(pc.state().stopped, false);
  await pc.exit(1, true);
  assert.equal(pc.state().quit, true);
  assert.equal(pc.state().stopped, true);
});

test('fim da sessão no Windows permite sair sem iniciar o instalador', async () => {
  const pc = await desktop();
  pc.win.emit('session-end');
  assert.equal(pc.close(), false);
  assert.equal((pc.updater as any).autoInstallOnAppQuit, false);
});

test('dispensar o aviso de atualização mantém o principal ativo e reiniciar explicitamente libera a porta', async () => {
  const pc = await desktop();
  assert.equal(await pc.downloaded(0), 0);
  assert.equal(await pc.downloaded(1), 0, 'a mesma atualização adiada não deve repetir o aviso');
  assert.equal(pc.state().stopped, false);
  assert.equal(pc.close(), true);
  const other = await desktop();
  assert.equal(await other.downloaded(1), 1);
  assert.equal(other.state().quit, true);
  assert.equal(other.state().stopped, true);
});
