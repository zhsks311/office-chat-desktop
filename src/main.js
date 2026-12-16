'use strict';
/**
 * Electron 메인 프로세스.
 * 오케스트레이션(orchestrator.js)과 omp 호출(omp.js)을 소유하고,
 * 렌더러와는 IPC로만 통신한다 (HTTP 서버 없음, 포트 없음).
 *
 * 상태와 작업 폴더는 userData 아래에 둔다:
 *   <userData>/state.json   메시지 기록
 *   <userData>/workspace/   CODEX/AUDIT/SCOUT 작업 폴더
 */
const path = require('path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { Orchestrator } = require('./orchestrator');
const { findOmp, callOmpPersona, OMP_NOT_FOUND_MESSAGE } = require('./omp');
const personas = require('./personas.json').personas;

let mainWindow = null;
let orchestrator = null;
let ompPath = null;

function publicState() {
  return {
    ...orchestrator.getPublicState(),
    omp: { found: Boolean(ompPath), path: ompPath },
  };
}

function pushState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:changed', publicState());
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1100,
    height: 820,
    title: '오피스 채팅',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

app.whenReady().then(() => {
  const userData = app.getPath('userData');
  ompPath = findOmp();

  orchestrator = new Orchestrator({
    personas,
    statePath: path.join(userData, 'state.json'),
    onChange: pushState,
    callPersona: async (persona, prompt) => {
      // 실행 시점에 다시 탐지한다 — 앱 실행 중에 omp를 설치한 경우도 잡기 위해
      if (!ompPath) ompPath = findOmp();
      if (!ompPath) throw new Error(OMP_NOT_FOUND_MESSAGE);
      return callOmpPersona({
        ompPath,
        persona,
        prompt,
        workDir: path.join(userData, 'workspace'),
        baseDir: userData,
      });
    },
  });

  ipcMain.handle('state:get', () => publicState());
  ipcMain.handle('message:send', (_event, text) => {
    const msg = orchestrator.sendUserMessage(typeof text === 'string' ? text : '');
    return { ok: Boolean(msg), id: msg ? msg.id : null };
  });
  ipcMain.handle('state:reset', () => {
    orchestrator.reset();
    return { ok: true };
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
