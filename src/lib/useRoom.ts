"use client";

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { createRoomApi, watchRoom } from "./roomApi";
import { EMPTY_VIEW, RoomSession } from "./roomSession";
import { retryLogin } from "./supabase";
import type { Identity } from "./types";

/** Tables this page is sitting at. A session that is merely being replaced (I
 *  changed my role) must not give the seat up between the two. */
const seated = new Map<string, number>();

const nothing = () => {};
const idle = {
  subscribe: () => nothing,
  getView: () => EMPTY_VIEW,
};

/**
 * React's window onto a RoomSession: opens it while I am seated, closes it when
 * I leave, and re-renders when its view changes.
 */
export function useRoom(roomId: string, me: Identity | null, brandId: string, newRoomDeckId: string) {
  const [session, setSession] = useState<RoomSession | null>(null);

  const { id, name, avatarSeed, role } = me ?? { id: "", name: "", avatarSeed: "", role: "player" as const };
  useEffect(() => {
    if (!id) return;
    const identity = { id, name, avatarSeed, role };
    const s = new RoomSession({
      roomId,
      me: identity,
      api: createRoomApi(roomId, brandId, identity, newRoomDeckId),
      watch: (feed) => watchRoom(roomId, feed),
      onWake: retryLogin,
    });
    seated.set(roomId, (seated.get(roomId) ?? 0) + 1);
    s.start();
    setSession(s);
    return () => {
      setSession(null);
      seated.set(roomId, seated.get(roomId)! - 1);
      // Decided a moment later, once we know whether another session took over.
      setTimeout(() => s.stop(!seated.get(roomId)), 0);
    };
    // The deck only matters for a room that doesn't exist yet, at the first sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomId, id, name, avatarSeed, role, brandId]);

  const source = session ?? idle;
  const view = useSyncExternalStore(source.subscribe, source.getView, () => EMPTY_VIEW);

  /** Stable for the life of the session, so memoised components stay put. */
  const actions = useMemo(
    () => ({
      vote: (card: string) => session?.vote(card),
      reveal: () => void session?.reveal(),
      reset: () => void session?.reset(),
      setStory: (text: string) => session?.setStory(text),
      setDeck: (deckId: string) => void session?.setDeck(deckId),
      startTimer: (seconds: number) => void session?.startTimer(seconds),
      stopTimer: () => void session?.stopTimer(),
      clearRecap: () => session?.clearRecap(),
    }),
    [session]
  );

  return { ...view, ...actions };
}
