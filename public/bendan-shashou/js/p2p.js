(function (root) {
  'use strict';

  const PEER_PREFIX = 'bendan-shashou-v1-';
  const PEER_CDN_URLS = [
    'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js',
    'https://cdn.jsdelivr.net/npm/peerjs@1.5.4/dist/peerjs.min.js',
  ];

  const HOST_BACKUP_KEY = 'bendan_p2p_host_backup_v1';
  const GUEST_BACKUP_KEY = 'bendan_p2p_guest_backup_v1';

  let peerJsPromise = null;
  function loadPeerJs() {
    if (typeof root.Peer === 'function') return Promise.resolve(root.Peer);
    if (peerJsPromise) return peerJsPromise;

    peerJsPromise = new Promise((resolve, reject) => {
      let idx = 0;
      function tryNext() {
        if (idx >= PEER_CDN_URLS.length) {
          peerJsPromise = null;
          reject(
            new Error(
              '无法加载 P2P 联机组件（可能是离线状态或网络受限），建议改用「单机传阅模式」离线游玩。'
            )
          );
          return;
        }
        const script = document.createElement('script');
        script.src = PEER_CDN_URLS[idx++];
        script.async = true;
        script.onload = () => {
          if (typeof root.Peer === 'function') resolve(root.Peer);
          else tryNext();
        };
        script.onerror = () => {
          script.remove();
          tryNext();
        };
        document.head.appendChild(script);
      }
      tryNext();
    });

    return peerJsPromise;
  }

  // Screen Wake Lock helper so host phone does not sleep mid-game
  let wakeLockSentinel = null;
  async function acquireWakeLock() {
    try {
      if (navigator.wakeLock && !wakeLockSentinel) {
        wakeLockSentinel = await navigator.wakeLock.request('screen');
        wakeLockSentinel.addEventListener('release', () => {
          wakeLockSentinel = null;
        });
      }
    } catch (_) {}
  }

  async function releaseWakeLock() {
    try {
      if (wakeLockSentinel) {
        await wakeLockSentinel.release();
        wakeLockSentinel = null;
      }
    } catch (_) {}
  }

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && wakeLockSentinel === null && activeHostTransport) {
      acquireWakeLock();
    }
  });

  let activeHostTransport = null;

  /**
   * 1. WebRTC P2P Host Transport (runs authoritative RoomEngine in host's browser)
   */
  class PeerHostTransport {
    constructor(engine, onState, onStatus, onError) {
      this.kind = 'p2p-host';
      this.engine = engine;
      this.code = engine.room.code;
      this.playerId = engine.getHostId();
      this.onState = onState;
      this.onStatus = onStatus;
      this.onError = onError;
      this.peer = null;
      this.conns = new Map(); // peerId -> { conn, playerId }
      this.destroyed = false;
    }

    async start() {
      const PeerCtor = await loadPeerJs();
      this.onStatus('正在建立 P2P 房间...');
      await acquireWakeLock();
      activeHostTransport = this;

      return new Promise((resolve, reject) => {
        const peerId = PEER_PREFIX + this.code;
        const peer = new PeerCtor(peerId, {
          debug: 0,
          config: {
            iceServers: [
              { urls: 'stun:stun.l.google.com:19302' },
              { urls: 'stun:stun1.l.google.com:19302' },
              { urls: 'stun:stun.cloudflare.com:3478' },
            ],
          },
        });
        this.peer = peer;

        let opened = false;
        const timeout = setTimeout(() => {
          if (!opened) {
            peer.destroy();
            reject(new Error('连接 P2P 信令超时，请检查网络或改用单机传阅模式'));
          }
        }, 12000);

        peer.on('open', () => {
          opened = true;
          clearTimeout(timeout);
          this.onStatus('P2P 主机在线 · 屏幕常亮已开启');
          this._saveBackup();
          this._emitAll();
          resolve(this.engine.getPlayerView(this.playerId));
        });

        peer.on('connection', (conn) => {
          this._attachConn(conn);
        });

        peer.on('disconnected', () => {
          if (this.destroyed) return;
          this.onStatus('信令断开，正在重连...');
          try {
            peer.reconnect();
          } catch (_) {}
        });

        peer.on('error', (err) => {
          if (!opened) {
            clearTimeout(timeout);
            const msg =
              err && err.type === 'unavailable-id'
                ? '房间号恰好冲突，请重试创建'
                : 'P2P 网络连接失败，可切换流量或改用单机传阅模式';
            reject(new Error(msg));
            return;
          }
          if (this.onError) {
            this.onError('P2P 连接波动，正在尝试恢复...');
          }
        });
      });
    }

    _attachConn(conn) {
      conn.on('data', (msg) => {
        if (!msg || typeof msg !== 'object') return;
        this._handleGuestMessage(conn, msg);
      });
      conn.on('close', () => {
        this.conns.delete(conn.peer);
      });
    }

    _handleGuestMessage(conn, msg) {
      const reply = (payload) => {
        try {
          if (conn.open) conn.send(payload);
        } catch (_) {}
      };

      try {
        if (msg.type === 'join') {
          const player = this.engine.findOrRejoinPlayer(msg.name, msg.playerId);
          this.conns.set(conn.peer, { conn, playerId: player.id });
          reply({
            type: 'joined',
            reqId: msg.reqId,
            playerId: player.id,
            code: this.code,
            state: this.engine.getPlayerView(player.id),
          });
          this._saveBackup();
          this._emitAll();
          return;
        }

        const entry = this.conns.get(conn.peer);
        const actorId = (entry && entry.playerId) || msg.playerId;
        if (!actorId) throw new Error('未识别的玩家身份，请重新加入');

        const result = this._execAction(actorId, msg.action, msg.payload || {});
        reply({
          type: 'ack',
          reqId: msg.reqId,
          ok: true,
          result,
          state: this.engine.getPlayerView(actorId),
        });
      } catch (err) {
        reply({
          type: 'ack',
          reqId: msg.reqId,
          ok: false,
          error: err.message || '操作失败',
        });
      }
    }

    async dispatch(action, payload) {
      const result = this._execAction(this.playerId, action, payload || {});
      return {
        result,
        state: this.engine.getPlayerView(this.playerId),
      };
    }

    _execAction(actorId, action, payload) {
      let result = null;
      if (action === 'leave') {
        this.engine.removePlayer(actorId, actorId, true);
      } else if (action === 'kick') {
        this.engine.removePlayer(actorId, payload.targetId, false);
      } else if (action === 'settings') {
        this.engine.updateSettings(actorId, payload.settings || {});
      } else if (action === 'start') {
        this.engine.startGame(actorId);
      } else if (action === 'shoot') {
        result = this.engine.shoot(actorId, payload.targetId);
      } else if (action === 'vote') {
        result = this.engine.castVote(actorId, payload.candidateId);
      } else if (action === 'resolve-votes') {
        this.engine.forceResolveVotes(actorId);
      } else if (action === 'next-round') {
        this.engine.nextRound(actorId);
      } else if (action === 'lobby') {
        this.engine.returnToLobby(actorId);
      } else {
        throw new Error('未知操作');
      }
      this._saveBackup();
      this._emitAll();
      return result;
    }

    _emitAll() {
      const hostView = this.engine.getPlayerView(this.playerId);
      if (this.onState) this.onState(hostView);

      for (const [peerId, entry] of this.conns.entries()) {
        if (!entry.conn || !entry.conn.open) continue;
        const guestView = this.engine.getPlayerView(entry.playerId);
        try {
          entry.conn.send({ type: 'state', state: guestView });
        } catch (_) {
          this.conns.delete(peerId);
        }
      }
    }

    _saveBackup() {
      try {
        sessionStorage.setItem(
          HOST_BACKUP_KEY,
          JSON.stringify(this.engine.toSnapshot())
        );
      } catch (_) {}
    }

    destroy() {
      this.destroyed = true;
      if (activeHostTransport === this) activeHostTransport = null;
      releaseWakeLock();
      try {
        sessionStorage.removeItem(HOST_BACKUP_KEY);
      } catch (_) {}
      for (const { conn } of this.conns.values()) {
        try {
          conn.send({ type: 'closed' });
          conn.close();
        } catch (_) {}
      }
      this.conns.clear();
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
        this.peer = null;
      }
    }
  }

  /**
   * 2. WebRTC P2P Guest Transport (connects to host's browser)
   */
  class PeerGuestTransport {
    constructor(code, playerName, savedPlayerId, onState, onStatus, onError, onClosed) {
      this.kind = 'p2p-guest';
      this.code = String(code || '').trim().toUpperCase();
      this.playerName = playerName;
      this.playerId = savedPlayerId || null;
      this.onState = onState;
      this.onStatus = onStatus;
      this.onError = onError;
      this.onClosed = onClosed;
      this.peer = null;
      this.conn = null;
      this.pending = new Map();
      this.reqSeq = 1;
      this.destroyed = false;
    }

    async start() {
      const PeerCtor = await loadPeerJs();
      this.onStatus('正在连接房主手机...');

      return new Promise((resolve, reject) => {
        const peer = new PeerCtor({
          debug: 0,
          config: {
            iceServers: [
              { urls: 'stun:stun.l.google.com:19302' },
              { urls: 'stun:stun1.l.google.com:19302' },
              { urls: 'stun:stun.cloudflare.com:3478' },
            ],
          },
        });
        this.peer = peer;

        let settled = false;
        const timeout = setTimeout(() => {
          if (!settled) {
            settled = true;
            this.destroy();
            reject(
              new Error(
                '连接房主超时：请确认房间号正确且房主手机停留在页面上（如遇校园/公司网限制可切换流量）'
              )
            );
          }
        }, 12000);

        peer.on('open', () => {
          const conn = peer.connect(PEER_PREFIX + this.code, { reliable: true });
          this.conn = conn;

          conn.on('open', () => {
            const reqId = this.reqSeq++;
            this.pending.set(reqId, {
              resolve: (msg) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                this.playerId = msg.playerId;
                this._saveBackup();
                this.onStatus('已直连房主手机');
                if (this.onState) this.onState(msg.state);
                resolve({ playerId: msg.playerId, state: msg.state });
              },
              reject: (err) => {
                if (settled) return;
                settled = true;
                clearTimeout(timeout);
                reject(err);
              },
            });
            conn.send({
              type: 'join',
              reqId,
              name: this.playerName,
              playerId: this.playerId,
            });
          });

          conn.on('data', (msg) => this._onData(msg));

          conn.on('close', () => {
            if (this.destroyed) return;
            this.onStatus('与房主断开，请确认房主屏幕未锁屏');
            if (this.onError) this.onError('与房主连接中断，请稍候或重新加入');
          });

          conn.on('error', () => {
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              reject(new Error('无法连接到该房间，请检查房间号或网络'));
            }
          });
        });

        peer.on('error', (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timeout);
            const msg =
              err && err.type === 'peer-unavailable'
                ? '找不到该房间，请核对 4 位房间号并确认房主在线'
                : 'P2P 网络连接失败，请切换流量或使用单机传阅模式';
            reject(new Error(msg));
          }
        });
      });
    }

    _onData(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'closed') {
        if (this.onClosed) this.onClosed();
        return;
      }
      if (msg.type === 'state') {
        if (this.onState) this.onState(msg.state);
        return;
      }
      if ((msg.type === 'joined' || msg.type === 'ack') && msg.reqId) {
        const waiter = this.pending.get(msg.reqId);
        if (waiter) {
          this.pending.delete(msg.reqId);
          if (msg.type === 'joined' || msg.ok) waiter.resolve(msg);
          else waiter.reject(new Error(msg.error || '操作失败'));
        }
      }
    }

    dispatch(action, payload) {
      if (!this.conn || !this.conn.open) {
        return Promise.reject(new Error('与房主连接已断开，请确认房主在线'));
      }
      return new Promise((resolve, reject) => {
        const reqId = this.reqSeq++;
        const timer = setTimeout(() => {
          this.pending.delete(reqId);
          reject(new Error('等待房主响应超时'));
        }, 8000);
        this.pending.set(reqId, {
          resolve: (msg) => {
            clearTimeout(timer);
            if (msg.state && this.onState) this.onState(msg.state);
            resolve({ result: msg.result, state: msg.state });
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        this.conn.send({
          type: 'action',
          reqId,
          playerId: this.playerId,
          action,
          payload: payload || {},
        });
      });
    }

    _saveBackup() {
      try {
        sessionStorage.setItem(
          GUEST_BACKUP_KEY,
          JSON.stringify({
            code: this.code,
            playerId: this.playerId,
            playerName: this.playerName,
          })
        );
      } catch (_) {}
    }

    destroy() {
      this.destroyed = true;
      try {
        sessionStorage.removeItem(GUEST_BACKUP_KEY);
      } catch (_) {}
      if (this.conn) {
        try {
          this.conn.close();
        } catch (_) {}
        this.conn = null;
      }
      if (this.peer) {
        try {
          this.peer.destroy();
        } catch (_) {}
        this.peer = null;
      }
    }
  }

  /**
   * 3. Offline BroadcastChannel Transport (for docs/sandbox.html zero-server multi-phone testing!)
   */
  class SandboxHostTransport {
    constructor(engine, onState) {
      this.kind = 'sandbox-host';
      this.engine = engine;
      this.code = engine.room.code;
      this.playerId = engine.getHostId();
      this.onState = onState;
      this.channel = new BroadcastChannel('bendan_sandbox_' + this.code);
      this.channel.onmessage = (evt) => this._onMsg(evt.data);
    }

    start() {
      this._broadcastState();
      return Promise.resolve(this.engine.getPlayerView(this.playerId));
    }

    _onMsg(msg) {
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'hello') {
        this._broadcastState();
        return;
      }
      if (msg.type === 'action') {
        try {
          const result = this._exec(msg.playerId, msg.action, msg.payload || {});
          this.channel.postMessage({
            type: 'ack',
            reqId: msg.reqId,
            ok: true,
            result,
            targetPlayerId: msg.playerId,
            state: this.engine.getPlayerView(msg.playerId),
          });
        } catch (err) {
          this.channel.postMessage({
            type: 'ack',
            reqId: msg.reqId,
            ok: false,
            error: err.message,
            targetPlayerId: msg.playerId,
          });
        }
      }
    }

    async dispatch(action, payload) {
      const result = this._exec(this.playerId, action, payload || {});
      return { result, state: this.engine.getPlayerView(this.playerId) };
    }

    _exec(actorId, action, payload) {
      let result = null;
      if (action === 'kick') this.engine.removePlayer(actorId, payload.targetId, false);
      else if (action === 'settings') this.engine.updateSettings(actorId, payload.settings || {});
      else if (action === 'start') this.engine.startGame(actorId);
      else if (action === 'shoot') result = this.engine.shoot(actorId, payload.targetId);
      else if (action === 'vote') result = this.engine.castVote(actorId, payload.candidateId);
      else if (action === 'resolve-votes') this.engine.forceResolveVotes(actorId);
      else if (action === 'next-round') this.engine.nextRound(actorId);
      else if (action === 'lobby') this.engine.returnToLobby(actorId);
      this._broadcastState();
      return result;
    }

    _broadcastState() {
      if (this.onState) this.onState(this.engine.getPlayerView(this.playerId));
      for (const p of this.engine.room.players) {
        if (p.id === this.playerId) continue;
        this.channel.postMessage({
          type: 'state',
          targetPlayerId: p.id,
          state: this.engine.getPlayerView(p.id),
        });
      }
    }

    destroy() {
      this.channel.close();
    }
  }

  class SandboxGuestTransport {
    constructor(code, playerId, onState) {
      this.kind = 'sandbox-guest';
      this.code = code;
      this.playerId = playerId;
      this.onState = onState;
      this.pending = new Map();
      this.reqSeq = 1;
      this.channel = new BroadcastChannel('bendan_sandbox_' + this.code);
      this.channel.onmessage = (evt) => {
        const msg = evt.data;
        if (!msg || msg.targetPlayerId !== this.playerId) return;
        if (msg.type === 'state' && this.onState) this.onState(msg.state);
        if (msg.type === 'ack' && msg.reqId) {
          const w = this.pending.get(msg.reqId);
          if (w) {
            this.pending.delete(msg.reqId);
            if (msg.ok) w.resolve(msg);
            else w.reject(new Error(msg.error || '操作失败'));
          }
        }
      };
    }

    start() {
      this.channel.postMessage({ type: 'hello', playerId: this.playerId });
      return Promise.resolve();
    }

    dispatch(action, payload) {
      return new Promise((resolve, reject) => {
        const reqId = `${this.playerId}-${this.reqSeq++}`;
        const timer = setTimeout(() => {
          this.pending.delete(reqId);
          reject(new Error('沙盒同步超时'));
        }, 4000);
        this.pending.set(reqId, {
          resolve: (msg) => {
            clearTimeout(timer);
            if (msg.state && this.onState) this.onState(msg.state);
            resolve({ result: msg.result, state: msg.state });
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          },
        });
        this.channel.postMessage({
          type: 'action',
          reqId,
          playerId: this.playerId,
          action,
          payload: payload || {},
        });
      });
    }

    destroy() {
      this.channel.close();
    }
  }

  root.BendanTransport = {
    PeerHostTransport,
    PeerGuestTransport,
    SandboxHostTransport,
    SandboxGuestTransport,
    HOST_BACKUP_KEY,
    GUEST_BACKUP_KEY,
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
