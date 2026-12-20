import { buildApp } from './app.ts';
import { loadConfig } from './config/env.ts';

try {
  const config = loadConfig();
  const { server, db } = await buildApp(config);
  server.listen(config.port, () => {
    console.log(`Bextudio Studio API  http://localhost:${config.port}${config.apiPrefix}  (${config.env})`);
    console.log(`AI: ${config.llm.mode === 'openrouter' ? `OpenRouter, model ${config.llm.model}` : 'MOCK mode (set OPENROUTER_API_KEY in .env for real output)'}`);
    console.log(`CORS origins: ${config.corsOrigins.join(', ')}`);
    if (!db.data.users.some((u) => u.role === 'admin')) console.log('No admin user exists: set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD and restart.');
  });
  const stop = (): void => { server.close(() => process.exit(0)); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
