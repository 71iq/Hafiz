// Bundled by Metro in place of @supabase/realtime-js when imported by @supabase/supabase-js
// (metro.config.js). Hafiz uses Auth, PostgREST, Storage, and Edge Functions — never Realtime
// WebSocket channels — so this preserves SupabaseClient's `this.realtime.setAuth(...)` contract
// without shipping the 41 KB WebSocket client in every web route.
export const REALTIME_LISTEN_TYPES = {
  BROADCAST: "broadcast",
  PRESENCE: "presence",
  POSTGRES_CHANGES: "postgres_changes",
  SYSTEM: "system",
};

export const REALTIME_POSTGRES_CHANGES_LISTEN_EVENT = {
  ALL: "*",
  INSERT: "INSERT",
  UPDATE: "UPDATE",
  DELETE: "DELETE",
};

export const REALTIME_PRESENCE_LISTEN_EVENTS = {
  SYNC: "sync",
  JOIN: "join",
  LEAVE: "leave",
};

export const REALTIME_SUBSCRIBE_STATES = {
  SUBSCRIBED: "SUBSCRIBED",
  TIMED_OUT: "TIMED_OUT",
  CLOSED: "CLOSED",
  CHANNEL_ERROR: "CHANNEL_ERROR",
};

export const REALTIME_CHANNEL_STATES = {
  closed: "closed",
  errored: "errored",
  joined: "joined",
  joining: "joining",
  leaving: "leaving",
};

export class RealtimeChannel {
  unsubscribe() {
    return Promise.resolve("ok");
  }
}

export class RealtimePresence {}

export class WebSocketFactory {}

export class RealtimeClient {
  channels = [];
  accessTokenValue = null;

  setAuth(token = null) {
    this.accessTokenValue = token;
    return Promise.resolve();
  }

  channel() {
    throw new Error("Supabase Realtime channels are not enabled in Hafiz");
  }

  getChannels() {
    return [];
  }

  removeChannel() {
    return Promise.resolve("ok");
  }

  removeAllChannels() {
    return Promise.resolve([]);
  }

  disconnect() {
    return Promise.resolve();
  }
}
