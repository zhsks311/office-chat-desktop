'use strict';
/**
 * 오피스 채팅 오케스트레이션 — 기존 server.py 로직의 Node 포팅.
 *
 * 사용자가 메시지를 올리면 @멘션된 페르소나가 답하고, 멘션이 없으면 COO(MUSE)가
 * 먼저 받아 작업을 배정한다. 페르소나의 답글 속 @멘션이 다음 담당을 깨운다.
 * 안건(스레드)당 페르소나 응답은 최대 8회, 예산이 소진됐는데 마무리가 없으면
 * COO 최종 요약을 한 번 강제한다.
 *
 * Electron에 의존하지 않는 순수 모듈이라 헤드리스 단위 테스트가 가능하다.
 * 실제 모델 호출은 callPersona 콜백으로 주입받는다 (omp.js 참고).
 */
const fs = require('fs');
const path = require('path');

const MAX_TURNS_PER_THREAD = 8;
const HISTORY_LIMIT = 24;

class Orchestrator {
  /**
   * @param {object} opts
   * @param {Array}  opts.personas    personas.json의 personas 배열
   * @param {string} opts.statePath   state.json 저장 경로 (userData 아래)
   * @param {Function} opts.callPersona (persona, prompt) => Promise<string>
   * @param {Function} [opts.onChange] 상태가 바뀔 때 호출 (렌더러 푸시용)
   * @param {number} [opts.maxTurns]  안건당 최대 응답 수 (기본 8)
   * @param {number} [opts.historyLimit] 프롬프트에 넣을 최근 메시지 수 (기본 24)
   */
  constructor({ personas, statePath, callPersona, onChange, maxTurns, historyLimit }) {
    this.personas = personas;
    this.personaById = Object.fromEntries(personas.map((p) => [p.id, p]));
    this.mentionRe = new RegExp('@(' + personas.map((p) => p.id).join('|') + ')\\b', 'g');
    this.statePath = statePath;
    this.callPersona = callPersona;
    this.onChange = onChange || (() => {});
    this.maxTurns = maxTurns ?? MAX_TURNS_PER_THREAD;
    this.historyLimit = historyLimit ?? HISTORY_LIMIT;

    this.state = { messages: [], next_id: 1 };
    if (statePath && fs.existsSync(statePath)) {
      try {
        const loaded = JSON.parse(fs.readFileSync(statePath, 'utf8'));
        if (Array.isArray(loaded.messages) && Number.isInteger(loaded.next_id)) {
          this.state = loaded;
        }
      } catch {
        // 깨진 상태 파일은 무시하고 빈 상태로 시작한다 (server.py와 동일)
      }
    }

    this.queue = []; // [{ personaId, threadId }]
    this.pending = []; // 대기 중/응답 중인 페르소나 id
    this.threadTurns = new Map();
    this.wrappedThreads = new Set();
    this.processing = false;
    this.idleWaiters = [];
  }

  saveState() {
    if (!this.statePath) return;
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    fs.writeFileSync(this.statePath, JSON.stringify(this.state, null, 1), 'utf8');
  }

  addMessage(author, text) {
    const now = new Date();
    const ts =
      String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
    const msg = { id: this.state.next_id, author, text, ts };
    this.state.next_id += 1;
    this.state.messages.push(msg);
    this.saveState();
    this.onChange();
    return msg;
  }

  enqueue(personaId, threadId, force = false) {
    if (this.pending.includes(personaId)) return; // 이미 대기 중이면 중복 호출 방지
    if (!force && (this.threadTurns.get(threadId) || 0) >= this.maxTurns) return;
    this.threadTurns.set(threadId, (this.threadTurns.get(threadId) || 0) + 1);
    this.pending.push(personaId);
    this.queue.push({ personaId, threadId });
    this.onChange();
    this.processQueue();
  }

  /** 메시지 속 @멘션을 찾아 해당 페르소나를 깨운다. 멘션된 id 배열을 반환. */
  route(text, threadId, exclude = null) {
    const mentioned = [];
    for (const match of text.matchAll(this.mentionRe)) {
      const pid = match[1];
      if (pid !== exclude && !mentioned.includes(pid)) mentioned.push(pid);
    }
    for (const pid of mentioned) this.enqueue(pid, threadId);
    return mentioned;
  }

  buildPrompt(persona) {
    const recent = this.state.messages.slice(-this.historyLimit);
    const history = recent
      .map((m) => `[${m.author === 'USER' ? '사용자' : m.author}] ${m.text}`)
      .join('\n');
    return (
      '아래는 오피스 채팅방의 최근 기록이다.\n\n' +
      history +
      '\n\n' +
      `이제 네 차례다. ${persona.name}(${persona.role})로서 답해라. ` +
      '규칙: 한 번에 메시지 하나만, 600자 이내. 역할 설명 같은 메타 발언 없이 결과만 올려라. ' +
      '다른 담당의 작업이 꼭 필요할 때만 @CODEX, @AUDIT, @SCOUT 중 필요한 사람을 멘션해라. ' +
      (persona.id === 'MUSE'
        ? '보고가 모였으면 최종 결론을 내리고 마지막 줄에 [완료]라고 적어라. ' +
          '추가 작업이 필요하면 담당을 멘션해 배정해라.'
        : '네 작업이 끝나면 마지막에 @MUSE를 멘션해 COO에게 보고해라.') +
      ' 네 이름으로 시작하는 머리말은 붙이지 마라.'
    );
  }

  async processQueue() {
    if (this.processing) return;
    this.processing = true;
    try {
      while (this.queue.length > 0) {
        const { personaId, threadId } = this.queue.shift();
        const persona = this.personaById[personaId];
        let reply;
        try {
          // 프롬프트는 실행 시점에 만든다 (server.py와 동일 — 최신 기록 반영)
          reply = await this.callPersona(persona, this.buildPrompt(persona));
        } catch (e) {
          reply = `(응답 실패: ${e && e.message ? e.message : e})`;
        }
        this.addMessage(personaId, reply);
        const idx = this.pending.indexOf(personaId);
        if (idx >= 0) this.pending.splice(idx, 1);
        this.onChange();
        if (!reply.includes('[완료]')) {
          this.route(reply, threadId, personaId);
          // 예산이 소진됐는데 마무리가 없으면 COO 최종 요약을 한 번 강제한다
          const exhausted =
            (this.threadTurns.get(threadId) || 0) >= this.maxTurns &&
            this.pending.length === 0 &&
            !this.wrappedThreads.has(threadId);
          if (exhausted) {
            this.wrappedThreads.add(threadId);
            if (personaId !== 'MUSE') this.enqueue('MUSE', threadId, true);
          }
        }
      }
    } finally {
      this.processing = false;
      const waiters = this.idleWaiters.splice(0);
      for (const resolve of waiters) resolve();
    }
  }

  /** 사용자 메시지 접수. 멘션이 없으면 COO(MUSE)가 먼저 받는다. */
  sendUserMessage(text) {
    const trimmed = (text || '').trim();
    if (!trimmed) return null;
    const msg = this.addMessage('USER', trimmed);
    const mentioned = this.route(trimmed, msg.id);
    if (mentioned.length === 0) this.enqueue('MUSE', msg.id);
    return msg;
  }

  reset() {
    this.state.messages = [];
    this.saveState();
    this.onChange();
  }

  /** 렌더러에 보낼 공개 상태 (server.py의 /api/state와 같은 모양). */
  getPublicState() {
    return {
      personas: this.personas.map((p) => ({
        id: p.id,
        name: p.name,
        role: p.role,
        model: p.model,
        color: p.color,
      })),
      messages: this.state.messages,
      pending: [...this.pending],
    };
  }

  /** 큐가 비고 처리 중이 아닐 때 resolve (테스트용). */
  whenIdle() {
    if (!this.processing && this.queue.length === 0) return Promise.resolve();
    return new Promise((resolve) => this.idleWaiters.push(resolve));
  }
}

module.exports = { Orchestrator, MAX_TURNS_PER_THREAD, HISTORY_LIMIT };
