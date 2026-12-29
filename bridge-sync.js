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
      return Number(state.seq ?? state.stateSeq ?? state.revision ?? 0) || 0;
    },

        buildEnvelope(reason, legacyPayload) {
      const base =
        legacyPayload && typeof legacyPayload === "object"
          ? { ...legacyPayload }
          : {};

      const baseSeq =
        Number(base.seq ?? base.stateSeq ?? global.stateSeq ?? 0) || 0;
      const nextSeq = Math.max(this.lastAppliedSeq + 1, baseSeq + 1, baseSeq);
      const bidsArr = Array.isArray(base.bids)
        ? base.bids
        : Array.isArray(global.bids)
        ? global.bids
        : [];

      return {
        ...base,
        type: base.type || "sync",
        reason: reason || "sync",
        senderId:
          base.senderId ??
          (global.roomState && global.roomState.clientId) ??
          null,
        seq: nextSeq,
        stateSeq: nextSeq,
        updatedAt: Date.now(),
        hands: base.hands ?? global.hands ?? null,
        boardNum: base.boardNum ?? global.boardNum ?? null,
        dealer: base.dealer ?? global.dealer ?? null,
        phase: base.phase ?? global.phase ?? null,
        turn: base.turn ?? global.turn ?? null,
        bidTurn: base.bidTurn ?? global.bidTurn ?? null,
        bids: bidsArr,
        contract: base.contract ?? global.contract ?? null,
        trick: Array.isArray(base.trick)
          ? base.trick
          : Array.isArray(global.trick)
          ? global.trick
          : [],
        pendingWinner: base.pendingWinner ?? global.pendingWinner ?? null,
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
      const lastBid =
        Array.isArray(envelope.bids) && envelope.bids.length
          ? envelope.bids[envelope.bids.length - 1]
          : null;

      const sig = JSON.stringify({
        boardNum: envelope.boardNum,
        phase: envelope.phase,
        turn: envelope.turn,
        bidTurn: envelope.bidTurn,
        bidCount: Array.isArray(envelope.bids) ? envelope.bids.length : 0,
        lastBid,
        trickCount: Array.isArray(envelope.trick) ? envelope.trick.length : 0,
        pendingWinner: envelope.pendingWinner
          ? envelope.pendingWinner.trickNumber
          : null,
        tricksNS: envelope.tricksNS,
        tricksEW: envelope.tricksEW,
        finalizedCount: envelope.finalizedTrickNumbers.length
      });

      const bypassDedup =
        reason === "room_init" ||
        reason === "deal" ||
        reason === "bid_turn" ||
        reason === "contract" ||
        reason === "play" ||
        reason === "finish" ||
        reason === "board_finished";

      if (!bypassDedup && sig === this.lastPublishedSig) {
        return false;
      }

      this.publishing = true;
      clearTimeout(this.publishCooldownTimer);

      try {
        if (typeof global.stateSeq === "number") {
          global.stateSeq = envelope.seq;
        }
        this.lastAppliedSeq = Math.max(this.lastAppliedSeq, envelope.seq);
        this.lastPublishedSig = sig;

        const updates = { state: envelope };
        if (global.roomState && global.roomState.seatOwners && global.SEATS) {
          const seatsObj = {};
          for (const s of global.SEATS) {
            const clientId = global.roomState.seatOwners[s] || "";
            const name =
              (global.roomState.players && global.roomState.players[s]) || "";
            if (clientId || name) {
              seatsObj[s] = {
                clientId,
                name,
                seat: s,
                locked: Boolean(clientId)
              };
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
        }, 90);
      }
    },

        applyRemote(cloudState, legacyApplyFn) {
      if (!cloudState || typeof cloudState !== "object") return false;
      const seq = this.readSeq(cloudState);
      const boardChanged =
        cloudState.boardNum != null &&
        global.boardNum != null &&
        cloudState.boardNum !== global.boardNum;
      const bidsLenRemote = Array.isArray(cloudState.bids)
        ? cloudState.bids.length
        : 0;
      const bidsLenLocal = Array.isArray(global.bids) ? global.bids.length : 0;

      if (
        !boardChanged &&
        bidsLenRemote <= bidsLenLocal &&
        seq > 0 &&
        seq < this.lastAppliedSeq
      ) {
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
        this.scheduleBotKick(200);
        return true;
      } finally {
        global.suppressRemotePublish = false;
        setTimeout(() => {
          this.applyingRemote = false;
        }, 50);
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
