package vn.penguin;

import com.fasterxml.jackson.databind.*;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import java.net.*;
import java.net.http.*;
import java.util.concurrent.*;
import java.util.function.Predicate;
import static org.junit.jupiter.api.Assertions.*;

@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT)
class WebSocketIntegrationTest {
    @LocalServerPort int port;
    final ObjectMapper mapper = new ObjectMapper();
    class Client implements WebSocket.Listener, AutoCloseable {
        final BlockingQueue<JsonNode> messages = new LinkedBlockingQueue<>(); final StringBuilder text = new StringBuilder(); WebSocket socket;
        Client() { socket = HttpClient.newHttpClient().newWebSocketBuilder().buildAsync(URI.create("ws://localhost:" + port + "/ws"), this).join(); }
        public void onOpen(WebSocket ws) { ws.request(1); }
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            text.append(data); if (last) { try { messages.add(mapper.readTree(text.toString())); } catch (Exception e) { throw new RuntimeException(e); } text.setLength(0); }
            ws.request(1); return null;
        }
        void send(String json) { socket.sendText(json, true).join(); }
        JsonNode await(Predicate<JsonNode> predicate) throws Exception {
            long end = System.nanoTime() + TimeUnit.SECONDS.toNanos(12);
            while (System.nanoTime() < end) { JsonNode node = messages.poll(100, TimeUnit.MILLISECONDS); if (node != null && predicate.test(node)) return node; }
            throw new AssertionError("WebSocket message timed out");
        }
        JsonNode type(String type) throws Exception { return await(n -> n.path("type").asText().equals(type)); }
        public void close() { if (!socket.isOutputClosed()) socket.sendClose(WebSocket.NORMAL_CLOSURE, "done").join(); }
    }
    @Test void twoRealSocketsCreateJoinAimResumeFinishAndRematch() throws Exception {
        try (Client a = new Client(); Client b = new Client()) {
            a.send("{\"type\":\"CREATE\",\"requestId\":\"a1\",\"name\":\"An\"}");
            JsonNode welcome = a.type("WELCOME"); String code = welcome.path("code").asText();
            b.send("{\"type\":\"JOIN\",\"requestId\":\"b1\",\"code\":\"" + code + "\",\"name\":\"Bình\"}");
            b.type("WELCOME"); a.await(n -> n.path("players").size() == 2);
            b.send("{\"type\":\"START\",\"requestId\":\"b2\"}"); assertEquals("NOT_HOST", b.type("ERROR").path("errorCode").asText());
            a.send("{\"type\":\"START\",\"requestId\":\"a2\"}");
            JsonNode aiming = a.await(n -> n.path("phase").asText().equals("AIMING"));
            b.await(n -> n.path("phase").asText().equals("AIMING"));
            String match = aiming.path("matchId").asText();
            for (Client client : new Client[]{a,b}) {
                JsonNode p = client == a ? aiming.path("players").get(0) : aiming.path("players").get(1);
                client.send("{\"type\":\"AIM\",\"requestId\":\"shot\",\"matchId\":\"" + match + "\",\"round\":1,\"dx\":" + p.path("x").asDouble() + ",\"dy\":" + p.path("y").asDouble() + ",\"power\":1}");
                assertEquals("shot", client.await(n -> n.path("type").asText().equals("ACK") && n.path("requestId").asText().equals("shot")).path("requestId").asText());
            }
            JsonNode endA = a.await(n -> n.path("phase").asText().equals("FINISHED"));
            JsonNode endB = b.await(n -> n.path("phase").asText().equals("FINISHED"));
            assertTrue(endA.path("draw").asBoolean()); assertEquals(endA.path("draw"), endB.path("draw"));
            a.send("{\"type\":\"REMATCH\",\"requestId\":\"again\"}"); a.await(n -> n.path("phase").asText().equals("LOBBY"));
            try (Client resumed = new Client()) {
                resumed.send("{\"type\":\"RESUME\",\"requestId\":\"resume\",\"code\":\"" + code + "\",\"resumeToken\":\"" + welcome.path("resumeToken").asText() + "\"}");
                assertEquals(welcome.path("playerId"), resumed.type("WELCOME").path("playerId"));
                assertEquals("LOBBY", resumed.type("STATE").path("phase").asText());
            }
        }
    }
}
