'use strict';

(() => {
  const { RoomEngine, MIN_PLAYERS, MAX_PLAYERS, computeAutoBullets, generateRoomCode } =
    window.BendanEngine;
  const { PeerHostTransport, PeerGuestTransport, SandboxHostTransport, SandboxGuestTransport } =
    window.BendanTransport;

  const SINGLE_NAMES_KEY = 'bendan_single_roster_v1';
  const NOTE_CYCLE = ['', 'boss', 'killer', 'good'];
  const NOTE_LABELS = { '': '记笔记', boss: '疑:老板', killer: '疑:杀手', good: '像平民' };
  const ROLE_INFO = {
    boss: { label: '老板', en: 'BOSS', badgeClass: 'badge-boss' },
    killer: { label: '杀手', en: 'KILLER', badgeClass: 'badge-killer' },
    civilian: { label: '平民', en: 'CIVILIAN', badgeClass: 'badge-civilian' },
  };
  const SAMPLE_PLAYERS = ['阿强', '小美', '老王', '大壮', '小敏', '阿杰'];

  const urlParams = new URLSearchParams(window.location.search);
  const sandboxMode = urlParams.get('sandbox'); // 'host' | 'guest' | null

  const $ = (id) => document.getElementById(id);

  const app = {
    playMode: 'single', // 'single' | 'p2p' | 'sandbox'
    singleNames: [],
    singleSettings: {
      bulletsMode: 'auto',
      customBullets: 2,
      killerCanVote: true,
      customGesture: '',
    },
    singleEngine: null,
    singlePassIndex: 0,
    singlePassDone: false,
    singlePeekPlayerId: null,
    singleVoteStyle: 'direct', // 'direct' | 'pass'
    singlePassVoteIndex: 0,
    singlePassVoteChoice: null,

    transport: null,
    state: null,
    p2pStatus: 'P2P 就绪',
    dossierRevealed: false,
    personalNotes: {},
    selectedVote: null,
    selectedShootTarget: null,
    shootActorId: null,
    timerInterval: null,
    lastPhaseKey: '',
    lastRenderedQrUrl: '',
  };

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function avatarInitial(name) {
    const clean = String(name || '?').trim();
    return clean ? Array.from(clean)[0] : '?';
  }

  let toastTimer = null;
  function showToast(msg, isError = false) {
    const el = $('toast');
    el.textContent = msg;
    el.className = `toast show${isError ? ' error' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
  }

  function setScreen(screenId) {
    const all = [
      'screen-home',
      'screen-lobby',
      'screen-pass-deal',
      'screen-single-playing',
      'screen-playing',
      'screen-meeting',
      'screen-vote-result',
      'screen-gameover',
    ];
    for (const id of all) {
      $(id).classList.toggle('active', id === screenId);
    }
    const inGame = screenId !== 'screen-home';
    $('room-topbar').classList.toggle('hidden', !inGame);
    if (inGame) {
      if (app.playMode === 'single') {
        $('topbar-badge').textContent = '单机传阅';
      } else if (app.state && app.state.code) {
        $('topbar-badge').textContent = app.state.code;
      }
    }
  }

  function buildDossierHtml(view, onShootClick) {
    const secrets = view.secrets;
    if (!secrets) return '';

    if (!view.me.alive) {
      return `
        <div class="secret-block">
          <div class="secret-kicker">观战提示</div>
          <div style="font-size:14px; color: var(--paper-ink);">
            你已在本局中出局，请保持沉默不要剧透，静待揭晓真相。
          </div>
        </div>
      `;
    }

    if (secrets.role === 'boss') {
      const target = secrets.currentTarget;
      const killerKnownHtml =
        view.killerRevealed && view.revealedKiller
          ? `<div class="secret-block">
               <div class="secret-kicker">搭档情报（已公开）</div>
               <div style="font-size:15px; font-weight:700; color:#9f2317;">
                 你的杀手是「${escapeHtml(view.revealedKiller.name)}」，快想办法把新目标暗示给 TA！
               </div>
             </div>`
          : '';
      return `
        <div class="target-box">
          <div class="secret-kicker" style="color:#9f2317;">本轮唯一击杀目标</div>
          <div class="target-name-row">
            <div class="avatar" style="background:${target ? target.avatarColor : '#9f2317'}">${escapeHtml(
        avatarInitial(target ? target.name : '?')
      )}</div>
            <div class="target-name">${escapeHtml(target ? target.name : '暂无')}</div>
          </div>
          <div class="secret-gesture-hint" style="color:#7d332a; margin-top:6px;">
            只有你知道目标是谁！悄悄暗示杀手干掉此人，切忌暴露自己。
          </div>
        </div>
        <div class="secret-block">
          <div class="secret-kicker">接头特殊动作（仅你与杀手可见）</div>
          <div class="secret-gesture-title">${escapeHtml(secrets.gesture.title)}</div>
          <div class="secret-gesture-hint">${escapeHtml(secrets.gesture.hint)}</div>
        </div>
        ${killerKnownHtml}
      `;
    }

    if (secrets.role === 'killer') {
      const pips = [];
      for (let i = 0; i < secrets.initialBullets; i++) {
        pips.push(`<span class="bullet-pip ${i >= secrets.bulletsLeft ? 'spent' : ''}"></span>`);
      }
      const missHtml =
        secrets.lastFeedback && secrets.lastFeedback.type === 'miss'
          ? `<div class="miss-note">
               未命中！「${escapeHtml(secrets.lastFeedback.targetName)}」不是老板的目标，已消耗 1 发子弹，请继续观察老板的暗示。
             </div>`
          : '';
      const shootBtnHtml = onShootClick
        ? `<button class="btn btn-primary btn-full js-open-shoot" type="button" ${
            secrets.bulletsLeft <= 0 ? 'disabled' : ''
          }>执行暗杀（选择目标开枪）</button>`
        : '';
      return `
        <div class="secret-block">
          <div class="secret-kicker">接头特殊动作（找出谁是你的老板）</div>
          <div class="secret-gesture-title">${escapeHtml(secrets.gesture.title)}</div>
          <div class="secret-gesture-hint">${escapeHtml(secrets.gesture.hint)}</div>
        </div>
        <div class="secret-block">
          <div class="secret-kicker">剩余弹药（耗尽或误杀老板立刻判负）</div>
          <div class="bullet-chamber">
            <div class="bullets-icons">${pips.join('')}</div>
            <div class="bullet-count-text">${secrets.bulletsLeft} / ${secrets.initialBullets} 发</div>
          </div>
        </div>
        ${missHtml}
        ${shootBtnHtml}
      `;
    }

    return `
      <div class="secret-block">
        <div class="secret-kicker">你的任务</div>
        <div style="font-size:15px; font-weight:700; color: var(--paper-ink); margin-bottom:6px;">
          揪出幕后老板，保卫自己与同伴！
        </div>
        <div class="secret-gesture-hint">
          你不知道老板与杀手的接头动作。请留心桌上谁在做反复的古怪小动作、谁在眼神暗示别人——当杀手得手暴露后，投票把真正的老板送出局！
        </div>
      </div>
    `;
  }

  // ==================== SINGLE-PHONE SETUP ====================
  function loadSavedSingleNames() {
    try {
      const raw = localStorage.getItem(SINGLE_NAMES_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      if (Array.isArray(parsed) && parsed.length > 0) {
        app.singleNames = parsed.slice(0, MAX_PLAYERS);
        return;
      }
    } catch (_) {}
    app.singleNames = [...SAMPLE_PLAYERS];
  }

  function saveSingleNames() {
    try {
      localStorage.setItem(SINGLE_NAMES_KEY, JSON.stringify(app.singleNames));
    } catch (_) {}
  }

  function renderSingleSetup() {
    const n = app.singleNames.length;
    const civs = Math.max(0, n - 2);
    const autoB = computeAutoBullets(n);
    const activeB =
      app.singleSettings.bulletsMode === 'custom'
        ? app.singleSettings.customBullets
        : autoB;

    $('single-player-count').textContent = `${n} 人`;
    $('single-chips').innerHTML =
      n === 0
        ? '<span class="muted">还没有添加玩家，点击右上角可快速填入 6 人示例。</span>'
        : app.singleNames
            .map(
              (name, idx) => `
          <span class="player-chip">
            <span>${escapeHtml(name)}</span>
            <button class="chip-remove" data-remove-idx="${idx}" type="button" aria-label="移除 ${escapeHtml(name)}">×</button>
          </span>
        `
            )
            .join('');

    const isCustom = app.singleSettings.bulletsMode === 'custom';
    $('single-bullets-mode').value = app.singleSettings.bulletsMode;
    $('single-bullets-stepper').classList.toggle('hidden', !isCustom);
    $('single-bullets-val').textContent = String(app.singleSettings.customBullets);
    $('single-bullets-desc').textContent = isCustom
      ? `手动设定为 ${app.singleSettings.customBullets} 发子弹`
      : `自动：平民(${civs}) - 2 = ${autoB} 发（最少 1 发）`;

    const canStart = n >= MIN_PLAYERS;
    $('btn-single-start').disabled = !canStart;
    if (!canStart) {
      $('single-start-hint').textContent = `还差 ${MIN_PLAYERS - n} 名玩家（最少 5 人，建议 6~12 人）`;
    } else if (n === 5) {
      $('single-start-hint').textContent = '5 人极速局：1 老板 · 1 杀手 · 3 平民 · 1 发子弹';
    } else {
      $('single-start-hint').textContent = `1 老板 · 1 杀手 · ${civs} 平民 · ${activeB} 发子弹，完全离线可玩`;
    }
  }

  function startSingleGame() {
    if (app.singleNames.length < MIN_PLAYERS) {
      return showToast(`至少需要 ${MIN_PLAYERS} 名玩家`, true);
    }
    const eng = new RoomEngine('LOCAL', app.singleNames[0], { mode: 'single' });
    eng.setPlayersList(app.singleNames);
    eng.updateSettings(eng.getHostId(), {
      bulletsMode: app.singleSettings.bulletsMode,
      customBullets: app.singleSettings.customBullets,
      customGesture: $('single-custom-gesture').value.trim(),
    });
    eng.startGame(eng.getHostId());

    app.playMode = 'single';
    app.singleEngine = eng;
    app.singlePassIndex = 0;
    app.singlePassDone = false;
    app.singleVoteStyle = 'direct';
    app.singlePassVoteIndex = 0;
    app.state = eng.getPlayerView(eng.getHostId());
    renderSingleState();
  }

  function renderSingleState() {
    const eng = app.singleEngine;
    if (!eng) return;
    const hostView = eng.getPlayerView(eng.getHostId());
    app.state = hostView;

    if (hostView.phase === 'playing') {
      if (!app.singlePassDone && hostView.round === 1) {
        setScreen('screen-pass-deal');
        renderSinglePassDeal();
      } else {
        setScreen('screen-single-playing');
        renderSingleTablePlaying(hostView);
      }
    } else if (hostView.phase === 'meeting') {
      setScreen('screen-meeting');
      renderMeeting(hostView);
    } else if (hostView.phase === 'vote_result') {
      setScreen('screen-vote-result');
      renderVoteResult(hostView);
    } else if (hostView.phase === 'gameover') {
      setScreen('screen-gameover');
      renderGameOver(hostView);
    }
  }

  function renderSinglePassDeal() {
    const eng = app.singleEngine;
    const players = eng.room.players;
    const current = players[app.singlePassIndex];
    if (!current) {
      app.singlePassDone = true;
      renderSingleState();
      return;
    }

    $('pass-deal-progress').textContent = `发牌进度 ${app.singlePassIndex + 1} / ${players.length}`;
    $('pass-deal-prompt').textContent = `请把手机交给「${current.name}」`;
    $('pass-deal-sealed').classList.remove('hidden');
    $('pass-deal-open').classList.add('hidden');
  }

  function revealSinglePassCard() {
    const eng = app.singleEngine;
    const players = eng.room.players;
    const current = players[app.singlePassIndex];
    if (!current) return;

    const view = eng.getPlayerView(current.id);
    const info = ROLE_INFO[view.secrets.role] || ROLE_INFO.civilian;
    $('pass-role-stamp').className = `role-stamp ${view.secrets.role}`;
    $('pass-role-stamp').textContent = `${info.en} · 绝密`;
    $('pass-role-heading').textContent = `你的身份：${info.label}`;
    $('pass-player-badge').textContent = current.name;
    $('pass-dossier-body').innerHTML = buildDossierHtml(view, false);

    const isLast = app.singlePassIndex >= players.length - 1;
    $('btn-pass-next').textContent = isLast
      ? '我记住了 · 开始潜伏暗杀！'
      : '我记住了 · 合上交给下一位';

    $('pass-deal-sealed').classList.add('hidden');
    $('pass-deal-open').classList.remove('hidden');
  }

  function renderSingleTablePlaying(state) {
    $('sp-round-label').textContent = `第 ${state.round} 轮 · 潜伏`;
    $('sp-civ-count').textContent = `${state.aliveCiviliansCount} 名`;

    const exposedEl = $('sp-exposed-banner');
    if (state.killerRevealed && state.revealedKiller) {
      const lastVictim = state.lastKill ? `「${escapeHtml(state.lastKill.victimName)}」已遇害出局！` : '';
      exposedEl.classList.remove('hidden');
      exposedEl.innerHTML = `<span><strong>公开情报：</strong>${lastVictim}杀手身份已公开为 <strong>${escapeHtml(
        state.revealedKiller.name
      )}</strong>！当前剩余 ${state.aliveCiviliansCount} 名平民，降至 3 名后将开启最终投票。</span>`;
    } else {
      exposedEl.classList.add('hidden');
    }

    const hintEl = $('sp-newround-hint');
    if (state.round > 1) {
      hintEl.classList.remove('hidden');
      hintEl.innerHTML =
        '<span><strong>新目标已生成：</strong>请老板点击下方自己名字查看第 ' +
        state.round +
        ' 轮新目标（建议大家轮流点看一次作掩护）。</span>';
    } else {
      hintEl.classList.add('hidden');
    }

    $('sp-picker-grid').innerHTML = state.players
      .map((p) => {
        const tag = !p.alive
          ? p.eliminatedBy === 'killed'
            ? '已遇害'
            : '已放逐'
          : p.isRevealedKiller
          ? '公开杀手'
          : '点击查看';
        return `
          <button class="picker-tile" data-sp-player="${p.id}" type="button" ${p.alive ? '' : 'disabled'}>
            <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
            <div style="min-width:0;">
              <div class="player-name" style="font-size:14.5px;">${escapeHtml(p.name)}</div>
              <div class="muted" style="font-size:11.5px; color:${
                p.isRevealedKiller ? '#f06d5e' : 'var(--ink-muted)'
              };">${tag}</div>
            </div>
          </button>
        `;
      })
      .join('');
  }

  function openSinglePeekModal(playerId) {
    const eng = app.singleEngine;
    if (!eng) return;
    const p = eng.room.players.find((pl) => pl.id === playerId);
    if (!p || !p.alive) return;

    app.singlePeekPlayerId = playerId;
    $('sp-peek-gate-title').textContent = `请确认你是「${p.name}」`;
    $('sp-peek-gate').classList.remove('hidden');
    $('sp-peek-content').classList.add('hidden');
    $('modal-single-peek').classList.add('open');
  }

  function revealSinglePeekModal() {
    const eng = app.singleEngine;
    if (!eng || !app.singlePeekPlayerId) return;
    const view = eng.getPlayerView(app.singlePeekPlayerId);
    const info = ROLE_INFO[view.secrets.role] || ROLE_INFO.civilian;

    $('sp-peek-stamp').className = `role-stamp ${view.secrets.role}`;
    $('sp-peek-stamp').textContent = `${info.en} · 绝密`;
    $('sp-peek-heading').textContent = `${view.me.name} · ${info.label}`;
    $('sp-peek-body').innerHTML = buildDossierHtml(view, true);

    const shootBtn = $('sp-peek-body').querySelector('.js-open-shoot');
    if (shootBtn) {
      shootBtn.addEventListener('click', () => {
        closeSinglePeekModal();
        openShootModal(view);
      });
    }

    $('sp-peek-gate').classList.add('hidden');
    $('sp-peek-content').classList.remove('hidden');
  }

  function closeSinglePeekModal() {
    $('modal-single-peek').classList.remove('open');
    app.singlePeekPlayerId = null;
  }

  // ==================== MULTI-PHONE P2P / SANDBOX ====================
  function getP2pInviteUrl(code) {
    const base = window.location.origin + window.location.pathname;
    return `${base}?room=${encodeURIComponent(code)}`;
  }

  function applyMultiState(state) {
    if (!state || !state.me) {
      showToast('你已离开或被移出房间', true);
      exitToHome();
      return;
    }

    const phaseKey = `${state.phase}:${state.round}:${state.voteRound || 0}`;
    if (phaseKey !== app.lastPhaseKey) {
      if (state.phase === 'playing') {
        app.dossierRevealed = false;
        $('dossier-wrap').classList.remove('revealed');
      }
      if (state.phase === 'lobby') {
        app.personalNotes = {};
        app.dossierRevealed = false;
      }
      if (state.phase === 'meeting') {
        app.selectedVote = state.meeting?.myVote || null;
      }
      app.lastPhaseKey = phaseKey;
    }

    app.state = state;

    if (state.phase === 'lobby') {
      setScreen('screen-lobby');
      renderLobby(state);
    } else if (state.phase === 'playing') {
      setScreen('screen-playing');
      renderMultiPlaying(state);
    } else if (state.phase === 'meeting') {
      setScreen('screen-meeting');
      renderMeeting(state);
    } else if (state.phase === 'vote_result') {
      setScreen('screen-vote-result');
      renderVoteResult(state);
    } else if (state.phase === 'gameover') {
      setScreen('screen-gameover');
      renderGameOver(state);
    }
  }

  function renderLobby(state) {
    const isHost = state.me.isHost;
    $('lobby-code').textContent = state.code;
    $('lobby-p2p-status').textContent = app.p2pStatus;

    const joinUrl = getP2pInviteUrl(state.code);
    if (app.lastRenderedQrUrl !== joinUrl) {
      app.lastRenderedQrUrl = joinUrl;
      $('lobby-qr-frame').innerHTML = window.BendanQR.generateQrSvg(joinUrl);
    }

    const count = state.players.length;
    const civCount = Math.max(0, count - 2);
    const activeBullets =
      state.settings.bulletsMode === 'custom'
        ? state.settings.customBullets
        : state.settings.autoBullets;

    $('lobby-player-count').textContent = `${count} 人`;
    $('lobby-composition').textContent =
      count >= state.minPlayers
        ? `1老板 · 1杀手 · ${civCount}平民 · ${activeBullets}子弹`
        : `至少需要 ${state.minPlayers} 人`;

    $('lobby-roster').innerHTML = state.players
      .map((p) => {
        const isMe = p.id === state.me.id;
        const kickBtn =
          isHost && !isMe
            ? `<button class="btn-danger-ghost" data-kick="${p.id}" type="button">移出</button>`
            : '';
        return `
          <div class="player-row">
            <div class="player-main">
              <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
              <span class="player-name">${escapeHtml(p.name)}</span>
            </div>
            <div class="player-tags">
              ${p.isHost ? '<span class="badge badge-host">房主</span>' : ''}
              ${isMe ? '<span class="badge badge-me">我</span>' : ''}
              ${kickBtn}
            </div>
          </div>
        `;
      })
      .join('');

    $('settings-role-hint').textContent = isHost ? '你可以修改配置' : '仅房主可修改';
    const modeSel = $('select-bullets-mode');
    modeSel.value = state.settings.bulletsMode;
    modeSel.disabled = !isHost;

    const isCustom = state.settings.bulletsMode === 'custom';
    $('custom-bullets-stepper').classList.toggle('hidden', !isCustom);
    $('custom-bullets-val').textContent = String(state.settings.customBullets);
    $('btn-bullets-dec').disabled = !isHost || state.settings.customBullets <= 1;
    $('btn-bullets-inc').disabled = !isHost || state.settings.customBullets >= 20;
    $('setting-bullets-desc').textContent = isCustom
      ? `手动设定为 ${state.settings.customBullets} 发子弹`
      : `自动：平民(${civCount}) - 2 = ${state.settings.autoBullets} 发`;

    const gestureInput = $('input-custom-gesture');
    if (document.activeElement !== gestureInput) {
      gestureInput.value = state.settings.customGesture || '';
    }
    gestureInput.disabled = !isHost;

    $('lobby-host-actions').classList.toggle('hidden', !isHost);
    $('lobby-guest-wait').classList.toggle('hidden', isHost);

    const canStart = count >= state.minPlayers;
    $('btn-start-game').disabled = !canStart;
    $('lobby-start-hint').textContent = !canStart
      ? `还差 ${state.minPlayers - count} 名玩家即可开局（推荐 6~12 人）`
      : `已就绪！点击后各手机私密发牌，子弹数 ${activeBullets} 发`;
  }

  function renderMultiPlaying(state) {
    $('play-round-label').textContent = `第 ${state.round} 轮 · 潜伏`;
    $('play-civ-count').textContent = `${state.aliveCiviliansCount} 名`;

    const exposedEl = $('play-exposed-killer-banner');
    if (state.killerRevealed && state.revealedKiller) {
      const lastVictim = state.lastKill ? `「${escapeHtml(state.lastKill.victimName)}」已遇害出局！` : '';
      exposedEl.classList.remove('hidden');
      exposedEl.innerHTML = `<span><strong>公开情报：</strong>${lastVictim}杀手是 <strong>${escapeHtml(
        state.revealedKiller.name
      )}</strong>！剩余 ${state.aliveCiviliansCount} 名平民，降至 3 名后将开启最终投票（老板已收到新目标）。</span>`;
    } else {
      exposedEl.classList.add('hidden');
    }

    const secrets = state.secrets;
    if (secrets) {
      const info = ROLE_INFO[secrets.role] || ROLE_INFO.civilian;
      $('dossier-role-stamp').className = `role-stamp ${secrets.role}`;
      $('dossier-role-stamp').textContent = `${info.en} · 绝密`;
      $('dossier-role-heading').textContent = state.me.alive
        ? `你的身份：${info.label}`
        : `${info.label}（你已出局）`;
      $('dossier-body').innerHTML = buildDossierHtml(state, true);
      const shootBtn = $('dossier-body').querySelector('.js-open-shoot');
      if (shootBtn) {
        shootBtn.addEventListener('click', () => openShootModal(state));
      }
    }

    $('play-roster').innerHTML = state.players
      .map((p) => {
        const isMe = p.id === state.me.id;
        const note = app.personalNotes[p.id] || '';
        const statusBadge = !p.alive
          ? `<span class="badge badge-dead">${p.eliminatedBy === 'killed' ? '已遇害' : '已放逐'}</span>`
          : p.isRevealedKiller
          ? '<span class="badge badge-killer">公开杀手</span>'
          : '';
        const noteBtn =
          p.alive && !isMe && !p.isRevealedKiller
            ? `<button class="note-pill" data-note="${note}" data-note-target="${p.id}" type="button">${NOTE_LABELS[note]}</button>`
            : '';
        return `
          <div class="player-row ${p.alive ? '' : 'dead'}">
            <div class="player-main">
              <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
              <span class="player-name">${escapeHtml(p.name)}</span>
            </div>
            <div class="player-tags">
              ${isMe ? '<span class="badge badge-me">我</span>' : ''}
              ${statusBadge}
              ${noteBtn}
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ==================== SHOOT MODAL (SHARED) ====================
  function openShootModal(view) {
    if (!view || view.phase !== 'playing' || !view.secrets || view.secrets.role !== 'killer') return;
    app.selectedShootTarget = null;
    app.shootActorId = view.me.id;
    $('shoot-confirm-box').classList.add('hidden');

    const missed = new Set(view.secrets.missedPlayerIds || []);
    const candidates = view.players.filter((p) => p.alive && p.id !== view.me.id);

    $('shoot-targets-list').innerHTML = candidates
      .map(
        (p) => `
      <button class="shoot-target-btn" data-shoot-id="${p.id}" data-shoot-name="${escapeHtml(p.name)}" type="button">
        <div class="player-main">
          <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
          <span class="player-name">${escapeHtml(p.name)}</span>
        </div>
        <div class="player-tags">
          ${missed.has(p.id) ? '<span class="badge badge-dead">本轮已试过</span>' : '<span class="badge badge-killer">瞄准</span>'}
        </div>
      </button>
    `
      )
      .join('');
    $('modal-shoot').classList.add('open');
  }

  function closeShootModal() {
    $('modal-shoot').classList.remove('open');
    app.selectedShootTarget = null;
    app.shootActorId = null;
  }

  // ==================== MEETING & VOTING (SHARED) ====================
  function renderMeeting(state) {
    const isSingle = app.playMode === 'single';
    const vRound = state.meeting?.voteRound || state.voteRound || 1;
    const kill = state.lastKill;

    if ($('meeting-title-text')) {
      $('meeting-title-text').textContent = `最终决战 · 第 ${vRound} 轮投票`;
    }

    $('meeting-kill-banner').innerHTML =
      vRound === 1 && kill
        ? `<span><strong>进入最终投票！</strong>「${escapeHtml(kill.victimName)}」已遇害，场上好人降至 ${state.aliveCiviliansCount} 名。杀手 <strong>${escapeHtml(
            kill.killerName
          )}</strong> 不参与投票且免疫放逐！</span>`
        : `<span><strong>继续第 ${vRound} 轮投票！</strong>当前剩余 ${state.aliveCiviliansCount} 名平民与 1 名老板，投出老板即平民获胜，好人剩 1 名则坏人获胜！</span>`;

    // Live discussion timer
    clearInterval(app.timerInterval);
    const startedAt = state.meeting?.startedAt || Date.now();
    const tick = () => {
      const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
      const mm = String(Math.floor(elapsed / 60)).padStart(2, '0');
      const ss = String(elapsed % 60).padStart(2, '0');
      $('meeting-timer').textContent = `${mm}:${ss}`;
    };
    tick();
    app.timerInterval = setInterval(tick, 1000);

    $('meeting-multi-progress').classList.toggle('hidden', isSingle);
    $('single-vote-mode-tabs').classList.toggle('hidden', !isSingle);

    if (isSingle) {
      $('sv-tab-direct').classList.toggle('active', app.singleVoteStyle === 'direct');
      $('sv-tab-pass').classList.toggle('active', app.singleVoteStyle === 'pass');
      $('meeting-spectator-note').classList.add('hidden');
      $('meeting-host-force-wrap').classList.add('hidden');

      if (app.singleVoteStyle === 'direct') {
        $('meeting-vote-card').classList.remove('hidden');
        $('single-pass-vote-card').classList.add('hidden');
        $('meeting-vote-heading').textContent = '选择线下举手表决出的「老板」';
        $('meeting-my-vote-status').textContent = '单机快捷结算';
        renderCandidateCards($('meeting-candidates'), state, app.selectedVote, true);
        $('btn-submit-vote').disabled = !app.selectedVote;
        $('btn-submit-vote').textContent = '确认本轮放逐结果';
      } else {
        $('meeting-vote-card').classList.add('hidden');
        $('single-pass-vote-card').classList.remove('hidden');
        renderSinglePassVote(state);
      }
      return;
    }

    // Multi-phone P2P / Sandbox mode
    $('single-pass-vote-card').classList.add('hidden');
    const m = state.meeting;
    const pct = m.totalVoters > 0 ? Math.round((m.votedCount / m.totalVoters) * 100) : 0;
    $('meeting-progress-text').textContent = `${m.votedCount} / ${m.totalVoters} 已投票`;
    $('meeting-progress-fill').style.width = `${pct}%`;

    const voteCard = $('meeting-vote-card');
    const specNote = $('meeting-spectator-note');

    if (!m.canVote) {
      voteCard.classList.add('hidden');
      specNote.classList.remove('hidden');
      specNote.innerHTML = !state.me.alive
        ? '<span>你已出局，本轮不参与投票，请静候投票结果。</span>'
        : '<span>你是已公开的杀手，不参与投票且不会被投出局，请静观好人与老板的最终对决…</span>';
    } else {
      voteCard.classList.remove('hidden');
      specNote.classList.add('hidden');
      if (!app.selectedVote && m.myVote) app.selectedVote = m.myVote;

      const myVoteName =
        m.myVote === 'skip'
          ? '弃票'
          : state.players.find((p) => p.id === m.myVote)?.name || null;
      $('meeting-vote-heading').textContent = '选择你怀疑的「老板」';
      $('meeting-my-vote-status').textContent = myVoteName ? `已投：${myVoteName}` : '尚未投票';

      renderCandidateCards($('meeting-candidates'), state, app.selectedVote, false);
      $('btn-submit-vote').disabled = !app.selectedVote;
      $('btn-submit-vote').textContent = m.myVote ? '更新我的投票' : '确认投票';
    }

    $('meeting-host-force-wrap').classList.toggle('hidden', !state.me.isHost);
  }

  function renderCandidateCards(container, state, selectedId, includeTieOption) {
    const candidates = state.players.filter((p) => p.alive && !p.isRevealedKiller);
    const revealedKiller = state.players.find((p) => p.isRevealedKiller);

    const candHtml = candidates
      .map(
        (p) => `
      <div class="vote-card ${selectedId === p.id ? 'selected' : ''}" data-vote-id="${p.id}" role="button" tabindex="0">
        <div class="player-main">
          <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
          <span class="player-name">${escapeHtml(p.name)}${
          app.playMode !== 'single' && p.id === state.me.id ? '（我）' : ''
        }</span>
        </div>
        <div class="player-tags">
          ${app.playMode !== 'single' && p.hasVoted ? '<span class="badge badge-voted">已投</span>' : ''}
          <span class="vote-radio"></span>
        </div>
      </div>
    `
      )
      .join('');

    const skipHtml = `
      <div class="vote-card ${selectedId === 'skip' ? 'selected' : ''}" data-vote-id="skip" role="button" tabindex="0">
        <div class="player-main">
          <div class="avatar" style="background:#554b41">弃</div>
          <span class="player-name">弃票（本轮无人出局）</span>
        </div>
        <span class="vote-radio"></span>
      </div>
    `;

    const tieHtml = includeTieOption
      ? `
      <div class="vote-card ${selectedId === 'tie' ? 'selected' : ''}" data-vote-id="tie" role="button" tabindex="0">
        <div class="player-main">
          <div class="avatar" style="background:#6d5f4e">平</div>
          <span class="player-name">最高票平局（本轮无人出局）</span>
        </div>
        <span class="vote-radio"></span>
      </div>
    `
      : '';

    const killerStrip = revealedKiller
      ? `
      <div class="player-row dead" style="margin-top:6px;">
        <div class="player-main">
          <div class="avatar" style="background:${revealedKiller.avatarColor}">${escapeHtml(
          avatarInitial(revealedKiller.name)
        )}</div>
          <span class="player-name" style="text-decoration:none;">${escapeHtml(revealedKiller.name)}</span>
        </div>
        <div class="player-tags">
          <span class="badge badge-killer">公开杀手 · 不投票/不被投</span>
        </div>
      </div>
    `
      : '';

    container.innerHTML = candHtml + skipHtml + tieHtml + killerStrip;
  }

  function renderSinglePassVote(state) {
    const eligibleIds = state.meeting.eligibleVoterIds || [];
    const voterId = eligibleIds[app.singlePassVoteIndex];
    const voter = state.players.find((p) => p.id === voterId);
    if (!voter) return;

    $('spv-progress').textContent = `暗票 ${app.singlePassVoteIndex + 1} / ${eligibleIds.length}`;
    $('spv-prompt').textContent = `请把手机交给「${voter.name}」秘密投票`;
    $('spv-handoff').classList.remove('hidden');
    $('spv-ballot').classList.add('hidden');
  }

  // ==================== VOTE RESULT & GAME OVER ====================
  function renderVoteResult(state) {
    clearInterval(app.timerInterval);
    const vr = state.voteResult;
    if (!vr) return;

    const banner = $('vote-result-banner');
    if (vr.outcome === 'eliminated') {
      banner.innerHTML = `
        <div class="hero-stamp" style="margin-bottom:8px;">投错平民</div>
        <h2 style="margin:0; font-family:var(--font-serif); font-size:24px;">「${escapeHtml(vr.eliminatedName)}」被投票出局</h2>
        <p class="muted" style="margin:8px 0 0;">TA 并不是老板！目前还剩 ${state.aliveCiviliansCount} 名平民与 1 名老板，请继续投票！</p>
      `;
    } else if (vr.outcome === 'tie') {
      banner.innerHTML = `
        <div class="hero-stamp" style="border-color:var(--brass); color:var(--brass); margin-bottom:8px;">平票流局</div>
        <h2 style="margin:0; font-family:var(--font-serif); font-size:24px;">最高票平局 · 无人出局</h2>
        <p class="muted" style="margin:8px 0 0;">未能达成一致，请继续讨论并再次投票！</p>
      `;
    } else {
      banner.innerHTML = `
        <div class="hero-stamp" style="border-color:var(--brass); color:var(--brass); margin-bottom:8px;">多数弃票</div>
        <h2 style="margin:0; font-family:var(--font-serif); font-size:24px;">本轮无人出局</h2>
        <p class="muted" style="margin:8px 0 0;">请继续讨论并进入下一轮投票！</p>
      `;
    }

    $('vote-result-civ-left').textContent = `剩余平民 ${state.aliveCiviliansCount} 名`;
    const container = $('vote-result-tally');
    if (!vr.tally || vr.tally.length === 0) {
      container.innerHTML = '<p class="muted">本轮无有效票数。</p>';
    } else {
      container.innerHTML = vr.tally
        .map((entry) => {
          const voters = (vr.ballots || [])
            .filter((b) => b.targetId === entry.targetId)
            .map((b) => b.voterName);
          return `
            <div class="tally-item">
              <div class="tally-top">
                <span>${escapeHtml(entry.targetName)}</span>
                <span style="color:var(--brass);">${entry.count} 票</span>
              </div>
              <div class="tally-voters">来源：${escapeHtml(voters.join('、') || '无')}</div>
            </div>
          `;
        })
        .join('');
    }

    const canAdvance = app.playMode === 'single' || state.me.isHost;
    $('vote-result-host-actions').classList.toggle('hidden', !canAdvance);
    $('vote-result-guest-wait').classList.toggle('hidden', canAdvance);
  }

  function renderGameOver(state) {
    clearInterval(app.timerInterval);
    const go = state.gameover;
    if (!go) return;

    const isCivWin = go.winner === 'civilians';
    $('gameover-hero').className = `verdict-hero ${isCivWin ? 'civilians' : 'evil'}`;
    $('gameover-title').textContent = isCivWin ? '平民阵营获胜！' : '老板与杀手获胜！';
    $('gameover-summary').textContent = go.winSummary;
    $('gameover-bullets-badge').textContent = `余弹 ${go.bulletsLeft} / ${go.initialBullets}`;

    $('gameover-truth').innerHTML = `
      <div class="secret-block">
        <div class="secret-kicker">幕后老板 & 笨蛋杀手</div>
        <div style="font-size:16px; font-weight:800; color:var(--paper-ink);">
          老板：${escapeHtml(go.boss?.name || '未知')}　｜　杀手：${escapeHtml(go.killer?.name || '未知')}
        </div>
      </div>
      <div class="secret-block">
        <div class="secret-kicker">本局接头暗语动作</div>
        <div class="secret-gesture-title">${escapeHtml(go.gesture?.title || '无')}</div>
        <div class="secret-gesture-hint">${escapeHtml(go.gesture?.hint || '')}</div>
      </div>
    `;

    $('gameover-roster').innerHTML = state.players
      .map((p) => {
        const info = ROLE_INFO[p.role] || ROLE_INFO.civilian;
        const lifeText = p.alive
          ? '存活'
          : p.eliminatedBy === 'killed'
          ? `第${p.eliminatedRound}轮被杀`
          : p.eliminatedBy === 'friendly_fire'
          ? `第${p.eliminatedRound}轮被误杀`
          : `第${p.eliminatedRound}轮被投出`;
        return `
          <div class="player-row ${p.alive ? '' : 'dead'}">
            <div class="player-main">
              <div class="avatar" style="background:${p.avatarColor}">${escapeHtml(avatarInitial(p.name))}</div>
              <span class="player-name" style="text-decoration:none;">${escapeHtml(p.name)}</span>
            </div>
            <div class="player-tags">
              <span class="badge ${info.badgeClass}">${info.label}</span>
              <span class="badge badge-dead">${lifeText}</span>
            </div>
          </div>
        `;
      })
      .join('');

    $('gameover-timeline').innerHTML = (go.history || [])
      .map((item) => {
        if (item.type === 'round_start') {
          return `<div class="timeline-item"><strong>第 ${item.round} 轮开始</strong>：老板收到的击杀目标是 <strong>${escapeHtml(item.targetName)}</strong>。</div>`;
        }
        if (item.type === 'shot_miss') {
          return `<div class="timeline-item">杀手 <strong>${escapeHtml(item.killerName)}</strong> 误射非目标平民 <strong>${escapeHtml(item.targetName)}</strong>（未命中，余弹 ${item.bulletsLeft} 发）。</div>`;
        }
        if (item.type === 'shot_boss') {
          return `<div class="timeline-item boss-shot"><strong>灾难误杀！</strong>杀手 <strong>${escapeHtml(item.killerName)}</strong> 一枪干掉了亲老板 <strong>${escapeHtml(item.targetName)}</strong>！</div>`;
        }
        if (item.type === 'shot_hit') {
          return `<div class="timeline-item hit"><strong>精准暗杀！</strong>杀手 <strong>${escapeHtml(item.killerName)}</strong> 击杀目标 <strong>${escapeHtml(item.targetName)}</strong>（余弹 ${item.bulletsLeft} 发），杀手公开。</div>`;
        }
        if (item.type === 'vote_resolved') {
          const desc =
            item.outcome === 'eliminated'
              ? `投票结果：<strong>${escapeHtml(item.eliminatedName)}</strong> 被投出局${item.eliminatedWasBoss ? '（正是老板！）' : '（冤枉平民）'}`
              : item.outcome === 'tie'
              ? '投票结果：最高票平局，无人出局'
              : '投票结果：多数弃票，无人出局';
          return `<div class="timeline-item">${desc}。</div>`;
        }
        return '';
      })
      .join('');

    const canRestart = app.playMode === 'single' || state.me.isHost;
    $('gameover-host-actions').classList.toggle('hidden', !canRestart);
    $('gameover-guest-wait').classList.toggle('hidden', canRestart);
    $('btn-return-lobby').textContent =
      app.playMode === 'single' ? '原班人马再来一局' : '再来一局（返回大厅）';
  }

  function exitToHome() {
    clearInterval(app.timerInterval);
    if (app.transport) {
      app.transport.destroy();
      app.transport = null;
    }
    app.singleEngine = null;
    app.state = null;
    app.selectedVote = null;
    app.lastPhaseKey = '';
    app.lastRenderedQrUrl = '';
    setScreen('screen-home');
    renderSingleSetup();
  }

  // ==================== EVENT BINDINGS ====================
  function bindEvents() {
    // Home mode tabs
    $('mode-tab-single').addEventListener('click', () => {
      $('mode-tab-single').classList.add('active');
      $('mode-tab-single').setAttribute('aria-selected', 'true');
      $('mode-tab-p2p').classList.remove('active');
      $('mode-tab-p2p').setAttribute('aria-selected', 'false');
      $('panel-single-setup').classList.remove('hidden');
      $('panel-p2p-setup').classList.add('hidden');
    });

    $('mode-tab-p2p').addEventListener('click', () => {
      $('mode-tab-p2p').classList.add('active');
      $('mode-tab-p2p').setAttribute('aria-selected', 'true');
      $('mode-tab-single').classList.remove('active');
      $('mode-tab-single').setAttribute('aria-selected', 'false');
      $('panel-p2p-setup').classList.remove('hidden');
      $('panel-single-setup').classList.add('hidden');
    });

    // P2P subtabs
    $('p2p-tab-create').addEventListener('click', () => {
      $('p2p-tab-create').classList.add('active');
      $('p2p-tab-join').classList.remove('active');
      $('form-p2p-create').classList.remove('hidden');
      $('form-p2p-join').classList.add('hidden');
    });
    $('p2p-tab-join').addEventListener('click', () => {
      $('p2p-tab-join').classList.add('active');
      $('p2p-tab-create').classList.remove('active');
      $('form-p2p-join').classList.remove('hidden');
      $('form-p2p-create').classList.add('hidden');
    });

    // Single-phone player roster builder
    $('form-single-add').addEventListener('submit', (e) => {
      e.preventDefault();
      const input = $('input-single-name');
      const name = input.value.trim().slice(0, 14);
      if (!name) return showToast('请输入玩家昵称', true);
      if (app.singleNames.length >= MAX_PLAYERS) {
        return showToast(`最多支持 ${MAX_PLAYERS} 名玩家`, true);
      }
      if (app.singleNames.some((n) => n.toLowerCase() === name.toLowerCase())) {
        return showToast('名单中已有同名玩家', true);
      }
      app.singleNames.push(name);
      input.value = '';
      saveSingleNames();
      renderSingleSetup();
    });

    $('single-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-idx]');
      if (!btn) return;
      const idx = Number(btn.getAttribute('data-remove-idx'));
      app.singleNames.splice(idx, 1);
      saveSingleNames();
      renderSingleSetup();
    });

    $('btn-single-sample').addEventListener('click', () => {
      app.singleNames = [...SAMPLE_PLAYERS];
      saveSingleNames();
      renderSingleSetup();
      showToast('已填入 6 人默认名单，可自由增删');
    });

    $('single-bullets-mode').addEventListener('change', (e) => {
      app.singleSettings.bulletsMode = e.target.value;
      renderSingleSetup();
    });
    $('single-bullets-dec').addEventListener('click', () => {
      if (app.singleSettings.customBullets > 1) {
        app.singleSettings.customBullets -= 1;
        renderSingleSetup();
      }
    });
    $('single-bullets-inc').addEventListener('click', () => {
      if (app.singleSettings.customBullets < 20) {
        app.singleSettings.customBullets += 1;
        renderSingleSetup();
      }
    });

    $('btn-single-start').addEventListener('click', startSingleGame);

    // Single-phone pass deal buttons
    $('btn-pass-reveal').addEventListener('click', revealSinglePassCard);
    $('btn-pass-next').addEventListener('click', () => {
      app.singlePassIndex += 1;
      if (app.singlePassIndex >= app.singleEngine.room.players.length) {
        app.singlePassDone = true;
        renderSingleState();
      } else {
        renderSinglePassDeal();
      }
    });

    // Single-phone table peek
    $('sp-picker-grid').addEventListener('click', (e) => {
      const tile = e.target.closest('[data-sp-player]');
      if (!tile) return;
      openSinglePeekModal(tile.getAttribute('data-sp-player'));
    });
    $('btn-sp-peek-confirm').addEventListener('click', revealSinglePeekModal);
    $('btn-sp-peek-cancel').addEventListener('click', closeSinglePeekModal);
    $('btn-sp-peek-close').addEventListener('click', closeSinglePeekModal);
    $('modal-single-peek').addEventListener('click', (e) => {
      if (e.target === $('modal-single-peek')) closeSinglePeekModal();
    });

    // Single-phone meeting style tabs
    $('sv-tab-direct').addEventListener('click', () => {
      app.singleVoteStyle = 'direct';
      app.selectedVote = null;
      renderMeeting(app.state);
    });
    $('sv-tab-pass').addEventListener('click', () => {
      app.singleVoteStyle = 'pass';
      app.singleEngine.room.votes = {};
      app.singlePassVoteIndex = 0;
      app.singlePassVoteChoice = null;
      renderMeeting(app.state);
    });

    $('btn-spv-open').addEventListener('click', () => {
      const eligibleIds = app.state.meeting.eligibleVoterIds || [];
      const voter = app.state.players.find((p) => p.id === eligibleIds[app.singlePassVoteIndex]);
      if (!voter) return;
      app.singlePassVoteChoice = null;
      $('spv-voter-title').textContent = `「${voter.name}」请秘密投票`;
      renderCandidateCards($('spv-candidates'), app.state, null, false);
      $('btn-spv-confirm').disabled = true;
      $('btn-spv-confirm').textContent =
        app.singlePassVoteIndex >= eligibleIds.length - 1
          ? '确认最后一张票并揭晓结果'
          : '确认暗票并交给下一位';
      $('spv-handoff').classList.add('hidden');
      $('spv-ballot').classList.remove('hidden');
    });

    $('spv-candidates').addEventListener('click', (e) => {
      const card = e.target.closest('[data-vote-id]');
      if (!card) return;
      app.singlePassVoteChoice = card.getAttribute('data-vote-id');
      for (const el of $('spv-candidates').querySelectorAll('.vote-card')) {
        el.classList.toggle('selected', el.getAttribute('data-vote-id') === app.singlePassVoteChoice);
      }
      $('btn-spv-confirm').disabled = false;
    });

    $('btn-spv-confirm').addEventListener('click', () => {
      if (!app.singlePassVoteChoice || !app.singleEngine) return;
      const eligibleIds = app.state.meeting.eligibleVoterIds || [];
      const voterId = eligibleIds[app.singlePassVoteIndex];
      try {
        const resolved = app.singleEngine.castVote(voterId, app.singlePassVoteChoice);
        if (resolved) {
          renderSingleState();
        } else {
          app.singlePassVoteIndex += 1;
          app.state = app.singleEngine.getPlayerView(app.singleEngine.getHostId());
          renderSinglePassVote(app.state);
        }
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // P2P Create Room
    $('form-p2p-create').addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = $('input-p2p-host-name').value.trim();
      if (!name) return showToast('请输入你的昵称', true);
      const btn = $('btn-p2p-create');
      btn.disabled = true;
      btn.textContent = '正在建立 P2P 房间...';
      try {
        const code = generateRoomCode();
        const engine = new RoomEngine(code, name, { mode: 'p2p' });
        const transport = new PeerHostTransport(
          engine,
          (state) => applyMultiState(state),
          (status) => {
            app.p2pStatus = status;
            if ($('lobby-p2p-status')) $('lobby-p2p-status').textContent = status;
          },
          (errMsg) => showToast(errMsg, true)
        );
        app.playMode = 'p2p';
        app.transport = transport;
        await transport.start();
      } catch (err) {
        if (app.transport) {
          app.transport.destroy();
          app.transport = null;
        }
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = '创建 P2P 联机房间';
      }
    });

    // P2P Join Room
    $('form-p2p-join').addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = $('input-p2p-code').value.trim().toUpperCase();
      const name = $('input-p2p-guest-name').value.trim();
      if (code.length !== 4) return showToast('请输入 4 位房间号', true);
      if (!name) return showToast('请输入你的昵称', true);
      const btn = $('btn-p2p-join');
      btn.disabled = true;
      btn.textContent = '正在直连房主...';
      try {
        const transport = new PeerGuestTransport(
          code,
          name,
          null,
          (state) => applyMultiState(state),
          (status) => {
            app.p2pStatus = status;
            if ($('lobby-p2p-status')) $('lobby-p2p-status').textContent = status;
          },
          (errMsg) => showToast(errMsg, true),
          () => {
            showToast('房主已解散房间', true);
            exitToHome();
          }
        );
        app.playMode = 'p2p';
        app.transport = transport;
        await transport.start();
      } catch (err) {
        if (app.transport) {
          app.transport.destroy();
          app.transport = null;
        }
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
        btn.textContent = '连接房主进房';
      }
    });

    // Topbar actions
    $('btn-rules-modal').addEventListener('click', () => $('modal-rules').classList.add('open'));
    $('btn-close-rules').addEventListener('click', () => $('modal-rules').classList.remove('open'));
    $('modal-rules').addEventListener('click', (e) => {
      if (e.target === $('modal-rules')) $('modal-rules').classList.remove('open');
    });

    $('btn-exit-game').addEventListener('click', async () => {
      if (app.transport && app.state && app.state.phase === 'lobby' && !app.state.me.isHost) {
        try {
          await app.transport.dispatch('leave', {});
        } catch (_) {}
      }
      exitToHome();
    });

    // Copy invite link
    $('btn-copy-invite').addEventListener('click', async () => {
      if (!app.state) return;
      const url = getP2pInviteUrl(app.state.code);
      try {
        await navigator.clipboard.writeText(url);
        showToast('房间链接已复制，发给好友点开即可进房！');
      } catch (_) {
        showToast(`房间号：${app.state.code}`);
      }
    });

    // Lobby actions (P2P / Sandbox)
    const dispatchMulti = async (action, payload) => {
      if (!app.transport) return null;
      return app.transport.dispatch(action, payload);
    };

    $('lobby-roster').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-kick]');
      if (!btn) return;
      try {
        await dispatchMulti('kick', { targetId: btn.getAttribute('data-kick') });
      } catch (err) {
        showToast(err.message, true);
      }
    });

    const pushLobbySettings = async (patch) => {
      try {
        await dispatchMulti('settings', { settings: patch });
      } catch (err) {
        showToast(err.message, true);
      }
    };

    $('select-bullets-mode').addEventListener('change', (e) =>
      pushLobbySettings({ bulletsMode: e.target.value })
    );
    $('btn-bullets-dec').addEventListener('click', () => {
      const cur = app.state?.settings?.customBullets || 2;
      if (cur > 1) pushLobbySettings({ customBullets: cur - 1 });
    });
    $('btn-bullets-inc').addEventListener('click', () => {
      const cur = app.state?.settings?.customBullets || 2;
      if (cur < 20) pushLobbySettings({ customBullets: cur + 1 });
    });

    let gestureTimer = null;
    $('input-custom-gesture').addEventListener('input', (e) => {
      clearTimeout(gestureTimer);
      const val = e.target.value;
      gestureTimer = setTimeout(() => pushLobbySettings({ customGesture: val }), 300);
    });

    $('btn-start-game').addEventListener('click', async () => {
      const btn = $('btn-start-game');
      btn.disabled = true;
      btn.textContent = '正在分发身份...';
      try {
        await dispatchMulti('start', {});
      } catch (err) {
        showToast(err.message, true);
        btn.disabled = false;
      } finally {
        btn.textContent = '开始分发身份';
      }
    });

    // Multi-phone dossier toggle & personal notes
    $('dossier-sealed').addEventListener('click', () => {
      app.dossierRevealed = true;
      $('dossier-wrap').classList.add('revealed');
    });
    $('btn-hide-dossier').addEventListener('click', () => {
      app.dossierRevealed = false;
      $('dossier-wrap').classList.remove('revealed');
    });

    $('play-roster').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-note-target]');
      if (!btn) return;
      const targetId = btn.getAttribute('data-note-target');
      const cur = app.personalNotes[targetId] || '';
      const next = NOTE_CYCLE[(NOTE_CYCLE.indexOf(cur) + 1) % NOTE_CYCLE.length];
      app.personalNotes[targetId] = next;
      btn.setAttribute('data-note', next);
      btn.textContent = NOTE_LABELS[next];
    });

    // Shoot modal
    $('btn-close-shoot').addEventListener('click', closeShootModal);
    $('modal-shoot').addEventListener('click', (e) => {
      if (e.target === $('modal-shoot')) closeShootModal();
    });

    $('shoot-targets-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-shoot-id]');
      if (!btn) return;
      const targetId = btn.getAttribute('data-shoot-id');
      const targetName = btn.getAttribute('data-shoot-name');
      app.selectedShootTarget = { id: targetId, name: targetName };
      for (const el of $('shoot-targets-list').querySelectorAll('.shoot-target-btn')) {
        el.classList.toggle('selected', el.getAttribute('data-shoot-id') === targetId);
      }
      $('shoot-confirm-text').textContent = `确认向「${targetName}」开枪？（消耗 1 发子弹）`;
      $('shoot-confirm-box').classList.remove('hidden');
    });

    $('btn-confirm-shoot').addEventListener('click', async () => {
      if (!app.selectedShootTarget) return;
      const btn = $('btn-confirm-shoot');
      btn.disabled = true;
      try {
        if (app.playMode === 'single') {
          const outcome = app.singleEngine.shoot(app.shootActorId, app.selectedShootTarget.id);
          closeShootModal();
          if (outcome === 'miss') {
            showToast('未命中！该玩家不是目标，已消耗 1 发子弹（请勿露馅）', true);
          } else if (outcome === 'hit_continue') {
            showToast('击杀成功！杀手身份已公开，老板已收到新目标，继续暗杀至好人剩 3 人！');
          } else if (outcome === 'hit_meeting') {
            showToast('击杀成功！好人已降至 3 名，进入最终投票决战！');
          }
          app.selectedVote = null;
          app.singlePassVoteIndex = 0;
          renderSingleState();
        } else {
          const res = await dispatchMulti('shoot', { targetId: app.selectedShootTarget.id });
          closeShootModal();
          if (res && res.result === 'miss') {
            showToast('未命中！该玩家不是目标，已消耗 1 发子弹', true);
            app.dossierRevealed = true;
            $('dossier-wrap').classList.add('revealed');
          } else if (res && res.result === 'hit_continue') {
            showToast('击杀成功！杀手身份公开，继续暗杀直到好人剩 3 人！');
          } else if (res && res.result === 'hit_meeting') {
            showToast('击杀成功！好人降至 3 名，进入最终投票决战！');
          }
        }
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    // Meeting candidate selection & submission
    $('meeting-candidates').addEventListener('click', (e) => {
      const card = e.target.closest('[data-vote-id]');
      if (!card) return;
      app.selectedVote = card.getAttribute('data-vote-id');
      for (const el of $('meeting-candidates').querySelectorAll('.vote-card')) {
        el.classList.toggle('selected', el.getAttribute('data-vote-id') === app.selectedVote);
      }
      $('btn-submit-vote').disabled = false;
    });

    $('btn-submit-vote').addEventListener('click', async () => {
      if (!app.selectedVote) return;
      const btn = $('btn-submit-vote');
      btn.disabled = true;
      try {
        if (app.playMode === 'single') {
          app.singleEngine.resolveDirectVote(app.singleEngine.getHostId(), app.selectedVote);
          app.selectedVote = null;
          renderSingleState();
        } else {
          await dispatchMulti('vote', { candidateId: app.selectedVote });
          showToast('投票已提交');
        }
      } catch (err) {
        showToast(err.message, true);
      } finally {
        btn.disabled = false;
      }
    });

    $('btn-force-resolve').addEventListener('click', async () => {
      try {
        await dispatchMulti('resolve-votes', {});
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Continue voting round
    $('btn-next-round').addEventListener('click', async () => {
      try {
        if (app.playMode === 'single') {
          app.singleEngine.nextRound(app.singleEngine.getHostId());
          app.selectedVote = null;
          app.singlePassVoteIndex = 0;
          renderSingleState();
        } else {
          await dispatchMulti('next-round', {});
        }
      } catch (err) {
        showToast(err.message, true);
      }
    });

    // Return to lobby / Play again
    $('btn-return-lobby').addEventListener('click', async () => {
      try {
        if (app.playMode === 'single') {
          startSingleGame();
        } else {
          await dispatchMulti('lobby', {});
        }
      } catch (err) {
        showToast(err.message, true);
      }
    });
  }

  // ==================== PWA INSTALL & SERVICE WORKER ====================
  function initPwa() {
    if ('serviceWorker' in navigator && !sandboxMode) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    let deferredPrompt = null;
    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredPrompt = e;
      $('btn-install-pwa').classList.remove('hidden');
    });

    $('btn-install-pwa').addEventListener('click', async () => {
      if (!deferredPrompt) return;
      deferredPrompt.prompt();
      await deferredPrompt.userChoice.catch(() => {});
      deferredPrompt = null;
      $('btn-install-pwa').classList.add('hidden');
    });
  }

  // ==================== OFFLINE SANDBOX BOOTSTRAP ====================
  function initSandboxFrame() {
    const code = (urlParams.get('room') || 'TEST').toUpperCase();
    const pid = urlParams.get('playerId') || '';
    const count = Number(urlParams.get('count') || 6);
    app.playMode = 'sandbox';
    app.p2pStatus = '离线沙盒直连';

    if (sandboxMode === 'host') {
      const names = ['阿强', '小美', '老王', '大壮', '小敏', '阿杰', '玲玲', '老陈'].slice(0, count);
      const engine = new RoomEngine(code, names[0], { hostId: pid || 'p0', mode: 'sandbox' });
      for (let i = 1; i < names.length; i++) {
        engine.addPlayer(names[i], `p${i}`);
      }
      app.transport = new SandboxHostTransport(engine, (state) => applyMultiState(state));
      app.transport.start();
    } else if (sandboxMode === 'guest') {
      app.transport = new SandboxGuestTransport(code, pid, (state) => applyMultiState(state));
      app.transport.start();
    }
  }

  // ==================== INIT ====================
  function init() {
    bindEvents();
    initPwa();

    if (sandboxMode === 'host' || sandboxMode === 'guest') {
      initSandboxFrame();
      return;
    }

    loadSavedSingleNames();
    renderSingleSetup();

    // If opened via QR scan (?room=ABCD), switch directly to P2P Join tab!
    const joinRoom = (urlParams.get('room') || '').trim().toUpperCase();
    if (joinRoom && joinRoom.length === 4) {
      $('mode-tab-p2p').click();
      $('p2p-tab-join').click();
      $('input-p2p-code').value = joinRoom;
    }
  }

  init();
})();
