'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Orchestrator } = require('../src/orchestrator');
const personas = require('../src/personas.json').personas;

function makeOrchestrator(replies, opts = {}) {
  const calls = [];
  const orch = new Orchestrator({
    personas,
    statePath: opts.statePath || null,
    maxTurns: opts.maxTurns,
    historyLimit: opts.historyLimit,
    callPersona: async (persona, prompt) => {
      calls.push({ id: persona.id, prompt });
      const r = typeof replies === 'function' ? replies(persona.id, calls.length) : replies[persona.id];
      if (r instanceof Error) throw r;
      return r ?? '알겠습니다. @MUSE';
    },
  });
  return { orch, calls };
}

test('멘션 없으면 COO(MUSE)가 먼저 받고, 배정→보고→[완료]로 닫힌다', async () => {
  let museCalls = 0;
  const { orch, calls } = makeOrchestrator((id) => {
    if (id === 'MUSE') return ++museCalls === 1 ? '@SCOUT 조사해줘' : '최종 결론입니다.\n[완료]';
    if (id === 'SCOUT') return '조사 결과입니다. @MUSE';
    return '네. @MUSE';
  });
  orch.sendUserMessage('신제품 이름 후보 뽑아줘');
  await orch.whenIdle();
  assert.deepEqual(calls.map((c) => c.id), ['MUSE', 'SCOUT', 'MUSE']);
  const msgs = orch.getPublicState().messages;
  assert.equal(msgs[0].author, 'USER');
  assert.ok(msgs[msgs.length - 1].text.includes('[완료]'));
  assert.deepEqual(orch.getPublicState().pending, []);
});

test('@멘션하면 해당 페르소나만 바로 답한다', async () => {
  const { orch, calls } = makeOrchestrator({
    CODEX: '파일 만들었습니다. @MUSE',
    MUSE: '확인했습니다.\n[완료]',
  });
  orch.sendUserMessage('@CODEX dice.py 만들어줘');
  await orch.whenIdle();
  assert.deepEqual(calls.map((c) => c.id), ['CODEX', 'MUSE']);
});

test('자기 자신 멘션은 무시된다 (무한 루프 방지)', async () => {
  const { orch, calls } = makeOrchestrator({
    CODEX: '작업 중입니다. @CODEX @MUSE',
    MUSE: '종료합니다.\n[완료]',
  });
  orch.sendUserMessage('@CODEX 해줘');
  await orch.whenIdle();
  assert.deepEqual(calls.map((c) => c.id), ['CODEX', 'MUSE']);
});

test('안건당 응답 최대 8회 + 마무리 강제 1회로 반드시 종료된다', async () => {
  // 아무도 [완료]를 안 쓰고 서로 멘션만 하는 최악의 경우
  const { orch, calls } = makeOrchestrator((id) => {
    if (id === 'CODEX') return '계속합니다. @AUDIT';
    if (id === 'AUDIT') return '계속합니다. @CODEX';
    return '요약합니다.'; // MUSE 강제 마무리 (역시 [완료] 없음)
  });
  orch.sendUserMessage('@CODEX 시작해줘');
  await orch.whenIdle();
  // 8회 예산 소진 후 MUSE 강제 1회 = 총 9회, 그 이상 늘지 않는다
  assert.equal(calls.length, 9);
  assert.equal(calls[calls.length - 1].id, 'MUSE');
});

test('응답 중인 페르소나는 중복 호출되지 않는다 (pending dedupe)', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const calls = [];
  const orch = new Orchestrator({
    personas,
    statePath: null,
    callPersona: async (persona) => {
      calls.push(persona.id);
      if (persona.id === 'CODEX') await gate;
      return persona.id === 'MUSE' ? '끝.\n[완료]' : '완료했습니다. @MUSE';
    },
  });
  orch.sendUserMessage('@CODEX 첫 번째');
  orch.sendUserMessage('@CODEX 두 번째'); // CODEX가 아직 응답 중 → 중복 방지
  release();
  await orch.whenIdle();
  assert.equal(calls.filter((id) => id === 'CODEX').length, 1);
});

test('호출 실패는 (응답 실패: ...) 메시지로 남고 흐름이 멈추지 않는다', async () => {
  const { orch } = makeOrchestrator({
    SCOUT: new Error('omp 실행 실패: 테스트 오류'),
  });
  orch.sendUserMessage('@SCOUT 조사해줘');
  await orch.whenIdle();
  const msgs = orch.getPublicState().messages;
  assert.equal(msgs[1].author, 'SCOUT');
  assert.ok(msgs[1].text.startsWith('(응답 실패: omp 실행 실패: 테스트 오류)'));
});

test('buildPrompt: 최근 기록 제한과 역할 지시가 들어간다', async () => {
  const { orch, calls } = makeOrchestrator({ MUSE: '네.\n[완료]' }, { historyLimit: 3 });
  for (let i = 1; i <= 5; i++) orch.addMessage('USER', `메시지${i}`);
  orch.sendUserMessage('마지막 안건');
  await orch.whenIdle();
  const prompt = calls[0].prompt;
  assert.ok(!prompt.includes('메시지1'));
  assert.ok(prompt.includes('마지막 안건'));
  assert.ok(prompt.includes('[완료]')); // MUSE용 마무리 지시
  assert.ok(prompt.includes('600자 이내'));
});

test('상태가 파일에 저장되고 다시 불러와진다', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'office-chat-test-'));
  const statePath = path.join(dir, 'state.json');
  const { orch } = makeOrchestrator({ MUSE: '네.\n[완료]' }, { statePath });
  orch.sendUserMessage('저장 테스트');
  await orch.whenIdle();

  const { orch: orch2 } = makeOrchestrator({}, { statePath });
  const msgs = orch2.getPublicState().messages;
  assert.equal(msgs.length, 2);
  assert.equal(msgs[0].text, '저장 테스트');
  // next_id가 이어져서 id 충돌이 없다
  const m = orch2.addMessage('USER', '이어서');
  assert.equal(m.id, 3);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('reset은 메시지를 비운다', async () => {
  const { orch } = makeOrchestrator({ MUSE: '네.\n[완료]' });
  orch.sendUserMessage('안건');
  await orch.whenIdle();
  orch.reset();
  assert.equal(orch.getPublicState().messages.length, 0);
});
