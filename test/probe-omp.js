'use strict';
/**
 * omp 실호출 프로브 1회 — stdin 프롬프트 전달 방식 검증용.
 * 오케스트레이터 전체 경로(멘션 라우팅 → omp spawn → stdin → 응답 정리)를 탄다.
 * 구독 한도를 소량 사용하므로 단위 테스트(npm test)에는 포함하지 않는다.
 * 실행: npm run probe
 */
const os = require('os');
const path = require('path');
const { Orchestrator } = require('../src/orchestrator');
const { findOmp, callOmpPersona } = require('../src/omp');
const personas = require('../src/personas.json').personas;

async function main() {
  const ompPath = findOmp();
  console.log('omp 탐지:', ompPath || '(못 찾음)');
  if (!ompPath) process.exit(1);

  const orch = new Orchestrator({
    personas,
    statePath: null, // 프로브는 상태를 저장하지 않는다
    callPersona: (persona, prompt) =>
      callOmpPersona({
        ompPath,
        persona,
        prompt,
        workDir: path.join(os.tmpdir(), 'office-chat-probe-workspace'),
        baseDir: os.tmpdir(),
      }),
  });

  const started = Date.now();
  orch.sendUserMessage('@MUSE 연결 테스트야. 다른 말 없이 OK라고만 답하고 마지막 줄에 [완료]를 붙여줘.');
  await orch.whenIdle();
  const elapsed = ((Date.now() - started) / 1000).toFixed(1);

  const msgs = orch.getPublicState().messages;
  for (const m of msgs) console.log(`[${m.author}] ${m.text}`);
  const reply = msgs.find((m) => m.author === 'MUSE');
  const ok = reply && !reply.text.startsWith('(응답 실패') && !reply.text.includes('Working...');
  console.log(`\n소요 ${elapsed}초, 프로브 ${ok ? '성공' : '실패'}`);
  process.exit(ok ? 0 : 1);
}

main().catch((e) => {
  console.error('프로브 오류:', e);
  process.exit(1);
});
