package vn.penguin;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.context.annotation.Configuration;
import org.springframework.web.socket.*;
import org.springframework.web.socket.config.annotation.*;
import org.springframework.web.socket.handler.TextWebSocketHandler;
import jakarta.annotation.PreDestroy;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;

@Configuration
@EnableWebSocket
public class SocketTransport extends TextWebSocketHandler implements WebSocketConfigurer {
    private final GameLoop loop; private final ObjectMapper mapper;
    private final ConcurrentHashMap<String, Outbox> peers = new ConcurrentHashMap<>();
    private final ExecutorService writers = Executors.newVirtualThreadPerTaskExecutor();
    public SocketTransport(GameLoop loop, ObjectMapper mapper) { this.loop = loop; this.mapper = mapper; }
    @Override public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(this, "/ws").setAllowedOriginPatterns("*");
    }
    @Override public void afterConnectionEstablished(WebSocketSession session) {
        session.setTextMessageSizeLimit(4096); session.setBinaryMessageSizeLimit(0);
        peers.put(session.getId(), new Outbox(session));
    }
    @Override protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        Outbox peer = peers.get(session.getId()); if (peer == null || peer.closed.get()) return;
        if (peer.inbound.incrementAndGet() > 64) { peer.close(); return; }
        if (!loop.submit(() -> {
            try { if (!peer.closed.get()) loop.rooms.command(peer, mapper.readTree(message.getPayload())); }
            catch (Exception e) { peer.send(java.util.Map.of("type", "ERROR", "requestId", "", "errorCode", "INVALID_JSON", "message", "JSON không hợp lệ.")); }
            finally { peer.inbound.decrementAndGet(); }
        })) { peer.inbound.decrementAndGet(); peer.close(); }
    }
    @Override public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        Outbox peer = peers.remove(session.getId()); if (peer != null) { peer.closed.set(true); loop.disconnected(peer); }
    }
    @Override public void handleTransportError(WebSocketSession session, Throwable error) { Outbox p = peers.get(session.getId()); if (p != null) p.close(); }
    @PreDestroy public void stop() { peers.values().forEach(Outbox::close); writers.shutdownNow(); }
    final class Outbox implements RoomService.Peer {
        final WebSocketSession session;
        final ArrayBlockingQueue<String> queue = new ArrayBlockingQueue<>(128);
        final AtomicBoolean draining = new AtomicBoolean(), closed = new AtomicBoolean();
        final AtomicInteger inbound = new AtomicInteger();
        Outbox(WebSocketSession session) { this.session = session; }
        public String id() { return session.getId(); }
        public void send(Object message) {
            if (closed.get()) return;
            try {
                if (!queue.offer(mapper.writeValueAsString(message))) { close(); return; }
                drain();
            } catch (Exception e) { close(); }
        }
        void drain() {
            if (!draining.compareAndSet(false, true)) return;
            try { writers.execute(() -> {
                try { String message; while (!closed.get() && (message = queue.poll()) != null) session.sendMessage(new TextMessage(message)); }
                catch (Exception e) { close(); }
                finally { draining.set(false); if (!queue.isEmpty() && !closed.get()) drain(); }
            }); } catch (RejectedExecutionException e) { draining.set(false); }
        }
        public void close() {
            if (!closed.compareAndSet(false, true)) return;
            queue.clear();
            loop.disconnected(this);
            try { writers.execute(() -> { try { session.close(CloseStatus.POLICY_VIOLATION); } catch (Exception ignored) {} }); }
            catch (RejectedExecutionException ignored) {}
        }
    }
}
