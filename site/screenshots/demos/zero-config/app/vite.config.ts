import { defineConfig, type Plugin } from 'vite';

// The shop's small API, served by the same dev server.
const api = (): Plugin => ({
  name: 'shop-api',
  configureServer(server) {
    server.middlewares.use('/api/checkout', async (_req, res) => {
      res.setHeader('Content-Type', 'application/json');
      try {
        const { checkout } = await server.ssrLoadModule('/server/checkout.ts');
        res.end(JSON.stringify(checkout({ items: 3, customer: { name: 'Guest' } })));
      } catch (err) {
        server.ssrFixStacktrace(err as Error);
        console.error((err as Error).stack);
        res.statusCode = 500;
        res.end(JSON.stringify({ error: String(err) }));
      }
    });
  },
});

export default defineConfig({ plugins: [api()] });
