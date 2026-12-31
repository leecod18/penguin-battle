package vn.penguin;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;

/** Pure fixed-step physics; coordinates are world coordinates centered on the ice. */
public final class GameEngine {
    public static final double INITIAL_RADIUS = 320, BODY_RADIUS = 18, MAX_SPEED = 620;
    public static final double DT = 1.0 / 60, DRAG = 1.7, RESTITUTION = .9;
    public static final double MIN_RADIUS = 100, SHRINK_STEP = 20, STOP_SPEED = 5, SPAWN_RADIUS_RATIO = .58;
    public static final double COLLISION_EFFECT_THRESHOLD = 60, WINNER_TIE_TOLERANCE = .01;
    public static final long AIM_MS = 5000, RESOLVE_MS = 1000, GRACE_MS = 15000;
    public static final long MOVE_MS = 3000, MOVING_BROADCAST_MS = 50, STATIC_BROADCAST_MS = 1000;
    public static final int MAX_MOVE_STEPS = (int) Math.round(MOVE_MS / 1000.0 / DT);
    public static final int MAX_ROUNDS = 15;

    // Feature 2 parameters (single place).
    public static final int CRATE_SPAWN_INTERVAL_ROUNDS = 2, MAX_ACTIVE_CRATES = 2, HAZARD_START_ROUND = 5;
    public static final double CRATE_RADIUS = 16, CRATE_SPAWN_MAX_RADIUS_RATIO = .72;
    public static final double HEAVY_FISH_MASS_MULTIPLIER = 1.6, ICE_CLEATS_DRAG_MULTIPLIER = 2.0, ICE_CLEATS_LAUNCH_FACTOR = .85;
    public static final double SNOW_BOMB_BLAST_RADIUS = 110, SNOW_BOMB_IMPULSE = 360;
    public static final double BLACK_ICE_RADIUS = 75, BLACK_ICE_DRAG_FACTOR = .5, GUST_ACCEL = 65;
    public static final double DASH_CLASH_MIN_POWER = .8, CLASH_SHOCKWAVE_RADIUS = 120, CLASH_SHOCKWAVE_IMPULSE = 220;
    /** Dash-clash head-on threshold: cosine of the angle between the two velocities must be below this. */
    public static final double DASH_CLASH_MIN_COSINE = -.35;
    public static final long DASH_CLASH_HITSTOP_MS = 100;
    public static final int DASH_CLASH_HITSTOP_STEPS = (int) Math.round(DASH_CLASH_HITSTOP_MS / 1000.0 / DT);
    public static final int DASH_CLASH_COOLDOWN_STEPS = 60;

    public static final String BUFF_NONE = "NONE", BUFF_HEAVY_FISH = "HEAVY_FISH", BUFF_ICE_CLEATS = "ICE_CLEATS";
    public static final String CRATE_HEAVY_FISH = "HEAVY_FISH", CRATE_ICE_CLEATS = "ICE_CLEATS", CRATE_SNOW_BOMB = "SNOW_BOMB";

    public static final class Body {
        public final String id;
        public double x, y, vx, vy;
        public boolean alive = true;
        public String buff = BUFF_NONE;
        public int buffUntilRound;
        public double roundPower;
        public int clashCooldownSteps;
        public Body(String id) { this.id = id; }
    }
    public record Aim(double dx, double dy, double power) {
        public Aim {
            if (!Double.isFinite(dx) || !Double.isFinite(dy) || !Double.isFinite(power)
                    || power < 0 || power > 1 || (power > 0 && Math.hypot(dx, dy) == 0)
                    || !Double.isFinite(Math.hypot(dx, dy))) throw new IllegalArgumentException("Hướng hoặc lực không hợp lệ.");
        }
    }
    public record Effect(String kind, double x, double y, double intensity) {}
    public record Crate(String id, String kind, double x, double y, double radius) {}
    public record BlackIce(double x, double y, double radius) {}
    public record Wind(double dx, double dy, double strength) {}

    /** Stable cross-JVM seed from matchId + round + salt (first 8 bytes of SHA-256, big-endian). */
    public static long seedFor(String matchId, int round, String salt) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] h = md.digest((String.valueOf(matchId) + "|" + round + "|" + String.valueOf(salt)).getBytes(StandardCharsets.UTF_8));
            long v = 0;
            for (int i = 0; i < 8; i++) v = (v << 8) | (h[i] & 0xffL);
            return v;
        } catch (NoSuchAlgorithmException e) { throw new IllegalStateException(e); }
    }
    public static Random seededRandom(String matchId, int round, String salt) { return new Random(seedFor(matchId, round, salt)); }

    public Crate spawnCrate(Random rng, int round, double radius, List<Body> bodies, List<Crate> existing) {
        String kind = switch (rng.nextInt(3)) { case 0 -> CRATE_HEAVY_FISH; case 1 -> CRATE_ICE_CLEATS; default -> CRATE_SNOW_BOMB; };
        List<Body> safeBodies = bodies == null ? List.of() : bodies;
        List<Crate> safeExisting = existing == null ? List.of() : existing;
        double maxDist = CRATE_SPAWN_MAX_RADIUS_RATIO * radius;
        double bx = 0, by = 0, bestClearance = -1;
        for (int attempt = 0; attempt < 100; attempt++) {
            double a = rng.nextDouble() * Math.PI * 2;
            double d = maxDist * Math.sqrt(rng.nextDouble());
            double x = Math.cos(a) * d, y = Math.sin(a) * d;
            double clearance = Double.MAX_VALUE;
            for (Body b : safeBodies) clearance = Math.min(clearance, Math.hypot(x - b.x, y - b.y) - (BODY_RADIUS + CRATE_RADIUS));
            for (Crate c : safeExisting) clearance = Math.min(clearance, Math.hypot(x - c.x(), y - c.y()) - CRATE_RADIUS * 2);
            if (clearance > bestClearance) { bestClearance = clearance; bx = x; by = y; }
            if (clearance >= 0) { bx = x; by = y; break; }
        }
        return new Crate("crate-" + round + "-" + Long.toHexString(rng.nextLong()), kind, bx, by, CRATE_RADIUS);
    }
    public BlackIce spawnBlackIce(Random rng, double radius) {
        double a = rng.nextDouble() * Math.PI * 2;
        double d = .65 * radius * Math.sqrt(rng.nextDouble());
        return new BlackIce(Math.cos(a) * d, Math.sin(a) * d, BLACK_ICE_RADIUS);
    }
    public Wind spawnWind(Random rng) {
        double a = rng.nextDouble() * Math.PI * 2;
        return new Wind(Math.cos(a), Math.sin(a), GUST_ACCEL);
    }

    public void arrange(List<Body> bodies, Random random) {
        double offset = random.nextDouble() * Math.PI * 2;
        for (int i = 0; i < bodies.size(); i++) {
            Body b = bodies.get(i); double a = offset + i * Math.PI * 2 / bodies.size();
            b.x = Math.cos(a) * INITIAL_RADIUS * SPAWN_RADIUS_RATIO; b.y = Math.sin(a) * INITIAL_RADIUS * SPAWN_RADIUS_RATIO;
            b.vx = b.vy = 0; b.alive = true; b.buff = BUFF_NONE; b.buffUntilRound = 0; b.roundPower = 0; b.clashCooldownSteps = 0;
        }
    }
    public void launch(Body b, Aim aim) {
        double length = Math.hypot(aim.dx, aim.dy);
        double factor = BUFF_ICE_CLEATS.equals(b.buff) ? ICE_CLEATS_LAUNCH_FACTOR : 1;
        b.roundPower = aim.power; b.clashCooldownSteps = 0;
        b.vx = aim.power == 0 ? 0 : aim.dx / length * aim.power * MAX_SPEED * factor;
        b.vy = aim.power == 0 ? 0 : aim.dy / length * aim.power * MAX_SPEED * factor;
    }
    public List<Effect> step(List<Body> input, double radius) {
        return step(input, radius, new ArrayList<>(), null, null, 1);
    }
    public List<Effect> step(List<Body> input, double radius, List<Crate> crates, BlackIce blackIce, Wind wind) {
        return step(input, radius, crates, blackIce, wind, 1);
    }
    public List<Effect> step(List<Body> input, double radius, List<Crate> crates, BlackIce blackIce, Wind wind, int round) {
        List<Body> bodies = input.stream().filter(b -> b.alive).sorted(Comparator.comparing(b -> b.id)).toList();
        List<Effect> effects = new ArrayList<>();
        for (Body b : bodies) if (b.clashCooldownSteps > 0) b.clashCooldownSteps--;
        boolean hasWind = wind != null && Double.isFinite(wind.dx()) && Double.isFinite(wind.dy()) && Double.isFinite(wind.strength());
        // (a) wind, (b) move, (c) per-body drag (black ice / cleats multipliers).
        for (Body b : bodies) {
            if (hasWind) { b.vx += wind.dx() * wind.strength() * DT; b.vy += wind.dy() * wind.strength() * DT; }
            b.x += b.vx * DT; b.y += b.vy * DT;
            double dragFactor = 1;
            if (blackIce != null && Math.hypot(b.x - blackIce.x(), b.y - blackIce.y()) <= blackIce.radius()) dragFactor *= BLACK_ICE_DRAG_FACTOR;
            if (BUFF_ICE_CLEATS.equals(b.buff)) dragFactor *= ICE_CLEATS_DRAG_MULTIPLIER;
            double decay = Math.exp(-DRAG * DT * dragFactor);
            b.vx *= decay; b.vy *= decay;
        }
        // (d) pair collisions (stable id order) with mass-aware impulse + dash-clash detection.
        for (int i = 0; i < bodies.size(); i++) for (int j = i + 1; j < bodies.size(); j++) {
            Body a = bodies.get(i), b = bodies.get(j);
            double dx = b.x - a.x, dy = b.y - a.y, distance = Math.hypot(dx, dy);
            if (distance >= BODY_RADIUS * 2) continue;
            double nx = distance == 0 ? 1 : dx / distance, ny = distance == 0 ? 0 : dy / distance;
            double overlap = (BODY_RADIUS * 2 - distance) / 2;
            a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
            double relative = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
            boolean clash = isDashClash(a, b, relative);
            if (relative < 0) {
                double massA = massOf(a), massB = massOf(b);
                double impulse = -(1 + RESTITUTION) * relative / (1 / massA + 1 / massB);
                a.vx -= impulse / massA * nx; a.vy -= impulse / massA * ny;
                b.vx += impulse / massB * nx; b.vy += impulse / massB * ny;
                if (-relative > COLLISION_EFFECT_THRESHOLD) effects.add(new Effect("COLLISION", (a.x + b.x) / 2, (a.y + b.y) / 2, Math.min(1, -relative / MAX_SPEED)));
            }
            if (clash) {
                double mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
                effects.add(new Effect("DASH_CLASH", mx, my, Math.min(1, Math.max(0, -relative / MAX_SPEED))));
                a.clashCooldownSteps = b.clashCooldownSteps = DASH_CLASH_COOLDOWN_STEPS;
                for (Body other : bodies) {
                    if (other == a || other == b || !other.alive) continue;
                    double ox = other.x - mx, oy = other.y - my, od = Math.hypot(ox, oy);
                    if (od > CLASH_SHOCKWAVE_RADIUS) continue;
                    double ux = od == 0 ? 1 : ox / od, uy = od == 0 ? 0 : oy / od;
                    double falloff = od == 0 ? 1 : 1 - od / CLASH_SHOCKWAVE_RADIUS;
                    other.vx += ux * CLASH_SHOCKWAVE_IMPULSE * falloff;
                    other.vy += uy * CLASH_SHOCKWAVE_IMPULSE * falloff;
                }
            }
        }
        // (e) crate pickup in stable body order.
        if (crates != null && !crates.isEmpty()) {
            Set<Crate> consumed = new HashSet<>();
            for (Body b : bodies) {
                for (Crate crate : new ArrayList<>(crates)) {
                    if (consumed.contains(crate)) continue;
                    if (Math.hypot(b.x - crate.x(), b.y - crate.y()) > BODY_RADIUS + crate.radius()) continue;
                    consumed.add(crate);
                    try { crates.remove(crate); } catch (UnsupportedOperationException ignored) { /* immutable lists: local consumed set still prevents re-pickup this step */ }
                    if (CRATE_SNOW_BOMB.equals(crate.kind())) {
                        effects.add(new Effect("BOMB_BLAST", crate.x(), crate.y(), 1));
                        for (Body other : bodies) {
                            if (!other.alive) continue;
                            double ox = other.x - crate.x(), oy = other.y - crate.y(), od = Math.hypot(ox, oy);
                            if (od > SNOW_BOMB_BLAST_RADIUS) continue;
                            double ux = od == 0 ? 1 : ox / od, uy = od == 0 ? 0 : oy / od;
                            double falloff = od == 0 ? 1 : 1 - od / SNOW_BOMB_BLAST_RADIUS;
                            other.vx += ux * SNOW_BOMB_IMPULSE * falloff;
                            other.vy += uy * SNOW_BOMB_IMPULSE * falloff;
                        }
                    } else if (CRATE_HEAVY_FISH.equals(crate.kind()) || CRATE_ICE_CLEATS.equals(crate.kind())) {
                        b.buff = crate.kind(); b.buffUntilRound = round + 1;
                        effects.add(new Effect("CRATE_PICKUP", crate.x(), crate.y(), 1));
                    }
                }
            }
        }
        // (f) eliminate outside the ice.
        effects.addAll(eliminate(input, radius)); return effects;
    }
    private boolean isDashClash(Body a, Body b, double relative) {
        if (a.roundPower < DASH_CLASH_MIN_POWER || b.roundPower < DASH_CLASH_MIN_POWER) return false;
        if (a.clashCooldownSteps > 0 || b.clashCooldownSteps > 0) return false;
        if (relative >= 0) return false; // not closing along the collision normal
        double sa = Math.hypot(a.vx, a.vy), sb = Math.hypot(b.vx, b.vy);
        if (sa == 0 || sb == 0) return false;
        double cosine = (a.vx * b.vx + a.vy * b.vy) / (sa * sb);
        return cosine < DASH_CLASH_MIN_COSINE;
    }
    public static double massOf(Body b) { return BUFF_HEAVY_FISH.equals(b.buff) ? HEAVY_FISH_MASS_MULTIPLIER : 1; }
    public List<Effect> eliminate(List<Body> bodies, double radius) {
        List<Effect> effects = new ArrayList<>();
        for (Body b : bodies) if (b.alive && Math.hypot(b.x, b.y) > radius) {
            b.alive = false; b.vx = b.vy = 0; effects.add(new Effect("SPLASH", b.x, b.y, 1));
        }
        return effects;
    }
    public boolean stopped(List<Body> bodies) { return bodies.stream().filter(b -> b.alive).allMatch(b -> Math.hypot(b.vx, b.vy) < STOP_SPEED); }
    public List<Body> closest(List<Body> bodies) {
        double min = bodies.stream().filter(b -> b.alive).mapToDouble(b -> Math.hypot(b.x, b.y)).min().orElse(0);
        return bodies.stream().filter(b -> b.alive && Math.abs(Math.hypot(b.x, b.y) - min) < WINNER_TIE_TOLERANCE).toList();
    }
}
