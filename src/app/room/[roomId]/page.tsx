"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import ConnectionNotice from "@/components/ConnectionNotice";
import DebugPanel from "@/components/DebugPanel";
import HandDeck from "@/components/HandDeck";
import JoinModal, { type SeatChoice } from "@/components/JoinModal";
import PokerTable from "@/components/PokerTable";
import RecapModal from "@/components/RecapModal";
import TopBar from "@/components/TopBar";
import { cardHotkey, DEFAULT_DECK_ID, getDeck, isDeckId } from "@/config/decks";
import { canonicalRoomId, parseRoomId, roomLabel } from "@/config/room";
import { rememberRoom } from "@/lib/lastRoom";
import { readJson, writeJson } from "@/lib/storage";
import { useTenant } from "@/lib/tenant";
import type { Identity } from "@/lib/types";
import { useRoom } from "@/lib/useRoom";

/** My seat at this table, for this tab: what a refresh sits me back down with. */
const seatKey = (roomId: string) => `pp:${roomId}`;

export default function RoomPage() {
  const params = useParams<{ roomId: string }>();
  const router = useRouter();
  const { brand } = useTenant();
  const typed = params?.roomId ?? "";
  const roomId = canonicalRoomId(typed, brand.id);

  // One table, one address - whatever spelling the link came with.
  useEffect(() => {
    if (typed !== roomId) router.replace(`/room/${roomId}${window.location.search}`);
  }, [typed, roomId, router]);

  // A room is brand-qualified. A link into another brand's room isn't ours to open.
  if (parseRoomId(roomId).brandId !== brand.id) {
    return (
      <main className="flex h-[100dvh] flex-col items-center justify-center gap-4 px-4 text-center">
        <h1 className="text-lg font-extrabold">This table belongs to another team</h1>
        <p className="max-w-sm text-sm text-white/60">
          You&rsquo;re signed in to {brand.name}. Ask whoever sent the link for an invite, or pick one of your own tables.
        </p>
        <Link href="/" className="rounded-lg bg-gold px-5 py-2 font-extrabold text-black transition hover:brightness-110">
          Go to the lobby
        </Link>
      </main>
    );
  }
  // Keyed, so nothing of one table can linger at the next.
  return <Table key={roomId} roomId={roomId} />;
}

function Table({ roomId }: { roomId: string }) {
  const router = useRouter();
  const { brand, profile, userId, updateProfile } = useTenant();

  const [me, setMe] = useState<Identity | null>(null);
  const [ready, setReady] = useState(false); // storage read, avoids a modal flash
  const [debug, setDebug] = useState(false);
  const [recapOpen, setRecapOpen] = useState(false);
  const [editingSeat, setEditingSeat] = useState(false);

  // Name and role are chosen per room and kept for a refresh. The id is always
  // the signed-in account: a seat stored by whoever used this tab before me is
  // theirs, not mine.
  useEffect(() => {
    setDebug(new URLSearchParams(window.location.search).has("debug"));
    const saved = readJson<Identity>("session", seatKey(roomId));
    const mine = saved?.id === userId && !!saved.name && (saved.role === "player" || saved.role === "spectator");
    setMe(mine ? { id: userId, name: saved.name, avatarSeed: saved.avatarSeed ?? "", role: saved.role } : null);
    setReady(true);
    rememberRoom(roomId);
  }, [roomId, userId]);

  // The deck a brand-new room opens with. An existing one keeps its own.
  const [newRoomDeck] = useState(() => {
    const wanted = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("deck");
    return isDeckId(wanted) ? wanted : DEFAULT_DECK_ID;
  });

  const room = useRoom(roomId, me, brand.id, newRoomDeck);
  const { players, revealed, loaded, link, canControl, myVote, deckId, recap } = room;
  const deck = getDeck(deckId);
  const roomName = roomLabel(roomId);

  // The handler reads the current round through a ref, so it is registered once
  // instead of on every change at the table.
  const live = useRef({ room, me });
  live.current = { room, me };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { room, me } = live.current;
      // Holding a key down is one press, not thirty rounds.
      if (!me || !room.loaded || e.repeat || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
      const el = e.target instanceof Element ? e.target : null;
      if (el?.closest("input, textarea, select, [contenteditable], dialog") || document.querySelector("dialog[open]")) return;

      if (e.key === "Enter" || e.key === " ") {
        // On a focused button or link these belong to that button.
        if (!room.canControl || el?.closest("button, a")) return;
        e.preventDefault();
        if (room.revealed) room.reset();
        else room.reveal();
        return;
      }
      if (me.role === "spectator" || room.revealed) return;
      if (e.key === "Escape") {
        if (room.myVote) room.vote(room.myVote);
        return;
      }
      const card = getDeck(room.deckId).cards.find((_, i) => cardHotkey(i) === e.key);
      if (card) {
        e.preventDefault();
        room.vote(card);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // If the name or avatar changed, remember it on the profile so it's the
  // default next time too.
  const join = (data: SeatChoice) => {
    const seat: Identity = { ...data, id: userId };
    writeJson("session", seatKey(roomId), seat);
    setMe(seat);
    setEditingSeat(false);
    if (data.name !== profile.display_name || data.avatarSeed !== profile.avatar_seed) {
      updateProfile({ display_name: data.name, avatar_seed: data.avatarSeed });
    }
  };

  const showRecap = useCallback(() => setRecapOpen(true), []);
  const editSeat = useCallback(() => setEditingSeat(true), []);

  return (
    <main className="flex h-[100dvh] flex-col overflow-hidden">
      <TopBar
        brand={brand}
        roomId={roomId}
        roomName={roomName}
        deckName={deck.name}
        playerCount={players.length}
        link={me ? link : "connecting"}
        recapCount={recap.length}
        onShowRecap={showRecap}
        onEditSeat={me ? editSeat : undefined}
      />

      <div className="table-area min-h-0 flex-1 p-1.5 sm:px-6 sm:py-3">
        <PokerTable
          brand={brand}
          players={players}
          story={room.story}
          deckId={deckId}
          revealed={revealed}
          results={room.results}
          meId={me?.id ?? ""}
          canControl={canControl}
          animateReveal={room.animateReveal}
          facilitatorId={room.facilitatorId}
          winnerIds={room.winnerIds}
          deadline={room.deadline}
          onReveal={room.reveal}
          onReset={room.reset}
          onStory={room.setStory}
          onDeck={room.setDeck}
          onStartTimer={room.startTimer}
          onCancelTimer={room.stopTimer}
        />
      </div>

      <HandDeck
        deck={deck}
        myVote={myVote}
        disabled={revealed || !loaded}
        spectator={me?.role === "spectator"}
        onPick={room.vote}
      />

      <ConnectionNotice link={me ? link : "connecting"} votePending={room.votePending} />
      {debug && <DebugPanel meId={me?.id ?? ""} view={room} />}

      {ready && (!me || editingSeat) && (
        <JoinModal
          roomName={roomName}
          seated={!!me}
          initial={me ?? { name: profile.display_name ?? "", avatarSeed: profile.avatar_seed ?? "", role: "player" }}
          onJoin={join}
          onCancel={() => (me ? setEditingSeat(false) : router.push("/"))}
        />
      )}

      {recapOpen && (
        <RecapModal roomName={roomName} entries={recap} onClose={() => setRecapOpen(false)} onClear={room.clearRecap} />
      )}
    </main>
  );
}
