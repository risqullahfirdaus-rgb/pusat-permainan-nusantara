// ============================================================================
// BRIDGE SYNC ADAPTER (STABIL - ANTI PING-PONG & AMAN SAAT REFRESH)
// ============================================================================
(function (global) {
  "use strict";

  const BridgeSync = {
    lastAppliedSeq: 0,
    lastPublishedSig: "",
    publishing: false,
    applyingRemote: false,
    publishCooldownTimer: null,
    renderTimer: null,
    botTimer: null,
    _botTimer: null,
    roomCode: null,
    isHost: false,
    ref: null,
    handler: null,

    readSeq(state) {
      if (!state || typeof state !== "object") return 0;
      return Number(state.stateSeq ?? state.seq ?? state.revision ?? 0) || 0;
    },

    buildEnvelope(reason, legacyPayload) {
      const nextSeq = Math.max(
        this.lastAppliedSeq + 1,
        Number(global.stateSeq || 0) + 1
      );
      const base =
        legacyPayload && typeof legacyPayload === "object"
          ? { ...legacyPayload }
          : {};

      return {
        ...base,
        reason: reason || "sync",
        stateSeq: nextSeq,
        updatedAt: Date.now(),
        hands: base.hands ?? global.hands ?? null,
        boardNum: base.boardNum ?? global.boardNum ?? null,
        dealer: base.dealer ?? global.dealer ?? null,
        phase: base.phase ?? global.phase ?? null,
        turn: base.turn ?? global.turn ?? null,
        bidTurn: base.bidTurn ?? global.bidTurn ?? null,
        bidHistory: Array.isArray(base.bidHistory)
          ? base.bidHistory
          : Array.isArray(global.bidHistory)
          ? global.bidHistory
          : [],
        contract: base.contract ?? global.contract ?? null,
        tricksNS: Number(base.tricksNS ?? global.tricksNS ?? 0) || 0,
        tricksEW: Number(base.tricksEW ?? global.tricksEW ?? 0) || 0,
        finalizedTrickNumbers: Array.isArray(base.finalizedTrickNumbers)
          ? base.finalizedTrickNumbers
          : Array.isArray(global.finalizedTrickNumbers)
          ? global.finalizedTrickNumbers
          : []
      };
    },

    scheduleRender() {
      if (this.renderTimer) return;
      const raf =
        typeof global.requestAnimationFrame === "function"
          ? global.requestAnimationFrame.bind(global)
          : (cb) => setTimeout(cb, 16);

      this.renderTimer = raf(() => {
        this.renderTimer = null;
        if (typeof global.render === "function") {
          global.render();
        }
      });
    },

    scheduleBotKick(delayMs = 180) {
      clearTimeout(this.botTimer);
      this.botTimer = setTimeout(() => {
        this.botTimer = null;
        if (typeof global.kickBotTurnIfNeeded === "function") {
          global.kickBotTurnIfNeeded();
        }
      }, delayMs);
    },

    publish(reason, legacyPushFn, legacyBuildFn) {
      if (!this.ref || this.publishing || this.applyingRemote) return false;
      if (global.suppressRemotePublish === true) return false;

      const rawPayload =
        typeof legacyBuildFn === "function" ? legacyBuildFn("sync") : null;
      const envelope = this.buildEnvelope(reason, rawPayload);

      const sig = JSON.stringify({
        boardNum: envelope.boardNum,
        phase: envelope.phase,
        turn: envelope.turn,
        bidTurn: envelope.bidTurn,
        bidCount: envelope.bidHistory.length,
        tricksNS: envelope.tricksNS,
        tricksEW: envelope.tricksEW,
        finalizedCount: envelope.finalizedTrickNumbers.length
      });

      if (reason !== "room_init" && sig === this.lastPublishedSig) {
        return false;
      }

      this.publishing = true;
      clearTimeout(this.publishCooldownTimer);

      try {
        if (typeof global.stateSeq === "number") {
          global.stateSeq = envelope.stateSeq;
        }
        this.lastAppliedSeq = Math.max(this.lastAppliedSeq, envelope.stateSeq);
        this.lastPublishedSig = sig;

        const updates = { state: envelope };
        if (global.roomState && global.roomState.seatOwners && global.SEATS) {
          const seatsObj = {};
          for (const s of global.SEATS) {
            const clientId = global.roomState.seatOwners[s] || "";
            const name =
              (global.roomState.players && global.roomState.players[s]) || "";
            if (clientId || name) {
              seatsObj[s] = { clientId, name };
            }
          }
          updates.seats = seatsObj;
        }

        if (typeof this.ref.update === "function") {
          this.ref.update(updates);
        } else if (typeof legacyPushFn === "function") {
          legacyPushFn(reason);
        }
        return true;
      } finally {
        this.publishCooldownTimer = setTimeout(() => {
          this.publishing = false;
        }, 180);
      }
    },

    applyRemote(cloudState, legacyApplyFn) {
      if (!cloudState || typeof cloudState !== "object") return false;
      const seq = this.readSeq(cloudState);

      const boardChanged =
        cloudState.boardNum != null &&
        global.boardNum != null &&
        cloudState.boardNum !== global.boardNum;

      if (!boardChanged && seq > 0 && seq < this.lastAppliedSeq) {
        return false;
      }

      this.applyingRemote = true;
      global.suppressRemotePublish = true;
      try {
        if (typeof legacyApplyFn === "function") {
          legacyApplyFn(cloudState);
        }
        if (seq > 0) {
          this.lastAppliedSeq = Math.max(this.lastAppliedSeq, seq);
          if (typeof global.stateSeq === "number") {
            global.stateSeq = Math.max(global.stateSeq, seq);
          }
        }
        this.scheduleRender();
        this.scheduleBotKick(220);
        return true;
      } finally {
        global.suppressRemotePublish = false;
        setTimeout(() => {
          this.applyingRemote = false;
        }, 80);
      }
    },

    mergeSeatsFromRemote(remoteSeats) {
      if (!remoteSeats || !global.roomState || !global.SEATS) return;
      const currentOwners = global.roomState.seatOwners || {};
      const currentPlayers = global.roomState.players || {};
      const nextOwners = { N: "", E: "", S: "", W: "" };
      const nextPlayers = { N: "", E: "", S: "", W: "" };

      for (const s of global.SEATS) {
        const entry = remoteSeats[s];
        if (entry && entry.clientId) {
          nextOwners[s] = entry.clientId;
          nextPlayers[s] = entry.name || currentPlayers[s] || "";
        } else if (currentOwners[s] === global.roomState.clientId) {
          // Pertahankan kursi milik client sendiri jika snapshot seats belum lengkap
          nextOwners[s] = currentOwners[s];
          nextPlayers[s] = currentPlayers[s] || "";
        } else if (entry && entry.name) {
          nextPlayers[s] = entry.name;
        }
      }

      global.roomState.seatOwners = nextOwners;
      global.roomState.players = nextPlayers;
    },

    attach(roomRef, code, isHost, legacyApplyFn, legacyPushFn, legacyBuildFn) {
      this.detach();
      this.roomCode = code;
      this.isHost = Boolean(isHost);
      this.ref = roomRef;

      if (!roomRef || typeof roomRef.on !== "function") return;

      this.handler = (snap) => {
        if (this.publishing || this.applyingRemote) return;
        const val = snap && typeof snap.val === "function" ? snap.val() : null;
        if (!val) return;

        if (val.seats) {
          this.mergeSeatsFromRemote(val.seats);
        }

        if (val.state) {
          this.applyRemote(val.state, legacyApplyFn);
        } else if (this.isHost) {
          this.publish("room_init", legacyPushFn, legacyBuildFn);
        }
      };

      roomRef.on("value", this.handler);
    },

    detach() {
      if (this.ref && this.handler && typeof this.ref.off === "function") {
        this.ref.off("value", this.handler);
      }
      clearTimeout(this.publishCooldownTimer);
      clearTimeout(this.botTimer);
      clearTimeout(this._botTimer);
      this.ref = null;
      this.handler = null;
    },

    publishBotSafe(reason = "bot_sync") {
      clearTimeout(this._botTimer);
      this._botTimer = setTimeout(() => {
        this._botTimer = null;
        if (!this.ref || this.publishing || this.applyingRemote) return;
        if (typeof global.pushCloudState === "function") {
          global.pushCloudState(reason);
        }
      }, 220);
    }
  };

  global.BridgeSync = BridgeSync;
})(window);
