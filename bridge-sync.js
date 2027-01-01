// ============================================================================
// BRIDGE SYNC ADAPTER (FINAL - ANTI PING-PONG, AMAN REFRESH & CARDSREVEALED)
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

    reset() {
      this.lastAppliedSeq = 0;
      this.lastPublishedSig = "";
      this.publishing = false;
      this.applyingRemote = false;
      clearTimeout(this.publishCooldownTimer);
      clearTimeout(this.renderTimer);
      clearTimeout(this.botTimer);
      clearTimeout(this._botTimer);
      this.renderTimer = null;
      this.botTimer = null;
      this._botTimer = null;
      this.roomCode = null;
      this.isHost = false;
      this.ref = null;
      this.handler = null;
    },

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
      const nextSeq = Math.max(this.lastAppliedSeq + 1, baseSeq + 1, 1);
      const bidsArr = Array.isArray(base.bids)
        ? base.bids
        : Array.isArray(global.bids)
        ? global.bids
        : [];
      const revealed =
        typeof base.cardsRevealed === "boolean"
          ? base.cardsRevealed
          : Boolean(global.cardsRevealed);

      return {
        ...base,
        type: base.type || "sync",
        reason: reason || "sync",
        cardsRevealed: revealed,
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
      const targetRef = this.ref || global.fbRoomRef;
      if (!targetRef || this.publishing || this.applyingRemote) return false;
      if (
        global.suppressRemotePublish === true &&
        reason !== "phase_playing" &&
        reason !== "start_board"
      ) {
        return false;
      }

      const rawPayload =
        typeof legacyBuildFn === "function" ? legacyBuildFn("sync") : null;
      const envelope = this.buildEnvelope(reason, rawPayload);
      const lastBid =
        Array.isArray(envelope.bids) && envelope.bids.length
          ? envelope.bids[envelope.bids.length - 1]
          : null;

      const sig = JSON.stringify({
        boardNum: envelope.boardNum,
        cardsRevealed: envelope.cardsRevealed,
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
        reason === "start_board" ||
        reason === "bid_turn" ||
        reason === "contract" ||
        reason === "phase_playing" ||
        reason === "play" ||
        reason === "trick_pending" ||
        reason === "trick_done" ||
        reason === "finish" ||
        reason === "board_finished";

      if (!bypassDedup && sig === this.lastPublishedSig) return false;

      this.publishing = true;
      clearTimeout(this.publishCooldownTimer);

      try {
        if (typeof global.stateSeq === "number") {
          global.stateSeq = envelope.seq;
        }
        this.lastAppliedSeq = Math.max(this.lastAppliedSeq, envelope.seq);
        this.lastPublishedSig = sig;

        if (typeof targetRef.child === "function") {
          targetRef.child("state").set(envelope);
        } else if (typeof legacyPushFn === "function") {
          legacyPushFn(reason);
        }
        return true;
      } finally {
        this.publishCooldownTimer = setTimeout(() => {
          this.publishing = false;
        }, 70);
      }
    },

    applyRemote(cloudState, legacyApplyFn) {
      if (!cloudState || typeof cloudState !== "object") return false;
      const seq = this.readSeq(cloudState);
      const boardChanged =
        cloudState.boardNum != null &&
        global.boardNum != null &&
        cloudState.boardNum !== global.boardNum;
      const phaseChanged =
        cloudState.phase != null &&
        global.phase != null &&
        cloudState.phase !== global.phase;
      const revealedChanged =
        typeof cloudState.cardsRevealed === "boolean" &&
        cloudState.cardsRevealed !== Boolean(global.cardsRevealed);
      const bidsLenRemote = Array.isArray(cloudState.bids)
        ? cloudState.bids.length
        : 0;
      const bidsLenLocal = Array.isArray(global.bids) ? global.bids.length : 0;

      if (
        !boardChanged &&
        !phaseChanged &&
        !revealedChanged &&
        bidsLenRemote < bidsLenLocal &&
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
        return true;
      } finally {
        global.suppressRemotePublish = false;
        setTimeout(() => {
          this.applyingRemote = false;
        }, 40);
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
    if (this.applyingRemote) return;

        const val = snap && typeof snap.val === "function" ? snap.val() : null;
        if (!val) return;
        if (val.seats) this.mergeSeatsFromRemote(val.seats);
        if (val.state) this.applyRemote(val.state, legacyApplyFn);
        else if (this.isHost) this.publish("room_init", legacyPushFn, legacyBuildFn);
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
        const targetRef = this.ref || global.fbRoomRef;
        if (!targetRef || this.publishing || this.applyingRemote) return;
        if (typeof global.pushCloudState === "function") {
          global.pushCloudState(reason);
        }
      }, 200);
    }
  };

  global.BridgeSync = BridgeSync;
})(window);
