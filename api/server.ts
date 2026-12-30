import dotenv from 'dotenv';
dotenv.config();

/**
 * local server entry file, for local development
 */
import app from './app.js';

/**
 * start server with port
 */
const PORT = process.env.PORT || 3001;

const server = app.listen(Number(PORT), '0.0.0.0', () => {
  console.log(`Server ready on port ${PORT}`);
});

// Handle unhandled promise rejections
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
  // Nur loggen: Rejections stammen meist aus Hintergrundjobs (E-Mail, Shopware-Sync)
  // und dürfen den Onlineshop nicht abschießen.
});

/**
 * Fährt den Server sauber herunter und beendet den Prozess.
 * Bei fatalen Fehlern ist der Prozesszustand undefiniert – ein sauberer Neustart
 * (Railway startet automatisch neu) ist besser als ein hängender Dummy-Prozess.
 */
let shuttingDown = false;
function shutdown(code: number, reason: string): void {
  if (shuttingDown) return;
  shuttingDown = true;
  console.error(`[Shutdown] ${reason} – Prozess wird mit Code ${code} beendet`);
  server.close(() => process.exit(code));
  // Not-Aus, falls offene Verbindungen server.close() blockieren.
  setTimeout(() => process.exit(code), 3000).unref();
}

// Handle uncaught exceptions
process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  shutdown(1, 'Uncaught Exception');
});

/**
 * close server
 */
process.on('SIGTERM', () => {
  console.log('SIGTERM signal received');
  shutdown(0, 'SIGTERM');
});

process.on('SIGINT', () => {
  console.log('SIGINT signal received');
  shutdown(0, 'SIGINT');
});

/**
 * Speicher-Wächter: Bei schleichendem Speicherwachstum (Symptom "Server wird
 * alle 1–2 Tage unerreichbar") rechtzeitig sauber neu starten, BEVOR der
 * Container das Limit erreicht und den Prozess hart abschießt. Ein geplanter
 * Neustart ist für die Onlineshops deutlich unkritischer als ein OOM-Kill.
 */
const MEMORY_RESTART_MB = 1300; // Container-Limit ist 1536 MB → Puffer lassen
const memoryWatchdog = setInterval(() => {
  const rssMb = process.memoryUsage().rss / (1024 * 1024);
  if (rssMb > MEMORY_RESTART_MB) {
    console.error(`[Memory] RSS ${rssMb.toFixed(0)} MB überschreitet ${MEMORY_RESTART_MB} MB – sauberer Neustart zur Stabilisierung`);
    shutdown(1, 'Memory-Wächter');
  }
}, 60 * 1000);
memoryWatchdog.unref();

export default app;