import type { RoomApi } from "./roomApi";
import { seatedVotes } from "./roomState";
import { request, supabase } from "./supabase";
import type { Identity, RoomRow, SeatRow, Votes } from "./types";

/**
 * The room API for a database that has not had migration 0005 yet. Same
 * behaviour as far as the old schema allows; what only the database can
 * guarantee (chips after a lost seat, votes refused after the reveal, the
 * server's clock) comes with the migration. Delete this file, and the switch in
 * roomApi.ts, once every environment is migrated.
 */
export function legacyRoomApi(roomId: string, brandId: string, me: Identity, deckId: string): RoomApi {
  const rooms = () => supabase.from("rooms");
  const seats = () => supabase.from("participants");
  const patch = (label: string, values: Partial<RoomRow>, rev?: number) => {
    const update = rooms().update(values).eq("id", roomId);
    // Naming the round keeps a double click or a stale tab from touching the next.
    return request<RoomRow | null>(label, (rev === undefined ? update : update.eq("rev", rev)).select().maybeSingle());
  };
  const revealedVotes = async (): Promise<Votes> =>
    Object.fromEntries(
      (
        await request<{ player_id: string; value: string }[]>(
          "revealed_votes",
          supabase.rpc("revealed_votes", { p_room_id: roomId })
        )
      ).map((v) => [v.player_id, v.value])
    );

  const takeSeat = async () => {
    await request(
      "create room",
      rooms().upsert({ id: roomId, deck_id: deckId, brand_id: brandId }, { onConflict: "id", ignoreDuplicates: true })
    );
    await request(
      "take seat",
      seats().upsert(
        {
          room_id: roomId,
          player_id: me.id,
          brand_id: brandId,
          name: me.name,
          avatar_seed: me.avatarSeed,
          role: me.role,
        },
        { onConflict: "room_id,player_id" }
      )
    );
  };
  const beat = () => request("heartbeat", supabase.rpc("heartbeat", { p_room_id: roomId }));
  const read = async () => {
    const [room, roster] = await Promise.all([
      request<RoomRow | null>("load room", rooms().select("*").eq("id", roomId).maybeSingle()),
      request<SeatRow[]>("load seats", seats().select("*").eq("room_id", roomId)),
    ]);
    return { room, roster };
  };

  return {
    sync: async (claim) => {
      if (claim) await takeSeat();
      await beat();
      let { room, roster } = await read();
      let reseated = false;
      if (!room || !roster.some((s) => s.player_id === me.id)) {
        reseated = !claim;
        await takeSeat();
        await beat();
        ({ room, roster } = await read());
      }
      if (!room) throw new Error("This table belongs to another team");
      if (room.revealed) room.results = seatedVotes(await revealedVotes(), roster);
      return { now: null, room, seats: roster, reseated };
    },
    vote: async (rev, card) => {
      if (card === null) await request("clear vote", supabase.rpc("clear_vote", { p_room_id: roomId }));
      else
        await request(
          "cast vote",
          supabase.rpc("cast_vote", { p_room_id: roomId, p_value: card, p_round_rev: rev })
        );
      const mine = await request<unknown[]>(
        "set has_voted",
        seats()
          .update({ has_voted: card !== null, voted_rev: rev })
          .eq("room_id", roomId)
          .eq("player_id", me.id)
          .select("player_id")
      );
      return mine.length > 0;
    },
    reveal: (rev) => patch("reveal", { revealed: true, deadline: null }, rev),
    newRound: (rev) => patch("new round", { revealed: false, rev: rev + 1, deadline: null }, rev),
    setTimer: (rev, seconds) =>
      patch(
        "set timer",
        { deadline: seconds === null ? null : new Date(Date.now() + seconds * 1000).toISOString() },
        rev
      ),
    expireTimer: (rev) => patch("reveal", { revealed: true, deadline: null }, rev),
    setStory: (story) => patch("set story", { story }),
    setDeck: (rev, id) => patch("set deck", { deck_id: id, revealed: false, rev: rev + 1, deadline: null }, rev),
    revealedVotes,
    awardChips: (count) => request("award chips", supabase.rpc("award_chips", { p_room_id: roomId, p_delta: count })),
    awardIsIdempotent: false,
    checksTimer: false,
    // Deleting the seat here would also delete its chips on every refresh; the
    // 40s sweep frees it instead.
    leave: () => {},
  };
}
