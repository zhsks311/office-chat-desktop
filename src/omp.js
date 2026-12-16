'use strict';
/**
 * omp CLI 탐지와 페르소나 호출.
 *
 * 핵심 규칙 (2026-12-12 실측):
 * - 프롬프트는 인자가 아니라 반드시 stdin으로 전달한다.
 *   인자로 주면 omp가 stdin 입력을 기다리며 멈춘다.
 * - print 모드(-p) 출력 앞에 붙는 'Working...' 상태 줄은 제거한다.
 * - 도구 사용 페르소나는 --tools 허용 목록 + --auto-approve,
 *   채팅 전용 페르소나는 --no-tools.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const DEFAULT_TIMEOUT_SEC = 300;

function isExecutableFile(p) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile()) return false;
    if (process.platform === 'win32') return true;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * omp 실행 파일을 찾는다. 못 찾으면 null.
 * 순서: PATH → ~/.bun/bin → (Windows) %USERPROFILE%\.bun\bin의 exe/cmd
 *       → (macOS GUI 앱의 빈약한 PATH 보완) /opt/homebrew/bin, /usr/local/bin
 * 앱이 임의로 설치하지는 않는다 — 못 찾으면 UI에 설치 안내를 띄운다.
 */
function findOmp(env = process.env) {
  const home = os.homedir();
  const candidates = [];

  if (process.platform === 'win32') {
    const exts = (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean);
    for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
      for (const ext of exts) candidates.push(path.join(dir, 'omp' + ext.toLowerCase()));
    }
    const userProfile = env.USERPROFILE || home;
    candidates.push(path.join(userProfile, '.bun', 'bin', 'omp.exe'));
    candidates.push(path.join(userProfile, '.bun', 'bin', 'omp.cmd'));
  } else {
    for (const dir of (env.PATH || '').split(path.delimiter).filter(Boolean)) {
      candidates.push(path.join(dir, 'omp'));
    }
    candidates.push(path.join(home, '.bun', 'bin', 'omp'));
    if (process.platform === 'darwin') {
      candidates.push('/opt/homebrew/bin/omp');
      candidates.push('/usr/local/bin/omp');
    }
  }

  for (const c of candidates) {
    if (isExecutableFile(c)) return c;
  }
  return null;
}

/** omp print 모드 출력에서 'Working...' 상태 줄을 제거한다. */
function stripWorkingLines(out) {
  return out
    .split(/\r?\n/)
    .filter((ln) => ln.trim() !== 'Working...')
    .join('\n')
    .trim();
}

/** server.py의 call_persona와 동일한 인자 구성. */
function buildArgs(persona) {
  const args = [
    '-p',
    '--model', persona.model,
    '--thinking', persona.thinking || 'low',
    '--no-session',
    '--system-prompt', persona.system,
  ];
  if (persona.tools) {
    args.push('--tools', persona.tools, '--auto-approve');
  } else {
    args.push('--no-tools');
  }
  return args;
}

/**
 * 페르소나 1회 호출. 프롬프트는 stdin으로 전달한다.
 * @param {object} opts
 * @param {string} opts.ompPath  findOmp() 결과
 * @param {object} opts.persona  personas.json 항목
 * @param {string} opts.prompt   buildPrompt() 결과
 * @param {string} opts.workDir  도구 사용 페르소나의 작업 폴더 (userData/workspace)
 * @param {string} opts.baseDir  채팅 전용 페르소나의 cwd (userData)
 * @returns {Promise<string>} 정리된 응답 텍스트
 */
function callOmpPersona({ ompPath, persona, prompt, workDir, baseDir }) {
  return new Promise((resolve, reject) => {
    const cwd = persona.tools ? workDir : baseDir;
    fs.mkdirSync(cwd, { recursive: true });

    // Windows에서 .cmd/.bat는 shell 없이 spawn할 수 없다 (Node 보안 패치 이후 EINVAL).
    // omp.exe가 있으면 그쪽이 우선 탐지되므로, .cmd 경로는 폴백이다.
    const needsShell = process.platform === 'win32' && /\.(cmd|bat)$/i.test(ompPath);
    const proc = spawn(ompPath, buildArgs(persona), {
      cwd,
      shell: needsShell,
      windowsHide: true,
      env: process.env,
    });

    const timeoutSec = persona.timeout || DEFAULT_TIMEOUT_SEC;
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      proc.kill('SIGKILL');
      reject(new Error(`시간 초과 (${timeoutSec}초)`));
    }, timeoutSec * 1000);

    proc.stdout.setEncoding('utf8');
    proc.stderr.setEncoding('utf8');
    proc.stdout.on('data', (d) => { stdout += d; });
    proc.stderr.on('data', (d) => { stderr += d; });

    proc.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`omp 실행 실패: ${err.message}`));
    });

    proc.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const out = stripWorkingLines(stdout);
      if (code !== 0 || !out) {
        const errLines = stderr.trim().split(/\r?\n/).filter(Boolean);
        reject(new Error(errLines.length ? errLines[errLines.length - 1] : `exit ${code}`));
        return;
      }
      resolve(out);
    });

    // 프롬프트는 인자가 아니라 stdin으로 줘야 한다 (인자로 주면 stdin 대기로 멈춤)
    proc.stdin.on('error', () => {}); // 프로세스가 먼저 죽은 경우 EPIPE 무시
    proc.stdin.end(prompt, 'utf8');
  });
}

const OMP_NOT_FOUND_MESSAGE =
  'omp를 찾을 수 없습니다. 이 앱은 사용자 PC에 설치된 omp(Oh My Pi) CLI로 ' +
  '페르소나를 호출합니다. ① Bun으로 omp 설치: bun install -g @oh-my-pi/pi-coding-agent ' +
  '② omp를 한 번 실행해 Anthropic·Codex 계정 로그인 ③ 앱 재시작. ' +
  '앱이 자동으로 설치하지는 않습니다.';

module.exports = { findOmp, callOmpPersona, buildArgs, stripWorkingLines, OMP_NOT_FOUND_MESSAGE };
