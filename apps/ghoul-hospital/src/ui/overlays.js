// 浮层：工单板、评价、失败卡片、提示条、短提示、悬停提示与加载错误。
import { MONSTERS } from '../config.js';
import { clear, html } from './dom.js';
import { describeClause, monsterName } from '../logic/text.js';
import { hintLines } from './hints.js';

export function createOverlays({ stageEl, onAccept, onBack }) {
  const modal = stageEl.querySelector('#modal');
  const hint = stageEl.querySelector('#hint');
  const toast = stageEl.querySelector('#toast');
  const tooltip = stageEl.querySelector('#tooltip');
  let modalKey = '';
  let hintKey = '';
  let toastTimer = 0;

  function showModal(card) {
    clear(modal);
    modal.appendChild(card);
    modal.classList.add('is-on');
  }
  function hideModal() {
    modal.classList.remove('is-on');
    clear(modal);
  }

  function boardCard(s) {
    const card = html('div', { class: 'card' });
    html('h1', { text: 'Job Board' }, card);
    html('p', { text: 'Pick a job from the board.' }, card);
    const row = html('div', { class: 'board' }, card);
    for (const job of s.boardJobs) {
      const el = html('div', { class: 'job' }, row);
      html('h3', { text: job.patientName }, el);
      const badge = html('span', { class: 'monster', text: monsterName(job.monsterType) }, el);
      badge.style.background = MONSTERS[job.monsterType].glow;
      badge.style.textShadow = '0 1px 2px rgba(0,0,0,.6)';
      html('p', { class: 'request', text: `"${job.request}"` }, el);
      const ul = html('ul', {}, el);
      for (const c of job.clauses) html('li', { text: describeClause(c, s.names) }, ul);
      html('div', { class: 'reward', text: `Reward: ${job.reward} coins` }, el);
      const btn = html('button', { class: 'btn btn-go', type: 'button', text: 'Accept' }, el);
      btn.addEventListener('click', () => onAccept(job.id));
    }
    return card;
  }

  function evaluationCard(s) {
    const ev = s.evaluation;
    const job = s.currentJob;
    const card = html('div', { class: 'card' });
    html('h2', { text: job.patientName }, card);
    html('div', { class: 'stars', text: '\u2605'.repeat(ev.stars) + '\u2606'.repeat(5 - ev.stars) }, card);
    html('p', { class: 'review', text: ev.review }, card);
    const ul = html('ul', { class: 'clauses' }, card);
    job.clauses.forEach((c, i) => {
      const li = html('li', {}, ul);
      html('span', { class: ev.clauseResults[i] ? 'pass' : 'fail', text: ev.clauseResults[i] ? 'Pass' : 'Fail' }, li);
      li.appendChild(document.createTextNode(` \u2014 ${describeClause(c, s.names)}`));
    });
    html('p', { text: `Accuracy: ${Math.round(ev.accuracy * 100)}%` }, card);
    html('p', { text: `Payout: ${s.payout} coins` }, card);
    html('p', { text: `Tip: ${s.tip} coins` }, card);
    if (s.tip > 0) html('p', { class: 'tip-note', text: 'Exceeded expectations!' }, card);
    const btn = html('button', { class: 'btn btn-go', type: 'button', text: 'Back to Job Board' }, card);
    btn.addEventListener('click', onBack);
    return card;
  }

  function failCard(s) {
    const card = html('div', { class: 'card' });
    html('h2', { text: `${s.currentJob.patientName} faded away...` }, card);
    html('p', { text: `Job failed. Penalty: -${s.penalty} coins` }, card);
    const btn = html('button', { class: 'btn btn-go', type: 'button', text: 'Back to Job Board' }, card);
    btn.addEventListener('click', onBack);
    return card;
  }

  function sync(s, view) {
    let key = '';
    let build = null;
    if (s.phase === 'board') { key = `board:${s.boardIndex}`; build = boardCard; }
    else if (s.phase === 'evaluation' && s.evaluation) { key = `eval:${s.runId}`; build = evaluationCard; }
    else if (s.phase === 'fading' && s.fadeDone) { key = `fail:${s.runId}`; build = failCard; }
    if (key !== modalKey) {
      modalKey = key;
      if (build) showModal(build(s)); else hideModal();
    }

    const lines = hintLines(s, view);
    const hk = lines.join('|');
    if (hk !== hintKey) {
      hintKey = hk;
      clear(hint);
      for (const line of lines) html('div', { text: line }, hint);
    }
  }

  function showToast(text) {
    toast.textContent = text;
    toast.classList.add('is-on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('is-on'), 1800);
  }

  function showTooltip(text, x, y) {
    if (!text) { tooltip.classList.remove('is-on'); return; }
    tooltip.textContent = text;
    tooltip.style.left = `${x + 16}px`;
    tooltip.style.top = `${y + 18}px`;
    tooltip.classList.add('is-on');
  }

  return { sync, showToast, showTooltip };
}

/** 加载失败时的错误卡片，详情只写 console.error。 */
export function showLoadError(stageEl, err) {
  console.error(err);
  const modal = stageEl.querySelector('#modal');
  clear(modal);
  const card = html('div', { class: 'card' }, modal);
  html('h2', { text: 'Failed to load hospital supplies. Please reload.' }, card);
  modal.classList.add('is-on');
}
