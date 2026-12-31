package vn.penguin;

import jakarta.annotation.PreDestroy;
import org.springframework.stereotype.Component;
import java.time.Clock;
import java.util.Random;
import java.util.concurrent.*;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

@Component
public final class GameLoop {
    private static final Logger LOG = LoggerFactory.getLogger(GameLoop.class);
    final RoomService rooms = new RoomService(Clock.systemUTC(), new Random());
    private final ScheduledThreadPoolExecutor executor = new ScheduledThreadPoolExecutor(1, r -> new Thread(r, "game-loop"));
    private final Semaphore pending = new Semaphore(4096);
    public GameLoop() {
        executor.setRemoveOnCancelPolicy(true);
        executor.scheduleAtFixedRate(() -> { try { rooms.tick(); } catch (Exception e) { LOG.error("Game tick failed", e); } }, 0, 10, TimeUnit.MILLISECONDS);
    }
    public boolean submit(Runnable task) {
        if (!pending.tryAcquire()) return false;
        try { executor.execute(() -> { try { task.run(); } catch (Exception e) { LOG.error("Game command failed", e); } finally { pending.release(); } }); return true; }
        catch (RejectedExecutionException e) { pending.release(); return false; }
    }
    /** Lifecycle notifications cannot be dropped when the command admission queue is full. */
    public void disconnected(RoomService.Peer peer) {
        try { executor.execute(() -> rooms.disconnected(peer)); }
        catch (RejectedExecutionException ignored) { /* Application is shutting down. */ }
    }
    @PreDestroy public void stop() { executor.shutdownNow(); }
}
