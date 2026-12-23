(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./gestures'));
  } else {
    root.BendanEngine = factory(root.BendanGestures);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Gestures) {
  'use strict';

  const AVATAR_PALETTE = [
    '#C94A38',
    '#C98A32',
    '#5D8C6B',
    '#4A7A96',
    '#B85D6E',
    '#7D6F5B',
    '#9E6B47',
    '#597D78',
    '#A6543D',
    '#6E7F52',
    '#8C6458',
    '#4F6D85',
  ];

  const MIN_PLAYERS = 5;
  const MAX_PLAYERS = 16;
  const EVIL_COUNT = 2; // 1 Boss + 1 Killer
  const VOTE_TRIGGER_CIVILIANS = EVIL_COUNT + 1; // 3 alive civilians triggers showdown voting
  const EVIL_WIN_CIVILIANS = 1; // During showdown voting, evil wins once alive civilians drop to 1

  function randomInt(max) {
    if (max <= 1) return 0;
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const buf = new Uint32Array(1);
      crypto.getRandomValues(buf);
      return buf[0] % max;
    }
    return Math.floor(Math.random() * max);
  }

  function generateId() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 12; i++) out += chars[randomInt(chars.length)];
    return out;
  }

  function generateRoomCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 4; i++) code += chars[randomInt(chars.length)];
    return code;
  }

  function shuffle(arr) {
    const copy = [...arr];
    for (let i = copy.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [copy[i], copy[j]] = [copy[j], copy[i]];
    }
    return copy;
  }

  function computeAutoBullets(playerCount) {
    const civilians = Math.max(0, playerCount - 2);
    return Math.max(1, civilians - 2);
  }

  /**
   * Authoritative state machine for Bendan Shashou.
   * Rules:
   * - 1 Boss, 1 Killer, remaining Civilians.
   * - Killer hits target -> target eliminated, Killer identity publicly revealed.
   * - Hunt continues (Boss gets new target) until aliveCivilians <= 3 (evil + 1),
   *   at which point Showdown Voting begins.
   * - During Showdown Voting, Killer NEVER votes and CANNOT be voted out.
   * - Voting out Boss -> Civilians win.
   * - Voting out a Civilian -> Civilian eliminated; if aliveCivilians <= 1 -> Evil wins;
   *   otherwise continue voting (never returns to shooting).
   */
  class RoomEngine {
    constructor(code, hostName, options) {
      const opts = options || {};
      const cleanName = this._sanitizeName(hostName || '房主');
      const hostId = opts.hostId || generateId();

      this.room = {
        code: (code || generateRoomCode()).toUpperCase(),
        mode: opts.mode || 'p2p',
        hostId,
        version: 1,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        phase: 'lobby', // 'lobby' | 'playing' | 'meeting' | 'vote_result' | 'gameover'
        round: 0,
        voteRound: 0,
        players: [
          {
            id: hostId,
            name: cleanName,
            avatarColor: AVATAR_PALETTE[0],
            joinedAt: Date.now(),
            role: null,
            alive: true,
            eliminatedBy: null,
            eliminatedRound: null,
          },
        ],
        settings: {
          bulletsMode: 'auto',
          customBullets: 2,
          customGesture: '',
        },
        secretGesture: null,
        currentTargetId: null,
        initialBullets: 0,
        bulletsLeft: 0,
        killerRevealed: false,
        missedPlayerIds: [],
        killerFeedback: null,
        lastKill: null,
        votes: {},
        voteResult: null,
        meetingStartedAt: null,
        winner: null,
        winReason: null,
        winSummary: '',
        history: [],
      };
    }

    static fromSnapshot(snapshot) {
      const engine = Object.create(RoomEngine.prototype);
      engine.room = JSON.parse(JSON.stringify(snapshot));
      return engine;
    }

    toSnapshot() {
      return JSON.parse(JSON.stringify(this.room));
    }

    getHostId() {
      return this.room.hostId;
    }

    addPlayer(name, customId) {
      if (this.room.phase !== 'lobby') {
        throw this._err('游戏已经开始，当前无法加入新玩家');
      }
      if (this.room.players.length >= MAX_PLAYERS) {
        throw this._err(`房间已满（最多 ${MAX_PLAYERS} 人）`);
      }
      const cleanName = this._sanitizeName(name);
      const exists = this.room.players.some(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (exists) {
        throw this._err('房间里已有同名玩家，请换一个昵称');
      }
      const player = {
        id: customId || generateId(),
        name: cleanName,
        avatarColor:
          AVATAR_PALETTE[this.room.players.length % AVATAR_PALETTE.length],
        joinedAt: Date.now(),
        role: null,
        alive: true,
        eliminatedBy: null,
        eliminatedRound: null,
      };
      this.room.players.push(player);
      this._touch();
      return player;
    }

    findOrRejoinPlayer(name, existingId) {
      if (existingId) {
        const byId = this.room.players.find((p) => p.id === existingId);
        if (byId) return byId;
      }
      const cleanName = this._sanitizeName(name);
      const byName = this.room.players.find(
        (p) => p.name.toLowerCase() === cleanName.toLowerCase()
      );
      if (byName && this.room.phase !== 'lobby') {
        return byName;
      }
      return this.addPlayer(cleanName, existingId);
    }

    removePlayer(actorId, targetId, isSelfLeave) {
      if (this.room.phase !== 'lobby') {
        throw this._err('仅在准备阶段可以移出玩家');
      }
      if (!isSelfLeave) this._requireHost(actorId);
      if (!isSelfLeave && targetId === this.room.hostId) {
        throw this._err('房主不能移出自己');
      }
      const idx = this.room.players.findIndex((p) => p.id === targetId);
      if (idx === -1) return false;
      this.room.players.splice(idx, 1);
      this._touch();
      return true;
    }

    setPlayersList(names) {
      if (this.room.phase !== 'lobby') {
        throw this._err('对局开始后无法修改玩家名单');
      }
      const cleaned = [];
      const seen = new Set();
      for (const raw of names) {
        const n = String(raw || '').trim().slice(0, 14);
        if (!n) continue;
        const lower = n.toLowerCase();
        if (seen.has(lower)) throw this._err(`玩家昵称「${n}」重复了`);
        seen.add(lower);
        cleaned.push(n);
      }
      if (cleaned.length === 0) throw this._err('至少需要添加玩家');
      if (cleaned.length > MAX_PLAYERS) {
        throw this._err(`最多支持 ${MAX_PLAYERS} 名玩家`);
      }

      this.room.players = cleaned.map((name, idx) => ({
        id: idx === 0 ? this.room.hostId : generateId(),
        name,
        avatarColor: AVATAR_PALETTE[idx % AVATAR_PALETTE.length],
        joinedAt: Date.now(),
        role: null,
        alive: true,
        eliminatedBy: null,
        eliminatedRound: null,
      }));
      this._touch();
    }

    updateSettings(actorId, patch) {
      this._requireHost(actorId);
      if (this.room.phase !== 'lobby') {
        throw this._err('对局开始后无法修改配置');
      }
      if (patch.bulletsMode === 'auto' || patch.bulletsMode === 'custom') {
        this.room.settings.bulletsMode = patch.bulletsMode;
      }
      if (patch.customBullets !== undefined) {
        const n = Number(patch.customBullets);
        if (Number.isInteger(n) && n >= 1 && n <= 20) {
          this.room.settings.customBullets = n;
        }
      }
      if (typeof patch.customGesture === 'string') {
        this.room.settings.customGesture = patch.customGesture.trim().slice(0, 40);
      }
      this._touch();
    }

    startGame(actorId) {
      this._requireHost(actorId);
      if (this.room.phase !== 'lobby') {
        throw this._err('游戏已经在进行中');
      }
      if (this.room.players.length < MIN_PLAYERS) {
        throw this._err(
          `至少需要 ${MIN_PLAYERS} 名玩家才能开局（建议 6 人及以上）`
        );
      }

      const shuffled = shuffle(this.room.players);
      const boss = shuffled[0];
      const killer = shuffled[1];
      const civilians = shuffled.slice(2);

      for (const p of this.room.players) {
        p.alive = true;
        p.eliminatedBy = null;
        p.eliminatedRound = null;
        if (p.id === boss.id) p.role = 'boss';
        else if (p.id === killer.id) p.role = 'killer';
        else p.role = 'civilian';
      }

      const customText = this.room.settings.customGesture.trim();
      if (customText) {
        this.room.secretGesture = {
          id: 'custom',
          title: customText,
          hint: '房主自定义的接头暗语动作，请自然完成让搭档认出你',
          difficulty: '自定义',
        };
      } else {
        const prevId = this.room.secretGesture ? this.room.secretGesture.id : null;
        this.room.secretGesture = Gestures.getRandomGesture(prevId);
      }

      const autoBullets = computeAutoBullets(this.room.players.length);
      const bullets =
        this.room.settings.bulletsMode === 'custom'
          ? Math.max(1, Math.min(20, this.room.settings.customBullets))
          : autoBullets;

      const firstTarget = civilians[randomInt(civilians.length)];

      this.room.phase = 'playing';
      this.room.round = 1;
      this.room.voteRound = 0;
      this.room.initialBullets = bullets;
      this.room.bulletsLeft = bullets;
      this.room.currentTargetId = firstTarget.id;
      this.room.killerRevealed = false;
      this.room.missedPlayerIds = [];
      this.room.killerFeedback = null;
      this.room.lastKill = null;
      this.room.votes = {};
      this.room.voteResult = null;
      this.room.meetingStartedAt = null;
      this.room.winner = null;
      this.room.winReason = null;
      this.room.winSummary = '';
      this.room.history = [
        {
          type: 'round_start',
          round: 1,
          targetId: firstTarget.id,
          targetName: firstTarget.name,
          at: Date.now(),
        },
      ];
      this._touch();
    }

    shoot(actorId, targetId) {
      if (this.room.phase !== 'playing') {
        throw this._err('当前不在暗杀阶段，无法开枪');
      }
      const killer = this.room.players.find((p) => p.id === actorId);
      if (!killer || killer.role !== 'killer') {
        throw this._err('只有杀手才能开枪');
      }
      if (!killer.alive) throw this._err('你已出局，无法行动');
      if (this.room.bulletsLeft <= 0) throw this._err('没有剩余子弹了');

      const target = this.room.players.find((p) => p.id === targetId);
      if (!target) throw this._err('目标玩家不存在');
      if (!target.alive) throw this._err('该玩家已经出局');
      if (target.id === killer.id) throw this._err('不能向自己开枪');

      this.room.bulletsLeft -= 1;

      // Case 1: Friendly fire on Boss -> immediate Civilian victory
      if (target.role === 'boss') {
        target.alive = false;
        target.eliminatedBy = 'friendly_fire';
        target.eliminatedRound = this.room.round;
        this.room.killerRevealed = true;
        this.room.history.push({
          type: 'shot_boss',
          round: this.room.round,
          killerName: killer.name,
          targetName: target.name,
          bulletsLeft: this.room.bulletsLeft,
          at: Date.now(),
        });
        this._finishGame(
          'civilians',
          'killer_shot_boss',
          `笨蛋杀手「${killer.name}」一枪误杀了亲老板「${target.name}」！暗杀计划彻底崩盘，平民阵营获胜！`
        );
        return 'shot_boss';
      }

      // Case 2: Exact target hit
      if (target.id === this.room.currentTargetId) {
        target.alive = false;
        target.eliminatedBy = 'killed';
        target.eliminatedRound = this.room.round;
        this.room.killerRevealed = true;
        this.room.missedPlayerIds = [];
        this.room.killerFeedback = null;
        this.room.lastKill = {
          round: this.room.round,
          victimId: target.id,
          victimName: target.name,
          killerId: killer.id,
          killerName: killer.name,
          at: Date.now(),
        };
        this.room.history.push({
          type: 'shot_hit',
          round: this.room.round,
          killerName: killer.name,
          targetName: target.name,
          bulletsLeft: this.room.bulletsLeft,
          at: Date.now(),
        });

        const aliveCivs = this.room.players.filter(
          (p) => p.alive && p.role === 'civilian'
        );

        // Enter Showdown Voting once alive civilians <= evil + 1 (3)
        if (aliveCivs.length <= VOTE_TRIGGER_CIVILIANS) {
          this.room.phase = 'meeting';
          this.room.voteRound = 1;
          this.room.votes = {};
          this.room.voteResult = null;
          this.room.meetingStartedAt = Date.now();
          this._touch();
          return 'hit_meeting';
        }

        // Still > 3 civilians: if out of bullets, killer cannot reach showdown -> Civilians win!
        if (this.room.bulletsLeft <= 0) {
          this._finishGame(
            'civilians',
            'out_of_bullets',
            `虽然杀手「${killer.name}」击杀了「${target.name}」，但子弹已全部耗尽且场上仍有 ${aliveCivs.length} 名平民，任务失败，平民阵营获胜！`
          );
          return 'out_of_bullets';
        }

        // Otherwise, DO NOT vote yet — advance to next assassination round with a new target for Boss!
        const nextTarget = aliveCivs[randomInt(aliveCivs.length)];
        this.room.round += 1;
        this.room.currentTargetId = nextTarget.id;
        this.room.history.push({
          type: 'round_start',
          round: this.room.round,
          targetId: nextTarget.id,
          targetName: nextTarget.name,
          at: Date.now(),
        });
        this._touch();
        return 'hit_continue';
      }

      // Case 3: Missed (wrong civilian)
      if (!this.room.missedPlayerIds.includes(target.id)) {
        this.room.missedPlayerIds.push(target.id);
      }
      this.room.killerFeedback = {
        type: 'miss',
        targetId: target.id,
        targetName: target.name,
        bulletsLeft: this.room.bulletsLeft,
        at: Date.now(),
      };
      this.room.history.push({
        type: 'shot_miss',
        round: this.room.round,
        killerName: killer.name,
        targetName: target.name,
        bulletsLeft: this.room.bulletsLeft,
        at: Date.now(),
      });

      if (this.room.bulletsLeft <= 0) {
        this.room.killerRevealed = true;
        this._finishGame(
          'civilians',
          'out_of_bullets',
          `杀手「${killer.name}」打空了最后一发子弹（误射了非目标平民「${target.name}」），暗杀任务失败，平民阵营获胜！`
        );
        return 'out_of_bullets';
      }

      this._touch();
      return 'miss';
    }

    castVote(voterId, candidateId) {
      if (this.room.phase !== 'meeting') {
        throw this._err('当前不在投票阶段');
      }
      const voter = this.room.players.find((p) => p.id === voterId);
      if (!voter || !voter.alive) throw this._err('仅存活玩家可以投票');
      if (voter.role === 'killer') {
        throw this._err('杀手不参与投票');
      }
      if (candidateId !== 'skip') {
        const cand = this.room.players.find((p) => p.id === candidateId);
        if (!cand || !cand.alive) throw this._err('请选择一名存活玩家或弃票');
        if (cand.role === 'killer') {
          throw this._err('杀手不会被投出局，请投票选出你怀疑的老板');
        }
      }

      this.room.votes[voterId] = candidateId;
      const eligible = this._getEligibleVoters();
      const allVoted = eligible.every((p) => this.room.votes[p.id] !== undefined);
      if (allVoted) {
        this._resolveVotes();
        return true;
      }
      this._touch();
      return false;
    }

    forceResolveVotes(actorId) {
      this._requireHost(actorId);
      if (this.room.phase !== 'meeting') {
        throw this._err('当前不在投票阶段');
      }
      this._resolveVotes();
    }

    resolveDirectVote(actorId, candidateId) {
      this._requireHost(actorId);
      if (this.room.phase !== 'meeting') {
        throw this._err('当前不在投票阶段');
      }
      if (candidateId === 'skip' || candidateId === 'tie') {
        this._applyVoteOutcome(candidateId, null, [], []);
        return;
      }
      const chosen = this.room.players.find((p) => p.id === candidateId);
      if (!chosen || !chosen.alive) throw this._err('请选择一名存活玩家');
      if (chosen.role === 'killer') {
        throw this._err('杀手不会被投出局，请选择其他玩家');
      }
      this._applyVoteOutcome(
        'eliminated',
        chosen,
        [{ targetId: chosen.id, targetName: chosen.name, count: 1 }],
        [
          {
            voterId: 'table',
            voterName: '线下举手表决',
            targetId: chosen.id,
            targetName: chosen.name,
          },
        ]
      );
    }

    /**
     * In the showdown voting phase, a wrong vote or tie continues directly
     * to the next voting round (never returns to assassination).
     */
    nextRound(actorId) {
      this._requireHost(actorId);
      if (this.room.phase !== 'vote_result') {
        throw this._err('当前无法继续投票');
      }
      const aliveCivs = this._countAliveCivilians();
      if (aliveCivs <= EVIL_WIN_CIVILIANS) {
        this._finishGame(
          'evil',
          'civilians_defeated',
          `场上仅剩 ${aliveCivs} 名平民，已无法在投票中战胜老板，老板与杀手获胜！`
        );
        return;
      }

      this.room.voteRound = (this.room.voteRound || 1) + 1;
      this.room.phase = 'meeting';
      this.room.votes = {};
      this.room.voteResult = null;
      this.room.meetingStartedAt = Date.now();
      this._touch();
    }

    returnToLobby(actorId) {
      this._requireHost(actorId);
      this.room.phase = 'lobby';
      this.room.round = 0;
      this.room.voteRound = 0;
      this.room.secretGesture = null;
      this.room.currentTargetId = null;
      this.room.initialBullets = 0;
      this.room.bulletsLeft = 0;
      this.room.killerRevealed = false;
      this.room.missedPlayerIds = [];
      this.room.killerFeedback = null;
      this.room.lastKill = null;
      this.room.votes = {};
      this.room.voteResult = null;
      this.room.meetingStartedAt = null;
      this.room.winner = null;
      this.room.winReason = null;
      this.room.winSummary = '';
      this.room.history = [];
      for (const p of this.room.players) {
        p.role = null;
        p.alive = true;
        p.eliminatedBy = null;
        p.eliminatedRound = null;
      }
      this._touch();
    }

    getPlayerView(playerId) {
      const room = this.room;
      const me = room.players.find((p) => p.id === playerId) || null;
      const isGameOver = room.phase === 'gameover';
      const isLobby = room.phase === 'lobby';
      const killer = room.players.find((p) => p.role === 'killer') || null;
      const boss = room.players.find((p) => p.role === 'boss') || null;
      const target =
        room.players.find((p) => p.id === room.currentTargetId) || null;

      const eligibleVoters =
        room.phase === 'meeting' ? this._getEligibleVoters() : [];
      const votedIds = Object.keys(room.votes);

      const players = room.players.map((p) => {
        const base = {
          id: p.id,
          name: p.name,
          avatarColor: p.avatarColor,
          isHost: p.id === room.hostId,
          alive: p.alive,
          eliminatedBy: p.eliminatedBy,
          eliminatedRound: p.eliminatedRound,
          isRevealedKiller: Boolean(room.killerRevealed && p.role === 'killer'),
          hasVoted: room.phase === 'meeting' ? votedIds.includes(p.id) : false,
        };
        if (isGameOver) base.role = p.role;
        return base;
      });

      const view = {
        code: room.code,
        mode: room.mode,
        version: room.version,
        phase: room.phase,
        round: room.round,
        voteRound: room.voteRound,
        hostId: room.hostId,
        minPlayers: MIN_PLAYERS,
        maxPlayers: MAX_PLAYERS,
        voteTriggerCivilians: VOTE_TRIGGER_CIVILIANS,
        evilWinCivilians: EVIL_WIN_CIVILIANS,
        settings: {
          ...room.settings,
          autoBullets: computeAutoBullets(room.players.length),
        },
        players,
        aliveCount: room.players.filter((p) => p.alive).length,
        aliveCiviliansCount: isLobby
          ? Math.max(0, room.players.length - 2)
          : this._countAliveCivilians(),
        initialBullets: room.initialBullets,
        killerRevealed: room.killerRevealed,
        revealedKiller:
          room.killerRevealed && killer
            ? { id: killer.id, name: killer.name }
            : null,
        lastKill: room.lastKill,
        meeting:
          room.phase === 'meeting'
            ? {
                voteRound: room.voteRound || 1,
                startedAt: room.meetingStartedAt,
                votedCount: votedIds.length,
                totalVoters: eligibleVoters.length,
                eligibleVoterIds: eligibleVoters.map((v) => v.id),
                canVote: Boolean(me && eligibleVoters.some((v) => v.id === me.id)),
                myVote: me ? room.votes[me.id] || null : null,
              }
            : null,
        voteResult: room.voteResult,
        me: me
          ? {
              id: me.id,
              name: me.name,
              isHost: me.id === room.hostId,
              alive: me.alive,
              role: isLobby ? null : me.role,
            }
          : null,
        secrets: null,
        gameover: null,
      };

      if (!isLobby && !isGameOver && me) {
        if (me.role === 'boss') {
          view.secrets = {
            role: 'boss',
            gesture: room.secretGesture,
            currentTarget: target
              ? { id: target.id, name: target.name, avatarColor: target.avatarColor }
              : null,
          };
        } else if (me.role === 'killer') {
          view.secrets = {
            role: 'killer',
            gesture: room.secretGesture,
            bulletsLeft: room.bulletsLeft,
            initialBullets: room.initialBullets,
            missedPlayerIds: [...room.missedPlayerIds],
            lastFeedback: room.killerFeedback,
          };
        } else {
          view.secrets = { role: 'civilian' };
        }
      }

      if (isGameOver) {
        view.gameover = {
          winner: room.winner,
          winReason: room.winReason,
          winSummary: room.winSummary,
          gesture: room.secretGesture,
          bulletsLeft: room.bulletsLeft,
          initialBullets: room.initialBullets,
          boss: boss ? { id: boss.id, name: boss.name } : null,
          killer: killer ? { id: killer.id, name: killer.name } : null,
          history: room.history,
        };
      }

      return view;
    }

    _resolveVotes() {
      const counts = new Map();
      const ballots = [];

      for (const [voterId, targetId] of Object.entries(this.room.votes)) {
        const voter = this.room.players.find((p) => p.id === voterId);
        const target =
          targetId === 'skip'
            ? null
            : this.room.players.find((p) => p.id === targetId);
        counts.set(targetId, (counts.get(targetId) || 0) + 1);
        ballots.push({
          voterId,
          voterName: voter ? voter.name : '未知',
          targetId,
          targetName: targetId === 'skip' ? '弃票' : target ? target.name : '未知',
        });
      }

      const tally = Array.from(counts.entries())
        .map(([targetId, count]) => {
          const p =
            targetId === 'skip'
              ? null
              : this.room.players.find((pl) => pl.id === targetId);
          return {
            targetId,
            targetName: targetId === 'skip' ? '弃票' : p ? p.name : '未知',
            count,
          };
        })
        .sort((a, b) => b.count - a.count);

      let outcome = 'skip';
      let eliminated = null;

      if (tally.length > 0) {
        const maxVotes = tally[0].count;
        const topEntries = tally.filter((t) => t.count === maxVotes);
        if (topEntries.length > 1) {
          outcome = 'tie';
        } else if (topEntries[0].targetId === 'skip') {
          outcome = 'skip';
        } else {
          const chosen = this.room.players.find(
            (p) => p.id === topEntries[0].targetId
          );
          if (chosen && chosen.alive && chosen.role !== 'killer') {
            outcome = 'eliminated';
            eliminated = chosen;
          }
        }
      }

      this._applyVoteOutcome(outcome, eliminated, tally, ballots);
    }

    _applyVoteOutcome(outcome, eliminated, tally, ballots) {
      const resultRecord = {
        round: this.room.round,
        voteRound: this.room.voteRound || 1,
        outcome,
        eliminatedId: eliminated ? eliminated.id : null,
        eliminatedName: eliminated ? eliminated.name : null,
        eliminatedWasBoss: eliminated ? eliminated.role === 'boss' : false,
        tally,
        ballots,
        at: Date.now(),
      };

      this.room.voteResult = resultRecord;
      this.room.history.push({ type: 'vote_resolved', ...resultRecord });

      if (eliminated) {
        eliminated.alive = false;
        eliminated.eliminatedBy = 'voted';
        eliminated.eliminatedRound = this.room.voteRound || 1;

        if (eliminated.role === 'boss') {
          this._finishGame(
            'civilians',
            'boss_voted_out',
            `平民成功识破幕后黑手！老板「${eliminated.name}」被投票出局，平民阵营获胜！`
          );
          return;
        }

        const aliveCivs = this._countAliveCivilians();
        if (aliveCivs <= EVIL_WIN_CIVILIANS) {
          this._finishGame(
            'evil',
            'civilians_defeated',
            `平民「${eliminated.name}」被投出局！场上仅剩 ${aliveCivs} 名平民，已无法在投票中战胜老板，老板与杀手获胜！`
          );
          return;
        }
      }

      // Wrong vote (with >= 2 civilians still left) or tie/skip -> show result then continue voting!
      this.room.phase = 'vote_result';
      this._touch();
    }

    _finishGame(winner, winReason, winSummary) {
      this.room.phase = 'gameover';
      this.room.winner = winner;
      this.room.winReason = winReason;
      this.room.winSummary = winSummary;
      this.room.killerRevealed = true;
      this._touch();
    }

    _getEligibleVoters() {
      // Killer NEVER participates in voting
      return this.room.players.filter((p) => p.alive && p.role !== 'killer');
    }

    _countAliveCivilians() {
      return this.room.players.filter((p) => p.alive && p.role === 'civilian').length;
    }

    _requireHost(actorId) {
      if (this.room.hostId !== actorId) {
        throw this._err('只有房主才能执行此操作');
      }
    }

    _sanitizeName(raw) {
      const name = String(raw || '').trim().slice(0, 14);
      if (!name) throw this._err('请输入玩家昵称');
      return name;
    }

    _touch() {
      this.room.version = (this.room.version || 0) + 1;
      this.room.updatedAt = Date.now();
    }

    _err(msg) {
      return new Error(msg);
    }
  }

  return {
    RoomEngine,
    MIN_PLAYERS,
    MAX_PLAYERS,
    VOTE_TRIGGER_CIVILIANS,
    EVIL_WIN_CIVILIANS,
    computeAutoBullets,
    generateRoomCode,
    generateId,
  };
});
