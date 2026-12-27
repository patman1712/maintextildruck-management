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

export default app;