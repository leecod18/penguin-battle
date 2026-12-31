package vn.penguin;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import java.time.*;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class RoomServiceTest {
    static final class FakeClock extends Clock {
        long now = 100000;
        public ZoneId getZone() { return ZoneOffset.UTC; }
        public Clock withZone(ZoneId zone) { return this; }
        public Instant instant() { return Instant.ofEpochMilli(now); }
    }
    static class Peer implements RoomService.Peer {
        final List<Map<String, Object>> messages = new ArrayList<>(); boolean closed;
        public String id() { return Integer.toHexString(hashCode()); }
        @SuppressWarnings("unchecked") public void send(Object message) { messages.add((Map<String, Object>) message); }
        public void close() { closed = true; }
        Map<String, Object> last(String type) { return messages.stream().filter(m -> type.equals(m.get("type"))).reduce((a,b) -> b).orElseThrow(); }
    }
    final FakeClock clock = new FakeClock();
    final RoomService service = new RoomService(clock, new Random(42));
    final ObjectMapper mapper = new ObjectMapper();
    final Peer a = new Peer(), b = new Peer();
    int requests;
    void cmd(Peer peer, String type, Object... fields) {
        Map<String, Object> c = new HashMap<>(); c.put("type", type); c.put("requestId", "r" + ++requests);
        for (int i = 0; i < fields.length; i += 2) c.put((String)fields[i], fields[i+1]);
        service.command(peer, mapper.valueToTree(c));
    }
    RoomService.Room join() {
        cmd(a, "CREATE", "name", "An"); String code = (String)a.last("WELCOME").get("code");
        cmd(b, "JOIN", "code", code, "name", "Bình"); return service.rooms.get(code);
    }
    @SuppressWarnings("unchecked") Map<String, Object> statePlayer(Peer peer, String id) {
        return ((List<Map<String, Object>>) peer.last("STATE").get("players")).stream()
            .filter(p -> id.equals(p.get("id"))).findFirst().orElseThrow();
    }
    /** Stationary-body round driver: AIMING deadline -> MOVING (immediately stopped) -> RESOLVING deadline -> next AIMING. */
    void advanceOneRound(RoomService.Room r) {
        clock.now = r.deadline + 100; service.tick();
        if (r.phase.equals("RESOLVING")) { clock.now = r.deadline; service.tick(); }
    }
    @Test void hostAuthorityNamesAndPrivateSnapshots() throws Exception {
        var r = join(); cmd(b, "START"); assertEquals("NOT_HOST", b.last("ERROR").get("errorCode"));
        Peer c = new Peer(); cmd(c, "JOIN", "code", r.code, "name", "  an "); assertEquals("DUPLICATE_NAME", c.last("ERROR").get("errorCode"));
        cmd(a, "START"); assertEquals("AIMING", r.phase);
        String json = mapper.writeValueAsString(a.last("STATE")); assertFalse(json.contains("resumeToken")); assertFalse(json.contains("\"dx\"")); assertFalse(json.contains("aims"));
        cmd(c, "JOIN", "code", r.code, "name", "C"); assertEquals("IN_PROGRESS", c.last("ERROR").get("errorCode"));
    }
    @Test void latestAimDeadlineAndDefaultStanding() {
        var r = join(); cmd(a, "START");
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", 1);
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", -1, "dy", 0, "power", .5);
        assertEquals(.5, r.aims.get(r.players.getFirst().id).power());
        clock.now = r.deadline;
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", 1);
        assertEquals("AIM_CLOSED", a.last("ERROR").get("errorCode")); service.tick();
        assertEquals(-310, r.players.getFirst().body.vx); assertEquals(0, r.players.get(1).body.vx);
    }
    @Test void resumeReplacesSocketExpiryTransfersHostAndCleansRoom() {
        var r = join(); String token = (String)a.last("WELCOME").get("resumeToken");
        service.disconnected(a); clock.now += 5000;
        Peer replacement = new Peer(); cmd(replacement, "RESUME", "code", r.code, "resumeToken", token);
        assertEquals(a.last("WELCOME").get("playerId"), replacement.last("WELCOME").get("playerId"));
        service.disconnected(a); assertSame(replacement, r.players.getFirst().peer);
        Peer second = new Peer(); cmd(second, "RESUME", "code", r.code, "resumeToken", token); assertTrue(replacement.closed);
        service.disconnected(second); clock.now += 15000; service.tick();
        assertEquals(r.players.getFirst().id, r.hostId); assertSame(b, r.players.getFirst().peer);
        service.disconnected(b); clock.now += 15000; service.tick(); assertTrue(service.rooms.isEmpty());
    }
    @Test void stationaryGameEndsAndRematchRejectsStaleMatch() {
        var r = join();
        for (int match = 0; match < 3; match++) {
            cmd(a, "START"); String old = r.matchId;
            for (int tick = 0; tick < 1500 && !r.phase.equals("FINISHED"); tick++) { clock.now += 100; service.tick(); }
            assertEquals("FINISHED", r.phase); assertTrue(r.round <= 15); assertTrue(r.draw);
            cmd(a, "REMATCH"); assertEquals("LOBBY", r.phase); assertNull(r.matchId); assertTrue(r.aims.isEmpty());
            assertTrue(r.players.stream().allMatch(p -> p.body.alive && p.body.x == 0 && p.body.vx == 0));
            cmd(a, "START"); cmd(a, "AIM", "matchId", old, "round", 1, "dx", 0, "dy", 0, "power", 0);
            assertEquals("STALE_AIM", a.last("ERROR").get("errorCode"));
            // Finish current match to exercise three complete rematches.
            r.players.forEach(p -> p.body.alive = false); clock.now = r.deadline + 100; service.tick();
            cmd(a, "REMATCH");
        }
    }
    @Test void movingLeaveDefersWinnerAndRoomsAreIsolated() {
        var r = join(); Peer c = new Peer(); cmd(c, "CREATE", "name", "C"); assertEquals(2, service.rooms.size());
        cmd(a, "START"); clock.now = r.deadline; service.tick(); assertEquals("MOVING", r.phase);
        cmd(b, "LEAVE"); assertEquals("MOVING", r.phase);
        clock.now += 20; service.tick(); assertEquals("FINISHED", r.phase); assertFalse(r.draw);
        assertEquals("LOBBY", c.last("STATE").get("phase"));
    }
    @Test void namesNormalizeUnicodeCapacityAndInvalidInputs() {
        cmd(a, "CREATE", "name", "  BÌNH  "); var r = service.rooms.values().iterator().next();
        cmd(b, "JOIN", "code", r.code, "name", "bi\u0300nh"); assertEquals("DUPLICATE_NAME", b.last("ERROR").get("errorCode"));
        cmd(b, "JOIN", "code", r.code, "name", ""); assertEquals("INVALID_NAME", b.last("ERROR").get("errorCode"));
        for (int i = 0; i < 7; i++) cmd(new Peer(), "JOIN", "code", r.code, "name", "P" + i);
        cmd(b, "JOIN", "code", r.code, "name", "Ninth"); assertEquals("ROOM_FULL", b.last("ERROR").get("errorCode"));
        assertEquals(8, r.players.stream().map(p -> p.number).distinct().count());
        cmd(a, "START");
        cmd(a, "AIM", "matchId", r.matchId, "round", 4294967297L, "dx", 1, "dy", 0, "power", 1);
        assertEquals("STALE_AIM", a.last("ERROR").get("errorCode")); assertTrue(r.aims.isEmpty());
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 0, "dy", 0, "power", 1);
        assertEquals("INVALID_AIM", a.last("ERROR").get("errorCode"));
        cmd(a, "AIM", "matchId", r.matchId, "round", 2, "dx", 1, "dy", 0, "power", 1);
        assertEquals("STALE_AIM", a.last("ERROR").get("errorCode")); assertTrue(r.aims.isEmpty());
    }
    @Test void centerTieFinishesExactlyByRoundFifteenAndShrinkDrawsSimultaneously() {
        var r = join(); cmd(a, "START");
        for (var p : r.players) { p.body.x = 0; p.body.y = 0; }
        // Isolate the pre-existing exact-tie/shrink logic from the new round-5 hazards: a common wind
        // drift (however small) would legitimately break the exact centre symmetry this test asserts.
        // Hazard generation itself is covered by crateCadenceCapHazardsFromRound5AndRematchClearsArena.
        for (int i = 0; i < 1100 && !r.phase.equals("FINISHED"); i++) { r.wind = null; r.blackIce = null; clock.now += 100; service.tick(); }
        assertEquals("FINISHED", r.phase); assertEquals(15, r.round); assertTrue(r.draw);
        cmd(a, "REMATCH"); cmd(a, "START");
        r.players.getFirst().body.x = 310; r.players.getFirst().body.y = 0;
        r.players.get(1).body.x = -310; r.players.get(1).body.y = 0;
        clock.now = r.deadline + 20; service.tick(); assertEquals("RESOLVING", r.phase);
        clock.now = r.deadline; service.tick(); assertEquals("FINISHED", r.phase); assertTrue(r.draw);
    }
    @Test void uniqueWinIncrementsWinsAndMatchesPlayedExactlyOnce() {
        var r = join(); cmd(a, "START");
        assertEquals(0, a.last("STATE").get("matchesPlayed"));
        assertEquals(13, a.last("STATE").get("seriesLength"));
        assertEquals(13, RoomService.SERIES_LENGTH);
        var winner = r.players.getFirst();
        r.players.get(1).body.alive = false;
        clock.now = r.deadline + 100; service.tick();
        assertEquals("FINISHED", r.phase); assertEquals(winner.id, r.winnerId); assertFalse(r.draw);
        assertEquals(1, r.matchesPlayed); assertEquals(1, winner.wins); assertEquals(0, winner.draws);
        assertEquals(0, r.players.get(1).wins); assertEquals(0, r.players.get(1).draws);
        assertEquals(1, a.last("STATE").get("matchesPlayed"));
        assertEquals(1, statePlayer(a, winner.id).get("wins"));
        assertEquals(0, statePlayer(a, winner.id).get("draws"));
        assertEquals(0, statePlayer(a, r.players.get(1).id).get("wins"));
        // Repeated tick paths after FINISHED must not double-count the finished match.
        clock.now += 5000; service.tick(); service.tick();
        assertEquals(1, r.matchesPlayed); assertEquals(1, winner.wins); assertEquals(0, winner.draws);
        assertEquals(1, a.last("STATE").get("matchesPlayed"));
        assertEquals(1, statePlayer(a, winner.id).get("wins"));
    }
    @Test void closestTieDrawIncrementsDrawsAndZeroAliveDrawIncrementsNobody() {
        var r = join(); cmd(a, "START");
        // Direct setup for the final-round closest-tie path; resolution still goes through tick().
        r.players.getFirst().body.x = 100; r.players.getFirst().body.y = 0;
        r.players.get(1).body.x = -100; r.players.get(1).body.y = 0;
        r.round = 15;
        clock.now = r.deadline + 100; service.tick(); assertEquals("RESOLVING", r.phase);
        assertEquals(0, r.matchesPlayed);
        clock.now = r.deadline; service.tick();
        assertEquals("FINISHED", r.phase); assertTrue(r.draw); assertNull(r.winnerId);
        assertEquals(1, r.matchesPlayed);
        assertTrue(r.players.stream().allMatch(p -> p.wins == 0 && p.draws == 1));
        assertEquals(1, statePlayer(a, r.players.getFirst().id).get("draws"));
        clock.now += 5000; service.tick(); service.tick();
        assertEquals(1, r.matchesPlayed);
        assertTrue(r.players.stream().allMatch(p -> p.wins == 0 && p.draws == 1));

        // Below 13 matches REMATCH preserves standings; START re-arms counting for the new match.
        cmd(a, "REMATCH"); assertEquals("LOBBY", r.phase); assertEquals(1, r.matchesPlayed);
        cmd(a, "START");
        r.players.forEach(p -> p.body.alive = false);
        clock.now = r.deadline + 100; service.tick();
        assertEquals("FINISHED", r.phase); assertTrue(r.draw); assertNull(r.winnerId);
        assertEquals(2, r.matchesPlayed);
        assertTrue(r.players.stream().allMatch(p -> p.wins == 0 && p.draws == 1));
    }
    @Test void standingsResetOnlyOnRematchAfterThirteenMatches() {
        var r = join(); var first = r.players.getFirst();
        for (int played = 1; played <= 13; played++) {
            cmd(a, "START"); assertEquals("AIMING", r.phase);
            assertEquals(played - 1, r.matchesPlayed); // START preserves prior standings before the cap.
            r.players.get(1).body.alive = false;
            clock.now = r.deadline + 100; service.tick();
            assertEquals("FINISHED", r.phase); assertEquals(first.id, r.winnerId);
            assertEquals(played, r.matchesPlayed); assertEquals(played, first.wins);
            clock.now += 2000; service.tick(); // repeated ticks must not recount this match
            assertEquals(played, r.matchesPlayed); assertEquals(played, first.wins);
            cmd(a, "REMATCH"); assertEquals("LOBBY", r.phase);
            if (played < 13) {
                assertEquals(played, r.matchesPlayed); assertEquals(played, first.wins);
            } else {
                assertEquals(0, r.matchesPlayed); assertEquals(0, first.wins); assertEquals(0, first.draws);
                assertEquals(0, a.last("STATE").get("matchesPlayed"));
                assertEquals(13, a.last("STATE").get("seriesLength"));
                assertEquals(0, statePlayer(a, first.id).get("wins"));
                assertEquals(0, statePlayer(a, first.id).get("draws"));
            }
        }
        // The new series counts from zero: START resets the per-match guard for the next finish.
        cmd(a, "START");
        r.players.get(1).body.alive = false;
        clock.now = r.deadline + 100; service.tick();
        assertEquals("FINISHED", r.phase);
        assertEquals(1, r.matchesPlayed); assertEquals(1, first.wins);
    }
    @Test void chargeLevelsFromValidAimOnlyAndStateHidesRawAim() throws Exception {
        var r = join(); cmd(a, "START");
        var first = r.players.getFirst(); var second = r.players.get(1);
        assertEquals(0, statePlayer(a, first.id).get("chargeLevel"));
        assertEquals(0, statePlayer(b, second.id).get("chargeLevel"));
        assertEquals(List.of(), a.last("STATE").get("crates"));
        assertTrue(a.last("STATE").containsKey("blackIce") && a.last("STATE").get("blackIce") == null);
        assertTrue(a.last("STATE").containsKey("wind") && a.last("STATE").get("wind") == null);
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", .2);
        assertEquals(1, statePlayer(a, first.id).get("chargeLevel"));
        assertEquals(1, statePlayer(b, first.id).get("chargeLevel")); // prompt broadcast reaches the other peer
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", .4);
        assertEquals(2, statePlayer(a, first.id).get("chargeLevel"));
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", .8);
        assertEquals(3, statePlayer(a, first.id).get("chargeLevel"));
        cmd(a, "AIM", "matchId", r.matchId, "round", 2, "dx", 0, "dy", 0, "power", 0);
        assertEquals("STALE_AIM", a.last("ERROR").get("errorCode"));
        assertEquals(3, statePlayer(a, first.id).get("chargeLevel")); // stale aim changes nothing
        cmd(a, "AIM", "matchId", "wrong-match", "round", 1, "dx", 0, "dy", 0, "power", 0);
        assertEquals("STALE_AIM", a.last("ERROR").get("errorCode"));
        assertEquals(3, statePlayer(a, first.id).get("chargeLevel"));
        String json = mapper.writeValueAsString(b.last("STATE"));
        assertFalse(json.contains("\"power\"")); assertFalse(json.contains("\"dx\"")); assertFalse(json.contains("\"dy\""));
        var exposed = statePlayer(b, first.id);
        assertFalse(exposed.containsKey("dx")); assertFalse(exposed.containsKey("dy")); assertFalse(exposed.containsKey("power"));
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 0, "dy", 0, "power", 0);
        assertEquals(0, statePlayer(a, first.id).get("chargeLevel")); // standing still resets charge
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", .79);
        assertEquals(2, statePlayer(a, first.id).get("chargeLevel"));
        clock.now = r.deadline; service.tick();
        assertEquals("MOVING", r.phase);
        assertEquals(0, statePlayer(a, first.id).get("chargeLevel"));
        assertEquals(0, statePlayer(a, second.id).get("chargeLevel"));
    }
    @Test void crateCadenceCapHazardsFromRound5AndRematchClearsArena() {
        var r = join(); cmd(a, "START");
        assertTrue(r.crates.isEmpty()); assertNull(r.blackIce); assertNull(r.wind);
        advanceOneRound(r); assertEquals(2, r.round); assertEquals("AIMING", r.phase);
        assertEquals(1, r.crates.size()); assertNull(r.blackIce); assertNull(r.wind);
        var crateState = (List<Map<String, Object>>) a.last("STATE").get("crates");
        assertEquals(1, crateState.size());
        assertTrue(Set.of("HEAVY_FISH", "ICE_CLEATS", "SNOW_BOMB").contains(crateState.getFirst().get("kind")));
        assertEquals(GameEngine.CRATE_RADIUS, crateState.getFirst().get("radius"));
        assertTrue(a.messages.stream().anyMatch(m -> "CRATE_SPAWN".equals(m.get("kind"))));
        advanceOneRound(r); assertEquals(3, r.round); assertEquals(1, r.crates.size()); assertNull(r.wind);
        advanceOneRound(r); assertEquals(4, r.round); assertEquals(2, r.crates.size()); assertNull(r.blackIce); assertNull(r.wind);
        advanceOneRound(r); assertEquals(5, r.round);
        assertEquals(2, r.crates.size()); assertNotNull(r.blackIce); assertNotNull(r.wind);
        assertEquals(GameEngine.BLACK_ICE_RADIUS, ((Map<String, Object>) a.last("STATE").get("blackIce")).get("radius"));
        assertEquals(GameEngine.GUST_ACCEL, ((Map<String, Object>) a.last("STATE").get("wind")).get("strength"));
        advanceOneRound(r); assertEquals(6, r.round); assertEquals(2, r.crates.size()); // cap: no third crate
        // Retained buff must also be cleared by REMATCH along with crates/hazards.
        var first = r.players.getFirst(); first.body.buff = "ICE_CLEATS"; first.body.buffUntilRound = 99; first.body.roundPower = .7;
        r.players.forEach(p -> p.body.alive = false);
        clock.now = r.deadline + 100; service.tick();
        assertEquals("FINISHED", r.phase); assertEquals(2, r.crates.size()); assertNotNull(r.wind);
        cmd(a, "REMATCH"); assertEquals("LOBBY", r.phase);
        assertTrue(r.crates.isEmpty()); assertNull(r.blackIce); assertNull(r.wind); assertEquals(0, r.hitStopSteps);
        assertTrue(r.players.stream().allMatch(p -> p.body.buff.equals("NONE") && p.body.buffUntilRound == 0 && p.body.roundPower == 0));
        assertEquals(List.of(), a.last("STATE").get("crates"));
        assertTrue(a.last("STATE").containsKey("wind") && a.last("STATE").get("wind") == null);
        assertEquals("NONE", statePlayer(a, first.id).get("buff"));
    }
    @Test void buffPickupLifecycleExpiresAtStartOfRoundAfterNext() {
        var r = join(); cmd(a, "START"); advanceOneRound(r);
        assertEquals(2, r.round);
        var first = r.players.getFirst();
        r.crates.clear();
        r.crates.add(new GameEngine.Crate("test-heavy", "HEAVY_FISH", first.body.x, first.body.y, GameEngine.CRATE_RADIUS));
        clock.now = r.deadline + 100; service.tick();
        assertEquals("RESOLVING", r.phase);
        assertEquals("HEAVY_FISH", first.body.buff); assertEquals(3, first.body.buffUntilRound);
        assertTrue(r.crates.isEmpty());
        assertTrue(a.messages.stream().anyMatch(m -> "CRATE_PICKUP".equals(m.get("kind"))));
        clock.now = r.deadline; service.tick();
        assertEquals(3, r.round); assertEquals("HEAVY_FISH", first.body.buff);
        assertEquals("HEAVY_FISH", statePlayer(a, first.id).get("buff"));
        advanceOneRound(r);
        assertEquals(4, r.round); assertEquals("NONE", first.body.buff); assertEquals(0, first.body.buffUntilRound);
        assertEquals("NONE", statePlayer(a, first.id).get("buff"));
        assertEquals(1, r.crates.size()); // round-4 cadence spawn after the picked-up crate was consumed
    }
    @Test void dashClashHitStopConsumesStepsWithoutPhysics() {
        var r = join(); cmd(a, "START");
        var first = r.players.getFirst(); var second = r.players.get(1);
        first.body.x = -18; first.body.y = 0; second.body.x = 18; second.body.y = 0;
        cmd(a, "AIM", "matchId", r.matchId, "round", 1, "dx", 1, "dy", 0, "power", 1);
        cmd(b, "AIM", "matchId", r.matchId, "round", 1, "dx", -1, "dy", 0, "power", 1);
        clock.now = r.deadline + 100; service.tick();
        assertEquals("MOVING", r.phase);
        assertTrue(a.messages.stream().anyMatch(m -> "DASH_CLASH".equals(m.get("kind"))));
        assertEquals(-18, first.body.x, 1e-9); assertEquals(18, second.body.x, 1e-9);
        assertEquals(1, r.hitStopSteps); // 6 hit-stop steps, 5 consumed within this tick's step budget
        double vx = first.body.vx;
        clock.now += 100; service.tick();
        assertEquals(0, r.hitStopSteps);
        assertTrue(first.body.vx < 0 && first.body.vx > vx); // physics (incl. drag) resumed after the remaining hit-stop step
        assertTrue(first.body.x < -18); assertTrue(second.body.x > 18);
    }
}
