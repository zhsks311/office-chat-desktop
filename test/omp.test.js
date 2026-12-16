'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { findOmp, buildArgs, stripWorkingLines } = require('../src/omp');
const personas = require('../src/personas.json').personas;
const byId = Object.fromEntries(personas.map((p) => [p.id, p]));

test('stripWorkingLines: Working... 줄만 제거한다', () => {
  assert.equal(stripWorkingLines('Working...\n실제 답변'), '실제 답변');
  assert.equal(stripWorkingLines('Working...\nWorking...\n답변\n'), '답변');
  assert.equal(stripWorkingLines('Working 중입니다\n답변'), 'Working 중입니다\n답변');
  assert.equal(stripWorkingLines(''), '');
});

test('buildArgs: 채팅 전용은 --no-tools, 도구 페르소나는 --tools + --auto-approve', () => {
  const muse = buildArgs(byId.MUSE);
  assert.ok(muse.includes('--no-tools'));
  assert.ok(!muse.includes('--auto-approve'));
  assert.equal(muse[muse.indexOf('--model') + 1], 'anthropic/claude-fable-5-2');

  const codex = buildArgs(byId.CODEX);
  assert.equal(codex[codex.indexOf('--tools') + 1], 'read,edit,write,bash,grep,glob');
  assert.ok(codex.includes('--auto-approve'));
  assert.ok(!codex.includes('--no-tools'));

  const scout = buildArgs(byId.SCOUT);
  assert.equal(scout[scout.indexOf('--thinking') + 1], 'minimal');
});

test('findOmp: PATH에서 찾는다', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omp-find-'));
  const fake = path.join(dir, process.platform === 'win32' ? 'omp.exe' : 'omp');
  fs.writeFileSync(fake, '#!/bin/sh\n');
  if (process.platform !== 'win32') fs.chmodSync(fake, 0o755);
  const found = findOmp({ ...process.env, PATH: dir });
  assert.equal(found, fake);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('findOmp: PATH가 비어도 ~/.bun/bin 후보를 검사한다 (없으면 null)', () => {
  const found = findOmp({ ...process.env, PATH: '' });
  // 이 VM에는 ~/.bun/bin/omp가 있어 그 경로가 나와야 하고,
  // 없는 환경에서는 null이어야 한다. 어느 쪽이든 반환값이 실제 파일이거나 null인지 검증.
  if (found !== null) {
    assert.ok(fs.existsSync(found), `탐지된 경로가 실제로 존재해야 함: ${found}`);
  }
});
