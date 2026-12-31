package vn.penguin;

import com.fasterxml.jackson.databind.JsonNode;
import java.time.Clock;
import java.text.Normalizer;
import java.security.SecureRandom;
import java.util.*;

/** All methods are called on the single game loop. Transport never exposes tokens in snapshots. */
public final class RoomService {
    public interface Peer { String id(); void send(Object message); void close(); }
    static final String[] COLORS = {"#FF756B", "#FFD166", "#70D6FF", "#B8A1FF", "#7CE3A1", "#FFA8DB", "#FFAF70", "#D8F7FF"};
    static final int SERIES_LENGTH = 13;
    static final class Player {
        String id = UUID.randomUUID().toString(), name, normalized, token;
        int number, wins, draws; Peer peer; long disconnectedAt, onlineOrder;
        GameEngine.Body body = new GameEngine.Body(id);
    }
    static final class Room {
        static final int SERIES_LENGTH = RoomService.SERIES_LENGTH;
        String code, hostId, matchId, phase = "LOBBY", winnerId;
        boolean draw, countedMatch; int round, steps, matchesPlayed, hitStopSteps; double radius = GameEngine.INITIAL_RADIUS;
        long seq, deadline, lastBroadcast, moveStarted;
        final List<Player> players = new ArrayList<>();
        final Map<String, GameEngine.Aim> aims = new HashMap<>();
        final List<GameEngine.Crate> crates = new ArrayList<>();
        GameEngine.BlackIce blackIce; GameEngine.Wind wind;
    }
    final Map<String, Room> rooms = new LinkedHashMap<>();
    private final Clock clock; private final Random random; private final SecureRandom secure = new SecureRandom();
    private final GameEngine engine = new GameEngine(); private long order;
    public RoomService(Clock clock, Random random) { this.clock = clock; this.random = random; }
    private static final class Rejected extends RuntimeException {
        final String code;
        Rejected(String code, String message) { super(message); this.code = code; }
    }
    private static void require(boolean condition, String code, String message) { if (!condition) throw new Rejected(code, message); }
    private String text(JsonNode n, String key) { return n.path(key).asText(""); }
    public void command(Peer peer, JsonNode command) {
        String requestId = text(command, "requestId");
        try {
            require(command.isObject() && !requestId.isBlank() && requestId.length() <= 128, "BAD_REQUEST", "Thiếu mã yêu cầu.");
            String type = text(command, "type"); Room room = roomOf(peer); Player player = room == null ? null : playerOf(room, peer);
            if (Set.of("CREATE", "JOIN", "RESUME").contains(type)) {
                require(player == null, "ALREADY_JOINED", "Bạn đã ở trong phòng.");
                if (type.equals("RESUME")) {
                    room = rooms.get(text(command, "code").toUpperCase(Locale.ROOT));
                    require(room != null, "ROOM_NOT_FOUND", "Không tìm thấy phòng.");
                    String token = text(command, "resumeToken");
                    player = room.players.stream().filter(p -> p.token.equals(token)).findFirst().orElse(null);
                    require(player != null && (player.peer != null || clock.millis() - player.disconnectedAt < GameEngine.GRACE_MS), "RESUME_EXPIRED", "Chỗ của bạn đã hết hạn.");
                    Peer old = player.peer; player.peer = peer; player.disconnectedAt = 0; player.onlineOrder = ++order;
                    if (old != null && old != peer) old.close();
                    if (room.hostId == null) room.hostId = player.id;
                } else {
                    String name = Normalizer.normalize(text(command, "name").strip(), Normalizer.Form.NFC);
                    require(name.codePointCount(0, name.length()) >= 1 && name.codePointCount(0, name.length()) <= 16 && name.codePoints().noneMatch(Character::isISOControl), "INVALID_NAME", "Tên cần 1–16 ký tự.");
                    if (type.equals("CREATE")) {
                        require(rooms.size() < 1000, "SERVER_FULL", "Máy chủ đang đầy.");
                        room = new Room(); do { room.code = newCode(); } while (rooms.containsKey(room.code));
                        rooms.put(room.code, room);
                    } else {
                        room = rooms.get(text(command, "code").strip().toUpperCase(Locale.ROOT));
                        require(room != null, "ROOM_NOT_FOUND", "Mã phòng không đúng.");
                    }
                    require(room.phase.equals("LOBBY"), "IN_PROGRESS", "Phòng đang chơi, vui lòng chờ ván sau.");
                    require(room.players.size() < 8, "ROOM_FULL", "Phòng đã đủ 8 người.");
                    String normalized = name.toLowerCase(Locale.ROOT);
                    require(room.players.stream().noneMatch(p -> p.normalized.equals(normalized)), "DUPLICATE_NAME", "Tên đã được sử dụng.");
                    player = new Player(); player.name = name; player.normalized = normalized; player.peer = peer; player.token = token(); player.onlineOrder = ++order;
                    for (int n = 1; n <= 8; n++) { final int candidate = n; if (room.players.stream().noneMatch(p -> p.number == candidate)) { player.number = n; break; } }
                    room.players.add(player); if (room.hostId == null) room.hostId = player.id;
                }
                peer.send(Map.of("type", "WELCOME", "code", room.code, "playerId", player.id, "resumeToken", player.token));
                ack(peer, requestId); broadcast(room); return;
            }
            require(player != null, "NOT_JOINED", "Bạn chưa vào phòng.");
            switch (type) {
                case "START" -> {
                    require(player.id.equals(room.hostId), "NOT_HOST", "Chỉ chủ phòng có thể bắt đầu.");
                    require(room.phase.equals("LOBBY"), "WRONG_PHASE", "Ván đã bắt đầu.");
                    require(room.players.size() >= 2 && room.players.stream().allMatch(p -> p.peer != null), "NOT_ENOUGH_PLAYERS", "Cần ít nhất hai người đang kết nối.");
                    room.matchId = UUID.randomUUID().toString(); room.round = 1; room.radius = GameEngine.INITIAL_RADIUS; room.draw = false; room.winnerId = null; room.countedMatch = false; room.aims.clear();
                    clearArena(room);
                    engine.arrange(bodies(room), random); phase(room, "AIMING", clock.millis() + GameEngine.AIM_MS);
                }
                case "AIM" -> {
                    require(room.phase.equals("AIMING") && clock.millis() < room.deadline, "AIM_CLOSED", "Đã hết thời gian ngắm.");
                    require(Objects.equals(room.matchId, text(command, "matchId")) && command.path("round").isIntegralNumber() && command.path("round").canConvertToInt() && command.path("round").asInt() == room.round, "STALE_AIM", "Lệnh không thuộc ván hoặc lượt hiện tại.");
                    require(player.body.alive, "ELIMINATED", "Bạn đã rơi xuống biển.");
                    require(command.path("dx").isNumber() && command.path("dy").isNumber() && command.path("power").isNumber(), "INVALID_AIM", "Hướng và lực phải là số.");
                    try { room.aims.put(player.id, new GameEngine.Aim(command.get("dx").asDouble(), command.get("dy").asDouble(), command.get("power").asDouble())); }
                    catch (IllegalArgumentException e) { throw new Rejected("INVALID_AIM", e.getMessage()); }
                    broadcast(room); // prompt chargeLevel update (derived from aims; never exposes dx/dy/power)
                }
                case "REMATCH" -> {
                    require(player.id.equals(room.hostId), "NOT_HOST", "Chỉ chủ phòng có thể chơi lại.");
                    require(room.phase.equals("FINISHED"), "WRONG_PHASE", "Ván chưa kết thúc.");
                    room.players.removeIf(p -> p.peer == null); room.matchId = null; room.winnerId = null; room.draw = false; room.round = 0; room.radius = GameEngine.INITIAL_RADIUS; room.aims.clear();
                    if (room.matchesPlayed >= SERIES_LENGTH) { room.matchesPlayed = 0; for (Player p : room.players) { p.wins = 0; p.draws = 0; } }
                    for (Player p : room.players) { p.body.alive = true; p.body.x = p.body.y = p.body.vx = p.body.vy = 0; }
                    clearArena(room);
                    phase(room, "LOBBY", 0);
                }
                case "LEAVE" -> { remove(room, player); ack(peer, requestId); return; }
                default -> throw new Rejected("UNKNOWN_COMMAND", "Lệnh không được hỗ trợ.");
            }
            ack(peer, requestId);
        } catch (Rejected e) { peer.send(Map.of("type", "ERROR", "requestId", requestId, "errorCode", e.code, "message", e.getMessage())); }
    }
    private String token() { byte[] bytes = new byte[32]; secure.nextBytes(bytes); return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes); }
    private String newCode() { String chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; StringBuilder s = new StringBuilder(); for (int i = 0; i < 6; i++) s.append(chars.charAt(secure.nextInt(chars.length()))); return s.toString(); }
    private void ack(Peer peer, String id) { peer.send(Map.of("type", "ACK", "requestId", id)); }
    private Room roomOf(Peer peer) { return rooms.values().stream().filter(r -> playerOf(r, peer) != null).findFirst().orElse(null); }
    private Player playerOf(Room r, Peer peer) { return r.players.stream().filter(p -> p.peer == peer).findFirst().orElse(null); }
    public void disconnected(Peer peer) {
        Room room = roomOf(peer); if (room == null) return; Player p = playerOf(room, peer);
        p.peer = null; p.disconnectedAt = clock.millis(); broadcast(room);
    }
    private List<GameEngine.Body> bodies(Room r) { return r.players.stream().map(p -> p.body).toList(); }
    private void clearArena(Room r) {
        r.crates.clear(); r.blackIce = null; r.wind = null; r.hitStopSteps = 0;
        for (Player p : r.players) { p.body.buff = GameEngine.BUFF_NONE; p.body.buffUntilRound = 0; p.body.roundPower = 0; p.body.clashCooldownSteps = 0; }
    }
    private void clearExpiredBuffs(Room r, int round) {
        for (Player p : r.players) if (round > p.body.buffUntilRound) { p.body.buff = GameEngine.BUFF_NONE; p.body.buffUntilRound = 0; }
    }
    private int chargeLevel(Room r, Player p) {
        if (!r.phase.equals("AIMING") || !p.body.alive) return 0;
        var aim = r.aims.get(p.id);
        if (aim == null || aim.power() == 0) return 0;
        if (aim.power() < .4) return 1;
        if (aim.power() < .8) return 2;
        return 3;
    }
    private void remove(Room r, Player p) {
        p.body.alive = false; p.body.vx = p.body.vy = 0; r.aims.remove(p.id); r.players.remove(p);
        if (Objects.equals(r.hostId, p.id)) r.hostId = r.players.stream().filter(q -> q.peer != null).min(Comparator.comparingLong(q -> q.onlineOrder)).map(q -> q.id).orElse(null);
        if (r.players.isEmpty()) { rooms.remove(r.code); return; }
        if (!Set.of("LOBBY", "FINISHED", "MOVING").contains(r.phase)) checkWinner(r, false);
        broadcast(r);
    }
    public void tick() {
        long now = clock.millis();
        for (Room r : List.copyOf(rooms.values())) {
            for (Player p : List.copyOf(r.players)) if (p.peer == null && now - p.disconnectedAt >= GameEngine.GRACE_MS) remove(r, p);
            if (!rooms.containsKey(r.code)) continue;
            if (r.phase.equals("AIMING") && now >= r.deadline) {
                for (Player p : r.players) if (p.body.alive) engine.launch(p.body, r.aims.getOrDefault(p.id, new GameEngine.Aim(0, 0, 0)));
                r.steps = 0; r.hitStopSteps = 0; r.moveStarted = r.deadline; phase(r, "MOVING", r.moveStarted + GameEngine.MOVE_MS);
            }
            if (r.phase.equals("MOVING")) {
                int target = Math.min(GameEngine.MAX_MOVE_STEPS, (int) ((now - r.moveStarted) * GameEngine.MAX_MOVE_STEPS / GameEngine.MOVE_MS));
                while (r.steps < target && r.phase.equals("MOVING")) {
                    if (r.hitStopSteps > 0) { r.hitStopSteps--; r.steps++; }
                    else {
                        var stepEffects = engine.step(bodies(r), r.radius, r.crates, r.blackIce, r.wind, r.round);
                        effects(r, stepEffects); r.steps++;
                        if (stepEffects.stream().anyMatch(e -> e.kind().equals("DASH_CLASH"))) r.hitStopSteps = GameEngine.DASH_CLASH_HITSTOP_STEPS;
                    }
                    if (r.hitStopSteps == 0 && (engine.stopped(bodies(r)) || r.steps >= GameEngine.MAX_MOVE_STEPS)) {
                        for (Player p : r.players) p.body.vx = p.body.vy = 0;
                        phase(r, "RESOLVING", now + GameEngine.RESOLVE_MS); checkWinner(r, false);
                    }
                }
            } else if (r.phase.equals("RESOLVING") && now >= r.deadline) {
                r.radius = Math.max(GameEngine.MIN_RADIUS, r.radius - GameEngine.SHRINK_STEP); effects(r, engine.eliminate(bodies(r), r.radius));
                if (!checkWinner(r, r.round >= GameEngine.MAX_ROUNDS)) {
                    r.round++; r.aims.clear();
                    r.crates.removeIf(c -> Math.hypot(c.x(), c.y()) > r.radius);
                    clearExpiredBuffs(r, r.round);
                    if (r.round >= GameEngine.HAZARD_START_ROUND) {
                        r.blackIce = engine.spawnBlackIce(GameEngine.seededRandom(r.matchId, r.round, "black-ice"), r.radius);
                        r.wind = engine.spawnWind(GameEngine.seededRandom(r.matchId, r.round, "wind"));
                    }
                    if (r.round >= 2 && r.round % GameEngine.CRATE_SPAWN_INTERVAL_ROUNDS == 0 && r.crates.size() < GameEngine.MAX_ACTIVE_CRATES) {
                        var crate = engine.spawnCrate(GameEngine.seededRandom(r.matchId, r.round, "crate"), r.round, r.radius, bodies(r), r.crates);
                        r.crates.add(crate); effects(r, List.of(new GameEngine.Effect("CRATE_SPAWN", crate.x(), crate.y(), 1)));
                    }
                    phase(r, "AIMING", now + GameEngine.AIM_MS);
                }
            }
            long interval = r.phase.equals("MOVING") ? GameEngine.MOVING_BROADCAST_MS : GameEngine.STATIC_BROADCAST_MS;
            if (now - r.lastBroadcast >= interval) broadcast(r);
        }
    }
    private boolean checkWinner(Room r, boolean limit) {
        var alive = bodies(r).stream().filter(b -> b.alive).toList();
        if (alive.size() > 1 && !limit) return false;
        var winners = limit ? engine.closest(bodies(r)) : alive;
        if (!r.countedMatch) {
            r.countedMatch = true; r.matchesPlayed++;
            if (winners.size() == 1) {
                String wid = winners.getFirst().id;
                r.players.stream().filter(p -> p.id.equals(wid)).findFirst().ifPresent(p -> p.wins++);
            } else {
                for (var w : winners) r.players.stream().filter(p -> p.id.equals(w.id)).findFirst().ifPresent(p -> p.draws++);
            }
        }
        r.winnerId = winners.size() == 1 ? winners.getFirst().id : null; r.draw = winners.size() != 1;
        r.aims.clear(); phase(r, "FINISHED", 0); return true;
    }
    private void phase(Room r, String phase, long deadline) { r.phase = phase; r.deadline = deadline; broadcast(r); }
    private void effects(Room r, List<GameEngine.Effect> effects) { for (var e : effects) send(r, Map.of("type", "EFFECT", "seq", ++r.seq, "kind", e.kind(), "x", e.x(), "y", e.y(), "intensity", e.intensity())); }
    private void send(Room r, Object message) { for (Player p : r.players) if (p.peer != null) p.peer.send(message); }
    private void broadcast(Room r) {
        Map<String, Object> state = new LinkedHashMap<>();
        state.put("type", "STATE"); state.put("seq", ++r.seq); state.put("serverTime", clock.millis()); state.put("code", r.code);
        state.put("hostId", r.hostId); state.put("matchId", r.matchId); state.put("phase", r.phase); state.put("round", r.round);
        state.put("deadline", r.deadline); state.put("radius", r.radius); state.put("winnerId", r.winnerId); state.put("draw", r.draw);
        state.put("matchesPlayed", r.matchesPlayed); state.put("seriesLength", SERIES_LENGTH);
        state.put("crates", r.crates.stream().map(c -> {
            Map<String, Object> crate = new LinkedHashMap<>();
            crate.put("id", c.id()); crate.put("kind", c.kind()); crate.put("x", c.x()); crate.put("y", c.y()); crate.put("radius", c.radius()); return crate;
        }).toList());
        if (r.blackIce == null) state.put("blackIce", null); else {
            Map<String, Object> ice = new LinkedHashMap<>();
            ice.put("x", r.blackIce.x()); ice.put("y", r.blackIce.y()); ice.put("radius", r.blackIce.radius()); state.put("blackIce", ice);
        }
        if (r.wind == null) state.put("wind", null); else {
            Map<String, Object> wind = new LinkedHashMap<>();
            wind.put("dx", r.wind.dx()); wind.put("dy", r.wind.dy()); wind.put("strength", r.wind.strength()); state.put("wind", wind);
        }
        state.put("players", r.players.stream().map(p -> {
            Map<String, Object> item = new LinkedHashMap<>(); var b = p.body;
            item.put("id", p.id); item.put("name", p.name); item.put("color", COLORS[p.number - 1]); item.put("number", p.number);
            item.put("connected", p.peer != null); item.put("alive", b.alive); item.put("x", b.x); item.put("y", b.y); item.put("vx", b.vx); item.put("vy", b.vy);
            item.put("wins", p.wins); item.put("draws", p.draws);
            item.put("buff", b.buff == null ? GameEngine.BUFF_NONE : b.buff); item.put("chargeLevel", chargeLevel(r, p)); return item;
        }).toList());
        r.lastBroadcast = clock.millis(); send(r, state);
    }
}
