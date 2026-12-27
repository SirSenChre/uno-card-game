import { fileURLToPath, pathToFileURL } from 'node:url';
import express from 'express';

const PUBLIC_DIR = fileURLToPath(new URL('./public', import.meta.url));

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.static(PUBLIC_DIR));
  return app;
}

const isMainModule =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const port = Number(process.env.PORT) || 3000;
  const server = createApp().listen(port, (error) => {
    if (error) {
      console.error(`Nie udało się uruchomić serwera: ${error.message}`);
      process.exit(1);
    }
    console.log(`Serwer działa: http://localhost:${server.address().port}`);
  });
}
