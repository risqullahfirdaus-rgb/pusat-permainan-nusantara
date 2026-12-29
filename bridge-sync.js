// ============================================================================
// BAGIAN 1: BRIDGE SYNC ADAPTER (BARU - TANPA MENGUBAH LOGIKA LAMA)
// ============================================================================
(function (global) {
  "use strict";

  const BridgeSync = {
    lastAppliedSeq: 0,
    publishing: false,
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

    publish(reason, legacyPushFn, legacyBuildFn) {
      if (!this.ref || this.publishing) return false;
      if (typeof global.suppressRemotePublish === "boolean" && global.suppressRemotePublish) {
        return false;
      }

      const rawPayload =
        typeof legacyBuildFn === "function" ? legacyBuildFn("sync") : null;
      const envelope = this.buildEnvelope(reason, rawPayload);

      this.publishing = true;
      try {
        if (typeof global.stateSeq === "number") {
          global.stateSeq = envelope.stateSeq;
        }
        this.lastAppliedSeq = Math.max(this.lastAppliedSeq, envelope.stateSeq);

        // Tulis state & seats secara atomik di node room agar tidak parsial
        const updates = { state: envelope };
        if (global.roomState && global.roomState.seatOwners && global.SEATS) {
          const seatsObj = {};
          for (const s of global.SEATS) {
            const clientId = global.roomState.seatOwners[s] || "";
            const name = (global.roomState.players && global.roomState.players[s]) || "";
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
        setTimeout(() => {
          this.publishing = false;
        }, 60);
      }
    },

    applyRemote(cloudState, legacyApplyFn) {
      if (!cloudState || typeof cloudState !== "object") return false;
      const seq = this.readSeq(cloudState);

      // Izinkan reset board baru (boardNum berubah) walau seq sempat lebih kecil
      const boardChanged =
        cloudState.boardNum != null &&
        global.boardNum != null &&
        cloudState.boardNum !== global.boardNum;

      if (!boardChanged && seq > 0 && seq < this.lastAppliedSeq) {
        return false;
      }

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
        if (typeof global.render === "function") global.render();
        if (typeof global.kickBotTurnIfNeeded === "function") {
          global.kickBotTurnIfNeeded();
        }
        return true;
      } finally {
        global.suppressRemotePublish = false;
      }
    },

    attach(roomRef, code, isHost, legacyApplyFn, legacyPushFn, legacyBuildFn) {
      this.detach();
      this.roomCode = code;
      this.isHost = Boolean(isHost);
      this.ref = roomRef;
      this.lastAppliedSeq = 0;

      if (!roomRef || typeof roomRef.on !== "function") return;

      this.handler = (snap) => {
        if (this.publishing) return;
        const val = snap && typeof snap.val === "function" ? snap.val() : null;
        if (!val) return;

        if (val.seats && global.roomState && global.SEATS) {
          const nextOwners = { N: "", E: "", S: "", W: "" };
          const nextPlayers = { N: "", E: "", S: "", W: "" };
          for (const s of global.SEATS) {
            const entry = val.seats[s];
            if (entry && entry.clientId) {
              nextOwners[s] = entry.clientId;
              if (entry.name) nextPlayers[s] = entry.name;
            }
          }
          global.roomState.seatOwners = nextOwners;
          global.roomState.players = nextPlayers;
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
      this.ref = null;
      this.handler = null;
    },
  
  publishBotSafe(reason = "bot_sync") {
      clearTimeout(this._botTimer);
      this._botTimer = setTimeout(() => {
        if (!this.ref) return;
        const prevPublish = this.publishing;
        this.publishing = false;
        try {
          if (typeof global.pushCloudState === "function") {
            global.pushCloudState(reason);
          }
        } finally {
          this.publishing = prevPublish;
        }
      }, 120);
    },
};
  global.BridgeSync = BridgeSync;
})(window);
