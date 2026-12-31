package vn.penguin;

import org.junit.jupiter.api.Test;
import java.util.*;
import static org.junit.jupiter.api.Assertions.*;

class GameEngineTest {
    final GameEngine engine = new GameEngine();
    @Test void deterministicPlacement() {
        var a = List.of(new GameEngine.Body("a"), new GameEngine.Body("b"));
        var b = List.of(new GameEngine.Body("a"), new GameEngine.Body("b"));
        engine.arrange(a, new Random(7)); engine.arrange(b, new Random(7));
        assertEquals(a.getFirst().x, b.getFirst().x); assertEquals(185.6, Math.hypot(a.getFirst().x, a.getFirst().y), 1e-8);
    }
    @Test void coincidentCentersAndChainStayFinite() {
        var bodies = List.of(new GameEngine.Body("a"), new GameEngine.Body("b"), new GameEngine.Body("c"));
        engine.launch(bodies.getFirst(), new GameEngine.Aim(1, 0, 1));
        for (int i = 0; i < 180; i++) engine.step(bodies, 320);
        for (var b : bodies) { assertTrue(Double.isFinite(b.x)); assertTrue(Double.isFinite(b.vx)); }
    }
    @Test void headOnCollisionBounces() {
        var a = new GameEngine.Body("a"); var b = new GameEngine.Body("b");
        a.x = -18; b.x = 18; a.vx = 100; b.vx = -100;
        engine.step(List.of(a, b), 320); assertTrue(a.vx < 0); assertTrue(b.vx > 0);
    }
    @Test void simultaneousFallAndShrink() {
        var a = new GameEngine.Body("a"); var b = new GameEngine.Body("b"); a.x = 321; b.x = -321;
        assertEquals(2, engine.eliminate(List.of(a, b), 320).size()); assertFalse(a.alive); assertFalse(b.alive);
        a.alive = b.alive = true; a.x = 310; b.x = -310;
        assertEquals(2, engine.eliminate(List.of(a, b), 300).size());
    }
    @Test void outwardShotFallsAndZeroStays() {
        var b = new GameEngine.Body("a"); b.x = 185.6; engine.launch(b, new GameEngine.Aim(1, 0, 1));
        for (int i = 0; i < 180; i++) engine.step(List.of(b), 320);
        assertFalse(b.alive);
        var c = new GameEngine.Body("c"); engine.launch(c, new GameEngine.Aim(0, 0, 0));
        engine.step(List.of(c), 320); assertEquals(0, c.x); assertTrue(engine.stopped(List.of(c)));
    }
    @Test void rejectsInvalidInputAndTies() {
        assertThrows(IllegalArgumentException.class, () -> new GameEngine.Aim(Double.NaN, 0, 1));
        assertThrows(IllegalArgumentException.class, () -> new GameEngine.Aim(0, 0, 1));
        assertThrows(IllegalArgumentException.class, () -> new GameEngine.Aim(1, 0, 2));
        assertEquals(2, engine.closest(List.of(new GameEngine.Body("a"), new GameEngine.Body("b"))).size());
    }
    @Test void deterministicSpawnSameSeedSameCrateBlackIceAndWind() {
        var bodies = List.of(new GameEngine.Body("a"), new GameEngine.Body("b"));
        bodies.getFirst().x = 100; bodies.get(1).x = -100;
        var c1 = engine.spawnCrate(new Random(42), 2, 320, bodies, List.of());
        var c2 = engine.spawnCrate(new Random(42), 2, 320, bodies, List.of());
        assertEquals(c1, c2);
        assertTrue(Set.of("HEAVY_FISH", "ICE_CLEATS", "SNOW_BOMB").contains(c1.kind()));
        assertEquals(GameEngine.CRATE_RADIUS, c1.radius());
        assertTrue(Math.hypot(c1.x(), c1.y()) <= GameEngine.CRATE_SPAWN_MAX_RADIUS_RATIO * 320 + 1e-9);
        for (var b : bodies) assertTrue(Math.hypot(c1.x() - b.x, c1.y() - b.y) >= GameEngine.BODY_RADIUS + GameEngine.CRATE_RADIUS - 1e-9);
        assertEquals(engine.spawnBlackIce(new Random(7), 300), engine.spawnBlackIce(new Random(7), 300));
        var ice = engine.spawnBlackIce(new Random(7), 300);
        assertEquals(GameEngine.BLACK_ICE_RADIUS, ice.radius());
        assertTrue(Math.hypot(ice.x(), ice.y()) <= .65 * 300 + 1e-9);
        assertEquals(engine.spawnWind(new Random(9)), engine.spawnWind(new Random(9)));
        var wind = engine.spawnWind(new Random(9));
        assertEquals(GameEngine.GUST_ACCEL, wind.strength());
        assertEquals(1, Math.hypot(wind.dx(), wind.dy()), 1e-9);
        assertEquals(GameEngine.seedFor("m1", 2, "crate"), GameEngine.seedFor("m1", 2, "crate"));
        assertNotEquals(GameEngine.seedFor("m1", 2, "crate"), GameEngine.seedFor("m1", 3, "crate"));
        assertTrue(GameEngine.seededRandom("m1", 2, "crate").nextLong() == GameEngine.seededRandom("m1", 2, "crate").nextLong());
    }
    @Test void heavyFishMassChangesCollisionOutcome() {
        var na = new GameEngine.Body("a"); na.x = -18; na.vx = 100;
        var nb = new GameEngine.Body("b"); nb.x = 18; nb.vx = -100;
        engine.step(List.of(na, nb), 320);
        var ha = new GameEngine.Body("a"); ha.x = -18; ha.vx = 100; ha.buff = "HEAVY_FISH";
        var hb = new GameEngine.Body("b"); hb.x = 18; hb.vx = -100;
        assertEquals(GameEngine.HEAVY_FISH_MASS_MULTIPLIER, GameEngine.massOf(ha));
        engine.step(List.of(ha, hb), 320);
        assertTrue(na.vx < 0 && nb.vx > 0);
        assertTrue(ha.vx < 0 && hb.vx > 0);
        assertTrue(Math.abs(ha.vx) < Math.abs(na.vx)); // heavy body rebounds slower
        assertTrue(hb.vx > nb.vx); // light partner is knocked away faster
    }
    @Test void cratePickupSetsBuffUntilNextRound() {
        var b = new GameEngine.Body("a");
        var crates = new ArrayList<>(List.of(new GameEngine.Crate("c1", "HEAVY_FISH", 0, 0, GameEngine.CRATE_RADIUS)));
        var effects = engine.step(List.of(b), 320, crates, null, null, 2);
        assertTrue(crates.isEmpty());
        assertEquals("HEAVY_FISH", b.buff); assertEquals(3, b.buffUntilRound);
        assertTrue(effects.stream().anyMatch(e -> e.kind().equals("CRATE_PICKUP")));
    }
    @Test void iceCleatsLaunchFactorAndExtraDrag() {
        var cleatLaunch = new GameEngine.Body("a"); cleatLaunch.buff = "ICE_CLEATS";
        engine.launch(cleatLaunch, new GameEngine.Aim(1, 0, 1));
        assertEquals(620 * GameEngine.ICE_CLEATS_LAUNCH_FACTOR, cleatLaunch.vx, 1e-9);
        assertEquals(1, cleatLaunch.roundPower, 0.0);
        var a = new GameEngine.Body("a"); a.x = -100; a.vx = 100; a.buff = "ICE_CLEATS";
        var b = new GameEngine.Body("b"); b.x = 100; b.vx = 100;
        for (int i = 0; i < 60; i++) engine.step(List.of(a, b), 10000);
        assertTrue(a.vx < b.vx); assertTrue(a.x < b.x);
    }
    @Test void blackIceAppliesLessDrag() {
        var iced = new GameEngine.Body("a"); iced.vx = 100;
        var plain = new GameEngine.Body("b"); plain.vx = 100;
        var ice = new GameEngine.BlackIce(0, 0, GameEngine.BLACK_ICE_RADIUS);
        for (int i = 0; i < 60; i++) { engine.step(List.of(iced), 10000, List.of(), ice, null, 1); engine.step(List.of(plain), 10000); }
        assertTrue(iced.vx > plain.vx); assertTrue(iced.x > plain.x);
    }
    @Test void windAcceleratesBody() {
        var b = new GameEngine.Body("a");
        var wind = new GameEngine.Wind(1, 0, GameEngine.GUST_ACCEL);
        for (int i = 0; i < 60; i++) engine.step(List.of(b), 10000, List.of(), null, wind, 1);
        assertTrue(b.vx > 0); assertTrue(b.x > 10);
    }
    @Test void snowBombPushesOthersAndCoincidentCenterStaysFinite() {
        var picker = new GameEngine.Body("a");
        var victim = new GameEngine.Body("b"); victim.x = 50;
        var far = new GameEngine.Body("c"); far.x = 200;
        var crates = new ArrayList<>(List.of(new GameEngine.Crate("c1", "SNOW_BOMB", 0, 0, GameEngine.CRATE_RADIUS)));
        var effects = engine.step(List.of(picker, victim, far), 320, crates, null, null, 2);
        assertTrue(crates.isEmpty());
        assertTrue(effects.stream().anyMatch(e -> e.kind().equals("BOMB_BLAST")));
        assertTrue(picker.vx > victim.vx && victim.vx > 0); assertEquals(0, far.vx);
        assertTrue(Double.isFinite(picker.vx) && Double.isFinite(victim.vx));

        var a = new GameEngine.Body("a"); var b = new GameEngine.Body("b");
        var crates2 = new ArrayList<>(List.of(new GameEngine.Crate("c2", "SNOW_BOMB", 0, 0, GameEngine.CRATE_RADIUS)));
        var effects2 = engine.step(List.of(a, b), 320, crates2, null, null, 2);
        assertTrue(crates2.isEmpty());
        assertTrue(effects2.stream().anyMatch(e -> e.kind().equals("BOMB_BLAST")));
        assertTrue(a.vx < 0 && b.vx > 0);
        for (var body : List.of(a, b)) { assertTrue(Double.isFinite(body.x)); assertTrue(Double.isFinite(body.vx)); }
    }
    @Test void dashClashOnlyWhenBothPowerAtLeastPointEightHeadOn() {
        var a = new GameEngine.Body("a"); a.x = -18; a.vx = 200; a.roundPower = .9;
        var b = new GameEngine.Body("b"); b.x = 18; b.vx = -200; b.roundPower = .9;
        var c = new GameEngine.Body("c"); c.x = 60;
        var effects = engine.step(List.of(a, b, c), 320);
        assertTrue(effects.stream().anyMatch(e -> e.kind().equals("DASH_CLASH")));
        assertTrue(c.vx > 50); // shockwave reaches the third body within 120 of the midpoint

        var a2 = new GameEngine.Body("a"); a2.x = -18; a2.vx = 200; a2.roundPower = .9;
        var b2 = new GameEngine.Body("b"); b2.x = 18; b2.vx = -200; b2.roundPower = .5;
        var effects2 = engine.step(List.of(a2, b2), 320);
        assertFalse(effects2.stream().anyMatch(e -> e.kind().equals("DASH_CLASH")));
        assertTrue(effects2.stream().anyMatch(e -> e.kind().equals("COLLISION")));
    }
}
